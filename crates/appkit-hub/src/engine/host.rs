//! The persistent engine process (concept 3.5, stage P8): one
//! `nvim -l scripts/tasks-host.lua` that answers many questions over a line
//! protocol, instead of one process per question.
//!
//! The protocol (see `docs/CONTRACT.md` of tasks.nvim): the host says
//! `ready\t1`; a question is `<id>\t<method>\t<params>\n`, its answer
//! `<id>\t<document>\n`. One question is in flight (the caller holds the
//! gate of the engine). The host ends when its stdin ends, so a hub that
//! dies leaves no process behind; `kill_on_drop` covers the normal end.
//!
//! What this module decides, and what it leaves to the caller:
//!
//! * a host that cannot start, or does not say `ready`, is [`Failure::Unavailable`]:
//!   nothing was sent, the caller asks the one-process-per-call way;
//! * a host that ends or breaks after the question was written is
//!   [`Failure::Died`]: the caller may ask again for a read, never for a
//!   write (it may have been carried out);
//! * a question that does not come back in time is answered with
//!   [`Failure::Timeout`], but the host is kept with what it has read (a
//!   first scan that waits for the disk is not thrown away): its late answer
//!   is read in the background, known by its id and thrown away; the next
//!   question waits behind it within its own time ([`Failure::Overdue`] when
//!   that is not enough). Only when no answer comes within
//!   [`HostSpec::overdue_limit`] of the question is the host ended;
//! * a host that fails again and again is not tried for a while;
//! * a host keeps the engine's Lua code it loaded: when the files of the
//!   engine (or of lib.nvim) change on disk, as after a `git pull`, the host
//!   is replaced before the next question, so the hub never runs half old
//!   and half new code.

use std::collections::hash_map::DefaultHasher;
use std::ffi::OsString;
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use tokio::sync::{watch, Mutex as AsyncMutex, OwnedMutexGuard};

use appkit_core::child::{self, Environment, Owned, Start};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStderr, ChildStdin, ChildStdout};

/// The protocol version this hub speaks (the number after `ready`).
const PROTOCOL: &str = "1";
/// How long a host may take to say `ready`.
const READY_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a host that closed its output before `ready` may take to finish its error output.
const LAST_WORDS: Duration = Duration::from_secs(1);
/// Failures in a row after which the host is left alone for a while.
const MAX_FAILURES: u32 = 3;
/// How long it is left alone.
const COOLDOWN: Duration = Duration::from_secs(300);
/// How much of the host's error output is kept for a message.
const STDERR_KEEP: usize = 2048;
/// How long the answer to a question that ran past its time is waited for before the host is
/// ended after all (from the question on).
pub const OVERDUE_LIMIT: Duration = Duration::from_secs(15 * 60);

/// What to start.
#[derive(Debug, Clone)]
pub struct HostSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: Option<PathBuf>,
    /// The longest answer line that is accepted.
    pub max_reply_bytes: usize,
    /// Folders whose `.lua` files are the engine's code (the engine and
    /// lib.nvim). A change in them replaces the host. Empty: not watched.
    pub watch: Vec<PathBuf>,
    /// How often those folders are looked at.
    pub recheck: Duration,
    /// How long, from the question on, the late answer of a question that ran past its time is
    /// waited for before the host is ended ([`OVERDUE_LIMIT`]).
    pub overdue_limit: Duration,
}

/// The most files that are looked at when the engine's code is fingerprinted.
const MAX_WATCHED_FILES: usize = 5000;

/// Resolves when the caller of a question gave up on it (`CliEngine`: a read nobody waits for any
/// more). Before the question is written (the wait for the host, its start) it ends the question
/// with [`Failure::GaveUp`], nothing sent; after, the late answer is thrown away as one past its
/// time. A question that may not be given up passes one that never resolves.
pub type GaveUp = Pin<Box<dyn Future<Output = ()> + Send>>;

/// Has the caller given up by now? Polls once and does not wait. A `true` ends the question: the
/// future has resolved and is not polled again.
fn given_up(gave_up: &mut GaveUp) -> bool {
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    gave_up.as_mut().poll(&mut cx).is_ready()
}

/// Why a question did not get its answer from the host.
#[derive(Debug)]
pub enum Failure {
    /// The host is not there (not started, no `ready`, or left alone after
    /// failures). Nothing was sent.
    Unavailable(String),
    /// The question may have reached the host, and the host ended or sent
    /// something that is no answer.
    Died(String),
    /// No answer within the time. The host is kept and its late answer is thrown away when it
    /// comes (or the host is ended at [`HostSpec::overdue_limit`]).
    Timeout,
    /// An earlier question that ran past its time still holds the host, longer than this
    /// question may wait. Nothing was sent.
    Overdue,
    /// The answer line is larger than the limit; the host was killed.
    TooLarge,
    /// The caller gave up before the question was written (while it waited for the host, or for its
    /// start). Nothing was sent.
    GaveUp,
}

struct Running {
    /// The host; what it started ends with it, and both end with the hub (`appkit_core::child`).
    child: Owned,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    /// The end of what the host wrote to stderr.
    stderr: Arc<StdMutex<String>>,
    /// What was read of an answer line so far: a reader that gives up in the middle of a long line
    /// (the time of the question ran out) leaves it here for `drain`, which reads on.
    partial: Vec<u8>,
}

#[derive(Default)]
struct State {
    running: Option<Running>,
    failures: u32,
    left_alone_until: Option<Instant>,
    /// What the engine's files looked like when the running host started.
    fingerprint: u64,
    /// When they were last looked at.
    checked: Option<Instant>,
}

/// The host of one engine. Calls are serialised by the caller; the lock here
/// only keeps the state accurate.
pub struct Host {
    spec: HostSpec,
    /// Shared with the task that reads a late answer (`drain`), which holds it until then.
    state: Arc<AsyncMutex<State>>,
    /// Raised by `stop`, and dropped with the host: the late answer is not waited for any more and
    /// the host is ended.
    abort: watch::Sender<u64>,
}

impl Host {
    #[must_use]
    pub fn new(spec: HostSpec) -> Self {
        Self {
            spec,
            state: Arc::new(AsyncMutex::new(State::default())),
            abort: watch::Sender::new(0),
        }
    }

    /// Wait that long for a late answer before the host is ended (in place of [`OVERDUE_LIMIT`]).
    pub fn set_overdue_limit(&mut self, limit: Duration) {
        self.spec.overdue_limit = limit;
    }

    /// Ask one question. `params` is the JSON text of the request, or empty.
    ///
    /// # Errors
    ///
    /// [`Failure`] when the host did not answer; the caller decides what that
    /// means for the question.
    pub async fn ask(
        &self,
        method: &str,
        params: &str,
        timeout: Duration,
        gave_up: &mut GaveUp,
    ) -> Result<String, Failure> {
        // The line protocol has one question per line.
        if params.contains(['\n', '\r']) || method.contains(['\t', '\n']) {
            return Err(Failure::Unavailable(
                "the request does not fit the line protocol".to_owned(),
            ));
        }
        let asked = Instant::now();
        // Taken before the wait: a `stop` from now on reaches the late answer this question may leave.
        let abort = self.abort.subscribe();
        // A question that ran past its time may still hold the host (`drain`): this one waits behind
        // it, within its own time, and only while its caller still waits. A read given up here is not
        // sent when the host comes free: its whole scan would hold the host once more.
        let mut state = tokio::select! {
            biased;
            () = gave_up.as_mut() => return Err(Failure::GaveUp),
            locked = tokio::time::timeout(timeout, Arc::clone(&self.state).lock_owned()) => {
                let Ok(state) = locked else {
                    return Err(Failure::Overdue);
                };
                state
            }
        };
        let timeout = timeout.saturating_sub(asked.elapsed());
        if timeout.is_zero() {
            return Err(Failure::Overdue);
        }
        if state
            .left_alone_until
            .is_some_and(|until| Instant::now() < until)
        {
            return Err(Failure::Unavailable(
                "the host failed repeatedly and is left alone for a while".to_owned(),
            ));
        }
        // A host that ended between two questions (killed, or crashed on
        // its own) is replaced before the question is written.
        let gone = state
            .running
            .as_mut()
            .is_some_and(|r| !matches!(r.child.try_wait(), Ok(None)));
        if gone {
            state.running = None;
        }
        // The engine's files changed since the host loaded them: it would go
        // on with the old code (and mix it with modules it loads later).
        let due = state
            .checked
            .is_none_or(|at| at.elapsed() >= self.spec.recheck);
        if state.running.is_some() && !self.spec.watch.is_empty() && due {
            state.checked = Some(Instant::now());
            if self.fingerprint().await != state.fingerprint {
                eprintln!("engine host: the engine's files changed, starting it again");
                if let Some(mut old) = state.running.take() {
                    old.child.end().await;
                }
            }
        }
        if state.running.is_none() {
            // A host is not started for a caller that is gone (its start takes up to READY_TIMEOUT).
            if given_up(gave_up) {
                return Err(Failure::GaveUp);
            }
            // Taken before the start: a change while it loads is seen at the
            // next look and the host is replaced once more.
            let fingerprint = self.fingerprint().await;
            match self.start().await {
                Ok(running) => {
                    state.running = Some(running);
                    state.fingerprint = fingerprint;
                    state.checked = Some(Instant::now());
                }
                Err(why) => {
                    state.failures += 1;
                    if state.failures >= MAX_FAILURES {
                        state.left_alone_until = Some(Instant::now() + COOLDOWN);
                        state.failures = 0;
                    }
                    return Err(Failure::Unavailable(why));
                }
            }
        }
        // The last look before the question is written: from here on a give-up leaves a late answer.
        if given_up(gave_up) {
            return Err(Failure::GaveUp);
        }
        let max = self.spec.max_reply_bytes;
        let outcome = {
            let running = state.running.as_mut().expect("started above");
            exchange(running, method, params, timeout, max, gave_up).await
        };
        match outcome {
            Ok(text) => {
                state.failures = 0;
                Ok(text)
            }
            Err(Missed::Late(id)) => {
                // The engine is still at it (a first scan that waits for the disk): the host and what
                // it read are kept, the answer is thrown away when it comes.
                self.drain(state, id, asked + self.spec.overdue_limit, abort);
                Err(Failure::Timeout)
            }
            Err(Missed::Failed(mut failure)) => {
                // Whatever went wrong, the next question gets a fresh host:
                // after a timeout or a broken line this one cannot be
                // trusted to be in step.
                if let Some(mut dead) = state.running.take() {
                    let tail = dead.stderr.lock().map(|s| s.clone()).unwrap_or_default();
                    dead.child.end().await;
                    drop(dead);
                    failure = match failure {
                        Failure::Died(why) if !tail.is_empty() => {
                            Failure::Died(format!("{why}: {}", tail.trim()))
                        }
                        other => other,
                    };
                }
                // A host that dies or whose pipe breaks again and again is
                // not started for every question.
                if matches!(failure, Failure::Died(_) | Failure::Unavailable(_)) {
                    state.failures += 1;
                    if state.failures >= MAX_FAILURES {
                        state.left_alone_until = Some(Instant::now() + COOLDOWN);
                        state.failures = 0;
                    }
                }
                Err(failure)
            }
        }
    }

    /// Read the late answer to question `id` on a task of its own, which holds the host until then:
    /// the answer is thrown away and the host is in step again. No answer by `deadline`, a broken
    /// line, a `stop` or the end of the host: the process is ended.
    fn drain(
        &self,
        mut state: OwnedMutexGuard<State>,
        id: u64,
        deadline: Instant,
        mut abort: watch::Receiver<u64>,
    ) {
        let max = self.spec.max_reply_bytes;
        tokio::spawn(async move {
            let in_step = {
                let Some(running) = state.running.as_mut() else {
                    return;
                };
                tokio::select! {
                    late = tokio::time::timeout_at(
                        tokio::time::Instant::from_std(deadline),
                        read_answer(running, id, max),
                    ) => matches!(late, Ok(Ok(_))),
                    _ = abort.changed() => false,
                }
            };
            if in_step {
                return;
            }
            if let Some(mut late) = state.running.take() {
                eprintln!("engine host: no answer to question {id} in time, ending the host");
                late.child.end().await;
            }
        });
    }

    /// A number that changes when the engine's code changes.
    async fn fingerprint(&self) -> u64 {
        if self.spec.watch.is_empty() {
            return 0;
        }
        let dirs = self.spec.watch.clone();
        tokio::task::spawn_blocking(move || fingerprint_of(&dirs))
            .await
            .unwrap_or(0)
    }

    /// Whether a host process is running right now (for tests and status). A host that is busy
    /// with a question counts as running.
    pub async fn running(&self) -> bool {
        self.state
            .try_lock()
            .map_or(true, |state| state.running.is_some())
    }

    /// End the host (the next question starts another), also one whose late answer is waited for.
    pub async fn stop(&self) {
        self.abort.send_modify(|n| *n = n.wrapping_add(1));
        let mut state = self.state.lock().await;
        if let Some(mut running) = state.running.take() {
            running.child.end().await;
        }
    }

    async fn start(&self) -> Result<Running, String> {
        // The path of Neovim is the one the settings or the search gave: taken as it is.
        let mut start = Start::as_given("appkit-hub engine host", &self.spec.program)
            .args(&self.spec.args)
            .env(Environment::Only(self.spec.env.clone()));
        if let Some(cwd) = &self.spec.cwd {
            start = start.cwd(cwd);
        }
        let mut child =
            child::spawn(&start).map_err(|e| format!("could not start the host: {e}"))?;
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.take_stdin(), child.take_stdout(), child.take_stderr())
        else {
            child.end().await;
            return Err("a pipe of the host is missing".to_owned());
        };
        let kept = Arc::new(StdMutex::new(String::new()));
        let tailing = tokio::spawn(keep_tail(stderr, Arc::clone(&kept)));
        let mut running = Running {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
            stderr: kept,
            partial: Vec::new(),
        };

        let mut line = Vec::new();
        let ready = tokio::time::timeout(
            READY_TIMEOUT,
            read_line(&mut running.stdout, &mut line, 256),
        )
        .await;
        let text = String::from_utf8_lossy(&line).trim_end().to_owned();
        let said = matches!(ready, Ok(Ok(true))) && text.strip_prefix("ready\t") == Some(PROTOCOL);
        if said {
            return Ok(running);
        }
        // The host closed its output: what it says about why may still be on its way.
        if matches!(ready, Ok(Ok(_))) && text.is_empty() {
            let _ = tokio::time::timeout(LAST_WORDS, tailing).await;
        }
        let tail = running.stderr.lock().map(|s| s.clone()).unwrap_or_default();
        running.child.end().await;
        Err(match ready {
            Err(_) => "the host did not say ready in time".to_owned(),
            Ok(_) if text.is_empty() => format!("the host ended before it was ready: {tail}"),
            Ok(_) => format!("the host spoke another protocol: {text:.40}"),
        })
    }
}

/// Look at the engine's `.lua` files: names, sizes and modification times.
/// Symbolic links to folders are not followed.
fn fingerprint_of(dirs: &[PathBuf]) -> u64 {
    let mut hasher = DefaultHasher::new();
    let mut stack: Vec<PathBuf> = dirs.to_vec();
    stack.sort();
    let mut seen = 0usize;
    while let Some(dir) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut entries: Vec<_> = read.flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().is_none_or(|e| e != "lua") {
                continue;
            }
            seen += 1;
            if seen > MAX_WATCHED_FILES {
                return hasher.finish();
            }
            path.hash(&mut hasher);
            if let Ok(meta) = entry.metadata() {
                meta.len().hash(&mut hasher);
                meta.modified().ok().hash(&mut hasher);
            }
        }
    }
    hasher.finish()
}

/// Why `exchange` brought no answer.
enum Missed {
    /// The question was written whole and its answer did not come in time: it may still come.
    Late(u64),
    /// Anything else: the host cannot be trusted to be in step.
    Failed(Failure),
}

/// Write the question and read its answer.
async fn exchange(
    running: &mut Running,
    method: &str,
    params: &str,
    timeout: Duration,
    max_reply: usize,
    gave_up: &mut GaveUp,
) -> Result<String, Missed> {
    let id = running.next_id;
    running.next_id += 1;
    let line = format!("{id}\t{method}\t{params}\n");
    // A write that fails left no complete line in the pipe: the host never
    // saw the question, and the caller may ask another way. A write that
    // does not end (a host that does not read) is under the same watchdog as
    // the answer.
    let sent = tokio::time::timeout(timeout, async {
        running.stdin.write_all(line.as_bytes()).await?;
        running.stdin.flush().await
    })
    .await;
    match sent {
        // A part of the line may be in the pipe: the host is out of step.
        Err(_) => return Err(Missed::Failed(Failure::Timeout)),
        Ok(Err(e)) => {
            return Err(Missed::Failed(Failure::Unavailable(format!(
                "the host's pipe is closed: {e}"
            ))));
        }
        Ok(Ok(())) => {}
    }
    // A caller that gave up leaves the answer to come late, as one past its time does.
    tokio::select! {
        answer = tokio::time::timeout(timeout, read_answer(running, id, max_reply)) => match answer {
            Err(_) => Err(Missed::Late(id)),
            Ok(answer) => answer.map_err(Missed::Failed),
        },
        () = gave_up => Err(Missed::Late(id)),
    }
}

/// Read the answer line to question `id`. A line for another question, or none, is a host out of
/// step. Cancel safe: what was read of the line stays in `Running::partial`, so a caller that gives
/// up hands the host on to `drain`, which reads on for the same answer.
async fn read_answer(running: &mut Running, id: u64, max_reply: usize) -> Result<String, Failure> {
    let read = read_line(&mut running.stdout, &mut running.partial, max_reply + 32).await;
    let buf = std::mem::take(&mut running.partial);
    match read {
        Err(e) => Err(Failure::Died(format!("the host's pipe failed: {e}"))),
        Ok(false) if buf.len() > max_reply => Err(Failure::TooLarge),
        Ok(false) => Err(Failure::Died("the host ended without an answer".to_owned())),
        Ok(true) => {
            let text = String::from_utf8(buf)
                .map_err(|_| Failure::Died("the answer is not UTF-8".to_owned()))?;
            let text = text.trim_end_matches(['\r', '\n']);
            let Some((got, doc)) = text.split_once('\t') else {
                return Err(Failure::Died("the answer has no id".to_owned()));
            };
            if got.parse::<u64>().ok() != Some(id) {
                return Err(Failure::Died(format!(
                    "the answer is for question {got:.15}, not {id}"
                )));
            }
            if doc.len() > max_reply {
                return Err(Failure::TooLarge);
            }
            Ok(doc.to_owned())
        }
    }
}

/// Read up to a newline. `Ok(true)`: a line is in `out`. `Ok(false)`: the
/// stream ended, or the line grew past `limit` (then `out.len() > limit`).
async fn read_line(
    reader: &mut BufReader<ChildStdout>,
    out: &mut Vec<u8>,
    limit: usize,
) -> std::io::Result<bool> {
    loop {
        let chunk = reader.fill_buf().await?;
        if chunk.is_empty() {
            return Ok(false);
        }
        if let Some(at) = chunk.iter().position(|b| *b == b'\n') {
            out.extend_from_slice(&chunk[..at]);
            reader.consume(at + 1);
            return Ok(out.len() <= limit);
        }
        out.extend_from_slice(chunk);
        let n = chunk.len();
        reader.consume(n);
        if out.len() > limit {
            return Ok(false);
        }
    }
}

/// Keep the last bytes of the host's error output, so a death can say why.
async fn keep_tail(mut stderr: ChildStderr, kept: Arc<StdMutex<String>>) {
    let mut chunk = [0u8; 1024];
    loop {
        match stderr.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                let text = String::from_utf8_lossy(&chunk[..n]).into_owned();
                if let Ok(mut tail) = kept.lock() {
                    tail.push_str(&text);
                    if tail.len() > STDERR_KEEP {
                        let cut = tail.len() - STDERR_KEEP;
                        let at = (cut..=tail.len())
                            .find(|i| tail.is_char_boundary(*i))
                            .unwrap_or(tail.len());
                        tail.drain(..at);
                    }
                }
            }
        }
    }
}
