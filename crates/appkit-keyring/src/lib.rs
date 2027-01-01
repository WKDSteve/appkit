//! A secret per app and account in the keyring of the system.
//!
//! An app keeps a password (the SMTP account of a hub, the link of a calendar) in the keyring of the system instead of
//! a file: the Credential Manager on Windows, the login keychain on macOS, the Secret Service on Linux (GNOME Keyring,
//! KWallet). Elsewhere [`SystemStore::new`] answers [`Error::NotSupported`], and on a Linux without a Secret Service
//! [`Error::NoAccess`].
//!
//! What it does, and nothing more:
//!
//! - [`SecretStore::set`] stores a secret under a [`SecretKey`] (app and account); one that is there is replaced.
//! - [`SecretStore::get`] reads it back **for use** (to log in with it). A [`Secret`] never shows itself: its `Debug`
//!   says `Secret(<redacted>)`, it has no `Display` and no `Serialize`, and its memory is wiped when it is dropped. A
//!   page that shows whether a password is set asks [`SecretStore::is_set`], never `get`.
//! - [`SecretStore::delete`] removes it.
//!
//! An [`Error`] is a short sentence of its own words only: it never carries the secret, the account (often a user name
//! or a mail address), the app or a host, and it has no `source` that could. The platform's own error is dropped.
//!
//! The calls block (the keyring is a system call, on macOS and Linux it may ask the user); an async caller runs them in
//! `spawn_blocking`.
//!
//! Tests of an app use [`MemoryStore`], the same contract without the system; [`MemoryStore::unavailable`] answers
//! every call with [`Error::NoAccess`].

use std::fmt;

use zeroize::Zeroizing;

mod memory;
mod system;

pub use memory::MemoryStore;
pub use system::SystemStore;

/// The longest app name in bytes (an app's `AppIdentity::app`, such as `tasks-desktop`).
pub const MAX_APP_LEN: usize = 64;
/// The longest account in bytes (Windows allows 513 characters for the user of a credential).
pub const MAX_ACCOUNT_LEN: usize = 256;
/// The longest secret in bytes of UTF-8. Windows keeps at most 2560 bytes and stores the secret as UTF-16 (two bytes
/// per unit, and a string never has more UTF-16 units than UTF-8 bytes), so 1024 bytes always fit.
pub const MAX_SECRET_LEN: usize = 1024;

/// Where a secret lives: the app (`tasks-desktop`) and the account within the app (`smtp`, or the user name of the
/// mail account). Both are checked when the key is made, so a store never sees a name it would refuse or misread.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct SecretKey {
    app: String,
    account: String,
}

impl SecretKey {
    /// A key for `account` of `app`.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidApp`] unless `app` is 1 to [`MAX_APP_LEN`] bytes of `a-z`, `0-9` and `-` that starts with a
    /// letter; [`Error::InvalidAccount`] unless `account` is 1 to [`MAX_ACCOUNT_LEN`] bytes without a control
    /// character and without leading or trailing white space.
    pub fn new(app: &str, account: &str) -> Result<Self, Error> {
        let app_ok = !app.is_empty()
            && app.len() <= MAX_APP_LEN
            && app.starts_with(|c: char| c.is_ascii_lowercase())
            && app
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if !app_ok {
            return Err(Error::InvalidApp);
        }
        let account_ok = !account.is_empty()
            && account.len() <= MAX_ACCOUNT_LEN
            && account.trim() == account
            && !account.chars().any(char::is_control);
        if !account_ok {
            return Err(Error::InvalidAccount);
        }
        Ok(Self {
            app: app.to_owned(),
            account: account.to_owned(),
        })
    }

    /// The app of the key.
    #[must_use]
    pub fn app(&self) -> &str {
        &self.app
    }

    /// The account of the key.
    #[must_use]
    pub fn account(&self) -> &str {
        &self.account
    }

    /// The service of the entry in the store: `appkit/<app>`.
    #[cfg(any(windows, target_os = "macos", target_os = "linux", test))]
    pub(crate) fn service(&self) -> String {
        format!("appkit/{}", self.app)
    }

    /// The one name of the entry on Windows, and the one a Linux keyring shows: `appkit/<app>/<account>`. The app holds no `/`, so two keys never share
    /// it (the store's own default, `<user>.<service>`, does for `a.b` + `c` and `a` + `b.c`).
    #[cfg(any(windows, target_os = "linux", test))]
    pub(crate) fn target(&self) -> String {
        format!("appkit/{}/{}", self.app, self.account)
    }
}

impl fmt::Debug for SecretKey {
    // The account is often a user name or a mail address: a key in a log says only its app.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretKey")
            .field("app", &self.app)
            .field("account", &"<redacted>")
            .finish()
    }
}

/// A secret, to be used and never shown. Its memory is wiped when it is dropped. It has no `PartialEq`: a comparison
/// of secrets would not take constant time, and nothing of the kit compares them.
#[derive(Clone)]
pub struct Secret(Zeroizing<String>);

impl Secret {
    /// A secret from the text a user typed.
    ///
    /// # Errors
    ///
    /// [`Error::InvalidSecret`] if it is empty (delete instead) or holds a NUL; [`Error::TooLong`] if it is longer
    /// than [`MAX_SECRET_LEN`] bytes. The text is wiped in both cases.
    pub fn new(text: String) -> Result<Self, Error> {
        let text = Zeroizing::new(text);
        if text.is_empty() || text.contains('\0') {
            return Err(Error::InvalidSecret);
        }
        if text.len() > MAX_SECRET_LEN {
            return Err(Error::TooLong);
        }
        Ok(Self(text))
    }

    /// The secret, to log in with it or to hand it to a client. Not to show, log or send to a page.
    #[must_use]
    pub fn expose_for_use(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(<redacted>)")
    }
}

/// What went wrong. Every text is fixed: no secret, account, app, host or error of the platform is in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Error {
    /// This system has no keyring the kit can use (neither Windows, macOS nor Linux).
    NotSupported,
    /// The keyring could not be reached or refused the call (locked, or the user said no).
    NoAccess,
    /// The keyring failed.
    Platform,
    /// The keyring refused the name or the secret.
    Rejected,
    /// The secret is longer than the keyring keeps.
    TooLong,
    /// The stored secret is not text (written by another program).
    BadData,
    /// More than one entry matches the key.
    Ambiguous,
    /// The app name is not a valid name.
    InvalidApp,
    /// The account is not a valid name.
    InvalidAccount,
    /// The secret is empty or holds a NUL.
    InvalidSecret,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotSupported => "the keyring of this system is not supported",
            Self::NoAccess => "the keyring could not be reached or refused access",
            Self::Platform => "the keyring failed",
            Self::Rejected => "the keyring refused the entry",
            Self::TooLong => "the secret is too long for the keyring",
            Self::BadData => "the stored secret is not readable text",
            Self::Ambiguous => "more than one keyring entry matches",
            Self::InvalidApp => "the app name is not valid",
            Self::InvalidAccount => "the account name is not valid",
            Self::InvalidSecret => "the secret is empty or holds a NUL",
        })
    }
}

impl std::error::Error for Error {}

/// A keyring: the system's ([`SystemStore`]) or one in memory for tests ([`MemoryStore`]).
pub trait SecretStore: Send + Sync {
    /// Stores `secret` under `key`; a secret that is there is replaced.
    ///
    /// # Errors
    ///
    /// The store could not keep it (see [`Error`]).
    fn set(&self, key: &SecretKey, secret: &Secret) -> Result<(), Error>;

    /// The secret under `key`, for use; `None` if there is none.
    ///
    /// # Errors
    ///
    /// The store could not be read (see [`Error`]).
    fn get(&self, key: &SecretKey) -> Result<Option<Secret>, Error>;

    /// Removes the secret under `key`; `true` if there was one.
    ///
    /// # Errors
    ///
    /// The store could not remove it (see [`Error`]).
    fn delete(&self, key: &SecretKey) -> Result<bool, Error>;

    /// Whether a secret is stored under `key`, for a page that says "set" or "not set". The secret is read and wiped
    /// at once; it never leaves this call.
    ///
    /// # Errors
    ///
    /// The store could not be read (see [`Error`]).
    fn is_set(&self, key: &SecretKey) -> Result<bool, Error> {
        self.get(key).map(|found| found.is_some())
    }
}

#[cfg(test)]
mod tests;
