//! A short secret the page of the app needs (the token of a repository on GitHub), kept sealed on the phone.
//!
//! The key that seals it is the platform's (a [`Sealer`]: an AES key in the Android Keystore that cannot be exported;
//! a key in memory in tests). What lies in the file is the sealed bytes only, bound to the name of the secret, so a
//! file put in the place of another one does not open. Nothing of it is logged, and no error holds any of it.
//!
//! What cannot be opened any more (the key is gone after a restore on another phone, the file was changed or cut off)
//! counts as no secret and is removed: the app asks for it again, once, rather than failing at every start. A
//! platform that only could not do it now is an error, and the file stays.

use std::io::{Error, ErrorKind, Read as _};
use std::path::{Path, PathBuf};

use appkit_core::fs::{replace_with, Rights};

/// The longest secret that is kept, in bytes: a token, not a document.
pub const MAX_SECRET: usize = 4096;
/// The most a sealed one may be when it is read: the secret with what a sealer adds.
const MAX_SEALED: usize = MAX_SECRET + 256;

/// Why a sealer did not do it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SealError {
    /// These bytes cannot be opened, now or later: the key is not there any more, or they are not what it sealed under
    /// this name.
    Gone,
    /// The platform could not do it now.
    Failed,
}

/// What seals a secret under a name, with a key that never leaves the platform. Each name has a key of its own. The
/// calls block: off the async runtime.
pub trait Sealer: Send + Sync {
    /// Seal `plain` under `name`; the key is made first when there is none.
    ///
    /// # Errors
    ///
    /// [`SealError::Failed`].
    fn seal(&self, name: &str, plain: &[u8]) -> Result<Vec<u8>, SealError>;

    /// The bytes that were sealed under `name`.
    ///
    /// # Errors
    ///
    /// [`SealError::Gone`], [`SealError::Failed`].
    fn open(&self, name: &str, sealed: &[u8]) -> Result<Vec<u8>, SealError>;

    /// Remove the key of `name`: nothing it sealed opens any more. A key that is not there is no error.
    ///
    /// # Errors
    ///
    /// [`SealError::Failed`] when it is still there.
    fn forget(&self, name: &str) -> Result<(), SealError>;
}

/// The file of one secret, in the app's private data folder (excluded from backups by the app's manifest).
#[derive(Debug, Clone)]
pub struct SecretFile {
    path: PathBuf,
    name: String,
}

impl SecretFile {
    /// The secret `name` (`github`) in the file `path`.
    ///
    /// # Panics
    ///
    /// When `name` is not lower-case letters, digits and `-` (at most 32): it names a key of the platform.
    #[must_use]
    pub fn new(path: impl Into<PathBuf>, name: &str) -> Self {
        assert!(
            (1..=32).contains(&name.len())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "the name of a secret is a short lower-case word, not {name:?}"
        );
        Self {
            path: path.into(),
            name: name.to_owned(),
        }
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Keep `secret`, in place of the one before.
    ///
    /// # Errors
    ///
    /// `InvalidInput` for one that is empty, too long or holds a control character (a line break that was pasted with
    /// it); else it could not be sealed or written, and the one before is still there.
    pub fn save(&self, sealer: &dyn Sealer, secret: &str) -> std::io::Result<()> {
        if !fits(secret) {
            return Err(Error::new(
                ErrorKind::InvalidInput,
                "this is not a secret that can be kept",
            ));
        }
        let sealed = sealer
            .seal(&self.name, secret.as_bytes())
            .map_err(|_| Error::other("the secret could not be sealed"))?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        replace_with(&self.path, sealed, Rights::Owner)?;
        Ok(())
    }

    /// The kept secret; `None` when there is none, or when it cannot be opened any more (then it is removed).
    ///
    /// # Errors
    ///
    /// The file cannot be read or removed, or the platform could not open it now: the secret is still there.
    pub fn load(&self, sealer: &dyn Sealer) -> std::io::Result<Option<String>> {
        let file = match std::fs::File::open(&self.path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
            Ok(file) => file,
        };
        let mut sealed = Vec::new();
        file.take(MAX_SEALED as u64 + 1).read_to_end(&mut sealed)?;
        let opened = if sealed.len() > MAX_SEALED {
            Err(SealError::Gone)
        } else {
            sealer.open(&self.name, &sealed)
        };
        let secret = match opened {
            Ok(plain) => String::from_utf8(plain).ok().filter(|s| fits(s)),
            Err(SealError::Gone) => None,
            Err(SealError::Failed) => {
                return Err(Error::other("the secret could not be opened now"));
            }
        };
        if secret.is_none() {
            self.forget(sealer)?;
        }
        Ok(secret)
    }

    /// Forget the secret: the file (and a half written one beside it) is removed, and the key that opens it. The key
    /// goes also when the file does not, so that what is left opens nowhere.
    ///
    /// # Errors
    ///
    /// One of the two is still there.
    pub fn forget(&self, sealer: &dyn Sealer) -> std::io::Result<()> {
        let key = sealer
            .forget(&self.name)
            .map_err(|_| Error::other("the key of the secret is still there"));
        match std::fs::remove_file(&self.path) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        appkit_core::fs::remove_temps(&self.path)?;
        key
    }
}

fn fits(secret: &str) -> bool {
    (1..=MAX_SECRET).contains(&secret.len()) && !secret.chars().any(char::is_control)
}

/// Keys in memory: for tests and a desktop preview. Never for a phone.
#[cfg(any(test, feature = "software-signer"))]
#[derive(Default)]
pub struct SoftwareSealer(std::sync::Mutex<std::collections::BTreeMap<String, [u8; 32]>>);

#[cfg(any(test, feature = "software-signer"))]
impl SoftwareSealer {
    fn keys(&self) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<String, [u8; 32]>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

#[cfg(any(test, feature = "software-signer"))]
fn cipher(key: &[u8; 32]) -> aes_gcm::Aes256Gcm {
    use aes_gcm::aead::KeyInit as _;
    aes_gcm::Aes256Gcm::new(key.into())
}

/// The same bytes as the Android side writes (`Sealed.kt`): a version, the nonce, the text with its tag; the name is
/// authenticated with them.
#[cfg(any(test, feature = "software-signer"))]
impl Sealer for SoftwareSealer {
    fn seal(&self, name: &str, plain: &[u8]) -> Result<Vec<u8>, SealError> {
        use aes_gcm::aead::{Aead as _, Payload};
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| SealError::Failed)?;
        let key = {
            let mut keys = self.keys();
            if let Some(key) = keys.get(name) {
                *key
            } else {
                let mut key = [0u8; 32];
                getrandom::fill(&mut key).map_err(|_| SealError::Failed)?;
                keys.insert(name.to_owned(), key);
                key
            }
        };
        let payload = Payload {
            msg: plain,
            aad: name.as_bytes(),
        };
        let sealed = cipher(&key)
            .encrypt(&nonce.into(), payload)
            .map_err(|_| SealError::Failed)?;
        Ok([&[1u8][..], &nonce, &sealed].concat())
    }

    fn open(&self, name: &str, sealed: &[u8]) -> Result<Vec<u8>, SealError> {
        use aes_gcm::aead::{Aead as _, Payload};
        let key = *self.keys().get(name).ok_or(SealError::Gone)?;
        let (nonce, msg) = sealed
            .strip_prefix(&[1u8])
            .and_then(|rest| rest.split_first_chunk::<12>())
            .ok_or(SealError::Gone)?;
        let payload = Payload {
            msg,
            aad: name.as_bytes(),
        };
        cipher(&key)
            .decrypt(&(*nonce).into(), payload)
            .map_err(|_| SealError::Gone)
    }

    fn forget(&self, name: &str) -> Result<(), SealError> {
        self.keys().remove(name);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_scratch::Scratch;

    const TOKEN: &str = "github_pat_11ABCDEF0123456789";

    fn of(dir: &Scratch, name: &str) -> SecretFile {
        SecretFile::new(dir.join(format!("{name}.sealed")), name)
    }

    /// The platform that cannot do it now.
    struct Busy;
    impl Sealer for Busy {
        fn seal(&self, _: &str, _: &[u8]) -> Result<Vec<u8>, SealError> {
            Err(SealError::Failed)
        }
        fn open(&self, _: &str, _: &[u8]) -> Result<Vec<u8>, SealError> {
            Err(SealError::Failed)
        }
        fn forget(&self, _: &str) -> Result<(), SealError> {
            Err(SealError::Failed)
        }
    }

    #[test]
    fn a_secret_is_kept_sealed_read_back_and_forgotten_with_its_key() {
        let dir = Scratch::new("mobile-secret");
        let (file, keys) = (of(&dir, "github"), SoftwareSealer::default());
        assert_eq!(file.load(&keys).unwrap(), None);
        file.save(&keys, TOKEN).unwrap();
        assert!(appkit_core::fs::is_owner_only(file.path()).unwrap());
        let first = std::fs::read(file.path()).unwrap();
        assert!(!first
            .windows(6)
            .any(|w| TOKEN.as_bytes().windows(6).any(|t| t == w)));
        assert_eq!(file.load(&keys).unwrap().as_deref(), Some(TOKEN));
        // Sealed anew the bytes are others: no nonce comes twice.
        file.save(&keys, TOKEN).unwrap();
        assert_ne!(std::fs::read(file.path()).unwrap(), first);
        file.save(&keys, "another").unwrap();
        assert_eq!(file.load(&keys).unwrap().as_deref(), Some("another"));

        std::fs::write(dir.join("github.sealed.12.3.tmp"), "half").unwrap();
        file.forget(&keys).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        // A copy of the file from before opens nowhere.
        assert_eq!(keys.open("github", &first), Err(SealError::Gone));
        file.forget(&keys).unwrap();
    }

    #[test]
    fn what_cannot_be_opened_any_more_is_no_secret_and_is_gone_the_next_time() {
        let dir = Scratch::new("mobile-secret-gone");
        let keys = SoftwareSealer::default();
        let file = of(&dir, "github");
        let sealed = |keys: &SoftwareSealer| {
            file.save(keys, TOKEN).unwrap();
            std::fs::read(file.path()).unwrap()
        };
        let good = sealed(&keys);
        let mut flipped = good.clone();
        *flipped.last_mut().unwrap() ^= 1;
        let mut version = good.clone();
        version[0] = 2;
        let mut long = good.clone();
        long.resize(MAX_SEALED + 1, 0);
        for bad in [flipped, version, long, good[..20].to_vec(), Vec::new()] {
            sealed(&keys);
            std::fs::write(file.path(), &bad).unwrap();
            assert_eq!(file.load(&keys).unwrap(), None, "{} bytes", bad.len());
            assert!(!file.path().exists());
        }
        // Another phone: the file came along, the key did not.
        sealed(&keys);
        assert_eq!(file.load(&SoftwareSealer::default()).unwrap(), None);
        assert!(!file.path().exists());
        // The sealed bytes of another secret, under this name.
        let other = of(&dir, "mirror");
        other.save(&keys, "secret of the mirror").unwrap();
        sealed(&keys);
        std::fs::copy(other.path(), file.path()).unwrap();
        assert_eq!(file.load(&keys).unwrap(), None);
        assert_eq!(
            other.load(&keys).unwrap().as_deref(),
            Some("secret of the mirror")
        );
    }

    /// What `Sealed.kt` made of "token" under the name `github` with the key 00 01 .. 1f: both sides write one form.
    #[test]
    fn the_bytes_of_the_android_side_open_here() {
        let hex = "01824d8af210a38a54c06681c521b804aef5724675cc613814544b96b26aaee9b5fa";
        let sealed: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        let keys = SoftwareSealer::default();
        let key = std::array::from_fn(|i| u8::try_from(i).unwrap());
        keys.keys().insert("github".to_owned(), key);
        assert_eq!(keys.open("github", &sealed).unwrap(), b"token");
    }

    #[test]
    fn a_platform_that_cannot_do_it_now_costs_no_secret() {
        let dir = Scratch::new("mobile-secret-busy");
        let (file, keys) = (of(&dir, "github"), SoftwareSealer::default());
        file.save(&keys, TOKEN).unwrap();
        assert!(file.save(&Busy, "another").is_err());
        assert!(file.load(&Busy).is_err());
        assert_eq!(file.load(&keys).unwrap().as_deref(), Some(TOKEN));
        // Forgotten as far as it goes, and said.
        assert!(file.forget(&Busy).is_err());
        assert!(!file.path().exists());
    }

    #[test]
    fn only_a_short_text_without_control_characters_is_kept_and_no_error_repeats_it() {
        let dir = Scratch::new("mobile-secret-fits");
        let (file, keys) = (of(&dir, "github"), SoftwareSealer::default());
        for bad in ["", "tok\nen", "token\0", &"x".repeat(MAX_SECRET + 1)] {
            let error = file.save(&keys, bad).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::InvalidInput);
            assert!(bad.is_empty() || !error.to_string().contains(bad));
        }
        assert!(!file.path().exists());
        let most = "x".repeat(MAX_SECRET);
        file.save(&keys, &most).unwrap();
        assert_eq!(file.load(&keys).unwrap(), Some(most));
        // Sealed by something else than `save`: held to the same.
        std::fs::write(file.path(), keys.seal("github", b"a\nb").unwrap()).unwrap();
        assert_eq!(file.load(&keys).unwrap(), None);
        for name in ["", "Git", "a/b", "a.b", &"a".repeat(33)] {
            let named = std::panic::catch_unwind(|| SecretFile::new("x", name));
            assert!(named.is_err(), "{name:?}");
        }
    }
}
