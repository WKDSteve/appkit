//! A person's choice of a repository, from the click to the folder: the clone that is there, the dialog for the
//! folder, the new clone. It takes as long as the person and the line need, which is longer than a request may
//! (`Limits::request_timeout`), so a route starts it and the page asks for its end ([`Choices`]).

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use appkit_core::authn::Secret;
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio::task::AbortHandle;
use tokio::time::Instant;

use super::{blocking, find_clone, CloneError, Github, Problem, RepoAddress};

/// How long one question for the end of a choice waits: well below `Limits::request_timeout`.
const WAIT: Duration = Duration::from_secs(15);
/// A choice nobody asks for any more (the page was closed) ends after this.
const ABANDONED: Duration = Duration::from_secs(60);

/// What the person said about the repository they chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Nothing yet: a clone that is there is proposed, else a new one is made.
    Choose,
    /// The clone that is there.
    Existing,
    /// A new one, whatever is there.
    Clone,
}

impl Step {
    /// The word of a request.
    #[must_use]
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "choose" => Some(Self::Choose),
            "existing" => Some(Self::Existing),
            "clone" => Some(Self::Clone),
            _ => None,
        }
    }
}

/// What came of a choice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    /// The clone, new or there before; its content passed the check.
    Folder(PathBuf),
    /// There is one already: its folder in words for the person (the last two names of its path).
    Existing(String),
    /// The dialog was closed.
    Cancelled,
    /// The problem, or the app's own word for why the repository is not what it needs.
    Failed(CloneError<String>),
}

impl Choice {
    /// The answer of a route. Of a folder it says only that there is one (`state: "done"`): whether the page may know
    /// more is the app's to say, which adds it.
    #[must_use]
    pub fn answer(&self) -> Value {
        match self {
            Self::Folder(_) => json!({ "state": "done" }),
            Self::Existing(at) => json!({ "state": "existing", "where": at }),
            Self::Cancelled => json!({ "state": "cancelled" }),
            Self::Failed(CloneError::Problem(problem)) => {
                json!({ "state": "failed", "problem": problem.word() })
            }
            Self::Failed(CloneError::Refused(reason)) => {
                json!({ "state": "failed", "problem": "refused", "reason": reason })
            }
        }
    }
}

impl From<Problem> for Choice {
    fn from(problem: Problem) -> Self {
        Self::Failed(problem.into())
    }
}

impl Github {
    /// Go from a repository to its folder. `roots` are the folders a clone is looked for in ([`find_clone`]), `pick`
    /// shows the dialog of the system (it blocks; `None`: closed), and `check` says in one word why a folder is not
    /// what the app needs. A clone that was there is only read, whatever the check says.
    pub async fn choose<P, C>(
        &self,
        address: &RepoAddress,
        step: Step,
        roots: Vec<PathBuf>,
        pick: P,
        check: C,
    ) -> Choice
    where
        P: FnOnce() -> Result<Option<PathBuf>, String> + Send + 'static,
        C: FnOnce(&Path) -> Result<(), String> + Send + 'static,
    {
        if step != Step::Clone {
            let wanted = address.clone();
            let found = blocking(move || find_clone(&wanted, &roots))
                .await
                .flatten();
            match (step, found) {
                (Step::Existing, None) => return Problem::NotFound.into(),
                (Step::Existing, Some(folder)) => {
                    return blocking(move || match check(&folder) {
                        Ok(()) => Choice::Folder(folder),
                        Err(why) => Choice::Failed(CloneError::Refused(why)),
                    })
                    .await
                    .unwrap_or_else(|| Problem::Failed.into());
                }
                (_, Some(folder)) => return Choice::Existing(words(&folder)),
                (_, None) => {}
            }
        }
        // Said before the person is asked for a folder.
        if self.git.is_none() {
            return Problem::NoGit.into();
        }
        if address.folder().is_none() {
            return Problem::Name.into();
        }
        let parent = match blocking(pick).await {
            Some(Ok(Some(parent))) => parent,
            Some(Ok(None)) => return Choice::Cancelled,
            Some(Err(_)) | None => return Problem::Failed.into(),
        };
        match self.clone_into(address, &parent, check).await {
            Ok(folder) => Choice::Folder(folder),
            Err(error) => Choice::Failed(error),
        }
    }
}

/// The last two names of a folder.
fn words(folder: &Path) -> String {
    let names: Vec<_> = folder
        .components()
        .filter(|c| matches!(c, std::path::Component::Normal(_)))
        .map(|c| c.as_os_str().to_string_lossy())
        .collect();
    names[names.len().saturating_sub(2)..].join("/")
}

/// The choice that runs now. A new one ends the one before it: a page that was loaded again starts afresh.
pub struct Choices<T> {
    now: Mutex<Option<Running<T>>>,
}

struct Running<T> {
    id: String,
    end: watch::Receiver<Option<T>>,
    asked: Arc<Mutex<Instant>>,
    work: AbortHandle,
}

/// What a page that asks for a choice is told.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Progress<T> {
    /// Not yet: ask again.
    Working,
    Ended(T),
    /// There is no such choice (any more).
    Unknown,
}

impl<T> Default for Choices<T> {
    fn default() -> Self {
        Self {
            now: Mutex::new(None),
        }
    }
}

impl<T: Clone + Send + Sync + 'static> Choices<T> {
    /// Start `work` and give back the name to ask for it by. It is dropped, and with it the clone on its way, when it
    /// is stopped, when another one starts, and when nobody has asked for it for a minute.
    ///
    /// # Errors
    ///
    /// When the system has no random numbers.
    pub fn start(&self, work: impl Future<Output = T> + Send + 'static) -> Result<String, String> {
        let id = Secret::generate(16).map_err(|e| e.to_string())?.to_hex();
        let (say, end) = watch::channel(None);
        let asked = Arc::new(Mutex::new(Instant::now()));
        let seen = Arc::clone(&asked);
        let work = tokio::spawn(async move {
            tokio::select! {
                done = work => { let _ = say.send(Some(done)); }
                () = until_abandoned(&seen) => {}
            }
        })
        .abort_handle();
        let next = Running {
            id: id.clone(),
            end,
            asked,
            work,
        };
        if let Some(before) = lock(&self.now).replace(next) {
            before.work.abort();
        }
        Ok(id)
    }

    /// Wait a while for the end of a choice.
    pub async fn wait(&self, id: &str) -> Progress<T> {
        let (mut end, asked) = match lock(&self.now).as_ref().filter(|r| r.id == id) {
            Some(running) => (running.end.clone(), Arc::clone(&running.asked)),
            None => return Progress::Unknown,
        };
        *lock(&asked) = Instant::now();
        let got = match tokio::time::timeout(WAIT, end.wait_for(Option::is_some)).await {
            Ok(Ok(done)) => done.clone().map_or(Progress::Unknown, Progress::Ended),
            Ok(Err(_)) => Progress::Unknown,
            Err(_) => Progress::Working,
        };
        *lock(&asked) = Instant::now();
        got
    }

    /// The person does not want it any more.
    pub fn stop(&self, id: &str) {
        let mut now = lock(&self.now);
        if now.as_ref().is_some_and(|r| r.id == id)
            && let Some(running) = now.take()
        {
            running.work.abort();
        }
    }
}

async fn until_abandoned(asked: &Mutex<Instant>) {
    loop {
        let end = *lock(asked) + ABANDONED;
        if Instant::now() >= end {
            return;
        }
        tokio::time::sleep_until(end).await;
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Says when it is dropped.
    struct Guard(Arc<std::sync::atomic::AtomicBool>);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    fn endless() -> (
        Arc<std::sync::atomic::AtomicBool>,
        impl Future<Output = u8> + Send + 'static,
    ) {
        let gone = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let guard = Guard(Arc::clone(&gone));
        (gone, async move {
            let _guard = guard;
            std::future::pending::<u8>().await
        })
    }

    async fn settle() {
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
    }

    fn is(gone: &std::sync::atomic::AtomicBool) -> bool {
        gone.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[tokio::test(start_paused = true)]
    async fn a_choice_is_asked_for_until_it_ends() {
        let choices = Choices::default();
        let id = choices
            .start(async {
                tokio::time::sleep(Duration::from_secs(290)).await;
                7_u8
            })
            .unwrap();
        let mut asked = 0;
        let end = loop {
            match choices.wait(&id).await {
                Progress::Working => asked += 1,
                other => break other,
            }
        };
        assert_eq!(end, Progress::Ended(7));
        assert_eq!(asked, 19, "15 seconds each");
        // Whoever missed the answer gets it again.
        assert_eq!(choices.wait(&id).await, Progress::Ended(7));
        assert_eq!(choices.wait("another").await, Progress::Unknown);
    }

    #[tokio::test(start_paused = true)]
    async fn a_choice_nobody_asks_for_ends() {
        let choices = Choices::default();
        let (gone, work) = endless();
        let id = choices.start(work).unwrap();
        settle().await;
        assert_eq!(choices.wait(&id).await, Progress::Working);
        tokio::time::sleep(Duration::from_secs(55)).await;
        assert!(!is(&gone));
        tokio::time::sleep(Duration::from_secs(10)).await;
        settle().await;
        assert!(is(&gone));
        assert_eq!(choices.wait(&id).await, Progress::Unknown);
    }

    #[tokio::test(start_paused = true)]
    async fn a_choice_ends_when_it_is_stopped_or_another_starts() {
        let choices = Choices::default();
        let (first_gone, first) = endless();
        let first = choices.start(first).unwrap();
        settle().await;
        let (second_gone, second) = endless();
        let second = choices.start(second).unwrap();
        settle().await;
        assert!(is(&first_gone) && !is(&second_gone));
        assert_eq!(choices.wait(&first).await, Progress::Unknown);
        choices.stop(&first);
        settle().await;
        assert!(!is(&second_gone), "a late stop of the first one");
        choices.stop(&second);
        settle().await;
        assert!(is(&second_gone));
        assert_eq!(choices.wait(&second).await, Progress::Unknown);
    }

    #[test]
    fn an_answer_names_no_path() {
        let folder = PathBuf::from("/home/ann/work/notes");
        assert_eq!(
            Choice::Folder(folder.clone()).answer(),
            json!({ "state": "done" })
        );
        assert_eq!(words(&folder), "work/notes");
        assert_eq!(words(Path::new("/notes")), "notes");
        assert_eq!(
            Choice::from(Problem::Taken).answer(),
            json!({ "state": "failed", "problem": "taken" })
        );
        assert_eq!(
            Choice::Failed(CloneError::Refused("no_vault".to_owned())).answer(),
            json!({ "state": "failed", "problem": "refused", "reason": "no_vault" })
        );
    }
}
