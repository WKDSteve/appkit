//! Opening a recording in takt, the player of the family, at a position.
//!
//! The contract is `docs/AUFRUF.md` of takt. takt is looked for in its own install folder
//! (`%LOCALAPPDATA%\takt\bin`) and nowhere else: not on `PATH`, not in the working folder. It counts only with the
//! library that plays files next to it. The kit never installs it. The contract names that place on Windows only, so
//! elsewhere the answer is always no.
//!
//! Not a way to open files. The recording must be a video by its name, on this machine, and lie below one of the
//! folders the app gives (`roots`), after `..` and links are resolved: the checks of [`crate::document`]. What is
//! opened is that resolved file. A share is refused also where the person entered it as a folder. The checks and the
//! start are one call ([`open`]), so no caller can have the second without the first.
//!
//! takt gets `--reuse-window --start=<seconds> -- <file>`, each an argument of its own, no shell: the recording goes to
//! the window that is open, else to a new one (a takt that does not know an option skips it). It is not waited for,
//! and its exit code would not say whether the film plays.

use std::path::{Path, PathBuf};

use crate::document::{checked_as, on_this_machine};
use crate::env::Env;

/// The latest position that is opened, in milliseconds: 99:59:59.999.
pub const MAX_AT_MS: u64 = 359_999_999;

/// The endings of a recording: the video endings among the media takt takes (no sound alone).
const ENDINGS: [&str; 14] = [
    "mkv", "mp4", "m4v", "mov", "webm", "avi", "wmv", "ts", "m2ts", "mts", "mpg", "mpeg", "flv",
    "ogv",
];
/// The folder takt installs itself into, below the local application data of the person.
const FOLDER: &str = "takt/bin";
const PLAYER: &str = "takt-player.exe";
/// Without it takt starts but plays no file; its published build comes without.
const LIBRARY: &str = "libmpv-2.dll";

const NOT_INSTALLED: &str = "takt is not installed";
const NO_LIBRARY: &str = "takt lacks the library that plays files (libmpv-2.dll)";

/// Whether takt on this machine can open a recording, so that a page offers it. Never outside Windows.
#[must_use]
pub fn available(env: &Env) -> bool {
    find(env).is_ok()
}

/// Open the recording `file` in takt at `at_ms` milliseconds; does not wait for it. The file must lie below one of
/// `roots`, the folders the app knows its recordings in.
///
/// # Errors
///
/// A short reason without a path: the position or the file is not one to open, takt is not there (then nothing was
/// started), or it could not be started.
pub fn open(file: &Path, roots: &[PathBuf], at_ms: u64, env: &Env) -> Result<(), String> {
    open_with(file, roots, at_ms, find(env), &Machine)
}

/// The program file of takt, or what is missing.
fn find(env: &Env) -> Result<PathBuf, &'static str> {
    if cfg!(windows) {
        find_in(env)
    } else {
        Err(NOT_INSTALLED)
    }
}

/// The folder takt would be in: none where the variable is unset, relative or a share.
fn folder(env: &Env) -> Option<PathBuf> {
    env.path("LOCALAPPDATA")
        .filter(|dir| on_this_machine(dir))
        .map(|dir| dir.join(FOLDER))
}

fn find_in(env: &Env) -> Result<PathBuf, &'static str> {
    let folder = folder(env).ok_or(NOT_INSTALLED)?;
    let player = folder.join(PLAYER);
    if !player.is_file() {
        return Err(NOT_INSTALLED);
    }
    if !folder.join(LIBRARY).is_file() {
        return Err(NO_LIBRARY);
    }
    Ok(player)
}

fn is_video(path: &Path) -> bool {
    path.extension().is_some_and(|ending| {
        ENDINGS
            .iter()
            .any(|known| ending.eq_ignore_ascii_case(known))
    })
}

/// The arguments of takt. `file` is absolute and behind `--`, so it is never read as an option.
fn args(file: &str, at_ms: u64) -> [String; 4] {
    [
        "--reuse-window".to_owned(),
        // Whole milliseconds as seconds with exactly three places; no floating point.
        format!("--start={}.{:03}", at_ms / 1000, at_ms % 1000),
        "--".to_owned(),
        file.to_owned(),
    ]
}

/// What starts takt: the system, or a double in a test.
trait Start {
    fn program(&self, program: &Path, args: &[&str]) -> Result<(), String>;
}

struct Machine;

impl Start for Machine {
    fn program(&self, program: &Path, args: &[&str]) -> Result<(), String> {
        let opts = crate::launch::LaunchOpts {
            // Its own folder, so that takt does not hold the folder the hub was started in.
            cwd: program.parent().ok_or("takt has no folder")?,
            window: crate::launch::Window::Default,
        };
        crate::launch::spawn(program, args, &opts).map(|_pid| ())
    }
}

fn open_with(
    file: &Path,
    roots: &[PathBuf],
    at_ms: u64,
    takt: Result<PathBuf, &'static str>,
    start: &dyn Start,
) -> Result<(), String> {
    if at_ms > MAX_AT_MS {
        return Err("the position is past 99:59:59.999".to_owned());
    }
    let file = checked_as(file, roots, &is_video, "only a video recording is opened")?;
    let file = file.to_str().ok_or("the name of the file is no text")?;
    let program = takt?;
    let args = args(file, at_ms);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // The reason of the system may name a path: it is not passed on.
    start
        .program(&program, &args)
        .map_err(|_| "takt could not be started".to_owned())
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use appkit_scratch::Scratch;

    use super::*;
    use crate::editor::strip_verbatim;

    /// Writes down what would have been started.
    #[derive(Default)]
    struct Double {
        calls: RefCell<Vec<(PathBuf, Vec<String>)>>,
        broken: bool,
    }

    impl Start for Double {
        fn program(&self, program: &Path, args: &[&str]) -> Result<(), String> {
            let args = args.iter().map(|a| (*a).to_owned()).collect();
            self.calls.borrow_mut().push((program.to_path_buf(), args));
            if self.broken {
                Err("C:/secret".to_owned())
            } else {
                Ok(())
            }
        }
    }

    /// Local application data with the given files in takt's folder, and `videos/a & b.mkv` beside it.
    fn machine(tag: &str, files: &[&str]) -> Scratch {
        let dir = Scratch::new(tag);
        std::fs::create_dir_all(dir.join(FOLDER)).unwrap();
        std::fs::create_dir_all(dir.join("videos")).unwrap();
        for file in files {
            std::fs::write(dir.join(FOLDER).join(file), "x").unwrap();
        }
        std::fs::write(dir.join("videos/a & b.mkv"), "x").unwrap();
        dir
    }

    fn env(dir: &Scratch) -> Env {
        Env::from_pairs([("LOCALAPPDATA", dir.to_path_buf().into_os_string())])
    }

    fn real(path: PathBuf) -> String {
        strip_verbatim(path.canonicalize().unwrap())
            .to_string_lossy()
            .into_owned()
    }

    /// `open` with a takt that is there and a stand-in for the start; the reason, when nothing was started.
    fn refused(file: &Path, roots: &[PathBuf], at_ms: u64) -> String {
        let double = Double::default();
        let takt = Ok(PathBuf::from("/apps/takt-player.exe"));
        let answer = open_with(file, roots, at_ms, takt, &double);
        assert!(double.calls.borrow().is_empty(), "{}", file.display());
        answer.unwrap_err()
    }

    #[test]
    fn takt_counts_only_with_the_player_and_the_library_in_its_folder() {
        for (tag, files, want) in [
            ("takt-none", &[][..], Err(NOT_INSTALLED)),
            ("takt-library", &[LIBRARY][..], Err(NOT_INSTALLED)),
            ("takt-player", &[PLAYER][..], Err(NO_LIBRARY)),
            ("takt-both", &[PLAYER, LIBRARY][..], Ok(())),
        ] {
            let dir = machine(tag, files);
            let found = find_in(&env(&dir));
            assert_eq!(found, want.map(|()| dir.join(FOLDER).join(PLAYER)), "{tag}");
            // Never outside Windows, whatever lies there.
            assert_eq!(
                available(&env(&dir)),
                cfg!(windows) && want.is_ok(),
                "{tag}"
            );
        }
    }

    #[test]
    fn takt_is_looked_for_in_its_own_folder_of_this_machine_only() {
        let dir = machine("takt-where", &[PLAYER, LIBRARY]);
        // A program of that name on `PATH` is not it.
        let on_path = Env::from_pairs([("PATH", dir.join(FOLDER).into_os_string())]);
        assert_eq!(find_in(&on_path), Err(NOT_INSTALLED));
        assert_eq!(folder(&env(&dir)), Some(dir.join(FOLDER)));
        for nowhere in ["", ".", "relative/data"] {
            assert_eq!(folder(&Env::from_pairs([("LOCALAPPDATA", nowhere)])), None);
        }
        #[cfg(windows)]
        assert_eq!(
            folder(&Env::from_pairs([(
                "LOCALAPPDATA",
                "\\\\server.invalid\\share"
            )])),
            None
        );
    }

    #[test]
    fn without_takt_nothing_starts_and_the_reason_is_said() {
        let dir = machine("takt-missing", &[PLAYER]);
        let roots = [dir.join("videos")];
        let file = dir.join("videos/a & b.mkv");
        for reason in [NOT_INSTALLED, NO_LIBRARY] {
            let double = Double::default();
            let answer = open_with(&file, &roots, 0, Err(reason), &double);
            assert_eq!(answer, Err(reason.to_owned()));
            assert!(double.calls.borrow().is_empty());
        }
        // The public call, on a machine where takt is not complete.
        let want = if cfg!(windows) {
            NO_LIBRARY
        } else {
            NOT_INSTALLED
        };
        assert_eq!(open(&file, &roots, 0, &env(&dir)), Err(want.to_owned()));
    }

    #[test]
    fn takt_gets_the_position_and_the_file_as_arguments_of_their_own() {
        let dir = machine("takt-args", &[PLAYER, LIBRARY]);
        let roots = [dir.join("videos")];
        let file = dir.join("videos/a & b.mkv");
        let player = dir.join(FOLDER).join(PLAYER);
        let double = Double::default();
        let positions = [
            (0, "--start=0.000"),
            (7, "--start=0.007"),
            (312_500, "--start=312.500"),
            (MAX_AT_MS, "--start=359999.999"),
        ];
        for (at_ms, _) in positions {
            open_with(&file, &roots, at_ms, find_in(&env(&dir)), &double).unwrap();
        }
        let want: Vec<_> = positions
            .iter()
            .map(|(_, start)| {
                let args = ["--reuse-window", start, "--", &real(file.clone())];
                (player.clone(), args.map(str::to_owned).to_vec())
            })
            .collect();
        assert_eq!(*double.calls.borrow(), want);
    }

    #[test]
    fn a_position_past_the_latest_starts_nothing() {
        let dir = machine("takt-late", &[]);
        let roots = [dir.join("videos")];
        for at_ms in [MAX_AT_MS + 1, u64::MAX] {
            assert_eq!(
                refused(&dir.join("videos/a & b.mkv"), &roots, at_ms),
                "the position is past 99:59:59.999"
            );
        }
    }

    #[test]
    fn only_a_video_by_its_name_is_a_recording() {
        let dir = machine("takt-kind", &[]);
        let roots = [dir.join("videos")];
        let double = Double::default();
        for ending in ENDINGS {
            let file = dir.join(format!("videos/x.{}", ending.to_uppercase()));
            std::fs::write(&file, "x").unwrap();
            open_with(&file, &roots, 0, Ok(PathBuf::from("/takt")), &double).unwrap();
        }
        assert_eq!(double.calls.borrow().len(), ENDINGS.len());
        std::fs::create_dir(dir.join("videos/folder.mkv")).unwrap();
        for name in [
            "videos/x.exe",
            "videos/x.mp3",
            "videos/x.m3u",
            "videos/x.mkv.lnk",
            "videos/x",
            "videos/a.mkv:b",
            "videos/folder.mkv",
        ] {
            let file = dir.join(name);
            if !name.contains(':') && !file.exists() {
                std::fs::write(&file, "x").unwrap();
            }
            assert_eq!(
                refused(&file, &roots, 0),
                "only a video recording is opened",
                "{name}"
            );
        }
    }

    #[test]
    fn a_recording_lies_below_a_folder_of_the_app() {
        let dir = machine("takt-below", &[]);
        let roots = [dir.join("videos")];
        std::fs::write(dir.join("other.mkv"), "x").unwrap();
        assert_eq!(
            refused(&dir.join("videos/../other.mkv"), &roots, 0),
            "the file lies outside the folders that were entered"
        );
        assert_eq!(
            refused(&dir.join("videos/a & b.mkv"), &[], 0),
            "no folder is entered that files may be opened from"
        );
        assert_eq!(
            refused(&dir.join("videos/none.mkv"), &roots, 0),
            "the file is not there"
        );
        // A relative path would be read from wherever the hub was started.
        assert_eq!(
            refused(Path::new("out.mp4"), &roots, 0),
            "the file is not on this machine"
        );
        assert_eq!(
            refused(&dir.join("videos/a\n.mkv"), &roots, 0),
            "the name of the file holds a control character"
        );
    }

    #[test]
    fn a_link_that_leads_out_or_to_another_kind_of_file_is_refused() {
        let dir = machine("takt-link", &[]);
        let roots = [dir.join("videos")];
        std::fs::write(dir.join("other.mkv"), "x").unwrap();
        std::fs::write(dir.join("videos/run.exe"), "x").unwrap();
        for (link, target) in [
            ("videos/out.mkv", "other.mkv"),
            ("videos/program.mkv", "videos/run.exe"),
        ] {
            #[cfg(unix)]
            std::os::unix::fs::symlink(dir.join(target), dir.join(link)).unwrap();
            // Windows lets only some accounts make a link: without the right there is nothing to check here.
            #[cfg(windows)]
            if std::os::windows::fs::symlink_file(dir.join(target), dir.join(link)).is_err() {
                println!("n/a  this account may not make a link");
                return;
            }
        }
        assert_eq!(
            refused(&dir.join("videos/out.mkv"), &roots, 0),
            "the file lies outside the folders that were entered"
        );
        assert_eq!(
            refused(&dir.join("videos/program.mkv"), &roots, 0),
            "only a video recording is opened"
        );
    }

    /// A share is refused by its name, before the disk is asked; a stream also where its name ends like a video.
    #[cfg(windows)]
    #[test]
    fn a_share_a_device_and_a_stream_are_no_recordings() {
        let dir = machine("takt-share", &[]);
        let roots = [
            dir.join("videos"),
            PathBuf::from("\\\\server.invalid\\share"),
        ];
        for name in [
            "\\\\server.invalid\\share\\a.mkv",
            "//server.invalid/share/a.mkv",
            "\\\\?\\UNC\\server.invalid\\share\\a.mkv",
            "\\\\.\\pipe\\a.mkv",
            "C:a.mkv",
        ] {
            assert_eq!(
                refused(Path::new(name), &roots, 0),
                "the file is not on this machine",
                "{name}"
            );
        }
        std::fs::write(dir.join("videos/run.exe:x.mkv"), "x").unwrap();
        assert_eq!(
            refused(&dir.join("videos/run.exe:x.mkv"), &roots, 0),
            "only a video recording is opened"
        );
    }

    #[test]
    fn a_start_that_fails_is_said_without_a_path() {
        let dir = machine("takt-broken", &[PLAYER, LIBRARY]);
        let roots = [dir.join("videos")];
        let double = Double {
            broken: true,
            ..Double::default()
        };
        let file = dir.join("videos/a & b.mkv");
        assert_eq!(
            open_with(&file, &roots, 0, find_in(&env(&dir)), &double),
            Err("takt could not be started".to_owned())
        );
        assert_eq!(double.calls.borrow().len(), 1);
    }
}
