//! A write of the page for a hub that cannot be reached: signed here, left as a file in the mirror repository, carried
//! out by the hub later (`appkit_core::wish` has the form and says what the signature is for).
//!
//! The file is new and never replaces one: whoever puts it there (a commit, or `PUT .../contents/...` without a `sha`)
//! takes "it is there already" for "sent", since the same id is the same write. A wish that lies there is sent, not
//! done; done it is when the hub wrote its result to [`appkit_core::wish::result_path`].

use appkit_core::wish::{inbox_path, message, Wish, MAX_BYTES, SCHEMA};

use crate::link::{SignError, Signer};
use crate::state::Paired;

/// A file to put into the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WishFile {
    pub path: String,
    pub text: String,
}

/// Why there is no wish.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WishError {
    /// The id is not one of the queue.
    BadId,
    /// Larger than a hub takes ([`MAX_BYTES`]): it needs the hub itself.
    TooLarge,
    Sign(SignError),
}

/// The file that asks the hub of `paired` for the write `body` (what the page would have sent), signed with the login
/// key of this phone. `at`: now, seconds since 1970.
///
/// # Errors
///
/// [`WishError`].
pub async fn wish(
    signer: &dyn Signer,
    paired: &Paired,
    id: &str,
    body: &str,
    at: u64,
) -> Result<WishFile, WishError> {
    let path = inbox_path(&paired.device, id).ok_or(WishError::BadId)?;
    // Before the key is asked for; the file is measured again below, with its frame.
    if body.len() > MAX_BYTES {
        return Err(WishError::TooLarge);
    }
    let signature = signer
        .sign(message(&paired.device, id, at, body).as_bytes())
        .await
        .map_err(WishError::Sign)?;
    let file = Wish {
        schema: SCHEMA.to_owned(),
        device: paired.device.clone(),
        id: id.to_owned(),
        at,
        body: body.to_owned(),
        signature,
    };
    let text = serde_json::to_string(&file).expect("strings and a number are JSON");
    if text.len() > MAX_BYTES {
        return Err(WishError::TooLarge);
    }
    Ok(WishFile { path, text })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use appkit_core::authn::ManualClock;
    use appkit_hub::devices::{DeviceStore, Level, WishRefused};
    use appkit_scratch::Scratch;

    use super::*;
    use crate::link::SoftwareSigner;
    use crate::way::HubAddress;

    const ID: &str = "01JGABCD-1234";
    const NOW: u64 = 1_798_500_000;

    /// A hub with this phone in its list, and what the phone kept of the pairing.
    async fn paired(dir: &Scratch, signer: &SoftwareSigner) -> (DeviceStore, Paired) {
        let clock = Arc::new(ManualClock::new());
        let hub = DeviceStore::open(&dir.join("devices.json"), clock).unwrap();
        let key = signer.public_key().await.unwrap();
        let device = hub.pair("Fairphone", &key, None, Level::Create).unwrap();
        let paired = Paired {
            address: HubAddress::tunnel(17615).unwrap(),
            app: "tasks".to_owned(),
            device,
            hub: "00".repeat(16),
            name: "Fairphone".to_owned(),
        };
        (hub, paired)
    }

    #[tokio::test]
    async fn the_hub_takes_what_the_phone_signed_and_nothing_of_another_phone() {
        let dir = Scratch::new("mobile-wish");
        let signer = SoftwareSigner::random();
        let (hub, me) = paired(&dir, &signer).await;
        let body = "{\"op\":\"new\",\"title\":\"\u{e4} \\\" \\n\"}";
        let file = wish(&signer, &me, ID, body, NOW).await.unwrap();
        assert_eq!(file.path, format!("inbox/{}/{ID}.json", me.device));

        let taken = hub.wish(&file.path, file.text.as_bytes(), NOW).unwrap();
        assert_eq!(taken.device, me.device);
        assert_eq!(taken.level, Level::Create);
        assert_eq!((taken.id.as_str(), taken.at), (ID, NOW));
        assert_eq!(taken.body, body);

        // Another key that names this phone: what somebody with the token of the repository can do.
        let forged = wish(&SoftwareSigner::random(), &me, ID, body, NOW)
            .await
            .unwrap();
        assert_eq!(
            hub.wish(&forged.path, forged.text.as_bytes(), NOW),
            Err(WishRefused::Signature)
        );
    }

    #[tokio::test]
    async fn a_wish_that_no_hub_would_take_is_not_made() {
        let dir = Scratch::new("mobile-wish-limits");
        let signer = SoftwareSigner::random();
        let (hub, me) = paired(&dir, &signer).await;
        assert_eq!(
            wish(&signer, &me, "../../x-long", "{}", NOW).await,
            Err(WishError::BadId)
        );
        // The frame and the escapes count: the file has the limit, not the body.
        let quotes = "\"".repeat(MAX_BYTES / 2);
        assert_eq!(
            wish(&signer, &me, ID, &quotes, NOW).await,
            Err(WishError::TooLarge)
        );
        let fits = "x".repeat(MAX_BYTES - 512);
        let file = wish(&signer, &me, ID, &fits, NOW).await.unwrap();
        assert!(hub.wish(&file.path, file.text.as_bytes(), NOW).is_ok());
    }
}
