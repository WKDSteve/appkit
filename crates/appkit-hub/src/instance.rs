//! Which hub of an app runs on this machine: the config folder that holds its `hub.json`, the
//! question whether the hub that file names is really there, and the lock that keeps two starts from
//! both hearing "no".

use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::time::Duration;

use appkit_core::identity::AppIdentity;
use appkit_core::registry::{self, HubRecord};
use serde_json::Value;

use crate::client;
use crate::env::Env;

/// The config folder of the app, for `hub.json` and `control.secret`.
///
/// # Errors
///
/// The reason there is none (no `APPDATA`, `XDG_CONFIG_HOME` or `HOME`, and no variable that names it).
pub fn config_folder(env: &Env, identity: &AppIdentity) -> Result<PathBuf, String> {
    crate::config::config_dir(env, identity).ok_or_else(|| {
        format!(
            "no config folder: set {} (APPDATA, XDG_CONFIG_HOME or HOME is missing)",
            identity.var("CONFIG_DIR")
        )
    })
}

/// Is a hub of this app running according to `hub.json`? It is only believed when the process on
/// that port says the same instance.
pub async fn running_hub(dir: &Path, identity: &AppIdentity) -> Option<HubRecord> {
    let record = registry::read_record(dir).ok().flatten()?;
    if record.app != identity.app {
        return None;
    }
    let doc = hello_of(record.port, identity).await?;
    (doc["instance"].as_str() == Some(record.instance.as_str())).then_some(record)
}

/// What the program on `port` says to `hello`, if it is a hub of this app.
pub async fn hello_of(port: u16, identity: &AppIdentity) -> Option<Value> {
    let reply = client::request(port, "GET", &identity.route("hello"), &[], "")
        .await
        .ok()?;
    let doc: Value = serde_json::from_str(&reply.body).ok()?;
    (reply.status == 200 && doc["app"] == identity.app).then_some(doc)
}

/// The file of the lock of a start, in the config folder beside `hub.json`.
pub(crate) const START_LOCK_FILE: &str = "hub.start.lock";

/// How long a start waits for another one to get its hub up (or to give up) before it gives up itself.
const START_LOCK_WAIT: Duration = Duration::from_secs(60);

/// The right to start a hub in one config folder, from [`start_lock`]. Dropping it lets the next start go on.
#[derive(Debug)]
#[must_use = "the start is only protected while this is held: bind it to a name, not to `_`"]
pub struct StartLock(File);

impl Drop for StartLock {
    fn drop(&mut self) {
        // Closing the file frees the lock as well, but Windows says only "in time"; this frees it now.
        let _ = self.0.unlock();
    }
}

/// The lock of the start of a hub in `dir` (the config folder, made if it is missing). A hub takes it **before** it
/// asks [`running_hub`] and drops it **after** its `hub.json` is written, or when the start fails:
///
/// ```no_run
/// # async fn serve(dir: &std::path::Path, identity: &appkit_core::identity::AppIdentity) -> Result<(), String> {
/// use appkit_hub::instance::{running_hub, start_lock};
///
/// let starting = start_lock(dir).await?;
/// if let Some(other) = running_hub(dir, identity).await {
///     return Err(format!("a hub is already running (port {})", other.port));
/// }
/// // Bind the port, write `control.secret` and `hub.json`.
/// drop(starting);
/// // Serve until the end.
/// # Ok(())
/// # }
/// ```
///
/// Without it two starts at the same moment both hear that no hub runs, and with the wanted port taken by a stranger
/// the bind stops neither: each takes a free port of its own. With it the second start waits, then finds the first.
///
/// It is an advisory lock of the system on the file `hub.start.lock`, not the file itself: the system frees it when
/// the process ends, also when it crashes or is killed, so nothing is left to clean up. The file stays, because
/// removing it would let a third start lock a new file while the second still holds the old one. The programs a hub
/// starts do not inherit the lock.
///
/// # Errors
///
/// The folder or the file cannot be made, the system cannot lock it, or another start holds the lock for longer than
/// a minute.
pub async fn start_lock(dir: &Path) -> Result<StartLock, String> {
    start_lock_within(dir, START_LOCK_WAIT).await
}

async fn start_lock_within(dir: &Path, wait: Duration) -> Result<StartLock, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot make the config folder: {e}"))?;
    let path = dir.join(START_LOCK_FILE);
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(StartLock(file)),
            Err(TryLockError::WouldBlock) if tokio::time::Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Err(TryLockError::WouldBlock) => {
                return Err("another start of the hub is still in progress".to_owned());
            }
            Err(TryLockError::Error(e)) => {
                return Err(format!("cannot lock {}: {e}", path.display()));
            }
        }
    }
}

/// A hub of `app` on a port of the test: it answers `hello` with `instance`, as often as asked.
#[cfg(test)]
pub(crate) async fn answering_hub(app: &str, instance: &str) -> u16 {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let body = serde_json::json!({ "app": app, "instance": instance }).to_string();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let body = body.clone();
            tokio::spawn(async move {
                let mut head = [0u8; 4096];
                let _ = stream.read(&mut head).await;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            });
        }
    });
    port
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_scratch::Scratch;
    use std::process::{Command, Stdio};

    const IDENTITY: AppIdentity = AppIdentity {
        app: "rules-desktop",
        binary: "rules-hub",
        env_prefix: "RULES_DESKTOP",
        title: "Rules",
        default_port: 17616,
        route_ns: "rules",
    };

    /// A start as `serve` of an app does it: the question, the wanted port, else a free one, the record. The pause
    /// stands for what an app does in between (its engine, its settings), so that two starts at once really overlap.
    async fn start(dir: &Path, wanted: u16, instance: &str) -> Result<u16, String> {
        let starting = start_lock(dir).await?;
        if let Some(other) = running_hub(dir, &IDENTITY).await {
            return Err(format!("already running on {}", other.port));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        let bound = tokio::net::TcpListener::bind(("127.0.0.1", wanted)).await;
        assert_eq!(
            bound.map(drop).unwrap_err().kind(),
            std::io::ErrorKind::AddrInUse
        );
        let port = answering_hub(IDENTITY.app, instance).await;
        let record = HubRecord {
            app: IDENTITY.app.to_owned(),
            port,
            pid: std::process::id(),
            version: "0.0.0".to_owned(),
            instance: instance.to_owned(),
        };
        registry::write_record(dir, &record).unwrap();
        drop(starting);
        Ok(port)
    }

    #[tokio::test]
    async fn two_starts_at_once_with_a_taken_port_bring_one_hub() {
        let scratch = Scratch::new("instance-two-starts");
        // The folder is not there yet: the first start of an app makes it.
        let dir = scratch.path().join("config");
        let stranger = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let wanted = stranger.local_addr().unwrap().port();

        let (one, two) = tokio::join!(start(&dir, wanted, "one"), start(&dir, wanted, "two"));

        let (up, refused) = match (one, two) {
            (Ok(port), Err(why)) | (Err(why), Ok(port)) => (port, why),
            both => panic!("not exactly one hub: {both:?}"),
        };
        assert_eq!(refused, format!("already running on {up}"));
        assert_eq!(running_hub(&dir, &IDENTITY).await.unwrap().port, up);
    }

    #[tokio::test]
    async fn a_start_that_failed_lets_the_next_one_go_on() {
        let dir = Scratch::new("instance-lock-again");
        let held = start_lock(&dir).await.unwrap();
        let why = start_lock_within(&dir, Duration::from_millis(60))
            .await
            .unwrap_err();
        assert!(why.contains("still in progress"), "{why}");
        drop(held);
        // The file is still there and says nothing: only the lock counts.
        assert!(dir.join(START_LOCK_FILE).is_file());
        let _next = start_lock_within(&dir, Duration::ZERO).await.unwrap();
    }

    /// Not a test of its own: the child of the test below (this binary, started again with only this test). It holds
    /// the lock, says so with a file, and waits to be killed.
    #[tokio::test]
    async fn child_holds_the_start_lock() {
        let Some(dir) = std::env::var_os("APPKIT_START_LOCK_DIR").map(PathBuf::from) else {
            return;
        };
        let _held = start_lock(&dir).await.unwrap();
        std::fs::write(dir.join("held"), "").unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
    }

    #[tokio::test]
    async fn a_start_that_was_killed_leaves_no_lock() {
        let dir = Scratch::new("instance-lock-killed");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "instance::tests::child_holds_the_start_lock"])
            .env("APPKIT_START_LOCK_DIR", dir.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while !dir.join("held").is_file() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let while_it_lives = start_lock_within(&dir, Duration::from_millis(60)).await;
        // Killed, not asked: nothing of the child runs any more that could free the lock.
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(while_it_lives.is_err(), "the child held no lock");
        let _next = start_lock_within(&dir, Duration::from_secs(5))
            .await
            .unwrap();
    }
}
