//! The pool of machines, for every app: which computers take runs of testing.nvim, whether they are awake, how many
//! places are free and what runs on them.
//!
//! Nothing of it is worked out here. The hub starts the engine's `testing machines --json` as a child and passes on the
//! fields of its one document (`testing-machines/1`); which machine is free is the engine's word, and a number it does
//! not say is missing, never guessed.
//!
//! * Read only and never a trigger: the command is fixed, a request says at most `refresh=1`. The engine wakes no
//!   machine for it. An app opens the route to a phone at [`crate::Level::Read`].
//! * The page is never held up: the command has a time limit ([`LIMIT`]), a good answer is kept for a short while
//!   ([`FRESH`]), and pages that come together wait for the same start. When the engine fails after one good answer, the
//!   page gets that answer again, marked `stale`, with the time it was read.
//! * An app without the engine does not look for it over and over: that it is missing or too old is kept for
//!   [`GONE`]. `refresh=1` looks again at once.
//! * `refresh=1` is no way around that for a page in a loop: an answer younger than [`SETTLED`] serves it too.
//! * An open page asks by itself, and every new read starts the engine and connects to each machine. So `again` tells the
//!   page to come back after [`AGAIN`], which is longer than an answer is kept: [`FRESH`] is for a reload.
//! * Only the fields of the contract are passed on, with their lengths cut: a field the engine adds (an address, a user
//!   name) never reaches a page, whatever the engine writes. A phone gets less: no
//!   repository (its name may be a private one), no commit and no capabilities, and of what runs only a kind this
//!   module knows ([`RUNS`]): the engine's words may name the repository again.
//!
//! The answer is `{ "schema": 1, "kind": "hub.pool", "status", "fetched", "stale", "again", "machines": [...] }`.
//! `status` is `ok`, `empty` (the engine is there and lists no machine: nobody set up a pool), or why there is no new
//! list: `unavailable` (no engine), `unsupported` (an engine without the command), `timeout` or `failed` (it gave no
//! document, or no machine and a complaint: its list is broken). `fetched` is when the held list was read, in seconds
//! since 1970; `again` is in seconds.
//!
//! Where the engine could not read all of the list, the answer also has `unread`: `{ "list": bool, "entries": n }`, the
//! list as a whole or that many entries of it. An engine that does not say it is an older one, not a fault. With no
//! machine beside it the status is `failed`, never `empty`.
//!
//! Beside the machines the engine is asked for the commits that wait to land (`testing ci train status --json`,
//! `testing-land-train/1`), at the same time and kept as long. They are `landings`: `{ "entries": [{ "state", "risk",
//! "repo", "sha", "since", "reason" }], "more": n, "unread": bool }`, without those that landed; `more` counts the ones
//! past [`MAX_LANDINGS`], `unread` says that the list, or a part of it, could not be read. An engine without the
//! command: no `landings`, and no word about it. A phone gets of an entry only its state, its risk and since when.
//!
//! Several apps at once each ask the engine themselves, so what they show differs by [`AGAIN`] at most. No app holds a
//! place on a machine: the lock is on the machine, and this module starts nothing there.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use appkit_core::child::{self, Environment, Leftovers, ProcError, Run, Start};
use axum::http::StatusCode;
use axum::response::Response;
use serde_json::{json, Map, Value};

use crate::{error_body, json_response, parse_query, Caller};

/// The contract of the document the engine prints.
pub const SCHEMA: &str = "testing-machines/1";

/// The contract of the list of commits that wait to land.
pub const LANDINGS_SCHEMA: &str = "testing-land-train/1";

/// How long the command may take: less than the 30 seconds a hub gives a request and the 15 s of a phone's link. The
/// engine gives each machine 3 s to connect and 8 s in all, side by side.
pub const LIMIT: Duration = Duration::from_secs(12);

/// How long an answer is good for a page that asks again (a reload, a second window, a phone).
pub const FRESH: Duration = Duration::from_secs(15);

/// When a page that stays open is to ask again, counted from the read.
pub const AGAIN: Duration = Duration::from_secs(60);

/// How young an answer is that also serves a page that asked to read again: every read connects to each machine.
pub const SETTLED: Duration = Duration::from_secs(5);

/// How long it is kept that there is no engine, or one without the command.
pub const GONE: Duration = Duration::from_secs(600);

/// The most machines, last results and capabilities that are taken over.
const MAX_MACHINES: usize = 32;
const MAX_LAST: usize = 10;
const MAX_CAPABILITIES: usize = 16;
/// The most commits that wait to land; how many more there are is said.
pub const MAX_LANDINGS: usize = 32;
/// The longest text of a field.
const MAX_TEXT: usize = 80;
/// The longest reason: a sentence.
const MAX_REASON: usize = 200;
/// The largest document: far more than a pool of a few machines writes.
const MAX_OUTPUT: usize = 1024 * 1024;

/// The variable that keeps the engine from lowering its own priority, and its word. An engine that takes `machines` for
/// a heavy run got no CPU on a full machine: 44 s and more instead of 6 s.
const KEEP_PRIORITY: (&str, &str) = ("TESTING_PRIORITY", "normal");

/// What may run on a machine, as a phone is told it: how the engine's words for it begin. `busy` is its own word for a
/// run nobody knows more of, and what a phone gets for every other one.
pub const RUNS: [&str; 6] = ["ci commit", "testing ci", "the suite", "land", "chat", BUSY];
const BUSY: &str = "busy";

/// The states of a commit on the list that this module knows; a phone gets `unknown` for every other word.
pub const LANDING_STATES: [&str; 6] = [
    "waiting", "approved", "running", "red", "conflict", "revoked",
];
/// The state of one that is through: it waits for nothing and is left out.
const LANDED: &str = "landed";

/// The program that answers: Neovim with the engine's script, or a `testing` program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PoolProgram {
    pub program: PathBuf,
    /// What stands before the words of the command (`-l <script>` for Neovim).
    pub args: Vec<OsString>,
    /// The whole environment of the child; nothing of the hub's own is added but the priority.
    pub env: Vec<(OsString, OsString)>,
}

/// How an app finds the engine. It is asked again after [`GONE`] and by `refresh=1`, on a thread that may block.
pub type FindEngine = Arc<dyn Fn() -> Option<PoolProgram> + Send + Sync>;

/// Why there is no new list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// The app found no engine.
    Unavailable,
    /// The engine does not know `testing machines`: it is older than the command.
    Unsupported,
    /// The time of [`LIMIT`] was up.
    Timeout,
    /// The engine could not be started or gave no document.
    Failed,
}

impl Problem {
    /// The word the page gets in `status`.
    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Unsupported => "unsupported",
            Self::Timeout => "timeout",
            Self::Failed => "failed",
        }
    }

    /// Whether only somebody who sets something up changes it.
    fn lasts(self) -> bool {
        matches!(self, Self::Unavailable | Self::Unsupported)
    }
}

/// How long the parts of an answer are kept. [`Default`] is what an app takes; tests take less.
#[derive(Debug, Clone, Copy)]
pub struct PoolTimes {
    pub limit: Duration,
    pub fresh: Duration,
    pub settled: Duration,
    pub again: Duration,
    pub gone: Duration,
}

impl Default for PoolTimes {
    fn default() -> Self {
        Self {
            limit: LIMIT,
            fresh: FRESH,
            settled: SETTLED,
            again: AGAIN,
            gone: GONE,
        }
    }
}

/// What the engine could not read of the list of machines.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Unread {
    /// The list as a whole.
    list: bool,
    /// How many of its entries were left out.
    entries: u64,
}

/// The document of the engine, cut to what is passed on.
#[derive(Debug, PartialEq)]
struct Listed {
    machines: Vec<Value>,
    unread: Option<Unread>,
    /// `None`: the engine does not know the command.
    landings: Option<Landings>,
}

/// The commits that wait to land.
#[derive(Debug, Default, PartialEq)]
struct Landings {
    entries: Vec<Value>,
    more: usize,
    unread: bool,
}

/// How one start of the engine ended.
type Answered = Result<child::Output, Problem>;

/// A list that was read, and when.
#[derive(Debug)]
struct Held {
    at: Instant,
    unix: u64,
    listed: Listed,
}

/// The last good list, and why the last start gave none (with when).
#[derive(Debug, Default)]
struct Known {
    held: Option<Held>,
    failed: Option<(Instant, Problem)>,
}

/// The ask of the machines: how the engine is found, what is known, and the one command at a time.
pub struct Pool {
    find: FindEngine,
    times: PoolTimes,
    busy: tokio::sync::Mutex<()>,
    known: Mutex<Known>,
}

impl Pool {
    #[must_use]
    pub fn new(find: FindEngine) -> Self {
        Self::with_times(find, PoolTimes::default())
    }

    #[must_use]
    pub fn with_times(find: FindEngine, times: PoolTimes) -> Self {
        Self {
            find,
            times,
            busy: tokio::sync::Mutex::new(()),
            known: Mutex::new(Known::default()),
        }
    }

    fn known(&self) -> std::sync::MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn kept_for(&self, problem: Problem) -> Duration {
        if problem.lasts() {
            self.times.gone
        } else {
            self.times.fresh
        }
    }

    /// When a page is to ask again after a read that ended so: never before the answer is no longer kept.
    fn again_after(&self, problem: Option<Problem>) -> Duration {
        let kept = problem.map_or(self.times.fresh, |p| self.kept_for(p));
        kept.max(self.times.again)
    }

    /// The document of the last start when it is still good: read at `since` or later where that is said, else for as
    /// long as it is kept.
    fn answer_known(&self, since: Option<Instant>) -> Option<Value> {
        let known = self.known();
        // the newer of the two is what the last start said
        let failed = known
            .failed
            .filter(|(at, _)| known.held.as_ref().is_none_or(|h| h.at <= *at));
        let (at, kept, problem) = match (failed, &known.held) {
            (Some((at, problem)), _) => (at, self.kept_for(problem), Some(problem)),
            (None, Some(held)) => (held.at, self.times.fresh, None),
            (None, None) => return None,
        };
        let age = at.elapsed();
        let good = since.map_or(age < kept, |since| at >= since);
        let again = self.again_after(problem).saturating_sub(age);
        good.then(|| document(known.held.as_ref(), problem, again))
    }

    /// The answer for a page: what is known while it is good, else a new read. `refresh` starts one unless the last is
    /// younger than [`SETTLED`], or another page's read ended while this one waited for its turn.
    pub async fn answer(&self, refresh: bool) -> Value {
        if !refresh && let Some(answer) = self.answer_known(None) {
            return answer;
        }
        // One command at a time: a page that comes while it runs waits for the same one.
        let came = Instant::now();
        let since = came.checked_sub(self.times.settled).unwrap_or(came);
        let _one = self.busy.lock().await;
        if let Some(answer) = self.answer_known(refresh.then_some(since)) {
            return answer;
        }
        let read = self.read().await;
        let now = Instant::now();
        let mut known = self.known();
        match read {
            Ok(listed) => {
                known.held = Some(Held {
                    at: now,
                    unix: SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map_or(0, |d| d.as_secs()),
                    listed,
                });
                known.failed = None;
                document(known.held.as_ref(), None, self.again_after(None))
            }
            Err(problem) => {
                known.failed = Some((now, problem));
                document(
                    known.held.as_ref(),
                    Some(problem),
                    self.again_after(Some(problem)),
                )
            }
        }
    }

    async fn read(&self) -> Result<Listed, Problem> {
        let find = Arc::clone(&self.find);
        let program = tokio::task::spawn_blocking(move || find())
            .await
            .map_err(|_| Problem::Failed)?
            .ok_or(Problem::Unavailable)?;
        let (name, word) = KEEP_PRIORITY;
        let env: Vec<(OsString, OsString)> = program
            .env
            .into_iter()
            .filter(|(n, _)| !n.eq_ignore_ascii_case(name))
            .chain(std::iter::once((name.into(), word.into())))
            .collect();
        let Some(folder) = work_folder(std::env::home_dir(), &program.program) else {
            eprintln!(
                "pool: the engine is not started: no home folder and no folder of the program"
            );
            return Err(Problem::Failed);
        };
        let ask = |name: &'static str, words: &'static [&'static str]| {
            let start = Start::as_given(name, &program.program)
                .args(&program.args)
                .args(words)
                .env(Environment::Only(env.clone()))
                .cwd(folder.clone());
            run_engine(start, self.times.limit)
        };
        let (out, landings) = tokio::join!(
            ask("pool machines", &["machines", "--json"]),
            ask("pool landings", &["ci", "train", "status", "--json"]),
        );
        let out = out?;
        let said = complaint(&out.stderr);
        let mut parsed = parse(&out.stdout, out.code);
        // An older engine says of a list it cannot read only no machine and exit 0; why stands on stderr. Nobody set up a
        // pool is the same without a word there.
        if parsed
            .as_ref()
            .is_ok_and(|l| l.machines.is_empty() && l.unread.is_none())
            && !said.is_empty()
        {
            parsed = Err(Problem::Failed);
        }
        if parsed == Err(Problem::Failed) {
            // for the log of the hub, never for a page
            eprintln!(
                "pool: the engine gave no list (exit {:?}): {said}",
                out.code
            );
        }
        parsed.map(|listed| Listed {
            landings: landings_of(landings),
            ..listed
        })
    }

    /// The route of an app, `GET <its path>[?refresh=1]`. Always `200` with a document; why there is no list is in its
    /// `status`, so that the page says it in a sentence. A query of another form is `400`. A request the guard did not
    /// mark as the PC's gets what a phone gets.
    pub async fn respond(&self, query: Option<&str>, caller: Option<&Caller>) -> Response {
        let refresh = match parse_query(query, &["refresh"]) {
            Ok(q) => match q.get("refresh").map(String::as_str) {
                None => false,
                Some("1") => true,
                Some(_) => return error_body(StatusCode::BAD_REQUEST, "bad_query", "refresh is 1"),
            },
            Err(why) => return error_body(StatusCode::BAD_REQUEST, "bad_query", why),
        };
        let mut answer = self.answer(refresh).await;
        if caller != Some(&Caller::Pc) {
            cut_for_device(&mut answer);
        }
        json_response(StatusCode::OK, answer.to_string(), None)
    }
}

async fn run_engine(start: Start, limit: Duration) -> Answered {
    child::run(Run {
        start,
        stdin: Vec::new(),
        timeout: limit,
        max_stdout: MAX_OUTPUT,
        max_stderr: MAX_OUTPUT,
        leftovers: Leftovers::End,
    })
    .await
    .map_err(|error| match error {
        ProcError::Timeout(_) => Problem::Timeout,
        ProcError::Spawn(e) => {
            eprintln!("pool: the engine could not be started: {e}");
            Problem::Failed
        }
        ProcError::TooLarge { .. } | ProcError::Io(_) => Problem::Failed,
    })
}

/// The commits that wait to land; `None` where the engine does not know the command. That they could not be read never
/// takes the machines away.
fn landings_of(answered: Answered) -> Option<Landings> {
    let read = answered.and_then(|out| {
        let read = parse_landings(&out.stdout, out.code);
        if read == Err(Problem::Failed) {
            eprintln!(
                "pool: the engine gave no list of landings (exit {:?}): {}",
                out.code,
                complaint(&out.stderr)
            );
        }
        read
    });
    match read {
        Ok(landings) => Some(landings),
        Err(Problem::Unsupported) => None,
        Err(_) => Some(Landings {
            unread: true,
            ..Landings::default()
        }),
    }
}

/// Where the engine runs: the home of the person, else the folder of its program. Never the temp folder: the engine
/// starts git, wsl and ssh, Windows looks for a program in the working folder too, and in a temp folder lies what others
/// put there. Not the folder of the hub either, which may be a checkout: the command reads the list of the person and no
/// project.
fn work_folder(home: Option<PathBuf>, program: &Path) -> Option<PathBuf> {
    home.into_iter()
        .chain(program.parent().map(Path::to_path_buf))
        .find(|folder| folder.is_absolute() && folder.is_dir())
}

/// The answer for a page; `again` is when it is to ask again.
fn document(held: Option<&Held>, problem: Option<Problem>, again: Duration) -> Value {
    let listed = held.map(|h| &h.listed);
    let status = match (problem, listed) {
        (Some(problem), _) => problem.word(),
        (None, Some(l)) if l.machines.is_empty() && l.unread.is_some() => Problem::Failed.word(),
        (None, Some(l)) if l.machines.is_empty() => "empty",
        (None, _) => "ok",
    };
    let mut answer = json!({
        "schema": 1,
        "kind": "hub.pool",
        "status": status,
        "stale": problem.is_some() && held.is_some(),
        "fetched": held.map(|h| h.unix),
        // rounded up: a page that comes then never comes too early
        "again": again.as_millis().div_ceil(1000) as u64,
        "machines": listed.map(|l| l.machines.clone()).unwrap_or_default(),
    });
    if let Some(unread) = listed.and_then(|l| l.unread) {
        answer["unread"] = json!({ "list": unread.list, "entries": unread.entries });
    }
    if let Some(landings) = listed.and_then(|l| l.landings.as_ref()) {
        answer["landings"] = json!({
            "entries": landings.entries,
            "more": landings.more,
            "unread": landings.unread,
        });
    }
    answer
}

/// What the document says was not read of the list; `None` where it says nothing was, or nothing at all.
fn unread(raw: &Value) -> Option<Unread> {
    let list = raw["list"].as_bool().unwrap_or(false);
    let entries = count(&raw["entries"]).unwrap_or(0);
    (list || entries > 0).then_some(Unread { list, entries })
}

/// What a run is, without what else the engine wrote about it (`land 0123abc on origin/main (x.nvim)`).
fn kind_of_run(what: &str) -> &'static str {
    RUNS.into_iter()
        .find(|kind| {
            what.strip_prefix(kind)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
        })
        .unwrap_or(BUSY)
}

/// What a phone does not get: the repositories, the commits, and what a machine can do.
fn cut_for_device(answer: &mut Value) {
    for machine in answer["machines"].as_array_mut().into_iter().flatten() {
        let Some(machine) = machine.as_object_mut() else {
            continue;
        };
        machine.remove("capabilities");
        if let Some(current) = machine.get_mut("current").and_then(Value::as_object_mut) {
            current.remove("repo");
            current.remove("sha");
            if let Some(what) = current.get_mut("what") {
                *what = kind_of_run(what.as_str().unwrap_or_default()).into();
            }
        }
        let last = machine.get_mut("last").and_then(Value::as_array_mut);
        for row in last.into_iter().flatten().filter_map(Value::as_object_mut) {
            row.remove("repo");
            row.remove("sha");
        }
    }
    let waiting = answer
        .get_mut("landings")
        .and_then(|l| l["entries"].as_array_mut());
    for entry in waiting
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
    {
        // The reason is a sentence of the engine or of a person: it may name anything.
        entry.retain(|key, _| matches!(key.as_str(), "state" | "risk" | "since"));
        if let Some(state) = entry.get_mut("state")
            && !LANDING_STATES.contains(&state.as_str().unwrap_or_default())
        {
            *state = "unknown".into();
        }
    }
}

/// The first line of what the engine complained about, for the log: short, and without its paths, which name the
/// account of the person.
fn complaint(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    // From the first word of a path to the last: a name in it may have spaces.
    let mut words: Vec<&str> = line.split_whitespace().collect();
    let of_path = |w: &&str| w.contains(['/', '\\']);
    if let (Some(from), Some(to)) = (
        words.iter().position(of_path),
        words.iter().rposition(of_path),
    ) {
        words.splice(from..=to, ["<path>"]);
    }
    let line = words.join(" ");
    line.chars().filter(|c| !c.is_control()).take(200).collect()
}

/// The document in what a command printed: the whole text, or its last line. `Unsupported` is only the wrong use of an
/// engine that does not know the command: exit 2 (its usage on stderr) and nothing on stdout. Any other end without a
/// document of `schema` (a Lua error, a broken list of machines) is `Failed`.
fn printed(out: &[u8], code: Option<i32>, schema: &str) -> Result<Value, Problem> {
    let text = std::str::from_utf8(out).map_err(|_| Problem::Failed)?;
    let doc = serde_json::from_str::<Value>(text.trim()).or_else(|_| {
        let line = text.lines().rev().find(|l| !l.trim().is_empty());
        serde_json::from_str::<Value>(line.unwrap_or_default())
    });
    let Ok(doc) = doc else {
        return Err(if code == Some(2) && text.trim().is_empty() {
            Problem::Unsupported
        } else {
            Problem::Failed
        });
    };
    if doc["schema"] != schema {
        return Err(Problem::Failed);
    }
    Ok(doc)
}

/// The commits that wait to land, in the order of the engine.
fn parse_landings(out: &[u8], code: Option<i32>) -> Result<Landings, Problem> {
    let doc = printed(out, code, LANDINGS_SCHEMA)?;
    let list = doc["entries"].as_array().ok_or(Problem::Failed)?;
    let mut entries: Vec<Value> = list.iter().filter_map(landing).collect();
    let more = entries.len().saturating_sub(MAX_LANDINGS);
    entries.truncate(MAX_LANDINGS);
    Ok(Landings {
        entries,
        more,
        unread: doc["problems"].as_array().is_some_and(|p| !p.is_empty()),
    })
}

/// One commit with the fields that are passed on; `None` for one that landed and for what has no state.
fn landing(raw: &Value) -> Option<Value> {
    let state = text(&raw["state"]).filter(|s| s != LANDED)?;
    let mut out = Map::new();
    out.insert("state".to_owned(), state.into());
    if let Some(risk) = raw["risk"]
        .as_str()
        .filter(|r| matches!(*r, "low" | "normal" | "high"))
    {
        out.insert("risk".to_owned(), risk.into());
    }
    let texts = [
        ("repo", text(&raw["repo"])),
        ("sha", text(&raw["commit"])),
        ("since", text(&raw["added"]["at"])),
        ("reason", text_up_to(&raw["reason"], MAX_REASON)),
    ];
    for (key, value) in texts {
        if let Some(value) = value {
            out.insert(key.to_owned(), value.into());
        }
    }
    Some(Value::Object(out))
}

/// The machines in what the command printed ([`printed`]).
fn parse(out: &[u8], code: Option<i32>) -> Result<Listed, Problem> {
    let doc = printed(out, code, SCHEMA)?;
    let list = doc["machines"].as_array().ok_or(Problem::Failed)?;
    // An id names a machine once: a second one of the same (also after the cut to MAX_TEXT) is left out.
    let mut seen = std::collections::HashSet::new();
    let machines = list
        .iter()
        .take(MAX_MACHINES)
        .filter_map(machine)
        .filter(|m| {
            m["id"]
                .as_str()
                .is_some_and(|id| seen.insert(id.to_owned()))
        })
        .collect();
    Ok(Listed {
        machines,
        unread: unread(&doc["unread"]),
        landings: None,
    })
}

/// A text of the contract: one line, printable, cut. `None` for what is no text or is empty.
fn text(value: &Value) -> Option<String> {
    text_up_to(value, MAX_TEXT)
}

fn text_up_to(value: &Value, longest: usize) -> Option<String> {
    let clean: String = value
        .as_str()?
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(longest)
        .collect();
    let clean = clean.trim();
    (!clean.is_empty()).then(|| clean.to_owned())
}

/// A whole number that is not negative.
fn count(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        // `12.0` of a writer that has only floats; nothing else is a count
        value
            .as_f64()
            .filter(|f| f.is_finite() && *f >= 0.0 && f.fract() == 0.0 && *f < 1e12)
            .map(|f| f as u64)
    })
}

/// The fields of `raw` that are texts and those that are counts; `None` when nothing is left.
fn part(raw: &Value, texts: &[&str], counts: &[&str]) -> Option<Value> {
    let mut out = Map::new();
    for key in texts {
        if let Some(v) = text(&raw[*key]) {
            out.insert((*key).to_owned(), v.into());
        }
    }
    for key in counts {
        if let Some(v) = count(&raw[*key]) {
            out.insert((*key).to_owned(), v.into());
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

/// One machine with the fields of the contract and no other. A machine without an id is none. A `state` the page does
/// not know is `unknown`.
fn machine(raw: &Value) -> Option<Value> {
    let id = text(&raw["id"])?;
    let mut out = Map::new();
    if let Some(Value::Object(plain)) =
        part(raw, &["checked"], &["slots", "busy", "free", "waiting"])
    {
        out.extend(plain);
    }
    let label = text(&raw["label"]).unwrap_or_else(|| id.clone());
    out.insert("label".to_owned(), label.into());
    out.insert("id".to_owned(), id.into());
    if let Some(kind) = raw["kind"]
        .as_str()
        .filter(|k| matches!(*k, "local" | "wsl" | "ssh"))
    {
        out.insert("kind".to_owned(), kind.into());
    }
    let state = raw["state"]
        .as_str()
        .filter(|s| matches!(*s, "online" | "asleep" | "offline"));
    out.insert("state".to_owned(), state.unwrap_or("unknown").into());
    if let Some(wake) = raw["wake"].as_bool() {
        out.insert("wake".to_owned(), wake.into());
    }
    let words = raw["capabilities"].as_array().into_iter().flatten();
    let words: Vec<Value> = words
        .filter_map(text)
        .take(MAX_CAPABILITIES)
        .map(Value::from)
        .collect();
    out.insert("capabilities".to_owned(), Value::Array(words));
    if let Some(mut load) = part(&raw["load"], &[], &["cpu_percent", "mem_free_mb"]) {
        if let Some(cpu) = load["cpu_percent"].as_u64() {
            load["cpu_percent"] = cpu.min(100).into();
        }
        out.insert("load".to_owned(), load);
    }
    if let Some(current) = part(&raw["current"], &["what", "repo", "sha", "since"], &[]) {
        out.insert("current".to_owned(), current);
    }
    if let Some(list) = raw["last"].as_array() {
        let rows = list.iter().take(MAX_LAST).filter_map(|r| {
            text(&r["verdict"])?;
            part(r, &["verdict", "repo", "sha", "at"], &["duration_s"])
        });
        out.insert("last".to_owned(), rows.collect());
    }
    if let Some(stats) = part(&raw["stats"], &[], &["runs_7d", "busy_s_7d", "green_7d"]) {
        out.insert("stats".to_owned(), stats);
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(text: &str) -> Result<Vec<Value>, Problem> {
        parse(text.as_bytes(), Some(0)).map(|listed| listed.machines)
    }

    #[test]
    fn the_engine_runs_at_home_or_beside_its_program_and_nowhere_else() {
        let dir = appkit_scratch::Scratch::new("pool-folder");
        let (home, bin) = (dir.join("home"), dir.join("bin"));
        for folder in [&home, &bin] {
            std::fs::create_dir(folder).unwrap();
        }
        let program = bin.join("engine");
        assert_eq!(work_folder(Some(home.clone()), &program), Some(home));
        for no_home in [None, Some(dir.join("gone")), Some(PathBuf::from("."))] {
            assert_eq!(work_folder(no_home, &program), Some(bin.clone()));
        }
        for program in [Path::new("engine"), &dir.join("gone").join("engine")] {
            assert_eq!(work_folder(None, program), None, "{}", program.display());
        }
    }

    #[test]
    fn only_the_fields_of_the_contract_are_passed_on() {
        let list = doc(
            r#"{"schema":"testing-machines/1","host":"secret","machines":[{"id":"box1","label":"Old box","kind":"ssh",
            "state":"online","addr":"192.0.2.10","user":"tester","mac":"02:00:00:00:00:01","capabilities":["linux","rust"],
            "slots":2,"busy":1,"free":1,"waiting":3,"wake":true,"load":{"cpu_percent":12,"mem_free_mb":4100,"name":"secret"},
            "current":{"what":"ci commit","repo":"x.nvim","sha":"0123abcd","since":"2026-12-23T18:58:00Z","cmd":"secret"},
            "last":[{"repo":"x.nvim","sha":"0123abcd","verdict":"CLEAN","at":"t","duration_s":164,"path":"/home/secret"},{"repo":"y"}],
            "stats":{"runs_7d":12,"busy_s_7d":4200,"green_7d":11,"token":"secret"}}]}"#,
        )
        .expect("a list");
        assert_eq!(
            list,
            [
                json!({"id":"box1","label":"Old box","kind":"ssh","state":"online","capabilities":["linux","rust"],
                "slots":2,"busy":1,"free":1,"waiting":3,"wake":true,"load":{"cpu_percent":12,"mem_free_mb":4100},
                "current":{"what":"ci commit","repo":"x.nvim","sha":"0123abcd","since":"2026-12-23T18:58:00Z"},
                "last":[{"repo":"x.nvim","sha":"0123abcd","verdict":"CLEAN","at":"t","duration_s":164}],
                "stats":{"runs_7d":12,"busy_s_7d":4200,"green_7d":11}})
            ]
        );
    }

    /// The example the page and a phone app are tested with is an answer of this module: every machine of it comes out
    /// as it stands.
    #[test]
    fn the_example_of_the_page_is_an_answer_of_this_module() {
        let golden: Value =
            serde_json::from_str(include_str!("../../../ui-kit/src/pool.golden.json"))
                .expect("the example is JSON");
        let engine = json!({ "schema": SCHEMA, "machines": golden["machines"] });
        let mut listed = parse(engine.to_string().as_bytes(), Some(0)).expect("a list");
        let entries = golden["landings"]["entries"].as_array().expect("landings");
        let train = json!({ "schema": LANDINGS_SCHEMA, "problems": [], "entries": entries.iter().map(|e| {
            let mut e = e.clone();
            e["commit"] = e["sha"].take();
            e["added"] = json!({ "at": e["since"].take(), "by": "secret" });
            e
        }).collect::<Vec<_>>() });
        listed.landings =
            Some(parse_landings(train.to_string().as_bytes(), Some(0)).expect("landings"));
        let held = Held {
            at: Instant::now(),
            unix: golden["fetched"].as_u64().expect("a time"),
            listed,
        };
        assert_eq!(document(Some(&held), None, AGAIN), golden);
    }

    #[test]
    fn what_the_engine_does_not_say_stays_missing_and_is_never_worked_out() {
        let list = doc(
            r#"{"schema":"testing-machines/1","machines":[{"id":"a","state":"hibernating"},
            {"id":"b","state":"online","slots":1,"free":null},{"label":"no id"}]}"#,
        )
        .expect("a list");
        assert_eq!(list.len(), 2, "a machine without an id is none");
        assert_eq!(list[0]["state"], "unknown");
        assert_eq!(list[0]["label"], "a");
        for part in ["free", "busy", "load", "current", "last", "stats", "kind"] {
            assert!(list[1].get(part).is_none(), "{part}");
        }
    }

    #[test]
    fn texts_are_cut_and_numbers_are_sane() {
        let long = "x".repeat(500);
        let list = doc(&format!(
            r#"{{"schema":"testing-machines/1","machines":[{{"id":"{long}","label":"a\u001b[31m\nb","free":-1,
            "slots":2.0,"load":{{"cpu_percent":900,"mem_free_mb":-5}},"stats":{{"runs_7d":"many"}}}}]}}"#
        ))
        .expect("a list");
        assert_eq!(list[0]["id"].as_str().map(str::len), Some(MAX_TEXT));
        assert_eq!(list[0]["label"], "a [31m b");
        assert_eq!(list[0]["slots"], 2);
        assert_eq!(list[0]["load"], json!({ "cpu_percent": 100 }));
        assert!(list[0].get("free").is_none());
        assert!(list[0].get("stats").is_none());
    }

    #[test]
    fn only_the_wrong_use_of_an_old_engine_is_unsupported_everything_else_is_failed() {
        assert_eq!(parse(b"", Some(2)), Err(Problem::Unsupported));
        for (out, code) in [
            (&b""[..], Some(1)),
            (b"", None),
            (b"", Some(0)),
            (b"E5113: Lua chunk: boom\n", Some(2)),
            (b"\xff", Some(0)),
            (br#"{"schema":"testing-export/1","machines":[]}"#, Some(0)),
            (br#"{"schema":"testing-machines/1"}"#, Some(0)),
        ] {
            assert_eq!(parse(out, code), Err(Problem::Failed), "{out:?} {code:?}");
        }
        // a line before the document (a warning of the engine) does no harm
        assert_eq!(
            doc("a note\n{\"schema\":\"testing-machines/1\",\"machines\":[]}\n"),
            Ok(vec![])
        );
    }

    #[test]
    fn of_a_commit_that_waits_only_the_fields_of_the_contract_are_passed_on() {
        let long = "y".repeat(500);
        let train = format!(
            r#"{{"schema":"testing-land-train/1","orchestrator_named":true,"problems":["secret"],"entries":[
            {{"id":"x.nvim-0123","repo":"x.nvim","branch":"main","commit":"0123abcd","risk":"high","state":"waiting",
              "reason":"{long}","added":{{"at":"2026-12-25T10:00:00Z","by":"secret"}},"note":"secret","agent":"secret",
              "approvals":[{{"by":"secret","at":"t","orchestrator":true}}]}},
            {{"repo":"y.nvim","state":"landed"}},{{"repo":"z.nvim"}},{{"state":"parked","risk":"odd"}}]}}"#
        );
        // A list with a problem ends with exit 3 and is a document all the same.
        let read = parse_landings(train.as_bytes(), Some(3)).expect("a list");
        assert_eq!(
            read.entries,
            [
                json!({ "state": "waiting", "risk": "high", "repo": "x.nvim", "sha": "0123abcd",
                    "since": "2026-12-25T10:00:00Z", "reason": "y".repeat(MAX_REASON) }),
                json!({ "state": "parked" })
            ]
        );
        assert_eq!((read.more, read.unread), (0, true));
    }

    #[test]
    fn how_many_commits_wait_past_the_most_that_are_passed_on_is_said() {
        let entries = vec![json!({ "state": "waiting" }); MAX_LANDINGS + 3];
        let train = json!({ "schema": LANDINGS_SCHEMA, "entries": entries, "problems": [] });
        let read = parse_landings(train.to_string().as_bytes(), Some(0)).expect("a list");
        assert_eq!((read.entries.len(), read.more), (MAX_LANDINGS, 3));
        assert!(!read.unread);
    }

    #[test]
    fn what_was_not_read_of_the_list_is_passed_on_as_two_words_of_the_contract() {
        let said = |unread: &str| {
            let text = format!(r#"{{"schema":"testing-machines/1","machines":[]{unread}}}"#);
            parse(text.as_bytes(), Some(0)).expect("a list").unread
        };
        let one = |list, entries| Some(Unread { list, entries });
        assert_eq!(
            said(r#","unread":{"list":true,"path":"secret"}"#),
            one(true, 0)
        );
        assert_eq!(
            said(r#","unread":{"list":false,"entries":2}"#),
            one(false, 2)
        );
        // an older engine, one with nothing to say, and words that are none
        for nothing in [
            "",
            r#","unread":{"list":false,"entries":0}"#,
            r#","unread":{"list":"yes","entries":-1}"#,
            r#","unread":7"#,
        ] {
            assert_eq!(said(nothing), None, "{nothing}");
        }
    }

    #[test]
    fn the_line_for_the_log_names_no_path() {
        assert_eq!(
            complaint(b"\n testing machines: C:\\Users\\tester\\m.lua: C:/Users/tester/m.lua:3: '}' expected\nmore"),
            "testing machines: <path> '}' expected"
        );
        assert_eq!(
            complaint(b"cannot open C:/Users/Anna Maria Berg/m.lua (denied)"),
            "cannot open <path> (denied)"
        );
        assert_eq!(complaint(b" \n\n"), "");
        assert_eq!(complaint("x".repeat(900).as_bytes()).len(), 200);
    }

    #[test]
    fn an_id_names_a_machine_once_also_after_the_cut() {
        let long = "x".repeat(MAX_TEXT);
        let list = doc(&format!(
            r#"{{"schema":"testing-machines/1","machines":[{{"id":"a"}},{{"id":"a","state":"online"}},{{"id":"{long}a"}},{{"id":"{long}b"}}]}}"#
        ))
        .expect("a list");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["state"], "unknown", "the first of an id stays");
    }

    #[test]
    fn a_phone_gets_no_repository_no_commit_and_no_capability() {
        let mut answer = json!({ "machines": [{ "id": "a", "label": "A", "free": 1, "capabilities": ["linux"],
            "current": { "what": "ci commit", "repo": "x.nvim", "sha": "0123", "since": "s" },
            "last": [{ "verdict": "CLEAN", "repo": "x.nvim", "sha": "0123", "at": "t", "duration_s": 3 }] }] });
        cut_for_device(&mut answer);
        assert_eq!(
            answer,
            json!({ "machines": [{ "id": "a", "label": "A", "free": 1,
                "current": { "what": "ci commit", "since": "s" },
                "last": [{ "verdict": "CLEAN", "at": "t", "duration_s": 3 }] }] })
        );
    }

    #[test]
    fn a_phone_gets_of_a_commit_that_waits_no_name_and_no_sentence() {
        let mut answer = json!({ "machines": [], "landings": { "more": 1, "unread": false, "entries": [
            { "state": "red", "risk": "high", "repo": "x.nvim", "sha": "0123", "since": "s", "reason": "x.nvim is red" },
            { "state": "held by x.nvim" }] } });
        cut_for_device(&mut answer);
        assert_eq!(
            answer["landings"],
            json!({ "more": 1, "unread": false, "entries": [
                { "state": "red", "risk": "high", "since": "s" }, { "state": "unknown" }] })
        );
    }

    #[test]
    fn the_words_for_a_run_tell_a_phone_no_repository_either() {
        for (what, kind) in [
            ("land 0123abc on origin/main (x.nvim)", "land"),
            ("ci commit 0123abc in x.nvim", "ci commit"),
            ("testing ci full of x.nvim", "testing ci"),
            ("the suite of x.nvim", "the suite"),
            ("chat", "chat"),
            ("busy", "busy"),
            ("landscape.nvim", "busy"),
            ("build x.nvim", "busy"),
            ("", "busy"),
        ] {
            let mut answer = json!({ "machines": [{ "current": { "what": what } }] });
            cut_for_device(&mut answer);
            assert_eq!(answer["machines"][0]["current"]["what"], kind, "{what}");
        }
    }
}
