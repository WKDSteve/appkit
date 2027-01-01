use super::*;
use crate::system::from_platform;

fn key(account: &str) -> SecretKey {
    SecretKey::new("tasks-desktop", account).expect("valid key")
}

fn secret(text: &str) -> Secret {
    Secret::new(text.to_owned()).expect("valid secret")
}

#[test]
fn set_then_get_gives_the_secret_for_use() {
    let store = MemoryStore::new();
    store.set(&key("smtp"), &secret("hunter2")).unwrap();
    let got = store.get(&key("smtp")).unwrap().expect("stored");
    assert_eq!(got.expose_for_use(), "hunter2");
}

#[test]
fn set_replaces_what_is_there() {
    let store = MemoryStore::new();
    store.set(&key("smtp"), &secret("old")).unwrap();
    store.set(&key("smtp"), &secret("new")).unwrap();
    assert_eq!(
        store.get(&key("smtp")).unwrap().unwrap().expose_for_use(),
        "new"
    );
    assert_eq!(store.len(), 1);
}

#[test]
fn get_without_a_secret_is_none() {
    let store = MemoryStore::new();
    assert!(store.get(&key("smtp")).unwrap().is_none());
    assert!(!store.is_set(&key("smtp")).unwrap());
}

#[test]
fn delete_says_whether_there_was_one() {
    let store = MemoryStore::new();
    store.set(&key("smtp"), &secret("x")).unwrap();
    assert!(store.is_set(&key("smtp")).unwrap());
    assert!(store.delete(&key("smtp")).unwrap());
    assert!(!store.delete(&key("smtp")).unwrap());
    assert!(store.get(&key("smtp")).unwrap().is_none());
    assert!(store.is_empty());
}

#[test]
fn apps_and_accounts_are_kept_apart() {
    let store = MemoryStore::new();
    store.set(&key("a"), &secret("1")).unwrap();
    store
        .set(&SecretKey::new("rules-desktop", "a").unwrap(), &secret("2"))
        .unwrap();
    store.set(&key("b"), &secret("3")).unwrap();
    assert_eq!(store.get(&key("a")).unwrap().unwrap().expose_for_use(), "1");
    assert_eq!(store.len(), 3);
}

#[test]
fn an_unavailable_store_refuses_every_call() {
    let store = MemoryStore::unavailable();
    assert_eq!(store.set(&key("smtp"), &secret("x")), Err(Error::NoAccess));
    assert_eq!(
        store.get(&key("smtp")).map(|s| s.is_some()),
        Err(Error::NoAccess)
    );
    assert_eq!(store.delete(&key("smtp")), Err(Error::NoAccess));
    assert_eq!(store.is_set(&key("smtp")), Err(Error::NoAccess));
}

#[test]
fn the_store_works_behind_dyn() {
    let store: Box<dyn SecretStore> = Box::new(MemoryStore::new());
    store.set(&key("smtp"), &secret("x")).unwrap();
    assert!(store.is_set(&key("smtp")).unwrap());
}

#[test]
fn app_names_are_checked() {
    for good in ["tasks-desktop", "a", "x1", &"a".repeat(MAX_APP_LEN)] {
        assert!(SecretKey::new(good, "smtp").is_ok(), "{good}");
    }
    for bad in [
        "",
        "Tasks",
        "1app",
        "-app",
        "a/b",
        "a.b",
        "a b",
        "ä",
        &"a".repeat(MAX_APP_LEN + 1),
    ] {
        assert_eq!(SecretKey::new(bad, "smtp"), Err(Error::InvalidApp), "{bad}");
    }
}

#[test]
fn account_names_are_checked() {
    for good in [
        "smtp",
        "me@example.org",
        "a/b.c",
        "Jörg Müller",
        &"a".repeat(MAX_ACCOUNT_LEN),
    ] {
        assert!(SecretKey::new("app", good).is_ok(), "{good}");
    }
    for bad in [
        "",
        " smtp",
        "smtp ",
        "a\nb",
        "a\tb",
        "a\0b",
        "a\u{7f}b",
        &"a".repeat(MAX_ACCOUNT_LEN + 1),
    ] {
        assert_eq!(
            SecretKey::new("app", bad),
            Err(Error::InvalidAccount),
            "{bad:?}"
        );
    }
}

#[test]
fn the_windows_target_is_unambiguous() {
    let one = SecretKey::new("app", "a.b").unwrap();
    assert_eq!(one.service(), "appkit/app");
    assert_eq!(one.target(), "appkit/app/a.b");
    // The app holds no `/`, so the first `/` after `appkit/` ends the app: these two never meet.
    assert_ne!(
        SecretKey::new("ab", "c").unwrap().target(),
        SecretKey::new("a", "b/c").unwrap().target()
    );
}

#[test]
fn secrets_are_checked() {
    assert!(Secret::new("x".repeat(MAX_SECRET_LEN)).is_ok());
    // A secret of characters that take two UTF-16 units each still fits in 2560 bytes of UTF-16.
    let emoji = "\u{1F511}".repeat(MAX_SECRET_LEN / 4);
    assert!(emoji.encode_utf16().count() * 2 <= 2560);
    assert!(Secret::new(emoji).is_ok());
    assert_eq!(Secret::new(String::new()).err(), Some(Error::InvalidSecret));
    assert_eq!(
        Secret::new("a\0b".to_owned()).err(),
        Some(Error::InvalidSecret)
    );
    assert_eq!(
        Secret::new("x".repeat(MAX_SECRET_LEN + 1)).err(),
        Some(Error::TooLong)
    );
}

#[test]
fn nothing_shows_the_secret_or_the_account() {
    let secret = secret("hunter2");
    let key = SecretKey::new("app", "me@example.org").unwrap();
    let shown = format!("{secret:?} {key:?} {:?}", MemoryStore::new());
    assert!(!shown.contains("hunter2"), "{shown}");
    assert!(!shown.contains("me@example.org"), "{shown}");
    assert_eq!(format!("{secret:?}"), "Secret(<redacted>)");

    let store = MemoryStore::new();
    store.set(&key, &secret).unwrap();
    assert!(!format!("{store:?}").contains("hunter2"));
    assert!(!format!("{store:?}").contains("me@example.org"));
}

#[derive(Debug)]
struct Leaky;

impl fmt::Display for Leaky {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("hunter2 me@example.org smtp.example.org")
    }
}

impl std::error::Error for Leaky {}

#[test]
fn errors_of_the_store_lose_what_they_carry() {
    use keyring_core::Error as K;
    let cases = [
        (K::PlatformFailure(Box::new(Leaky)), Error::Platform),
        (K::NoStorageAccess(Box::new(Leaky)), Error::NoAccess),
        (K::BadEncoding(b"hunter2".to_vec()), Error::BadData),
        (
            K::BadDataFormat(b"hunter2".to_vec(), Box::new(Leaky)),
            Error::BadData,
        ),
        (K::BadStoreFormat("hunter2".to_owned()), Error::Platform),
        (K::TooLong("me@example.org".to_owned(), 513), Error::TooLong),
        (
            K::Invalid("me@example.org".to_owned(), "smtp.example.org".to_owned()),
            Error::Rejected,
        ),
        (K::Ambiguous(Vec::new()), Error::Ambiguous),
        (K::NoDefaultStore, Error::NotSupported),
        (
            K::NotSupportedByStore("hunter2".to_owned()),
            Error::NotSupported,
        ),
    ];
    for (from, want) in cases {
        let got = from_platform(from);
        assert_eq!(got, want);
        let text = format!("{got} {got:?}");
        for word in ["hunter2", "me@example.org", "smtp.example.org", "513"] {
            assert!(!text.contains(word), "{text}");
        }
        assert!(std::error::Error::source(&got).is_none());
    }
}

#[test]
fn every_error_says_something_of_its_own() {
    let all = [
        Error::NotSupported,
        Error::NoAccess,
        Error::Platform,
        Error::Rejected,
        Error::TooLong,
        Error::BadData,
        Error::Ambiguous,
        Error::InvalidApp,
        Error::InvalidAccount,
        Error::InvalidSecret,
    ];
    let texts: std::collections::HashSet<String> = all.iter().map(ToString::to_string).collect();
    assert_eq!(texts.len(), all.len());
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
#[test]
fn other_systems_are_not_supported() {
    assert_eq!(SystemStore::new().map(|_| ()), Err(Error::NotSupported));
}

// Linux has its own test (`tests/linux.rs`): there the store opens only where a Secret Service runs.
#[cfg(any(windows, target_os = "macos"))]
#[test]
fn the_system_store_opens_without_touching_an_entry() {
    // Opening the store reads and writes nothing; only `live.rs` touches an entry, behind its switch.
    assert!(SystemStore::new().is_ok());
}
