//! Pairing without a code as a phone app runs it: what [`crate::request`] asks, kept over restarts, with the new keys
//! beside those of an earlier pairing until the person says yes.
//!
//! The app gives the keys ([`PairKeys`]) and wires its commands to [`Pairing::start`], [`Pairing::check`] and
//! [`Pairing::confirm`]; after a restart [`Pairing::kept`] says what was open. There are two key slots, each with its
//! own aliases in the Keystore. A request takes the slot the pairing in use does not have; the pairing remembers its
//! slot ([`StateFile::keys_slot`]), so the app signs with those keys from then on.
//!
//! Kept is the request, never a private key. It is gone after yes, no, a denial, an unknown request and after its time.

use std::path::PathBuf;
use std::sync::Arc;

use appkit_core::fs::{replace_with, Rights};
use serde::{Deserialize, Serialize};

use crate::link::{AppRoutes, BoxFuture, Limits, LinkError, SignError, Signer, Transport};
use crate::request::{ask_pairing, pairing_answer, PairingAnswer, PendingPairing};
use crate::state::{Paired, StateFile};
use crate::way::{HubAddress, Way};

/// The version of the file.
const SCHEMA: u32 = 1;
/// The most the file may be when it is read.
const MAX_BYTES: u64 = 16 * 1024;
/// How long a request is asked about: five minutes for the decision and five for fetching it (`appkit-hub`).
const ASK_SECONDS: u64 = 600;
/// How long the question after an approval waits for the person: the device is on the PC by then.
const CONFIRM_SECONDS: u64 = 24 * 60 * 60;

/// The keys of one slot.
pub struct Keys {
    pub login: Arc<dyn Signer>,
    /// The key that confirms a trigger; none on a phone without a screen lock.
    pub confirm: Option<Arc<dyn Signer>>,
}

/// The platform's keys, by slot (0 and 1). Slot 0 is the one pairing by code uses.
pub trait PairKeys: Send + Sync {
    /// The keys of `slot`, made when there are none.
    fn keys(&self, slot: u8) -> BoxFuture<'_, Result<Keys, SignError>>;
    /// Delete the keys of `slot`; there being none is no error.
    fn delete(&self, slot: u8) -> BoxFuture<'_, Result<(), SignError>>;
}

/// What the page shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum PairView {
    /// Nothing is open.
    None,
    /// Show the number; the person types it on the PC.
    Waiting {
        name: String,
        number: String,
    },
    /// Ask: did your PC accept this number? Then [`Pairing::confirm`].
    Confirm {
        name: String,
        number: String,
    },
    Denied,
    /// Over: ask again.
    Gone,
}

/// Why a step did not work.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairingError {
    Link(LinkError),
    /// The app's folder cannot be read or written.
    Store,
}

impl From<LinkError> for PairingError {
    fn from(e: LinkError) -> Self {
        Self::Link(e)
    }
}

impl From<SignError> for PairingError {
    fn from(e: SignError) -> Self {
        Self::Link(LinkError::Sign(e))
    }
}

impl From<std::io::Error> for PairingError {
    fn from(_: std::io::Error) -> Self {
        Self::Store
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kept {
    schema: u32,
    pending: PendingPairing,
    slot: u8,
    /// Seconds since 1970 until which this is of use.
    until: u64,
    /// What the hub approved, while the person has not answered.
    approved: Option<Paired>,
}

impl Kept {
    fn valid(self) -> Option<Self> {
        let p = &self.pending;
        let address = p.address.clone().checked()?;
        let fits = self.schema == SCHEMA
            && self.slot <= 1
            && address.way() == Way::Tailnet
            && crate::is_hex(&p.request, 16)
            && crate::is_hex(&p.hub, 16)
            && p.number.len() == 6
            && p.number.bytes().all(|b| b.is_ascii_digit())
            && p.name.chars().count() <= 40
            && !p.name.chars().any(char::is_control);
        fits.then_some(self)
    }

    fn view(&self) -> PairView {
        let (name, number) = (self.pending.name.clone(), self.pending.number.clone());
        if self.approved.is_some() {
            PairView::Confirm { name, number }
        } else {
            PairView::Waiting { name, number }
        }
    }
}

/// The open request of a phone app, beside its pairing.
pub struct Pairing {
    path: PathBuf,
    state: StateFile,
}

impl Pairing {
    /// `path`: a file of its own in the app's private folder, excluded from backups like the pairing.
    #[must_use]
    pub fn new(path: impl Into<PathBuf>, state: StateFile) -> Self {
        Self {
            path: path.into(),
            state,
        }
    }

    fn read(&self) -> Result<Option<Kept>, PairingError> {
        let meta = match std::fs::metadata(&self.path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
            Ok(m) => m,
        };
        let kept = (meta.is_file() && meta.len() <= MAX_BYTES)
            .then(|| std::fs::read(&self.path).ok())
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Kept>(&bytes).ok())
            .and_then(Kept::valid);
        if kept.is_none() {
            std::fs::remove_file(&self.path)?;
        }
        Ok(kept)
    }

    fn write(&self, kept: &Kept) -> Result<(), PairingError> {
        let text = serde_json::to_vec_pretty(kept).map_err(std::io::Error::other)?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        replace_with(&self.path, text, Rights::Owner).map_err(|_| PairingError::Store)?;
        Ok(())
    }

    fn forget(&self) -> Result<(), PairingError> {
        match std::fs::remove_file(&self.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
        appkit_core::fs::remove_temps(&self.path)?;
        Ok(())
    }

    /// The slot of the pairing in use.
    fn used(&self) -> Result<Option<u8>, PairingError> {
        Ok(self.state.load()?.map(|_| self.state.keys_slot()))
    }

    /// Drop the request and its keys, never those of the pairing in use.
    async fn drop_request(&self, keys: &dyn PairKeys, slot: u8) -> Result<(), PairingError> {
        self.forget()?;
        if self.used()? != Some(slot) {
            keys.delete(slot).await?;
        }
        Ok(())
    }

    /// What was open when the app was put away, without asking anyone.
    ///
    /// # Errors
    ///
    /// The kept request cannot be read.
    pub fn kept(&self, now: u64) -> Result<PairView, PairingError> {
        Ok(match self.read()? {
            Some(kept) if now < kept.until => kept.view(),
            Some(_) => PairView::Gone,
            None => PairView::None,
        })
    }

    /// Ask the hub at `address` to pair this phone under `name`, with new keys. A request that was open is dropped.
    ///
    /// # Errors
    ///
    /// As [`ask_pairing`]; nothing is kept then.
    pub async fn start(
        &self,
        transport: Arc<dyn Transport>,
        keys: &dyn PairKeys,
        routes: &AppRoutes,
        address: &HubAddress,
        name: &str,
        now: u64,
    ) -> Result<PairView, PairingError> {
        self.cancel(keys).await?;
        let slot = u8::from(self.used()? == Some(0));
        // A key left from an earlier try may be on the PC already, which would refuse it.
        keys.delete(slot).await?;
        let new = keys.keys(slot).await?;
        let asked = ask_pairing(
            transport,
            new.login,
            new.confirm,
            routes,
            address,
            name,
            Limits::default(),
        )
        .await;
        let pending = match asked {
            Ok(pending) => pending,
            Err(e) => {
                keys.delete(slot).await?;
                return Err(e.into());
            }
        };
        let kept = Kept {
            schema: SCHEMA,
            pending,
            slot,
            until: now.saturating_add(ASK_SECONDS),
            approved: None,
        };
        self.write(&kept)?;
        Ok(kept.view())
    }

    /// Ask how the open request stands; not more often than every two seconds is useful.
    ///
    /// # Errors
    ///
    /// The network or the hub's answer; the request stays open. Another hub than at the start ends it.
    pub async fn check(
        &self,
        transport: &dyn Transport,
        keys: &dyn PairKeys,
        now: u64,
    ) -> Result<PairView, PairingError> {
        let Some(mut kept) = self.read()? else {
            return Ok(PairView::None);
        };
        if now >= kept.until {
            self.drop_request(keys, kept.slot).await?;
            return Ok(PairView::Gone);
        }
        if kept.approved.is_some() {
            return Ok(kept.view());
        }
        match pairing_answer(transport, &kept.pending, Limits::default()).await {
            Ok(PairingAnswer::Waiting) => Ok(kept.view()),
            Ok(PairingAnswer::Approved(unconfirmed)) => {
                // Kept as approved, not as paired: that takes the person's yes.
                kept.approved = Some(unconfirmed.confirmed());
                kept.until = now.saturating_add(CONFIRM_SECONDS);
                self.write(&kept)?;
                Ok(kept.view())
            }
            Ok(PairingAnswer::Denied) => {
                self.drop_request(keys, kept.slot).await?;
                Ok(PairView::Denied)
            }
            Ok(PairingAnswer::Gone) => {
                self.drop_request(keys, kept.slot).await?;
                Ok(PairView::Gone)
            }
            Err(LinkError::OtherHub) => {
                self.drop_request(keys, kept.slot).await?;
                Err(LinkError::OtherHub.into())
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The person's answer to "did your PC accept this number?". Yes: the pairing is kept in place of an earlier one,
    /// whose keys are deleted, and returned. No: the new keys are deleted and the earlier pairing stays; the device
    /// is on the PC and is removed there. `None` also when no approval waits for an answer.
    ///
    /// # Errors
    ///
    /// The app's folder cannot be written, or a key cannot be deleted.
    pub async fn confirm(
        &self,
        keys: &dyn PairKeys,
        yes: bool,
    ) -> Result<Option<Paired>, PairingError> {
        let Some(Kept {
            slot,
            approved: Some(paired),
            ..
        }) = self.read()?
        else {
            return Ok(None);
        };
        if !yes {
            self.drop_request(keys, slot).await?;
            return Ok(None);
        }
        let before = self.used()?;
        self.state.save_with_keys(&paired, slot)?;
        self.forget()?;
        if let Some(old) = before.filter(|old| *old != slot) {
            keys.delete(old).await?;
        }
        Ok(Some(paired))
    }

    /// Give up the open request, if there is one.
    ///
    /// # Errors
    ///
    /// As [`Pairing::confirm`].
    pub async fn cancel(&self, keys: &dyn PairKeys) -> Result<(), PairingError> {
        if let Some(kept) = self.read()? {
            self.drop_request(keys, kept.slot).await?;
        }
        Ok(())
    }
}

#[cfg(all(test, feature = "software-signer"))]
mod tests {
    use std::sync::Mutex;

    use appkit_scratch::Scratch;

    use super::*;
    use crate::link::SoftwareSigner;
    use crate::request::tests::{hub, FakeHub};

    /// Keys in memory; `deleted` is what was asked to be deleted, in order.
    #[derive(Default)]
    struct MemoryKeys {
        deleted: Mutex<Vec<u8>>,
    }

    impl PairKeys for MemoryKeys {
        fn keys(&self, _: u8) -> BoxFuture<'_, Result<Keys, SignError>> {
            Box::pin(async {
                Ok(Keys {
                    login: Arc::new(SoftwareSigner::random()),
                    confirm: None,
                })
            })
        }

        fn delete(&self, slot: u8) -> BoxFuture<'_, Result<(), SignError>> {
            self.deleted.lock().unwrap().push(slot);
            Box::pin(async { Ok(()) })
        }
    }

    impl MemoryKeys {
        fn taken(&self) -> Vec<u8> {
            std::mem::take(&mut self.deleted.lock().unwrap())
        }
    }

    fn earlier() -> Paired {
        Paired {
            address: HubAddress::tailnet("old.example.ts.net").unwrap(),
            app: "testing".to_owned(),
            device: "ab".repeat(16),
            hub: "cd".repeat(16),
            name: "Fairphone".to_owned(),
        }
    }

    struct Phone {
        dir: Scratch,
        keys: MemoryKeys,
        hub: Arc<FakeHub>,
    }

    impl Phone {
        fn new(name: &str) -> Self {
            Self {
                dir: Scratch::new(name),
                keys: MemoryKeys::default(),
                hub: hub(2),
            }
        }

        fn state(&self) -> StateFile {
            StateFile::new(self.dir.join("pairing.json"))
        }

        /// As after a restart of the app: a new value over the same files.
        fn app(&self) -> Pairing {
            Pairing::new(self.dir.join("request.json"), self.state())
        }

        async fn start(&self) -> PairView {
            self.app()
                .start(
                    self.hub.clone(),
                    &self.keys,
                    &AppRoutes::new("testing-desktop", "testing"),
                    &HubAddress::tailnet("pc.example.ts.net").unwrap(),
                    "Fairphone",
                    1000,
                )
                .await
                .unwrap()
        }

        async fn check(&self, now: u64) -> PairView {
            self.app()
                .check(self.hub.as_ref(), &self.keys, now)
                .await
                .unwrap()
        }
    }

    #[tokio::test]
    async fn yes_takes_the_new_keys_and_only_then_the_earlier_pairing_goes() {
        let phone = Phone::new("pairing-yes");
        phone.state().save(&earlier()).unwrap();
        let PairView::Waiting { number, .. } = phone.start().await else {
            panic!("waiting");
        };
        // The keys in use (slot 0) are not touched.
        assert_eq!(phone.keys.taken(), [1]);
        assert!(matches!(
            phone.app().kept(1001).unwrap(),
            PairView::Waiting { .. }
        ));
        let confirm = PairView::Confirm {
            name: "Fairphone".to_owned(),
            number,
        };
        assert_eq!(phone.check(1002).await, confirm);
        // The question survives a restart; nothing is paired yet.
        assert_eq!(phone.app().kept(2000).unwrap(), confirm);
        assert_eq!(phone.state().load().unwrap(), Some(earlier()));
        let paired = phone.app().confirm(&phone.keys, true).await.unwrap();
        assert_eq!(phone.state().load().unwrap(), paired);
        assert_eq!(phone.state().keys_slot(), 1);
        assert_eq!(phone.keys.taken(), [0]);
        assert_eq!(phone.app().kept(2000).unwrap(), PairView::None);
    }

    #[tokio::test]
    async fn no_deletes_the_new_keys_and_keeps_the_earlier_pairing() {
        let phone = Phone::new("pairing-no");
        phone.state().save(&earlier()).unwrap();
        phone.start().await;
        phone.check(1002).await;
        phone.keys.taken();
        assert_eq!(phone.app().confirm(&phone.keys, false).await.unwrap(), None);
        assert_eq!(phone.keys.taken(), [1]);
        assert_eq!(phone.state().load().unwrap(), Some(earlier()));
        assert_eq!(phone.app().kept(1003).unwrap(), PairView::None);
    }

    #[tokio::test]
    async fn a_request_that_is_over_leaves_nothing() {
        for (name, says) in [("pairing-denied", "denied"), ("pairing-gone", "gone")] {
            let phone = Phone::new(name);
            phone.start().await;
            phone.keys.taken();
            phone.hub.says(says);
            let view = phone.check(1002).await;
            assert!(
                matches!(view, PairView::Denied | PairView::Gone),
                "{view:?}"
            );
            assert_eq!(phone.keys.taken(), [0]);
            assert!(!phone.dir.join("request.json").exists());
        }
        // Out of time: nobody is asked.
        let phone = Phone::new("pairing-late");
        phone.start().await;
        assert_eq!(phone.check(1000 + ASK_SECONDS).await, PairView::Gone);
        assert!(!phone.dir.join("request.json").exists());
    }

    #[tokio::test]
    async fn a_kept_file_holds_no_key_and_a_damaged_one_counts_as_none() {
        let phone = Phone::new("pairing-file");
        phone.start().await;
        let path = phone.dir.join("request.json");
        assert!(appkit_core::fs::is_owner_only(&path).unwrap());
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("\"key\""), "{text}");
        std::fs::write(&path, text.replace("https://pc.", "http://pc.")).unwrap();
        assert_eq!(phone.app().kept(1001).unwrap(), PairView::None);
        assert!(!path.exists());
    }
}
