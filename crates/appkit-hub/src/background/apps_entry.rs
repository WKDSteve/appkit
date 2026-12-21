//! The entry of the app in "Settings > Apps" (Windows): the `Uninstall` key below `HKCU`, no administrator rights.
//!
//! `install` writes it, `uninstall` takes it back with the rest (an entry whose command is gone would be worse than
//! none). Its name is `<app>-hub`, never the bare name of the app: that key is the one a setup (Inno, NSIS) writes,
//! and [`super::setup_install`] reads it as "the setup installed this", which would make the next `install` refuse
//! and `uninstall` leave the program to a setup that is not there.

use std::path::Path;

use super::{args, Background, Registry};

/// What the entry says as its publisher (the same as `release-kit/scripts/uninstall-entry.ps1`).
const PUBLISHER: &str = "WKDSteve";
/// The `Uninstall` key of the user: where "Settings > Apps" looks without administrator rights.
const UNINSTALL_ROOT: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall";

/// The key of the entry of `app`.
pub(super) fn key(app: &Background<'_>) -> String {
    format!(r"{UNINSTALL_ROOT}\{}-hub", app.identity().app)
}

/// The command "Uninstall" runs: the installed program and its `uninstall`.
fn command(target: &Path) -> Result<String, String> {
    let text = target.display().to_string();
    if text.contains('"') {
        return Err(format!("a program path with a quote: {text}"));
    }
    Ok(format!("\"{text}\" uninstall"))
}

/// Write the entry for the program at `target`, in place of the one there was (an update changes the version and the
/// place). A value that cannot be written takes the whole entry back.
///
/// # Errors
///
/// What could not be written, for the person at the terminal.
pub(super) fn write(app: &Background<'_>, target: &Path, reg: &dyn Registry) -> Result<(), String> {
    let key = key(app);
    let location = target.parent().unwrap_or(target).display().to_string();
    let values = [
        ("DisplayName", app.identity().title.to_owned()),
        ("DisplayVersion", app.version.to_owned()),
        ("Publisher", PUBLISHER.to_owned()),
        ("InstallLocation", location),
        ("DisplayIcon", format!("{},0", target.display())),
        ("UninstallString", command(target)?),
    ];
    for (name, data) in values {
        let mut add = args(&["add", &key, "/v", name, "/t", "REG_SZ", "/d"]);
        add.push(data.into());
        add.push("/f".into());
        let added = reg.run(&add)?;
        if !added.success {
            let why = added.reason();
            let _ = remove(app, reg);
            return Err(format!("{name} could not be written{why}"));
        }
    }
    Ok(())
}

/// Take the entry away. One that is not there is no error.
///
/// # Errors
///
/// The entry is there and could not be removed.
pub(super) fn remove(app: &Background<'_>, reg: &dyn Registry) -> Result<(), String> {
    let key = key(app);
    let deleted = reg.run(&args(&["delete", &key, "/f"]))?;
    if !deleted.success && reg.run(&args(&["query", &key]))?.success {
        return Err(format!(
            "the entry could not be removed{}",
            deleted.reason()
        ));
    }
    Ok(())
}

/// The step of `install`: the line to print. A failure is said, not fatal: the app works without the entry, and the
/// files are in place (the same as the link in the Start menu).
pub(super) fn install_step(app: &Background<'_>, target: &Path, reg: &dyn Registry) -> String {
    match write(app, target, reg) {
        Ok(()) => format!(
            "listed in Settings > Apps: {} {}\n",
            app.identity().title,
            app.version
        ),
        Err(e) => format!("not listed in Settings > Apps: {e}\n"),
    }
}

/// The step of `uninstall`.
///
/// # Errors
///
/// The entry could not be removed.
pub(super) fn uninstall_step(app: &Background<'_>, reg: &dyn Registry) -> Result<String, String> {
    remove(app, reg)?;
    Ok("removed from Settings > Apps\n".to_owned())
}

#[cfg(test)]
mod tests {
    use super::super::{RegOutput, Registry};
    use super::*;
    use appkit_core::identity::AppIdentity;
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::ffi::OsString;

    const IDENTITY: AppIdentity = AppIdentity {
        app: "demo-desktop",
        binary: "demo-hub",
        env_prefix: "DEMO_DESKTOP",
        title: "Demo",
        default_port: 17999,
        route_ns: "demo",
    };

    fn app(version: &'static str) -> Background<'static> {
        Background {
            login: crate::loginitems::LoginApp {
                identity: &IDENTITY,
                summary: "demo",
            },
            extra_files: &[],
            uninstall_script: "",
            version,
        }
    }

    /// A registry in memory: keys with their string values. Never the real one.
    #[derive(Default)]
    struct Memory {
        keys: RefCell<BTreeMap<String, BTreeMap<String, String>>>,
        /// `add` of this value fails (a policy).
        refuse: Option<&'static str>,
        /// `delete` of a key fails and changes nothing.
        locked: bool,
    }

    impl Registry for Memory {
        fn run(&self, a: &[OsString]) -> Result<RegOutput, String> {
            let a: Vec<String> = a.iter().map(|x| x.to_string_lossy().into_owned()).collect();
            let said = |success: bool| {
                Ok(RegOutput {
                    success,
                    stdout: String::new(),
                    stderr: String::new(),
                })
            };
            let mut keys = self.keys.borrow_mut();
            match a.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
                ["add", key, "/v", name, "/t", "REG_SZ", "/d", data, "/f"] => {
                    if self.refuse == Some(*name) {
                        return said(false);
                    }
                    keys.entry((*key).to_owned())
                        .or_default()
                        .insert((*name).to_owned(), (*data).to_owned());
                    said(true)
                }
                ["delete", key, "/f"] => {
                    if self.locked {
                        return said(false);
                    }
                    said(keys.remove(*key).is_some())
                }
                ["query", key] => said(keys.contains_key(*key)),
                ["query", key, "/v", name] => {
                    let found = keys.get(*key).and_then(|k| k.get(*name));
                    Ok(RegOutput {
                        success: found.is_some(),
                        stdout: found
                            .map(|d| format!("\n{key}\n    {name}    REG_SZ    {d}\n"))
                            .unwrap_or_default(),
                        stderr: String::new(),
                    })
                }
                other => Err(format!("not asked in this test: {other:?}")),
            }
        }
    }

    fn values(reg: &Memory, app: &Background<'_>) -> BTreeMap<String, String> {
        reg.keys
            .borrow()
            .get(&key(app))
            .cloned()
            .unwrap_or_default()
    }

    #[test]
    fn the_entry_names_the_app_the_version_the_place_and_the_command_that_takes_it_back() {
        let reg = Memory::default();
        let app = app("1.2.3");
        // Built with `join`: the tests run on Linux and macOS too, where `C:\a\b` is one file name.
        let dir = Path::new("base").join("demo");
        let target = dir.join("demo-hub.exe");
        write(&app, &target, &reg).unwrap();
        let v = values(&reg, &app);
        assert_eq!(v["DisplayName"], "Demo");
        assert_eq!(v["Publisher"], "WKDSteve");
        assert_eq!(v["DisplayVersion"], "1.2.3");
        assert_eq!(v["InstallLocation"], dir.display().to_string());
        assert_eq!(
            v["UninstallString"],
            format!("\"{}\" uninstall", target.display())
        );
        assert!(key(&app).starts_with(r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\"));
    }

    #[test]
    fn an_update_replaces_the_version_and_the_place() {
        let reg = Memory::default();
        let (first, second) = (Path::new("a"), Path::new("b"));
        write(&app("1.0.0"), &first.join("demo-hub.exe"), &reg).unwrap();
        write(&app("2.0.0"), &second.join("demo-hub.exe"), &reg).unwrap();
        let v = values(&reg, &app("2.0.0"));
        assert_eq!(v["DisplayVersion"], "2.0.0");
        assert_eq!(v["InstallLocation"], second.display().to_string());
    }

    /// The setup of the app writes `Uninstall\<app>`: an entry of `install` under that name would make the next
    /// `install` refuse and `uninstall` leave the program to a setup that is not there.
    #[test]
    fn the_entry_is_not_taken_for_the_entry_of_a_setup() {
        let reg = Memory::default();
        let app = app("1.0.0");
        write(&app, Path::new(r"C:\a\demo-hub.exe"), &reg).unwrap();
        assert_eq!(super::super::setup_install_in(&app, &reg), Ok(None));
    }

    #[test]
    fn uninstall_takes_the_entry_back_and_a_missing_one_is_no_error() {
        let reg = Memory::default();
        let app = app("1.0.0");
        write(&app, Path::new(r"C:\a\demo-hub.exe"), &reg).unwrap();
        assert_eq!(
            uninstall_step(&app, &reg).unwrap(),
            "removed from Settings > Apps\n"
        );
        assert!(values(&reg, &app).is_empty());
        assert!(uninstall_step(&app, &reg).is_ok(), "nothing left to remove");
    }

    #[test]
    fn an_entry_that_stays_is_an_error() {
        let reg = Memory {
            locked: true,
            ..Memory::default()
        };
        let app = app("1.0.0");
        write(&app, Path::new(r"C:\a\demo-hub.exe"), &reg).unwrap();
        assert!(uninstall_step(&app, &reg).is_err());
    }

    #[test]
    fn a_value_that_cannot_be_written_leaves_no_half_entry() {
        let reg = Memory {
            refuse: Some("UninstallString"),
            ..Memory::default()
        };
        let app = app("1.0.0");
        let said = install_step(&app, Path::new(r"C:\a\demo-hub.exe"), &reg);
        assert!(said.starts_with("not listed in Settings > Apps"), "{said}");
        assert!(values(&reg, &app).is_empty(), "no half entry stays");
    }

    #[test]
    fn a_program_path_with_a_quote_is_refused_before_anything_is_written() {
        let reg = Memory::default();
        let app = app("1.0.0");
        assert!(write(&app, Path::new("C:\\a\"b\\demo-hub.exe"), &reg).is_err());
        assert!(values(&reg, &app).is_empty());
    }
}
