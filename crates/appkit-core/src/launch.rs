//! Start a program of somebody else: argv only, nothing inherited.
//!
//! A hub that starts other apps (the central hub starts `tasks-hub start --open`, `ai-desktop`,
//! `docmap-desktop`) must not hand them anything of its own. A child that inherits the console
//! or a log handle of its parent runs invisibly, keeps `hub.log` from being truncated, or holds
//! the pipe of whoever started the hub open. So every start goes through [`spawn`]:
//!
//! - the program and its arguments are an argv (`Command::new(program).args(args)`), never a
//!   string a shell would split, and the program is an absolute path to a file;
//! - stdin, stdout and stderr are the null device;
//! - on Windows the standard handles of this process are made not inheritable first (see
//!   `handles`), so no other handle of ours reaches the child either;
//! - the working folder and the kind of window are named by the caller, never defaulted from
//!   whatever this process happens to have.
//!
//! The program path is the caller's responsibility: it must come from a place the hub trusts
//! (its own discovery), never from a request.

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::process::{Command, Stdio};

pub use crate::child::Environment;

/// What window the child gets (Windows; ignored elsewhere, where a program has no console of its
/// own to choose).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Window {
    /// Nothing is asked for: a GUI program makes its own window, a console program shares the
    /// console of this process (`<program> start --open` prints nothing, its stdio is null).
    Default,
    /// A console of its own, visible (`CREATE_NEW_CONSOLE`): for a program that is a server in a
    /// console and that the person ends by closing that window.
    NewConsole,
}

/// How a program is started.
#[derive(Debug, Clone, Copy)]
pub struct LaunchOpts<'a> {
    /// The working folder of the child, absolute and existing.
    pub cwd: &'a Path,
    pub window: Window,
}

/// `CREATE_NEW_CONSOLE`.
#[cfg(windows)]
const NEW_CONSOLE: u32 = 0x0000_0010;
/// `CREATE_NEW_PROCESS_GROUP`: a Ctrl-C of this console does not reach the child.
#[cfg(windows)]
const NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// The Windows creation flags of a start. Always its own process group; never
/// `CREATE_NO_WINDOW` and never `DETACHED_PROCESS` (an invisible process is what an endpoint
/// protection looks for).
#[cfg(windows)]
#[must_use]
pub fn creation_flags(window: Window) -> u32 {
    match window {
        Window::Default => NEW_PROCESS_GROUP,
        Window::NewConsole => NEW_PROCESS_GROUP | NEW_CONSOLE,
    }
}

// Absolute, on this machine (no network share, no device namespace) and without a `..`. The
// caller has checked its paths already; this is the second layer, so that a program on a share
// or one reached by climbing out of a root never starts, whatever the caller did.
use crate::child::{local_absolute, withheld_from_children, without_withheld};

/// Start `program` with `args` and return its process id. The call does not wait for the
/// program; a thread of this process collects its exit status so that it is not left as a zombie.
///
/// # Errors
///
/// The program or the working folder is not absolute or does not exist, an argument holds a NUL,
/// or the system refused to start it.
pub fn spawn(program: &Path, args: &[&str], opts: &LaunchOpts<'_>) -> Result<u32, String> {
    spawn_with(program, args, opts, &[])
}

/// [`spawn`] with variables set for the child in addition to the environment of this process
/// (which it inherits as with [`spawn`]): a starter that tells the program something, such as
/// hub-desktop telling a hub it starts with itself to stay (`<APP>_STAY`). A name is upper case
/// letters, digits and `_`; a value holds no NUL.
///
/// # Errors
///
/// As [`spawn`], or a name or a value that is not one.
pub fn spawn_with(
    program: &Path,
    args: &[&str],
    opts: &LaunchOpts<'_>,
    set: &[(&str, &str)],
) -> Result<u32, String> {
    if let Some((name, _)) = set
        .iter()
        .find(|(name, value)| !plain_var(name) || value.contains('\0'))
    {
        return Err(format!(
            "not started: {name:?} is not a variable that can be set"
        ));
    }
    let env = Environment::Inherited {
        set: set
            .iter()
            .map(|(name, value)| (OsString::from(name), OsString::from(value)))
            .collect(),
        remove: Vec::new(),
    };
    start(program, args, opts, &env)
}

/// [`spawn`] with the whole environment of the child named by the caller: `Environment::Only` gives it exactly
/// that list and nothing of this process (a hub that builds the environment of the user anew from the registry,
/// as Explorer does after a `setx`, so that a variable changed or removed since the hub started is changed or
/// gone for the app too); `Environment::Inherited` takes this process's and sets and removes names. A name is not
/// empty and holds no `=` (after its first character: Windows keeps names such as `=C:`) and no NUL; a value holds
/// no NUL. Names are as the system has them (`Path`, `windir`), not only upper case as with [`spawn_with`].
///
/// # Errors
///
/// As [`spawn`], or a name or a value that is not one.
pub fn spawn_env(
    program: &Path,
    args: &[&str],
    opts: &LaunchOpts<'_>,
    env: &Environment,
) -> Result<u32, String> {
    let (pairs, removed): (&[(OsString, OsString)], &[OsString]) = match env {
        Environment::Only(list) => (list, &[]),
        Environment::Inherited { set, remove } => (set, remove),
    };
    let bad_name = pairs
        .iter()
        .map(|(name, _)| name)
        .chain(removed)
        .find(|name| !env_name(name));
    if let Some(name) = bad_name {
        return Err(format!(
            "not started: {name:?} is not a variable that can be set"
        ));
    }
    if let Some((name, _)) = pairs.iter().find(|(_, value)| has_nul(value)) {
        return Err(format!("not started: the value of {name:?} holds a NUL"));
    }
    start(program, args, opts, env)
}

/// A name of a variable the system can hold: not empty, no NUL, no `=` after its first character.
fn env_name(name: &OsStr) -> bool {
    let bytes = name.as_encoded_bytes();
    // `=` and NUL are ASCII, so they never sit inside a longer character of the encoding.
    !bytes.is_empty() && !bytes.contains(&0) && !bytes[1..].contains(&b'=')
}

fn has_nul(text: &OsStr) -> bool {
    text.as_encoded_bytes().contains(&0)
}

fn start(
    program: &Path,
    args: &[&str],
    opts: &LaunchOpts<'_>,
    env: &Environment,
) -> Result<u32, String> {
    if !local_absolute(program) || !program.is_file() {
        return Err(format!(
            "not started: {} is not an absolute path to a file",
            program.display()
        ));
    }
    if !local_absolute(opts.cwd) || !opts.cwd.is_dir() {
        return Err(format!(
            "not started: {} is not an absolute path to a folder",
            opts.cwd.display()
        ));
    }
    if args.iter().any(|a| a.contains('\0')) {
        return Err("not started: an argument holds a NUL".to_owned());
    }
    #[cfg(windows)]
    crate::handles::keep_standard_handles();
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(opts.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    match without_withheld(env, &withheld_from_children()) {
        Environment::Only(list) => {
            command.env_clear().envs(list.iter().map(|(k, v)| (k, v)));
        }
        Environment::Inherited { set, remove } => {
            for name in remove {
                command.env_remove(name);
            }
            command.envs(set.iter().map(|(k, v)| (k, v)));
        }
    }
    apply(&mut command, opts.window);
    let mut child = command
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", program.display()))?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

/// A name of a variable: upper case letters, digits and `_`, not starting with a digit.
fn plain_var(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

#[cfg(windows)]
fn apply(command: &mut Command, window: Window) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(creation_flags(window));
}

#[cfg(unix)]
fn apply(command: &mut Command, _window: Window) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(any(windows, unix)))]
fn apply(_command: &mut Command, _window: Window) {}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_scratch::Scratch;
    use std::path::PathBuf;

    fn opts(cwd: &Path) -> LaunchOpts<'_> {
        LaunchOpts {
            cwd,
            window: Window::Default,
        }
    }

    #[test]
    fn a_relative_program_is_refused() {
        let dir = Scratch::new("launch-rel");
        let err = spawn(Path::new("tasks-hub"), &[], &opts(&dir)).unwrap_err();
        assert!(err.contains("absolute"), "{err}");
    }

    #[test]
    fn a_missing_program_is_refused() {
        let dir = Scratch::new("launch-missing");
        let err = spawn(&dir.join("nope.exe"), &[], &opts(&dir)).unwrap_err();
        assert!(err.contains("not started"), "{err}");
    }

    #[test]
    fn a_folder_is_no_program() {
        let dir = Scratch::new("launch-dir");
        let err = spawn(&dir, &[], &opts(&dir)).unwrap_err();
        assert!(err.contains("not started"), "{err}");
    }

    #[test]
    fn a_relative_or_missing_working_folder_is_refused() {
        let dir = Scratch::new("launch-cwd");
        let exe = std::env::current_exe().unwrap();
        assert!(spawn(&exe, &[], &opts(Path::new("."))).is_err());
        assert!(spawn(&exe, &[], &opts(&dir.join("gone"))).is_err());
    }

    #[test]
    fn a_path_that_climbs_is_refused_as_program_and_as_folder() {
        let dir = Scratch::new("launch-climb");
        let exe = std::env::current_exe().unwrap();
        let climbing = dir.join("..").join(exe.file_name().unwrap());
        assert!(!local_absolute(&climbing));
        assert!(spawn(&climbing, &[], &opts(&dir)).is_err());
        assert!(spawn(&exe, &[], &opts(&dir.join(".."))).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_program_on_a_share_or_in_the_device_namespace_is_refused() {
        for path in [
            r"\\server\share\tool.exe",
            r"\\?\UNC\server\share\tool.exe",
            r"\\.\pipe\tool",
        ] {
            assert!(!local_absolute(Path::new(path)), "{path}");
        }
        assert!(local_absolute(Path::new(r"C:\Program Files\app\app.exe")));
        assert!(local_absolute(Path::new(
            r"\\?\C:\Program Files\app\app.exe"
        )));
    }

    #[test]
    fn a_nul_in_an_argument_is_refused() {
        let dir = Scratch::new("launch-nul");
        let exe = std::env::current_exe().unwrap();
        let err = spawn(&exe, &["a\0b"], &opts(&dir)).unwrap_err();
        assert!(err.contains("NUL"), "{err}");
    }

    /// Not a test of its own: the child of the two tests below (this binary, started again with only this test).
    /// It writes its environment to the file the parent names, one `name=value` per line.
    #[test]
    fn child_writes_its_environment() {
        let Some(out) = std::env::var_os("APPKIT_LAUNCH_ENV_OUT") else {
            return;
        };
        let lines: Vec<String> = std::env::vars_os()
            .map(|(k, v)| format!("{}={}", k.to_string_lossy(), v.to_string_lossy()))
            .collect();
        let tmp = PathBuf::from(&out).with_extension("part");
        std::fs::write(&tmp, lines.join("\n")).unwrap();
        std::fs::rename(&tmp, &out).unwrap();
    }

    /// Start this binary as the child above with `env` and return the names it saw, upper-cased, with values.
    fn environment_of_child(dir: &Path, env: Environment) -> Vec<(String, String)> {
        let out = dir.join("env.txt");
        let exe = std::env::current_exe().unwrap();
        let out_var = (
            OsString::from("APPKIT_LAUNCH_ENV_OUT"),
            out.clone().into_os_string(),
        );
        let env = match env {
            Environment::Only(mut list) => {
                list.push(out_var);
                Environment::Only(list)
            }
            Environment::Inherited { mut set, remove } => {
                set.push(out_var);
                Environment::Inherited { set, remove }
            }
        };
        let args = [
            "--exact",
            "launch::tests::child_writes_its_environment",
            "--test-threads=1",
        ];
        spawn_env(&exe, &args, &opts(dir), &env).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while !out.is_file() {
            assert!(
                std::time::Instant::now() < deadline,
                "the child wrote nothing"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        std::fs::read_to_string(&out)
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(k, v)| (k.to_ascii_uppercase(), v.to_owned()))
            .collect()
    }

    fn var(name: &str, value: &str) -> (OsString, OsString) {
        (OsString::from(name), OsString::from(value))
    }

    /// A variable cargo gives every test run and no child of these tests needs: withheld below.
    const WITHHELD_HERE: &str = "CARGO_PKG_NAME";

    /// A name this process withholds (`child::withhold_from_children`, a hub's own mark) reaches no child that
    /// inherits the environment: not through `launch`, not through `child`; a name the caller sets is passed.
    #[tokio::test]
    async fn a_withheld_name_reaches_no_child_that_inherits() {
        assert!(std::env::var_os(WITHHELD_HERE).is_some());
        crate::child::withhold_from_children(WITHHELD_HERE);
        let dir = Scratch::new("launch-env-withheld");
        let seen = environment_of_child(
            &dir,
            Environment::Inherited {
                set: vec![var("APPKIT_LAUNCH_SET", "1")],
                remove: Vec::new(),
            },
        );
        assert!(!seen.iter().any(|(k, _)| k == WITHHELD_HERE), "{seen:?}");
        assert!(seen.iter().any(|(k, _)| k == "PATH"), "only that one");

        let out = dir.join("env-child.txt");
        let run = crate::child::Run {
            start: crate::child::Start::new("appkit-core test", std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "launch::tests::child_writes_its_environment",
                    "--test-threads=1",
                ])
                .env(Environment::Inherited {
                    set: vec![(
                        OsString::from("APPKIT_LAUNCH_ENV_OUT"),
                        out.clone().into_os_string(),
                    )],
                    remove: Vec::new(),
                }),
            stdin: Vec::new(),
            timeout: std::time::Duration::from_secs(60),
            max_stdout: 1 << 20,
            max_stderr: 1 << 20,
            leftovers: crate::child::Leftovers::Keep,
        };
        crate::child::run(run).await.unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        let names: Vec<String> = text
            .lines()
            .filter_map(|l| l.split_once('='))
            .map(|(k, _)| k.to_ascii_uppercase())
            .collect();
        assert!(!names.iter().any(|k| k == WITHHELD_HERE), "{names:?}");
        assert!(names.iter().any(|k| k == "PATH"), "only that one");
    }

    #[test]
    fn a_name_the_caller_sets_is_not_withheld() {
        let withheld = [OsString::from("A_MARK"), OsString::from("SET_HERE")];
        let env = crate::child::without_withheld(
            &Environment::Inherited {
                set: vec![var("set_here", "1")],
                remove: vec![OsString::from("OTHER")],
            },
            &withheld,
        );
        let Environment::Inherited { set, remove } = env else {
            panic!("still inherited");
        };
        assert_eq!(set, [var("set_here", "1")]);
        assert_eq!(remove, [OsString::from("OTHER"), OsString::from("A_MARK")]);
        let only =
            crate::child::without_withheld(&Environment::Only(vec![var("A_MARK", "1")]), &withheld);
        assert!(matches!(only, Environment::Only(list) if list == [var("A_MARK", "1")]));
    }

    /// `Only` hands the child exactly the list: a variable of this process that the list does not name (here
    /// `PATH`, which every test run has) does not reach it, and one the list names reaches it as named.
    #[test]
    fn only_gives_the_child_exactly_the_list() {
        let dir = Scratch::new("launch-env-only");
        assert!(std::env::var_os("PATH").is_some());
        let mut list = vec![var("APPKIT_LAUNCH_FRESH", "new value")];
        if let Some(root) = std::env::var_os("SystemRoot") {
            list.push((OsString::from("SystemRoot"), root));
        }
        let seen = environment_of_child(&dir, Environment::Only(list));
        assert!(
            seen.iter()
                .any(|(k, v)| k == "APPKIT_LAUNCH_FRESH" && v == "new value"),
            "{seen:?}"
        );
        assert!(!seen.iter().any(|(k, _)| k == "PATH"), "{seen:?}");
    }

    /// `Inherited` removes what it names from the environment of this process.
    #[test]
    fn inherited_removes_a_variable_of_this_process() {
        let dir = Scratch::new("launch-env-remove");
        assert!(std::env::var_os("PATH").is_some());
        let seen = environment_of_child(
            &dir,
            Environment::Inherited {
                set: vec![var("APPKIT_LAUNCH_SET", "1")],
                remove: vec![OsString::from("PATH")],
            },
        );
        assert!(
            seen.iter().any(|(k, _)| k == "APPKIT_LAUNCH_SET"),
            "{seen:?}"
        );
        assert!(!seen.iter().any(|(k, _)| k == "PATH"), "{seen:?}");
    }

    /// A name with `=` after its first character, an empty name or a NUL is refused before anything starts; the
    /// names Windows has (`Path`, `=C:`) are not.
    #[test]
    fn spawn_env_refuses_names_and_values_the_system_cannot_hold() {
        let dir = Scratch::new("launch-env-bad");
        let missing = dir.join("nope.exe");
        for bad in [
            Environment::Only(vec![var("A=B", "1")]),
            Environment::Only(vec![var("", "1")]),
            Environment::Only(vec![var("A", "x\0y")]),
            Environment::Inherited {
                set: Vec::new(),
                remove: vec![OsString::from("A\0")],
            },
        ] {
            let err = spawn_env(&missing, &[], &opts(&dir), &bad).unwrap_err();
            assert!(err.contains("variable") || err.contains("NUL"), "{err}");
        }
        let fine = Environment::Only(vec![var("Path", "x"), var("=C:", r"C:\")]);
        let err = spawn_env(&missing, &[], &opts(&dir), &fine).unwrap_err();
        assert!(err.contains("absolute path"), "{err}");
    }

    #[cfg(windows)]
    #[test]
    fn the_flags_never_hide_a_window() {
        const NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED: u32 = 0x0000_0008;
        for window in [Window::Default, Window::NewConsole] {
            let flags = creation_flags(window);
            assert_eq!(flags & (NO_WINDOW | DETACHED), 0, "{window:?}");
            assert_ne!(flags & NEW_PROCESS_GROUP, 0, "{window:?}");
        }
        assert_eq!(creation_flags(Window::Default) & NEW_CONSOLE, 0);
        assert_ne!(creation_flags(Window::NewConsole) & NEW_CONSOLE, 0);
    }
}
