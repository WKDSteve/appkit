//! GitHub asked and a repository cloned, without GitHub: `gh` is a copy of this program that answers from a file beside
//! it, and the repositories are folders of the test, cloned with the real `git`. No network, no account.
//!
//! The harness is the program's own (`harness = false`): the same program is the fake `gh`.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use appkit_hub::github::{
    Choice, CloneError, Github, Problem, RepoAddress, SignInStep, SignIns, Step,
};
use appkit_scratch::Scratch;
use serde_json::{json, Value};

/// What a login could look like; the fake `gh` says it where the real one never should.
const SECRET: &str = "gho_madeUpForThisTest0123456789";
/// The answers of the fake, beside it; and what it was called with.
const ANSWERS: &str = "answers.json";
const CALLS: &str = "calls.txt";
/// The line in the calls of a fake that was not ended while it waited.
const SLEPT: &str = "slept";

fn main() {
    let me = std::env::current_exe().unwrap();
    if let Ok(answers) = std::fs::read(me.with_file_name(ANSWERS)) {
        fake(
            &me.with_file_name(CALLS),
            &serde_json::from_slice(&answers).unwrap(),
        );
        return;
    }
    let filter = std::env::args().skip(1).find(|a| !a.starts_with('-'));
    let tests: [(&str, fn()); 11] = [
        (
            "the_account_and_its_repositories",
            the_account_and_its_repositories,
        ),
        (
            "a_list_that_is_too_long_says_so",
            a_list_that_is_too_long_says_so,
        ),
        (
            "a_problem_of_gh_is_a_word_and_never_its_text",
            a_problem_of_gh_is_a_word_and_never_its_text,
        ),
        (
            "a_repository_is_cloned_beside_what_is_there",
            a_repository_is_cloned_beside_what_is_there,
        ),
        (
            "a_clone_that_does_not_work_leaves_nothing",
            a_clone_that_does_not_work_leaves_nothing,
        ),
        (
            "a_choice_goes_from_the_repository_to_its_folder",
            a_choice_goes_from_the_repository_to_its_folder,
        ),
        (
            "a_clone_that_is_given_up_leaves_nothing",
            a_clone_that_is_given_up_leaves_nothing,
        ),
        (
            "a_clone_given_up_while_it_is_checked_leaves_nothing",
            a_clone_given_up_while_it_is_checked_leaves_nothing,
        ),
        (
            "a_sign_in_shows_the_code_and_nothing_else",
            a_sign_in_shows_the_code_and_nothing_else,
        ),
        (
            "a_sign_in_that_does_not_work_is_a_word",
            a_sign_in_that_does_not_work_is_a_word,
        ),
        (
            "a_sign_in_that_is_stopped_ends_gh",
            a_sign_in_that_is_stopped_ends_gh,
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

/// The fake: the first key of the answers that is one of the arguments says what to print and how to end.
fn fake(calls: &Path, answers: &Value) {
    use std::io::Write as _;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(calls)
        .unwrap();
    writeln!(log, "{}", args.join(" ")).unwrap();
    let answer = args
        .iter()
        .find_map(|a| answers.get(a))
        .cloned()
        .unwrap_or(json!({ "stderr": "no answer", "code": 1 }));
    if answer["fill"] == true {
        // As a clone that is under way: the folder already holds a part.
        std::fs::write(Path::new(args.last().unwrap()).join("part"), "x").unwrap();
    }
    if let Some(text) = answer["before"].as_str() {
        eprintln!("{text}");
    }
    if let Some(ms) = answer["sleep_ms"].as_u64() {
        std::thread::sleep(Duration::from_millis(ms));
    }
    if answer["sleep_ms"].is_u64() {
        writeln!(log, "{SLEPT}").unwrap();
    }
    if let Some(out) = answer.get("stdout") {
        println!("{out}");
    }
    if let Some(text) = answer["stderr"].as_str() {
        eprintln!("{text}");
    }
    std::process::exit(answer["code"].as_i64().unwrap_or(0) as i32);
}

/// A copy of this program with these answers.
fn program(dir: &Path, answers: &Value) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let file = dir.join(format!("fake{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(std::env::current_exe().unwrap(), &file).unwrap();
    std::fs::write(dir.join(ANSWERS), answers.to_string()).unwrap();
    file
}

fn wait<T>(future: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

fn page(n: usize) -> String {
    format!("user/repos?per_page=100&sort=pushed&page={n}")
}

fn repos(first: usize, count: usize) -> Value {
    (first..first + count)
        .map(|i| json!({ "name": format!("me/r{i}"), "private": i % 2 == 0, "description": null, "pushed_at": "2026-01-02T03:04:05Z" }))
        .collect()
}

fn the_account_and_its_repositories() {
    let dir = Scratch::new("gh-account");
    let mut second = repos(99, 3);
    // Moved up between two pages (it is there already), and a name no address has.
    second.as_array_mut().unwrap().push(
        json!({ "name": "me/a b", "private": false, "description": null, "pushed_at": null }),
    );
    let answers = json!({
        "user": { "stdout": { "login": "me" } },
        page(1): { "stdout": repos(0, 100) },
        page(2): { "stdout": second },
    });
    let gh = program(dir.path(), &answers);
    let account = wait(Github::with_programs(Some(gh), None, dir.path()).account()).unwrap();
    assert_eq!(account.login, "me");
    assert_eq!(account.repos.len(), 102);
    assert_eq!(account.repos[101].name, "me/r101");
    assert!(account.repos[0].private && !account.repos[1].private);
    assert!(!account.more);
    // The token stays in `gh`: it is asked for answers of GitHub, never for its login.
    let calls = std::fs::read_to_string(dir.path().join(CALLS)).unwrap();
    assert_eq!(calls.lines().count(), 3, "{calls}");
    for call in calls.lines() {
        assert!(
            call.starts_with("api --hostname github.com --method GET user"),
            "{call}"
        );
    }
}

fn a_list_that_is_too_long_says_so() {
    let dir = Scratch::new("gh-long");
    let mut answers = json!({ "user": { "stdout": { "login": "me" } } });
    for n in 1..=11 {
        answers[page(n)] = json!({ "stdout": repos(n * 100, 100) });
    }
    let gh = program(dir.path(), &answers);
    let account = wait(Github::with_programs(Some(gh), None, dir.path()).account()).unwrap();
    assert_eq!(account.repos.len(), 1000);
    assert!(account.more);
}

fn a_problem_of_gh_is_a_word_and_never_its_text() {
    let ask = |answer: Value| {
        let dir = Scratch::new("gh-problem");
        let gh = program(dir.path(), &json!({ "user": answer }));
        wait(Github::with_programs(Some(gh), None, dir.path()).account())
    };
    let signed_out = ask(json!({ "code": 4, "stderr": format!("run: gh auth login ({SECRET})") }));
    assert_eq!(signed_out, Err(Problem::SignedOut));
    assert!(!format!("{signed_out:?}{}", Problem::SignedOut.word()).contains(SECRET));
    assert_eq!(
        ask(json!({ "code": 1, "stderr": "error connecting to api.github.com" })),
        Err(Problem::Offline)
    );
    assert_eq!(
        ask(json!({ "stdout": { "message": SECRET } })),
        Err(Problem::Failed),
        "an answer of another shape"
    );
    let dir = Scratch::new("gh-none");
    assert_eq!(
        wait(Github::with_programs(None, None, dir.path()).account()),
        Err(Problem::NoGh)
    );
}

/// The `git` of this machine.
fn git() -> PathBuf {
    std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|dir| dir.join(format!("git{}", std::env::consts::EXE_SUFFIX)))
        .find(|file| file.is_file())
        .expect("git on PATH")
}

/// A repository `me/notes` below `repos`, with one file.
fn repository(repos: &Path) {
    let work = repos.join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join("note.md"), "hello\n").unwrap();
    let run = |args: &[&str]| {
        let out = Command::new(git())
            .args(args)
            .current_dir(&work)
            // Nothing of the person's own settings: no signing, no hooks.
            .env("GIT_CONFIG_GLOBAL", repos.join("no-config"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(out.status.success(), "{args:?}: {out:?}");
    };
    run(&["init", "-q"]);
    run(&["add", "note.md"]);
    run(&[
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "-m",
        "x",
    ]);
    run(&["clone", "-q", "--bare", ".", "../me/notes.git"]);
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn address(text: &str) -> RepoAddress {
    RepoAddress::parse(text).unwrap()
}

fn holds_note(dir: &Path) -> Result<(), &'static str> {
    dir.join("note.md").is_file().then_some(()).ok_or("no note")
}

fn a_repository_is_cloned_beside_what_is_there() {
    let dir = Scratch::new("gh-clone");
    let into = dir.path().join("mine");
    std::fs::create_dir(&into).unwrap();
    repository(&dir.path().join("hub"));
    let github = Github::with_programs(None, Some(git()), &dir.path().join("hub"));
    let clone = |parent: &Path| wait(github.clone_into(&address("me/notes"), parent, holds_note));

    let made = clone(&into).unwrap();
    assert_eq!(made, into.join("notes"));
    assert_eq!(
        std::fs::read_to_string(made.join("note.md"))
            .unwrap()
            .trim(),
        "hello"
    );
    assert_eq!(names(&into), ["notes"]);

    // A second time: what is there stays as it is.
    std::fs::write(made.join("note.md"), "my own words").unwrap();
    assert_eq!(clone(&into), Err(CloneError::Problem(Problem::Taken)));
    assert_eq!(
        std::fs::read_to_string(made.join("note.md")).unwrap(),
        "my own words"
    );
    assert_eq!(names(&into), ["notes"]);

    // A file or an empty folder of that name is something, too.
    let other = dir.path().join("other");
    std::fs::create_dir_all(other.join("notes")).unwrap();
    assert_eq!(clone(&other), Err(CloneError::Problem(Problem::Taken)));
    assert_eq!(names(&other.join("notes")), [""; 0]);
    // It is said before anything is fetched: GitHub is not even asked for this one, which is not there.
    std::fs::create_dir(other.join("none")).unwrap();
    let early = wait(github.clone_into(&address("me/none"), &other, holds_note));
    assert_eq!(early, Err(CloneError::Problem(Problem::Taken)));

    for parent in [
        dir.path().join("none"),
        PathBuf::from("mine"),
        into.join(".."),
    ] {
        assert_eq!(
            clone(&parent),
            Err(CloneError::Problem(Problem::Folder)),
            "{parent:?}"
        );
    }
}

fn a_clone_that_does_not_work_leaves_nothing() {
    let dir = Scratch::new("gh-refused");
    let into = dir.path().join("mine");
    std::fs::create_dir(&into).unwrap();
    std::fs::write(into.join("kept"), "x").unwrap();
    repository(&dir.path().join("hub"));
    let github = Github::with_programs(None, Some(git()), &dir.path().join("hub"));

    let refused =
        wait(github.clone_into(&address("me/notes"), &into, |_: &Path| Err("not a vault")));
    assert_eq!(refused, Err(CloneError::Refused("not a vault")));
    assert_eq!(names(&into), ["kept"]);

    let missing = wait(github.clone_into(&address("me/none"), &into, holds_note));
    assert_eq!(missing, Err(CloneError::Problem(Problem::NotFound)));
    assert_eq!(names(&into), ["kept"]);

    let none = Github::with_programs(None, None, dir.path());
    assert_eq!(
        wait(none.clone_into(&address("me/notes"), &into, holds_note)),
        Err(CloneError::Problem(Problem::NoGit))
    );

    // Something of that name came while it was cloned.
    let late = into.join("notes");
    let taken = wait(
        github.clone_into(&address("me/notes"), &into, move |_: &Path| {
            std::fs::write(late, "came first").map_err(|_| "write")
        }),
    );
    assert_eq!(taken, Err(CloneError::Problem(Problem::Taken)));
    assert_eq!(names(&into), ["kept", "notes"]);
    assert_eq!(
        std::fs::read_to_string(into.join("notes")).unwrap(),
        "came first"
    );
}

fn a_choice_goes_from_the_repository_to_its_folder() {
    let dir = Scratch::new("gh-choice");
    let into = dir.path().join("mine");
    std::fs::create_dir(&into).unwrap();
    repository(&dir.path().join("hub"));
    let github = Github::with_programs(None, Some(git()), &dir.path().join("hub"));
    let check = |at: &Path| holds_note(at).map_err(str::to_owned);
    let choose = |step: Step, picked: Result<Option<PathBuf>, String>| {
        wait(github.choose(
            &address("me/notes"),
            step,
            vec![into.clone()],
            move || picked,
            check,
        ))
    };
    let never = || -> Result<Option<PathBuf>, String> { Err("no dialog here".to_owned()) };

    assert_eq!(choose(Step::Existing, never()), Problem::NotFound.into());
    assert_eq!(choose(Step::Choose, Ok(None)), Choice::Cancelled);
    assert_eq!(choose(Step::Choose, never()), Problem::Failed.into());
    assert_eq!(names(&into), [""; 0]);
    let made = into.join("notes");
    assert_eq!(
        choose(Step::Choose, Ok(Some(into.clone()))),
        Choice::Folder(made.clone())
    );

    // It is there now (as a clone of github.com, where the test has a folder): proposed, not cloned again.
    let config = made.join(".git").join("config");
    let text = std::fs::read_to_string(&config).unwrap();
    let theirs = format!("{}/me/notes.git", dir.path().join("hub").display()).replace('\\', "/");
    assert!(text.contains(&theirs), "{text}");
    std::fs::write(
        &config,
        text.replace(&theirs, "https://github.com/me/notes.git"),
    )
    .unwrap();
    assert_eq!(
        choose(Step::Choose, never()),
        Choice::Existing("mine/notes".to_owned())
    );
    assert_eq!(
        choose(Step::Existing, never()),
        Choice::Folder(made.clone())
    );
    // One that is not what the app needs is refused and stays.
    std::fs::remove_file(made.join("note.md")).unwrap();
    assert_eq!(
        choose(Step::Existing, never()),
        Choice::Failed(CloneError::Refused("no note".to_owned()))
    );
    assert!(made.join(".git").is_dir());
    // A new one goes where the person says.
    let other = dir.path().join("other");
    std::fs::create_dir(&other).unwrap();
    assert_eq!(
        choose(Step::Clone, Ok(Some(other.clone()))),
        Choice::Folder(other.join("notes"))
    );
}

fn a_clone_that_is_given_up_leaves_nothing() {
    let dir = Scratch::new("gh-given-up");
    let into = dir.path().join("mine");
    std::fs::create_dir(&into).unwrap();
    let slow = program(
        &dir.path().join("bin"),
        &json!({ "clone": { "fill": true, "sleep_ms": 60_000 } }),
    );
    let github = Github::with_programs(None, Some(slow), dir.path());
    let part_is_there = || {
        names(&into)
            .iter()
            .any(|n| into.join(n).join("part").is_file())
    };
    wait(async {
        let to = address("me/notes");
        let clone = github.clone_into(&to, &into, holds_note);
        let started = async {
            let end = Instant::now() + Duration::from_secs(30);
            while !part_is_there() {
                assert!(Instant::now() < end, "the clone never started");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::select! {
            done = clone => panic!("it ended by itself: {done:?}"),
            () = started => {}
        }
    });
    let end = Instant::now() + Duration::from_secs(20);
    while !names(&into).is_empty() {
        assert!(Instant::now() < end, "left behind: {:?}", names(&into));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The check runs on a thread of its own, which dropping the future does not stop: it must not give the clone its name.
fn a_clone_given_up_while_it_is_checked_leaves_nothing() {
    let dir = Scratch::new("gh-given-up-late");
    let into = dir.path().join("mine");
    std::fs::create_dir(&into).unwrap();
    repository(&dir.path().join("hub"));
    let github = Github::with_programs(None, Some(git()), &dir.path().join("hub"));
    let (checking, is_checking) = tokio::sync::oneshot::channel();
    let (go_on, may_go_on) = std::sync::mpsc::channel::<()>();
    wait(async {
        let to = address("me/notes");
        let clone = github.clone_into(&to, &into, move |_: &Path| {
            checking.send(()).unwrap();
            may_go_on.recv().map_err(|_| "no word")
        });
        tokio::select! {
            done = clone => panic!("it ended by itself: {done:?}"),
            said = is_checking => said.unwrap(),
        }
        // the future is gone now; the check is still under way
        go_on.send(()).unwrap();
    });
    let end = Instant::now() + Duration::from_secs(20);
    while !names(&into).is_empty() {
        assert!(Instant::now() < end, "left behind: {:?}", names(&into));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// As `gh` says it without a terminal (version 2.108).
const ASKS_FOR_THE_CODE: &str = "! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device";

fn a_sign_in_shows_the_code_and_nothing_else() {
    let dir = Scratch::new("gh-sign-in");
    let answers = json!({ "login": {
        "before": ASKS_FOR_THE_CODE,
        "sleep_ms": 300,
        "stdout": { "token": SECRET },
        "stderr": format!("\u{2713} Logged in as me ({SECRET})"),
    } });
    let github = Github::with_programs(Some(program(dir.path(), &answers)), None, dir.path());
    let signing = SignIns::default();
    wait(async {
        let started = signing.answer(&github, SignInStep::Start {}).await;
        let job = started["job"].as_str().expect("a name to ask by");
        assert_eq!(started, json!({ "job": job, "code": "1A2B-3C4D" }));
        let job = job.to_owned();
        let end = signing.answer(&github, SignInStep::Wait { job }).await;
        assert_eq!(end, json!({ "state": "done" }));
    });
    let calls = std::fs::read_to_string(dir.path().join(CALLS)).unwrap();
    assert_eq!(
        calls.lines().next(),
        Some("auth login --web --hostname github.com --git-protocol https --skip-ssh-key")
    );
}

fn a_sign_in_that_does_not_work_is_a_word() {
    let problem = |answer: Value| {
        let dir = Scratch::new("gh-sign-in-not");
        let gh = program(dir.path(), &json!({ "login": answer }));
        let github = Github::with_programs(Some(gh), None, dir.path());
        wait(SignIns::default().answer(&github, SignInStep::Start {}))
    };
    assert_eq!(
        problem(json!({ "code": 1, "stderr": "error connecting to github.com" })),
        json!({ "problem": "offline" })
    );
    // No code in the form of GitHub: the line is not shown, whatever it holds.
    let odd = format!("! First copy your one-time code: {SECRET}");
    assert_eq!(
        problem(json!({ "code": 1, "stderr": odd })),
        json!({ "problem": "failed" })
    );

    // The code ran out, or the person refused it on github.com.
    let dir = Scratch::new("gh-sign-in-late");
    let answer = json!({ "before": ASKS_FOR_THE_CODE, "sleep_ms": 200, "code": 1, "stderr": "failed to authenticate via web browser" });
    let gh = program(dir.path(), &json!({ "login": answer }));
    let github = Github::with_programs(Some(gh), None, dir.path());
    let signing = SignIns::default();
    wait(async {
        let started = signing.answer(&github, SignInStep::Start {}).await;
        let job = started["job"].as_str().unwrap().to_owned();
        let end = signing.answer(&github, SignInStep::Wait { job }).await;
        assert_eq!(end, json!({ "problem": "failed" }));
        let gone = SignInStep::Wait {
            job: "another".to_owned(),
        };
        assert_eq!(
            signing.answer(&github, gone).await,
            json!({ "problem": "failed" })
        );
    });

    let none = Github::with_programs(None, None, dir.path());
    assert_eq!(
        wait(signing.answer(&none, SignInStep::Start {})),
        json!({ "problem": "no_gh" })
    );
}

fn a_sign_in_that_is_stopped_ends_gh() {
    let dir = Scratch::new("gh-sign-in-stopped");
    let answers = json!({ "login": { "before": ASKS_FOR_THE_CODE, "sleep_ms": 2_000 } });
    let github = Github::with_programs(Some(program(dir.path(), &answers)), None, dir.path());
    let signing = SignIns::default();
    wait(async {
        let started = signing.answer(&github, SignInStep::Start {}).await;
        let job = started["job"].as_str().unwrap().to_owned();
        let stop = SignInStep::Stop { job: job.clone() };
        assert_eq!(signing.answer(&github, stop).await, json!({ "ok": true }));
        let end = signing.answer(&github, SignInStep::Wait { job }).await;
        assert_eq!(end, json!({ "problem": "failed" }));
        tokio::time::sleep(Duration::from_secs(4)).await;
    });
    let calls = std::fs::read_to_string(dir.path().join(CALLS)).unwrap();
    assert!(!calls.contains(SLEPT), "gh went on: {calls}");
}
