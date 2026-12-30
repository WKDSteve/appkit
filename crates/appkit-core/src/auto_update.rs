//! The box "update automatically" of one app: read and ticked by the app itself.
//!
//! hub-desktop is the only updater of the family. It keeps what a person chose in `auto-update.json` in the state
//! folder of the family ([`crate::beat::state_dir`]) and reads it at the start of each of its rounds. An app that shows
//! its own box reads and writes that same file through this module, so the box in the app and the one in the hub are one:
//!
//! ```json
//! {"all": false, "apps": {"tasks": true}, "hint_shown": true}
//! ```
//!
//! `all` is the box of the hub for every app, `apps.<id>` the one of an app, `hint_shown` whether the note of the first
//! start was seen, in the hub or in any app. Everything is off until a person ticks it.
//!
//! An app changes only its own box and the note. The rest of the file stays as it is, also keys this version does not
//! know. A file that cannot be used counts as off and is never written over: a person may want what is in it.

use std::fs::{File, TryLockError};
use std::io::{self, Read};
use std::path::Path;
use std::time::Duration;

use serde_json::{Map, Value};

/// The choices of a person.
const FILE: &str = "auto-update.json";
/// Held by whoever writes the file, the hub too.
const LOCK_FILE: &str = "auto-update.lock";
/// A choice is a few lines; a huge file is not one.
const MAX_BYTES: u64 = 64 * 1024;
/// Somebody else writes for milliseconds: how often it is tried again, and after how long.
const TRIES: u32 = 40;
const PAUSE: Duration = Duration::from_millis(25);

/// What the file says about one app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Choice {
    /// The box of the hub is ticked: every app is updated, whatever its own box says.
    pub all: bool,
    /// The box of this app is ticked.
    pub own: bool,
    /// The note of the first start was seen.
    pub hint_shown: bool,
}

/// What an app may change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    /// Tick or clear its own box.
    Own(bool),
    /// The note of the first start was seen.
    HintShown,
}

/// Why the choice cannot be read or was not written.
#[derive(Debug)]
pub enum Error {
    /// The file is there and cannot be used. It stays as it is.
    Broken,
    /// Somebody else held the file for the whole of the wait.
    Busy,
    /// `id` is not the id of an app.
    NotAnId,
    /// The folder or the file, as the system says it. May name a path: for the log, not for the page.
    Io(io::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Broken => f.write_str("the file of the choice cannot be used"),
            Self::Busy => f.write_str("another program is writing the choice"),
            Self::NotAnId => f.write_str("not the id of an app"),
            Self::Io(e) => write!(f, "the choice cannot be written: {e}"),
        }
    }
}

impl std::error::Error for Error {}

/// What the person chose for the app `id`, in the state folder `family`. No file: nothing is ticked.
///
/// # Errors
///
/// [`Error::Broken`] and [`Error::NotAnId`]; the caller shows the box as off and not to be changed.
pub fn read(family: &Path, id: &str) -> Result<Choice, Error> {
    if !crate::beat::valid_id(id) {
        return Err(Error::NotAnId);
    }
    let doc = document(&family.join(FILE))?;
    Ok(Choice {
        all: flag(&doc, "all"),
        own: doc
            .get("apps")
            .and_then(Value::as_object)
            .is_some_and(|apps| flag(apps, id)),
        hint_shown: flag(&doc, "hint_shown"),
    })
}

/// Change the choice for the app `id` in the state folder `family`, under the lock of the family. May wait for a second
/// while another program writes: not for a thread that must not block.
///
/// # Errors
///
/// [`Error`]; the file is then as it was.
pub fn change(family: &Path, id: &str, change: Change) -> Result<(), Error> {
    if !crate::beat::valid_id(id) {
        return Err(Error::NotAnId);
    }
    std::fs::create_dir_all(family).map_err(Error::Io)?;
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(family.join(LOCK_FILE))
        .map_err(Error::Io)?;
    hold(&lock)?;
    let path = family.join(FILE);
    let mut doc = document(&path)?;
    match change {
        Change::Own(on) => {
            let apps = doc
                .entry("apps")
                .or_insert_with(|| Value::Object(Map::new()));
            // `document` lets nothing but an object through.
            let Value::Object(apps) = apps else {
                return Err(Error::Broken);
            };
            apps.insert(id.to_owned(), Value::Bool(on));
        }
        Change::HintShown => {
            doc.insert("hint_shown".to_owned(), Value::Bool(true));
        }
    }
    let text = serde_json::to_string_pretty(&doc).map_err(|e| Error::Io(io::Error::other(e)))?;
    crate::fs::replace(&path, format!("{text}\n")).map_err(|e| Error::Io(e.into()))
}

/// Take the lock; it goes when the file is closed.
fn hold(lock: &File) -> Result<(), Error> {
    for _ in 0..TRIES {
        match lock.try_lock() {
            Ok(()) => return Ok(()),
            Err(TryLockError::WouldBlock) => std::thread::sleep(PAUSE),
            Err(TryLockError::Error(e)) => return Err(Error::Io(e)),
        }
    }
    Err(Error::Busy)
}

fn flag(doc: &Map<String, Value>, key: &str) -> bool {
    doc.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// The file as an object of the shape the hub reads; an empty one when there is none. A file the hub would refuse is
/// refused here too, or the box would show a tick that the hub does not see.
fn document(path: &Path) -> Result<Map<String, Value>, Error> {
    match std::fs::metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Map::new()),
        Ok(meta) if meta.is_file() => {}
        _ => return Err(Error::Broken),
    }
    let mut text = String::new();
    let read = File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_string(&mut text))
        .map_err(|_| Error::Broken)?;
    if read as u64 > MAX_BYTES {
        return Err(Error::Broken);
    }
    let Ok(Value::Object(doc)) = serde_json::from_str(&text) else {
        return Err(Error::Broken);
    };
    let flags = ["all", "hint_shown"]
        .iter()
        .all(|key| doc.get(*key).is_none_or(Value::is_boolean));
    let apps = doc.get("apps").is_none_or(|apps| {
        apps.as_object()
            .is_some_and(|apps| apps.values().all(Value::is_boolean))
    });
    if flags && apps {
        Ok(doc)
    } else {
        Err(Error::Broken)
    }
}

#[cfg(test)]
mod tests {
    use appkit_scratch::Scratch;

    use super::*;

    fn text(dir: &Path) -> String {
        std::fs::read_to_string(dir.join(FILE)).unwrap()
    }

    #[test]
    fn nothing_is_ticked_until_a_person_ticks_it() {
        let dir = Scratch::new("auto-update-first");
        let family = dir.join("appkit-family");
        assert_eq!(read(&family, "tasks").unwrap(), Choice::default());
        // Looking makes no folder.
        assert!(!family.exists());
        change(&family, "tasks", Change::Own(true)).unwrap();
        let ticked = read(&family, "tasks").unwrap();
        assert_eq!((ticked.all, ticked.own), (false, true));
        assert!(!read(&family, "rules").unwrap().own);
        change(&family, "tasks", Change::Own(false)).unwrap();
        assert!(!read(&family, "tasks").unwrap().own);
    }

    #[test]
    fn an_app_changes_its_own_box_and_leaves_the_rest_of_the_file() {
        let dir = Scratch::new("auto-update-rest");
        let before = r#"{"all": true, "apps": {"rules": true, "tasks": true}, "hint_shown": false, "later": [1]}"#;
        std::fs::write(dir.join(FILE), before).unwrap();
        change(&dir, "tasks", Change::Own(false)).unwrap();
        change(&dir, "tasks", Change::HintShown).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&text(&dir)).unwrap(),
            serde_json::json!({
                "all": true, "apps": {"rules": true, "tasks": false}, "hint_shown": true, "later": [1]
            })
        );
        assert_eq!(
            read(&dir, "rules").unwrap(),
            Choice {
                all: true,
                own: true,
                hint_shown: true
            }
        );
    }

    /// The reader of the hub refuses the same ones (`NOT_THIS_SHAPE` and `UNREADABLE` in its `auto_update.rs`).
    #[test]
    fn a_file_that_cannot_be_used_is_said_and_never_written_over() {
        let dir = Scratch::new("auto-update-broken");
        let huge = format!("{{\"later\": \"{}\"}}", "x".repeat(70_000));
        for broken in [
            "",
            "{",
            "[true]",
            "true",
            r#"{"all": "yes"}"#,
            r#"{"apps": ["tasks"]}"#,
            r#"{"apps": {"rules": 1}}"#,
            r#"{"apps": null}"#,
            r#"{"hint_shown": 1}"#,
            &huge,
        ] {
            std::fs::write(dir.join(FILE), broken).unwrap();
            let short = &broken[..broken.len().min(40)];
            assert!(matches!(read(&dir, "tasks"), Err(Error::Broken)), "{short}");
            for what in [Change::Own(true), Change::HintShown] {
                assert!(
                    matches!(change(&dir, "tasks", what), Err(Error::Broken)),
                    "{short}"
                );
            }
            assert_eq!(text(&dir), broken, "{short}");
        }
    }

    #[test]
    fn a_folder_in_the_place_of_the_file_is_no_choice() {
        let dir = Scratch::new("auto-update-folder");
        std::fs::create_dir_all(dir.join(FILE)).unwrap();
        assert!(matches!(read(&dir, "tasks"), Err(Error::Broken)));
        assert!(matches!(
            change(&dir, "tasks", Change::Own(true)),
            Err(Error::Broken)
        ));
    }

    #[test]
    fn a_change_waits_for_the_one_who_writes_and_gives_up_in_the_end() {
        let dir = Scratch::new("auto-update-lock");
        std::fs::create_dir_all(&*dir).unwrap();
        let other = File::create(dir.join(LOCK_FILE)).unwrap();
        other.lock().unwrap();
        assert!(matches!(
            change(&dir, "tasks", Change::Own(true)),
            Err(Error::Busy)
        ));
        assert!(!dir.join(FILE).exists());
        let waiting = std::thread::spawn({
            let dir = dir.to_path_buf();
            move || change(&dir, "tasks", Change::Own(true))
        });
        std::thread::sleep(PAUSE * 2);
        drop(other);
        waiting.join().unwrap().unwrap();
        assert!(read(&dir, "tasks").unwrap().own);
    }

    #[test]
    fn changes_of_several_apps_at_once_are_all_kept() {
        let dir = Scratch::new("auto-update-many");
        let ids = ["tasks", "rules", "testing", "docmap", "ai"];
        std::thread::scope(|scope| {
            for id in ids {
                scope.spawn(|| change(&dir, id, Change::Own(true)).unwrap());
            }
        });
        for id in ids {
            assert!(read(&dir, id).unwrap().own, "{id}");
        }
    }

    #[test]
    fn only_the_id_of_an_app_is_a_key() {
        let dir = Scratch::new("auto-update-id");
        for id in ["", "../tasks", "a b", "a.b"] {
            assert!(matches!(read(&dir, id), Err(Error::NotAnId)), "{id}");
            assert!(matches!(
                change(&dir, id, Change::Own(true)),
                Err(Error::NotAnId)
            ));
        }
        assert!(!dir.join(FILE).exists());
    }
}
