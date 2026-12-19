//! `<app> install`: a program puts its own release in place, in its own process.
//!
//! The counterpart of `appkit-uninstall`. It does what an app's `install.ps1` does, without a
//! script (which needs `-ExecutionPolicy Bypass` and an unblocked zip): the payload is checked
//! before anything is written, the files go in place all-or-nothing ([`files`]), then the Start
//! menu shortcut, the optional desktop shortcut and the Settings > Apps entry are made, and a
//! step that fails takes back what the steps before it did. The entry it writes runs
//! `<program> --uninstall` (`appkit-uninstall`), with the same value names `uninstall-entry.ps1` writes.
//!
//! [`Product`] holds what is specific to an app, [`install`] does the rest through a [`System`]
//! (the real one on Windows is [`Native`]; a test passes a stand-in, or [`Native`] with a temp
//! folder and a throw-away registry root, never the real places of the user).
//!
//! The files part is portable; shortcuts and registry are Windows only (the calls are in `sys`,
//! the one module that may hold `unsafe`; no dependency is pulled in for them).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub mod files;
#[cfg(windows)]
mod sys;

pub use files::{check_install_dir, read_payload, Payload};
#[cfg(windows)]
pub use sys::{shortcut_target, Native};

/// What an app tells the install about itself.
pub struct Product {
    /// The key name of the Settings > Apps entry.
    pub name: &'static str,
    /// The name Settings > Apps shows.
    pub display_name: &'static str,
    /// The publisher Settings > Apps shows.
    pub publisher: &'static str,
    /// The tooltip of the shortcut.
    pub description: &'static str,
    /// The file name of the shortcut (`app.lnk`), in the Start menu and on the desktop.
    pub link: &'static str,
    /// The program the shortcut starts, a file name inside `program_dir`.
    pub program: &'static str,
    /// The folder of the programs inside the install: `""` or `"bin"`.
    pub program_dir: &'static str,
    /// The programs of a release (file names); the program folder holds exactly these.
    pub programs: &'static [&'static str],
    /// What a payload may hold at its top level; anything else is a folder that is no release.
    pub top_level: &'static [&'static str],
    /// Files of the payload that are not installed (the installer's own scripts).
    pub not_installed: &'static [&'static str],
    /// Files a release must hold, besides `VERSION` (`/`-separated, relative to its root).
    pub required: &'static [&'static str],
    /// Folders (relative to the install) whose files that are no longer in the release go.
    pub swept_dirs: &'static [&'static str],
    /// Files (relative to the install) of an earlier layout, removed after an install.
    pub legacy: &'static [&'static str],
}

impl Product {
    /// Whether the parts agree, for a test of the app.
    ///
    /// # Errors
    /// The first part that does not fit.
    pub fn check(&self) -> Result<(), String> {
        if !self.programs.contains(&self.program) {
            return Err(format!("{} is not among the programs", self.program));
        }
        if !self.top_level.contains(&"VERSION") {
            return Err("VERSION is not among the top level names".to_owned());
        }
        let ends = |name: &str, ending: &str| {
            name.len() > ending.len() && name.to_lowercase().ends_with(ending)
        };
        if let Some(name) = self.programs.iter().find(|name| !ends(name, ".exe")) {
            return Err(format!("{name} is no program"));
        }
        if !ends(self.link, ".lnk") {
            return Err(format!("{} is no shortcut", self.link));
        }
        if self.name.is_empty() || self.name.contains(['\\', '/']) {
            return Err(format!("'{}' is no key name", self.name));
        }
        Ok(())
    }
}

/// Where an install puts things.
#[derive(Debug, Clone)]
pub struct Places {
    /// The install folder.
    pub install: PathBuf,
    /// The folder of the Start menu entry.
    pub start_menu: PathBuf,
    /// The folder of the desktop shortcut; `None`: no desktop shortcut is made.
    pub desktop: Option<PathBuf>,
    /// The key below `HKEY_CURRENT_USER` that stands for `Software` (`Software`, or a throw-away
    /// key in a test).
    pub software: String,
    /// The Start menu folder is the user's own (the uninstall command need not name it).
    pub own_start_menu: bool,
    /// The desktop folder is the user's own.
    pub own_desktop: bool,
}

impl Places {
    /// The registry key of the Settings > Apps entry of `product`.
    #[must_use]
    pub fn entry_key(&self, product: &Product) -> String {
        format!(
            r"{}\Microsoft\Windows\CurrentVersion\Uninstall\{}",
            self.software, product.name
        )
    }

    /// The program of `product` in this install.
    #[must_use]
    pub fn program(&self, product: &Product) -> PathBuf {
        self.install.join(product.program_dir).join(product.program)
    }

    /// The command of the Settings > Apps entry: the installed program with `--uninstall`, and
    /// the places of this install that are not the user's own (what `appkit-uninstall` reads).
    ///
    /// # Errors
    /// A place that holds a quote or ends in a backslash: it would end the quoted argument early.
    pub fn uninstall_command(&self, product: &Product) -> Result<String, String> {
        let app = self.program(product);
        let mut command = format!("\"{}\" --uninstall", plain(&app)?);
        if !self.own_start_menu {
            command += &format!(" --start-menu-dir \"{}\"", plain(&self.start_menu)?);
        }
        if let Some(desktop) = self.desktop.as_ref().filter(|_| !self.own_desktop) {
            command += &format!(" --desktop-dir \"{}\"", plain(desktop)?);
        }
        if self.software != "Software" {
            command += &format!(" --registry-root \"HKCU:\\{}\"", self.software);
        }
        Ok(command)
    }
}

fn plain(path: &Path) -> Result<String, String> {
    let text = path.display().to_string();
    if text.contains('"') || text.ends_with('\\') {
        return Err(format!(
            "a place with a quote or a trailing backslash: {text}"
        ));
    }
    Ok(text)
}

/// A shortcut to make.
#[derive(Debug, Clone)]
pub struct Shortcut {
    /// The program it starts.
    pub target: PathBuf,
    /// The folder it starts the program in.
    pub work_dir: PathBuf,
    /// The text of the tooltip.
    pub description: String,
}

/// The Settings > Apps entry, as the names and values `uninstall-entry.ps1` writes.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Entry {
    /// Text values (`DisplayName`, `UninstallString`, ...).
    pub texts: Vec<(String, String)>,
    /// Number values (`NoModify`, `EstimatedSize`, ...).
    pub numbers: Vec<(String, u32)>,
}

/// The names of the values an entry holds: what a previous entry is read by, for the rollback.
pub const ENTRY_TEXTS: [&str; 6] = [
    "DisplayName",
    "DisplayVersion",
    "Publisher",
    "InstallLocation",
    "DisplayIcon",
    "UninstallString",
];
/// The names of the number values of an entry.
pub const ENTRY_NUMBERS: [&str; 3] = ["NoModify", "NoRepair", "EstimatedSize"];

/// What an install does to the system besides copying files; the real one is [`Native`].
pub trait System {
    /// Moves a file (the move of the file swap; a test makes one fail).
    ///
    /// # Errors
    /// What the system said.
    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()>;
    /// Writes the shortcut `link`, in place of one there was.
    ///
    /// # Errors
    /// What the system said.
    fn write_shortcut(&mut self, link: &Path, shortcut: &Shortcut) -> Result<(), String>;
    /// The entry at `key` as far as its known values go; `None` when there is none.
    fn read_entry(&mut self, key: &str) -> Option<Entry>;
    /// Writes the entry at `key`, in place of the one there was.
    ///
    /// # Errors
    /// What the system said; the key may be left half written.
    fn write_entry(&mut self, key: &str, entry: &Entry) -> Result<(), String>;
    /// Removes the key with all below it; one that is not there is no error.
    ///
    /// # Errors
    /// What the system said.
    fn remove_entry(&mut self, key: &str) -> Result<(), String>;
}

/// What an install did.
#[derive(Debug, Default)]
pub struct Report {
    /// The lines to print.
    pub said: Vec<String>,
}

/// A shortcut that was made, with the one it replaced moved aside.
struct Linked {
    link: PathBuf,
    backup: Option<PathBuf>,
    made_dir: Option<PathBuf>,
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn make_link(
    system: &mut dyn System,
    dir: &Path,
    product: &Product,
    shortcut: &Shortcut,
) -> Result<Linked, String> {
    let made_dir = (!dir.exists()).then(|| dir.to_path_buf());
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let link = dir.join(product.link);
    let backup = link.exists().then(|| with_suffix(&link, ".old"));
    let mut done = Linked {
        link: link.clone(),
        backup: None,
        made_dir,
    };
    if let Some(backup) = backup {
        let _ = fs::remove_file(&backup);
        fs::rename(&link, &backup).map_err(|e| format!("{}: {e}", link.display()))?;
        done.backup = Some(backup);
    }
    if let Err(why) = system.write_shortcut(&link, shortcut) {
        undo_link(&done);
        return Err(format!("{}: {why}", link.display()));
    }
    Ok(done)
}

fn undo_link(done: &Linked) {
    let _ = fs::remove_file(&done.link);
    if let Some(backup) = &done.backup {
        let _ = fs::rename(backup, &done.link);
    }
    if let Some(dir) = &done.made_dir {
        let _ = fs::remove_dir(dir);
    }
}

fn entry_of(product: &Product, places: &Places, payload: &Payload, command: String) -> Entry {
    let app = places.program(product).display().to_string();
    let texts = [
        ("DisplayName", product.display_name.to_owned()),
        ("DisplayVersion", payload.version.clone()),
        ("Publisher", product.publisher.to_owned()),
        ("InstallLocation", places.install.display().to_string()),
        ("DisplayIcon", format!("{app},0")),
        ("UninstallString", command),
    ];
    let size = u32::try_from(payload.bytes() / 1024).unwrap_or(u32::MAX);
    Entry {
        texts: texts.map(|(k, v)| (k.to_owned(), v)).into(),
        numbers: vec![
            ("NoModify".to_owned(), 1),
            ("NoRepair".to_owned(), 1),
            ("EstimatedSize".to_owned(), size),
        ],
    }
}

/// Installs `payload` for `product` into `places`, all or nothing: the files, the Start menu
/// shortcut, the desktop shortcut when `places.desktop` is set, and the Settings > Apps entry. A
/// step that fails takes back the steps before it (the files, the shortcuts, the entry), and the
/// error says which step failed.
///
/// # Errors
/// What is wrong or what failed; the system is as it was before.
pub fn install(
    product: &Product,
    payload: &Payload,
    places: &Places,
    system: &mut dyn System,
) -> Result<Report, String> {
    product.check()?;
    // Everything that can be known before a write is checked first.
    let command = places.uninstall_command(product)?;
    check_install_dir(product, &places.install)?;
    let mut report = Report::default();
    report.said.push(format!(
        "==> copying {} {} to {}",
        product.name,
        payload.version,
        places.install.display()
    ));
    let swapped = files::swap_in(payload, &places.install, &mut |from, to| {
        system.rename(from, to)
    })?;

    let shortcut = Shortcut {
        target: places.program(product),
        work_dir: places.install.join(product.program_dir),
        description: product.description.to_owned(),
    };
    let mut links: Vec<Linked> = Vec::new();
    let mut folders = vec![("Start menu entry", &places.start_menu)];
    if let Some(desktop) = &places.desktop {
        folders.push(("desktop shortcut", desktop));
    }
    let take_back = |links: &[Linked]| {
        for done in links.iter().rev() {
            undo_link(done);
        }
    };
    for (what, dir) in folders {
        match make_link(system, dir, product, &shortcut) {
            Ok(done) => {
                report
                    .said
                    .push(format!("==> {what}: {}", done.link.display()));
                links.push(done);
            }
            Err(why) => {
                take_back(&links);
                swapped.rollback();
                return Err(format!(
                    "the {what} failed, the install was taken back: {why}"
                ));
            }
        }
    }

    let key = places.entry_key(product);
    let before = system.read_entry(&key);
    let entry = entry_of(product, places, payload, command);
    if let Err(why) = system.write_entry(&key, &entry) {
        let _ = system.remove_entry(&key);
        if let Some(before) = &before {
            let _ = system.write_entry(&key, before);
        }
        take_back(&links);
        swapped.rollback();
        return Err(format!(
            "the Settings > Apps entry failed, the install was taken back: {why}"
        ));
    }
    report
        .said
        .push(format!("==> Settings > Apps entry: HKCU\\{key}"));
    if let Some(before) = before {
        let was = before
            .texts
            .iter()
            .find(|(name, _)| name == "InstallLocation")
            .map(|(_, dir)| dir.as_str())
            .filter(|dir| !same_dir(Path::new(dir), &places.install));
        if let Some(dir) = was {
            report.said.push(format!(
                "the Settings > Apps entry was for the install in {dir}; it now names this one, that copy stays"
            ));
        }
    }

    // The point of no return: the old files go, then what the earlier version had and this one has not.
    swapped.commit();
    for done in &links {
        if let Some(backup) = &done.backup {
            let _ = fs::remove_file(backup);
        }
    }
    report
        .said
        .extend(files::sweep_old(product, payload, &places.install));
    Ok(report)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let fold = |p: &Path| p.to_string_lossy().trim_end_matches('\\').to_lowercase();
    fold(a) == fold(b)
}

/// A reason not to install in this session, when there is one: an app run from a Claude session
/// would write into the copy of AppData and the registry that app keeps for itself.
#[must_use]
pub fn session_problem() -> Option<String> {
    std::env::var_os("CLAUDECODE")
        .is_some_and(|v| !v.is_empty())
        .then(|| {
            "install in a normal terminal, not in a Claude session (the app redirects AppData and the registry)"
                .to_owned()
        })
}

#[cfg(test)]
mod tests;
