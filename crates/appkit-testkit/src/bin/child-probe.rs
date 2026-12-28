//! A program to be started by `appkit_core::child` in a test (`tests/child.rs`). The first
//! argument says what it plays:
//!
//! - `args <a>...`: prints each argument on a line of its own.
//! - `env <NAME>`: prints the value of the variable, or `(unset)`.
//! - `cat`: copies stdin to stdout.
//! - `flood`: writes to stdout without end.
//! - `lines`: writes `out 1` to stdout and `err 1` to stderr, waits, then `out 2` with a carriage
//!   return and `tail` without a line end.
//! - `hub <helper|plain> <out>`: plays a hub that has no console: asks a `console` child of its
//!   own, through the helper or by hand, and writes the answer to `<out>`. By hand the child is
//!   started hidden (see `console_hidden`): it still gets a console with a window, which shows
//!   nowhere.
//! - `sleep`: does nothing for a minute.
//! - `machines-engine <folder> <word>...`: plays the engine for `appkit_hub::pool` (`tests/pool.rs`): appends its words
//!   and the priority it was told to `asked.txt`, its working folder to `cwd.txt`, and prints `doc.json`. The word in `mode.txt` makes it `old` (usage on
//!   stderr, exit 2), `broken` (an error, exit 1) or `slow` (nothing for a minute).
//! - `console [<out>]`: prints `window` when its console has a window, else `none` (Windows;
//!   elsewhere `none`); with `<out>` it writes the answer there instead, a window followed by
//!   whether it shows on the desktop (`window shown`, `window hidden`).
//! - `hidden-console <out>`: starts `console <out>` with a console of its own, hidden, and prints
//!   its answer: the control start of the tests, a console window that shows nowhere.
//! - `beat <file>`: appends a byte to `<file>` every 50 ms, for half a minute at most or until
//!   `<file>.stop` exists. A test sees a process live by the file growing.
//! - `tree <file>`: starts `beat <file>` as a process of its own and then sleeps.
//! - `leave <file>`: starts `beat <file>` as a process of its own and ends.
//! - `stay <file>`: as `detach`, but the beat stays in the group of this program (Unix).
//! - `detach <file>`: as `leave`, but the beat leaves the process group of this program and holds
//!   its stdout and stderr (Unix); prints `answer` and, without a line end, `tail`. With
//!   `<count> <ms>` the other process is a `talk`.
//! - `talk <file> <count> <ms>`: as `beat`, and writes `count` lines (0: no end) to stdout, one every
//!   `ms` milliseconds.
//! - `launch <file>`: as `leave`, but the way a hub starts a program of somebody else
//!   (`appkit_hub::launch`): it holds no pipe of this program.
//! - `start`: plays `<hub> start` for `background::start_from` (`tests/start_from.rs`): starts
//!   `beat $CHILD_PROBE_BEAT` the way `launch` does, prints what a hub prints and whether its
//!   console has a window, warns on stderr; fails with `CHILD_PROBE_FAIL` set.
//! - `app <role>...`: plays an app: starts itself with `<role>...` through `child::spawn`,
//!   prints `started` and sleeps. The test ends it the hard way.
//! - `bare <program> <arg>...`: starts `<program>` without standard handles, the way a double
//!   click, a link or a shell in a terminal starts a window program, waits for it and ends with
//!   its exit code. The console of this probe (or none) is what the program finds at its parent.
#![allow(unsafe_code)]

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use appkit_core::child::{self, Environment, Start};
use appkit_hub::launch::{self, LaunchOpts, Window};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (role, rest) = args.split_first().expect("the first argument is the role");
    match role.as_str() {
        "args" => {
            for arg in rest {
                println!("{arg}");
            }
        }
        "env" => {
            let value = std::env::var(&rest[0]).unwrap_or_else(|_| "(unset)".to_owned());
            println!("{value}");
        }
        "cat" => {
            let mut text = Vec::new();
            std::io::stdin().read_to_end(&mut text).expect("read stdin");
            std::io::stdout().write_all(&text).expect("write stdout");
        }
        "flood" => {
            let block = [b'x'; 4096];
            let mut out = std::io::stdout();
            while out.write_all(&block).is_ok() {}
        }
        "lines" => {
            println!("out 1");
            eprintln!("err 1");
            std::thread::sleep(Duration::from_millis(300));
            print!("out 2\r\ntail");
            std::io::stdout().flush().expect("write stdout");
        }
        "hub" => hub(&rest[0], &rest[1]),
        "hidden-console" => println!("{}", console_hidden(true, std::path::Path::new(&rest[0]))),
        "sleep" => std::thread::sleep(Duration::from_secs(60)),
        "machines-engine" => machines_engine(std::path::Path::new(&rest[0]), &rest[1..]),
        "hold" => hold(rest[0].parse().unwrap_or(0)),
        "console" => {
            let answer = if console_window() { "window" } else { "none" };
            // with a file: the answer goes there (a hidden console of its own has no pipe to a
            // reader), with whether the window shows: a control start must have one that does not
            match rest.first() {
                Some(out) => {
                    let seen = match console_window_shown() {
                        Some(true) => " shown",
                        Some(false) => " hidden",
                        None => "",
                    };
                    std::fs::write(out, format!("{answer}{seen}")).expect("write the answer");
                }
                None => println!("{answer}"),
            }
        }
        "beat" => beat(&rest[0]),
        "talk" => {
            let count: usize = rest[1].parse().expect("a count");
            let every = Duration::from_millis(rest[2].parse().expect("milliseconds"));
            std::thread::spawn(move || {
                let mut said = 0;
                while count == 0 || said < count {
                    std::thread::sleep(every);
                    said += 1;
                    if writeln!(std::io::stdout(), "said {said}").is_err() {
                        return;
                    }
                }
            });
            beat(&rest[0]);
        }
        "tree" => {
            start_beat(&rest[..1], false, false);
            // The wait of a caller starts once the grandchild is known to run: a time limit that ends this
            // call ends it after that, however slow the machine is to start a process.
            beaten(&rest[0]);
            std::thread::sleep(Duration::from_secs(60));
        }
        "leave" => start_beat(&rest[..1], false, false),
        #[cfg(unix)]
        role @ ("detach" | "stay") => {
            start_beat(rest, true, role == "detach");
            beaten(&rest[0]);
            print!("answer\ntail");
            std::io::stdout().flush().expect("write stdout");
        }
        "launch" => {
            let me = std::env::current_exe().expect("the path of this program");
            let cwd = std::env::current_dir().expect("a working folder");
            let opts = LaunchOpts {
                cwd: &cwd,
                window: Window::Default,
            };
            launch::spawn(&me, &["beat", &rest[0]], &opts).expect("start the beat");
        }
        "app" => app(rest),
        "start" => start(),
        "bare" => bare(rest),
        other => panic!("unknown role {other}"),
    }
}

fn machines_engine(dir: &std::path::Path, words: &[String]) {
    let priority = std::env::var("TESTING_PRIORITY").unwrap_or_default();
    let mut asked = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("asked.txt"))
        .expect("open asked.txt");
    // In one write: the engine is started twice at a time.
    let line = format!("{} priority={priority}\n", words.join(" "));
    asked.write_all(line.as_bytes()).expect("write asked.txt");
    if words.first().is_some_and(|w| w == "ci") {
        // The list of commits that wait to land; an engine without `train.json` does not know the command.
        let Ok(train) = std::fs::read_to_string(dir.join("train.json")) else {
            eprintln!("testing ci: unknown argument train");
            std::process::exit(2);
        };
        println!("{train}");
        return;
    }
    let cwd = std::env::current_dir().expect("a working folder");
    std::fs::write(dir.join("cwd.txt"), cwd.to_string_lossy().as_bytes()).expect("write cwd.txt");
    match std::fs::read_to_string(dir.join("mode.txt"))
        .unwrap_or_default()
        .as_str()
    {
        "old" => {
            eprintln!("usage: testing [run|fast|init]");
            std::process::exit(2);
        }
        "broken" => {
            eprintln!("E5113: Lua chunk: boom");
            std::process::exit(1);
        }
        "slow" => std::thread::sleep(Duration::from_secs(60)),
        "complains" => eprintln!("testing machines: /home/x/machines.lua:3: '}}' expected"),
        _ => {}
    }
    let doc = std::fs::read_to_string(dir.join("doc.json")).expect("read doc.json");
    println!("{doc}");
}

/// Starts `role[0]` with `role[1..]` and null standard handles: this probe gives up its own
/// first, and a stream inherited as null stays null in the child.
fn bare(role: &[String]) {
    #[cfg(windows)]
    for which in [
        windows_sys::Win32::System::Console::STD_INPUT_HANDLE,
        windows_sys::Win32::System::Console::STD_OUTPUT_HANDLE,
        windows_sys::Win32::System::Console::STD_ERROR_HANDLE,
    ] {
        // SAFETY: no pointer; a null standard handle is what a process started without any has.
        let _ = unsafe {
            windows_sys::Win32::System::Console::SetStdHandle(which, std::ptr::null_mut())
        };
    }
    let status = Command::new(&role[0])
        .args(&role[1..])
        .status()
        .expect("start the program");
    std::process::exit(status.code().unwrap_or(1));
}

/// Plays `<hub> start`: puts a "hub" (a `beat`) in the background the way `launch` does, says so
/// on stdout the way a hub does, and warns on stderr.
fn start() {
    if let Ok(file) = std::env::var("CHILD_PROBE_BEAT") {
        let me = std::env::current_exe().expect("the path of this program");
        let cwd = std::env::current_dir().expect("a working folder");
        let opts = LaunchOpts {
            cwd: &cwd,
            window: Window::Default,
        };
        launch::spawn(&me, &["beat", &file], &opts).expect("start the beat");
    }
    eprintln!("a warning of the probe");
    if std::env::var_os("CHILD_PROBE_FAIL").is_some() {
        std::process::exit(3);
    }
    let console = if console_window() { "window" } else { "none" };
    println!("the hub runs in the background (probe, console {console})");
}

fn beat(file: &str) {
    let end = Instant::now() + Duration::from_secs(30);
    let stop = format!("{file}.stop");
    while Instant::now() < end && !std::path::Path::new(&stop).exists() {
        let written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(file)
            .and_then(|mut f| f.write_all(b"."));
        // The folder of the test is gone: so is the reason to live.
        if written.is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Waits until the beat in `file` has written once (at most 60 seconds).
fn beaten(file: &str) {
    let end = Instant::now() + Duration::from_secs(60);
    while Instant::now() < end && std::fs::metadata(file).map_or(0, |m| m.len()) == 0 {
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A process of its own, in the group and the job of this one with nothing of its output, or
/// (`holds`) with the stdout and stderr of this one; `leaves` puts it into a group of its own (Unix). Nobody waits for it: this program ends or
/// sleeps.
#[allow(clippy::zombie_processes)]
fn start_beat(args: &[String], holds: bool, leaves: bool) {
    let mut beat = Command::new(std::env::current_exe().expect("the path of this program"));
    beat.arg(if args.len() > 1 { "talk" } else { "beat" })
        .args(args)
        .stdin(Stdio::null());
    if !holds {
        beat.stdout(Stdio::null()).stderr(Stdio::null());
    }
    if leaves {
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut beat, 0);
    }
    beat.spawn().expect("start the beat");
}

fn hub(how: &str, out: &str) {
    let me = std::env::current_exe().expect("the path of this program");
    let answer = if how == "helper" {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("a runtime");
        let run = child::Run {
            start: Start::new("child-probe hub", me)
                .arg("console")
                .env(Environment::Inherited {
                    set: Vec::new(),
                    remove: Vec::new(),
                }),
            stdin: Vec::new(),
            timeout: Duration::from_secs(30),
            max_stdout: 1024,
            max_stderr: 1024,
            leftovers: child::Leftovers::End,
        };
        runtime.block_on(child::run(run)).expect("the child").stdout
    } else {
        // by hand, without flags: a hub without a console makes the child a console of its own,
        // with a window; started hidden, that window shows nowhere
        let plain = format!("{out}.plain");
        console_hidden(false, std::path::Path::new(&plain)).into_bytes()
    };
    std::fs::write(out, answer).expect("write the answer");
}

/// `console <answer>` of this program, started with `STARTF_USESHOWWINDOW` and `SW_HIDE`, with a
/// console of its own (`new_console`, as `launch`'s `Window::NewConsole`) or without flags (a
/// start by hand). Either way the console has its window handle, so the answer is `window`, and
/// nothing shows on the desktop: started plainly, Windows Terminal took the console over and its
/// window took the focus on every run of a CI runner (2026-11-28). The answer comes back in a
/// file, as a hidden console has no pipe to a reader. A child that does not end in 30 s is ended
/// and named.
#[cfg(windows)]
fn console_hidden(new_console: bool, answer: &std::path::Path) -> String {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, TerminateProcess, WaitForSingleObject, CREATE_NEW_CONSOLE,
        PROCESS_INFORMATION, STARTF_USESHOWWINDOW, STARTUPINFOW,
    };

    /// `SW_HIDE` (`ShowWindow`): the console's window is made, never shown.
    const SW_HIDE: u16 = 0;
    let me = std::env::current_exe().expect("the path of this program");
    let line = format!("\"{}\" console \"{}\"", me.display(), answer.display());
    let mut command: Vec<u16> = std::ffi::OsStr::new(&line)
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: both structures are plain data; all zero is their empty value.
    let mut startup: STARTUPINFOW = unsafe { std::mem::zeroed() };
    startup.cb = u32::try_from(std::mem::size_of::<STARTUPINFOW>()).expect("a small size");
    startup.dwFlags = STARTF_USESHOWWINDOW;
    startup.wShowWindow = SW_HIDE;
    // SAFETY: as above.
    let mut process: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let flags = if new_console { CREATE_NEW_CONSOLE } else { 0 };
    // SAFETY: `command` is a writable, NUL-terminated wide string that lives across the call,
    // `startup` and `process` are valid places; the null pointers are the optional arguments.
    let started = unsafe {
        CreateProcessW(
            std::ptr::null(),
            command.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            flags,
            std::ptr::null(),
            std::ptr::null(),
            &startup,
            &mut process,
        )
    };
    assert_ne!(
        started,
        0,
        "the console probe did not start: {}",
        std::io::Error::last_os_error()
    );
    // SAFETY: the handles came from CreateProcessW above; each is closed once, after the wait.
    let waited = unsafe { WaitForSingleObject(process.hProcess, 30_000) };
    if waited != WAIT_OBJECT_0 {
        // SAFETY: as above; the child is ended before its handles go.
        unsafe {
            TerminateProcess(process.hProcess, 1);
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
        panic!("the console probe did not end in 30 s (wait result {waited}): it was ended");
    }
    // SAFETY: as above.
    unsafe {
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    std::fs::read_to_string(answer).expect("the answer of the console probe")
}

/// Elsewhere a console program has no console window to ask about.
#[cfg(not(windows))]
fn console_hidden(_new_console: bool, _answer: &std::path::Path) -> String {
    "none".to_owned()
}

fn app(role: &[String]) {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("a runtime");
    runtime.block_on(async {
        let me = std::env::current_exe().expect("the path of this program");
        let start = Start::new("child-probe app", me)
            .args(role)
            .env(Environment::Inherited {
                set: Vec::new(),
                remove: Vec::new(),
            });
        let _child = child::spawn(&start).expect("start the child");
        println!("started");
        tokio::time::sleep(Duration::from_secs(60)).await;
    });
}

/// Whether the console of this process has a window.
#[cfg(windows)]
fn console_window() -> bool {
    // SAFETY: no arguments; the answer is only compared with null.
    !unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() }.is_null()
}

#[cfg(not(windows))]
fn console_window() -> bool {
    false
}

/// Whether the window of this process's console shows on the desktop; None without one. Also
/// right when Windows Terminal holds the console: a console started hidden says `false` there
/// too, a plain new console `true` (measured on 2026-11-29).
#[cfg(windows)]
fn console_window_shown() -> Option<bool> {
    // SAFETY: no arguments.
    let window = unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() };
    if window.is_null() {
        return None;
    }
    // SAFETY: `window` is the handle the system gave for this process's console.
    Some(unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(window) } != 0)
}

#[cfg(not(windows))]
fn console_window_shown() -> Option<bool> {
    None
}

/// Take `mb` megabytes, touch every page and say so: the child of the memory-limit test. Past a
/// limit the allocation fails and the program aborts.
fn hold(mb: usize) {
    let mut held: Vec<Vec<u8>> = Vec::new();
    for _ in 0..mb {
        let mut block = vec![0u8; 1024 * 1024];
        for page in block.chunks_mut(4096) {
            page[0] = 1;
        }
        held.push(block);
    }
    println!("held {}", held.len());
}
