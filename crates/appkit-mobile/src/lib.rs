//! The phone side of an app's hub (the mobile basis of the kit).
//!
//! A phone app of a family (testing mobile, later the others) is a client of the hub on the PC. This crate is what
//! every such app needs between its page and that hub, written once:
//!
//! * [`way`]: the three ways to the data (Tailscale Serve, an SSH tunnel, a vault cloned on the phone) behind one
//!   description; the page knows which one is in use but never builds an address itself;
//! * [`link`]: pairing with a one-time code, the device login with a key the phone keeps (a [`link::Signer`]: the
//!   Android Keystore in an app, a key in memory in tests), the check that the hub is the one paired with,
//!   and every request with a time limit and a byte limit; the session token stays in memory;
//! * [`cache`]: the kept copy of what the hub answered, for the start and for a phone without a way to the
//!   hub; it holds only what the hub sent this device;
//! * [`state`]: what the phone keeps about its pairing, versioned and written atomically, and wholly
//!   removed on unpairing;
//! * [`secret`]: a short secret the page needs (a token), sealed with a key of the platform;
//! * [`wish`]: a write for a hub that cannot be reached, signed, to be left where the hub looks later;
//! * [`update`]: whether a published package of the app is newer, and whether the downloaded file is that package,
//!   signed with the key of the installed app;
//! * [`release`]: the published packages on GitHub: looking for one and loading it.
//!
//! The hub decides what a phone may see and do; nothing here filters or grants. What the page
//! shows comes through [`link::Link::fetch`], which only reaches the routes of the app it was made for.

pub mod cache;
pub mod link;
pub mod release;
pub mod request;
pub mod secret;
pub mod state;
pub mod update;
pub mod way;
pub mod wish;

#[cfg(feature = "net")]
pub mod net;

/// Lower-case hex of bytes.
#[must_use]
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// Is `text` exactly `bytes` bytes of lower-case hex?
#[must_use]
pub fn is_hex(text: &str, bytes: usize) -> bool {
    text.len() == bytes * 2 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}
