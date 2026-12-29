//! A wish: a write of a phone that cannot reach its hub, left as a file where the hub looks later (the mirror
//! repository of the app).
//!
//! Whoever can write to that place can leave a file there, so the place proves nothing: a wish names the device it is
//! of and is signed with the login key of that device. The phone writes one with `appkit_mobile::wish`, the hub
//! checks it with `appkit_hub::devices::DeviceStore::wish`; what both have to agree on is here, once.
//!
//! The signature covers the device, the id, the time and the body, and with the first two the place of the file: a
//! wish cannot be moved to another device or come back under another id. It can come back under its own: the hub that
//! carries wishes out remembers the ids it has handled for at least [`MAX_AGE`]; an older wish is refused.

use std::fmt::Write as _;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The form of the file, and the first line of what is signed.
pub const SCHEMA: &str = "appkit-wish/1";
/// The largest file of a wish.
pub const MAX_BYTES: usize = 64 * 1024;
/// The longest a wish waits for its hub.
pub const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);
/// How far the clock of a phone may be ahead of the hub's.
pub const MAX_AHEAD: Duration = Duration::from_secs(24 * 3600);

/// The file of a wish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wish {
    pub schema: String,
    /// The id the hub gave the device at pairing.
    pub device: String,
    /// The id of the write (`clientOpId` of the queue of the page).
    pub id: String,
    /// When the phone signed it, seconds since 1970 by its own clock.
    pub at: u64,
    /// What the page would have sent to the hub, as text: signed as it is, so no other spelling of the same JSON.
    pub body: String,
    /// ECDSA P-256 / SHA-256 of [`message`]: `r` and `s` (64 bytes), lower-case hex.
    pub signature: String,
}

/// Is `id` one the queue of the page makes: 8 to 64 letters, digits and `-`? It becomes a file name.
#[must_use]
pub fn id_ok(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn device_ok(device: &str) -> bool {
    device.len() == 32
        && device
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn place(folder: &str, device: &str, id: &str) -> Option<String> {
    (device_ok(device) && id_ok(id)).then(|| format!("{folder}/{device}/{id}.json"))
}

/// Where the wish lies in the repository. `None` for a device or an id that is none.
#[must_use]
pub fn inbox_path(device: &str, id: &str) -> Option<String> {
    place("inbox", device, id)
}

/// Where the hub writes what came of it. `None` as for [`inbox_path`].
#[must_use]
pub fn result_path(device: &str, id: &str) -> Option<String> {
    place("results", device, id)
}

/// What the device signs.
#[must_use]
pub fn message(device: &str, id: &str, at: u64, body: &str) -> String {
    let mut text = format!("{SCHEMA}\n{device}\n{id}\n{at}\n");
    for byte in Sha256::digest(body.as_bytes()) {
        let _ = write!(text, "{byte:02x}");
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEVICE: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn a_place_is_made_of_a_device_and_an_id_only() {
        assert_eq!(
            inbox_path(DEVICE, "01JGABCD-x").as_deref(),
            Some("inbox/0123456789abcdef0123456789abcdef/01JGABCD-x.json")
        );
        assert_eq!(
            result_path(DEVICE, "01JGABCD-x").as_deref(),
            Some("results/0123456789abcdef0123456789abcdef/01JGABCD-x.json")
        );
        for id in [
            "",
            "short",
            "../../../x",
            "a/b/c/d/e",
            "with space",
            "abcdefgh.json",
        ] {
            assert!(inbox_path(DEVICE, id).is_none(), "{id:?}");
        }
        assert!(inbox_path(DEVICE, &"a".repeat(65)).is_none());
        for device in ["", "..", "0123456789ABCDEF0123456789ABCDEF", &DEVICE[1..]] {
            assert!(inbox_path(device, "01JGABCD").is_none(), "{device:?}");
        }
    }

    /// Fixed: a phone and a hub of different versions have to make the same text.
    #[test]
    fn the_message_is_this_text() {
        assert_eq!(
            message(DEVICE, "01JGABCD", 1_798_500_000, "{}"),
            "appkit-wish/1\n0123456789abcdef0123456789abcdef\n01JGABCD\n1798500000\n\
             44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
        );
    }
}
