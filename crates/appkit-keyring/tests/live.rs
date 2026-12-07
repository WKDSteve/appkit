//! The real keyring of this system, behind two switches: the test is `#[ignore]`d (CI never runs ignored tests) and
//! it acts only with `APPKIT_KEYRING_LIVE=1`:
//!
//! ```text
//! APPKIT_KEYRING_LIVE=1 cargo test -p appkit-keyring --test live -- --ignored
//! ```
//!
//! It uses an account of its own (`live-test-<pid>-<nanos>` of the app `appkit-keyring-test`) and deletes it again,
//! also when an assertion fails.

use std::time::{SystemTime, UNIX_EPOCH};

use appkit_keyring::{Error, Secret, SecretKey, SecretStore, SystemStore};

const SWITCH: &str = "APPKIT_KEYRING_LIVE";

/// Deletes the test's entry when the test ends, also when it panics.
struct Cleanup<'a> {
    store: &'a SystemStore,
    key: SecretKey,
}

impl Drop for Cleanup<'_> {
    fn drop(&mut self) {
        let _ = self.store.delete(&self.key);
    }
}

#[test]
#[ignore = "touches the real keyring; run with APPKIT_KEYRING_LIVE=1 and --ignored"]
fn the_real_keyring_sets_replaces_reads_and_deletes() {
    if std::env::var(SWITCH).as_deref() != Ok("1") {
        println!("n/a  {SWITCH}=1 is not set, the real keyring stays untouched");
        return;
    }
    let store = match SystemStore::new() {
        Ok(store) => store,
        Err(Error::NotSupported) => {
            println!("n/a  this system has no supported keyring");
            return;
        }
        Err(err) => panic!("open: {err}"),
    };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let account = format!("live-test-{}-{nanos}", std::process::id());
    let key = SecretKey::new("appkit-keyring-test", &account).unwrap();
    let cleanup = Cleanup {
        store: &store,
        key: key.clone(),
    };

    assert!(
        store.get(&key).unwrap().is_none(),
        "a fresh account has no secret"
    );
    assert!(!store.delete(&key).unwrap(), "nothing to delete yet");

    store
        .set(&key, &Secret::new("first secret".to_owned()).unwrap())
        .unwrap();
    assert_eq!(
        store.get(&key).unwrap().unwrap().expose_for_use(),
        "first secret"
    );
    assert!(store.is_set(&key).unwrap());

    let longest = "\u{1F511}".repeat(appkit_keyring::MAX_SECRET_LEN / 4);
    store
        .set(&key, &Secret::new(longest.clone()).unwrap())
        .unwrap();
    assert_eq!(
        store.get(&key).unwrap().unwrap().expose_for_use(),
        longest,
        "replaced, also at the longest"
    );

    assert!(store.delete(&key).unwrap());
    assert!(store.get(&key).unwrap().is_none(), "deleted");
    assert!(!store.delete(&key).unwrap());
    drop(cleanup);
}
