//! `--check-start`: would the app start? Answered without a window and without the work of its engine.
//!
//! A test of a run (`testing.nvim` in its fast run) asks this instead of starting the app: the program is there and
//! runs, its configuration reads, its embedded assets are in the binary, its engine and the WebView2 runtime are
//! found. It is no proof that the app renders: no WebView is made, no window shown, no start script and no IPC run.
//! The answer says so (`proves = "no window"`), and the real start (the smoke of the rolling build) stays.
//!
//! The app's `main` asks [`requested`] first, builds its checks and hands them to [`answer`], which writes one line
//! of JSON (`appkit-check-start/1`, `schemas/appkit-check-start/1/`) to stdout and gives the exit code: `0` every
//! check holds, `1` one does not, `2` wrong usage (`--check-start` with other arguments).
//!
//! A crate of its own, with the minimum Rust version of the oldest app (takt: 1.90): an app on `appkit-core` takes it
//! as `appkit_core::check_start`, whose `answer` and `usage` first attach a window program to the console of the
//! terminal it was started from. An app without `appkit-core` attaches its console itself before it answers.

use std::path::Path;

use serde::Serialize;

/// The contract of the line.
pub const SCHEMA: &str = "appkit-check-start/1";
/// The switch.
pub const SWITCH: &str = "--check-start";
/// What a green answer proves, and what it does not: no window was made.
pub const PROVES: &str = "no window";

/// Exit codes.
pub const EXIT_OK: i32 = 0;
pub const EXIT_RED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;

/// One check of the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    pub name: String,
    pub ok: bool,
    pub detail: String,
}

impl Check {
    /// A check with its result.
    pub fn new(name: &str, ok: bool, detail: impl Into<String>) -> Self {
        Self {
            name: name.to_owned(),
            ok,
            detail: detail.into(),
        }
    }

    /// A file the app reads at its start (its configuration): it is there and can be read.
    pub fn file(name: &str, path: &Path) -> Self {
        match std::fs::File::open(path) {
            Ok(_) if path.is_file() => Self::new(name, true, path.display().to_string()),
            Ok(_) => Self::new(name, false, format!("{} is no file", path.display())),
            Err(e) => Self::new(name, false, format!("{}: {e}", path.display())),
        }
    }

    /// A program the app starts (its engine): it is a file. It is not run, a check does no work of the engine.
    pub fn program(name: &str, path: Option<&Path>) -> Self {
        match path {
            Some(p) if p.is_file() => Self::new(name, true, p.display().to_string()),
            Some(p) => Self::new(name, false, format!("{} is not there", p.display())),
            None => Self::new(name, false, "not found"),
        }
    }

    /// The assets the binary embeds (the page): every name in `needed` is one `has` knows.
    pub fn assets(name: &str, needed: &[&str], has: impl Fn(&str) -> bool) -> Self {
        let missing: Vec<&str> = needed.iter().copied().filter(|a| !has(a)).collect();
        if missing.is_empty() {
            Self::new(name, true, format!("{} embedded", needed.len()))
        } else {
            Self::new(name, false, format!("missing: {}", missing.join(", ")))
        }
    }

    /// The WebView2 runtime the window would need (Windows): its version from the registry, as the Evergreen
    /// installer writes it. Elsewhere the system's WebView is part of the system, and the check says so.
    pub fn webview2() -> Self {
        match webview2_version() {
            Some(Ok(v)) => Self::new("webview2", true, v),
            Some(Err(why)) => Self::new("webview2", false, why),
            None => Self::new("webview2", true, "not Windows: the system's WebView"),
        }
    }
}

/// The line `appkit-check-start/1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Report {
    pub schema: &'static str,
    pub ok: bool,
    pub version: String,
    pub proves: &'static str,
    pub checks: Vec<Check>,
}

impl Report {
    /// The report of these checks; it holds when every check holds (and there is one).
    pub fn new(version: &str, checks: Vec<Check>) -> Self {
        let ok = !checks.is_empty() && checks.iter().all(|c| c.ok);
        Self {
            schema: SCHEMA,
            ok,
            version: version.to_owned(),
            proves: PROVES,
            checks,
        }
    }

    /// Its exit code.
    pub fn exit_code(&self) -> i32 {
        if self.ok {
            EXIT_OK
        } else {
            EXIT_RED
        }
    }

    /// One line of JSON, no line break in it.
    pub fn line(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|e| {
            format!("{{\"schema\":\"{SCHEMA}\",\"ok\":false,\"error\":\"{e}\"}}")
        })
    }
}

/// Whether the arguments (without the program's name) ask for the check: `None` they do not, `Some(Ok)` they do,
/// `Some(Err)` they ask for it with something else, which is wrong usage.
pub fn requested<S: AsRef<str>>(args: &[S]) -> Option<Result<(), String>> {
    if !args.iter().any(|a| a.as_ref() == SWITCH) {
        return None;
    }
    if args.len() == 1 {
        return Some(Ok(()));
    }
    let others: Vec<&str> = args
        .iter()
        .map(AsRef::as_ref)
        .filter(|a| *a != SWITCH)
        .collect();
    Some(Err(format!(
        "{SWITCH} stands alone (got also: {})",
        others.join(" ")
    )))
}

/// Write the line of `report` to stdout and give the exit code for `std::process::exit`. A window program attaches
/// to the console of its caller first (`appkit_core::check_start::answer` does).
pub fn answer(report: &Report) -> i32 {
    let mut out = std::io::stdout().lock();
    let _ = std::io::Write::write_all(&mut out, format!("{}\n", report.line()).as_bytes());
    let _ = std::io::Write::flush(&mut out);
    report.exit_code()
}

/// Wrong usage: the reason on stderr, exit 2. A window program attaches to the console of its caller first.
pub fn usage(why: &str) -> i32 {
    eprintln!("{why}");
    EXIT_USAGE
}

/// The Evergreen WebView2 runtime's GUID under `EdgeUpdate\Clients`.
#[cfg(windows)]
const WEBVIEW2_CLIENT: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

/// The version of the WebView2 runtime from the registry (machine-wide, 32 and 64 bit view, then per user): `None`
/// off Windows, `Err` when none is installed.
#[cfg(windows)]
fn webview2_version() -> Option<Result<String, String>> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let machine = format!(r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT}");
    let machine64 = format!(r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT}");
    let user = format!(r"Software\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT}");
    for (root, key) in [
        (HKEY_LOCAL_MACHINE, &machine),
        (HKEY_LOCAL_MACHINE, &machine64),
        (HKEY_CURRENT_USER, &user),
    ] {
        if let Some(v) = registry::string(root, key, "pv")
            && !v.is_empty()
            && v != "0.0.0.0"
        {
            return Some(Ok(v));
        }
    }
    Some(Err(
        "no WebView2 runtime in the registry (EdgeUpdate\\Clients)".to_owned(),
    ))
}

#[cfg(not(windows))]
fn webview2_version() -> Option<Result<String, String>> {
    None
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod registry {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, RRF_RT_REG_SZ};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// A REG_SZ value, `None` when the key or the value is not there.
    pub(super) fn string(root: HKEY, key: &str, value: &str) -> Option<String> {
        let key = wide(key);
        let value = wide(value);
        let mut buf = vec![0u16; 128];
        let mut bytes = u32::try_from(buf.len() * 2).ok()?;
        // SAFETY: the key and value names end with a NUL; `buf` holds `bytes` bytes, and RegGetValueW writes at most
        // that many and says how many it wrote.
        let status = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != 0 {
            return None;
        }
        let len = (bytes as usize / 2).min(buf.len());
        let text = String::from_utf16_lossy(&buf[..len]);
        Some(text.trim_end_matches('\0').to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requested_alone_with_others_or_not() {
        assert_eq!(requested::<&str>(&[]), None);
        assert_eq!(requested(&["--help"]), None);
        assert_eq!(requested(&["--check-start"]), Some(Ok(())));
        let wrong = requested(&["--check-start", "--headed"]);
        assert!(
            matches!(&wrong, Some(Err(why)) if why.contains("--headed")),
            "{wrong:?}"
        );
    }

    #[test]
    fn the_line_names_the_contract_and_what_it_does_not_prove() {
        let r = Report::new("1.2.3", vec![Check::new("config", true, "a.toml")]);
        let v: serde_json::Value = serde_json::from_str(&r.line()).unwrap();
        assert_eq!(v["schema"], SCHEMA);
        assert_eq!(v["ok"], true);
        assert_eq!(v["version"], "1.2.3");
        assert_eq!(v["proves"], "no window");
        assert_eq!(v["checks"][0]["name"], "config");
        assert!(!r.line().contains('\n'));
        assert_eq!(r.exit_code(), EXIT_OK);
    }

    #[test]
    fn one_red_check_makes_the_answer_red_and_no_check_is_no_proof() {
        let r = Report::new(
            "1",
            vec![Check::new("a", true, ""), Check::new("b", false, "gone")],
        );
        assert!(!r.ok);
        assert_eq!(r.exit_code(), EXIT_RED);
        assert!(
            !Report::new("1", vec![]).ok,
            "an answer without a check proves nothing"
        );
    }

    #[test]
    fn a_missing_file_or_engine_is_red() {
        let dir = appkit_scratch::Scratch::new("check-start");
        let there = dir.path().join("config.toml");
        std::fs::write(&there, "x = 1").unwrap();
        assert!(Check::file("config", &there).ok);
        let gone = dir.path().join("nope.toml");
        let c = Check::file("config", &gone);
        assert!(!c.ok && c.detail.contains("nope.toml"), "{c:?}");
        assert!(!Check::file("config", dir.path()).ok, "a folder is no file");
        assert!(Check::program("engine", Some(&there)).ok);
        assert!(!Check::program("engine", Some(&gone)).ok);
        let none = Check::program("engine", None);
        assert!(!none.ok && none.detail == "not found");
    }

    #[test]
    fn a_missing_asset_is_red_and_named() {
        let has = |a: &str| a == "index.html";
        assert!(Check::assets("assets", &["index.html"], has).ok);
        let c = Check::assets("assets", &["index.html", "app.js"], has);
        assert!(!c.ok && c.detail == "missing: app.js", "{c:?}");
    }

    #[test]
    fn the_webview2_check_answers_on_every_system() {
        let c = Check::webview2();
        assert_eq!(c.name, "webview2");
        assert!(!c.detail.is_empty());
        if !cfg!(windows) {
            assert!(c.ok);
        } else if c.ok {
            // a green check names the version the Evergreen installer wrote (four numbers)
            let parts: Vec<&str> = c.detail.split('.').collect();
            assert!(
                parts.len() == 4 && parts.iter().all(|p| p.parse::<u32>().is_ok()),
                "{c:?}"
            );
            eprintln!("webview2 {}", c.detail);
        }
    }
}
