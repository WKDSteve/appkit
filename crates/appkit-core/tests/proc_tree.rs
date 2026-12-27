//! A watchdog that fires ends the whole process tree of the child, not only the child (Windows
//! job object, `src/job.rs`).
#![cfg(windows)]

use std::ffi::OsString;
use std::future::Future;
use std::time::{Duration, Instant};

use appkit_core::child::{self, Environment, Leftovers, Run, Start};
use appkit_core::proc::{run, ProcError, Spec};

#[tokio::test]
async fn timeout_ends_the_grandchild_too() {
    let scratch = appkit_scratch::Scratch::new("proc-tree");
    let dir = scratch.path().to_path_buf();
    let marker = dir.join("marker.txt");
    let script = dir.join("grand.bat");
    // The grandchild writes the marker after three seconds, if it still lives then.
    std::fs::write(
        &script,
        format!(
            "@ping -n 4 127.0.0.1 >nul\r\n@echo x> \"{}\"\r\n",
            marker.display()
        ),
    )
    .unwrap();

    let system = std::env::var_os("SystemRoot").unwrap_or_default();
    let cmd = std::path::Path::new(&system)
        .join("System32")
        .join("cmd.exe");
    let spec = Spec {
        program: cmd,
        // `start /b` leaves the batch file running on its own; the outer cmd then waits.
        args: vec![
            OsString::from("/c"),
            OsString::from(format!(
                "start /b {} & ping -n 30 127.0.0.1 >nul",
                script.display()
            )),
        ],
        env: vec![
            (OsString::from("SystemRoot"), system.clone()),
            (
                OsString::from("PATH"),
                std::path::Path::new(&system)
                    .join("System32")
                    .into_os_string(),
            ),
        ],
        cwd: Some(dir.clone()),
        stdin: Vec::new(),
        timeout: Duration::from_secs(1),
        max_stdout: 1024,
        max_stderr: 1024,
    };
    let outcome = run(spec).await;
    assert!(matches!(outcome, Err(ProcError::Timeout(_))), "{outcome:?}");

    tokio::time::sleep(Duration::from_secs(5)).await;
    let written = marker.exists();
    assert!(!written, "the grandchild outlived the watchdog");
}

/// A long-running child of the system folder, with the job adopted.
fn sleeper() -> tokio::process::Child {
    let system = std::env::var_os("SystemRoot").unwrap_or_default();
    tokio::process::Command::new(
        std::path::Path::new(&system)
            .join("System32")
            .join("ping.exe"),
    )
    .args(["-n", "30", "127.0.0.1"])
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .kill_on_drop(true)
    .spawn()
    .unwrap()
}

#[tokio::test]
async fn dropping_the_job_ends_the_process() {
    let mut child = sleeper();
    let job = appkit_core::job::Job::adopt(&child).expect("a job");
    drop(job);
    let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
    assert!(status.is_ok(), "the process outlived its job");
}

#[tokio::test]
async fn a_released_job_leaves_the_process_alone() {
    let mut child = sleeper();
    let job = appkit_core::job::Job::adopt(&child).expect("a job");
    job.release();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(
        child.try_wait().unwrap().is_none(),
        "release ended the process"
    );
    child.kill().await.unwrap();
}

/// A child that answers, ends, and leaves a process behind that holds its pipes: a batch file that
/// stays quiet for twelve seconds and then writes a marker. It ends by itself.
fn leaves_a_holder(dir: &std::path::Path, stdin: Vec<u8>) -> Run {
    std::fs::write(
        dir.join("holder.bat"),
        "@ping -n 13 127.0.0.1 >nul\r\n@echo x> marker.txt\r\n",
    )
    .unwrap();
    let system = std::env::var_os("SystemRoot").unwrap_or_default();
    let system32 = std::path::Path::new(&system).join("System32");
    Run {
        start: Start::new("proc-tree test", system32.join("cmd.exe"))
            .args(["/d", "/c", "echo answer& start /b cmd /d /c .\\holder.bat"])
            .env(Environment::Only(vec![
                (OsString::from("SystemRoot"), system.clone()),
                (OsString::from("PATH"), system32.into_os_string()),
            ]))
            .cwd(dir),
        stdin,
        timeout: Duration::from_secs(90),
        max_stdout: 1024,
        max_stderr: 1024,
        leftovers: Leftovers::Keep,
    }
}

/// The call came back while the holder still waits (the runtime included: no thread of it still
/// reads a pipe), and the holder was left alone. The marker says both, so a slow machine does not
/// count as waiting.
fn the_holder_was_not_waited_for(dir: &std::path::Path) {
    let marker = dir.join("marker.txt");
    assert!(!marker.exists(), "the call waited for the holder");
    let returned = Instant::now();
    while !marker.exists() {
        assert!(
            returned.elapsed() < Duration::from_secs(60),
            "the holder was ended with the call"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn a_kept_process_that_holds_the_pipes_does_not_hold_run() {
    let scratch = appkit_scratch::Scratch::new("child-keep-run");
    // More input than a pipe takes, which nothing reads: the writing is given up too.
    let call = leaves_a_holder(scratch.path(), vec![b'a'; 4 * 1024 * 1024]);
    let runtime = runtime();
    let out = runtime.block_on(child::run(call)).expect("the answer");
    drop(runtime);
    assert_eq!(out.code, Some(0));
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "answer");
    the_holder_was_not_waited_for(scratch.path());
}

#[test]
fn a_kept_process_that_holds_the_pipes_does_not_hold_run_lines() {
    let scratch = appkit_scratch::Scratch::new("child-keep-lines");
    let call = leaves_a_holder(scratch.path(), Vec::new());
    let runtime = runtime();
    let mut lines = Vec::new();
    let code = runtime
        .block_on(child::run_lines(call, |_, line| {
            lines.push(line.trim().to_owned());
        }))
        .expect("the answer");
    drop(runtime);
    assert_eq!((code, lines), (Some(0), vec!["answer".to_owned()]));
    the_holder_was_not_waited_for(scratch.path());
}

/// What the call holds to give a pipe up must not keep the child's input open.
#[tokio::test]
async fn the_input_of_a_kept_call_still_ends() {
    let system32 = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default())
        .join("System32");
    let call = Run {
        start: Start::new("proc-tree test", system32.join("sort.exe")),
        stdin: b"pear\r\napple\r\n".to_vec(),
        timeout: Duration::from_secs(30),
        max_stdout: 1024,
        max_stderr: 1024,
        leftovers: Leftovers::Keep,
    };
    let out = child::run(call)
        .await
        .expect("the child saw the end of its input");
    assert_eq!(out.code, Some(0));
    let text = String::from_utf8_lossy(&out.stdout);
    assert_eq!(
        text.split_whitespace().collect::<Vec<_>>(),
        ["apple", "pear"]
    );
}

/// The input of a kept call ends also while nothing drives the runtime: a caller that blocks its thread must not
/// leave the child waiting for more, holding its working folder.
#[test]
fn the_input_of_a_kept_call_ends_without_the_runtime() {
    let scratch = appkit_scratch::Scratch::new("child-keep-input");
    let system32 = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default())
        .join("System32");
    let call = Run {
        start: Start::new("proc-tree test", system32.join("sort.exe"))
            .args(["/o", "sorted.txt"])
            .cwd(scratch.path()),
        stdin: b"pear\r\napple\r\n".to_vec(),
        timeout: Duration::from_secs(60),
        max_stdout: 1024,
        max_stderr: 1024,
        leftovers: Leftovers::Keep,
    };
    let runtime = runtime();
    runtime.block_on(async {
        let mut call = std::pin::pin!(child::run(call));
        // One poll starts the child and hands the input over; the thread does nothing else after it.
        std::future::poll_fn(|cx| {
            assert!(call.as_mut().poll(cx).is_pending());
            std::task::Poll::Ready(())
        })
        .await;
        let sorted = scratch.path().join("sorted.txt");
        let waiting = Instant::now();
        while std::fs::metadata(&sorted).map_or(0, |m| m.len()) == 0 {
            assert!(
                waiting.elapsed() < Duration::from_secs(20),
                "the child did not see the end of its input"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(call.await.expect("the answer").code, Some(0));
    });
}

/// A kept process that goes on writing: the call ends with its time, and the job ends that process
/// with it, so no read of the runtime is left (a runtime that is dropped would wait for it).
#[test]
fn a_kept_process_that_goes_on_writing_is_ended_with_the_time() {
    let scratch = appkit_scratch::Scratch::new("child-keep-writes");
    let mut call = leaves_a_holder(scratch.path(), Vec::new());
    // A pause as long as the silence after which a kept pipe is given up would end the call early,
    // so the writer starts no process between its lines (a start can take that long on a busy
    // machine), and a line costs next to nothing: with an inner loop of 400 rounds to pace it, one
    // line took half a second on a loaded machine and the pause passed. It has to write for much
    // longer than the call takes, also on a fast machine, and its lines must fit in the limit.
    // `2>nul`: once the call gave the pipe up, a failing `echo` would else report into the closed
    // stderr too, and the writer ended by itself, which hid a job that did not end it.
    std::fs::write(
        scratch.path().join("holder.bat"),
        "@for /L %%i in (1,1,100000) do @(echo more 2>nul& echo x>>beat.txt)\r\n@echo x> marker.txt\r\n",
    )
    .unwrap();
    call.timeout = Duration::from_secs(5);
    call.max_stdout = 1 << 20;
    let runtime = runtime();
    let outcome = runtime.block_on(child::run(call));
    drop(runtime);
    assert!(matches!(outcome, Err(ProcError::Timeout(_))), "{outcome:?}");
    assert!(
        !scratch.path().join("marker.txt").exists(),
        "the runtime waited for the writer"
    );
    // The job ended the writer. The marker alone would not say so: it comes only after the last
    // line, long after this test. The beat grows with every line.
    let beat = || std::fs::metadata(scratch.path().join("beat.txt")).map_or(0, |m| m.len());
    std::thread::sleep(Duration::from_millis(500));
    let ended_at = beat();
    assert!(ended_at > 0, "the writer never wrote");
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(beat(), ended_at, "the writer goes on after the call");
}
