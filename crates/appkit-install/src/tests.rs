//! Tests with a stand-in [`System`] (an in-memory registry, shortcut files that hold their
//! target as text) and, on Windows, with [`Native`] in a temp folder and a throw-away registry key.
//! Nothing here touches a real place of the user.

use std::collections::HashMap;

use appkit_scratch::Scratch;

use super::*;

const DEMO: Product = Product {
    name: "demo",
    display_name: "Demo",
    publisher: "Someone",
    description: "The demo",
    link: "demo.lnk",
    program: "demo.exe",
    program_dir: "bin",
    programs: &["demo.exe", "demo-sink.exe"],
    top_level: &["bin", "extension", "install.ps1", "LICENSE", "VERSION"],
    not_installed: &["install.ps1"],
    required: &["extension/manifest.json"],
    swept_dirs: &["extension"],
    legacy: &["demo.exe"],
};

fn put(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// A release folder at version `version`, its files holding `body`.
fn release(root: &Path, version: &str, body: &str) -> PathBuf {
    let dir = root.join(format!("release-{version}-{body}"));
    put(&dir.join("VERSION"), &format!("{version}\n"));
    put(&dir.join("LICENSE"), body);
    put(&dir.join("install.ps1"), "not installed");
    put(&dir.join("bin").join("demo.exe"), body);
    put(&dir.join("bin").join("demo-sink.exe"), body);
    put(&dir.join("extension").join("manifest.json"), body);
    dir
}

#[derive(Default)]
struct Fake {
    registry: HashMap<String, Entry>,
    renames: usize,
    fail_rename_at: Option<usize>,
    links: usize,
    fail_link_at: Option<usize>,
    fail_entry: bool,
}

impl System for Fake {
    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        self.renames += 1;
        if self.fail_rename_at == Some(self.renames) {
            return Err(io::Error::other("the move was refused"));
        }
        fs::rename(from, to)
    }

    fn write_shortcut(&mut self, link: &Path, shortcut: &Shortcut) -> Result<(), String> {
        self.links += 1;
        if self.fail_link_at == Some(self.links) {
            return Err("the shell refused".to_owned());
        }
        fs::write(link, shortcut.target.display().to_string()).map_err(|e| e.to_string())
    }

    fn read_entry(&mut self, key: &str) -> Option<Entry> {
        self.registry.get(key).cloned()
    }

    fn write_entry(&mut self, key: &str, entry: &Entry) -> Result<(), String> {
        if std::mem::take(&mut self.fail_entry) {
            // A write that fails half way leaves a key behind.
            self.registry.insert(key.to_owned(), Entry::default());
            return Err("the registry refused".to_owned());
        }
        self.registry.insert(key.to_owned(), entry.clone());
        Ok(())
    }

    fn remove_entry(&mut self, key: &str) -> Result<(), String> {
        self.registry.remove(key);
        Ok(())
    }
}

struct Setup {
    scratch: Scratch,
    places: Places,
}

impl Setup {
    fn new(name: &str) -> Self {
        let scratch = Scratch::new(name);
        let root = scratch.path().to_path_buf();
        let places = Places {
            install: root.join("install"),
            start_menu: root.join("menu"),
            desktop: Some(root.join("desk")),
            software: r"Software\appkit-install-fake".to_owned(),
            own_start_menu: false,
            own_desktop: false,
        };
        Self { scratch, places }
    }

    fn payload(&self, version: &str, body: &str) -> Payload {
        read_payload(&DEMO, &release(&self.scratch, version, body)).unwrap()
    }

    fn key(&self) -> String {
        self.places.entry_key(&DEMO)
    }

    fn app(&self) -> PathBuf {
        self.places.install.join("bin").join("demo.exe")
    }

    /// Every file below the folder, with its text, for "nothing changed" checks.
    fn tree(&self, dir: &Path) -> Vec<(String, String)> {
        let mut out = Vec::new();
        fn go(base: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
            let Ok(entries) = fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    go(base, &path, out);
                } else {
                    let rel = path.strip_prefix(base).unwrap().display().to_string();
                    out.push((rel, fs::read_to_string(&path).unwrap_or_default()));
                }
            }
        }
        go(dir, dir, &mut out);
        out.sort();
        out
    }
}

fn text<'a>(entry: &'a Entry, name: &str) -> &'a str {
    &entry.texts.iter().find(|(n, _)| n == name).unwrap().1
}

#[test]
fn the_product_is_checked() {
    DEMO.check().unwrap();
    let bad = Product {
        program: "other.exe",
        ..DEMO
    };
    assert!(bad.check().unwrap_err().contains("not among the programs"));
    let bad = Product {
        link: "demo",
        ..DEMO
    };
    assert!(bad.check().unwrap_err().contains("no shortcut"));
}

#[test]
fn a_payload_that_is_no_release_is_refused_before_a_write() {
    let s = Setup::new("payload");
    let dir = release(&s.scratch, "1.2.3", "a");
    put(&dir.join("extra.txt"), "x");
    let why = read_payload(&DEMO, &dir).unwrap_err();
    assert!(why.contains("extra.txt"), "{why}");

    let dir = release(&s.scratch, "1.2.4", "b");
    put(&dir.join("bin").join("stranger.exe"), "x");
    assert!(read_payload(&DEMO, &dir)
        .unwrap_err()
        .contains("stranger.exe"));

    let dir = release(&s.scratch, "1.2.5", "c");
    fs::remove_file(dir.join("bin").join("demo-sink.exe")).unwrap();
    assert!(read_payload(&DEMO, &dir)
        .unwrap_err()
        .contains("demo-sink.exe"));

    let dir = release(&s.scratch, "1.2.6", "d");
    put(&dir.join("VERSION"), "banana\n");
    assert!(read_payload(&DEMO, &dir).unwrap_err().contains("banana"));

    let dir = release(&s.scratch, "1.2.7", "e");
    fs::remove_file(dir.join("extension").join("manifest.json")).unwrap();
    assert!(read_payload(&DEMO, &dir)
        .unwrap_err()
        .contains("manifest.json"));
}

#[test]
fn a_version_is_three_numbers_and_maybe_a_short_hash() {
    assert!(files::is_version("1.2.3"));
    assert!(files::is_version("1.2.3+abcdef0"));
    assert!(!files::is_version("1.2"));
    assert!(!files::is_version("1.2.3+xyz"));
    assert!(!files::is_version("1.2.3+abc"));
}

#[test]
fn a_folder_of_somebody_else_is_not_installed_into() {
    let s = Setup::new("foreign");
    let p = s.payload("1.0.0", "new");
    put(&s.places.install.join("README.md"), "mine");
    let before = s.tree(&s.places.install);
    let why = install(&DEMO, &p, &s.places, &mut Fake::default()).unwrap_err();
    assert!(why.contains("nothing was installed"), "{why}");
    assert_eq!(s.tree(&s.places.install), before);
    assert!(!s.places.start_menu.exists());
}

#[test]
fn an_install_puts_files_shortcuts_and_the_entry_in_place() {
    let s = Setup::new("whole");
    let p = s.payload("1.2.3", "new");
    let mut system = Fake::default();
    let report = install(&DEMO, &p, &s.places, &mut system).unwrap();
    assert!(!report.said.is_empty());
    assert_eq!(read(&s.app()), "new");
    assert_eq!(
        read(&s.places.install.join("extension").join("manifest.json")),
        "new"
    );
    assert_eq!(read(&s.places.install.join("VERSION")), "1.2.3\n");
    // The installer's own script is not installed, and no .new or .old stays.
    assert!(!s.places.install.join("install.ps1").exists());
    for (rel, _) in s.tree(&s.places.install) {
        assert!(!rel.ends_with(".new") && !rel.ends_with(".old"), "{rel}");
    }
    for dir in [&s.places.start_menu, s.places.desktop.as_ref().unwrap()] {
        assert_eq!(read(&dir.join("demo.lnk")), s.app().display().to_string());
    }
    let entry = system.registry.get(&s.key()).unwrap();
    assert_eq!(text(entry, "DisplayName"), "Demo");
    assert_eq!(text(entry, "DisplayVersion"), "1.2.3");
    assert_eq!(text(entry, "Publisher"), "Someone");
    assert_eq!(
        text(entry, "InstallLocation"),
        s.places.install.display().to_string()
    );
    assert_eq!(
        text(entry, "DisplayIcon"),
        format!("{},0", s.app().display())
    );
    let command = text(entry, "UninstallString");
    assert!(
        command.starts_with(&format!("\"{}\" --uninstall", s.app().display())),
        "{command}"
    );
    assert!(entry.numbers.contains(&("NoModify".to_owned(), 1)));
    assert!(entry.numbers.contains(&("NoRepair".to_owned(), 1)));
    assert!(entry.numbers.iter().any(|(n, _)| n == "EstimatedSize"));
}

#[test]
fn a_second_install_replaces_the_first_and_sweeps_what_went_away() {
    let s = Setup::new("update");
    let mut system = Fake::default();
    install(&DEMO, &s.payload("1.0.0", "old"), &s.places, &mut system).unwrap();
    // A file the old release had and the new one has not, and a file of the layout before bin\.
    put(&s.places.install.join("extension").join("gone.js"), "old");
    put(&s.places.install.join("demo.exe"), "legacy");
    let report = install(&DEMO, &s.payload("1.1.0", "new"), &s.places, &mut system).unwrap();
    assert_eq!(read(&s.app()), "new");
    assert!(!s.places.install.join("extension").join("gone.js").exists());
    assert!(!s.places.install.join("demo.exe").exists());
    assert!(report.said.iter().any(|l| l.contains("earlier layout")));
    assert_eq!(read(&s.places.install.join("VERSION")), "1.1.0\n");
    assert!(!s.places.start_menu.join("demo.lnk.old").exists());
}

#[test]
fn a_failing_entry_takes_back_files_shortcuts_and_the_entry() {
    let s = Setup::new("entry-fails");
    let mut system = Fake::default();
    install(&DEMO, &s.payload("1.0.0", "old"), &s.places, &mut system).unwrap();
    let files = s.tree(&s.places.install);
    let menu = s.tree(&s.places.start_menu);
    let entry = system.registry.get(&s.key()).cloned();

    system.fail_entry = true;
    let why = install(&DEMO, &s.payload("2.0.0", "new"), &s.places, &mut system).unwrap_err();
    assert!(why.contains("Settings > Apps entry"), "{why}");
    assert_eq!(
        s.tree(&s.places.install),
        files,
        "the files are the old ones"
    );
    assert_eq!(
        s.tree(&s.places.start_menu),
        menu,
        "the old shortcut is back"
    );
    assert_eq!(system.registry.get(&s.key()).cloned(), entry);
}

#[test]
fn a_first_install_that_fails_leaves_nothing() {
    let s = Setup::new("entry-fails-first");
    let mut system = Fake {
        fail_entry: true,
        ..Fake::default()
    };
    install(&DEMO, &s.payload("1.0.0", "new"), &s.places, &mut system).unwrap_err();
    assert!(
        !s.places.install.exists(),
        "the install folder was made for it"
    );
    assert!(!s.places.start_menu.exists());
    assert!(!s.places.desktop.as_ref().unwrap().exists());
    assert!(system.registry.is_empty(), "no half written key stays");
}

#[test]
fn a_failing_desktop_shortcut_takes_back_the_start_menu_entry_and_the_files() {
    let s = Setup::new("desktop-fails");
    let mut system = Fake {
        fail_link_at: Some(2),
        ..Fake::default()
    };
    let why = install(&DEMO, &s.payload("1.0.0", "new"), &s.places, &mut system).unwrap_err();
    assert!(why.contains("desktop shortcut"), "{why}");
    assert!(!s.places.install.exists());
    assert!(!s.places.start_menu.exists());
    assert!(system.registry.is_empty());
}

#[test]
fn a_failing_move_leaves_the_old_install_whole() {
    let s = Setup::new("move-fails");
    let mut system = Fake::default();
    install(&DEMO, &s.payload("1.0.0", "old"), &s.places, &mut system).unwrap();
    let files = s.tree(&s.places.install);
    // Every file of the swap takes two moves; fail in the middle of it.
    system.fail_rename_at = Some(system.renames + 5);
    let why = install(&DEMO, &s.payload("2.0.0", "new"), &s.places, &mut system).unwrap_err();
    assert!(why.contains("were put back"), "{why}");
    assert_eq!(s.tree(&s.places.install), files, "not a mix of versions");
}

#[test]
fn the_places_that_are_not_the_users_own_are_named_in_the_uninstall_command() {
    let s = Setup::new("command");
    let mut places = s.places.clone();
    let command = places.uninstall_command(&DEMO).unwrap();
    assert!(command.contains("--start-menu-dir"), "{command}");
    assert!(command.contains("--desktop-dir"), "{command}");
    assert!(command.contains(r#"--registry-root "HKCU:\Software\appkit-install-fake""#));
    places.own_start_menu = true;
    places.own_desktop = true;
    places.software = "Software".to_owned();
    assert_eq!(
        places.uninstall_command(&DEMO).unwrap(),
        format!("\"{}\" --uninstall", places.program(&DEMO).display())
    );
    places.start_menu = PathBuf::from(r"C:\menu\");
    places.own_start_menu = false;
    assert!(
        places.uninstall_command(&DEMO).is_err(),
        "a trailing backslash"
    );
}

#[test]
fn an_entry_that_was_for_another_folder_is_said() {
    let s = Setup::new("other-folder");
    let mut system = Fake::default();
    install(&DEMO, &s.payload("1.0.0", "a"), &s.places, &mut system).unwrap();
    let mut elsewhere = s.places.clone();
    elsewhere.install = s.scratch.join("elsewhere");
    let report = install(&DEMO, &s.payload("1.0.0", "b"), &elsewhere, &mut system).unwrap();
    assert!(
        report.said.iter().any(|l| l.contains("that copy stays")),
        "{:?}",
        report.said
    );
}

#[cfg(windows)]
mod windows {
    use super::*;
    use crate::sys::{self, shortcut_target, TestPlace};
    use std::sync::{Mutex, MutexGuard, PoisonError};

    /// The shell of Windows ends the whole process (`0xc0000409` in `ucrtbase.dll`) now and
    /// then when several threads of it write or read shortcuts at once, each in an apartment
    /// of its own. An installer does that from one thread only; the tests take turns.
    static SHELL: Mutex<()> = Mutex::new(());

    fn shell() -> MutexGuard<'static, ()> {
        SHELL.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[test]
    #[ignore = "touches HKCU and the shell; run by hand: cargo test -p appkit-install -- --ignored"]
    fn a_shortcut_leads_to_its_program() {
        let s = Setup::new("lnk");
        let link = s.scratch.join("x.lnk");
        let shortcut = Shortcut {
            target: s.scratch.join("bin").join("demo.exe"),
            work_dir: s.scratch.join("bin"),
            description: "demo".to_owned(),
        };
        let _turn = shell();
        Native.write_shortcut(&link, &shortcut).unwrap();
        assert_eq!(shortcut_target(&link), Some(shortcut.target));
        assert_eq!(shortcut_target(&s.scratch.join("none.lnk")), None);
    }

    #[test]
    #[ignore = "touches HKCU and the shell; run by hand: cargo test -p appkit-install -- --ignored"]
    fn shortcuts_written_from_many_threads_take_turns() {
        // Threads that come and go, as those of the test harness do. Without the turns this
        // ends the test process in many runs.
        for _ in 0..60 {
            let threads: Vec<_> = (0..8)
                .map(|n| {
                    std::thread::spawn(move || {
                        let s = Setup::new(&format!("lnk-{n}"));
                        std::fs::write(s.scratch.join("demo.exe"), b"demo").unwrap();
                        let link = s.scratch.join("x.lnk");
                        let shortcut = Shortcut {
                            target: s.scratch.join("demo.exe"),
                            work_dir: s.scratch.join("bin"),
                            description: "demo".to_owned(),
                        };
                        let _turn = shell();
                        Native.write_shortcut(&link, &shortcut).unwrap();
                        assert_eq!(shortcut_target(&link), Some(shortcut.target));
                    })
                })
                .collect();
            for thread in threads {
                thread.join().unwrap();
            }
        }
    }

    #[test]
    #[ignore = "touches HKCU and the shell; run by hand: cargo test -p appkit-install -- --ignored"]
    fn an_entry_is_written_read_and_removed_in_a_throw_away_key() {
        let place = TestPlace::new("entry");
        let key = format!(r"{}\Uninstall\demo", place.key());
        let entry = Entry {
            texts: vec![("DisplayName".to_owned(), "Dé mo".to_owned())],
            numbers: vec![("NoModify".to_owned(), 1), ("EstimatedSize".to_owned(), 77)],
        };
        Native.write_entry(&key, &entry).unwrap();
        assert_eq!(Native.read_entry(&key), Some(entry));
        // Written again, the entry is the new one alone.
        let second = Entry {
            texts: vec![("DisplayVersion".to_owned(), "2".to_owned())],
            numbers: vec![],
        };
        Native.write_entry(&key, &second).unwrap();
        assert_eq!(Native.read_entry(&key), Some(second));
        Native.remove_entry(&key).unwrap();
        assert_eq!(Native.read_entry(&key), None);
        assert!(sys::remove_registry_key("").is_err(), "never all of HKCU");
    }

    #[test]
    #[ignore = "touches HKCU and the shell; run by hand: cargo test -p appkit-install -- --ignored"]
    fn a_whole_install_with_the_real_calls_in_temp_places() {
        let place = TestPlace::new("whole");
        let mut s = Setup::new("native");
        s.places.software = place.key().to_owned();
        let p = s.payload("3.0.0", "real");
        let turn = shell();
        install(&DEMO, &p, &s.places, &mut Native).unwrap();
        assert_eq!(read(&s.app()), "real");
        assert_eq!(
            shortcut_target(&s.places.start_menu.join("demo.lnk")),
            Some(s.app())
        );
        drop(turn);
        let entry = Native.read_entry(&s.key()).unwrap();
        assert_eq!(text(&entry, "DisplayVersion"), "3.0.0");
        assert!(text(&entry, "UninstallString").contains("--registry-root"));
        // The entry names the key it was written in, not the real Software.
        assert!(sys::registry_text(&s.key(), "InstallLocation").is_some());
    }
}
