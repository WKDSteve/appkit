//! The parts every hub has around its own work: the port it tries first, the wait for its end, the request a command
//! makes to the hub that runs, and the link of the page. The order of the commands around them is [`crate::program`].

use std::path::Path;

use appkit_core::identity::AppIdentity;
use appkit_core::registry;
use serde_json::Value;

use crate::background::{self, Background};
use crate::client;
use crate::env::Env;
use crate::presence::Presence;

/// The first port a program may take without rights of its own.
const FIRST_PORT: u16 = 1024;

/// The port to try first: `said` (the option), the variable `<APP>_PORT`, `file` (the settings), then the default of
/// the app.
///
/// # Errors
///
/// The variable or the settings hold something that is not a port from 1024.
pub fn wanted_port(
    identity: &AppIdentity,
    said: Option<u16>,
    file: Option<u16>,
    env: &Env,
) -> Result<u16, String> {
    port(identity, said, file, env, false)
}

/// As [`wanted_port`], where the variable may also say 0: a free port, for a hub whose link names the port (runs side by
/// side, tests).
///
/// # Errors
///
/// As [`wanted_port`].
pub fn wanted_port_or_free(
    identity: &AppIdentity,
    said: Option<u16>,
    file: Option<u16>,
    env: &Env,
) -> Result<u16, String> {
    port(identity, said, file, env, true)
}

fn port(
    identity: &AppIdentity,
    said: Option<u16>,
    file: Option<u16>,
    env: &Env,
    or_free: bool,
) -> Result<u16, String> {
    if let Some(port) = said {
        return Ok(port);
    }
    let var = identity.var("PORT");
    if let Some(value) = env.get(&var) {
        let text = value.to_string_lossy();
        let range = if or_free {
            "0 or a port from 1024 to 65535"
        } else {
            "a port from 1024 to 65535"
        };
        return text
            .parse::<u16>()
            .ok()
            .filter(|p| *p >= FIRST_PORT || (or_free && *p == 0))
            .ok_or_else(|| format!("{var} is not {range}: {text:?}"));
    }
    match file {
        Some(port) if port < FIRST_PORT => Err(format!(
            "port in config.json is not a port from 1024 to 65535: {port}"
        )),
        Some(port) => Ok(port),
        None => Ok(identity.default_port),
    }
}

/// Wait for Ctrl-C, or for SIGTERM where there is one.
pub async fn wait_for_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

/// Wait until nobody needs the hub any more (and say so), or until `<program> stop` asked it to end
/// ([`background::left_alone`]).
/// `busy`: something of the app is under way and holds the hub (asked first: it costs nothing). `keep_running` reads
/// that word of the settings, each time: the order may be new. **Settings that cannot be read are no reason to go**: the
/// order may stand in them (a typo while it was written, a file held for a moment), so the hub stays and says why.
///
/// A hub that has a terminal of its own also waits for [`wait_for_stop`]:
///
/// ```ignore
/// tokio::select! {
///     () = frame::wait_for_stop() => {}
///     () = frame::left_alone(&APP, &env, &running.presence(), || running.paired_devices(), || false, keep_running) => {}
/// }
/// ```
pub async fn left_alone(
    app: &Background<'_>,
    env: &Env,
    presence: &Presence,
    paired_devices: impl Fn() -> usize,
    busy: impl Fn() -> bool,
    keep_running: impl Fn() -> Result<bool, String>,
) {
    let stay = || {
        stays(busy(), &keep_running, |keep| {
            background::has_order(app, env, keep, paired_devices())
        })
    };
    // `background::left_alone` ends for the request as well: that one first, so that the log names the reason there is.
    tokio::select! {
        biased;
        () = presence.asked_to_end() => {}
        () = background::left_alone(app, env, presence, stay) => {
            println!("no page is connected and nothing asks the hub to stay: it ends");
        }
    }
}

fn stays(
    busy: bool,
    keep_running: impl FnOnce() -> Result<bool, String>,
    has_order: impl FnOnce(bool) -> bool,
) -> bool {
    if busy {
        return true;
    }
    match keep_running() {
        Ok(keep) => has_order(keep),
        Err(why) => {
            println!("the settings cannot be read, so the hub stays: {why}");
            true
        }
    }
}

/// Why the hub was not asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotAsked {
    /// No hub runs, as its files say: an app may add how to start one.
    pub none_runs: bool,
    /// A text for the person at the terminal.
    pub why: String,
}

impl From<String> for NotAsked {
    fn from(why: String) -> Self {
        Self {
            none_runs: false,
            why,
        }
    }
}

impl From<NotAsked> for String {
    fn from(not: NotAsked) -> Self {
        not.why
    }
}

fn none_runs(why: &str) -> NotAsked {
    NotAsked {
        none_runs: true,
        why: why.to_owned(),
    }
}

/// What the running hub answered to [`control`].
#[derive(Debug)]
pub struct Answer {
    pub port: u16,
    pub status: u16,
    /// The body; `Null` when it is not JSON.
    pub body: Value,
}

/// A request of this program to the hub that runs, with the control secret (`path` is a route of `/api/control/`,
/// `body` JSON). **The secret goes only to the process that says it is the hub of `hub.json`** (the same app, the same
/// instance): a stale file may name a port another program has taken since.
///
/// # Errors
///
/// A text for the person at the terminal: no hub runs, or the program on its port is another one.
pub async fn control(
    identity: &AppIdentity,
    dir: &Path,
    path: &str,
    body: &str,
) -> Result<Answer, NotAsked> {
    let record = registry::read_record(dir)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| none_runs("no hub is running (no hub.json)"))?;
    if record.app != identity.app {
        return Err("hub.json is not from this app".to_owned().into());
    }
    let secret = registry::read_secret(dir)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| none_runs("no control secret: the hub is not running"))?;
    let port = record.port;

    let hello = client::request(port, "GET", &identity.route("hello"), &[], "")
        .await
        .map_err(|e| format!("the hub does not answer on port {port}: {e}"))?;
    let doc: Value =
        serde_json::from_str(&hello.body).map_err(|_| "not a hub on that port".to_owned())?;
    if doc["app"] != identity.app || doc["instance"].as_str() != Some(record.instance.as_str()) {
        return Err(format!(
            "port {port} is not the hub of hub.json (a stale file, or another program)"
        )
        .into());
    }

    let (status, body) = post(port, &secret, path, body)
        .await
        .map_err(|e| e.to_string())?;
    Ok(Answer { port, status, body })
}

/// The request itself, to a hub that said who it is: its status and its body (`Null` when it is not JSON).
pub(crate) async fn post(
    port: u16,
    secret: &str,
    path: &str,
    body: &str,
) -> std::io::Result<(u16, Value)> {
    let auth = format!("Bearer {secret}");
    let headers = [
        ("Content-Type", "application/json"),
        ("Authorization", auth.as_str()),
    ];
    let reply = client::request(port, "POST", path, &headers, body).await?;
    let doc = serde_json::from_str(&reply.body).unwrap_or(Value::Null);
    Ok((reply.status, doc))
}

/// A new one-time pairing code of the hub that runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pairing {
    pub port: u16,
    pub code: String,
}

impl Pairing {
    /// The link that opens the page of the hub with this code; an app may add a place of its page (`&view=...`).
    #[must_use]
    pub fn link(&self) -> String {
        format!("{}{}{PAIR}{}", LOOPBACK, self.port, self.code)
    }
}

const LOOPBACK: &str = "http://127.0.0.1:";
const PAIR: &str = "/#pair=";

/// Ask the hub that runs for a pairing code.
///
/// # Errors
///
/// As [`control`], or the hub refused.
pub async fn pairing(identity: &AppIdentity, dir: &Path) -> Result<Pairing, NotAsked> {
    let answer = control(identity, dir, "/api/control/pair", "{}").await?;
    if answer.status != 200 {
        return Err(format!("the hub refused the request (HTTP {})", answer.status).into());
    }
    let code = answer.body["code"]
        .as_str()
        .ok_or_else(|| "the hub sent no code".to_owned())?;
    Ok(Pairing {
        port: answer.port,
        code: code.to_owned(),
    })
}

/// The port of a link of [`Pairing::link`], and `None` for any other text: the loopback address, a port, `/#pair=` and
/// hex, and nothing else a program could take as an option or a path. What follows a `&` is the place of the page an app
/// adds; `place` says whether it is exactly one the app writes (an app without places: `|_| false`).
#[must_use]
pub fn own_link(url: &str, place: impl FnOnce(&str) -> bool) -> Option<u16> {
    let (port, code) = url.strip_prefix(LOOPBACK)?.split_once(PAIR)?;
    let code = match code.split_once('&') {
        Some((code, rest)) => place(rest).then_some(code)?,
        None => code,
    };
    let plain = !code.is_empty()
        && code.len() <= 128
        && code.bytes().all(|b| b.is_ascii_hexdigit())
        && port.bytes().all(|b| b.is_ascii_digit());
    plain.then(|| port.parse().ok()).flatten()
}

/// Open a link of the hub in the default browser; nothing but [`own_link`] is ever passed on.
///
/// # Errors
///
/// The link is not the hub's own, or the program that opens links could not be started.
pub fn launch(url: &str, place: impl FnOnce(&str) -> bool) -> Result<(), String> {
    let port = own_link(url, place).ok_or("the link is not the hub's own: not opened")?;
    // The port of the link is the only one the browser helper is allowed to open.
    crate::browser::open(url, &[port])
}

/// Whether the program prints a link instead of opening it (`<APP>_NO_LAUNCH`: the tests).
#[must_use]
pub fn print_only(identity: &AppIdentity) -> bool {
    std::env::var_os(identity.var("NO_LAUNCH")).is_some()
}

/// [`launch`] a link of the hub, or print it ([`print_only`]).
///
/// # Errors
///
/// As [`launch`].
pub fn show(
    identity: &AppIdentity,
    url: &str,
    place: impl FnOnce(&str) -> bool,
) -> Result<(), String> {
    if print_only(identity) {
        println!("{url}");
        return Ok(());
    }
    launch(url, place)
}

/// Open the page (`page`) of the hub that was just started or found; `started` is what the start printed. **A hub this
/// call started for the page does not stay behind when the page cannot be opened**: nobody would see it, and in the
/// background it has no window to close. One that ran already is not this call's to stop.
///
/// # Errors
///
/// Why the page was not opened, and what came of the stop.
pub async fn open_or_stop<P, S, F>(started: &str, page: P, stop: S) -> Result<(), String>
where
    P: Future<Output = Result<(), String>>,
    S: FnOnce() -> F,
    F: Future<Output = Result<String, String>>,
{
    let Err(why) = page.await else {
        return Ok(());
    };
    if !background::started_now(started) {
        return Err(why);
    }
    Err(match stop().await {
        Ok(_) => format!("{why}; the hub that was started for the page is stopped again"),
        Err(left) => format!("{why}; the hub that was started for the page still runs: {left}"),
    })
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    const APP: AppIdentity = AppIdentity {
        app: "demo-desktop",
        binary: "demo-hub",
        env_prefix: "DEMO_DESKTOP",
        title: "Demo",
        default_port: 17999,
        route_ns: "demo",
    };

    #[test]
    fn the_port_comes_from_the_option_then_the_environment_then_the_file() {
        let var = APP.var("PORT");
        let env = Env::from_pairs([(var.as_str(), "30000")]);
        let none = Env::default();
        assert_eq!(wanted_port(&APP, Some(4), Some(20000), &env), Ok(4));
        assert_eq!(wanted_port(&APP, None, Some(20000), &env), Ok(30000));
        assert_eq!(wanted_port(&APP, None, Some(20000), &none), Ok(20000));
        assert_eq!(wanted_port(&APP, None, None, &none), Ok(17999));
        let other = Env::from_pairs([("OTHER_DESKTOP_PORT", "30000")]);
        assert_eq!(wanted_port(&APP, None, None, &other), Ok(17999));
    }

    #[test]
    fn a_port_that_is_none_is_an_error_and_zero_only_where_a_free_one_is_meant() {
        let var = APP.var("PORT");
        let ask = |text: &str, or_free: bool| {
            let env = Env::from_pairs([(var.as_str(), text)]);
            port(&APP, None, None, &env, or_free)
        };
        for bad in ["abc", "80", "1023", "70000", "-1"] {
            for or_free in [false, true] {
                let why = ask(bad, or_free).unwrap_err();
                assert!(why.contains(&var) && why.contains("1024"), "{why}");
            }
        }
        assert!(ask("0", false).is_err());
        assert_eq!(ask("0", true), Ok(0));
        assert_eq!(ask("1024", false), Ok(1024));
        let why = wanted_port(&APP, None, Some(80), &Env::default()).unwrap_err();
        assert!(why.contains("config.json"), "{why}");
    }

    #[test]
    fn a_hub_stays_for_work_an_order_and_settings_it_cannot_read() {
        let never = |_: bool| -> bool { panic!("not asked") };
        assert!(stays(true, || panic!("not read"), never));
        assert!(stays(false, || Err("typo".to_owned()), never));
        assert!(stays(false, || Ok(true), |keep| keep));
        assert!(!stays(false, || Ok(false), |keep| keep));
        // A paired device is an order as well.
        assert!(stays(false, || Ok(false), |_| true));
    }

    #[test]
    fn only_the_link_of_the_hub_is_its_own() {
        let link = Pairing {
            port: 17616,
            code: "00ff00FF".to_owned(),
        }
        .link();
        assert_eq!(link, "http://127.0.0.1:17616/#pair=00ff00FF");
        assert_eq!(own_link(&link, |_| false), Some(17616));
        let place = |rest: &str| rest == "view=rules";
        assert_eq!(own_link(&format!("{link}&view=rules"), place), Some(17616));
        let long = format!("http://127.0.0.1:1/#pair={}", "a".repeat(129));
        for bad in [
            "",
            "https://127.0.0.1:17616/#pair=ab",
            "http://localhost:17616/#pair=ab",
            "http://127.0.0.1:/#pair=ab",
            "http://127.0.0.1:+80/#pair=ab",
            "http://127.0.0.1:70000/#pair=ab",
            "http://127.0.0.1:17616/#pair=",
            "http://127.0.0.1:17616/#pair=&view=rules",
            "http://127.0.0.1:17616/#pair=zz",
            "http://127.0.0.1:17616/#pair=ab cd",
            "http://127.0.0.1:17616/#pair=ab&",
            "http://127.0.0.1:17616/#pair=ab&view=rules&x=1",
            "http://127.0.0.1:17616/path#pair=ab",
            "http://127.0.0.1:1/../#pair=ab",
            "http://127.0.0.1:17616@evil.example/#pair=ab",
            "--help",
            "file:///C:/Windows/System32/calc.exe",
            &long,
        ] {
            assert_eq!(own_link(bad, place), None, "{bad:?}");
            let why = launch(bad, place).unwrap_err();
            assert!(why.contains("not opened"), "{bad:?}: {why}");
        }
        // An app without places takes none.
        assert_eq!(own_link(&format!("{link}&view=rules"), |_| false), None);
    }

    /// What the error says, and whether the hub was stopped.
    async fn opened(
        started: &str,
        page: Result<(), &str>,
        stop: Result<&str, &str>,
    ) -> (Result<(), String>, bool) {
        let stopped = Cell::new(false);
        let page = page.map_err(str::to_owned);
        let said = open_or_stop(started, async { page }, || {
            stopped.set(true);
            async { stop.map(str::to_owned).map_err(str::to_owned) }
        })
        .await;
        (said, stopped.get())
    }

    #[tokio::test]
    async fn only_a_hub_started_for_a_page_that_does_not_open_is_stopped_again() {
        const STARTED: &str = "the hub runs in the background (port 1, process 2)\n";
        const FOUND: &str = "a hub is already running (port 1, process 2)\n";
        let (said, stopped) = opened(STARTED, Err("no browser"), Ok("")).await;
        assert!(stopped);
        let why = said.unwrap_err();
        assert!(
            why.starts_with("no browser; ") && why.ends_with("is stopped again"),
            "{why}"
        );
        let (said, _) = opened(STARTED, Err("no browser"), Err("denied")).await;
        assert!(said.unwrap_err().ends_with("still runs: denied"));

        let (said, stopped) = opened(FOUND, Err("no browser"), Ok("")).await;
        assert_eq!((said, stopped), (Err("no browser".to_owned()), false));
        let (said, stopped) = opened(STARTED, Ok(()), Ok("")).await;
        assert_eq!((said, stopped), (Ok(()), false));
    }
}
