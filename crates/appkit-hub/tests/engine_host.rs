//! The persistent engine host under a question that runs past its time, against a host of the test's
//! own: this program, started by `CliEngine` as its "Neovim" with the host script of the dialect,
//! speaks the line protocol (it knows the call by that script in its arguments; its environment is
//! the engine's allow-list, so no variable of the test can tell it).
//!
//! The harness is the program's own (`harness = false`): libtest would write to stdout before the
//! host could say `ready`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use appkit_hub::engine::{
    CliEngine, CliEngineConfig, Engine, EngineDialect, EngineError, Method, MethodSpec,
};
use appkit_hub::env::Env;
use appkit_scratch::Scratch;
use serde_json::{json, Value};

const HOST_SCRIPT: &str = "fake-host.lua";
const VAULT_VAR: &str = "FAKEHOST_VAULT";
/// What a process per question leaves in the vault.
const PROCESS_MARK: &str = "a-process-ran";
/// What the host counts up in the vault while it lives.
const HEARTBEAT: &str = "heartbeat";
/// A file in the vault: the host ends before it is ready.
const REFUSE_MARK: &str = "host-does-not-start";
/// Set for the process that `a_host_that_does_not_start_is_said_why_once` starts.
const REFUSED_CHILD: &str = "FAKEHOST_REFUSED_CHILD";

static HELLO: MethodSpec = MethodSpec::bare("hello", "fake.hello");
/// A read that may take its time (`{"sleep_ms": n}`), under the limit the test gives it.
static SCAN: MethodSpec = MethodSpec::read("scan", "fake.scan");
/// A read under the engine's own limit.
static QUICK: MethodSpec = MethodSpec::read("quick", "fake.quick");

const DIALECT: EngineDialect = EngineDialect {
    schema: 1,
    schema_tag: None,
    error_kind: "fake.error",
    host_script: HOST_SCRIPT,
    vault_var: VAULT_VAR,
    extra_areas_var: "FAKEHOST_EXTRA_AREAS",
    required_capabilities: &[],
    hello: Method::new(&HELLO),
    engine_name: "the fake host",
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a.ends_with(HOST_SCRIPT)) {
        serve_as_host();
        return;
    }
    if std::env::var_os(REFUSED_CHILD).is_some() {
        ask_a_host_that_does_not_start();
        return;
    }
    if args.iter().any(|a| a == "call") {
        // One process per question: what the engine falls back to when the host is gone. The tests
        // tell it by `process`, and by the mark it leaves in the vault.
        if let Some(vault) = std::env::var_os(VAULT_VAR) {
            let _ = std::fs::write(Path::new(&vault).join(PROCESS_MARK), "");
        }
        let method = args.iter().skip_while(|a| *a != "call").nth(1).cloned();
        let kind = format!("fake.{}", method.unwrap_or_default());
        println!(
            "{}",
            json!({"schema": 1, "kind": kind, "pid": std::process::id(), "served": 0, "process": true})
        );
        return;
    }
    // `cargo test` hands its filter and switches on: a filter runs only the tests whose name holds it.
    let filter = args.iter().skip(1).find(|a| !a.starts_with('-')).cloned();
    let tests: [(&str, fn()); 6] = [
        (
            "a_host_that_does_not_start_is_said_why_once",
            a_host_that_does_not_start_is_said_why_once,
        ),
        (
            "a_late_answer_is_thrown_away_and_the_host_is_kept_warm",
            a_late_answer_is_thrown_away_and_the_host_is_kept_warm,
        ),
        (
            "the_host_is_ended_when_the_late_answer_does_not_come_within_the_overdue_limit",
            the_host_is_ended_when_the_late_answer_does_not_come_within_the_overdue_limit,
        ),
        (
            "a_call_behind_an_overdue_one_is_not_sent_when_its_own_time_runs_out",
            a_call_behind_an_overdue_one_is_not_sent_when_its_own_time_runs_out,
        ),
        (
            "a_read_given_up_while_it_runs_frees_the_engine_and_the_host_ends_with_it",
            a_read_given_up_while_it_runs_frees_the_engine_and_the_host_ends_with_it,
        ),
        (
            "a_read_given_up_while_it_waits_for_the_host_is_not_sent",
            a_read_given_up_while_it_waits_for_the_host_is_not_sent,
        ),
    ];
    for (name, test) in tests {
        if filter.as_deref().is_some_and(|f| !name.contains(f)) {
            continue;
        }
        print!("test {name} ... ");
        test();
        println!("ok");
    }
}

/// The host: `ready`, then one answer line per question, each after the `sleep_ms` it asks for. It
/// counts what it served, so a test can tell a warm host (the same process, the count goes on) from
/// a new one.
fn serve_as_host() {
    use std::io::{BufRead, Write};
    if let Some(vault) = std::env::var_os(VAULT_VAR) {
        let beat = Path::new(&vault).join(HEARTBEAT);
        std::thread::spawn(move || {
            let mut n = 0u64;
            loop {
                n += 1;
                let _ = std::fs::write(&beat, n.to_string());
                std::thread::sleep(Duration::from_millis(30));
            }
        });
    }
    if let Some(vault) = std::env::var_os(VAULT_VAR) {
        let vault = Path::new(&vault);
        if vault.join(REFUSE_MARK).exists() {
            // The output says "no" before the error output says why, as a host that ends can.
            println!();
            std::thread::sleep(Duration::from_millis(200));
            eprintln!("cannot load {}", vault.join("engine.lua").display());
            return;
        }
    }
    let mut out = std::io::stdout().lock();
    writeln!(out, "ready\t1").unwrap();
    out.flush().unwrap();
    let mut served = 0u64;
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { return };
        let mut parts = line.splitn(3, '\t');
        let (Some(id), Some(method)) = (parts.next(), parts.next()) else {
            return;
        };
        let params: Value = parts
            .next()
            .filter(|p| !p.is_empty())
            .and_then(|p| serde_json::from_str(p).ok())
            .unwrap_or(Value::Null);
        if params.get("end").is_some() {
            return;
        }
        if let Some(ms) = params.get("sleep_ms").and_then(Value::as_u64) {
            std::thread::sleep(Duration::from_millis(ms));
        }
        served += 1;
        let doc = json!({
            "schema": 1,
            "kind": format!("fake.{method}"),
            "pid": std::process::id(),
            "served": served,
            "process": false,
        });
        writeln!(out, "{id}\t{doc}").unwrap();
        out.flush().unwrap();
    }
}

/// The folder of the engine (its script and the host script beside it) and of the vault.
struct Folder {
    path: PathBuf,
    /// Held for its drop: the folder goes with it.
    _scratch: Scratch,
}

impl Folder {
    fn new(name: &str) -> Self {
        let scratch = Scratch::new(&format!("engine-host-{name}"));
        let dir = scratch.path().to_path_buf();
        std::fs::write(dir.join("tasks.lua"), "").unwrap();
        std::fs::write(dir.join(HOST_SCRIPT), "").unwrap();
        Self {
            path: dir,
            _scratch: scratch,
        }
    }
}

fn engine(dir: &Path, timeout: Duration) -> CliEngine {
    CliEngine::with_host(CliEngineConfig {
        dialect: DIALECT,
        nvim: std::env::current_exe().unwrap(),
        script: dir.join("tasks.lua"),
        vault: dir.to_path_buf(),
        lib_dir: None,
        extra_areas: Vec::new(),
        env: Env::from_process(),
        timeout,
        max_queue: 8,
        max_reply_bytes: 64 * 1024,
    })
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
}

/// The answer of the host: its process and how many questions it served.
fn served_by(reply: Result<appkit_hub::engine::Reply, EngineError>) -> (u64, u64) {
    let reply = reply.expect("an answer");
    let doc: Value = serde_json::from_str(&reply.text).unwrap();
    assert_eq!(doc["process"], false, "answered by the host: {doc}");
    (
        doc["pid"].as_u64().unwrap(),
        doc["served"].as_u64().unwrap(),
    )
}

fn sleep_ms(ms: u64) -> Value {
    json!({ "sleep_ms": ms })
}

/// A scan past its limit is answered with a timeout, but the host lives on with what it read: its
/// late answer is known by its id and thrown away, and the next question gets its own answer from
/// the same (warm) process.
fn a_late_answer_is_thrown_away_and_the_host_is_kept_warm() {
    let dir = Folder::new("late");
    runtime().block_on(async {
        let engine = engine(&dir.path, Duration::from_secs(10))
            .with_call_timeout(Method::new(&SCAN), Duration::from_millis(300));
        let (pid, served) = served_by(engine.call(Method::new(&QUICK), None).await);
        assert_eq!(served, 1);

        let late = engine.call(Method::new(&SCAN), Some(&sleep_ms(1000))).await;
        assert!(matches!(late, Err(EngineError::Timeout)), "{late:?}");
        assert!(engine.host_running().await, "the host is kept");

        // Waits behind the late answer, then gets its own (not the late one: that was question 2).
        let next = engine.call(Method::new(&QUICK), None).await;
        let doc: Value = serde_json::from_str(&next.as_ref().unwrap().text).unwrap();
        assert_eq!(doc["kind"], "fake.quick");
        assert_eq!(served_by(next), (pid, 3), "the same process, warm");
    });
}

/// No answer within the overdue limit (from the question on): the host is ended after all, and the
/// next question starts another.
fn the_host_is_ended_when_the_late_answer_does_not_come_within_the_overdue_limit() {
    let dir = Folder::new("overdue");
    runtime().block_on(async {
        let engine = engine(&dir.path, Duration::from_secs(10))
            .with_call_timeout(Method::new(&SCAN), Duration::from_millis(200))
            .with_overdue_limit(Duration::from_millis(3000));
        let (pid, _) = served_by(engine.call(Method::new(&QUICK), None).await);

        let asked = Instant::now();
        let late = engine
            .call(Method::new(&SCAN), Some(&sleep_ms(30_000)))
            .await;
        assert!(matches!(late, Err(EngineError::Timeout)), "{late:?}");
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(
            engine.host_running().await,
            "kept while the late answer may come"
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        while engine.host_running().await {
            assert!(Instant::now() < deadline, "the host was never ended");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(
            asked.elapsed() >= Duration::from_millis(2900),
            "not before the limit: {:?}",
            asked.elapsed()
        );
        let (again, served) = served_by(engine.call(Method::new(&QUICK), None).await);
        assert_ne!(again, pid, "a new host");
        assert_eq!(served, 1);
    });
}

/// A question behind an overdue one waits within its own limit; when that runs out first it is a
/// timeout and was never sent (the host does not answer it later), and no process runs beside the
/// host.
fn a_call_behind_an_overdue_one_is_not_sent_when_its_own_time_runs_out() {
    let dir = Folder::new("behind");
    runtime().block_on(async {
        let engine = Arc::new(
            engine(&dir.path, Duration::from_millis(400))
                .with_call_timeout(Method::new(&SCAN), Duration::from_millis(200)),
        );
        let (pid, _) = served_by(engine.call(Method::new(&QUICK), None).await);
        let late = engine.call(Method::new(&SCAN), Some(&sleep_ms(1500))).await;
        assert!(matches!(late, Err(EngineError::Timeout)), "{late:?}");

        let behind = engine.call(Method::new(&QUICK), None).await;
        assert!(
            !dir.path.join(PROCESS_MARK).exists(),
            "no process ran beside the host"
        );
        assert!(matches!(behind, Err(EngineError::Timeout)), "{behind:?}");

        // Well after the late answer (1.5 s from the scan): the host is free again.
        tokio::time::sleep(Duration::from_millis(3000)).await;
        assert_eq!(
            served_by(engine.call(Method::new(&QUICK), None).await),
            (pid, 3),
            "the first, the late one, this one: the one behind was not sent"
        );
    });
}

/// A read whose caller gives up while it waits behind an overdue one (a store stopped while a scan of
/// the old vault still holds the host) is not sent when the host comes free: its scan would hold the
/// host once more, and every question after it would wait or time out.
fn a_read_given_up_while_it_waits_for_the_host_is_not_sent() {
    let dir = Folder::new("gaveup-waiting");
    runtime().block_on(async {
        let engine = Arc::new(
            engine(&dir.path, Duration::from_secs(10))
                .with_call_timeout(Method::new(&SCAN), Duration::from_millis(200)),
        );
        let (pid, _) = served_by(engine.call(Method::new(&QUICK), None).await);
        let late = engine.call(Method::new(&SCAN), Some(&sleep_ms(1500))).await;
        assert!(matches!(late, Err(EngineError::Timeout)), "{late:?}");

        // A long read (its own limit 10 s) waits for the host, which the late scan holds, and its
        // caller gives up meanwhile.
        let gave_up = tokio::time::timeout(
            Duration::from_millis(100),
            engine.call(Method::new(&QUICK), Some(&sleep_ms(3000))),
        )
        .await;
        assert!(gave_up.is_err(), "the caller gave up");

        // Well after the late answer (1.5 s from the scan): the host is free, unless the read that
        // was given up was sent after all and holds it for its 3 s.
        tokio::time::sleep(Duration::from_millis(2000)).await;
        let asked = std::time::Instant::now();
        let next = engine.call(Method::new(&QUICK), None).await;
        assert!(
            asked.elapsed() < Duration::from_millis(1000),
            "the question waited {:?} for a read nobody wanted",
            asked.elapsed()
        );
        assert_eq!(
            served_by(next),
            (pid, 3),
            "the first, the late one, this one: the read given up was not sent"
        );
    });
}

/// Run by `a_host_that_does_not_start_is_said_why_once` in a process of its own, to read what the
/// engine writes to its error output.
fn ask_a_host_that_does_not_start() {
    let dir = Folder::new("refused");
    std::fs::write(dir.path.join(REFUSE_MARK), "").unwrap();
    println!("{}", dir.path.display());
    runtime().block_on(async {
        let engine = engine(&dir.path, Duration::from_secs(10));
        let by_process = |reply: Result<appkit_hub::engine::Reply, EngineError>| {
            let doc: Value = serde_json::from_str(&reply.unwrap().text).unwrap();
            assert_eq!(doc["process"], true, "answered by a process: {doc}");
        };
        for _ in 0..2 {
            by_process(engine.call(Method::new(&QUICK), None).await);
        }
        // The host comes back, ends again and does not start: the same reason is news again.
        std::fs::remove_file(dir.path.join(REFUSE_MARK)).unwrap();
        served_by(engine.call(Method::new(&QUICK), None).await);
        std::fs::write(dir.path.join(REFUSE_MARK), "").unwrap();
        by_process(
            engine
                .call(Method::new(&SCAN), Some(&json!({ "end": true })))
                .await,
        );
        by_process(engine.call(Method::new(&QUICK), None).await);
    });
}

fn a_host_that_does_not_start_is_said_why_once() {
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .env(REFUSED_CHILD, "1")
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "{said}");
    let folder = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let lines: Vec<&str> = said
        .lines()
        .filter(|l| l.starts_with("engine host: the host ended before it was ready"))
        .collect();
    assert_eq!(
        lines.len(),
        2,
        "once, and once more after the host was back: {said}"
    );
    for line in lines {
        assert!(line.contains("cannot load <path>"), "{said}");
        assert!(!line.contains(&folder), "{said}");
    }
}

fn heartbeat(dir: &Path) -> String {
    std::fs::read_to_string(dir.join(HEARTBEAT)).unwrap_or_default()
}

/// A read whose caller gives up while it runs (a store of a runtime that was replaced) does not keep
/// the engine: its place is free at once, and the host ends when the engine is dropped, not when the
/// answer would have come.
fn a_read_given_up_while_it_runs_frees_the_engine_and_the_host_ends_with_it() {
    let dir = Folder::new("gaveup");
    runtime().block_on(async {
        let engine = engine(&dir.path, Duration::from_secs(10));
        served_by(engine.call(Method::new(&QUICK), None).await);
        let gave_up = tokio::time::timeout(
            Duration::from_millis(200),
            engine.call(Method::new(&SCAN), Some(&sleep_ms(3000))),
        )
        .await;
        assert!(gave_up.is_err(), "the caller gave up");
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(engine.queued(), 0, "the place of the read is free");

        drop(engine);
        tokio::time::sleep(Duration::from_millis(700)).await;
        let before = heartbeat(&dir.path);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(
            heartbeat(&dir.path),
            before,
            "the host ended with the engine"
        );
    });
}
