//! `appkit_hub::pool` against a stand-in for the engine (`child-probe machines-engine <folder>`): how often it is
//! started, with which words, and what a page gets when it is slow, old or not there.

use std::ffi::OsString;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use appkit_hub::pool::{Pool, PoolProgram, PoolTimes};
use appkit_hub::Caller;
use appkit_scratch::Scratch;
use serde_json::{json, Value};

const PROBE: &str = env!("CARGO_BIN_EXE_child-probe");

const DOC: &str = r#"{ "schema": "testing-machines/1", "machines": [
  { "id": "box1", "label": "Old box", "state": "online", "addr": "192.0.2.10", "slots": 1, "free": 0,
    "capabilities": ["linux"], "current": { "what": "ci commit", "repo": "x.nvim", "sha": "0123abcd" } },
  { "id": "box2", "state": "asleep" } ] }"#;

struct Engine {
    dir: Scratch,
    looked: Arc<AtomicUsize>,
}

impl Engine {
    fn new(doc: &str) -> Self {
        let dir = Scratch::new("pool");
        std::fs::write(dir.join("doc.json"), doc).unwrap();
        Self {
            dir,
            looked: Arc::default(),
        }
    }

    /// A pool whose engine is there as long as `doc.json` is.
    fn pool(&self, times: PoolTimes) -> Pool {
        let (dir, looked) = (self.dir.to_path_buf(), Arc::clone(&self.looked));
        let find = move || {
            looked.fetch_add(1, Ordering::SeqCst);
            dir.join("doc.json").is_file().then(|| PoolProgram {
                program: PROBE.into(),
                args: vec!["machines-engine".into(), dir.clone().into_os_string()],
                env: ["PATH", "SystemRoot", "TEMP", "TMP"]
                    .iter()
                    .filter_map(|n| std::env::var_os(n).map(|v| (OsString::from(n), v)))
                    .chain([("testing_priority".into(), "low".into())])
                    .collect(),
            })
        };
        Pool::with_times(Arc::new(find), times)
    }

    fn mode(&self, mode: &str) {
        std::fs::write(self.dir.join("mode.txt"), mode).unwrap();
    }

    /// The words of each start for the machines, and the priority the child was told to keep.
    fn asked(&self) -> Vec<String> {
        self.starts("machines")
    }

    /// The starts whose first word is `word`.
    fn starts(&self, word: &str) -> Vec<String> {
        std::fs::read_to_string(self.dir.join("asked.txt"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.split(' ').next() == Some(word))
            .map(str::to_owned)
            .collect()
    }

    fn train(&self, doc: &str) {
        std::fs::write(self.dir.join("train.json"), doc).unwrap();
    }

    fn looked(&self) -> usize {
        self.looked.load(Ordering::SeqCst)
    }
}

fn times(fresh: Duration, gone: Duration) -> PoolTimes {
    PoolTimes {
        limit: Duration::from_secs(20),
        fresh,
        settled: Duration::ZERO,
        again: Duration::from_secs(60),
        gone,
    }
}

const LONG: Duration = Duration::from_secs(600);

#[tokio::test]
async fn pages_that_come_together_or_soon_share_one_start_with_fixed_words() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(LONG, LONG));
    let (one, two) = tokio::join!(pool.answer(false), pool.answer(false));
    assert_eq!(one["status"], "ok", "{one}");
    assert_eq!(one["machines"], two["machines"]);
    assert_eq!(one["fetched"], two["fetched"]);
    assert_eq!(one["stale"], false);
    assert!(one["fetched"].as_u64().is_some_and(|t| t > 1_700_000_000));
    assert_eq!(one["machines"][0]["free"], 0);
    assert!(!one.to_string().contains("192.0.2.10"), "{one}");
    assert_eq!(pool.answer(false).await["fetched"], one["fetched"]);
    assert_eq!(engine.asked(), ["machines --json priority=normal"]);
    assert_eq!(
        engine.starts("ci"),
        ["ci train status --json priority=normal"]
    );
    assert!(
        one.get("landings").is_none(),
        "an engine without the command: {one}"
    );
}

/// Two apps that run side by side (two hubs, no service between them): each asks the engine itself, and once what an
/// app keeps has run out, both show what the engine says then. Neither needs the other.
#[tokio::test]
async fn two_apps_show_the_same_machines_once_what_each_keeps_has_run_out() {
    const KEPT: Duration = Duration::from_millis(500);
    let engine = Engine::new(DOC);
    let (one, two) = (
        engine.pool(times(KEPT, LONG)),
        engine.pool(times(KEPT, LONG)),
    );
    let (first, second) = tokio::join!(one.answer(false), two.answer(false));
    assert_eq!(first["status"], "ok", "{first}");
    assert_eq!(first["machines"], second["machines"]);
    assert_eq!(first["machines"][0]["free"], 0);
    assert_eq!(engine.asked().len(), 2, "each app asks for itself");

    // the run on the machine ends
    std::fs::write(
        engine.dir.join("doc.json"),
        DOC.replace(r#""free": 0"#, r#""free": 1"#),
    )
    .unwrap();
    tokio::time::sleep(KEPT + Duration::from_millis(100)).await;
    let (first, second) = tokio::join!(one.answer(false), two.answer(false));
    assert_eq!(first["machines"][0]["free"], 1, "{first}");
    assert_eq!(first["machines"], second["machines"]);

    // one app is closed: the other goes on
    drop(one);
    assert_eq!(two.answer(true).await["machines"], second["machines"]);
}

/// The commits that wait to land come with the machines; that they cannot be read takes no machine away.
#[tokio::test]
async fn what_waits_to_land_comes_with_the_machines_and_never_instead_of_them() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(Duration::ZERO, LONG));
    engine.train(
        r#"{"schema":"testing-land-train/1","problems":[],"entries":[
        {"repo":"x.nvim","commit":"0123abcd","state":"waiting","reason":"one approval"},{"state":"landed"}]}"#,
    );
    let some = pool.answer(false).await;
    assert_eq!(
        some["landings"],
        json!({ "more": 0, "unread": false, "entries": [
            { "state": "waiting", "repo": "x.nvim", "sha": "0123abcd", "reason": "one approval" }] }),
        "{some}"
    );
    let phone = body(pool.respond(None, None).await).await;
    assert_eq!(
        phone["landings"]["entries"],
        json!([{ "state": "waiting" }])
    );
    engine.train("E5113: Lua chunk: boom");
    let broken = pool.answer(false).await;
    assert_eq!(broken["status"], "ok", "{broken}");
    assert_eq!(broken["machines"].as_array().map(Vec::len), Some(2));
    assert_eq!(
        broken["landings"],
        json!({ "more": 0, "unread": true, "entries": [] })
    );
}

/// The engine starts git, wsl and ssh: it must not stand where others put files.
#[tokio::test]
async fn the_engine_runs_in_the_home_of_the_person() {
    let home = std::env::home_dir().expect("this test needs a home folder");
    let engine = Engine::new(DOC);
    let answer = engine.pool(times(LONG, LONG)).answer(false).await;
    assert_eq!(answer["status"], "ok", "{answer}");
    let cwd = std::fs::read_to_string(engine.dir.join("cwd.txt")).unwrap();
    assert_eq!(
        std::fs::canonicalize(cwd).unwrap(),
        std::fs::canonicalize(home).unwrap()
    );
}

/// A page that comes late to a kept answer is told what is left of its time, not the whole of it again.
#[tokio::test]
async fn a_kept_answer_says_how_long_it_is_still_good() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(LONG, LONG));
    let first = pool.answer(false).await["again"].as_u64().expect("seconds");
    tokio::time::sleep(Duration::from_millis(2100)).await;
    let later = pool.answer(false).await["again"].as_u64().expect("seconds");
    assert!(later + 2 <= first, "{first} then {later}");
    assert_eq!(engine.asked().len(), 1);
}

/// An open page is not to start the engine (and a connection to every machine) every few seconds: it is told to come
/// back later than an answer is kept, after a good read and after one that failed. What is kept serves a reload.
#[tokio::test]
async fn an_open_page_is_told_to_come_back_after_a_minute_and_a_reload_starts_nothing() {
    let engine = Engine::new(DOC);
    let usual = PoolTimes {
        limit: Duration::from_secs(20),
        settled: Duration::ZERO,
        ..PoolTimes::default()
    };
    let pool = engine.pool(usual);
    let good = pool.answer(false).await;
    assert_eq!(
        (&good["status"], &good["again"]),
        (&json!("ok"), &json!(60))
    );
    let reload = pool.answer(false).await;
    assert_eq!(reload["fetched"], good["fetched"]);
    assert_eq!(
        engine.asked().len(),
        1,
        "a reload within the time it is kept"
    );
    engine.mode("broken");
    let failed = pool.answer(true).await;
    assert_eq!(
        (&failed["status"], &failed["again"]),
        (&json!("failed"), &json!(60))
    );
    assert_eq!(engine.asked().len(), 2, "read again asks at once");
}

#[tokio::test]
async fn read_again_starts_one_more_and_two_of_them_at_once_share_it() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(LONG, LONG));
    pool.answer(false).await;
    let (one, two) = tokio::join!(pool.answer(true), pool.answer(true));
    assert_eq!(one["fetched"], two["fetched"]);
    assert_eq!(engine.asked().len(), 2);
    pool.answer(true).await;
    assert_eq!(engine.asked().len(), 3, "a later one asks anew");
}

/// A key that hangs or a page in a loop: each read would connect to every machine.
#[tokio::test]
async fn read_again_right_after_a_read_starts_nothing_and_later_it_does() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(PoolTimes {
        settled: LONG,
        ..times(LONG, LONG)
    });
    let first = pool.answer(true).await;
    for _ in 0..3 {
        assert_eq!(pool.answer(true).await["fetched"], first["fetched"]);
    }
    assert_eq!(engine.asked().len(), 1);
    assert_eq!(PoolTimes::default().settled, Duration::from_secs(5));

    let engine = Engine::new(DOC);
    let pool = engine.pool(PoolTimes {
        settled: Duration::from_millis(300),
        ..times(LONG, LONG)
    });
    pool.answer(true).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    pool.answer(true).await;
    assert_eq!(engine.asked().len(), 2);
}

#[tokio::test]
async fn an_app_without_the_engine_does_not_look_for_it_at_every_ask() {
    let engine = Engine::new(DOC);
    std::fs::rename(engine.dir.join("doc.json"), engine.dir.join("away")).unwrap();
    // fresh time zero: only the long time keeps it from looking
    let pool = engine.pool(times(Duration::ZERO, LONG));
    for _ in 0..3 {
        let answer = pool.answer(false).await;
        assert_eq!(answer["status"], "unavailable", "{answer}");
        assert_eq!(answer["machines"], json!([]));
        let again = answer["again"].as_u64().expect("seconds");
        assert!((500..=600).contains(&again), "{answer}");
    }
    assert_eq!(engine.looked(), 1);
    // set up meanwhile: "read again" finds it at once
    std::fs::rename(engine.dir.join("away"), engine.dir.join("doc.json")).unwrap();
    assert_eq!(pool.answer(true).await["status"], "ok");
    assert_eq!(engine.looked(), 2);
}

#[tokio::test]
async fn an_engine_that_is_too_old_is_kept_too_and_one_that_failed_is_not() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(Duration::ZERO, LONG));
    engine.mode("broken");
    for _ in 0..2 {
        let answer = pool.answer(false).await;
        assert_eq!(answer["status"], "failed", "{answer}");
        assert!(!answer.to_string().contains("boom"), "{answer}");
    }
    assert_eq!(engine.asked().len(), 2);
    engine.mode("old");
    for _ in 0..2 {
        assert_eq!(pool.answer(false).await["status"], "unsupported");
    }
    assert_eq!(engine.asked().len(), 3);
}

#[tokio::test]
async fn a_slow_engine_does_not_hold_the_page_and_the_list_of_before_comes_back_stale() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(PoolTimes {
        limit: Duration::from_secs(5),
        fresh: Duration::ZERO,
        settled: Duration::ZERO,
        again: Duration::ZERO,
        gone: LONG,
    });
    let good = pool.answer(false).await;
    assert_eq!(good["status"], "ok", "{good}");
    engine.mode("slow");
    let began = Instant::now();
    let late = pool.answer(false).await;
    assert!(began.elapsed() < Duration::from_secs(20), "the page waited");
    assert_eq!(late["status"], "timeout", "{late}");
    assert_eq!(late["stale"], true);
    assert_eq!(late["fetched"], good["fetched"]);
    assert_eq!(late["machines"], good["machines"]);
}

#[tokio::test]
async fn nobody_set_up_a_pool_is_a_word_of_its_own() {
    let engine = Engine::new(r#"{"schema":"testing-machines/1","machines":[]}"#);
    let answer = engine.pool(times(LONG, LONG)).answer(false).await;
    assert_eq!(answer["status"], "empty", "{answer}");
    assert_eq!(answer["stale"], false);
}

/// A list the engine cannot read ends with exit 0 and no machine, and with the reason on stderr.
#[tokio::test]
async fn a_broken_list_of_machines_is_not_called_empty() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(Duration::ZERO, LONG));
    assert_eq!(pool.answer(false).await["status"], "ok");
    engine.mode("complains");
    let late = pool.answer(false).await;
    assert_eq!(late["status"], "ok", "a list and a word besides: {late}");
    std::fs::write(
        engine.dir.join("doc.json"),
        r#"{"schema":"testing-machines/1","machines":[]}"#,
    )
    .unwrap();
    let broken = pool.answer(false).await;
    assert_eq!(broken["status"], "failed", "{broken}");
    assert_eq!(broken["stale"], true, "the list of before is still there");
    assert_eq!(broken["machines"].as_array().map(Vec::len), Some(2));
    assert!(!broken.to_string().contains("expected"), "{broken}");
}

/// What the engine could not read of the list is said in the answer; with no machine left the pool is not called empty.
#[tokio::test]
async fn what_was_not_read_of_the_list_is_said_and_no_machine_is_then_not_empty() {
    let engine = Engine::new(
        r#"{"schema":"testing-machines/1","machines":[{"id":"box1"}],"unread":{"list":false,"entries":2}}"#,
    );
    let pool = engine.pool(times(Duration::ZERO, LONG));
    let some = pool.answer(false).await;
    assert_eq!(some["status"], "ok", "{some}");
    assert_eq!(
        some["unread"],
        serde_json::json!({ "list": false, "entries": 2 })
    );

    std::fs::write(
        engine.dir.join("doc.json"),
        r#"{"schema":"testing-machines/1","machines":[],"unread":{"list":true}}"#,
    )
    .unwrap();
    engine.mode("complains");
    let none = pool.answer(false).await;
    assert_eq!(none["status"], "failed", "{none}");
    assert_eq!(
        none["unread"],
        serde_json::json!({ "list": true, "entries": 0 })
    );
    assert_eq!(none["stale"], false, "this is the list as it is now");
    assert_eq!(none["machines"].as_array().map(Vec::len), Some(0));
}

async fn body(response: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn the_route_takes_one_word_and_only_the_pc_gets_the_repository_and_the_commit() {
    let engine = Engine::new(DOC);
    let pool = engine.pool(times(LONG, LONG));
    for bad in ["refresh=0", "refresh=", "days=7", "refresh=1&refresh=1"] {
        let response = pool.respond(Some(bad), Some(&Caller::Pc)).await;
        assert_eq!(response.status(), 400, "{bad}");
    }
    assert_eq!(engine.asked().len(), 0);
    let pc = body(pool.respond(None, Some(&Caller::Pc)).await).await;
    assert_eq!(pc["machines"][0]["current"]["sha"], "0123abcd");
    assert_eq!(pc["machines"][0]["current"]["repo"], "x.nvim");
    let phone = Caller::Device("d1".to_owned());
    for caller in [Some(&phone), None] {
        let cut = body(pool.respond(None, caller).await).await;
        assert_eq!(cut["machines"][0]["label"], "Old box");
        assert_eq!(
            cut["machines"][0]["current"],
            json!({ "what": "ci commit" })
        );
        assert!(!cut.to_string().contains("x.nvim"), "{cut}");
        assert!(!cut.to_string().contains("0123abcd"), "{cut}");
        assert!(!cut.to_string().contains("linux"), "{cut}");
    }
}
