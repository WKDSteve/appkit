//! Devices: a phone (or any other browser that installs an app's page) is paired once and from then on proves itself
//! with a key of its own, so that it never needs a pairing code again.
//!
//! At pairing the page makes an ECDSA P-256 key pair that WebCrypto keeps non-extractable (a script of the page can
//! sign with it, nobody can read it out) and sends the public half with the one-time pairing code. The hub keeps the
//! public key in a list of devices, in a file of the settings (`devices.json`), so the pairing outlives a restart.
//! To open a session the page asks for a challenge (random, one use, short-lived, bound to the device) and signs it
//! together with the origin it speaks to; the hub checks the signature against the key it keeps. A revoked device is
//! gone from the list, and its open sessions are closed.
//!
//! Nothing secret is in the file: public keys, names the person gave and times. A key never leaves the device.
//!
//! Each device has a level: read, create, change, trigger. A new device gets the app's default (`create`
//! unless the app says otherwise; never `trigger`); the PC raises or lowers it. A route the app released for devices
//! names the level it needs, and the guard checks it per request. `trigger` (something with an effect beyond the vault:
//! a run on the PC) also needs a confirmation on the device for each request: a second key, which the phone keeps bound
//! to its biometrics or its lock, signs the request itself (its method, path and body) with a fresh
//! challenge. A device paired without that key cannot trigger, whatever its level.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use appkit_core::authn::{Clock, Secret};
use appkit_core::wish::{self, Wish};
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};

/// The most devices one hub keeps.
pub const MAX_DEVICES: usize = 16;
/// How long a challenge may be answered.
pub const CHALLENGE_TTL: Duration = Duration::from_secs(60);
/// The most challenges open at once (the oldest goes first).
const MAX_CHALLENGES: usize = 64;
/// The longest name a device may have, in characters.
pub const MAX_NAME: usize = 40;
/// The most the file may be when it is read.
const MAX_FILE_BYTES: u64 = 64 * 1024;
/// Bytes of a device id and of a challenge.
const ID_BYTES: usize = 16;
const CHALLENGE_BYTES: usize = 32;

/// What a device signs to open a session: a fixed word, the origin it speaks to, its id and the challenge.
#[must_use]
pub fn login_message(origin: &str, device: &str, challenge: &str) -> String {
    format!("appkit-device-login/1\n{origin}\n{device}\n{challenge}")
}

/// What the confirmation key of a device signs to trigger one request: a fixed word, the origin, the device, a fresh
/// challenge, the method with the path and query, and the SHA-256 of the body (hex). A confirmation is good for exactly
/// this request, once.
#[must_use]
pub fn confirm_message(
    origin: &str,
    device: &str,
    challenge: &str,
    method: &str,
    path_and_query: &str,
    body_sha256: &str,
) -> String {
    format!(
        "appkit-device-confirm/1\n{origin}\n{device}\n{challenge}\n{method} {path_and_query}\n{body_sha256}"
    )
}

/// A wish the hub knows the device of ([`DeviceStore::wish`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedWish {
    pub device: String,
    /// The level the device has now, not the one it had when it signed.
    pub level: Level,
    pub id: String,
    /// When the phone signed it, by its own clock.
    pub at: u64,
    /// What the page of the phone would have sent. The person's device signed it; what is in it is still checked as
    /// the body of a request is.
    pub body: String,
}

/// Why a wish is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WishRefused {
    TooLarge,
    /// Not the file of a wish, or of a form this hub does not know.
    Form,
    /// It lies at another place than the one of its device and id.
    Place,
    /// No device with this id is paired (any more).
    Device,
    /// Not signed by the device it names.
    Signature,
    /// Signed too long ago, or in the future.
    Time,
}

/// What a device may do, from the least to the most. The guard compares the level of the device with the
/// level a route needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Read what is released for devices.
    Read,
    /// Also create (a new entry, an answer to a question).
    Create,
    /// Also change (a status, a field).
    Change,
    /// Also start something on the PC, each time with a confirmation on the device.
    Trigger,
}

impl Level {
    /// The level a word names (`read`, `create`, `change`, `trigger`).
    #[must_use]
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "read" => Some(Self::Read),
            "create" => Some(Self::Create),
            "change" => Some(Self::Change),
            "trigger" => Some(Self::Trigger),
            _ => None,
        }
    }

    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Create => "create",
            Self::Change => "change",
            Self::Trigger => "trigger",
        }
    }
}

/// The level of a device the file names none for (paired before there were levels): the kit's default.
fn default_level() -> Level {
    Level::Create
}

/// One device as the file keeps it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Stored {
    id: String,
    name: String,
    /// The public key, SEC1 uncompressed (65 bytes), as lower-case hex.
    key: String,
    /// Seconds since 1970.
    paired: u64,
    last_used: Option<u64>,
    #[serde(default = "default_level")]
    level: Level,
    /// The public key that confirms a trigger (bound to the device's biometrics or lock), as `key`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confirm_key: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct File {
    schema: u32,
    /// The id of this hub, made once with the list: a device sends nothing to a hub that names another.
    /// A list written before it was there gets one when it is opened.
    #[serde(default)]
    hub: Option<String>,
    devices: Vec<Stored>,
}

/// A device as the person sees it on the PC: no key.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub paired: u64,
    pub last_used: Option<u64>,
    pub level: Level,
    /// Whether the device has a key to confirm a trigger.
    pub confirm: bool,
}

/// Why a pairing was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairError {
    /// The name is empty, too long or holds a control or hidden character.
    BadName,
    /// The key is not a P-256 public key.
    BadKey,
    /// The list is full: revoke a device first.
    Full,
    /// The same key is paired already.
    Known,
    /// The list could not be written (nothing was paired).
    Io,
    /// The system has no random source.
    Random,
}

struct Challenge {
    device: String,
    value: String,
    until: Duration,
}

/// The devices of a hub and the challenges open for them.
pub struct DeviceStore {
    path: PathBuf,
    /// The id of this hub (`hub_id`).
    hub: String,
    clock: Arc<dyn Clock>,
    devices: Mutex<Vec<Stored>>,
    challenges: Mutex<Vec<Challenge>>,
    /// The codes devices paired with in this run of the hub, each with the id it gave: a command that showed one asks
    /// whether its phone came ([`Self::paired_with`]). They are spent.
    spent: Mutex<Vec<(String, String)>>,
}

/// How many spent codes are kept: a command asks within minutes.
const MAX_SPENT: usize = 16;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn is_hex(text: &str, bytes: usize) -> bool {
    text.len() == bytes * 2 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// A name the person gave the device: trimmed, one line, printable, no hidden or reordering characters.
pub(crate) fn clean_name(name: &str) -> Option<String> {
    let name = name.trim();
    let hidden = |c: char| {
        c.is_control()
            || matches!(c as u32, 0xAD | 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x2069 | 0xFEFF)
    };
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(hidden) {
        return None;
    }
    Some(name.to_owned())
}

/// A public key as the page sends it: SEC1 uncompressed P-256 (65 bytes) in lower-case hex.
fn parse_key(hex: &str) -> Option<VerifyingKey> {
    if !is_hex(hex, 65) {
        return None;
    }
    VerifyingKey::from_sec1_bytes(&decode_hex(hex)?).ok()
}

fn valid(stored: &Stored) -> bool {
    is_hex(&stored.id, ID_BYTES)
        && clean_name(&stored.name).as_deref() == Some(stored.name.as_str())
        && parse_key(&stored.key).is_some()
        && stored
            .confirm_key
            .as_deref()
            .is_none_or(|k| parse_key(k).is_some() && k != stored.key)
}

/// Would this name and key be taken for a pairing? Checked before the one-time code is spent.
///
/// # Errors
///
/// [`PairError::BadName`] or [`PairError::BadKey`].
pub fn check_pairing(name: &str, key: &str, confirm_key: Option<&str>) -> Result<(), PairError> {
    clean_name(name).ok_or(PairError::BadName)?;
    parse_key(key).ok_or(PairError::BadKey)?;
    match confirm_key {
        Some(k) if parse_key(k).is_none() || k == key => Err(PairError::BadKey),
        _ => Ok(()),
    }
}

impl DeviceStore {
    /// The devices kept in `path`; none when the file is not there yet.
    ///
    /// # Errors
    ///
    /// The file is there but cannot be read, is larger than allowed, or is not a list of devices: the hub does not
    /// start rather than forget (or half read) the devices it trusts.
    pub fn open(path: &Path, clock: Arc<dyn Clock>) -> std::io::Result<Self> {
        let new_id = || {
            Secret::generate(ID_BYTES)
                .map(|s| s.to_hex())
                .map_err(|_| std::io::Error::other("the system has no random source"))
        };
        let (hub, devices, write) = match std::fs::metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (new_id()?, Vec::new(), false),
            Err(e) => return Err(e),
            Ok(meta) => {
                if meta.len() > MAX_FILE_BYTES {
                    return Err(std::io::Error::other(
                        "the list of devices is larger than allowed",
                    ));
                }
                let text = std::fs::read_to_string(path)?;
                let file: File = serde_json::from_str(&text).map_err(|e| {
                    std::io::Error::other(format!("the list of devices cannot be read: {e}"))
                })?;
                if file.schema != 1
                    || file.devices.len() > MAX_DEVICES
                    || !file.devices.iter().all(valid)
                    || file.hub.as_deref().is_some_and(|h| !is_hex(h, ID_BYTES))
                {
                    return Err(std::io::Error::other(
                        "the list of devices is not one this hub knows",
                    ));
                }
                match file.hub {
                    Some(hub) => (hub, file.devices, false),
                    None => (new_id()?, file.devices, true),
                }
            }
        };
        let store = Self {
            path: path.to_owned(),
            hub,
            clock,
            devices: Mutex::new(devices),
            challenges: Mutex::new(Vec::new()),
            spent: Mutex::new(Vec::new()),
        };
        // A list of an older hub keeps its id from now on: written at once, or the hub does not start (a new id at
        // every start would make every device pair again).
        if write {
            store.persist(&lock(&store.devices))?;
        }
        Ok(store)
    }

    /// The id of this hub: random, made once, kept with the list. Pairing and every challenge name it, so a device
    /// can tell that it speaks to the hub it paired with before it signs anything.
    #[must_use]
    pub fn hub_id(&self) -> &str {
        &self.hub
    }

    /// Write the list in one step: a crash leaves the old list or the new one.
    fn persist(&self, devices: &[Stored]) -> std::io::Result<()> {
        let text = serde_json::to_string_pretty(&File {
            schema: 1,
            hub: Some(self.hub.clone()),
            devices: devices.to_vec(),
        })
        .map_err(std::io::Error::other)?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        appkit_core::fs::replace(&self.path, text)?;
        Ok(())
    }

    /// Would [`DeviceStore::pair`] take such a device now, once the `promised` ones (their keys and confirm keys,
    /// approved and not added yet) are in? Asked before a pairing request is approved.
    ///
    /// # Errors
    ///
    /// The [`PairError`] that pairing would give for a bad value, a known key or a full list.
    pub fn admits(
        &self,
        name: &str,
        key: &str,
        confirm_key: Option<&str>,
        promised: &[(&str, Option<&str>)],
    ) -> Result<(), PairError> {
        check_pairing(name, key, confirm_key)?;
        let devices = lock(&self.devices);
        let known = |k: &str| {
            devices
                .iter()
                .any(|d| d.key == k || d.confirm_key.as_deref() == Some(k))
                || promised.iter().any(|(p, c)| *p == k || *c == Some(k))
        };
        if known(key) || confirm_key.is_some_and(known) {
            return Err(PairError::Known);
        }
        if devices.len() + promised.len() >= MAX_DEVICES {
            return Err(PairError::Full);
        }
        Ok(())
    }

    /// Pair a device: its name and public key (SEC1 uncompressed, hex). Returns the new device's id.
    ///
    /// # Errors
    ///
    /// [`PairError`]: what was wrong; nothing is kept then.
    pub fn pair(
        &self,
        name: &str,
        key: &str,
        confirm_key: Option<&str>,
        level: Level,
    ) -> Result<String, PairError> {
        check_pairing(name, key, confirm_key)?;
        let name = clean_name(name).ok_or(PairError::BadName)?;
        let id = Secret::generate(ID_BYTES)
            .map_err(|_| PairError::Random)?
            .to_hex();
        let mut devices = lock(&self.devices);
        let known = |k: &str| {
            devices
                .iter()
                .any(|d| d.key == k || d.confirm_key.as_deref() == Some(k))
        };
        if known(key) || confirm_key.is_some_and(known) {
            return Err(PairError::Known);
        }
        if devices.len() >= MAX_DEVICES {
            return Err(PairError::Full);
        }
        let mut next = devices.clone();
        next.push(Stored {
            id: id.clone(),
            name,
            key: key.to_owned(),
            paired: unix_now(),
            last_used: None,
            // Trigger is never a default: the PC grants it to one device at a time.
            level: level.min(Level::Change),
            confirm_key: confirm_key.map(str::to_owned),
        });
        self.persist(&next).map_err(|_| PairError::Io)?;
        *devices = next;
        Ok(id)
    }

    /// Keep that `device` paired with `code`, which is spent.
    pub(crate) fn note_code(&self, code: &str, device: &str) {
        let mut spent = lock(&self.spent);
        if spent.len() >= MAX_SPENT {
            spent.remove(0);
        }
        spent.push((code.to_owned(), device.to_owned()));
    }

    /// The name of the device that paired with `code` in this run of the hub, while it is paired.
    #[must_use]
    pub fn paired_with(&self, code: &str) -> Option<String> {
        let id = lock(&self.spent)
            .iter()
            .find(|(spent, _)| spent == code)
            .map(|(_, id)| id.clone())?;
        lock(&self.devices)
            .iter()
            .find(|d| d.id == id)
            .map(|d| d.name.clone())
    }

    /// A challenge for a device to sign. An id that is not paired gets one too (it is never accepted): the answer
    /// does not tell which ids exist.
    ///
    /// # Errors
    ///
    /// The system has no random source.
    pub fn challenge(&self, device: &str) -> Result<String, appkit_core::authn::RandomError> {
        let value = Secret::generate(CHALLENGE_BYTES)?.to_hex();
        let now = self.clock.now();
        let mut open = lock(&self.challenges);
        open.retain(|c| c.until > now);
        while open.len() >= MAX_CHALLENGES {
            open.remove(0);
        }
        open.push(Challenge {
            device: device.to_owned(),
            value: value.clone(),
            until: now + CHALLENGE_TTL,
        });
        Ok(value)
    }

    /// Does `signature` (P1363, r and s, 64 bytes as hex, as WebCrypto makes it) sign the login message of this
    /// origin, device and challenge with the device's key? The challenge is spent either way.
    pub fn login(&self, device: &str, challenge: &str, signature: &str, origin: &str) -> bool {
        if !is_hex(signature, 64) || !self.spend(device, challenge) {
            return false;
        }
        let mut devices = lock(&self.devices);
        let Some(stored) = devices.iter_mut().find(|d| d.id == device) else {
            return false;
        };
        let (Some(key), Some(bytes)) = (parse_key(&stored.key), decode_hex(signature)) else {
            return false;
        };
        let Ok(sig) = Signature::from_slice(&bytes) else {
            return false;
        };
        // WebCrypto does not promise a low S; the check takes either form of the same signature.
        let sig = sig.normalize_s();
        if key
            .verify(login_message(origin, device, challenge).as_bytes(), &sig)
            .is_err()
        {
            return false;
        }
        stored.last_used = Some(unix_now());
        let snapshot = devices.clone();
        drop(devices);
        // When it was last used is a help for the person, not a reason to refuse the session.
        let _ = self.persist(&snapshot);
        true
    }

    /// Spend a challenge: true when it was open, for this device, and is not too old. Gone either way.
    fn spend(&self, device: &str, challenge: &str) -> bool {
        if !is_hex(challenge, CHALLENGE_BYTES) {
            return false;
        }
        let now = self.clock.now();
        let mut open = lock(&self.challenges);
        match open.iter().position(|c| c.value == challenge) {
            Some(i) => {
                let c = open.remove(i);
                c.device == device && c.until > now
            }
            None => false,
        }
    }

    /// The level of a device; `None` when it is not paired (any more).
    #[must_use]
    pub fn level_of(&self, device: &str) -> Option<Level> {
        lock(&self.devices)
            .iter()
            .find(|d| d.id == device)
            .map(|d| d.level)
    }

    /// Set the level of a device (the PC does). `Ok(false)`: no such device.
    ///
    /// # Errors
    ///
    /// The list could not be written; the level is as it was then.
    pub fn set_level(&self, device: &str, level: Level) -> std::io::Result<bool> {
        let mut devices = lock(&self.devices);
        let Some(at) = devices.iter().position(|d| d.id == device) else {
            return Ok(false);
        };
        let mut next = devices.clone();
        next[at].level = level;
        self.persist(&next)?;
        *devices = next;
        Ok(true)
    }

    /// Does `signature` (P1363 hex) of the device's confirmation key sign [`confirm_message`] of this request with
    /// an open challenge of the device? The challenge is spent either way. A device without a confirmation key never
    /// confirms.
    #[must_use]
    pub fn confirm(
        &self,
        device: &str,
        challenge: &str,
        signature: &str,
        message_of: impl FnOnce(&str) -> String,
    ) -> bool {
        if !is_hex(signature, 64) || !self.spend(device, challenge) {
            return false;
        }
        let devices = lock(&self.devices);
        let Some(key) = devices
            .iter()
            .find(|d| d.id == device)
            .and_then(|d| d.confirm_key.as_deref())
            .and_then(parse_key)
        else {
            return false;
        };
        let Some(sig) = decode_hex(signature).and_then(|b| Signature::from_slice(&b).ok()) else {
            return false;
        };
        key.verify(message_of(challenge).as_bytes(), &sig.normalize_s())
            .is_ok()
    }

    /// Check the file of a wish (`appkit_core::wish`) that lay at `path` of the mirror repository: is it of a device
    /// that is paired now, signed with its login key, at its own place, and not too old? `now`: seconds since 1970.
    ///
    /// The answer says whose it is, not that it may be done: the app asks its own rules for the level and the area, as
    /// for a request of the device, and remembers the ids it has handled for [`MAX_AGE`](appkit_core::wish::MAX_AGE)
    /// at least, in a place of its own (not in the repository, where whoever has its token can remove them).
    ///
    /// # Errors
    ///
    /// Why it is refused ([`WishRefused`]).
    pub fn wish(&self, path: &str, file: &[u8], now: u64) -> Result<CheckedWish, WishRefused> {
        if file.len() > wish::MAX_BYTES {
            return Err(WishRefused::TooLarge);
        }
        let read: Wish = serde_json::from_slice(file).map_err(|_| WishRefused::Form)?;
        if read.schema != wish::SCHEMA {
            return Err(WishRefused::Form);
        }
        if wish::inbox_path(&read.device, &read.id).as_deref() != Some(path) {
            return Err(WishRefused::Place);
        }
        let (key, level) = lock(&self.devices)
            .iter()
            .find(|d| d.id == read.device)
            .and_then(|d| Some((parse_key(&d.key)?, d.level)))
            .ok_or(WishRefused::Device)?;
        let message = wish::message(&read.device, &read.id, read.at, &read.body);
        let signed = is_hex(&read.signature, 64)
            .then(|| decode_hex(&read.signature))
            .flatten()
            .and_then(|bytes| Signature::from_slice(&bytes).ok())
            .is_some_and(|sig| key.verify(message.as_bytes(), &sig.normalize_s()).is_ok());
        if !signed {
            return Err(WishRefused::Signature);
        }
        // After the signature: a time nobody signed says nothing.
        if now.saturating_sub(read.at) > wish::MAX_AGE.as_secs()
            || read.at.saturating_sub(now) > wish::MAX_AHEAD.as_secs()
        {
            return Err(WishRefused::Time);
        }
        Ok(CheckedWish {
            device: read.device,
            level,
            id: read.id,
            at: read.at,
            body: read.body,
        })
    }

    /// The paired devices, without their keys.
    #[must_use]
    pub fn list(&self) -> Vec<DeviceInfo> {
        lock(&self.devices)
            .iter()
            .map(|d| DeviceInfo {
                id: d.id.clone(),
                name: d.name.clone(),
                paired: d.paired,
                last_used: d.last_used,
                level: d.level,
                confirm: d.confirm_key.is_some(),
            })
            .collect()
    }

    /// Forget a device. `Ok(false)`: no such device.
    ///
    /// # Errors
    ///
    /// The list could not be written; the device is still paired then.
    pub fn revoke(&self, device: &str) -> std::io::Result<bool> {
        let mut devices = lock(&self.devices);
        if !devices.iter().any(|d| d.id == device) {
            return Ok(false);
        }
        let next: Vec<Stored> = devices.iter().filter(|d| d.id != device).cloned().collect();
        self.persist(&next)?;
        *devices = next;
        lock(&self.challenges).retain(|c| c.device != device);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_core::authn::ManualClock;
    use appkit_scratch::Scratch;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::SigningKey;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn key(seed: u8) -> (SigningKey, String) {
        let signing = SigningKey::from_slice(&[seed; 32]).unwrap();
        let public = hex(signing.verifying_key().to_sec1_point(false).as_bytes());
        (signing, public)
    }

    fn sign(signing: &SigningKey, origin: &str, device: &str, challenge: &str) -> String {
        let sig: Signature = signing.sign(login_message(origin, device, challenge).as_bytes());
        hex(&sig.to_bytes())
    }

    fn store(name: &str) -> (DeviceStore, Arc<ManualClock>, Scratch) {
        let dir = Scratch::new(&format!("devices-{name}"));
        let clock = Arc::new(ManualClock::new());
        let s = DeviceStore::open(&dir.join("devices.json"), clock.clone()).unwrap();
        (s, clock, dir)
    }

    const ORIGIN: &str = "http://127.0.0.1:17615";

    #[test]
    fn a_paired_device_opens_a_session_with_a_signed_challenge_once() {
        let (s, _, _d) = store("login");
        let (signing, public) = key(7);
        let id = s.pair("Fairphone", &public, None, Level::Create).unwrap();
        let c = s.challenge(&id).unwrap();
        assert!(s.login(&id, &c, &sign(&signing, ORIGIN, &id, &c), ORIGIN));
        // The challenge is spent.
        assert!(!s.login(&id, &c, &sign(&signing, ORIGIN, &id, &c), ORIGIN));
        assert!(s.list()[0].last_used.is_some());
    }

    /// The same examples the page's client is tested against (`ui-kit/src/device.test.ts`).
    #[test]
    fn the_login_message_is_the_one_of_the_golden_file() {
        let golden: serde_json::Value =
            serde_json::from_str(include_str!("../../../ui-kit/src/device-login.golden.json"))
                .unwrap();
        let (signing, public) = key(7);
        assert_eq!(golden["test_key"]["public"], public);
        let logins = golden["logins"].as_array().unwrap();
        assert!(logins.len() >= 2);
        for login in logins {
            let of = |name: &str| login[name].as_str().unwrap();
            let message = login_message(of("origin"), of("device"), of("challenge"));
            assert_eq!(message, of("message"));
            let signature = Signature::from_slice(&decode_hex(of("signature")).unwrap()).unwrap();
            let verified = signing
                .verifying_key()
                .verify(message.as_bytes(), &signature);
            assert!(verified.is_ok(), "{message}");
        }
    }

    #[test]
    fn a_login_is_refused_for_another_key_origin_device_or_an_old_challenge() {
        let (s, clock, _d) = store("refuse");
        let (signing, public) = key(7);
        let (other, other_public) = key(9);
        let id = s.pair("A", &public, None, Level::Create).unwrap();
        let id2 = s.pair("B", &other_public, None, Level::Create).unwrap();
        // Another key.
        let c = s.challenge(&id).unwrap();
        assert!(!s.login(&id, &c, &sign(&other, ORIGIN, &id, &c), ORIGIN));
        // Signed for another origin (a page elsewhere that relays the challenge).
        let c = s.challenge(&id).unwrap();
        assert!(!s.login(
            &id,
            &c,
            &sign(&signing, "http://127.0.0.1:1", &id, &c),
            ORIGIN
        ));
        // A challenge of another device.
        let c = s.challenge(&id2).unwrap();
        assert!(!s.login(&id, &c, &sign(&signing, ORIGIN, &id, &c), ORIGIN));
        // Expired.
        let c = s.challenge(&id).unwrap();
        clock.advance(CHALLENGE_TTL + Duration::from_secs(1));
        assert!(!s.login(&id, &c, &sign(&signing, ORIGIN, &id, &c), ORIGIN));
        // An unknown device gets a challenge but no session.
        let c = s.challenge("00".repeat(16).as_str()).unwrap();
        assert!(!s.login(
            &"00".repeat(16),
            &c,
            &sign(&signing, ORIGIN, &"00".repeat(16), &c),
            ORIGIN
        ));
        // Garbage.
        let c = s.challenge(&id).unwrap();
        assert!(!s.login(&id, &c, "zz", ORIGIN));
    }

    #[test]
    fn a_high_s_signature_counts_as_the_same_signature() {
        let (s, _, _d) = store("highs");
        let (signing, public) = key(7);
        let id = s.pair("A", &public, None, Level::Create).unwrap();
        let c = s.challenge(&id).unwrap();
        let sig: Signature = signing.sign(login_message(ORIGIN, &id, &c).as_bytes());
        // The other S of the same signature: n - s.
        let (r, low) = sig.split_scalars();
        let high = Signature::from_scalars(r, -*low).unwrap();
        assert!(s.login(&id, &c, &hex(&high.to_bytes()), ORIGIN));
    }

    #[test]
    fn the_list_outlives_a_restart_and_a_revoked_device_is_gone() {
        let (s, clock, d) = store("restart");
        let (signing, public) = key(7);
        let id = s.pair("Fairphone", &public, None, Level::Create).unwrap();
        let again = DeviceStore::open(&d.join("devices.json"), clock.clone()).unwrap();
        assert_eq!(again.list().len(), 1);
        let c = again.challenge(&id).unwrap();
        let open = again.challenge(&id).unwrap();
        assert!(again.login(&id, &c, &sign(&signing, ORIGIN, &id, &c), ORIGIN));
        assert!(again.revoke(&id).unwrap());
        assert!(!again.revoke(&id).unwrap());
        // A challenge asked before the revoke does not open a session after it.
        assert!(!again.login(&id, &open, &sign(&signing, ORIGIN, &id, &open), ORIGIN));
        assert!(DeviceStore::open(&d.join("devices.json"), clock)
            .unwrap()
            .list()
            .is_empty());
        // The file holds no private key, only public ones.
        let text = std::fs::read_to_string(d.join("devices.json")).unwrap();
        assert!(!text.contains(&hex(&signing.to_bytes())));
    }

    #[test]
    fn the_hub_keeps_one_id_across_restarts_and_an_older_list_gets_one_at_once() {
        let (s, clock, d) = store("hubid");
        let path = d.join("devices.json");
        assert!(is_hex(s.hub_id(), ID_BYTES));
        s.pair("A", &key(7).1, None, Level::Create).unwrap();
        let again = DeviceStore::open(&path, clock.clone()).unwrap();
        assert_eq!(again.hub_id(), s.hub_id());
        // A list of a hub before the id: it gets one, written at once, the same at the next start.
        std::fs::write(&path, r#"{"schema":1,"devices":[]}"#).unwrap();
        let old = DeviceStore::open(&path, clock.clone()).unwrap();
        assert!(is_hex(old.hub_id(), ID_BYTES));
        assert_ne!(old.hub_id(), s.hub_id());
        assert_eq!(
            DeviceStore::open(&path, clock).unwrap().hub_id(),
            old.hub_id()
        );
    }

    #[test]
    fn pairing_refuses_bad_names_bad_keys_a_known_key_and_a_full_list() {
        let (s, _, _d) = store("pair");
        let (_, public) = key(7);
        for bad in ["", "   ", "a\nb", "x\u{202E}y", &"n".repeat(MAX_NAME + 1)] {
            assert_eq!(
                s.pair(bad, &public, None, Level::Create),
                Err(PairError::BadName),
                "{bad:?}"
            );
        }
        for bad in [
            "",
            "04",
            &"ab".repeat(65),
            &public.to_uppercase(),
            &public[..128],
        ] {
            assert_eq!(
                s.pair("A", bad, None, Level::Create),
                Err(PairError::BadKey),
                "{bad:?}"
            );
        }
        s.pair("A", &public, None, Level::Create).unwrap();
        assert_eq!(
            s.pair("B", &public, None, Level::Create),
            Err(PairError::Known)
        );
        for seed in 10..(10 + MAX_DEVICES as u8 - 1) {
            s.pair("x", &key(seed).1, None, Level::Create).unwrap();
        }
        assert_eq!(
            s.pair("y", &key(99).1, None, Level::Create),
            Err(PairError::Full)
        );
    }

    #[test]
    fn what_is_approved_and_not_added_yet_takes_its_key_and_its_place() {
        let (s, _, _d) = store("promised");
        let (_, one) = key(7);
        let (_, two) = key(8);
        let promised = [(one.as_str(), None)];
        assert_eq!(s.admits("A", &one, None, &promised), Err(PairError::Known));
        assert_eq!(s.admits("A", &two, None, &promised), Ok(()));
        for seed in 10..(10 + MAX_DEVICES as u8 - 1) {
            s.pair("x", &key(seed).1, None, Level::Create).unwrap();
        }
        assert_eq!(s.admits("A", &two, None, &[]), Ok(()));
        assert_eq!(s.admits("A", &two, None, &promised), Err(PairError::Full));
    }

    #[test]
    fn a_file_that_is_not_a_list_of_devices_stops_the_start() {
        let (_, clock, d) = store("broken");
        let path = d.join("devices.json");
        for bad in [
            "not json",
            r#"{"schema":2,"devices":[]}"#,
            r#"{"schema":1,"devices":[{"id":"x","name":"a","key":"04","paired":0,"last_used":null}]}"#,
            r#"{"schema":1,"hub":"not hex","devices":[]}"#,
        ] {
            std::fs::write(&path, bad).unwrap();
            assert!(DeviceStore::open(&path, clock.clone()).is_err(), "{bad}");
        }
    }

    const WISH_NOW: u64 = 1_798_500_000;

    /// The file of a wish, signed with `signing`, after `change` was made to what the signature covers.
    fn wish_file(signing: &SigningKey, device: &str, change: impl FnOnce(&mut Wish)) -> Vec<u8> {
        let mut file = Wish {
            schema: wish::SCHEMA.to_owned(),
            device: device.to_owned(),
            id: "01JGABCD".to_owned(),
            at: WISH_NOW,
            body: "{}".to_owned(),
            signature: String::new(),
        };
        let text = wish::message(&file.device, &file.id, file.at, &file.body);
        let sig: Signature = signing.sign(text.as_bytes());
        file.signature = hex(&sig.to_bytes());
        change(&mut file);
        serde_json::to_vec(&file).unwrap()
    }

    #[test]
    fn a_wish_changed_after_it_was_signed_is_refused() {
        let (s, _, _d) = store("wish");
        let (signing, public) = key(7);
        let (_, other) = key(9);
        let id = s.pair("A", &public, None, Level::Create).unwrap();
        let id2 = s.pair("B", &other, None, Level::Trigger).unwrap();
        let at = |device: &str, id: &str| wish::inbox_path(device, id).unwrap();
        let place = at(&id, "01JGABCD");
        assert!(s
            .wish(&place, &wish_file(&signing, &id, |_| {}), WISH_NOW)
            .is_ok());

        let refused = |path: &str, change: &dyn Fn(&mut Wish)| {
            s.wish(path, &wish_file(&signing, &id, |f| change(f)), WISH_NOW)
                .unwrap_err()
        };
        // Each field the signature covers.
        assert_eq!(
            refused(&place, &|f| f.body = "{ }".to_owned()),
            WishRefused::Signature
        );
        assert_eq!(refused(&place, &|f| f.at += 1), WishRefused::Signature);
        assert_eq!(
            refused(&at(&id, "01JGABCE"), &|f| f.id = "01JGABCE".to_owned()),
            WishRefused::Signature
        );
        assert_eq!(
            refused(&at(&id2, "01JGABCD"), &|f| f.device.clone_from(&id2)),
            WishRefused::Signature
        );
        assert_eq!(
            refused(&place, &|f| f.signature.clear()),
            WishRefused::Signature
        );
        // Copied to another place as it is.
        for path in [
            at(&id2, "01JGABCD"),
            at(&id, "01JGABCE"),
            place.replace("inbox", "results"),
        ] {
            assert_eq!(refused(&path, &|_| {}), WishRefused::Place, "{path}");
        }
        assert_eq!(
            refused(&place, &|f| f.schema = "appkit-wish/2".to_owned()),
            WishRefused::Form
        );
        assert_eq!(s.wish(&place, b"[]", WISH_NOW), Err(WishRefused::Form));
        let large = vec![b' '; wish::MAX_BYTES + 1];
        assert_eq!(s.wish(&place, &large, WISH_NOW), Err(WishRefused::TooLarge));
    }

    #[test]
    fn a_wish_ends_with_its_device_and_with_its_time_and_has_the_level_of_now() {
        let (s, _, _d) = store("wish-ends");
        let (signing, public) = key(7);
        let id = s.pair("A", &public, None, Level::Create).unwrap();
        let place = wish::inbox_path(&id, "01JGABCD").unwrap();
        let file = wish_file(&signing, &id, |_| {});
        let (old, ahead) = (wish::MAX_AGE.as_secs(), wish::MAX_AHEAD.as_secs());
        for now in [WISH_NOW + old, WISH_NOW - ahead] {
            assert!(s.wish(&place, &file, now).is_ok(), "{now}");
        }
        for now in [WISH_NOW + old + 1, WISH_NOW - ahead - 1] {
            assert_eq!(s.wish(&place, &file, now), Err(WishRefused::Time), "{now}");
        }
        s.set_level(&id, Level::Read).unwrap();
        assert_eq!(s.wish(&place, &file, WISH_NOW).unwrap().level, Level::Read);
        s.revoke(&id).unwrap();
        assert_eq!(s.wish(&place, &file, WISH_NOW), Err(WishRefused::Device));
    }
}
