//! The keyring of the system: the Credential Manager on Windows, the login keychain on macOS, the Secret Service
//! (GNOME Keyring, KWallet) on Linux.

use std::fmt;

use crate::{Error, Secret, SecretKey, SecretStore};

/// The keyring of the system. Made once and kept; it holds no secret itself.
pub struct SystemStore {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    store: std::sync::Arc<keyring_core::CredentialStore>,
}

impl fmt::Debug for SystemStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SystemStore")
    }
}

impl SystemStore {
    /// The keyring of this system.
    ///
    /// # Errors
    ///
    /// [`Error::NotSupported`] on a system other than Windows, macOS and Linux; an error of the store if it cannot be
    /// opened. On Linux that is [`Error::NoAccess`] when no Secret Service answers (no session bus, as in a container
    /// or over SSH, or no keyring program): the store is opened anew once there is one.
    pub fn new() -> Result<Self, Error> {
        #[cfg(windows)]
        {
            let store = windows_native_keyring_store::Store::new().map_err(from_platform)?;
            Ok(Self { store })
        }
        #[cfg(target_os = "macos")]
        {
            let store =
                apple_native_keyring_store::keychain::Store::new().map_err(from_platform)?;
            Ok(Self { store })
        }
        #[cfg(target_os = "linux")]
        {
            // The crate has one error for everything that goes wrong here, and every cause is the same to an app:
            // nobody keeps secrets on this session.
            let store =
                zbus_secret_service_keyring_store::Store::new().map_err(|_| Error::NoAccess)?;
            Ok(Self { store })
        }
        #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
        {
            Err(Error::NotSupported)
        }
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn entry(&self, key: &SecretKey) -> Result<keyring_core::Entry, Error> {
        #[cfg(windows)]
        {
            let target = key.target();
            // `Local`: the entry stays on this PC and never roams with a domain profile (the store's default is
            // `Enterprise`).
            let modifiers = std::collections::HashMap::from([
                ("target", target.as_str()),
                ("persistence", "Local"),
            ]);
            self.store
                .build(&key.service(), key.account(), Some(&modifiers))
                .map_err(from_platform)
        }
        #[cfg(target_os = "macos")]
        {
            self.store
                .build(&key.service(), key.account(), None)
                .map_err(from_platform)
        }
        #[cfg(target_os = "linux")]
        {
            // The name the keyring program shows, the same as on Windows (the crate's own is `keyring:<user>@<service>`).
            let label = key.target();
            let modifiers = std::collections::HashMap::from([("label", label.as_str())]);
            self.store
                .build(&key.service(), key.account(), Some(&modifiers))
                .map_err(from_platform)
        }
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
impl SecretStore for SystemStore {
    fn set(&self, key: &SecretKey, secret: &Secret) -> Result<(), Error> {
        self.entry(key)?
            .set_password(secret.expose_for_use())
            .map_err(from_platform)
    }

    fn get(&self, key: &SecretKey) -> Result<Option<Secret>, Error> {
        match self.entry(key)?.get_password() {
            Ok(text) => Secret::new(text).map(Some).map_err(|_| Error::BadData),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(err) => Err(from_platform(err)),
        }
    }

    fn delete(&self, key: &SecretKey) -> Result<bool, Error> {
        match self.entry(key)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring_core::Error::NoEntry) => Ok(false),
            Err(err) => Err(from_platform(err)),
        }
    }
}

// Without a keyring `new` never returns one; the impl keeps the type usable behind `dyn SecretStore`.
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
impl SecretStore for SystemStore {
    fn set(&self, _key: &SecretKey, _secret: &Secret) -> Result<(), Error> {
        Err(Error::NotSupported)
    }

    fn get(&self, _key: &SecretKey) -> Result<Option<Secret>, Error> {
        Err(Error::NotSupported)
    }

    fn delete(&self, _key: &SecretKey) -> Result<bool, Error> {
        Err(Error::NotSupported)
    }
}

/// The kind of a store's error, without what it carries: the platform's message (it may name the entry), the bytes
/// of an unreadable secret (wiped here), the names of an invalid attribute or the matching entries.
#[cfg_attr(
    not(any(windows, target_os = "macos", target_os = "linux", test)),
    allow(dead_code)
)]
pub(crate) fn from_platform(err: keyring_core::Error) -> Error {
    use zeroize::Zeroize;
    match err {
        keyring_core::Error::NoStorageAccess(_) => Error::NoAccess,
        keyring_core::Error::BadEncoding(mut bytes) => {
            bytes.zeroize();
            Error::BadData
        }
        keyring_core::Error::BadDataFormat(mut bytes, _) => {
            bytes.zeroize();
            Error::BadData
        }
        keyring_core::Error::TooLong(..) => Error::TooLong,
        keyring_core::Error::Invalid(..) => Error::Rejected,
        keyring_core::Error::Ambiguous(_) => Error::Ambiguous,
        keyring_core::Error::NoDefaultStore | keyring_core::Error::NotSupportedByStore(_) => {
            Error::NotSupported
        }
        // `NoEntry` is an answer, not an error, where it can happen; `PlatformFailure`, `BadStoreFormat` and what a
        // later version adds are a failure of the keyring.
        _ => Error::Platform,
    }
}
