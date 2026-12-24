//! Replacing a file in one step: a new file beside it, then a rename over it.
//!
//! What every file of the kit that is written more than once goes through ([`replace`]), so that each of them has all
//! of it:
//!
//! * A reader sees the old file or the new one, never a half. When the new one cannot take its place, the old one is
//!   left byte for byte and nothing is left beside it. The old file is never removed first.
//! * The file beside has a name of its own per call (`<name>.<pid>.<number>.tmp`) and is made new, so two writers,
//!   threads or processes, never share it, and a link somebody put there is not followed.
//! * It has its rights before its first byte ([`Rights`]).
//! * Windows refuses the rename while another program holds one of the two files (a virus scanner reads what was just
//!   written): it is tried again for a third of a second. That blocks the thread; it is meant for small files.
//! * What a crash left beside a file goes with a write an hour or more later.
//!
//! Not promised: the bytes are not flushed to the disk before the rename, so a power cut can still cost the new file.

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// Who may do what with the new file. The rights of the old one do not count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Rights {
    /// What the system gives a new file: the umask, on Windows the rights of the folder.
    #[default]
    Default,
    /// The person alone, for a key or a token: mode 0600, on Windows a list of rights that names only this user and
    /// takes nothing from the folder.
    Owner,
    /// A program anybody may start: mode 0755. On Windows the same as [`Rights::Default`].
    Executable,
}

/// The step at which [`replace`] stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// The file beside could not be made or written.
    Write,
    /// Its rights could not be set.
    Rights,
    /// It could not take the place of the old file.
    Rename,
}

/// Why a file was not replaced. The old one is as it was.
#[derive(Debug)]
pub struct ReplaceError {
    pub step: Step,
    /// The file the step failed at: the one beside for [`Step::Write`] and [`Step::Rights`], the one to replace for
    /// [`Step::Rename`].
    pub path: PathBuf,
    pub source: io::Error,
}

impl fmt::Display for ReplaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = self.path.display();
        match self.step {
            Step::Write | Step::Rename => write!(f, "cannot write {path}: {}", self.source),
            Step::Rights => write!(f, "cannot make {path} executable: {}", self.source),
        }
    }
}

impl std::error::Error for ReplaceError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

/// The error of the system as it was, for a caller that answers with an [`io::Error`].
impl From<ReplaceError> for io::Error {
    fn from(e: ReplaceError) -> Self {
        e.source
    }
}

/// Put `bytes` in the place of the file `path` (or make it), with the rights the system gives a new file. The folder
/// must be there.
///
/// # Errors
///
/// [`ReplaceError`]; the old file is as it was.
pub fn replace(path: &Path, bytes: impl AsRef<[u8]>) -> Result<(), ReplaceError> {
    replace_with(path, bytes, Rights::Default)
}

/// [`replace`] with `rights` for the new file.
///
/// # Errors
///
/// [`ReplaceError`]; the old file is as it was.
pub fn replace_with(
    path: &Path,
    bytes: impl AsRef<[u8]>,
    rights: Rights,
) -> Result<(), ReplaceError> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // Only cleaning up: a folder that cannot be listed can still take the file.
    let _ = remove_temps_older_than(path, LEFTOVER_AGE);
    let (temp, mut file) = open_beside(path, rights, &NEXT)?;
    let written = file.write_all(bytes.as_ref());
    // Closed before the rename and before the removal: Windows wants it so.
    drop(file);
    let failed = |step, at: &Path, source| {
        let _ = fs::remove_file(&temp);
        ReplaceError {
            step,
            path: at.to_owned(),
            source,
        }
    };
    written.map_err(|e| failed(Step::Write, &temp, e))?;
    rename_over(&temp, path).map_err(|e| failed(Step::Rename, path, e))
}

/// May only the person read or write `path`, as [`Rights::Owner`] makes it? (Unix: nothing for the group and others.)
///
/// # Errors
///
/// The rights cannot be read.
pub fn is_owner_only(path: &Path) -> io::Result<bool> {
    #[cfg(windows)]
    {
        crate::acl::is_user_only(path)
    }
    #[cfg(not(windows))]
    {
        let meta = fs::metadata(path)?;
        #[cfg(unix)]
        let open = {
            use std::os::unix::fs::PermissionsExt as _;
            meta.permissions().mode() & 0o077 != 0
        };
        #[cfg(not(unix))]
        let open = meta.is_file();
        Ok(!open)
    }
}

/// Take a file that others may read, one an older version made, for the person alone: its content goes into a new file
/// with [`Rights::Owner`] in its place, so a program that has the old one open cannot change the new one. Whether
/// there was something to do. The file of a link is changed, the link stays.
///
/// What was read before stays read: a key that others really had needs to be made anew.
///
/// # Errors
///
/// The file cannot be read or replaced; it is as it was.
pub fn restrict_to_owner(path: &Path) -> io::Result<bool> {
    if is_owner_only(path)? {
        return Ok(false);
    }
    let file = fs::canonicalize(path)?;
    let bytes = fs::read(&file)?;
    replace_with(&file, bytes, Rights::Owner)?;
    Ok(true)
}

/// Is `name` the name of a file [`replace`] writes beside another one? For a folder that must become empty: a program
/// that was cut off may have left one.
#[must_use]
pub fn is_temp(name: &OsStr) -> bool {
    replaced_by(name).is_some()
}

/// Remove every file [`replace`] may have left beside `path`, however young: for a file whose content must be gone
/// (a pairing that is forgotten). A write that is going on at that moment fails.
///
/// # Errors
///
/// The folder cannot be read (one that is not there holds none), or a file cannot be removed.
pub fn remove_temps(path: &Path) -> io::Result<()> {
    remove_temps_older_than(path, Duration::ZERO)
}

/// The age from which a file beside belongs to nobody any more.
const LEFTOVER_AGE: Duration = Duration::from_secs(60 * 60);

/// The waits between the tries of the rename: 310 ms together.
const WAITS: [Duration; 5] = [
    Duration::from_millis(10),
    Duration::from_millis(20),
    Duration::from_millis(40),
    Duration::from_millis(80),
    Duration::from_millis(160),
];

/// How many taken names [`open_beside`] passes over. A name is taken when a crashed process of the same id left it.
const NAMES: u32 = 1000;

const SUFFIX: &[u8] = b".tmp";

fn temp_name(name: &OsStr, number: u64) -> OsString {
    let mut temp = name.to_owned();
    temp.push(format!(".{}.{number}.tmp", std::process::id()));
    temp
}

/// The name (as bytes) of the file that `temp` was to replace: `temp` without `.<digits>.<digits>.tmp`.
fn replaced_by(temp: &OsStr) -> Option<&[u8]> {
    let without_number = |name: &[u8]| -> Option<usize> {
        let digits = name.iter().rev().take_while(|b| b.is_ascii_digit()).count();
        let dot = name.len().checked_sub(digits + 1)?;
        (digits > 0 && name[dot] == b'.').then_some(dot)
    };
    let name = temp.as_encoded_bytes().strip_suffix(SUFFIX)?;
    let name = &name[..without_number(name)?];
    let name = &name[..without_number(name)?];
    (!name.is_empty()).then_some(name)
}

/// Make the file beside `path`: always a new one, under the next free number.
fn open_beside(
    path: &Path,
    rights: Rights,
    next: &AtomicU64,
) -> Result<(PathBuf, File), ReplaceError> {
    let Some(name) = path.file_name() else {
        return Err(ReplaceError {
            step: Step::Write,
            path: path.to_owned(),
            source: io::Error::new(io::ErrorKind::InvalidInput, "not the path of a file"),
        });
    };
    let mut tries = NAMES;
    loop {
        let temp = path.with_file_name(temp_name(name, next.fetch_add(1, Ordering::Relaxed)));
        tries -= 1;
        match open_new(&temp, rights) {
            Ok(file) => return Ok((temp, file)),
            Err((_, e)) if e.kind() == io::ErrorKind::AlreadyExists && tries > 0 => {}
            Err((step, source)) => {
                return Err(ReplaceError {
                    step,
                    path: temp,
                    source,
                });
            }
        }
    }
}

/// A new, empty file with its rights set. Nothing is left when they cannot be.
fn open_new(path: &Path, rights: Rights) -> Result<File, (Step, io::Error)> {
    #[cfg(windows)]
    if rights == Rights::Owner {
        return crate::acl::open_user_only(path).map_err(|e| (Step::Write, e));
    }
    let mut options = File::options();
    // `create_new` never follows a link that lies there.
    options.write(true).create_new(true);
    #[cfg(unix)]
    if rights == Rights::Owner {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let file = options.open(path).map_err(|e| (Step::Write, e))?;
    #[cfg(unix)]
    if rights == Rights::Executable {
        use std::os::unix::fs::PermissionsExt as _;
        // Set, not asked for at the creation: the umask would take a part of it.
        if let Err(e) = file.set_permissions(fs::Permissions::from_mode(0o755)) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err((Step::Rights, e));
        }
    }
    Ok(file)
}

/// Windows: does another program hold one of the files right now (access denied, or a sharing or lock violation)?
fn is_held(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

fn rename_over(temp: &Path, path: &Path) -> io::Result<()> {
    for wait in WAITS {
        match fs::rename(temp, path) {
            Err(e) if is_held(&e) => std::thread::sleep(wait),
            done => return done,
        }
    }
    fs::rename(temp, path)
}

fn remove_temps_older_than(path: &Path, age: Duration) -> io::Result<()> {
    let Some(name) = path.file_name() else {
        return Ok(());
    };
    let dir = match path.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir,
        _ => Path::new("."),
    };
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut result = Ok(());
    for entry in entries {
        let entry = entry?;
        if replaced_by(&entry.file_name()) != Some(name.as_encoded_bytes()) {
            continue;
        }
        // A time that cannot be read, or lies ahead, is a young file.
        let old = age.is_zero()
            || entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|at| at.elapsed().is_ok_and(|past| past >= age));
        if !old {
            continue;
        }
        match fs::remove_file(entry.path()) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => result = Err(e),
            _ => {}
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_scratch::Scratch;
    use std::time::SystemTime;

    /// The names in `dir`, sorted.
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn make_old(path: &Path, age: Duration) {
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - age)
            .unwrap();
    }

    #[test]
    fn a_file_is_made_and_replaced_and_nothing_is_left_beside_it() {
        let dir = Scratch::new("fs-replace");
        let path = dir.join("a.json");
        replace(&path, "old, and longer").unwrap();
        replace(&path, "new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(names(&dir), ["a.json"]);
    }

    /// Another writer's file (a process of the same id that crashed left it, or it is being written) is not touched.
    #[test]
    fn a_name_that_is_taken_is_passed_over() {
        let dir = Scratch::new("fs-taken");
        let path = dir.join("a.json");
        let theirs = dir.join(temp_name(OsStr::new("a.json"), 0));
        fs::write(&theirs, "theirs").unwrap();
        let next = AtomicU64::new(0);
        let (temp, file) = open_beside(&path, Rights::Default, &next).unwrap();
        drop(file);
        assert_eq!(temp, dir.join(temp_name(OsStr::new("a.json"), 1)));
        assert_eq!(fs::read(&theirs).unwrap(), b"theirs");
        // And no two calls get the same name.
        let (other, _file) = open_beside(&path, Rights::Default, &next).unwrap();
        assert_ne!(temp, other);
    }

    /// A folder in the place of the file: the rename is refused on every system.
    #[test]
    fn when_the_rename_is_refused_the_old_stays_and_nothing_is_left_beside_it() {
        let dir = Scratch::new("fs-refused");
        let path = dir.join("a.json");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("inside"), "old").unwrap();
        let e = replace(&path, "new").unwrap_err();
        assert_eq!((e.step, &e.path), (Step::Rename, &path));
        assert!(
            e.to_string()
                .starts_with(&format!("cannot write {}: ", path.display())),
            "{e}"
        );
        assert_eq!(fs::read(path.join("inside")).unwrap(), b"old");
        assert_eq!(names(&dir), ["a.json"]);
    }

    #[test]
    fn a_folder_that_is_not_there_is_the_error_of_the_system() {
        let dir = Scratch::new("fs-no-folder");
        let e = replace(&dir.join("no").join("a.json"), "x").unwrap_err();
        assert_eq!(e.step, Step::Write);
        assert!(is_temp(e.path.file_name().unwrap()));
        assert_eq!(io::Error::from(e).kind(), io::ErrorKind::NotFound);
        let e = replace(Path::new(".."), "x").unwrap_err();
        assert_eq!(e.source.kind(), io::ErrorKind::InvalidInput);
    }

    /// Held with no sharing, as a scanner holds a file: for a moment it only takes longer, for good it is an error and
    /// the old file stays.
    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_for_a_moment_is_still_replaced() {
        use std::os::windows::fs::OpenOptionsExt as _;
        let dir = Scratch::new("fs-held");
        let path = dir.join("a.json");
        fs::write(&path, "old").unwrap();
        let hold = || {
            File::options()
                .read(true)
                .share_mode(0)
                .open(&path)
                .unwrap()
        };
        let held = hold();
        let e = replace(&path, "new").unwrap_err();
        assert_eq!(e.step, Step::Rename);
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names(&dir), ["a.json"]);

        let held = hold();
        std::thread::scope(|s| {
            s.spawn(move || {
                std::thread::sleep(Duration::from_millis(50));
                drop(held);
            });
            replace(&path, "new").unwrap();
        });
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    #[test]
    fn what_a_crash_left_goes_after_an_hour_and_nothing_else() {
        let dir = Scratch::new("fs-leftover");
        let path = dir.join("a.json");
        let two_hours = Duration::from_secs(2 * 60 * 60);
        let old = [
            "a.json.12.3.tmp",
            "b.json.12.3.tmp",
            "a.json.x.3.tmp",
            "a.json.tmp",
        ];
        for name in old {
            fs::write(dir.join(name), "x").unwrap();
            make_old(&dir.join(name), two_hours);
        }
        fs::write(dir.join("a.json.12.4.tmp"), "being written").unwrap();
        replace(&path, "new").unwrap();
        let kept = [
            "a.json",
            "a.json.12.4.tmp",
            "a.json.tmp",
            "a.json.x.3.tmp",
            "b.json.12.3.tmp",
        ];
        assert_eq!(names(&dir), kept);
        // Forgetting a file does not wait for the hour.
        remove_temps(&path).unwrap();
        assert!(!dir.join("a.json.12.4.tmp").exists());
        assert!(dir.join("b.json.12.3.tmp").exists());
        remove_temps(&dir.join("no").join("a.json")).unwrap();
    }

    #[test]
    fn only_a_name_of_ours_is_a_temp_name() {
        assert!(is_temp(&temp_name(OsStr::new("a.json"), 7)));
        assert!(is_temp(OsStr::new("a.1.2.3.tmp")));
        for other in [
            "a.json",
            "a.tmp",
            "a.1.tmp",
            ".1.2.tmp",
            "a.1..tmp",
            "a..2.tmp",
            "a.1.2.tmpx",
            "1.2.tmp",
            "a1.2.tmp",
            "",
        ] {
            assert!(!is_temp(OsStr::new(other)), "{other}");
        }
    }

    #[test]
    fn a_file_others_may_read_is_taken_for_the_person_alone_once() {
        let dir = Scratch::new("fs-restrict");
        let path = dir.join("key.json");
        fs::write(&path, "key").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        }
        assert!(!is_owner_only(&path).unwrap());
        assert!(restrict_to_owner(&path).unwrap());
        assert!(is_owner_only(&path).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"key");
        assert_eq!(names(&dir), ["key.json"]);
        assert!(!restrict_to_owner(&path).unwrap());
        assert!(restrict_to_owner(&dir.join("no")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_file_others_may_read_stays_a_link() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = Scratch::new("fs-restrict-link");
        let (path, link) = (dir.join("key.json"), dir.join("link.json"));
        fs::write(&path, "key").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(restrict_to_owner(&link).unwrap());
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert!(is_owner_only(&path).unwrap());
    }

    /// The rights are there while the file is still empty.
    #[cfg(unix)]
    #[test]
    fn a_new_file_has_its_rights_before_its_first_byte() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = Scratch::new("fs-rights");
        for (rights, mode) in [(Rights::Owner, 0o600), (Rights::Executable, 0o755)] {
            let path = dir.join(format!("{rights:?}"));
            let (temp, file) = open_beside(&path, rights, &AtomicU64::new(0)).unwrap();
            let meta = file.metadata().unwrap();
            assert_eq!((meta.permissions().mode() & 0o777, meta.len()), (mode, 0));
            drop(file);
            fs::remove_file(temp).unwrap();
            // Also in the place of a file anybody may read.
            fs::write(&path, "old").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            replace_with(&path, "new", rights).unwrap();
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                mode
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_file_for_the_person_alone_takes_nothing_from_the_folder() {
        let dir = Scratch::new("fs-owner");
        let path = dir.join("key.json");
        let (temp, file) = open_beside(&path, Rights::Owner, &AtomicU64::new(0)).unwrap();
        assert!(is_owner_only(&temp).unwrap());
        assert_eq!(file.metadata().unwrap().len(), 0);
        drop(file);
        fs::remove_file(temp).unwrap();
        fs::write(&path, "old").unwrap();
        replace_with(&path, "new", Rights::Owner).unwrap();
        assert!(is_owner_only(&path).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
