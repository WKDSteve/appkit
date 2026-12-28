//! Opening a PDF beside the vault in the viewer of the person: a reading place (a book, a page of it); and a file of one
//! of the kinds an app names, in the program the system opens that kind with ([`open_file`]).
//!
//! Not a way to open any file. The file must be a PDF by its name (or of a kind the app names, never a program), on this machine, and lie below one of the folders the
//! person entered (`roots`), after `..` and links are resolved; what is opened is that resolved file, never text of a
//! caller. With no folder entered nothing opens. The checks and the start are one call ([`open`]), so no caller can
//! have the second without the first.
//!
//! Two viewers ([`Viewer`]): the program the system opens a PDF with, which takes no page (Windows hands over a file and
//! nothing else), and SumatraPDF where it is installed, which gets the page and the file as arguments of its own
//! (`-page <n> <file>`, no shell). It is looked for in the folders it installs itself into and nowhere else: not on
//! `PATH`, not in the working folder. The kit never installs it. When it is gone by the time a file is opened, the
//! system's viewer opens the file and the answer says so ([`Opened`]).

use std::num::NonZeroU32;
use std::path::{Component, Path, PathBuf, Prefix};

use crate::editor::strip_verbatim;
use crate::env::Env;

/// The viewer a person chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Viewer {
    /// The program the system opens a PDF with. It gets no page.
    #[default]
    System,
    /// SumatraPDF (Windows), which can begin at a page.
    Sumatra,
}

/// How a file was opened: what a page tells the person when it is not what they chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Opened {
    /// The viewer that got the file: [`Viewer::System`] where the chosen one could not be started.
    pub viewer: Viewer,
    /// Whether it was told the page.
    pub at_page: bool,
}

/// The one ending that is opened.
const ENDING: &str = "pdf";
/// Where SumatraPDF installs itself: a variable of the system, and the folder below it.
const SUMATRA_FOLDERS: [&str; 4] = [
    "ProgramFiles",
    "ProgramW6432",
    "ProgramFiles(x86)",
    "LOCALAPPDATA",
];
const SUMATRA_FILE: &str = "SumatraPDF/SumatraPDF.exe";

/// Whether `path` begins on a drive of this machine (or at `/`): asked before the disk is, because only looking at
/// `\\server\share` already signs this machine in there.
pub(crate) fn on_this_machine(path: &Path) -> bool {
    path.is_absolute()
        && match path.components().next() {
            Some(Component::Prefix(prefix)) => {
                matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
            }
            _ => true,
        }
}

fn is_pdf(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ending| ending.eq_ignore_ascii_case(ENDING))
}

/// The PDF `file` names, resolved, or why it is not opened. `file` may hold `..` and links; what they lead to must lie
/// below one of `roots`. A root that is not there, or not on this machine, holds nothing.
///
/// # Errors
///
/// A short reason, no path.
pub fn checked(file: &Path, roots: &[PathBuf]) -> Result<PathBuf, &'static str> {
    checked_as(file, roots, &is_pdf, "only a PDF is opened")
}

/// Endings that start something when the system opens the file: programs, scripts, installers, links to any of them,
/// settings of the system, disk images and documents with macros. Lower case. No list of an app gets past this one.
const NEVER_OPENED: &[&str] = &[
    // Windows: programs, installers, scripts, consoles, shortcuts
    "exe",
    "com",
    "scr",
    "pif",
    "cpl",
    "msi",
    "msp",
    "mst",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "appinstaller",
    "bat",
    "cmd",
    "ps1",
    "ps1xml",
    "ps2",
    "psc1",
    "psc2",
    "psd1",
    "psm1",
    "vb",
    "vbe",
    "vbs",
    "js",
    "jse",
    "ws",
    "wsc",
    "wsf",
    "wsh",
    "sct",
    "hta",
    "chm",
    "hlp",
    "msc",
    "reg",
    "inf",
    "job",
    "lnk",
    "url",
    "scf",
    "gadget",
    "application",
    "appref-ms",
    "library-ms",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "theme",
    "themepack",
    "diagcab",
    "rdp",
    "dll",
    "ocx",
    "sys",
    "drv",
    "xbap",
    "xll",
    "website",
    "msh",
    "msh1",
    "msh2",
    "iso",
    "img",
    "vhd",
    "vhdx",
    // Linux and macOS
    "sh",
    "bash",
    "zsh",
    "fish",
    "csh",
    "ksh",
    "run",
    "bin",
    "out",
    "desktop",
    "appimage",
    "deb",
    "rpm",
    "flatpakref",
    "snap",
    "app",
    "command",
    "tool",
    "terminal",
    "workflow",
    "action",
    "scpt",
    "scptd",
    "applescript",
    "osascript",
    "pkg",
    "mpkg",
    "dmg",
    "webloc",
    "inetloc",
    "fileloc",
    "mobileconfig",
    // Everywhere a runtime is installed
    "jar",
    "jnlp",
    "class",
    "py",
    "pyc",
    "pyo",
    "pyw",
    "pyz",
    "pyzw",
    "pl",
    "rb",
    "lua",
    "php",
    "tcl",
    "ahk",
    "au3",
    // Office documents that carry macros
    "docm",
    "dotm",
    "xlsm",
    "xltm",
    "xlam",
    "xlsb",
    "pptm",
    "potm",
    "ppam",
    "ppsm",
    "sldm",
];

/// Is `path` of one of `kinds` (endings without the dot, case does not count) and no program?
fn is_of(path: &Path, kinds: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ending| {
            kinds.iter().any(|kind| ending.eq_ignore_ascii_case(kind))
                && !NEVER_OPENED
                    .iter()
                    .any(|no| ending.eq_ignore_ascii_case(no))
        })
}

/// The file `file` names, resolved, when its ending is one of `kinds` (written without the dot): the checks of
/// [`checked`], for the kinds of the app. An ending that starts a program is refused even when `kinds` holds it.
///
/// # Errors
///
/// A short reason, no path.
pub fn checked_file(
    file: &Path,
    roots: &[PathBuf],
    kinds: &[&str],
) -> Result<PathBuf, &'static str> {
    checked_as(
        file,
        roots,
        &|path| is_of(path, kinds),
        "this kind of file is not opened",
    )
}

/// Open `file` with the program the system opens its kind with; does not wait for it. No caller chooses a program, and
/// the checks are those of [`checked_file`]. `kinds` is a list of the app, never text of a page.
///
/// # Errors
///
/// A short reason without a path: the file is not one to open (then nothing was started), or the system has no program
/// for it.
pub fn open_file(file: &Path, roots: &[PathBuf], kinds: &[&str]) -> Result<(), String> {
    open_file_with(file, roots, kinds, &Machine)
}

pub(crate) fn open_file_with(
    file: &Path,
    roots: &[PathBuf],
    kinds: &[&str],
    start: &dyn Start,
) -> Result<(), String> {
    let file = checked_file(file, roots, kinds)?;
    let file = file.to_str().ok_or("the name of the file is no text")?;
    start
        .system(file)
        .map_err(|_| "no program for this kind of file could be started".to_owned())
}

/// [`checked`] for another kind of file (`crate::takt`): `is_kind` asks the name, `other_kind` is the reason for one
/// that is not of it. One copy of the checks, so that they cannot drift apart.
pub(crate) fn checked_as(
    file: &Path,
    roots: &[PathBuf],
    is_kind: &dyn Fn(&Path) -> bool,
    other_kind: &'static str,
) -> Result<PathBuf, &'static str> {
    if roots.is_empty() {
        return Err("no folder is entered that files may be opened from");
    }
    let text = file.to_str().ok_or("the name of the file is no text")?;
    if text.chars().any(char::is_control) {
        return Err("the name of the file holds a control character");
    }
    if !on_this_machine(file) {
        return Err("the file is not on this machine");
    }
    // The name as it was given, before the disk is asked: another kind of file is not even looked for.
    if !is_kind(file) {
        return Err(other_kind);
    }
    let real = file.canonicalize().map_err(|_| "the file is not there")?;
    if !on_this_machine(&real) {
        return Err("the file is not on this machine");
    }
    let below = roots.iter().any(|root| {
        on_this_machine(root)
            && root
                .canonicalize()
                .is_ok_and(|root| root.is_dir() && real.starts_with(root))
    });
    if !below {
        return Err("the file lies outside the folders that were entered");
    }
    if !real.is_file() || !is_kind(&real) {
        return Err(other_kind);
    }
    // `book.exe:x.pdf` names a stream of another file.
    if cfg!(windows)
        && real.components().any(
            |part| matches!(part, Component::Normal(name) if name.to_string_lossy().contains(':')),
        )
    {
        return Err(other_kind);
    }
    let plain = strip_verbatim(real);
    match plain.to_str() {
        None => Err("the name of the file is no text"),
        // A form no viewer takes for sure: too long, or a name Windows reads differently.
        Some(text) if text.starts_with("\\\\") => Err("the path of the file is too long"),
        Some(_) => Ok(plain),
    }
}

/// The program file of SumatraPDF on this machine, if it is installed (Windows only).
#[must_use]
pub fn sumatra(env: &Env) -> Option<PathBuf> {
    if cfg!(windows) {
        sumatra_in(env)
    } else {
        None
    }
}

fn sumatra_in(env: &Env) -> Option<PathBuf> {
    SUMATRA_FOLDERS
        .iter()
        .filter_map(|name| env.path(name))
        .filter(|folder| on_this_machine(folder))
        .map(|folder| folder.join(SUMATRA_FILE))
        .find(|program| program.is_file())
}

/// The arguments of SumatraPDF: each its own, the file last. `file` is absolute, so it is never read as an option.
fn sumatra_args(file: &str, page: Option<NonZeroU32>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(page) = page {
        args.push("-page".to_owned());
        args.push(page.to_string());
    }
    args.push(file.to_owned());
    args
}

/// What starts a viewer: the system, or a double in a test.
pub(crate) trait Start {
    /// Start SumatraPDF at `program` with `args`.
    fn program(&self, program: &Path, args: &[&str]) -> Result<(), String>;
    /// Hand `file` to the system.
    fn system(&self, file: &str) -> Result<(), String>;
}

struct Machine;

impl Start for Machine {
    fn program(&self, program: &Path, args: &[&str]) -> Result<(), String> {
        let opts = crate::launch::LaunchOpts {
            cwd: program.parent().ok_or("the viewer has no folder")?,
            window: crate::launch::Window::Default,
        };
        crate::launch::spawn(program, args, &opts).map(|_pid| ())
    }

    fn system(&self, file: &str) -> Result<(), String> {
        crate::browser::open_checked_file(file)
    }
}

/// Open the PDF `file` in `viewer`, at `page` where the viewer takes one; does not wait for it. The checks are those of
/// [`checked`].
///
/// # Errors
///
/// A short reason without a path: the file is not one to open (then nothing was started), or no viewer could be started.
pub fn open(
    file: &Path,
    roots: &[PathBuf],
    page: Option<NonZeroU32>,
    viewer: Viewer,
    env: &Env,
) -> Result<Opened, String> {
    let program = match viewer {
        Viewer::System => None,
        Viewer::Sumatra => sumatra(env),
    };
    open_with(file, roots, page, program.as_deref(), &Machine)
}

pub(crate) fn open_with(
    file: &Path,
    roots: &[PathBuf],
    page: Option<NonZeroU32>,
    sumatra: Option<&Path>,
    start: &dyn Start,
) -> Result<Opened, String> {
    let file = checked(file, roots)?;
    let file = file.to_str().ok_or("the name of the file is no text")?;
    if let Some(program) = sumatra {
        let args = sumatra_args(file, page);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        // Gone or broken since it was found: the file opens all the same, and the answer says in what.
        if start.program(program, &args).is_ok() {
            return Ok(Opened {
                viewer: Viewer::Sumatra,
                at_page: page.is_some(),
            });
        }
    }
    start
        .system(file)
        .map_err(|_| "no viewer for a PDF could be started".to_owned())?;
    Ok(Opened {
        viewer: Viewer::System,
        at_page: false,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use appkit_scratch::Scratch;

    use super::*;

    /// Writes down what would have been started.
    #[derive(Default)]
    struct Double {
        calls: RefCell<Vec<Vec<String>>>,
        broken_program: bool,
        broken_system: bool,
    }

    impl Start for Double {
        fn program(&self, program: &Path, args: &[&str]) -> Result<(), String> {
            let mut call = vec![program.to_string_lossy().into_owned()];
            call.extend(args.iter().map(|a| (*a).to_owned()));
            self.calls.borrow_mut().push(call);
            if self.broken_program {
                Err("gone".to_owned())
            } else {
                Ok(())
            }
        }

        fn system(&self, file: &str) -> Result<(), String> {
            self.calls
                .borrow_mut()
                .push(vec!["system".to_owned(), file.to_owned()]);
            if self.broken_system {
                Err("C:/secret".to_owned())
            } else {
                Ok(())
            }
        }
    }

    /// `books/shelf/a b.pdf`, `books/run.exe`, `other/b.pdf`, `vault/`.
    fn library(tag: &str) -> Scratch {
        let dir = Scratch::new(tag);
        for folder in ["books/shelf", "other", "vault"] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
        }
        for file in ["books/shelf/a b.pdf", "books/run.exe", "other/b.pdf"] {
            std::fs::write(dir.join(file), "%PDF-1.4").unwrap();
        }
        dir
    }

    fn real(path: PathBuf) -> PathBuf {
        strip_verbatim(path.canonicalize().unwrap())
    }

    fn page(n: u32) -> Option<NonZeroU32> {
        NonZeroU32::new(n)
    }

    #[test]
    fn a_pdf_below_an_entered_folder_is_found_also_by_climbing_out_of_the_vault() {
        let dir = library("pdf-below");
        let roots = [dir.join("gone"), dir.join("books")];
        let want = real(dir.join("books/shelf/a b.pdf"));
        for name in ["books/shelf/a b.pdf", "vault/../books/shelf/a b.pdf"] {
            assert_eq!(checked(&dir.join(name), &roots), Ok(want.clone()), "{name}");
        }
    }

    #[test]
    fn what_lies_elsewhere_or_is_no_pdf_is_refused() {
        let dir = library("pdf-refused");
        let books = [dir.join("books")];
        let outside = "the file lies outside the folders that were entered";
        assert_eq!(checked(&dir.join("other/b.pdf"), &books), Err(outside));
        assert_eq!(
            checked(&dir.join("books/../other/b.pdf"), &books),
            Err(outside)
        );
        // A folder whose name only begins like the entered one is another folder.
        std::fs::create_dir(dir.join("books-2")).unwrap();
        std::fs::write(dir.join("books-2/c.pdf"), "x").unwrap();
        assert_eq!(checked(&dir.join("books-2/c.pdf"), &books), Err(outside));

        assert_eq!(
            checked(&dir.join("books/run.exe"), &books),
            Err("only a PDF is opened")
        );
        std::fs::create_dir(dir.join("books/folder.pdf")).unwrap();
        assert_eq!(
            checked(&dir.join("books/folder.pdf"), &books),
            Err("only a PDF is opened")
        );
        assert_eq!(
            checked(&dir.join("books/none.pdf"), &books),
            Err("the file is not there")
        );
        assert_eq!(
            checked(Path::new("books/shelf/a b.pdf"), &books),
            Err("the file is not on this machine")
        );
        assert_eq!(
            checked(&dir.join("books/shelf/a\nb.pdf"), &books),
            Err("the name of the file holds a control character")
        );
    }

    #[test]
    fn without_an_entered_folder_nothing_opens() {
        let dir = library("pdf-no-root");
        let file = dir.join("books/shelf/a b.pdf");
        assert_eq!(
            checked(&file, &[]),
            Err("no folder is entered that files may be opened from")
        );
        // A folder that is not absolute would be read from wherever the hub was started.
        assert!(checked(&file, &[PathBuf::new(), PathBuf::from(".")]).is_err());
    }

    /// A link is what it leads to: out of the entered folder, or to a file that is no PDF.
    #[test]
    fn a_link_that_leads_out_or_to_another_kind_of_file_is_refused() {
        let dir = library("pdf-link");
        let links = [
            ("books/out.pdf", "other/b.pdf"),
            ("books/program.pdf", "books/run.exe"),
        ];
        for (link, target) in links {
            #[cfg(unix)]
            std::os::unix::fs::symlink(dir.join(target), dir.join(link)).unwrap();
            // Windows lets only some accounts make a link: without the right there is nothing to check here.
            #[cfg(windows)]
            if std::os::windows::fs::symlink_file(dir.join(target), dir.join(link)).is_err() {
                println!("n/a  this account may not make a link");
                return;
            }
        }
        let books = [dir.join("books")];
        assert_eq!(
            checked(&dir.join("books/out.pdf"), &books),
            Err("the file lies outside the folders that were entered")
        );
        assert_eq!(
            checked(&dir.join("books/program.pdf"), &books),
            Err("only a PDF is opened")
        );
    }

    /// Refused by the name alone: the roots exist, so an answer about the disk would read otherwise.
    #[cfg(windows)]
    #[test]
    fn a_share_a_device_and_a_stream_are_no_files_to_open() {
        let dir = library("pdf-share");
        let books = [dir.join("books")];
        for name in [
            "\\\\server.invalid\\share\\a.pdf",
            "//server.invalid/share/a.pdf",
            "\\\\?\\UNC\\server.invalid\\share\\a.pdf",
            "\\\\.\\pipe\\a.pdf",
            "C:a.pdf",
            "\\a.pdf",
        ] {
            assert_eq!(
                checked(Path::new(name), &books),
                Err("the file is not on this machine"),
                "{name}"
            );
        }
        std::fs::write(dir.join("books/run.exe:x.pdf"), "x").unwrap();
        assert!(checked(&dir.join("books/run.exe:x.pdf"), &books).is_err());
    }

    #[test]
    fn sumatra_gets_the_page_and_the_file_as_arguments_of_their_own() {
        let dir = library("pdf-sumatra");
        let books = [dir.join("books")];
        let file = dir.join("books/shelf/a b.pdf");
        let text = real(file.clone()).to_string_lossy().into_owned();
        let viewer = Path::new("/apps/SumatraPDF.exe");

        let double = Double::default();
        let opened = open_with(&file, &books, page(132), Some(viewer), &double).unwrap();
        assert_eq!(
            opened,
            Opened {
                viewer: Viewer::Sumatra,
                at_page: true
            }
        );
        let opened = open_with(&file, &books, None, Some(viewer), &double).unwrap();
        assert!(!opened.at_page);
        assert_eq!(
            *double.calls.borrow(),
            [
                vec![
                    "/apps/SumatraPDF.exe".to_owned(),
                    "-page".to_owned(),
                    "132".to_owned(),
                    text.clone()
                ],
                vec!["/apps/SumatraPDF.exe".to_owned(), text]
            ]
        );
    }

    #[test]
    fn the_viewer_of_the_system_opens_the_file_without_a_page_also_when_sumatra_is_gone() {
        let dir = library("pdf-system");
        let books = [dir.join("books")];
        let file = dir.join("books/shelf/a b.pdf");
        let text = real(file.clone()).to_string_lossy().into_owned();
        let system = Opened {
            viewer: Viewer::System,
            at_page: false,
        };

        let double = Double::default();
        assert_eq!(open_with(&file, &books, page(7), None, &double), Ok(system));
        assert_eq!(
            *double.calls.borrow(),
            [vec!["system".to_owned(), text.clone()]]
        );

        let gone = Double {
            broken_program: true,
            ..Double::default()
        };
        let viewer = Path::new("/apps/SumatraPDF.exe");
        assert_eq!(
            open_with(&file, &books, page(7), Some(viewer), &gone),
            Ok(system)
        );
        assert_eq!(gone.calls.borrow().len(), 2);
        assert_eq!(gone.calls.borrow()[1], ["system".to_owned(), text]);
    }

    #[test]
    fn a_refusal_starts_nothing_and_a_failure_names_no_path() {
        let dir = library("pdf-nothing");
        let books = [dir.join("books")];
        let double = Double {
            broken_system: true,
            ..Double::default()
        };
        let viewer = Path::new("/apps/SumatraPDF.exe");
        for name in ["other/b.pdf", "books/run.exe", "books/none.pdf"] {
            assert!(open_with(&dir.join(name), &books, page(1), Some(viewer), &double).is_err());
        }
        assert!(double.calls.borrow().is_empty());
        assert_eq!(
            open_with(
                &dir.join("books/shelf/a b.pdf"),
                &books,
                None,
                None,
                &double
            ),
            Err("no viewer for a PDF could be started".to_owned())
        );
    }

    const BOARDS: &[&str] = &["xopp", "one"];

    #[test]
    fn a_file_of_a_kind_of_the_app_is_handed_to_the_system_resolved() {
        let dir = library("file-open");
        std::fs::write(dir.join("books/board.XOPP"), "x").unwrap();
        let books = [dir.join("books")];
        let double = Double::default();
        let file = dir.join("vault/../books/board.XOPP");
        assert_eq!(open_file_with(&file, &books, BOARDS, &double), Ok(()));
        let text = real(file).to_string_lossy().into_owned();
        assert_eq!(*double.calls.borrow(), [vec!["system".to_owned(), text]]);
    }

    #[test]
    fn a_file_of_another_kind_or_elsewhere_starts_nothing() {
        let dir = library("file-refused");
        for file in ["other/board.xopp", "books/board", "books/board.xopp.txt"] {
            std::fs::write(dir.join(file), "x").unwrap();
        }
        let books = [dir.join("books")];
        let double = Double {
            broken_system: true,
            ..Double::default()
        };
        let kind = "this kind of file is not opened";
        for (name, why) in [
            (
                "books/../other/board.xopp",
                "the file lies outside the folders that were entered",
            ),
            ("books/none.xopp", "the file is not there"),
            ("books/shelf/a b.pdf", kind),
            ("books/board", kind),
            ("books/board.xopp.txt", kind),
        ] {
            assert_eq!(
                open_file_with(&dir.join(name), &books, BOARDS, &double),
                Err(why.to_owned()),
                "{name}"
            );
        }
        assert!(double.calls.borrow().is_empty());
        // The words of the system may hold the path: they do not go on.
        std::fs::write(dir.join("books/board.xopp"), "x").unwrap();
        assert_eq!(
            open_file_with(&dir.join("books/board.xopp"), &books, BOARDS, &double),
            Err("no program for this kind of file could be started".to_owned())
        );
    }

    /// The list of an app is no way around it: a program is refused though the list holds its ending, in any case.
    #[test]
    fn a_program_is_never_opened_whatever_the_app_lists() {
        let dir = Scratch::new("file-program");
        let roots = [dir.to_path_buf()];
        let double = Double::default();
        for ending in NEVER_OPENED {
            assert_eq!(*ending, ending.to_ascii_lowercase());
            for name in [
                format!("a.{ending}"),
                format!("b.{}", ending.to_uppercase()),
            ] {
                // Refused by the name: the file is not even looked for, so none is made here.
                let opened = open_file_with(&dir.join(&name), &roots, &[*ending], &double);
                assert_eq!(
                    opened,
                    Err("this kind of file is not opened".to_owned()),
                    "{name}"
                );
            }
        }
        for ending in [
            "exe", "bat", "cmd", "ps1", "lnk", "url", "desktop", "command", "sh",
        ] {
            assert!(NEVER_OPENED.contains(&ending), "{ending}");
        }
        assert!(double.calls.borrow().is_empty());
    }

    /// A link is what it leads to: a board that is a link to a program is a program.
    #[test]
    fn a_board_that_links_to_a_program_or_out_of_the_folder_is_refused() {
        let dir = library("file-link");
        std::fs::write(dir.join("other/board.xopp"), "x").unwrap();
        for (link, target) in [
            ("books/out.xopp", "other/board.xopp"),
            ("books/program.xopp", "books/run.exe"),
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
        let books = [dir.join("books")];
        assert_eq!(
            checked_file(&dir.join("books/out.xopp"), &books, BOARDS),
            Err("the file lies outside the folders that were entered")
        );
        assert_eq!(
            checked_file(&dir.join("books/program.xopp"), &books, BOARDS),
            Err("this kind of file is not opened")
        );
    }

    /// Only the folders it installs itself into: a program of that name on `PATH` or in the working folder is not it.
    #[test]
    fn sumatra_is_looked_for_where_it_installs_itself_and_nowhere_else() {
        let dir = Scratch::new("pdf-find");
        for folder in ["path/SumatraPDF", "local/SumatraPDF"] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
            std::fs::write(dir.join(folder).join("SumatraPDF.exe"), "x").unwrap();
        }
        let text = |name: &str| dir.join(name).to_string_lossy().into_owned();
        let env = Env::from_pairs([
            ("PATH", text("path/SumatraPDF")),
            ("ProgramFiles", text("empty")),
        ]);
        assert_eq!(sumatra_in(&env), None);
        let env = Env::from_pairs([
            ("ProgramFiles", text("empty")),
            ("LOCALAPPDATA", text("local")),
        ]);
        assert_eq!(sumatra_in(&env), Some(dir.join("local").join(SUMATRA_FILE)));
        assert_eq!(sumatra(&env).is_some(), cfg!(windows));
        // A variable that is no absolute folder is read from nowhere.
        let env = Env::from_pairs([("ProgramFiles", ".")]);
        assert_eq!(sumatra_in(&env), None);
    }
}
