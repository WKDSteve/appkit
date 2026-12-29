//! The Android side of appkit's mobile basis for a Tauri app (see `docs/MOBILE.md` of the kit). The shell of an app
//! calls it from Rust; the page reaches none of it (the plugin has no command for the page).
//!
//! - [`Platform::public_key`] and [`Platform::sign`]: device keys in the Android Keystore. A key made with `user_auth`
//!   signs only after the biometrics or the device lock, bound by a `CryptoObject`: the trigger key.
//! - [`Platform::seal_secret`], [`Platform::open_secret`], [`Platform::forget_secret`]: a key of the Android Keystore
//!   that seals a short secret of the page (`appkit_mobile::secret::Sealer`).
//! - [`Platform::scan_qr`]: the text of a QR code (ZXing).
//! - [`Platform::pick_folder`], [`Platform::list`], [`Platform::read`]: the folder of a vault cloned on the phone,
//!   read only and bounded.
//! - [`Platform::screen_protection`], [`Platform::set_screen_protection`]: whether the screen can be captured. The
//!   activity of the app applies the kept choice itself, before the first frame (`ScreenProtection.apply`).
//! - [`Platform::clipboard_text`]: the text on the clipboard, for a tap on "paste" only.
//! - [`Platform::push_register`], [`Platform::push_state`], [`Platform::push_unregister`]: UnifiedPush.
//! - [`Platform::installed`], [`Platform::package_at`], [`Platform::may_install`], [`Platform::ask_to_install`],
//!   [`Platform::install`]: the packages of an update from inside the app. An app that uses them asks for
//!   `android.permission.REQUEST_INSTALL_PACKAGES` in its own manifest; the plugin does not, since an app from a store
//!   must not have it.
//!
//! Every call blocks until the platform answers (a prompt may wait for the person): call it off the async runtime
//! (`tauri::async_runtime::spawn_blocking`). Refusals are short words ([`Refused`]).

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, TauriPlugin};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::Runtime;

/// The plugin; on Android it puts a [`Platform`] into the app's state.
#[must_use]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("appkit")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    api.register_android_plugin("io.github.wkdsteve.appkit", "AppkitPlugin")?;
                app.manage(Platform(handle));
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = (app, api);
            }
            Ok(())
        })
        .build()
}

/// The handle of the Android side, from the app's state (`app.try_state::<Platform<R>>()`); there is none elsewhere.
pub struct Platform<R: Runtime>(
    #[cfg(target_os = "android")] tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))] std::marker::PhantomData<fn() -> R>,
);

/// Why the platform did not do it, as one word: `cancelled` (the person did not confirm), `gone` (the key is not there
/// any more), `no_lock` (a key bound to the person needs a screen lock), `no_folder`, `missing`, `too_large`,
/// `no_distributor` (no UnifiedPush distributor app), `not_allowed` (the person has not let this app install packages),
/// `blocked` (the phone or its administrator forbids it), `storage` (no space), `unfit` (the installer does not take the
/// package), `unsupported`, or `failed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused(pub String);

const WORDS: [&str; 13] = [
    "cancelled",
    "gone",
    "no_lock",
    "no_folder",
    "missing",
    "too_large",
    "no_distributor",
    "not_allowed",
    "blocked",
    "storage",
    "unfit",
    "unsupported",
    "failed",
];

impl Refused {
    fn of(word: &str) -> Self {
        Self(
            if WORDS.contains(&word) {
                word
            } else {
                "failed"
            }
            .to_owned(),
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyArgs<'a> {
    alias: &'a str,
    user_auth: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignArgs<'a> {
    alias: &'a str,
    message: String,
    user_auth: bool,
    title: &'a str,
    subtitle: &'a str,
}

#[derive(Serialize)]
struct SecretArgs<'a> {
    name: &'a str,
    data: String,
}

#[derive(Serialize)]
struct PathArgs<'a> {
    path: &'a str,
    max: u32,
}

#[derive(Serialize)]
struct PushArgs<'a> {
    vapid: &'a str,
    title: &'a str,
    text: &'a str,
}

#[derive(Serialize)]
struct PackageArgs<'a> {
    path: Option<&'a std::path::Path>,
}

#[derive(Serialize)]
struct ProtectArgs {
    on: bool,
}

#[derive(Deserialize)]
struct ProtectAnswer {
    on: bool,
}

#[derive(Deserialize)]
struct AllowedAnswer {
    allowed: bool,
}

/// What the platform reads from a package: the facts `appkit_mobile::update` decides with.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackageFacts {
    /// The application id.
    pub id: String,
    /// 64 bits on the phone; the kit gives none above 32, so one that does not fit is no package of the kit.
    pub version_code: u32,
    /// SHA-256 of the certificates that sign it now, lower-case hex; empty when the signature cannot be read.
    pub certificates: Vec<String>,
}

#[derive(Deserialize)]
struct KeyAnswer {
    key: String,
}

#[derive(Deserialize)]
struct SignAnswer {
    signature: String,
}

#[derive(Deserialize)]
struct SecretAnswer {
    data: String,
}

#[derive(Deserialize)]
struct ScanAnswer {
    text: Option<String>,
}

#[derive(Deserialize)]
struct TextAnswer {
    text: String,
}

/// An entry of a folder of the cloned vault.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    pub size: u64,
}

#[derive(Deserialize)]
struct ListAnswer {
    entries: Vec<Entry>,
}

/// What push looks like on this phone.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct PushState {
    /// How many UnifiedPush distributor apps are installed.
    pub distributors: u32,
    /// Whether the person lets the app show notices.
    pub notices: bool,
    /// The endpoint the distributor gave, with the keys to encrypt for it (base64url); none yet.
    pub endpoint: Option<String>,
    pub p256dh: Option<String>,
    pub auth: Option<String>,
}

/// The bytes of lower-case hex (what the Android side answers with).
fn unhex(text: &str) -> Option<Vec<u8>> {
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let (pairs, rest) = text.as_bytes().as_chunks::<2>();
    if !rest.is_empty() {
        return None;
    }
    pairs
        .iter()
        .map(|&[high, low]| Some(digit(high)? << 4 | digit(low)?))
        .collect()
}

/// Standard base64 of bytes (what the Android side decodes the message with).
fn base64(bytes: &[u8]) -> String {
    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(B64[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(target_os = "android")]
impl<R: Runtime> Platform<R> {
    fn call<T: serde::de::DeserializeOwned>(
        &self,
        method: &str,
        args: impl Serialize,
    ) -> Result<T, Refused> {
        self.0
            .run_mobile_plugin::<T>(method, args)
            .map_err(|e| match e {
                tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => {
                    Refused::of(r.message.as_deref().unwrap_or("failed"))
                }
                _ => Refused::of("failed"),
            })
    }
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> Platform<R> {
    #[allow(clippy::unused_self)]
    fn call<T: serde::de::DeserializeOwned>(
        &self,
        _method: &str,
        _args: impl Serialize,
    ) -> Result<T, Refused> {
        Err(Refused::of("unsupported"))
    }
}

impl<R: Runtime> Platform<R> {
    /// The public key of `alias` (SEC1 uncompressed, hex), made first when there is none.
    ///
    /// # Errors
    ///
    /// `no_lock` for a key bound to the person on a phone without a screen lock; `failed`.
    pub fn public_key(&self, alias: &str, user_auth: bool) -> Result<String, Refused> {
        self.call::<KeyAnswer>("publicKey", KeyArgs { alias, user_auth })
            .map(|a| a.key)
    }

    /// Remove the key of `alias` (unpairing).
    ///
    /// # Errors
    ///
    /// `failed` when it is still there.
    pub fn delete_key(&self, alias: &str) -> Result<(), Refused> {
        self.call::<serde_json::Value>(
            "deleteKey",
            KeyArgs {
                alias,
                user_auth: false,
            },
        )
        .map(|_| ())
    }

    /// Sign `message` with the key of `alias` (ECDSA P-256 / SHA-256, `r` and `s` as hex). With `user_auth` the person
    /// is asked first (`title`, `subtitle` say what for).
    ///
    /// # Errors
    ///
    /// `cancelled`, `gone`, `no_lock`, `failed`.
    pub fn sign(
        &self,
        alias: &str,
        message: &[u8],
        user_auth: bool,
        title: &str,
        subtitle: &str,
    ) -> Result<String, Refused> {
        self.call::<SignAnswer>(
            "sign",
            SignArgs {
                alias,
                message: base64(message),
                user_auth,
                title,
                subtitle,
            },
        )
        .map(|a| a.signature)
    }

    fn secret(&self, method: &str, name: &str, data: &[u8]) -> Result<Vec<u8>, Refused> {
        let data = base64(data);
        let answer = self.call::<SecretAnswer>(method, SecretArgs { name, data })?;
        unhex(&answer.data).ok_or_else(|| Refused::of("failed"))
    }

    /// Seal a short secret of the page under `name`, with a key that is made for it and cannot be exported. The app
    /// keeps the bytes (`appkit_mobile::secret::SecretFile`).
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn seal_secret(&self, name: &str, plain: &[u8]) -> Result<Vec<u8>, Refused> {
        self.secret("sealSecret", name, plain)
    }

    /// The bytes that were sealed under `name`.
    ///
    /// # Errors
    ///
    /// `gone` for what never opens again (the key is not there any more, the bytes were changed or belong to another
    /// name); `failed` when it did not work now.
    pub fn open_secret(&self, name: &str, sealed: &[u8]) -> Result<Vec<u8>, Refused> {
        self.secret("openSecret", name, sealed)
    }

    /// Remove the key of `name`: nothing it sealed opens any more.
    ///
    /// # Errors
    ///
    /// `failed` when it is still there.
    pub fn forget_secret(&self, name: &str) -> Result<(), Refused> {
        let data = String::new();
        self.call::<serde_json::Value>("forgetSecret", SecretArgs { name, data })
            .map(|_| ())
    }

    /// The text of a QR code the person scans; `None` when they went back.
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn scan_qr(&self) -> Result<Option<String>, Refused> {
        self.call::<ScanAnswer>("scanQr", serde_json::json!({}))
            .map(|a| a.text)
    }

    /// Let the person choose the folder of the cloned vault (read only; the one before is let go).
    ///
    /// # Errors
    ///
    /// `cancelled`, `failed`.
    pub fn pick_folder(&self) -> Result<(), Refused> {
        self.call::<serde_json::Value>("pickFolder", serde_json::json!({}))
            .map(|_| ())
    }

    /// Let go of the folder (unpairing).
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn forget_folder(&self) -> Result<(), Refused> {
        self.call::<serde_json::Value>("forgetFolder", serde_json::json!({}))
            .map(|_| ())
    }

    /// The entries of `path` (names joined by `/`, empty for the folder itself).
    ///
    /// # Errors
    ///
    /// `no_folder`, `missing`, `failed`.
    pub fn list(&self, path: &str) -> Result<Vec<Entry>, Refused> {
        self.call::<ListAnswer>("listFolder", PathArgs { path, max: 0 })
            .map(|a| a.entries)
    }

    /// The text of the file `path`, at most `max` bytes.
    ///
    /// # Errors
    ///
    /// `no_folder`, `missing`, `too_large`, `failed`.
    pub fn read(&self, path: &str, max: u32) -> Result<String, Refused> {
        self.call::<TextAnswer>("readFile", PathArgs { path, max })
            .map(|a| a.text)
    }

    /// Whether screen protection is on (no screenshot, no picture in the app switcher, no recording). It is on unless
    /// the person switched it off.
    ///
    /// # Errors
    ///
    /// `unsupported` where there is no such thing, `failed`.
    pub fn screen_protection(&self) -> Result<bool, Refused> {
        self.call::<ProtectAnswer>("screenProtection", serde_json::json!({}))
            .map(|a| a.on)
    }

    /// Switch screen protection, kept and applied at once.
    ///
    /// # Errors
    ///
    /// `storage` (the choice could not be kept, nothing changed), `unsupported`, `failed`.
    pub fn set_screen_protection(&self, on: bool) -> Result<(), Refused> {
        self.call::<ProtectAnswer>("setScreenProtection", ProtectArgs { on })
            .map(|_| ())
    }

    /// The text on the clipboard, at most 512 characters; `None` when there is no text or it is longer. Only for a
    /// tap of the person, never at the start or in the background, and never written to a log.
    ///
    /// # Errors
    ///
    /// `unsupported`, `failed`.
    pub fn clipboard_text(&self) -> Result<Option<String>, Refused> {
        self.call::<ScanAnswer>("clipboardText", serde_json::json!({}))
            .map(|a| a.text.filter(|t| !t.is_empty()))
    }

    /// Register with the UnifiedPush distributor for the hub's VAPID key; the notice shows `title` and `text`.
    ///
    /// # Errors
    ///
    /// `no_distributor`, `failed`.
    pub fn push_register(&self, vapid: &str, title: &str, text: &str) -> Result<(), Refused> {
        self.call::<serde_json::Value>("pushRegister", PushArgs { vapid, title, text })
            .map(|_| ())
    }

    /// Unregister and forget the endpoint.
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn push_unregister(&self) -> Result<(), Refused> {
        self.call::<serde_json::Value>("pushUnregister", serde_json::json!({}))
            .map(|_| ())
    }

    /// What push looks like on this phone.
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn push_state(&self) -> Result<PushState, Refused> {
        self.call::<PushState>("pushState", serde_json::json!({}))
    }

    /// The installed app itself.
    ///
    /// # Errors
    ///
    /// `failed`.
    pub fn installed(&self) -> Result<PackageFacts, Refused> {
        self.call::<PackageFacts>("packageFacts", PackageArgs { path: None })
    }

    /// The package in the file `path`, which has to be in the app's private folders.
    ///
    /// # Errors
    ///
    /// `missing` (no such file there, or no package), `failed`.
    pub fn package_at(&self, path: &std::path::Path) -> Result<PackageFacts, Refused> {
        self.call::<PackageFacts>("packageFacts", PackageArgs { path: Some(path) })
    }

    /// Whether the person lets this app install packages.
    ///
    /// # Errors
    ///
    /// `unsupported` when the app's manifest does not ask for it.
    pub fn may_install(&self) -> Result<bool, Refused> {
        self.call::<AllowedAnswer>("mayInstall", serde_json::json!({}))
            .map(|a| a.allowed)
    }

    /// Open the page of the system where the person allows it; what holds when they come back. Say before what for.
    ///
    /// # Errors
    ///
    /// `unsupported`, `failed`.
    pub fn ask_to_install(&self) -> Result<bool, Refused> {
        self.call::<AllowedAnswer>("askToInstall", serde_json::json!({}))
            .map(|a| a.allowed)
    }

    /// Hand the package in `path` to the installer of Android, which asks the person. Only after a tap of the person,
    /// and only a file `appkit_mobile::update::Offer::accepts` took. When the app updates itself, the system ends it, so
    /// `Ok` is rarely seen.
    ///
    /// # Errors
    ///
    /// `not_allowed`, `cancelled`, `blocked`, `storage`, `unfit`, `missing`, `failed`.
    pub fn install(&self, path: &std::path::Path) -> Result<(), Refused> {
        self.call::<serde_json::Value>("installPackage", PackageArgs { path: Some(path) })
            .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_is_the_standard_alphabet_with_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(&[0xfb, 0xff]), "+/8=");
    }

    #[test]
    fn the_hex_of_the_android_side_is_read_whole_or_not_at_all() {
        assert_eq!(unhex(""), Some(vec![]));
        assert_eq!(unhex("00ff1a"), Some(vec![0, 255, 26]));
        for bad in ["0", "0g", "FF", "+1", "ä"] {
            assert_eq!(unhex(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_facts_of_a_package_are_read_as_the_android_side_sends_them() {
        let read = |code: u64| {
            serde_json::from_value::<PackageFacts>(serde_json::json!({
                "id": "io.github.example.app", "versionCode": code, "certificates": ["ab"],
            }))
        };
        assert_eq!(read(100_400).unwrap().version_code, 100_400);
        // The upper half of a 64-bit code is not cut off.
        assert!(read((1 << 32) + 5).is_err());
    }

    #[test]
    fn every_word_of_the_android_side_is_known_here() {
        let kotlin = [
            include_str!("../android/src/main/java/io/github/wkdsteve/appkit/AppkitPlugin.kt"),
            include_str!("../android/src/main/java/io/github/wkdsteve/appkit/Packages.kt"),
            include_str!("../android/src/main/java/io/github/wkdsteve/appkit/Sealed.kt"),
        ]
        .concat();
        let mut found = 0;
        for before in ["refuse(\"", "Refusal(\"", "finish(\"", "-> \""] {
            for rest in kotlin.split(before).skip(1) {
                let word = rest.split('"').next().unwrap();
                assert!(WORDS.contains(&word), "{word} is not in WORDS");
                found += 1;
            }
        }
        assert!(found > 40, "only {found} words found");
    }

    #[test]
    fn screen_protection_is_on_unless_off_can_be_read() {
        let kotlin =
            include_str!("../android/src/main/java/io/github/wkdsteve/appkit/ScreenProtection.kt")
                .replace('\r', "");
        assert!(
            kotlin.contains("getBoolean(KEY, true)"),
            "no choice kept yet: on"
        );
        assert!(
            kotlin.contains("catch (e: Exception) {\n            true\n"),
            "a choice that cannot be read: on"
        );
    }

    #[test]
    fn a_refusal_is_one_of_the_words_or_failed() {
        assert_eq!(Refused::of("cancelled").0, "cancelled");
        assert_eq!(Refused::of("<script>").0, "failed");
    }
}
