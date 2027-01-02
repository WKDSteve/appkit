//! A repository of GitHub as the folder of an app: who is signed in and which repositories they have, an address a
//! person typed, the clone that is already there, and a new clone into a folder the person chose.
//!
//! **The hub never holds a token.** It asks through `gh api`, which signs the request itself with the login the person
//! gave `gh`; a clone gets it from `gh auth git-credential`, which `git` asks directly. So no answer, argument, address
//! or line of the log can carry one. What `gh` and `git` write to stderr is read for a [`Problem`] and goes no further.
//!
//! An address is only ever `https://github.com/<account>/<repo>` or `<account>/<repo>` ([`RepoAddress`]), taken apart
//! and built again here; nothing a person typed reaches a program as it was typed. No shell is started.
//!
//! The whole way from the click to the folder is [`Github::choose`]; it takes longer than a request may, so it runs as
//! one of [`Choices`], which the page asks for. Where nobody is signed in, the page can start the sign-in of `gh`
//! ([`SignIns`]). The kit has no routes for it: what a repository has to hold (a vault, an
//! export) and what happens to the folder is the app's to say. The page names no folder; the app asks for it with the
//! dialog of the system (`EditorOpener::pick_folder`).

mod choice;
mod signin;
pub use choice::{Choice, Choices, Progress, Step};
pub use signin::{SignInStep, SignIns};

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use appkit_core::child::{self, Environment, Leftovers, Output, Run, Start};
use serde::{Deserialize, Serialize};

const ADDRESS: &str = "https://github.com/";
/// One question to `gh`.
const ASK_TIMEOUT: Duration = Duration::from_secs(20);
/// A clone; a vault with recordings is large, and the line may be slow.
const CLONE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// How long the folder of a clone that failed is tried to be removed, and a finished one to be renamed: a program that
/// is being ended, or a virus scanner, can still hold a file of it.
const PATIENCE: Duration = Duration::from_secs(5);
/// Pages of 100 repositories.
const MAX_PAGES: usize = 10;
const PAGE: usize = 100;
/// The folders looked at below one root for a clone that is already there.
const MAX_FOLDERS: usize = 2000;
/// A `.git/config` is a few lines.
const MAX_CONFIG: u64 = 256 * 1024;
/// What `gh` is to print of each repository: the answer of GitHub is six kilobytes for each.
const REPO_FIELDS: &str = "[.[] | {name: .full_name, private, description, pushed_at}]";

/// A repository on github.com: two plain names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoAddress {
    account: String,
    repo: String,
}

impl RepoAddress {
    /// The repository a person named: `<account>/<repo>` or `https://github.com/<account>/<repo>`, the latter also with
    /// the `.git` or the one `/` at its end that a copied address has. Anything else is none: another host, a port, a
    /// name or password in the address, a page inside the repository.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let head = text.get(..ADDRESS.len());
        let path = if head.is_some_and(|h| h.eq_ignore_ascii_case(ADDRESS)) {
            let rest = &text[ADDRESS.len()..];
            let rest = rest.strip_suffix('/').unwrap_or(rest);
            rest.strip_suffix(".git").unwrap_or(rest)
        } else {
            text
        };
        let (account, repo) = path.split_once('/')?;
        (is_account(account) && is_repo(repo)).then(|| Self {
            account: account.to_owned(),
            repo: repo.to_owned(),
        })
    }

    #[must_use]
    pub fn repo(&self) -> &str {
        &self.repo
    }

    /// The name of the folder a clone gets; `None` when the system would read the name as something else (`con`,
    /// `name.`).
    #[must_use]
    pub fn folder(&self) -> Option<&str> {
        let stem = self.repo.split('.').next().unwrap_or_default();
        let stem = stem.to_ascii_lowercase();
        let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.ends_with(|c: char| c.is_ascii_digit()));
        (!device && !self.repo.ends_with('.')).then_some(self.repo.as_str())
    }

    /// Does this address of a remote (as `git` keeps it in its config, https or ssh) name this repository? GitHub does
    /// not tell upper and lower case apart.
    fn is_remote(&self, url: &str) -> bool {
        let lower = url.trim().to_ascii_lowercase();
        let path = if let Some(rest) = lower.strip_prefix("git@github.com:") {
            rest
        } else {
            let Some(rest) = ["https://", "ssh://"]
                .iter()
                .find_map(|s| lower.strip_prefix(s))
            else {
                return false;
            };
            let Some((host, path)) = rest.split_once('/') else {
                return false;
            };
            // A name or a token in front of the host is somebody's setup; it is compared without and never told.
            if host.rsplit('@').next() != Some("github.com") {
                return false;
            }
            path
        };
        let path = path.strip_suffix('/').unwrap_or(path);
        let path = path.strip_suffix(".git").unwrap_or(path);
        path == self.to_string().to_ascii_lowercase()
    }
}

impl fmt::Display for RepoAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.account, self.repo)
    }
}

fn is_account(name: &str) -> bool {
    (1..=100).contains(&name.len())
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn is_repo(name: &str) -> bool {
    (1..=100).contains(&name.len())
        && !matches!(name, "." | "..")
        // Windows does not tell the case apart: a folder ".GIT" is ".git"
        && !name.eq_ignore_ascii_case(".git")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// One repository of the list.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Repo {
    /// `<account>/<repo>`.
    pub name: String,
    pub private: bool,
    pub description: Option<String>,
    /// When it was changed last, as GitHub writes a time (UTC, ISO 8601).
    pub pushed_at: Option<String>,
}

/// Who is signed in, and what they can open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Account {
    pub login: String,
    /// The one changed last first: their own, those they work on with others, those of their organisations.
    pub repos: Vec<Repo>,
    /// There are more than the list holds; the others are reached by their address.
    pub more: bool,
}

/// Why GitHub could not be asked, or a repository not cloned. The page has a sentence for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// The program `gh` is not on this machine.
    NoGh,
    /// `gh` is there, and nobody is signed in with it (or the login ran out).
    SignedOut,
    Offline,
    RateLimited,
    /// Anything else `gh` says.
    Failed,
    /// The program `git` is not on this machine.
    NoGit,
    /// There is no such repository, or this login may not see it: GitHub does not tell the two apart.
    NotFound,
    /// The chosen folder already holds something with the name of the repository.
    Taken,
    /// The chosen folder is none on this machine, or cannot be written.
    Folder,
    /// The repository has a name this system cannot give a folder.
    Name,
}

impl Problem {
    /// The word of an answer.
    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            Self::NoGh => "no_gh",
            Self::SignedOut => "signed_out",
            Self::Offline => "offline",
            Self::RateLimited => "rate_limited",
            Self::Failed => "failed",
            Self::NoGit => "no_git",
            Self::NotFound => "not_found",
            Self::Taken => "taken",
            Self::Folder => "folder",
            Self::Name => "name",
        }
    }
}

/// Why there is no new clone: what went wrong, or the app's own reason why the repository is not what it needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloneError<E> {
    Problem(Problem),
    Refused(E),
}

impl<E> From<Problem> for CloneError<E> {
    fn from(problem: Problem) -> Self {
        Self::Problem(problem)
    }
}

/// GitHub, asked with the programs of this machine.
#[derive(Debug, Clone)]
pub struct Github {
    app: String,
    gh: Option<PathBuf>,
    git: Option<PathBuf>,
    /// In front of `<account>/<repo>.git`, and the one protocol `git` may speak.
    base: String,
    protocol: &'static str,
}

impl Github {
    /// With the `gh` and `git` of `PATH`; `app` names who asks in the log (`tasks-hub`).
    #[must_use]
    pub fn new(app: impl Into<String>) -> Self {
        let path = std::env::var_os("PATH");
        Self {
            app: app.into(),
            gh: on_path("gh", path.as_deref()),
            git: on_path("git", path.as_deref()),
            base: ADDRESS.to_owned(),
            protocol: "https",
        }
    }

    /// For tests: these programs, and repositories below a folder of this machine instead of github.com.
    #[doc(hidden)]
    #[must_use]
    pub fn with_programs(gh: Option<PathBuf>, git: Option<PathBuf>, repos: &Path) -> Self {
        Self {
            app: "test".to_owned(),
            gh,
            git,
            base: format!("{}/", repos.display()).replace('\\', "/"),
            protocol: "file",
        }
    }

    /// Who is signed in and which repositories they can open.
    ///
    /// # Errors
    ///
    /// The [`Problem`]: no `gh`, nobody signed in, no network, asked too often.
    pub async fn account(&self) -> Result<Account, Problem> {
        #[derive(Deserialize)]
        struct User {
            login: String,
        }
        let user: User = self.ask(&["user", "--jq", "{login}"]).await?;
        let mut repos: Vec<Repo> = Vec::new();
        for page in 1..=MAX_PAGES {
            let path = format!("user/repos?per_page={PAGE}&sort=pushed&page={page}");
            let part: Vec<Repo> = self.ask(&[&path, "--jq", REPO_FIELDS]).await?;
            let last = part.len() < PAGE;
            // Two pages asked one after the other can both hold a repository that moved up in between.
            for repo in part {
                if RepoAddress::parse(&repo.name).is_some()
                    && !repos.iter().any(|r| r.name == repo.name)
                {
                    repos.push(repo);
                }
            }
            if last {
                return Ok(Account {
                    login: user.login,
                    repos,
                    more: false,
                });
            }
        }
        Ok(Account {
            login: user.login,
            repos,
            more: true,
        })
    }

    async fn ask<T: serde::de::DeserializeOwned>(&self, args: &[&str]) -> Result<T, Problem> {
        let gh = self.gh.as_ref().ok_or(Problem::NoGh)?;
        let start = Start::new(format!("{} gh api", self.app), gh)
            .args(["api", "--hostname", "github.com", "--method", "GET"])
            .args(args)
            .env(environment());
        let out = child::run(Run {
            start,
            stdin: Vec::new(),
            timeout: ASK_TIMEOUT,
            max_stdout: 4 * 1024 * 1024,
            max_stderr: 64 * 1024,
            leftovers: Leftovers::End,
        })
        .await
        .map_err(|_| Problem::Failed)?;
        if out.code != Some(0) {
            return Err(problem_of(&out));
        }
        serde_json::from_slice(&out.stdout).map_err(|_| Problem::Failed)
    }

    /// Clone a repository into `parent`, in a folder named like it, and give back that folder.
    ///
    /// Nothing that exists is touched: with something of that name in `parent` it is [`Problem::Taken`]. The clone is
    /// made in a folder of its own beside it and gets its name last, after `check` found in it what the app needs; a
    /// clone that fails, is refused or is given up (the future is dropped) leaves nothing behind.
    ///
    /// `git` asks for nothing: a private repository opens with the login of `gh` or with what `git` already has.
    ///
    /// # Errors
    ///
    /// The [`Problem`], or what `check` says.
    pub async fn clone_into<E, F>(
        &self,
        address: &RepoAddress,
        parent: &Path,
        check: F,
    ) -> Result<PathBuf, CloneError<E>>
    where
        E: Send + 'static,
        F: FnOnce(&Path) -> Result<(), E> + Send + 'static,
    {
        let git = self.git.as_ref().ok_or(Problem::NoGit)?;
        let name = address.folder().ok_or(Problem::Name)?;
        if !child::local_absolute(parent) || !parent.is_dir() {
            return Err(Problem::Folder.into());
        }
        let target = parent.join(name);
        if exists(&target) {
            return Err(Problem::Taken.into());
        }
        let staging = Staging::new(parent, name).ok_or(Problem::Folder)?;
        let out = child::run(Run {
            start: self.clone_command(git, address, &staging.0),
            stdin: Vec::new(),
            timeout: CLONE_TIMEOUT,
            max_stdout: 1024 * 1024,
            max_stderr: 1024 * 1024,
            leftovers: Leftovers::End,
        })
        .await;
        let failed = match out {
            Ok(out) if out.code == Some(0) => None,
            Ok(out) => Some(problem_of(&out)),
            Err(_) => Some(Problem::Failed),
        };
        if let Some(problem) = failed {
            staging.remove().await;
            return Err(problem.into());
        }
        // The check runs on a thread that dropping this future does not stop; it learns of it here.
        let given_up = Arc::new(AtomicBool::new(false));
        let _on_drop = SetOnDrop(Arc::clone(&given_up));
        blocking(move || {
            if let Err(why) = check(&staging.0) {
                staging.remove_now();
                return Err(CloneError::Refused(why));
            }
            if given_up.load(Ordering::SeqCst) {
                staging.remove_now();
                return Err(CloneError::Problem(Problem::Failed));
            }
            staging.become_folder(&target, &given_up)?;
            Ok(target)
        })
        .await
        .unwrap_or(Err(CloneError::Problem(Problem::Failed)))
    }

    fn clone_command(&self, git: &Path, address: &RepoAddress, into: &Path) -> Start {
        let mut start = Start::new(format!("{} git clone", self.app), git)
            // What the person set up for their own work does not run in a repository they only just chose: no hooks,
            // no file watcher.
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
            ]);
        if let Some(helper) = self.gh.as_deref().and_then(credential_helper) {
            start = start
                .args(["-c", "credential.https://github.com.helper="])
                .arg("-c")
                .arg(format!("credential.https://github.com.helper={helper}"));
        }
        let Environment::Inherited { mut set, remove } = environment() else {
            return start;
        };
        set.extend(
            [
                ("GIT_TERMINAL_PROMPT", "0"),
                // The credential manager of Git for Windows opens a window to sign in otherwise.
                ("GCM_INTERACTIVE", "never"),
                ("GIT_ALLOW_PROTOCOL", self.protocol),
                // What git says is read for the problem.
                ("LC_ALL", "C"),
            ]
            .map(|(k, v)| (OsString::from(k), OsString::from(v))),
        );
        start
            .args(["clone", "--quiet", "--no-recurse-submodules", "--template="])
            .arg("--")
            .arg(format!("{}{address}.git", self.base))
            .arg(into)
            .env(Environment::Inherited { set, remove })
    }
}

/// `gh` and `git` need the environment of the person to find their login and settings. They ask nothing, and they write
/// no protocol of their requests.
fn environment() -> Environment {
    Environment::Inherited {
        set: [
            ("GH_PROMPT_DISABLED", "1"),
            ("GH_NO_UPDATE_NOTIFIER", "1"),
            ("NO_COLOR", "1"),
        ]
        .map(|(k, v)| (k.into(), v.into()))
        .into(),
        remove: [
            "GH_DEBUG",
            "DEBUG",
            "GH_FORCE_TTY",
            "CLICOLOR_FORCE",
            // A window that asks for a password.
            "GIT_ASKPASS",
            "SSH_ASKPASS",
            "GIT_TRACE",
            "GIT_TRACE_CURL",
            "GIT_CURL_VERBOSE",
            // The repository a hub was started in, when a hook of git started it.
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ]
        .map(Into::into)
        .into(),
    }
}

/// `gh` as the program `git` asks for the login, as `gh auth setup-git` writes it. Only with a path that means nothing
/// else to `git`, which reads the line as a command.
fn credential_helper(gh: &Path) -> Option<String> {
    let path = gh.to_str()?.replace('\\', "/");
    (!path.contains(['\'', '\n', '\r'])).then(|| format!("!'{path}' auth git-credential"))
}

/// What went wrong, from the output of `gh` or `git`.
fn problem_of(out: &Output) -> Problem {
    problem_in(&String::from_utf8_lossy(&out.stderr))
}

/// What went wrong, from the words of `gh` or `git`.
fn problem_in(stderr: &str) -> Problem {
    let said = stderr.to_ascii_lowercase();
    let says = |words: &[&str]| words.iter().any(|w| said.contains(w));
    if says(&["rate limit", "http 429"]) {
        Problem::RateLimited
    } else if says(&["http 401", "gh auth login", "bad credentials"]) {
        Problem::SignedOut
    } else if says(&[
        "error connecting to",
        "could not resolve host",
        "no such host",
        "failed to connect",
        "couldn't connect",
        "connection timed out",
        "network is unreachable",
    ]) {
        Problem::Offline
    } else if says(&[
        "http 404",
        "repository not found",
        "not found",
        "does not exist",
        "does not appear to be a git repository",
        // Git was asked for a login it does not have: the repository is private or not there.
        "could not read username",
        "terminal prompts disabled",
        "authentication failed",
    ]) {
        Problem::NotFound
    } else {
        Problem::Failed
    }
}

/// A folder below one of `roots`, or one of them, that is a clone of this repository. Only the `config` of git is read;
/// no program is started and no link is followed.
#[must_use]
pub fn find_clone(address: &RepoAddress, roots: &[PathBuf]) -> Option<PathBuf> {
    let is_it = |dir: &Path| origin_of(dir).is_some_and(|url| address.is_remote(&url));
    roots
        .iter()
        .filter(|root| child::local_absolute(root))
        .find_map(|root| {
            if is_it(root) {
                return Some(root.clone());
            }
            let mut found: Vec<PathBuf> = std::fs::read_dir(root)
                .ok()?
                .take(MAX_FOLDERS)
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
                .map(|entry| entry.path())
                .filter(|dir| is_it(dir))
                .collect();
            // Two clones of one repository: the one with its name, else the first by name.
            found.sort();
            let named = found.iter().position(|dir| {
                dir.file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case(address.repo()))
            });
            (!found.is_empty()).then(|| found.swap_remove(named.unwrap_or(0)))
        })
}

/// The `url` of `[remote "origin"]` in the config of a clone.
fn origin_of(dir: &Path) -> Option<String> {
    let config = dir.join(".git").join("config");
    let meta = std::fs::symlink_metadata(&config).ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG {
        return None;
    }
    let text = std::fs::read_to_string(&config).ok()?;
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == "[remote \"origin\"]";
        } else if inside
            && let Some((key, value)) = line.split_once('=')
            && key.trim().eq_ignore_ascii_case("url")
        {
            return Some(value.trim().trim_matches('"').to_owned());
        }
    }
    None
}

/// A program of this name in a folder of `path` (the value of `PATH`) that is an absolute folder of this machine: an
/// empty or relative entry, which some systems read as the current folder, is passed over, so a file planted in the
/// folder the hub happens to run in is never started.
fn on_path(name: &str, path: Option<&OsStr>) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(path?)
        .filter(|dir| child::local_absolute(dir))
        .map(|dir| dir.join(&file))
        .find(|candidate| candidate.is_file())
}

/// Is there anything of this name, a broken link included?
fn exists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(work).await.ok()
}

/// Try until it works or [`PATIENCE`] is over.
fn patiently(mut work: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + PATIENCE;
    loop {
        if work() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The folder a clone is made in: new, ours, and gone when it did not get its name.
struct Staging(PathBuf);

/// Raises its flag when it is dropped, with the future that holds it.
struct SetOnDrop(Arc<AtomicBool>);

impl Drop for SetOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl Staging {
    fn new(parent: &Path, name: &str) -> Option<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        // A folder somebody left is stepped over, never used.
        (0..100).find_map(|_| {
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let dir = parent.join(format!(".{name}.cloning-{}-{n}", std::process::id()));
            std::fs::create_dir(&dir).ok().map(|()| Self(dir))
        })
    }

    fn remove_now(self) {
        remove(&self.0);
        std::mem::forget(self);
    }

    async fn remove(self) {
        let _ = blocking(move || self.remove_now()).await;
    }

    /// Give it its name, unless something of that name came in the meantime. A clone given up while it
    /// was renamed (`given_up`) is removed again.
    fn become_folder(self, target: &Path, given_up: &AtomicBool) -> Result<(), Problem> {
        let mut taken = false;
        let done = patiently(|| {
            taken = exists(target);
            taken || std::fs::rename(&self.0, target).is_ok()
        });
        if done && !taken {
            std::mem::forget(self);
            if given_up.load(Ordering::SeqCst) {
                remove(target);
                return Err(Problem::Failed);
            }
            return Ok(());
        }
        self.remove_now();
        Err(if taken {
            Problem::Taken
        } else {
            Problem::Folder
        })
    }
}

impl Drop for Staging {
    /// The clone was given up while `git` worked: it is being ended, so the folder is removed beside the runtime.
    fn drop(&mut self) {
        let dir = std::mem::take(&mut self.0);
        std::thread::spawn(move || remove(&dir));
    }
}

fn remove(dir: &Path) {
    patiently(|| {
        let _ = std::fs::remove_dir_all(dir);
        !exists(dir)
    });
}

#[cfg(test)]
mod tests {
    use appkit_scratch::Scratch;

    use super::*;

    #[test]
    fn a_hub_started_from_a_git_hook_clones_into_no_other_repository() {
        let Environment::Inherited { remove, .. } = environment() else {
            panic!("gh and git need the environment of the person");
        };
        for name in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ] {
            assert!(remove.iter().any(|r| r == name), "{name}");
        }
    }

    fn address(text: &str) -> RepoAddress {
        RepoAddress::parse(text).unwrap()
    }

    #[test]
    fn an_address_is_one_of_github_or_none() {
        #[derive(Deserialize)]
        struct Good {
            text: String,
            repo: String,
        }
        #[derive(Deserialize)]
        struct Cases {
            good: Vec<Good>,
            bad: Vec<String>,
        }
        let cases: Cases =
            serde_json::from_str(include_str!("../../../schemas/repo-address.cases.json")).unwrap();
        assert!(cases.good.len() > 5 && cases.bad.len() > 40);
        for case in cases.good {
            assert_eq!(
                RepoAddress::parse(&case.text).map(|a| a.to_string()),
                Some(case.repo),
                "{:?}",
                case.text
            );
        }
        for text in cases.bad {
            assert_eq!(RepoAddress::parse(&text), None, "{text:?}");
        }
        let long = "a".repeat(101);
        assert_eq!(RepoAddress::parse(&format!("{long}/b")), None);
        assert_eq!(RepoAddress::parse(&format!("a/{long}")), None);
    }

    /// The page holds a sentence for each word of the file (`ui-kit/src/github.test.ts`).
    #[test]
    fn the_words_of_the_problems_are_those_the_page_has_a_sentence_for() {
        // A chain, not a list: a new problem does not compile before it has its place here.
        fn after(problem: Problem) -> Option<Problem> {
            match problem {
                Problem::NoGh => Some(Problem::SignedOut),
                Problem::SignedOut => Some(Problem::Offline),
                Problem::Offline => Some(Problem::RateLimited),
                Problem::RateLimited => Some(Problem::Failed),
                Problem::Failed => Some(Problem::NoGit),
                Problem::NoGit => Some(Problem::NotFound),
                Problem::NotFound => Some(Problem::Taken),
                Problem::Taken => Some(Problem::Folder),
                Problem::Folder => Some(Problem::Name),
                Problem::Name => None,
            }
        }
        let words: Vec<&str> = std::iter::successors(Some(Problem::NoGh), |p| after(*p))
            .map(Problem::word)
            .collect();
        let shared: Vec<&str> =
            serde_json::from_str(include_str!("../../../schemas/github-problems.json")).unwrap();
        assert_eq!(words, shared);
    }

    #[test]
    fn a_clone_given_up_while_it_is_renamed_does_not_keep_its_name() {
        let dir = Scratch::new("github-renamed-late");
        let target = dir.path().join("notes");
        let staging = Staging::new(dir.path(), "notes").unwrap();
        std::fs::write(staging.0.join("file"), "x").unwrap();
        // as if the future was dropped between the last look at the flag and the end of the rename
        let done = staging.become_folder(&target, &AtomicBool::new(true));
        assert_eq!(done, Err(Problem::Failed));
        assert!(!target.exists(), "left behind");
    }

    #[test]
    fn a_name_the_system_reads_as_something_else_is_no_folder() {
        assert_eq!(address("a/.github").folder(), Some(".github"));
        assert_eq!(address("a/console").folder(), Some("console"));
        assert_eq!(address("a/company").folder(), Some("company"));
        for name in ["con", "NUL.txt", "com1", "lpt9.x", "name."] {
            assert_eq!(address(&format!("a/{name}")).folder(), None, "{name}");
        }
    }

    #[test]
    fn the_remote_of_a_clone_is_told_in_every_form_git_keeps() {
        let repo = address("Some/Repo");
        for url in [
            "https://github.com/some/repo",
            "https://github.com/Some/Repo.git",
            "https://name:secret@github.com/some/repo.git",
            "git@github.com:some/repo.git",
            "ssh://git@github.com/some/repo/",
        ] {
            assert!(repo.is_remote(url), "{url}");
        }
        for url in [
            "https://github.com/some/repo2",
            "https://example.com/some/repo",
            "https://github.com@example.com/some/repo",
            "git@example.com:some/repo.git",
            "E:/some/repo",
            "",
        ] {
            assert!(!repo.is_remote(url), "{url}");
        }
    }

    fn clone_of(dir: &Path, url: &str) {
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(
            dir.join(".git/config"),
            format!(
                "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = https://github.com/up/stream\n\
                 [remote \"origin\"]\n\turl = {url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n"
            ),
        )
        .unwrap();
    }

    #[test]
    fn a_clone_that_is_there_is_found_below_a_root_or_as_one() {
        let dir = Scratch::new("github-find");
        let root = dir.path().to_path_buf();
        clone_of(&root.join("aaa"), "https://github.com/me/notes.git");
        clone_of(&root.join("notes"), "git@github.com:me/notes.git");
        clone_of(&root.join("other"), "https://github.com/me/other");
        std::fs::create_dir(root.join("plain")).unwrap();
        let roots = [root.clone()];
        assert_eq!(
            find_clone(&address("me/Notes"), &roots),
            Some(root.join("notes")),
            "the one with its name goes first"
        );
        assert_eq!(
            find_clone(&address("me/other"), &[root.join("other")]),
            Some(root.join("other"))
        );
        assert_eq!(find_clone(&address("me/none"), &roots), None);
        assert_eq!(
            find_clone(&address("up/stream"), &roots),
            None,
            "only origin says what a clone is of"
        );
        assert_eq!(
            find_clone(&address("me/other"), &[PathBuf::from("other")]),
            None
        );
    }

    fn said(code: i32, stderr: &str) -> Problem {
        problem_of(&Output {
            code: Some(code),
            stdout: Vec::new(),
            stderr: stderr.as_bytes().to_vec(),
        })
    }

    #[test]
    fn the_words_of_gh_and_git_become_a_problem() {
        for (text, problem) in [
            ("To get started with GitHub CLI, please run:  gh auth login", Problem::SignedOut),
            ("gh: Bad credentials (HTTP 401)", Problem::SignedOut),
            ("gh: API rate limit exceeded for user ID 1. (HTTP 403)", Problem::RateLimited),
            ("error connecting to api.github.com\ncheck your internet connection", Problem::Offline),
            ("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", Problem::Offline),
            ("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found", Problem::NotFound),
            ("fatal: could not read Username for 'https://github.com': terminal prompts disabled", Problem::NotFound),
            ("something new", Problem::Failed),
        ] {
            assert_eq!(said(1, text), problem, "{text}");
        }
    }

    #[test]
    fn the_command_of_a_clone_holds_no_shell_and_ends_its_options() {
        let dir = Scratch::new("github-command");
        let github = Github {
            base: ADDRESS.to_owned(),
            protocol: "https",
            ..Github::with_programs(Some(PathBuf::from("C:\\p f\\gh.exe")), None, dir.path())
        };
        let start = github.clone_command(Path::new("git"), &address("a/b"), Path::new("into"));
        let shown = format!("{start:?}");
        assert!(
            shown.contains(r#""--", "https://github.com/a/b.git", "into"]"#),
            "{shown}"
        );
        for part in [
            "!'C:/p f/gh.exe' auth git-credential",
            r#"("GIT_ALLOW_PROTOCOL", "https")"#,
            r#"("GCM_INTERACTIVE", "never")"#,
            r#"("GIT_TERMINAL_PROMPT", "0")"#,
            "core.hooksPath=/dev/null",
        ] {
            assert!(shown.contains(part), "{part} in {shown}");
        }
        assert_eq!(credential_helper(Path::new("/o'x/gh")), None);
    }

    #[test]
    fn a_program_is_taken_from_an_absolute_folder_of_path_only() {
        let dir = Scratch::new("github-path");
        let file = format!("gh{}", std::env::consts::EXE_SUFFIX);
        std::fs::write(dir.path().join(&file), "").unwrap();
        let path = std::env::join_paths([Path::new(""), Path::new("."), dir.path()]).unwrap();
        assert_eq!(on_path("gh", Some(&path)), Some(dir.path().join(&file)));
        assert_eq!(on_path("gh", Some(OsStr::new("."))), None);
        assert_eq!(on_path("gh", None), None);
    }
}
