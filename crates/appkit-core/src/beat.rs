//! An app says that it runs and what it has open, so that an update without a click never lands in the middle of work.
//!
//! The file is `busy/<id>.json` in the state folder of the family ([`state_dir`]:
//! `$XDG_STATE_HOME/appkit-family`, else `<home>/.local/state/appkit-family`; never below AppData, so an app and
//! hub-desktop see the same file whoever started them). hub-desktop reads it before it replaces the program of an app:
//!
//! * a beat younger than two minutes: the app runs, nothing is replaced;
//! * an older one: the app is gone (it was closed or it crashed);
//! * no file: the app never said anything, and it is never updated without a click.
//!
//! So a file that is there stays: [`Announcer`] writes a beat at the start, renews it every [`BEAT`] and marks it as
//! ended when it is dropped, and never removes it. When the app runs twice, the other process renews the file within
//! [`BEAT`], and the hub looks twice before it takes an old beat for an ended app.
//!
//! The file holds no path and nothing a person wrote. It is no lock: whoever can write the folder can write any beat.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::family::Vars;

/// The folder of the family below the state folder of the person.
const FAMILY_DIR: &str = "appkit-family";
/// The folder of the beats in it.
const BUSY_DIR: &str = "busy";
/// How often a beat is renewed. The reader takes one for old after four of them.
pub const BEAT: Duration = Duration::from_secs(30);

/// What an app has open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Doing {
    /// It runs and nothing would be lost.
    #[default]
    Idle,
    /// Something typed is not saved.
    Unsaved,
    /// It records.
    Recording,
    /// It plays something.
    Playback,
    /// It runs tests.
    TestRun,
}

impl Doing {
    /// The word in the file.
    #[must_use]
    pub const fn word(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Unsaved => "unsaved",
            Self::Recording => "recording",
            Self::Playback => "playback",
            Self::TestRun => "testrun",
        }
    }
}

/// The state folder of the family. Only an absolute folder counts; none: the app says nothing.
#[must_use]
pub fn state_dir(vars: Vars<'_>) -> Option<PathBuf> {
    let absolute = |name: &str| vars(name).filter(|p| p.is_absolute());
    absolute("XDG_STATE_HOME")
        .or_else(|| {
            absolute("USERPROFILE")
                .or_else(|| absolute("HOME"))
                .map(|home| home.join(".local").join("state"))
        })
        .map(|state| state.join(FAMILY_DIR))
}

/// What the file holds. The reader compares neither `pid` nor `started`: they are for a person who reads it.
#[derive(Serialize)]
struct Beat {
    at: u64,
    reason: &'static str,
    pid: u32,
    started: u64,
}

struct State {
    doing: Doing,
    ended: bool,
}

struct Shared {
    file: PathBuf,
    started: u64,
    /// Held while the file is written, so that no beat comes after the one that says the app ended.
    state: Mutex<State>,
    changed: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, state: &State) -> io::Result<()> {
        // The end is a beat of 1970: old for every reader, at once.
        let (at, reason) = if state.ended {
            (0, "ended")
        } else {
            (now(), state.doing.word())
        };
        let beat = Beat {
            at,
            reason,
            pid: std::process::id(),
            started: self.started,
        };
        let text = serde_json::to_string(&beat).map_err(io::Error::other)?;
        crate::fs::replace(&self.file, format!("{text}\n"))?;
        Ok(())
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Says that the app runs, for as long as it is held. Keep it until the app ends.
pub struct Announcer {
    shared: Arc<Shared>,
    renewing: Option<JoinHandle<()>>,
}

impl Announcer {
    /// Begin to say that the app `id` runs, in the state folder `family` ([`state_dir`]). `id` is the id hub-desktop has
    /// for the app: letters, digits and `-`.
    ///
    /// # Errors
    ///
    /// `id` cannot be a file name, or the first beat cannot be written. An app goes on without it: it is then not
    /// updated without a click.
    pub fn start(family: &Path, id: &str) -> io::Result<Self> {
        Self::start_every(family, id, BEAT)
    }

    fn start_every(family: &Path, id: &str, every: Duration) -> io::Result<Self> {
        if !valid_id(id) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "not the id of an app",
            ));
        }
        let dir = family.join(BUSY_DIR);
        std::fs::create_dir_all(&dir)?;
        let shared = Arc::new(Shared {
            file: dir.join(format!("{id}.json")),
            started: now(),
            state: Mutex::new(State {
                doing: Doing::Idle,
                ended: false,
            }),
            changed: Condvar::new(),
        });
        shared.write(&shared.lock())?;
        let renewing = {
            let shared = Arc::clone(&shared);
            std::thread::Builder::new()
                .name("appkit-beat".to_owned())
                .spawn(move || renew(&shared, every))?
        };
        Ok(Self {
            shared,
            renewing: Some(renewing),
        })
    }

    /// What the app has open from now on. Said at once; the same as before writes nothing.
    pub fn set(&self, doing: Doing) {
        let mut state = self.shared.lock();
        if state.doing != doing {
            state.doing = doing;
            // A write that failed is made up for by the next beat.
            let _ = self.shared.write(&state);
        }
    }
}

impl Drop for Announcer {
    fn drop(&mut self) {
        {
            let mut state = self.shared.lock();
            state.ended = true;
            let _ = self.shared.write(&state);
        }
        self.shared.changed.notify_all();
        if let Some(renewing) = self.renewing.take() {
            let _ = renewing.join();
        }
    }
}

fn renew(shared: &Shared, every: Duration) {
    let mut state = shared.lock();
    let mut due = Instant::now() + every;
    while !state.ended {
        let left = due.saturating_duration_since(Instant::now());
        if left.is_zero() {
            let _ = shared.write(&state);
            due = Instant::now() + every;
            continue;
        }
        state = shared
            .changed
            .wait_timeout(state, left)
            .unwrap_or_else(PoisonError::into_inner)
            .0;
    }
}

/// The rule of the reader: letters, digits and `-`.
pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

#[cfg(test)]
mod tests {
    use appkit_scratch::Scratch;
    use serde_json::Value;

    use super::*;

    fn read(dir: &Path, id: &str) -> Value {
        let text = std::fs::read_to_string(dir.join("busy").join(format!("{id}.json"))).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn an_app_says_at_once_that_it_runs_and_what_it_has_open() {
        let dir = Scratch::new("beat-says");
        let before = now();
        let beat = Announcer::start(&dir, "tasks").unwrap();
        let said = read(&dir, "tasks");
        assert_eq!(said["reason"], "idle");
        assert!(said["at"].as_u64().unwrap() >= before);
        assert_eq!(said["pid"], std::process::id());
        for (doing, word) in [
            (Doing::Unsaved, "unsaved"),
            (Doing::Recording, "recording"),
            (Doing::Playback, "playback"),
            (Doing::TestRun, "testrun"),
            (Doing::Idle, "idle"),
        ] {
            beat.set(doing);
            assert_eq!(read(&dir, "tasks")["reason"], word);
        }
    }

    /// The file stays: without one the reader takes the app for one that never said anything, and never updates it.
    #[test]
    fn an_app_that_ended_leaves_a_beat_that_is_old_for_every_reader() {
        let dir = Scratch::new("beat-ended");
        let beat = Announcer::start_every(&dir, "tasks", Duration::from_millis(5)).unwrap();
        beat.set(Doing::Unsaved);
        drop(beat);
        let said = read(&dir, "tasks");
        assert_eq!((&said["at"], &said["reason"]), (&0.into(), &"ended".into()));
        // No beat comes after the end.
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(read(&dir, "tasks")["at"], 0);
    }

    #[test]
    fn a_beat_is_renewed_also_after_another_process_of_the_app_ended() {
        let dir = Scratch::new("beat-renewed");
        let _beat = Announcer::start_every(&dir, "tasks", Duration::from_millis(20)).unwrap();
        drop(Announcer::start(&dir, "tasks").unwrap());
        let deadline = Instant::now() + Duration::from_secs(20);
        while read(&dir, "tasks")["at"] == 0 {
            assert!(Instant::now() < deadline, "the beat was never renewed");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(read(&dir, "tasks")["reason"], "idle");
    }

    #[test]
    fn an_id_is_never_a_path() {
        let dir = Scratch::new("beat-id");
        for id in ["", "../tasks", "a/b", "a\\b", "a.b", "C:x"] {
            assert!(Announcer::start(&dir, id).is_err(), "{id}");
        }
        assert!(!dir.join("busy").exists());
    }

    #[test]
    fn the_state_folder_is_the_one_of_the_reader() {
        let root = Scratch::new("beat-state");
        let find = |pairs: &[(&str, &Path)]| {
            state_dir(&|name| {
                pairs
                    .iter()
                    .find(|(n, _)| *n == name)
                    .map(|(_, p)| p.to_path_buf())
            })
        };
        let state = root.join("state");
        let home = root.join("home");
        assert_eq!(
            find(&[("XDG_STATE_HOME", &state), ("USERPROFILE", &home)]),
            Some(state.join("appkit-family"))
        );
        let below = home.join(".local").join("state").join("appkit-family");
        assert_eq!(find(&[("USERPROFILE", &home)]), Some(below.clone()));
        assert_eq!(
            find(&[("XDG_STATE_HOME", Path::new("rel")), ("HOME", &home)]),
            Some(below)
        );
        assert_eq!(find(&[]), None);
    }
}
