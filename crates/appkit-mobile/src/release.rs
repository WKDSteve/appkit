//! The published packages of an app on GitHub: look whether there is a newer one, and load it.
//!
//! [`Source::look`] reads the record and the checksum list of a release, [`Source::load`] writes the package beside its
//! place, checks size and checksum while the bytes come in and gives it its name only when both fit. What is an update
//! is decided in [`crate::update`]; nothing here installs anything.
//!
//! Nobody is asked who the person is: the requests carry no token, no cookie and no id. The addresses are built from the
//! constants of the app. GitHub answers a download with a redirect, so the redirects are followed here, one by one, only
//! over HTTPS and only to [`HOSTS`]; everything else ends it. The address of a redirect carries a signature and is in no
//! error.
//!
//! To stop, drop the future: the half written file goes with it.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::link::BoxFuture;
use crate::update::{Download, Offer, Refused, MAX_RECORD_BYTES};

/// Where a release and its files may come from.
pub const HOSTS: [&str; 3] = [
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
/// How many redirects one file may take.
const MAX_REDIRECTS: usize = 3;
/// The most an address of a redirect may have.
const MAX_ADDRESS: usize = 4096;

/// Why nothing was loaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failed {
    /// No way to the release: offline, no name, no connection. The app stays as it is.
    Offline,
    /// The answer stopped in the middle, or took too long.
    CutOff,
    /// There is no such release or file (any more): look again.
    Missing,
    /// GitHub did not answer with the file (too many requests, a fault there): try later.
    Server,
    /// The answer pointed to a place no release comes from.
    Elsewhere,
    /// The phone could not write the file (no space).
    Storage,
    /// The release or the file is not what it has to be.
    Refused(Refused),
}

impl Failed {
    /// The reason as one word, for the page to put into the language of the person.
    #[must_use]
    pub const fn word(self) -> &'static str {
        match self {
            Self::Offline => "offline",
            Self::CutOff => "cut_off",
            Self::Missing => "missing",
            Self::Server => "server",
            Self::Elsewhere => "elsewhere",
            Self::Storage => "storage",
            Self::Refused(why) => why.word(),
        }
    }
}

impl From<Refused> for Failed {
    fn from(why: Refused) -> Self {
        Self::Refused(why)
    }
}

/// Takes the bytes of an answer as they come in; an error ends the request.
pub type Sink<'a> = dyn FnMut(&[u8]) -> Result<(), Failed> + Send + 'a;

/// How long an answer may take.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Patience {
    /// Without a single byte.
    pub idle: Duration,
    /// From the request to the last byte.
    pub total: Duration,
}

const RECORD: Patience = Patience {
    idle: Duration::from_secs(10),
    total: Duration::from_secs(20),
};
/// A phone on a slow network may need a while for a package; one that gets nothing for half a minute is offline.
const PACKAGE: Patience = Patience {
    idle: Duration::from_secs(30),
    total: Duration::from_secs(30 * 60),
};

/// One answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// `200`, and the sink has the whole body.
    Whole,
    /// A redirect to this address; it was not followed and its body not read.
    Moved(String),
    /// Any other status; its body was not read.
    Status(u16),
}

/// One `GET` without any header of the app. [`crate::net::NetWeb`] is the real one.
pub trait Web: Send + Sync {
    fn get<'a>(
        &'a self,
        url: &'a str,
        patience: Patience,
        sink: &'a mut Sink<'a>,
    ) -> BoxFuture<'a, Result<Answer, Failed>>;
}

/// Is this an address a file of a release may come from: HTTPS, one of [`HOSTS`], no port and no user?
fn is_release_address(url: &str) -> bool {
    url.len() <= MAX_ADDRESS
        && url.bytes().all(|b| b.is_ascii_graphic() && b != b'\\')
        && url
            .strip_prefix("https://")
            .and_then(|rest| rest.split_once('/'))
            .is_some_and(|(host, _)| HOSTS.contains(&host))
}

/// Where an app publishes: constants of the app, never text from outside.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Source {
    /// `owner/name`.
    pub repository: &'static str,
    /// The tag of the release (`android-dev`).
    pub tag: &'static str,
    /// The schema of the record.
    pub schema: &'static str,
    /// The name of the record (`android.json`).
    pub record: &'static str,
    /// The name of the checksum list.
    pub sums: &'static str,
}

impl Source {
    async fn get(
        &self,
        web: &dyn Web,
        file: &str,
        patience: Patience,
        sink: &mut Sink<'_>,
    ) -> Result<(), Failed> {
        let mut url = format!(
            "https://github.com/{}/releases/download/{}/{file}",
            self.repository, self.tag
        );
        for _ in 0..=MAX_REDIRECTS {
            if !is_release_address(&url) {
                return Err(Failed::Elsewhere);
            }
            // A closure of its own per hop: the sink goes back when the answer is there.
            let answer = web.get(&url, patience, &mut |bytes| sink(bytes)).await?;
            match answer {
                Answer::Whole => return Ok(()),
                Answer::Moved(to) => url = to,
                Answer::Status(404 | 410) => return Err(Failed::Missing),
                Answer::Status(_) => return Err(Failed::Server),
            }
        }
        Err(Failed::Elsewhere)
    }

    /// A small file, whole.
    async fn text(&self, web: &dyn Web, file: &str) -> Result<Vec<u8>, Failed> {
        let mut text = Vec::new();
        self.get(web, file, RECORD, &mut |bytes| {
            if text.len() + bytes.len() > MAX_RECORD_BYTES {
                return Err(Refused::Malformed.into());
            }
            text.extend_from_slice(bytes);
            Ok(())
        })
        .await?;
        Ok(text)
    }

    /// The published package; [`Offer::against`] says whether it is an update.
    ///
    /// # Errors
    ///
    /// No way to the release, or it is not one of this app. A release replaced between the two files is
    /// [`Refused::Checksum`]: looking again helps.
    pub async fn look(&self, web: &dyn Web) -> Result<Offer, Failed> {
        let record = self.text(web, self.record).await?;
        let sums = self.text(web, self.sums).await?;
        Ok(Offer::read(self.schema, self.record, &record, &sums)?)
    }

    /// Load the package of `offer` to `to` (in a folder of the app only it can write); `progress` gets the bytes so far
    /// and all of them. A file already there is replaced, but only by a whole one.
    ///
    /// The file is then the announced one, not yet a trusted one: that is [`Offer::accepts`].
    ///
    /// # Errors
    ///
    /// Any [`Failed`]; nothing half written is left behind.
    pub async fn load(
        &self,
        web: &dyn Web,
        offer: &Offer,
        to: &Path,
        progress: &mut (dyn FnMut(u64, u64) + Send),
    ) -> Result<(), Failed> {
        let mut part = Part::beside(to)?;
        let mut download = Download::of(offer);
        self.get(web, &offer.file, PACKAGE, &mut |bytes| {
            download.take(bytes)?;
            part.write(bytes)?;
            let (seen, all) = download.progress();
            progress(seen, all);
            Ok(())
        })
        .await?;
        download.finish()?;
        part.keep_as(to)
    }
}

/// The file while it is written; gone when it is dropped before [`Part::keep_as`].
struct Part {
    path: PathBuf,
    file: Option<File>,
}

impl Part {
    fn beside(to: &Path) -> Result<Self, Failed> {
        let path = to.with_extension("part");
        // One of a download the system ended with the app.
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Failed::Storage),
            _ => {}
        }
        let file = File::create_new(&path).map_err(|_| Failed::Storage)?;
        Ok(Self {
            path,
            file: Some(file),
        })
    }

    fn write(&mut self, bytes: &[u8]) -> Result<(), Failed> {
        let file = self.file.as_mut().ok_or(Failed::Storage)?;
        file.write_all(bytes).map_err(|_| Failed::Storage)
    }

    fn keep_as(mut self, to: &Path) -> Result<(), Failed> {
        let file = self.file.take().ok_or(Failed::Storage)?;
        file.sync_all().map_err(|_| Failed::Storage)?;
        drop(file);
        // On an error the drop below removes the part; after the rename there is none left to remove.
        std::fs::rename(&self.path, to).map_err(|_| Failed::Storage)
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        // Closed first: Windows removes no open file.
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use super::*;
    use appkit_scratch::Scratch;
    use sha2::{Digest, Sha256};

    const SOURCE: Source = Source {
        repository: "example/app",
        tag: "android-dev",
        schema: "app-android/1",
        record: "android.json",
        sums: "SHA256SUMS-android",
    };
    const APK: &[u8] = b"the bytes of a package";
    const BASE: &str = "https://github.com/example/app/releases/download/android-dev/";
    const ASSET: &str = "https://release-assets.githubusercontent.com/a?sig=secret";

    enum Reply {
        Body(Vec<u8>),
        To(String),
        Status(u16),
        Fails(Failed),
        /// Some bytes, then nothing any more.
        Hangs(Vec<u8>),
    }

    #[derive(Default)]
    struct FakeWeb {
        replies: HashMap<String, Reply>,
        asked: Mutex<Vec<String>>,
        /// How many bytes of bodies were handed out.
        given: AtomicUsize,
    }

    impl Web for FakeWeb {
        fn get<'a>(
            &'a self,
            url: &'a str,
            _: Patience,
            sink: &'a mut Sink<'a>,
        ) -> BoxFuture<'a, Result<Answer, Failed>> {
            self.asked.lock().unwrap().push(url.to_owned());
            Box::pin(async move {
                Ok(match self.replies.get(url) {
                    None => Answer::Status(404),
                    Some(Reply::Status(status)) => Answer::Status(*status),
                    Some(Reply::To(to)) => Answer::Moved(to.clone()),
                    Some(Reply::Fails(why)) => return Err(*why),
                    Some(Reply::Body(body)) => {
                        for chunk in body.chunks(7) {
                            self.given.fetch_add(chunk.len(), Ordering::Relaxed);
                            sink(chunk)?;
                        }
                        Answer::Whole
                    }
                    Some(Reply::Hangs(body)) => {
                        sink(body)?;
                        std::future::pending().await
                    }
                })
            })
        }
    }

    fn sha(bytes: &[u8]) -> String {
        crate::hex(&Sha256::digest(bytes))
    }

    /// A release as GitHub serves it: every file one redirect away.
    fn release() -> FakeWeb {
        let record = serde_json::to_vec(&serde_json::json!({
            "schema": "app-android/1",
            "commit": "ab".repeat(20),
            "apk": "app-1.apk",
            "apk_sha256": sha(APK),
            "apk_bytes": APK.len(),
            "certificate_sha256": "cd".repeat(32),
            "version_code": 100_001,
        }))
        .unwrap();
        let sums = format!("{}  app-1.apk\n{}  android.json\n", sha(APK), sha(&record));
        let mut web = FakeWeb::default();
        for (i, (name, body)) in [
            ("android.json", record),
            ("SHA256SUMS-android", sums.into_bytes()),
            ("app-1.apk", APK.to_vec()),
        ]
        .into_iter()
        .enumerate()
        {
            let asset = format!("{ASSET}{i}");
            web.replies
                .insert(format!("{BASE}{name}"), Reply::To(asset.clone()));
            web.replies.insert(asset, Reply::Body(body));
        }
        web
    }

    fn names(dir: &Scratch) -> Vec<String> {
        std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_release_is_read_and_its_package_loaded() {
        let web = release();
        let dir = Scratch::new("release-load");
        let to = dir.join("update.apk");
        let offer = SOURCE.look(&web).await.unwrap();
        assert_eq!(offer.version_code, Some(100_001));
        // What an earlier download left: a half one, and a whole one of an earlier version.
        std::fs::write(dir.join("update.part"), "half").unwrap();
        std::fs::write(&to, "an earlier version").unwrap();
        let mut seen = Vec::new();
        SOURCE
            .load(&web, &offer, &to, &mut |now, all| seen.push((now, all)))
            .await
            .unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), APK);
        assert_eq!(names(&dir), ["update.apk"]);
        assert_eq!(seen, [(7, 22), (14, 22), (21, 22), (22, 22)]);
    }

    #[tokio::test]
    async fn a_package_that_does_not_fit_leaves_nothing_and_keeps_the_earlier_one() {
        let offer = SOURCE.look(&release()).await.unwrap();
        let mut other = APK.to_vec();
        other[0] ^= 1;
        for (reply, why) in [
            (Reply::Body(other), Failed::Refused(Refused::Checksum)),
            (
                Reply::Body(APK[..9].to_vec()),
                Failed::Refused(Refused::Size),
            ),
            (
                Reply::Body([APK, b"x"].concat()),
                Failed::Refused(Refused::Size),
            ),
            (Reply::Status(404), Failed::Missing),
            (Reply::Fails(Failed::CutOff), Failed::CutOff),
        ] {
            let dir = Scratch::new("release-bad");
            let to = dir.join("update.apk");
            std::fs::write(&to, "an earlier version").unwrap();
            let mut web = FakeWeb::default();
            web.replies.insert(format!("{BASE}app-1.apk"), reply);
            let got = SOURCE.load(&web, &offer, &to, &mut |_, _| {}).await;
            assert_eq!(got, Err(why));
            assert_eq!(names(&dir), ["update.apk"], "{why:?}");
            assert_eq!(std::fs::read(&to).unwrap(), b"an earlier version");
        }
        let nowhere = Scratch::new("release-nowhere").join("no/such/folder/update.apk");
        assert_eq!(
            SOURCE
                .load(&release(), &offer, &nowhere, &mut |_, _| {})
                .await,
            Err(Failed::Storage)
        );
    }

    /// An answer without an end must not be read to its end, whatever is said about it afterwards.
    #[tokio::test]
    async fn an_answer_that_is_too_long_is_not_read_on() {
        let mut web = release();
        web.replies.insert(
            format!("{BASE}android.json"),
            Reply::Body(vec![b' '; 10 * MAX_RECORD_BYTES]),
        );
        let got = SOURCE.look(&web).await;
        assert_eq!(got, Err(Failed::Refused(Refused::Malformed)));
        assert!(web.given.load(Ordering::Relaxed) <= MAX_RECORD_BYTES + 7);

        let offer = SOURCE.look(&release()).await.unwrap();
        let dir = Scratch::new("release-long");
        let mut web = FakeWeb::default();
        web.replies.insert(
            format!("{BASE}app-1.apk"),
            Reply::Body(vec![b'x'; 100 * APK.len()]),
        );
        let to = dir.join("update.apk");
        let got = SOURCE.load(&web, &offer, &to, &mut |_, _| {}).await;
        assert_eq!(got, Err(Failed::Refused(Refused::Size)));
        assert!(web.given.load(Ordering::Relaxed) <= APK.len() + 7);
    }

    #[tokio::test]
    async fn a_stopped_download_leaves_nothing() {
        let offer = SOURCE.look(&release()).await.unwrap();
        let dir = Scratch::new("release-stop");
        let mut web = FakeWeb::default();
        web.replies
            .insert(format!("{BASE}app-1.apk"), Reply::Hangs(APK[..5].to_vec()));
        let to = dir.join("update.apk");
        let mut progress = |_, _| {};
        let load = SOURCE.load(&web, &offer, &to, &mut progress);
        let part = dir.join("update.part");
        assert!(tokio::time::timeout(Duration::from_millis(50), async {
            let mut load = std::pin::pin!(load);
            tokio::select! {
                biased;
                _ = &mut load => {}
                () = std::future::ready(()) => {
                    assert!(part.exists(), "it is written beside its place");
                }
            }
        })
        .await
        .is_ok());
        assert!(names(&dir).is_empty());
    }

    #[tokio::test]
    async fn a_redirect_goes_only_to_the_hosts_of_a_release() {
        for to in [
            "http://github.com/x",
            "https://github.com.evil.example/x",
            "https://evil.example/x",
            "https://github.com:8443/x",
            "https://github.com@evil.example/x",
            "https://evil.example\\@github.com/x",
            "https://GITHUB.com.evil/x",
            "https://github.com",
            "https://github.com/a b",
            "//evil.example/x",
            "/login",
            "file:///data/x",
            "",
        ] {
            let mut web = FakeWeb::default();
            web.replies
                .insert(format!("{BASE}android.json"), Reply::To(to.to_owned()));
            assert_eq!(SOURCE.look(&web).await, Err(Failed::Elsewhere), "{to}");
            assert_eq!(web.asked.lock().unwrap().len(), 1, "{to} was asked");
        }
        // Round and round ends.
        let mut web = FakeWeb::default();
        let first = format!("{BASE}android.json");
        web.replies.insert(first.clone(), Reply::To(first));
        assert_eq!(SOURCE.look(&web).await, Err(Failed::Elsewhere));
        assert_eq!(web.asked.lock().unwrap().len(), MAX_REDIRECTS + 1);
    }

    #[tokio::test]
    async fn a_release_that_cannot_be_read_says_why() {
        for (reply, why) in [
            (Reply::Fails(Failed::Offline), Failed::Offline),
            (Reply::Status(404), Failed::Missing),
            (Reply::Status(429), Failed::Server),
            (Reply::Status(503), Failed::Server),
            (
                Reply::Body(vec![b' '; MAX_RECORD_BYTES + 1]),
                Failed::Refused(Refused::Malformed),
            ),
            (
                Reply::Body(b"<html>".to_vec()),
                Failed::Refused(Refused::Malformed),
            ),
        ] {
            let mut web = release();
            web.replies.insert(format!("{BASE}android.json"), reply);
            assert_eq!(SOURCE.look(&web).await, Err(why));
        }
    }
}
