//! The program of a hub, from its arguments to its exit code: the common commands ([`crate::cli`]) with what they do, the
//! help, the message when something fails (stderr, or a box when nobody reads it) and the wait of a console that would
//! close with it. An app says what is its own ([`Program`]) and calls [`run_main`]:
//!
//! ```ignore
//! fn main() {
//!     appkit_core::child::watcher_main(); // first, before the runtime (docs/PROCESSES.md)
//!     hub_main();
//! }
//!
//! #[tokio::main]
//! async fn hub_main() {
//!     program::run_main(&Rules).await;
//! }
//! ```
//!
//! Exit codes: 0 done, 1 failed (`status`: the hub does not run), 2 wrong arguments ([`crate::cli::USAGE_EXIT`]).
//!
//! Each command is a future on the heap ([`Step`]): the main thread of Windows has 1 MB of stack, and in a debug build
//! the futures of all commands together overflow it.

use std::pin::Pin;

use appkit_core::console::{self, Console};
use appkit_core::identity::AppIdentity;

use crate::background::{self, Autostart, Background, InstallOptions, UninstallOptions};
use crate::cli::{self, Parsed, Verb};
use crate::frame;

/// A command under way.
pub type Step<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;

/// Why the program ends without having done its work, and with which exit code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failed {
    pub message: String,
    pub code: i32,
}

impl Failed {
    /// Wrong arguments: exit code 2.
    #[must_use]
    pub fn usage(message: String) -> Self {
        Self {
            message,
            code: cli::USAGE_EXIT,
        }
    }
}

impl From<String> for Failed {
    /// A command that failed: exit code 1.
    fn from(message: String) -> Self {
        Self { message, code: 1 }
    }
}

/// What the program says about itself: the text of its help is made of this.
#[derive(Debug, Clone, Copy)]
pub struct Words {
    /// `app` is the command in the terminal (`rules-desktop`), `binary` the program behind it (`rules-hub`).
    pub identity: &'static AppIdentity,
    /// The commands that are the app's own, by the name `help <command>` takes, with their lines in the layout of
    /// [`cli::usage_lines`]. An entry named as a common command (`open --task`) adds to it,
    /// and so does a second entry of the same name; the help has them where they stand.
    pub own: &'static [(&'static str, &'static str)],
    /// Commands the lines of another explain: (`areas`, `usage`).
    pub also: &'static [(&'static str, &'static str)],
    /// What stands below the commands: when the hub in the background ends, the exit codes.
    pub after: &'static str,
}

impl Words {
    /// The text of `help`, and of every call that names no command.
    #[must_use]
    pub fn usage(&self) -> String {
        let mut out = String::from("usage:\n");
        out.push_str(&cli::usage_lines(self.identity.app));
        for (_, lines) in self.own {
            out.push_str(lines);
        }
        out.push_str(self.after);
        out
    }

    /// What one command does, for `help <command>`: the common text, the own lines, or both.
    #[must_use]
    pub fn help_of(&self, command: &str) -> Option<String> {
        let named = self
            .also
            .iter()
            .find(|(name, _)| *name == command)
            .map_or(command, |(_, by)| by);
        let own: String = self
            .own
            .iter()
            .filter(|(name, _)| *name == named)
            .map(|(_, lines)| *lines)
            .collect();
        let own = (!own.is_empty()).then(|| own.trim_end().to_owned());
        match (cli::help(command, self.identity.app), own) {
            (Some(common), Some(own)) => Some(format!("{}\n{own}", common.trim_end())),
            (common, own) => common.or(own),
        }
    }

    /// The own commands, for the tab completion.
    #[must_use]
    pub fn own_words(&self) -> Vec<&'static str> {
        let own = self.own.iter().map(|(name, _)| *name);
        own.chain(self.also.iter().map(|(name, _)| *name)).collect()
    }

    /// The names a shell finds the app by.
    fn programs(&self) -> Vec<&'static str> {
        let AppIdentity { app, binary, .. } = *self.identity;
        if app == binary {
            vec![app]
        } else {
            vec![app, binary]
        }
    }

    /// The answer to arguments that name no command.
    #[must_use]
    pub fn wrong(&self) -> Failed {
        Failed::usage(self.usage())
    }
}

/// The hub of an app as a program: what differs from the others. The defaults are what a hub without wishes of its own
/// does.
pub trait Program {
    fn app(&self) -> &Background<'static>;

    fn words(&self) -> Words;

    /// The version `status` names when no hub runs.
    fn version(&self) -> &str {
        self.app().version
    }

    /// What `version` prints, with the build.
    fn version_line(&self) -> String;

    /// The one-time pairing link(s) of the hub that runs, as `link` prints them.
    fn link(&self) -> Step<'_, Result<String, String>>;

    /// Whether what follows the `&` of a link of the hub is exactly a place of the page this app writes.
    fn is_place(&self, _: &str) -> bool {
        false
    }

    /// A command that is not a common one; the exit code when it ran.
    fn own<'a>(&'a self, args: &'a [String]) -> Step<'a, Result<i32, Failed>>;

    fn start(&self) -> Step<'_, Result<String, String>> {
        Box::pin(background::start(self.app()))
    }

    fn stop(&self) -> Step<'_, Result<String, String>> {
        Box::pin(background::stop(self.app()))
    }

    /// After `start` without `--open`: what else comes up with the login.
    fn started_quietly(&self) {}

    /// Show the page of the hub that runs.
    fn open_page(&self) -> Step<'_, Result<(), String>> {
        Box::pin(async { self.show(&self.link().await?) })
    }

    /// No argument, as a double click.
    fn click(&self, _: Console) -> Step<'_, Result<(), String>> {
        Box::pin(self.start_and_open())
    }

    /// Open a link of the hub in the browser, or print it ([`frame::show`]).
    ///
    /// # Errors
    ///
    /// The link is not the hub's own, or the browser could not be started.
    fn show(&self, url: &str) -> Result<(), String> {
        frame::show(self.app().login.identity, url, |rest| self.is_place(rest))
    }

    /// The hub in the background, then its page; a hub that was started for a page that does not open is stopped again.
    fn start_and_open(&self) -> Step<'_, Result<(), String>> {
        Box::pin(async { self.open_after(self.start().await?, self.open_page()).await })
    }

    /// Print what a start said (`started`), then open `page`, as [`Program::start_and_open`] does.
    fn open_after<'a>(
        &'a self,
        started: String,
        page: Step<'a, Result<(), String>>,
    ) -> Step<'a, Result<(), String>> {
        Box::pin(async move {
            print!("{started}");
            frame::open_or_stop(&started, page, || self.stop()).await
        })
    }
}

/// Run the command the arguments (without the program name) name; the exit code when it ran.
///
/// # Errors
///
/// What went wrong, with its exit code.
pub async fn run(program: &dyn Program, args: &[String], console: Console) -> Result<i32, Failed> {
    let verb = match cli::parse(args) {
        Parsed::Common(verb) => verb,
        Parsed::Usage(text) => return Err(Failed::usage(text)),
        Parsed::Own => return program.own(args).await,
    };
    let words = program.words();
    match verb {
        Verb::Click => program.click(console).await?,
        Verb::Start { open: true } | Verb::Open => program.start_and_open().await?,
        Verb::Start { open: false } => {
            print!("{}", program.start().await?);
            program.started_quietly();
        }
        Verb::Stop => print!("{}", program.stop().await?),
        Verb::Restart { open } => {
            print!("{}", program.stop().await?);
            if open {
                program.start_and_open().await?;
            } else {
                print!("{}", program.start().await?);
            }
        }
        Verb::Status { json } => {
            let app = program.app();
            let status = Box::pin(cli::status(app, program.version())).await;
            if json {
                println!("{}", status.json());
            } else {
                print!("{}", status.text());
            }
            return Ok(status.exit_code());
        }
        Verb::Link => println!("{}", program.link().await?),
        Verb::Logs { lines, follow } => Box::pin(cli::logs(program.app(), lines, follow)).await?,
        Verb::Paths => print!("{}", cli::paths(program.app())),
        Verb::Completions(shell) => print!(
            "{}",
            cli::completions_script(shell, &words.programs(), &words.own_words())
        ),
        Verb::Version => println!("{}", program.version_line()),
        Verb::Help(None) => println!("{}", words.usage()),
        Verb::Help(Some(command)) => {
            let text = words.help_of(&command).ok_or_else(|| {
                Failed::usage(format!("no command {command:?}\n\n{}", words.usage()))
            })?;
            println!("{text}");
        }
    }
    Ok(0)
}

/// The program: takes the console it was started from, runs the command of its arguments and ends the process unless the
/// exit code is 0. In the runtime of the app; `watcher_main` comes before that.
pub async fn run_main(program: &dyn Program) {
    let name = program.words().identity.binary;
    let (console, args) = begin(name);
    let result = Box::pin(run(program, &args, console)).await;
    end(name, result, args.is_empty(), console);
}

/// The first half of [`run_main`], for an app that needs the main thread for something else: before the first line is
/// written, take the console and report panics as `name`; the console and the arguments.
#[must_use]
pub fn begin(name: &'static str) -> (Console, Vec<String>) {
    let console = console::attach_parent();
    console::report_panics(name);
    (console, std::env::args().skip(1).collect())
}

/// The last half of [`run_main`]: ends the process with what came of the command, unless that is 0. An error goes to
/// stderr, or into a message box when nobody reads it. `by_click`: the program had no arguments.
pub fn end(name: &str, result: Result<i32, Failed>, by_click: bool, console: Console) {
    match result {
        Ok(0) => {}
        // `status` of a hub that does not run: said on stdout already, only the exit code is left.
        Ok(code) => std::process::exit(code),
        Err(failed) => {
            console::report(name, &failed.message);
            // In the console of a terminal the shell reads the same keys: only a console of its own waits.
            if by_click && console == Console::Own {
                wait_for_enter();
            }
            std::process::exit(failed.code);
        }
    }
}

/// A console that was opened by a double click closes with the program: an error is read before that.
fn wait_for_enter() {
    use std::io::{BufRead, IsTerminal, Write};
    if std::io::stdin().is_terminal() {
        eprint!("Press Enter to close this window.");
        let _ = std::io::stderr().flush();
        let _ = std::io::stdin().lock().lines().next();
    }
}

/// The words after `serve`: nothing, or `--port <1024-65535>`.
///
/// # Errors
///
/// Wrong arguments.
pub fn port_words(words: &Words, args: &[String]) -> Result<Option<u16>, Failed> {
    match args {
        [] => Ok(None),
        [flag, value] if flag == "--port" => value
            .parse::<u16>()
            .ok()
            .filter(|p| *p >= 1024)
            .map(Some)
            .ok_or_else(|| {
                Failed::usage(format!(
                    "--port must be a number from 1024 to 65535, not {value:?}"
                ))
            }),
        _ => Err(words.wrong()),
    }
}

/// The word after `autostart`: `on`, `off` or `status`.
///
/// # Errors
///
/// Wrong arguments.
pub fn autostart_word(words: &Words, args: &[String]) -> Result<Autostart, Failed> {
    match args {
        [word] if word == "on" => Ok(Autostart::On),
        [word] if word == "off" => Ok(Autostart::Off),
        [word] if word == "status" => Ok(Autostart::Status),
        _ => Err(words.wrong()),
    }
}

/// The words after `install`: `--autostart`, `--shortcut`, what [`InstallOptions::take_word`] knows, and what `also`
/// takes for the app.
///
/// # Errors
///
/// Wrong arguments.
pub fn install_words(
    words: &Words,
    args: &[String],
    mut also: impl FnMut(&str) -> bool,
) -> Result<InstallOptions, Failed> {
    let mut opts = InstallOptions::default();
    for arg in args {
        match arg.as_str() {
            "--autostart" => opts.autostart = true,
            "--shortcut" => opts.shortcut = true,
            word if opts.take_word(word) || also(word) => {}
            _ => return Err(words.wrong()),
        }
    }
    Ok(opts)
}

/// The words after `uninstall`: nothing, or `--purge-settings`.
///
/// # Errors
///
/// Wrong arguments.
pub fn uninstall_words(words: &Words, args: &[String]) -> Result<UninstallOptions, Failed> {
    match args {
        [] => Ok(UninstallOptions::default()),
        [flag] if flag == "--purge-settings" => Ok(UninstallOptions {
            purge_settings: true,
        }),
        _ => Err(words.wrong()),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use crate::loginitems::LoginApp;

    const IDENTITY: AppIdentity = AppIdentity {
        app: "demo-desktop",
        binary: "demo-hub",
        env_prefix: "DEMO_DESKTOP",
        title: "Demo",
        default_port: 17999,
        route_ns: "demo",
    };
    const APP: Background<'static> = Background {
        login: LoginApp {
            identity: &IDENTITY,
            summary: "a demo",
        },
        extra_files: &[],
        uninstall_script: "scripts/uninstall",
        version: "1.2.3",
    };
    const WORDS: Words = Words {
        identity: &IDENTITY,
        own: &[
            ("open", "  demo-desktop open --item <id>   at that item\n"),
            ("serve", "  demo-desktop serve   in this terminal\n"),
            ("open", "  demo-desktop open --list   at the list\n"),
            ("usage", "  demo-desktop usage\n  demo-desktop areas\n"),
        ],
        also: &[("areas", "usage")],
        after: "\nExit codes.",
    };

    /// A hub that writes down what it is asked.
    #[derive(Default)]
    struct Fake {
        asked: RefCell<Vec<String>>,
        /// Whether a hub runs before the command.
        runs: bool,
        page_fails: bool,
    }

    impl Fake {
        fn note<T: 'static>(&self, what: &str, said: T) -> Step<'_, T> {
            self.asked.borrow_mut().push(what.to_owned());
            Box::pin(async { said })
        }
    }

    impl Program for Fake {
        fn app(&self) -> &Background<'static> {
            &APP
        }
        fn words(&self) -> Words {
            WORDS
        }
        fn version_line(&self) -> String {
            "demo 1.2.3".to_owned()
        }
        fn link(&self) -> Step<'_, Result<String, String>> {
            self.note("link", Ok("http://127.0.0.1:1/#pair=ab".to_owned()))
        }
        fn own<'a>(&'a self, args: &'a [String]) -> Step<'a, Result<i32, Failed>> {
            self.note(&format!("own {}", args.join(" ")), Ok(7))
        }
        fn start(&self) -> Step<'_, Result<String, String>> {
            let said = if self.runs {
                "a hub is already running (port 1, process 2)\n"
            } else {
                "the hub runs in the background (port 1, process 2)\n"
            };
            self.note("start", Ok(said.to_owned()))
        }
        fn stop(&self) -> Step<'_, Result<String, String>> {
            self.note("stop", Ok(String::new()))
        }
        fn started_quietly(&self) {
            self.asked.borrow_mut().push("quiet".to_owned());
        }
        fn open_page(&self) -> Step<'_, Result<(), String>> {
            let fails = self.page_fails;
            Box::pin(async move {
                self.asked.borrow_mut().push("page".to_owned());
                if fails {
                    Err("no browser".to_owned())
                } else {
                    Ok(())
                }
            })
        }
    }

    async fn asked(fake: Fake, line: &str) -> (Result<i32, Failed>, Vec<String>) {
        let args: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
        let result = run(&fake, &args, Console::Parent).await;
        (result, fake.asked.into_inner())
    }

    #[tokio::test]
    async fn each_command_asks_the_hub_for_its_steps_in_order() {
        for (line, steps, code) in [
            ("", &["start", "page"][..], 0),
            ("open", &["start", "page"], 0),
            ("start --open", &["start", "page"], 0),
            ("start", &["start", "quiet"], 0),
            ("stop", &["stop"], 0),
            ("quit", &["stop"], 0),
            ("restart", &["stop", "start"], 0),
            ("restart --open", &["stop", "start", "page"], 0),
            ("link", &["link"], 0),
            ("version", &[], 0),
            ("help", &[], 0),
            ("help areas", &[], 0),
            ("completions bash", &[], 0),
            ("serve --port 2000", &["own serve --port 2000"], 7),
            ("open --item x", &["own open --item x"], 7),
        ] {
            let (result, did) = asked(Fake::default(), line).await;
            assert_eq!(result, Ok(code), "{line:?}");
            assert_eq!(did, steps, "{line:?}");
        }
    }

    #[tokio::test]
    async fn a_page_that_does_not_open_stops_only_the_hub_it_was_started_for() {
        for (runs, steps) in [
            (false, &["start", "page", "stop"][..]),
            (true, &["start", "page"]),
        ] {
            let fake = Fake {
                runs,
                page_fails: true,
                ..Fake::default()
            };
            let (result, did) = asked(fake, "open").await;
            let failed = result.unwrap_err();
            assert_eq!(failed.code, 1);
            assert!(failed.message.starts_with("no browser"), "{failed:?}");
            assert_eq!(did, steps);
        }
    }

    #[tokio::test]
    async fn wrong_arguments_do_nothing_and_end_with_2() {
        for (line, says) in [
            ("close", "stop"),
            ("logs -n many", "number of lines"),
            ("help nonsense", "no command \"nonsense\""),
        ] {
            let (result, did) = asked(Fake::default(), line).await;
            let failed = result.unwrap_err();
            assert_eq!(failed.code, 2, "{line}");
            assert!(failed.message.contains(says), "{line}: {}", failed.message);
            assert_eq!(did, [""; 0], "{line}");
        }
    }

    #[test]
    fn the_help_has_the_common_commands_the_own_ones_and_what_stands_below() {
        let text = WORDS.usage();
        let at = |word: &str| text.find(word).unwrap_or_else(|| panic!("{word}: {text}"));
        assert!(text.starts_with("usage:\n  demo-desktop"));
        assert!(at("demo-desktop status") < at("open --item"));
        assert!(at("open --item") < at("demo-desktop serve"));
        assert!(text.ends_with("areas\n\nExit codes."), "{text}");

        // Both halves of a command that is common and own; the lines of another one for what they explain too.
        let open = WORDS.help_of("open").unwrap();
        assert!(open.starts_with("demo-desktop open\n"), "{open}");
        assert!(
            open.ends_with(
                "\n  demo-desktop open --item <id>   at that item\n  demo-desktop open --list   at the list"
            ),
            "{open}"
        );
        assert_eq!(
            WORDS.help_of("serve").unwrap(),
            "  demo-desktop serve   in this terminal"
        );
        assert_eq!(WORDS.help_of("areas"), WORDS.help_of("usage"));
        assert!(WORDS.help_of("stop").unwrap().contains("demo-desktop stop"));
        assert_eq!(WORDS.help_of("nonsense"), None);
        assert_eq!(
            WORDS.own_words(),
            ["open", "serve", "open", "usage", "areas"]
        );
        assert_eq!(WORDS.programs(), ["demo-desktop", "demo-hub"]);
    }

    #[test]
    fn the_words_of_the_shared_own_commands() {
        let args =
            |line: &str| -> Vec<String> { line.split_whitespace().map(str::to_owned).collect() };
        let port = |line: &str| port_words(&WORDS, &args(line));
        assert_eq!(port(""), Ok(None));
        assert_eq!(port("--port 1024"), Ok(Some(1024)));
        for bad in [
            "--port 80",
            "--port x",
            "--port 70000",
            "--port",
            "--prot 2000",
            "2000",
        ] {
            assert_eq!(port(bad).unwrap_err().code, 2, "{bad}");
        }

        assert_eq!(
            autostart_word(&WORDS, &args("off")).unwrap(),
            Autostart::Off
        );
        for bad in ["", "maybe", "on off"] {
            assert_eq!(
                autostart_word(&WORDS, &args(bad)).unwrap_err(),
                WORDS.wrong()
            );
        }

        let mut open = false;
        let mut also = |word: &str| {
            open |= word == "--open";
            word == "--open"
        };
        let opts = install_words(&WORDS, &args("--shortcut --open --no-path"), &mut also).unwrap();
        assert!(opts.shortcut && opts.no_path && !opts.autostart && open);
        let wrong = install_words(&WORDS, &args("--shortcut --what"), |_| false);
        assert_eq!(wrong.unwrap_err(), WORDS.wrong());

        assert!(!uninstall_words(&WORDS, &[]).unwrap().purge_settings);
        assert!(
            uninstall_words(&WORDS, &args("--purge-settings"))
                .unwrap()
                .purge_settings
        );
        assert!(uninstall_words(&WORDS, &args("--purge")).is_err());
    }
}
