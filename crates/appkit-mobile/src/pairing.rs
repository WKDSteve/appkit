//! Pairing without a code as a phone app runs it: what [`crate::request`] asks, kept over restarts, with the new keys
//! beside those of an earlier pairing until the person says yes.
//!
//! The app gives the keys ([`PairKeys`]) and wires its commands to [`Pairing::start`], [`Pairing::check`] and
//! [`Pairing::confirm`]; after a restart [`Pairing::kept`] says what was open. There are two key slots, each with its
//! own aliases in the Keystore. A request takes the slot the pairing in use does not have; the pairing remembers its
//! slot ([`StateFile::keys_slot`]), so the app signs with those keys from then on.
//!
//! Kept is the request, never a private key. It is gone after yes, no, a denial, an unknown request and after its time.
//!
//! One [`Pairing`] per app: its steps run one after another, and none of them holds that order while it waits for the
//! network. A cancel or a new request does not wait, and the answer to the old request then changes nothing.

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

/// What became of the person's answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answered {
    /// Yes: this pairing is kept now.
    Paired(Paired),
    /// No: the new keys are gone, what was paired before stays.
    Refused,
    /// No question with that number is open: nothing changed, show [`Pairing::kept`].
    Ignored,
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
    /// The pairing in use when this was asked: once another one is (a code was used meanwhile), this is void.
    over: Option<Over>,
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Over {
    device: String,
    hub: String,
}

impl Over {
    fn of(paired: &Paired) -> Self {
        Self {
            device: paired.device.clone(),
            hub: paired.hub.clone(),
        }
    }
}

enum Found {
    Nothing,
    Open(Box<Kept>),
    /// A request made before the pairing that is in use now, with keys in this slot.
    Void(u8),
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
    /// The order of the steps; the number counts the requests begun and given up.
    turn: tokio::sync::Mutex<u64>,
}

impl Pairing {
    /// `path`: a file of its own in the app's private folder, excluded from backups like the pairing.
    #[must_use]
    pub fn new(path: impl Into<PathBuf>, state: StateFile) -> Self {
        Self {
            path: path.into(),
            state,
            turn: tokio::sync::Mutex::new(0),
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
        Ok(self.state.current()?.map(|(_, slot)| slot))
    }

    /// The kept request. A question whose pairing is the one in use already (the app was ended between keeping it and
    /// forgetting the question) is forgotten here.
    fn find(&self) -> Result<Found, PairingError> {
        let Some(kept) = self.read()? else {
            return Ok(Found::Nothing);
        };
        let current = self.state.current()?;
        let settled = kept.approved.as_ref().is_some_and(|a| {
            current
                .as_ref()
                .is_some_and(|(p, slot)| Over::of(p) == Over::of(a) && *slot == kept.slot)
        });
        if settled {
            self.forget()?;
            return Ok(Found::Nothing);
        }
        if current.map(|(p, _)| Over::of(&p)) != kept.over {
            return Ok(Found::Void(kept.slot));
        }
        Ok(Found::Open(Box::new(kept)))
    }

    /// The open request; a void one is dropped.
    async fn open(&self, keys: &dyn PairKeys) -> Result<Option<Kept>, PairingError> {
        Ok(match self.find()? {
            Found::Nothing => None,
            Found::Open(kept) => Some(*kept),
            Found::Void(slot) => {
                self.drop_request(keys, slot).await?;
                None
            }
        })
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
    pub async fn kept(&self, now: u64) -> Result<PairView, PairingError> {
        let _turn = self.turn.lock().await;
        Ok(match self.find()? {
            Found::Open(kept) if now < kept.until => kept.view(),
            Found::Open(_) => PairView::Gone,
            Found::Nothing | Found::Void(_) => PairView::None,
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
        let (begun, slot, new, over) = {
            let mut turn = self.turn.lock().await;
            *turn += 1;
            self.drop_open(keys).await?;
            let current = self.state.current()?;
            let slot = u8::from(current.as_ref().is_some_and(|(_, used)| *used == 0));
            let over = current.map(|(paired, _)| Over::of(&paired));
            // A key left from an earlier try may be on the PC already, which would refuse it.
            keys.delete(slot).await?;
            (*turn, slot, keys.keys(slot).await?, over)
        };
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
        let turn = self.turn.lock().await;
        if *turn != begun {
            // Given up or begun anew meanwhile: the slot and the file belong to that now.
            return Ok(self.open(keys).await?.map_or(PairView::None, |k| k.view()));
        }
        let pending = match asked {
            Ok(pending) => pending,
            Err(e) => {
                // A code may have paired into this slot meanwhile.
                if self.used()? != Some(slot) {
                    keys.delete(slot).await?;
                }
                return Err(e.into());
            }
        };
        let kept = Kept {
            schema: SCHEMA,
            pending,
            slot,
            until: now.saturating_add(ASK_SECONDS),
            approved: None,
            over,
        };
        self.write(&kept)?;
        Ok(self.open(keys).await?.map_or(PairView::None, |k| k.view()))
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
        let asked = {
            let _turn = self.turn.lock().await;
            let Some(kept) = self.open(keys).await? else {
                return Ok(PairView::None);
            };
            if now >= kept.until {
                self.drop_request(keys, kept.slot).await?;
                return Ok(PairView::Gone);
            }
            if kept.approved.is_some() {
                return Ok(kept.view());
            }
            kept.pending
        };
        // Without the turn: a cancel or a new request does not wait for the network.
        let answer = pairing_answer(transport, &asked, Limits::default()).await;
        let _turn = self.turn.lock().await;
        let Some(mut kept) = self.open(keys).await? else {
            return Ok(PairView::None);
        };
        if kept.pending.request != asked.request || kept.approved.is_some() {
            return Ok(kept.view());
        }
        match answer {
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

    /// The person's answer to "did your PC accept this `number`?", the one that was shown. Yes: the pairing is kept
    /// in place of an earlier one, whose keys are deleted. No: the new keys are deleted and the earlier pairing stays;
    /// the device is on the PC and is removed there. An answer about another number, or when no question is open,
    /// changes nothing.
    ///
    /// # Errors
    ///
    /// The app's folder cannot be read or written, or after a no the new keys cannot be deleted.
    pub async fn confirm(
        &self,
        keys: &dyn PairKeys,
        yes: bool,
        number: &str,
    ) -> Result<Answered, PairingError> {
        let _turn = self.turn.lock().await;
        let Some(kept) = self.open(keys).await? else {
            return Ok(Answered::Ignored);
        };
        let slot = kept.slot;
        let Some(paired) = kept.approved.filter(|_| kept.pending.number == number) else {
            return Ok(Answered::Ignored);
        };
        if !yes {
            self.drop_request(keys, slot).await?;
            return Ok(Answered::Refused);
        }
        let before = self.used()?;
        self.state.save_with_keys(&paired, slot)?;
        self.forget()?;
        if let Some(old) = before.filter(|old| *old != slot) {
            // The pairing holds without this; the next request clears the slot.
            let _ = keys.delete(old).await;
        }
        Ok(Answered::Paired(paired))
    }

    /// Give up the open request, if there is one.
    ///
    /// # Errors
    ///
    /// As [`Pairing::confirm`].
    pub async fn cancel(&self, keys: &dyn PairKeys) -> Result<(), PairingError> {
        let mut turn = self.turn.lock().await;
        *turn += 1;
        self.drop_open(keys).await
    }

    async fn drop_open(&self, keys: &dyn PairKeys) -> Result<(), PairingError> {
        if let Some(kept) = self.open(keys).await? {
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
    use crate::link::{NetError, Request, Response, SoftwareSigner};
    use crate::request::tests::{hub, FakeHub};

    /// Keys in memory; `deleted` is what was asked to be deleted, in order.
    #[derive(Default)]
    struct MemoryKeys {
        deleted: Mutex<Vec<u8>>,
        /// Deleting fails.
        stuck: Mutex<bool>,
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
            let stuck = *self.stuck.lock().unwrap();
            Box::pin(async move {
                if stuck {
                    Err(SignError::Failed("stuck"))
                } else {
                    Ok(())
                }
            })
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

    /// What a pairing by code leaves: another pairing, its keys in slot 0.
    fn coded() -> Paired {
        Paired {
            device: "ef".repeat(16),
            ..earlier()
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

        /// The answer to the question as it is shown.
        async fn says_yes(&self, yes: bool) -> Answered {
            let number = match self.app().kept(1003).await.unwrap() {
                PairView::Confirm { number, .. } | PairView::Waiting { number, .. } => number,
                _ => "000000".to_owned(),
            };
            self.app().confirm(&self.keys, yes, &number).await.unwrap()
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
            phone.app().kept(1001).await.unwrap(),
            PairView::Waiting { .. }
        ));
        let confirm = PairView::Confirm {
            name: "Fairphone".to_owned(),
            number,
        };
        assert_eq!(phone.check(1002).await, confirm);
        // The question survives a restart; nothing is paired yet.
        assert_eq!(phone.app().kept(2000).await.unwrap(), confirm);
        assert_eq!(phone.state().load().unwrap(), Some(earlier()));
        let Answered::Paired(paired) = phone.says_yes(true).await else {
            panic!("paired");
        };
        assert_eq!(phone.state().load().unwrap(), Some(paired));
        assert_eq!(phone.state().keys_slot(), 1);
        assert_eq!(phone.keys.taken(), [0]);
        assert_eq!(phone.app().kept(2000).await.unwrap(), PairView::None);
    }

    #[tokio::test]
    async fn no_deletes_the_new_keys_and_keeps_the_earlier_pairing() {
        let phone = Phone::new("pairing-no");
        phone.state().save(&earlier()).unwrap();
        phone.start().await;
        phone.check(1002).await;
        phone.keys.taken();
        assert_eq!(phone.says_yes(false).await, Answered::Refused);
        assert_eq!(phone.keys.taken(), [1]);
        assert_eq!(phone.state().load().unwrap(), Some(earlier()));
        assert_eq!(phone.app().kept(1003).await.unwrap(), PairView::None);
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
        assert_eq!(phone.app().kept(1001).await.unwrap(), PairView::None);
        assert!(!path.exists());
    }

    /// A transport that does something in the app while the status question is under way.
    struct Meanwhile {
        hub: Arc<FakeHub>,
        app: Arc<Pairing>,
        keys: Arc<MemoryKeys>,
        /// `true`: a new request; else a cancel.
        again: bool,
    }

    impl Transport for Meanwhile {
        fn send(
            &self,
            request: Request,
            limits: Limits,
        ) -> BoxFuture<'_, Result<Response, NetError>> {
            Box::pin(async move {
                if request.url.ends_with("/request/status") {
                    if self.again {
                        self.app
                            .start(
                                self.hub.clone(),
                                self.keys.as_ref(),
                                &AppRoutes::new("testing-desktop", "testing"),
                                &HubAddress::tailnet("pc.example.ts.net").unwrap(),
                                "Second",
                                1001,
                            )
                            .await
                            .unwrap();
                    } else {
                        self.app.cancel(self.keys.as_ref()).await.unwrap();
                    }
                }
                self.hub.send(request, limits).await
            })
        }
    }

    #[tokio::test]
    async fn an_answer_to_a_request_given_up_meanwhile_changes_nothing() {
        for (name, again, says) in [
            ("race-cancel", false, "approved"),
            ("race-again", true, "approved"),
            ("race-again-denied", true, "denied"),
        ] {
            let phone = Phone::new(name);
            let app = Arc::new(phone.app());
            let keys = Arc::new(MemoryKeys::default());
            app.start(
                phone.hub.clone(),
                keys.as_ref(),
                &AppRoutes::new("testing-desktop", "testing"),
                &HubAddress::tailnet("pc.example.ts.net").unwrap(),
                "First",
                1000,
            )
            .await
            .unwrap();
            phone.hub.says(says);
            let meanwhile = Meanwhile {
                hub: phone.hub.clone(),
                app: app.clone(),
                keys: keys.clone(),
                again,
            };
            keys.taken();
            let view = app.check(&meanwhile, keys.as_ref(), 1002).await.unwrap();
            let kept = app.kept(1003).await.unwrap();
            assert_eq!(view, kept, "{name}");
            if again {
                assert!(
                    matches!(&kept, PairView::Waiting { name, .. } if name == "Second"),
                    "{name}: {kept:?}"
                );
                // The two deletes of the new request (the old one's and the clean slot), none after it.
                assert_eq!(keys.taken(), [0, 0], "{name}");
            } else {
                assert_eq!(kept, PairView::None, "{name}");
                assert_eq!(keys.taken(), [0], "{name}");
            }
        }
    }

    #[tokio::test]
    async fn a_question_left_over_a_kept_pairing_is_forgotten() {
        let phone = Phone::new("pairing-left-over");
        phone.start().await;
        phone.check(1002).await;
        let path = phone.dir.join("request.json");
        let left = std::fs::read(&path).unwrap();
        let number = match phone.app().kept(1003).await.unwrap() {
            PairView::Confirm { number, .. } => number,
            view => panic!("{view:?}"),
        };
        phone.says_yes(true).await;
        // As if the app had ended before it forgot the question.
        std::fs::write(&path, left).unwrap();
        phone.keys.taken();
        assert_eq!(phone.app().kept(1003).await.unwrap(), PairView::None);
        let answer = phone.app().confirm(&phone.keys, false, &number).await;
        assert_eq!(answer.unwrap(), Answered::Ignored);
        assert!(phone.keys.taken().is_empty());
        assert!(phone.state().load().unwrap().is_some());
    }

    #[tokio::test]
    async fn a_pairing_holds_when_only_the_old_keys_cannot_be_deleted() {
        let phone = Phone::new("pairing-old-keys");
        phone.state().save(&earlier()).unwrap();
        phone.start().await;
        phone.check(1002).await;
        *phone.keys.stuck.lock().unwrap() = true;
        let Answered::Paired(paired) = phone.says_yes(true).await else {
            panic!("paired");
        };
        assert_eq!(phone.state().load().unwrap(), Some(paired));
    }

    #[tokio::test]
    async fn an_answer_about_another_number_changes_nothing() {
        let phone = Phone::new("pairing-other-number");
        phone.start().await;
        let view = phone.check(1002).await;
        phone.keys.taken();
        for yes in [true, false] {
            let answer = phone.app().confirm(&phone.keys, yes, "not shown").await;
            assert_eq!(answer.unwrap(), Answered::Ignored);
        }
        assert_eq!(phone.app().kept(1003).await.unwrap(), view);
        assert_eq!(phone.state().load().unwrap(), None);
        assert!(phone.keys.taken().is_empty());
    }

    /// A transport on which a code pairs the phone while the values are revealed, and the answer is lost.
    struct CodedMeanwhile {
        hub: Arc<FakeHub>,
        state: StateFile,
    }

    impl Transport for CodedMeanwhile {
        fn send(
            &self,
            request: Request,
            limits: Limits,
        ) -> BoxFuture<'_, Result<Response, NetError>> {
            Box::pin(async move {
                if request.url.ends_with("/request/reveal") {
                    self.state.save(&coded()).unwrap();
                    return Err(NetError::AnswerLost);
                }
                self.hub.send(request, limits).await
            })
        }
    }

    #[tokio::test]
    async fn a_failed_request_leaves_the_keys_a_code_paired_with_meanwhile() {
        let phone = Phone::new("pairing-coded-during");
        let transport = Arc::new(CodedMeanwhile {
            hub: phone.hub.clone(),
            state: phone.state(),
        });
        let asked = phone
            .app()
            .start(
                transport,
                &phone.keys,
                &AppRoutes::new("testing-desktop", "testing"),
                &HubAddress::tailnet("pc.example.ts.net").unwrap(),
                "Fairphone",
                1000,
            )
            .await;
        assert!(asked.is_err());
        // The one delete before the keys were made, none of the slot the code paired into.
        assert_eq!(phone.keys.taken(), [0]);
    }

    #[tokio::test]
    async fn a_code_used_between_the_approval_and_the_yes_voids_the_request() {
        // Over no earlier pairing the request has slot 0, the one a code takes; over one it has slot 1.
        for (name, before, deleted) in [
            ("pairing-coded-same", None, vec![]),
            ("pairing-coded-other", Some(earlier()), vec![1]),
        ] {
            let phone = Phone::new(name);
            if let Some(paired) = &before {
                phone.state().save(paired).unwrap();
            }
            phone.start().await;
            let PairView::Confirm { number, .. } = phone.check(1002).await else {
                panic!("approved");
            };
            phone.state().save(&coded()).unwrap();
            phone.keys.taken();
            let answer = phone.app().confirm(&phone.keys, true, &number).await;
            assert_eq!(answer.unwrap(), Answered::Ignored, "{name}");
            assert_eq!(phone.state().load().unwrap(), Some(coded()), "{name}");
            assert_eq!(phone.keys.taken(), deleted, "{name}");
            assert_eq!(phone.app().kept(1003).await.unwrap(), PairView::None);
        }
    }
}
