//! Is there a newer package of this app, and is what was downloaded really it? The decisions of an update from inside
//! the app, without network and without the platform: the shell fetches the files and asks the platform for the facts of
//! a package, this module says yes or why not.
//!
//! 1. [`Offer::read`] takes the record beside a published package (`android.json`) and the checksum list, both
//!    untrusted: a release anybody can fetch.
//! 2. [`Offer::against`] compares it with the installed app. Only a higher version code signed with the same key is an
//!    update.
//! 3. [`Download`] counts and hashes the bytes while they come in; more bytes than announced end it at once.
//! 4. [`Offer::accepts`] compares what the platform reads from the downloaded file with the offer and with the installed
//!    app, before the installer of the platform is asked.
//!
//! What makes a package trustworthy is the signing key: it has to be the key of the installed app, read by the platform
//! from both. The checksum comes from the same place as the package, so it finds a broken download, not a forged one.
//! Android checks the key and the version again when it installs; asking before gives the person a reason instead of
//! "App not installed", and nothing wrong is ever handed over.

use serde::Deserialize;
use sha2::{Digest, Sha256};

/// The most a record or a checksum list may have.
pub const MAX_RECORD_BYTES: usize = 16 * 1024;
/// The most a package may have.
pub const MAX_PACKAGE_BYTES: u64 = 256 * 1024 * 1024;
/// The highest version code Android's stores take.
const MAX_VERSION_CODE: u32 = 2_100_000_000;

/// Why there is no update, or why a downloaded one is thrown away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// The record or the checksum list is not one: another schema, a missing or malformed field, too long.
    Malformed,
    /// The record has no version code, so nobody can say whether it is newer.
    NoVersion,
    /// The checksum list does not name the file, names it twice, or names another checksum.
    Checksum,
    /// The download has not the announced number of bytes.
    Size,
    /// Signed with another key than the installed app, or the platform names no key.
    OtherKey,
    /// The package is another app.
    OtherApp,
    /// The package carries another version than the record said.
    OtherVersion,
    /// The package is not newer than the installed app.
    NotNewer,
}

impl Refused {
    /// The reason as one word, for the page to put into the language of the person.
    #[must_use]
    pub const fn word(self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::NoVersion => "no_version",
            Self::Checksum => "checksum",
            Self::Size => "size",
            Self::OtherKey => "other_key",
            Self::OtherApp => "other_app",
            Self::OtherVersion => "other_version",
            Self::NotNewer => "not_newer",
        }
    }
}

/// What the platform reads from a package: the installed app, or a downloaded file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    /// The application id (`io.github.example.app`).
    pub id: String,
    pub version_code: u32,
    /// The SHA-256 digests of the certificates it is signed with, lower-case hex.
    pub certificates: Vec<String>,
}

impl Package {
    /// The certificates in an order of their own; `None` when there is none, or one that is no digest.
    fn keys(&self) -> Option<Vec<&str>> {
        let mut keys: Vec<&str> = self.certificates.iter().map(String::as_str).collect();
        keys.sort_unstable();
        keys.dedup();
        (!keys.is_empty() && keys.iter().all(|k| crate::is_hex(k, 32))).then_some(keys)
    }
}

/// The record beside a published package. Fields it does not know are left alone: a later record may say more.
#[derive(Deserialize)]
struct Record {
    schema: String,
    commit: String,
    apk: String,
    apk_sha256: String,
    apk_bytes: u64,
    certificate_sha256: String,
    version_code: Option<u32>,
    version_name: Option<String>,
}

/// A published package, as its record and the checksum list describe it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /// The commit it was built from, full length.
    pub commit: String,
    /// The name of the file beside the record: a plain name, safe in an address and as a file.
    pub file: String,
    pub sha256: String,
    pub bytes: u64,
    pub certificate: String,
    /// Missing in a record written before packages had one.
    pub version_code: Option<u32>,
    /// For the person to read.
    pub version_name: Option<String>,
}

/// What an offer is for the installed app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Newer, and signed with the same key.
    Newer,
    /// The installed app is this one or a later one.
    Current,
}

/// A plain name of an `.apk` file: no folder, no hidden file, nothing that needs quoting.
fn is_file_name(name: &str) -> bool {
    name.len() <= 100
        && name.strip_suffix(".apk").is_some_and(|stem| {
            stem.starts_with(|c: char| c.is_ascii_alphanumeric())
                && stem
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
}

/// A version to show: short, and of characters that cannot pretend to be something else.
fn is_version_name(name: &str) -> bool {
    (1..=40).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'))
}

/// The checksum a list in the format of `sha256sum` has for `name`; `None` when it has none or more than one.
fn listed<'a>(sums: &'a str, name: &str) -> Option<&'a str> {
    let mut found = sums.lines().filter_map(|line| {
        let (sum, rest) = line.split_once(' ')?;
        // The second character says how the file was read: a space (text) or an asterisk (binary).
        let file = rest.strip_prefix([' ', '*'])?;
        (file == name).then_some(sum)
    });
    let sum = found.next()?;
    found.next().is_none().then_some(sum)
}

impl Offer {
    /// Read the record `record` (the bytes of the file `record_name`) and the checksum list `sums` of a release.
    /// `schema` is the one the app publishes with.
    ///
    /// # Errors
    ///
    /// [`Refused::Malformed`], or [`Refused::Checksum`] when the list does not hold both files as they are.
    pub fn read(
        schema: &str,
        record_name: &str,
        record: &[u8],
        sums: &[u8],
    ) -> Result<Self, Refused> {
        if record.len() > MAX_RECORD_BYTES || sums.len() > MAX_RECORD_BYTES {
            return Err(Refused::Malformed);
        }
        let sums = std::str::from_utf8(sums).map_err(|_| Refused::Malformed)?;
        let read: Record = serde_json::from_slice(record).map_err(|_| Refused::Malformed)?;
        let well_formed = read.schema == schema
            && crate::is_hex(&read.commit, 20)
            && is_file_name(&read.apk)
            && crate::is_hex(&read.apk_sha256, 32)
            && crate::is_hex(&read.certificate_sha256, 32)
            && (1..=MAX_PACKAGE_BYTES).contains(&read.apk_bytes)
            && read
                .version_code
                .is_none_or(|code| (1..=MAX_VERSION_CODE).contains(&code))
            && read.version_name.as_deref().is_none_or(is_version_name);
        if !well_formed {
            return Err(Refused::Malformed);
        }
        if listed(sums, record_name) != Some(crate::hex(&Sha256::digest(record)).as_str())
            || listed(sums, &read.apk) != Some(read.apk_sha256.as_str())
        {
            return Err(Refused::Checksum);
        }
        Ok(Self {
            commit: read.commit,
            file: read.apk,
            sha256: read.apk_sha256,
            bytes: read.apk_bytes,
            certificate: read.certificate_sha256,
            version_code: read.version_code,
            version_name: read.version_name,
        })
    }

    /// Is this an update of `installed`? `commit` is the one the installed app was built from, when the app knows it.
    ///
    /// # Errors
    ///
    /// [`Refused::NoVersion`] when the record has no version code (and is not the installed commit),
    /// [`Refused::OtherKey`] when it is newer and signed with another key: said before anything is downloaded.
    pub fn against(&self, installed: &Package, commit: Option<&str>) -> Result<Verdict, Refused> {
        if commit == Some(self.commit.as_str()) {
            return Ok(Verdict::Current);
        }
        let code = self.version_code.ok_or(Refused::NoVersion)?;
        if code <= installed.version_code {
            return Ok(Verdict::Current);
        }
        if installed.keys() != Some(vec![self.certificate.as_str()]) {
            return Err(Refused::OtherKey);
        }
        Ok(Verdict::Newer)
    }

    /// May the downloaded file go to the installer? `file` is what the platform reads from it; its bytes were checked by
    /// [`Download::finish`].
    ///
    /// # Errors
    ///
    /// The first thing that does not fit; the shell removes the file then.
    pub fn accepts(&self, installed: &Package, file: &Package) -> Result<(), Refused> {
        if file.id != installed.id {
            return Err(Refused::OtherApp);
        }
        match file.keys() {
            Some(keys) if installed.keys().as_ref() == Some(&keys) => {}
            _ => return Err(Refused::OtherKey),
        }
        if self.version_code != Some(file.version_code) {
            return Err(Refused::OtherVersion);
        }
        if file.version_code <= installed.version_code {
            return Err(Refused::NotNewer);
        }
        Ok(())
    }
}

/// The bytes of a package while they come in.
pub struct Download {
    hash: Sha256,
    seen: u64,
    bytes: u64,
    sha256: String,
}

impl Download {
    #[must_use]
    pub fn of(offer: &Offer) -> Self {
        Self {
            hash: Sha256::new(),
            seen: 0,
            bytes: offer.bytes,
            sha256: offer.sha256.clone(),
        }
    }

    /// Take the next bytes, before they are written.
    ///
    /// # Errors
    ///
    /// [`Refused::Size`] as soon as there are more than announced; the shell stops reading.
    pub fn take(&mut self, chunk: &[u8]) -> Result<(), Refused> {
        self.seen = self.seen.saturating_add(chunk.len() as u64);
        if self.seen > self.bytes {
            return Err(Refused::Size);
        }
        self.hash.update(chunk);
        Ok(())
    }

    /// How much is there: the bytes so far and the announced number, for a progress bar.
    #[must_use]
    pub const fn progress(&self) -> (u64, u64) {
        (self.seen, self.bytes)
    }

    /// The end of the bytes: is it the announced file?
    ///
    /// # Errors
    ///
    /// [`Refused::Size`] when bytes are missing, [`Refused::Checksum`] when they are others.
    pub fn finish(self) -> Result<(), Refused> {
        if self.seen != self.bytes {
            return Err(Refused::Size);
        }
        if crate::hex(&self.hash.finalize()) != self.sha256 {
            return Err(Refused::Checksum);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const SCHEMA: &str = "testing-android-dev/1";
    const NAME: &str = "testing-mobile-dev-6dc1974.apk";
    const APK: &[u8] = b"the bytes of a package";

    fn key(c: &str) -> String {
        c.repeat(32)
    }

    fn sha(bytes: &[u8]) -> String {
        crate::hex(&Sha256::digest(bytes))
    }

    /// The record as `android-sign-and-upload.ps1` of testing-desktop writes it.
    fn record() -> Value {
        json!({
            "schema": SCHEMA,
            "commit": "6dc197434cb63cbe4ec2d7e84f2f68d96413e486",
            "apk": NAME,
            "apk_sha256": sha(APK),
            "apk_bytes": APK.len(),
            "certificate_sha256": key("ab"),
            "built_at": "2026-11-23T20:05:50Z",
            "version_code": 100_400,
            "version_name": "0.1.0",
        })
    }

    fn sums(record: &[u8]) -> String {
        format!("{}  {NAME}\n{}  android.json\n", sha(APK), sha(record))
    }

    fn read(record: &Value) -> Result<Offer, Refused> {
        let bytes = serde_json::to_vec_pretty(record).unwrap();
        Offer::read(SCHEMA, "android.json", &bytes, sums(&bytes).as_bytes())
    }

    fn with(field: &str, value: Value) -> Value {
        let mut r = record();
        r[field] = value;
        r
    }

    fn package(code: u32) -> Package {
        Package {
            id: "io.github.example.app".to_owned(),
            version_code: code,
            certificates: vec![key("ab")],
        }
    }

    #[test]
    fn a_record_of_the_release_is_read() {
        let offer = read(&record()).unwrap();
        assert_eq!(offer.file, NAME);
        assert_eq!(offer.version_code, Some(100_400));
        assert_eq!(offer.version_name.as_deref(), Some("0.1.0"));
        // One written before packages had a version code, and with Windows line ends in the list.
        let mut old = record();
        old.as_object_mut().unwrap().remove("version_code");
        old.as_object_mut().unwrap().remove("version_name");
        let bytes = serde_json::to_vec(&old).unwrap();
        let list = sums(&bytes)
            .replace('\n', "\r\n")
            .replace("  android", " *android");
        let offer = Offer::read(SCHEMA, "android.json", &bytes, list.as_bytes()).unwrap();
        assert_eq!((offer.version_code, offer.version_name), (None, None));
    }

    #[test]
    fn a_malformed_record_is_refused() {
        for (field, value) in [
            ("schema", json!("testing-android-dev/2")),
            ("commit", json!("6dc1974")),
            ("commit", json!("6DC197434CB63CBE4EC2D7E84F2F68D96413E486")),
            ("apk", json!("../evil.apk")),
            ("apk", json!("a/b.apk")),
            ("apk", json!("a\\b.apk")),
            ("apk", json!(".apk")),
            ("apk", json!(".hidden.apk")),
            ("apk", json!("a?x=.apk")),
            ("apk", json!("page.html")),
            ("apk", json!(format!("{}.apk", "a".repeat(100)))),
            ("apk_sha256", json!("zz")),
            ("apk_bytes", json!(0)),
            ("apk_bytes", json!(MAX_PACKAGE_BYTES + 1)),
            ("apk_bytes", json!(-1)),
            ("certificate_sha256", json!("")),
            ("version_code", json!(0)),
            ("version_code", json!(MAX_VERSION_CODE + 1)),
            ("version_code", json!("100400")),
            ("version_name", json!("")),
            ("version_name", json!("1.0\u{202e}")),
            ("version_name", json!("1".repeat(41))),
        ] {
            assert_eq!(
                read(&with(field, value.clone())),
                Err(Refused::Malformed),
                "{field} = {value}"
            );
        }
        for bytes in [&b"no json"[..], &b"{}"[..], &b"[]"[..]] {
            assert_eq!(
                Offer::read(SCHEMA, "android.json", bytes, sums(bytes).as_bytes()),
                Err(Refused::Malformed)
            );
        }
        let long = with("built_at", json!("x".repeat(MAX_RECORD_BYTES)));
        assert_eq!(read(&long), Err(Refused::Malformed));
    }

    #[test]
    fn the_checksum_list_has_to_hold_both_files_once() {
        let bytes = serde_json::to_vec(&record()).unwrap();
        let good = sums(&bytes);
        let of = |list: &str| Offer::read(SCHEMA, "android.json", &bytes, list.as_bytes());
        assert!(of(&good).is_ok());
        for bad in [
            String::new(),
            good.replace(&sha(APK), &key("00")),
            good.replace(&sha(&bytes), &key("00")),
            good.replace(NAME, "other.apk"),
            good.replace("  android.json", "  x/android.json"),
            format!("{good}{}  {NAME}\n", key("00")),
        ] {
            assert_eq!(of(&bad), Err(Refused::Checksum), "{bad}");
        }
    }

    #[test]
    fn only_a_higher_version_with_the_same_key_is_an_update() {
        let offer = read(&record()).unwrap();
        assert_eq!(offer.against(&package(100_399), None), Ok(Verdict::Newer));
        // The same one, and an installed app that is ahead of the release: nothing to do, no error.
        assert_eq!(offer.against(&package(100_400), None), Ok(Verdict::Current));
        assert_eq!(offer.against(&package(100_401), None), Ok(Verdict::Current));
        assert_eq!(
            offer.against(&package(1), Some(&offer.commit)),
            Ok(Verdict::Current)
        );
        let mut other = package(1);
        for keys in [
            vec![],
            vec![key("cd")],
            vec![key("ab"), key("cd")],
            vec!["AB".repeat(32)],
        ] {
            other.certificates = keys;
            assert_eq!(offer.against(&other, None), Err(Refused::OtherKey));
        }
        // Without a version code it is not taken for 0, nor for newer; the installed commit is still known.
        let unnumbered = Offer {
            version_code: None,
            ..offer
        };
        assert_eq!(
            unnumbered.against(&package(1), None),
            Err(Refused::NoVersion)
        );
        assert_eq!(
            unnumbered.against(&package(1), Some(&unnumbered.commit)),
            Ok(Verdict::Current)
        );
    }

    #[test]
    fn a_download_has_to_be_the_announced_bytes() {
        let offer = read(&record()).unwrap();
        let load = |chunks: &[&[u8]]| {
            let mut d = Download::of(&offer);
            for c in chunks {
                d.take(c)?;
            }
            d.finish()
        };
        assert_eq!(load(&[&APK[..5], &[], &APK[5..]]), Ok(()));
        assert_eq!(load(&[&APK[..5]]), Err(Refused::Size));
        assert_eq!(load(&[]), Err(Refused::Size));
        let mut other = APK.to_vec();
        other[0] ^= 1;
        assert_eq!(load(&[&other]), Err(Refused::Checksum));
        // One byte too many ends it while it is read, not at the end.
        let mut d = Download::of(&offer);
        d.take(APK).unwrap();
        assert_eq!(d.progress(), (APK.len() as u64, APK.len() as u64));
        assert_eq!(d.take(b"x"), Err(Refused::Size));
    }

    #[test]
    fn a_downloaded_package_has_to_fit_the_offer_and_the_installed_app() {
        let offer = read(&record()).unwrap();
        let installed = package(100_399);
        assert_eq!(offer.accepts(&installed, &package(100_400)), Ok(()));
        let other_app = Package {
            id: "io.github.example.other".to_owned(),
            ..package(100_400)
        };
        assert_eq!(
            offer.accepts(&installed, &other_app),
            Err(Refused::OtherApp)
        );
        // The record may claim the right key: the one in the file counts, and no key at all is no match.
        for keys in [vec![], vec![key("cd")], vec![key("ab"), key("cd")]] {
            let file = Package {
                certificates: keys,
                ..package(100_400)
            };
            assert_eq!(offer.accepts(&installed, &file), Err(Refused::OtherKey));
        }
        let keyless = |code| Package {
            certificates: vec![],
            ..package(code)
        };
        assert_eq!(
            offer.accepts(&keyless(1), &keyless(100_400)),
            Err(Refused::OtherKey)
        );
        assert_eq!(
            offer.accepts(&installed, &package(100_401)),
            Err(Refused::OtherVersion)
        );
        // Installed meanwhile by another way: the file is no longer newer.
        assert_eq!(
            offer.accepts(&package(100_400), &package(100_400)),
            Err(Refused::NotNewer)
        );
        assert_eq!(
            offer.accepts(&package(100_500), &package(100_400)),
            Err(Refused::NotNewer)
        );
    }
}
