//! The sign-in of `gh`, started by a click in the page. `gh` asks GitHub for a one-time code and waits until the person
//! typed it on [`github.com/login/device`](https://github.com/login/device) in their own browser; the login then stays
//! with `gh`, where a sign-in in a terminal puts it too.
//!
//! **The hub reads one thing of what `gh` says: the code**, and only in the form GitHub gives it. The page shows it
//! beside the address, which is the page's own text and never one that a program printed. Nothing else is handed on or
//! logged. The command is fixed: nothing of a request reaches it.
//!
//! It takes as long as the person needs, so it runs like a choice ([`Choices`]): it ends, and `gh` with it, when the
//! page stops it, when nobody asks for it any more, and when the code ran out.

use std::time::Duration;

use appkit_core::child::{self, Leftovers, Run, Start, Stream};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::{environment, problem_in, Choices, Github, Problem, Progress};

/// A code of GitHub is good for 15 minutes.
const TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// How long the page waits for the code: below `Limits::request_timeout`.
const CODE_WAIT: Duration = Duration::from_secs(15);

/// What the page asks of a sign-in: `{ "step": "start" }`, `{ "step": "wait", "job" }` or `{ "step": "stop", "job" }`,
/// and nothing else in it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "step", rename_all = "snake_case", deny_unknown_fields)]
pub enum SignInStep {
    Start {},
    Wait { job: String },
    Stop { job: String },
}

/// The sign-in that runs now; a new one ends the one before it.
#[derive(Default)]
pub struct SignIns {
    jobs: Choices<Result<(), Problem>>,
}

impl SignIns {
    /// The answer of the route of the app.
    ///
    /// `start`: `job` and `code`, what the person types on github.com. `wait` (up to 15 s): `state` is `working` (ask
    /// again) or `done`. Each may be `problem`, one word, instead.
    pub async fn answer(&self, github: &Github, step: SignInStep) -> Value {
        match step {
            SignInStep::Start {} => self
                .start(github.clone())
                .await
                .unwrap_or_else(|problem| json!({ "problem": problem.word() })),
            SignInStep::Wait { job } => match self.jobs.wait(&job).await {
                Progress::Working => json!({ "state": "working" }),
                Progress::Ended(Ok(())) => json!({ "state": "done" }),
                Progress::Ended(Err(problem)) => json!({ "problem": problem.word() }),
                Progress::Unknown => json!({ "problem": Problem::Failed.word() }),
            },
            SignInStep::Stop { job } => {
                self.jobs.stop(&job);
                json!({ "ok": true })
            }
        }
    }

    async fn start(&self, github: Github) -> Result<Value, Problem> {
        let (tell, told) = oneshot::channel();
        let job = self
            .jobs
            .start(async move { github.sign_in(tell).await })
            .map_err(|_| Problem::Failed)?;
        match tokio::time::timeout(CODE_WAIT, told).await {
            Ok(Ok(code)) => Ok(json!({ "job": job, "code": code })),
            // It ended without a code: why, is its end.
            Ok(Err(_)) => match self.jobs.wait(&job).await {
                Progress::Ended(Err(problem)) => Err(problem),
                _ => Err(Problem::Failed),
            },
            Err(_) => {
                self.jobs.stop(&job);
                Err(Problem::Offline)
            }
        }
    }
}

impl Github {
    /// Let `gh` sign in; `tell` gets the code for the person. Dropping the future ends `gh`.
    async fn sign_in(&self, tell: oneshot::Sender<String>) -> Result<(), Problem> {
        let gh = self.gh.as_ref().ok_or(Problem::NoGh)?;
        let start = Start::new(format!("{} gh auth login", self.app), gh)
            .args(["auth", "login", "--web", "--hostname", "github.com"])
            .args(["--git-protocol", "https", "--skip-ssh-key"])
            .env(environment());
        let mut tell = Some(tell);
        let mut said = String::new();
        let code = child::run_lines(
            Run {
                start,
                // Without a terminal `gh` asks nothing and opens no browser of its own.
                stdin: Vec::new(),
                timeout: TIMEOUT,
                max_stdout: 64 * 1024,
                max_stderr: 64 * 1024,
                leftovers: Leftovers::End,
            },
            |stream, line| {
                if stream != Stream::Stderr {
                    return;
                }
                if let Some(code) = code_in(line) {
                    if let Some(tell) = tell.take() {
                        let _ = tell.send(code.to_owned());
                    }
                } else {
                    said.push_str(line);
                    said.push('\n');
                }
            },
        )
        .await
        .map_err(|_| Problem::Failed)?;
        if code == Some(0) {
            Ok(())
        } else {
            Err(problem_in(&said))
        }
    }
}

/// The one-time code in a line of `gh` (`! First copy your one-time code: 1A2B-3C4D`): two groups of four capital
/// letters or digits. Anything else there is none.
fn code_in(line: &str) -> Option<&str> {
    let (_, code) = line.split_once("one-time code: ")?;
    let code = code.trim_end();
    let group = |g: &str| {
        g.len() == 4
            && g.bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    };
    code.split_once('-')
        .is_some_and(|(a, b)| group(a) && group(b))
        .then_some(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_code_in_the_form_of_github_is_one() {
        assert_eq!(
            code_in("! First copy your one-time code: 1A2B-3C4D"),
            Some("1A2B-3C4D")
        );
        for line in [
            "! First copy your one-time code: gho_madeUpForThisTest",
            "! First copy your one-time code: 1a2b-3c4d",
            "! First copy your one-time code: 1A2B-3C4D-5E6F",
            "! First copy your one-time code: 1A2B-3C4D then go to https://example.com",
            "! First copy your one-time code: \u{1b}[1m1A2B-3C4D",
            "! First copy your one-time code: 1A2B-3C4",
            "! First copy your one-time code: ",
            "1A2B-3C4D",
        ] {
            assert_eq!(code_in(line), None, "{line:?}");
        }
    }

    #[test]
    fn a_request_says_its_step_and_nothing_more() {
        let parse = |body: &str| serde_json::from_str::<SignInStep>(body).ok();
        assert_eq!(parse(r#"{"step":"start"}"#), Some(SignInStep::Start {}));
        assert_eq!(
            parse(r#"{"step":"wait","job":"a"}"#),
            Some(SignInStep::Wait {
                job: "a".to_owned()
            })
        );
        for body in [
            "{}",
            r#"{"step":"login"}"#,
            r#"{"step":"wait"}"#,
            r#"{"step":"start","hostname":"example.com"}"#,
            r#"{"step":"stop","job":"a","scopes":"repo"}"#,
        ] {
            assert_eq!(parse(body), None, "{body}");
        }
    }
}
