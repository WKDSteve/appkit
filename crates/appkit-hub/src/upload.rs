//! A file from the page, taken by the hub: what every app that attaches files does the same way, and must.
//!
//! The body of the request is the file as it is. The hub streams it to disk under a name of its own, in a folder of its
//! own; the engine of the app takes it from there, and it is gone when [`Received`] goes, whatever came of it. A route
//! that takes a file does, in this order:
//!
//! 1. [`Types::kind`]: the kind the page asked for is one the app has, another word is refused (it would name a folder);
//! 2. [`name`]: the name the person sees travels in `X-Upload-Name`, percent-encoded. One with a control or formatting
//!    character or a `..` part is refused (`400 bad_name`), any other is cleaned to a plain file name; its ending must be
//!    on the list of its kind (`415 unsupported_type`);
//! 3. [`size`]: a size that is announced and too large is refused before a byte is read (`413 too_large`);
//! 4. what the app asks of its own (may this caller write there, does the engine take the name): before the transfer,
//!    so that a refusal does not cost it;
//! 5. [`receive`]: counts the bytes as they come and stops at the limit, keeps all files on their way within the
//!    [`Room`] of the hub (`503 upload_busy`), takes the room on the disk first when the size is known
//!    (`507 disk_full`), gives up on a transfer that stands still, and looks at the first bytes: a picture, a video or
//!    a recording must begin as its ending says (`415 unsupported_type`).
//!
//! The route itself needs `DefaultBodyLimit::disable()` and to be named to the guard
//! ([`GuardRules::with_upload_path`](crate::GuardRules::with_upload_path)); [`sweep`] belongs into the start of the hub, for the files a killed one left behind.
//!
//! What an app brings: its [`Types`], its largest file, its [`Room`] (one `static`), its folder. It cannot leave out a
//! check of [`receive`].

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use axum::body::{Body, HttpBody};
use axum::http::header::{self, HeaderMap, HeaderName};
use axum::http::StatusCode;
use axum::response::Response;

use crate::guard::{error_body, single};

/// The header with the name of the file, percent-encoded.
pub static UPLOAD_NAME: HeaderName = HeaderName::from_static("x-upload-name");

/// Pictures. An `svg` can carry a script when somebody opens the file itself in a browser: an app that shows one uses an
/// `<img>`, or sends it with `Content-Disposition: attachment` and a policy of its own.
pub const IMAGES: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "svg",
];
/// What a screenshot is saved as.
pub const SCREENSHOTS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp"];
/// Videos.
pub const VIDEOS: &[&str] = &["mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv", "3gp"];
/// Recordings of sound; some share their ending with a video.
pub const AUDIOS: &[&str] = &[
    "m4a", "mp3", "aac", "ogg", "oga", "opus", "wav", "flac", "weba", "webm", "mp4", "3gp", "amr",
];
/// Documents, data and archives. Nothing a system runs when it is opened (`exe`, `bat`, `cmd`, `com`, `scr`, `msi`,
/// `ps1`, `vbs`, `jar`, `lnk`, `sh`, `apk`, `dll`) and no page or script of a browser (`html`, `htm`, `xhtml`, `js`,
/// `mjs`): what is on no list is refused. No Markdown: for some engines that is a document of the vault, so an app that
/// takes it names it itself.
pub const DOCUMENTS: &[&str] = &[
    "pdf", "txt", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "xml", "ini",
    "conf", "diff", "patch", "sql", "ics", "vcf", "eml", "rtf", "odt", "ods", "odp", "doc", "docx",
    "xls", "xlsx", "ppt", "pptx", "zip", "gz", "tgz", "tar", "7z",
];

/// A transfer that sends nothing for this long is over: the guard sets no time on such a route.
const STALLED_AFTER: Duration = Duration::from_secs(60);
/// The longest name: a file name has room for 255 bytes, and the folders of the vault are in the path as well.
const MAX_NAME_BYTES: usize = 120;
/// A file left behind by a hub that was killed is gone after this long.
const LEFTOVER_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
/// How many files may be on their way at once, in units of the largest single file: the disk of the hub holds them all
/// until the engine has copied them, so a flood of parallel transfers would fill it.
const IN_FLIGHT_FILES: u64 = 2;
/// How many bytes of the start of a file [`content_matches`] looks at.
const HEAD_BYTES: usize = 16;

/// A kind of file the page may ask for by its word.
#[derive(Clone, Copy, Debug)]
pub struct Kind {
    /// The word in the query, and for the engine.
    pub name: &'static str,
    /// The endings of this kind, in small letters.
    pub endings: &'static [&'static str],
}

/// What an app takes.
#[derive(Clone, Copy, Debug)]
pub struct Types {
    pub kinds: &'static [Kind],
    /// The endings that are taken when the page names no kind.
    pub plain: &'static [&'static [&'static str]],
}

/// The page asked for a kind the app does not have.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnknownKind;

impl Types {
    /// The kind the page asked for: none, one of the app's, or [`UnknownKind`].
    pub fn kind(&self, asked: Option<&str>) -> Result<Option<&'static str>, UnknownKind> {
        match asked {
            None => Ok(None),
            Some(word) => self
                .kinds
                .iter()
                .find(|kind| kind.name == word)
                .map(|kind| Some(kind.name))
                .ok_or(UnknownKind),
        }
    }

    /// Is the ending of the (cleaned) `name` one the app takes? With a `kind` it must be one of that kind's (a `.pdf` is
    /// no `image`), a kind the app does not have takes nothing. A name with no ending is refused.
    pub fn takes(&self, name: &str, kind: Option<&str>) -> bool {
        let Some((_, ending)) = name.rsplit_once('.') else {
            return false;
        };
        let ending = ending.to_ascii_lowercase();
        let ending = ending.as_str();
        match kind {
            None => self.plain.iter().any(|list| list.contains(&ending)),
            Some(word) => self
                .kinds
                .iter()
                .any(|kind| kind.name == word && kind.endings.contains(&ending)),
        }
    }
}

/// The bytes of all files of an app that are on their way right now: one `static` for each folder.
#[derive(Debug, Default)]
pub struct Room(AtomicU64);

impl Room {
    pub const fn new() -> Self {
        Self(AtomicU64::new(0))
    }
}

/// A claim on the room for the bytes of one file; gives them back when it goes.
#[derive(Debug)]
struct Claim {
    room: &'static Room,
    bytes: u64,
}

impl Claim {
    /// Holds `bytes` altogether; false (and nothing more held) when that would pass `cap` for all files together.
    fn hold(&mut self, bytes: u64, cap: u64) -> bool {
        if bytes <= self.bytes {
            return true;
        }
        let more = bytes - self.bytes;
        let before = self.room.0.fetch_add(more, Ordering::SeqCst);
        if before.saturating_add(more) > cap {
            self.room.0.fetch_sub(more, Ordering::SeqCst);
            return false;
        }
        self.bytes = bytes;
        true
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        self.room.0.fetch_sub(self.bytes, Ordering::SeqCst);
    }
}

/// A file the hub has taken. It is removed when this goes, also when the request is abandoned: keep it until the engine
/// has answered.
#[derive(Debug)]
pub struct Received {
    path: PathBuf,
    file_name: String,
    /// Held as long as the file is on the disk.
    claim: Claim,
    bytes: u64,
}

impl Received {
    /// The name the hub gave the file in its folder; nothing of it comes from the page.
    pub fn file_name(&self) -> &str {
        &self.file_name
    }

    /// How large the file is.
    pub fn bytes(&self) -> u64 {
        self.bytes
    }
}

impl Drop for Received {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn fresh_name() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    format!(
        "u{millis}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// Percent-decoding of the name the page sends. What does not decode stays as it is; the name is cleaned afterwards.
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        // Two digits, asked for one by one: a number of Rust may also begin with a `+`.
        let hex = (bytes[i] == b'%')
            .then(|| text.get(i + 1..i + 3))
            .flatten()
            .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        if let Some(byte) = hex {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A name the hub does not even clean: a control character (C0, DEL, C1: a NUL cuts a name short in some systems, a
/// newline splits a log line), a character that only formats text (a right-to-left override makes `gpj.exe` read as
/// `exe.jpg`), or a `..` part of a path. A plain separator is no reason (a client may send the whole path; the last part
/// is the name, see [`clean_name`]).
fn refused_name(name: &str) -> bool {
    let formatting = |c: char| {
        matches!(u32::from(c),
            0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x2064 | 0x2066..=0x2069 | 0xfeff)
    };
    name.chars().any(|c| c.is_control() || formatting(c))
        || name.split(['/', '\\']).any(|part| part == "..")
}

/// What an engine takes as the name of an attached file: the last part of a path, letters and digits of any language and
/// `_ . -`, no `..`, starting with a letter, a digit or `_`, not ending in a dot, at most 120 bytes. Nothing left of it:
/// `upload`.
pub fn clean_name(name: &str) -> String {
    let cleaned = clean_chars(name);
    // `nul` and its like are devices on Windows, whatever comes after the first dot.
    let device = cleaned.split('.').next().unwrap_or("").to_ascii_lowercase();
    let numbered = device
        .strip_prefix("com")
        .or_else(|| device.strip_prefix("lpt"))
        .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit());
    if numbered || matches!(device.as_str(), "con" | "prn" | "aux" | "nul") {
        return format!("_{cleaned}");
    }
    cleaned
}

fn clean_chars(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let mut out = String::new();
    for c in last.trim().chars() {
        let keep = c.is_alphanumeric() || matches!(c, '_' | '.' | '-');
        let c = if keep { c } else { '-' };
        // Two dots in a row are what an engine refuses, and they say nothing in a name.
        if c == '.' && out.ends_with('.') {
            continue;
        }
        out.push(c);
    }
    let out = out.trim_start_matches(['.', '-']).trim_end_matches('.');
    let mut short = String::new();
    // The end stays: it is the kind of the file.
    let (stem, ending) = match out.rsplit_once('.') {
        Some((stem, ending)) if ending.len() <= 16 && !stem.is_empty() => (stem, Some(ending)),
        _ => (out, None),
    };
    let room = MAX_NAME_BYTES - ending.map_or(0, |e| e.len() + 1);
    for c in stem.chars() {
        if short.len() + c.len_utf8() > room {
            break;
        }
        short.push(c);
    }
    let short = short.trim_end_matches('.');
    if short.is_empty() {
        return "upload".to_owned();
    }
    match ending {
        Some(ending) => format!("{short}.{ending}"),
        None => short.to_owned(),
    }
}

/// Does the start of a file say what its ending says? A picture, a video or a recording must begin the way its format
/// does: an `a.png` that is a script or a page is no picture, whatever the page called it. Documents and data have no
/// fixed start worth judging (a text may begin with anything), so they pass; an ending with no rule here passes too.
fn content_matches(name: &str, head: &[u8]) -> bool {
    let Some((_, ending)) = name.rsplit_once('.') else {
        return true;
    };
    let ending = ending.to_ascii_lowercase();
    let starts = |magic: &[u8]| head.starts_with(magic);
    let at = |from: usize, magic: &[u8]| head.get(from..from + magic.len()) == Some(magic);
    match ending.as_str() {
        "png" => starts(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "jpg" | "jpeg" => starts(&[0xff, 0xd8, 0xff]),
        "gif" => starts(b"GIF87a") || starts(b"GIF89a"),
        "webp" => starts(b"RIFF") && at(8, b"WEBP"),
        "bmp" => starts(b"BM"),
        "tif" | "tiff" => starts(&[b'I', b'I', 0x2a, 0]) || starts(&[b'M', b'M', 0, 0x2a]),
        "avif" | "heic" | "heif" | "mp4" | "m4v" | "m4a" | "3gp" => at(4, b"ftyp"),
        // A QuickTime file may begin with an atom other than `ftyp`.
        "mov" => [&b"ftyp"[..], b"moov", b"mdat", b"free", b"wide", b"skip"]
            .iter()
            .any(|atom| at(4, atom)),
        "webm" | "mkv" | "weba" => starts(&[0x1a, 0x45, 0xdf, 0xa3]),
        "avi" => starts(b"RIFF") && at(8, b"AVI "),
        "wav" => starts(b"RIFF") && at(8, b"WAVE"),
        "ogv" | "ogg" | "oga" | "opus" => starts(b"OggS"),
        "flac" => starts(b"fLaC"),
        "amr" => starts(b"#!AMR"),
        // MP3 and AAC: a tag, or the sync word of a frame.
        "mp3" | "aac" => {
            starts(b"ID3")
                || starts(b"ADIF")
                || (head.len() >= 2 && head[0] == 0xff && head[1] & 0xe0 == 0xe0)
        }
        "svg" => {
            let text = head.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(head);
            text.trim_ascii_start().first() == Some(&b'<')
        }
        _ => true,
    }
}

/// The first bytes of the file the hub wrote.
async fn head_of(path: &Path) -> std::io::Result<Vec<u8>> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use std::io::Read as _;
        let mut head = Vec::with_capacity(HEAD_BYTES);
        std::fs::File::open(path)?
            .take(HEAD_BYTES as u64)
            .read_to_end(&mut head)?;
        Ok(head)
    })
    .await
    .map_err(|e| std::io::Error::other(e.to_string()))?
}

/// The name of the file in `headers`, cleaned; or the answer to send.
// The error is the answer to send, here and below: a response is large, and rare.
#[allow(clippy::result_large_err)]
pub fn name(headers: &HeaderMap, types: &Types, kind: Option<&str>) -> Result<String, Response> {
    let Ok(Some(raw)) = single(headers, &UPLOAD_NAME) else {
        return Err(error_body(
            StatusCode::BAD_REQUEST,
            "bad_name",
            "X-Upload-Name names the file",
        ));
    };
    let decoded = percent_decoded(&raw);
    if refused_name(&decoded) {
        return Err(error_body(
            StatusCode::BAD_REQUEST,
            "bad_name",
            "the name has a control character or a .. part",
        ));
    }
    let name = clean_name(&decoded);
    if !types.takes(&name, kind) {
        return Err(error_body(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_type",
            "the hub takes no file of this type here",
        ));
    }
    Ok(name)
}

/// The size the request announces, if it does; or the answer to send when that is more than `max`.
#[allow(clippy::result_large_err)]
pub fn size(headers: &HeaderMap, max: u64) -> Result<Option<u64>, Response> {
    let size = match single(headers, &header::CONTENT_LENGTH) {
        Ok(Some(text)) => text.parse::<u64>().ok(),
        _ => None,
    };
    if size.is_some_and(|size| size > max) {
        return Err(too_large());
    }
    Ok(size)
}

/// Take the file: its bytes as they come, into `dir` (made when it is not there). `name` is the one of [`name`], `size`
/// the one of [`size`], `max` the largest file.
#[allow(clippy::result_large_err)]
pub async fn receive(
    dir: &Path,
    room: &'static Room,
    name: &str,
    size: Option<u64>,
    max: u64,
    body: Body,
) -> Result<Received, Response> {
    let cap = max.saturating_mul(IN_FLIGHT_FILES);
    let received = stream(dir.to_path_buf(), (room, cap), size, max, body).await?;
    // The start of the file must be what its ending says: the name came from the page.
    match head_of(&received.path).await {
        Ok(head) if content_matches(name, &head) => Ok(received),
        Ok(_) => Err(error_body(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_type",
            "the content of the file is not what its ending says",
        )),
        Err(e) => {
            eprintln!("upload: {e}");
            Err(failed("the file could not be read"))
        }
    }
}

/// The file in the folder, written as it arrives. With a known size the room is taken first, so that a disk that is too
/// small says so before the transfer.
#[allow(clippy::result_large_err)]
async fn stream(
    dir: PathBuf,
    (room, cap): (&'static Room, u64),
    size: Option<u64>,
    max: u64,
    mut body: Body,
) -> Result<Received, Response> {
    let mut claim = Claim { room, bytes: 0 };
    // A size that is known is held at once: the second big file waits outside, not half way.
    if size.is_some_and(|size| !claim.hold(size, cap)) {
        return Err(too_busy());
    }
    let (mut file, mut received) = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)?;
        let file_name = fresh_name();
        let path = dir.join(&file_name);
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        let received = Received {
            path,
            file_name,
            claim,
            bytes: 0,
        };
        if let Some(size) = size {
            file.set_len(size)?;
        }
        Ok::<_, std::io::Error>((file, received))
    })
    .await
    .map_err(|_| too_little_room())?
    .map_err(not_written)?;

    loop {
        let next = std::future::poll_fn(|cx| Pin::new(&mut body).poll_frame(cx));
        let chunk = match tokio::time::timeout(STALLED_AFTER, next).await {
            Err(_) => {
                return Err(error_body(
                    StatusCode::REQUEST_TIMEOUT,
                    "upload_stalled",
                    "the transfer stopped",
                ));
            }
            Ok(None) => break,
            Ok(Some(Err(_))) => return Err(broken()),
            // A frame that is no data (trailers) carries nothing of the file.
            Ok(Some(Ok(frame))) => match frame.into_data() {
                Ok(chunk) => chunk,
                Err(_) => continue,
            },
        };
        received.bytes += chunk.len() as u64;
        // A body without a size, or with a false one, is counted as it comes: it stops at the limit.
        if received.bytes > max {
            return Err(too_large());
        }
        // And the files on their way together stay within the room of the hub.
        if !received.claim.hold(received.bytes, cap) {
            return Err(too_busy());
        }
        file = tokio::task::spawn_blocking(move || file.write_all(&chunk).map(|()| file))
            .await
            .map_err(|_| too_little_room())?
            .map_err(not_written)?;
    }
    // Fewer bytes than were announced is a transfer that broke off, whatever the connection says.
    if size.is_some_and(|size| size != received.bytes) {
        return Err(broken());
    }
    tokio::task::spawn_blocking(move || file.flush())
        .await
        .map_err(|_| too_little_room())?
        .map_err(not_written)?;
    Ok(received)
}

/// Remove what a hub that was killed left in the folder; what is younger than a day may still be on its way.
pub fn sweep(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > LEFTOVER_AFTER);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn not_written(e: std::io::Error) -> Response {
    if e.kind() == std::io::ErrorKind::StorageFull {
        return too_little_room();
    }
    eprintln!("upload: {e}");
    failed("the file could not be written")
}

fn failed(message: &str) -> Response {
    error_body(StatusCode::INTERNAL_SERVER_ERROR, "upload_failed", message)
}

fn broken() -> Response {
    error_body(
        StatusCode::BAD_REQUEST,
        "upload_broken",
        "the transfer broke off",
    )
}

fn too_busy() -> Response {
    error_body(
        StatusCode::SERVICE_UNAVAILABLE,
        "upload_busy",
        "other files are on their way: try again in a moment",
    )
}

fn too_large() -> Response {
    error_body(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        "the file is larger than the hub takes",
    )
}

fn too_little_room() -> Response {
    error_body(
        StatusCode::INSUFFICIENT_STORAGE,
        "disk_full",
        "there is no room for the file on the disk of the hub",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_scratch::Scratch;

    const TYPES: Types = Types {
        kinds: &[
            Kind {
                name: "image",
                endings: IMAGES,
            },
            Kind {
                name: "screenshot",
                endings: SCREENSHOTS,
            },
            Kind {
                name: "video",
                endings: VIDEOS,
            },
            Kind {
                name: "audio",
                endings: AUDIOS,
            },
        ],
        plain: &[DOCUMENTS, IMAGES, VIDEOS],
    };
    const PNG: [u8; 10] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];

    fn status(answer: Result<Received, Response>) -> Option<u16> {
        answer.err().map(|r| r.status().as_u16())
    }

    fn files(dir: &Path) -> usize {
        std::fs::read_dir(dir).map_or(0, Iterator::count)
    }

    #[test]
    fn a_name_with_a_control_character_or_a_way_up_is_refused() {
        let formatting = |code: u32| format!("a{}gpj.exe", char::from_u32(code).unwrap_or('?'));
        for bad in [
            "a\0.png".to_owned(),
            "a\n.png".to_owned(),
            "a\r\nX: y.png".to_owned(),
            "a\tb.png".to_owned(),
            formatting(0x7f),
            formatting(0x85),
            formatting(0x200b),
            formatting(0x202e),
            formatting(0x2066),
            formatting(0xfeff),
            "../x.png".to_owned(),
            "a/../x.png".to_owned(),
            r"..\x.png".to_owned(),
            "..".to_owned(),
        ] {
            assert!(refused_name(&bad), "{bad:?}");
        }
        for good in [
            "a.png",
            r"C:\dir\a.png",
            "/tmp/a.png",
            "Übersicht.md",
            "a..b.txt",
            ".hidden",
        ] {
            assert!(!refused_name(good), "{good:?}");
        }
        // The percent-encoded form is judged after it is decoded.
        assert!(refused_name(&percent_decoded("a%00.png")));
        assert!(refused_name(&percent_decoded("%2e%2e%2fx.png")));
    }

    #[test]
    fn a_name_comes_percent_encoded() {
        assert_eq!(percent_decoded("a%20b.txt"), "a b.txt");
        assert_eq!(percent_decoded("%C3%9Cbersicht.md"), "Übersicht.md");
        for as_it_is in ["100%", "%zz", "50%+5.txt", "%Ü"] {
            assert_eq!(percent_decoded(as_it_is), as_it_is);
        }
    }

    #[test]
    fn a_name_is_cleaned_to_a_plain_file_name() {
        for (from, to) in [
            ("report.pdf", "report.pdf"),
            ("My Report (2).pdf", "My-Report--2-.pdf"),
            (r"C:\Users\me\secret.txt", "secret.txt"),
            ("../../etc/passwd", "passwd"),
            ("..hidden", "hidden"),
            ("a..b.txt", "a.b.txt"),
            ("trailing.", "trailing"),
            ("Übersicht.md", "Übersicht.md"),
            ("console.log", "console.log"),
            ("com10.txt", "com10.txt"),
        ] {
            assert_eq!(clean_name(from), to);
        }
        for device in ["aux.h", "NUL", "con", "COM1.txt", "lpt9"] {
            assert_eq!(clean_name(device), format!("_{device}"));
        }
        for nothing in ["", "...", "---", "/", " "] {
            assert_eq!(clean_name(nothing), "upload", "{nothing:?}");
        }
        let short = clean_name(&format!("{}.tar", "x".repeat(400)));
        assert_eq!(short.len(), 120);
        assert!(short.ends_with(".tar"));
    }

    #[test]
    fn a_kind_is_one_of_the_app_or_refused() {
        assert_eq!(TYPES.kind(None), Ok(None));
        assert_eq!(TYPES.kind(Some("image")), Ok(Some("image")));
        for other in ["", "images", "Image", "../x", "assets"] {
            assert_eq!(TYPES.kind(Some(other)), Err(UnknownKind), "{other:?}");
        }
    }

    #[test]
    fn the_ending_of_a_name_is_on_the_list_of_its_kind() {
        for (name, kind) in [
            ("a.pdf", None),
            ("A.PDF", None),
            ("a.tar.gz", None),
            ("a.png", Some("image")),
            ("a.webm", Some("video")),
            ("a.webm", Some("audio")),
        ] {
            assert!(TYPES.takes(name, kind), "{name} {kind:?}");
        }
        for (name, kind) in [
            ("noending", None),
            // Not in `plain` of this app.
            ("a.m4a", None),
            ("a.md", None),
            ("a.pdf", Some("image")),
            ("a.svg", Some("screenshot")),
            // A kind the app does not have takes nothing.
            ("a.png", Some("other")),
        ] {
            assert!(!TYPES.takes(name, kind), "{name} {kind:?}");
        }
    }

    /// What a system or a browser runs is on no list of the kit.
    #[test]
    fn no_list_has_what_a_system_or_a_browser_runs() {
        for list in [IMAGES, SCREENSHOTS, VIDEOS, AUDIOS, DOCUMENTS] {
            for bad in [
                "exe", "bat", "cmd", "com", "scr", "msi", "ps1", "vbs", "jar", "lnk", "sh", "apk",
                "dll", "html", "htm", "xhtml", "js", "mjs", "md",
            ] {
                assert!(!list.contains(&bad), "{bad}");
            }
        }
    }

    #[test]
    fn the_start_of_a_picture_or_a_recording_says_what_its_ending_says() {
        let mut mp4 = vec![0, 0, 0, 0x18];
        mp4.extend_from_slice(b"ftypmp42");
        for (name, head) in [
            ("a.png", &PNG[..]),
            ("A.PNG", &PNG[..]),
            ("a.jpg", &[0xff, 0xd8, 0xff, 0xe0][..]),
            ("a.gif", b"GIF89a.."),
            ("a.webp", b"RIFF\x01\x02\x03\x04WEBPVP8 "),
            ("a.mp4", &mp4[..]),
            ("a.m4a", &mp4[..]),
            ("a.webm", &[0x1a, 0x45, 0xdf, 0xa3, 1][..]),
            ("a.mp3", b"ID3\x04"),
            ("a.mp3", &[0xff, 0xfb, 0x90][..]),
            ("a.svg", b"\xef\xbb\xbf <svg xmlns"),
            // No rule for documents or an ending without one.
            ("a.txt", b"anything"),
            ("a.pdf", b""),
        ] {
            assert!(content_matches(name, head), "{name}");
        }
        for (name, head) in [
            ("a.png", &b"<script>alert(1)</script>"[..]),
            ("a.png", b""),
            ("a.jpg", &PNG[..]),
            ("a.gif", b"GIF"),
            ("a.webp", b"RIFF\0\0\0\0WAVE"),
            ("a.mp4", b"not really a video"),
            ("a.m4a", b"m4a"),
            ("a.webm", b"x"),
            ("a.mp3", b"MZ\x90"),
            ("a.svg", b"MZ\x90"),
        ] {
            assert!(!content_matches(name, head), "{name}");
        }
    }

    #[test]
    fn the_headers_are_judged_before_a_byte_is_read() {
        let named = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(&UPLOAD_NAME, value.parse().expect("a header"));
            name(&headers, &TYPES, Some("image")).map_err(|r| r.status().as_u16())
        };
        assert_eq!(named("My%20Shot.png"), Ok("My-Shot.png".to_owned()));
        assert_eq!(named("%2e%2e%2fx.png"), Err(400));
        assert_eq!(named("a.pdf"), Err(415));
        let none = name(&HeaderMap::new(), &TYPES, None).map_err(|r| r.status().as_u16());
        assert_eq!(none, Err(400));

        let sized = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_LENGTH, value.parse().expect("a header"));
            size(&headers, 100).map_err(|r| r.status().as_u16())
        };
        assert_eq!(sized("100"), Ok(Some(100)));
        assert_eq!(sized("101"), Err(413));
        // No size, or none that can be read: counted as it comes.
        assert_eq!(sized("many"), Ok(None));
        assert!(matches!(size(&HeaderMap::new(), 100), Ok(None)));
    }

    /// A body that sends more than the limit is stopped, whatever its header says (here: none).
    #[tokio::test]
    async fn a_body_over_the_limit_is_stopped_as_it_comes() {
        static FREE: Room = Room::new();
        let scratch = Scratch::new("upload-limit");
        let dir = scratch.join("uploads");
        let over = receive(&dir, &FREE, "a.txt", None, 99, vec![0u8; 100].into()).await;
        assert_eq!(status(over), Some(413));
        let exact = receive(&dir, &FREE, "a.txt", None, 100, vec![7u8; 100].into())
            .await
            .expect("a file of exactly the limit");
        assert_eq!(exact.bytes(), 100);
        let kept = std::fs::read(dir.join(exact.file_name())).expect("the file is there");
        assert_eq!(kept, vec![7u8; 100]);
        assert_eq!(files(&dir), 1);
        drop(exact);
        assert_eq!(files(&dir), 0, "a file that was refused or dropped is gone");
    }

    #[tokio::test]
    async fn a_transfer_that_breaks_off_leaves_nothing() {
        static FREE: Room = Room::new();
        let scratch = Scratch::new("upload-broken");
        let dir = scratch.join("uploads");
        let short = receive(&dir, &FREE, "a.txt", Some(50), 100, vec![0u8; 40].into()).await;
        assert_eq!(status(short), Some(400));
        assert_eq!(files(&dir), 0);
        assert_eq!(FREE.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_file_that_is_not_what_its_ending_says_is_refused_and_gone() {
        static FREE: Room = Room::new();
        let scratch = Scratch::new("upload-content");
        let dir = scratch.join("uploads");
        let page = receive(&dir, &FREE, "a.png", None, 100, "<script>".into()).await;
        assert_eq!(status(page), Some(415));
        assert_eq!(files(&dir), 0);
        let picture = receive(&dir, &FREE, "a.png", None, 100, PNG.to_vec().into()).await;
        assert!(picture.is_ok());
    }

    /// Files on their way together may not pass the room of the hub: the one that would is turned away at once (known
    /// size) or when its bytes pass it (no size), and what a file held is given back when it is gone.
    #[tokio::test]
    async fn files_on_their_way_together_stay_within_the_room() {
        static ROOM: Room = Room::new();
        let scratch = Scratch::new("upload-room");
        let dir = scratch.join("uploads");
        let file = |size| stream(dir.clone(), (&ROOM, 100), size, 100, vec![0u8; 60].into());
        let first = file(Some(60)).await.expect("the first file fits");
        assert_eq!(ROOM.0.load(Ordering::SeqCst), 60);
        // Known size: refused before a byte is read.
        assert_eq!(status(file(Some(60)).await), Some(503));
        // No size: stopped when its bytes pass the room.
        assert_eq!(status(file(None).await), Some(503));
        assert_eq!(ROOM.0.load(Ordering::SeqCst), 60, "a refusal holds nothing");
        drop(first);
        assert_eq!(
            ROOM.0.load(Ordering::SeqCst),
            0,
            "a gone file gives it back"
        );
        assert!(file(Some(60)).await.is_ok());
    }

    /// The room of the open function is two files of the largest size.
    #[tokio::test]
    async fn two_of_the_largest_files_are_taken_at_once_a_third_waits() {
        static ROOM: Room = Room::new();
        let scratch = Scratch::new("upload-two");
        let dir = scratch.join("uploads");
        let file = || receive(&dir, &ROOM, "a.txt", Some(10), 10, vec![0u8; 10].into());
        let _one = file().await.expect("one");
        let _two = file().await.expect("two");
        assert_eq!(status(file().await), Some(503));
    }

    #[tokio::test(start_paused = true)]
    async fn a_transfer_that_stands_still_is_given_up() {
        struct Still;
        impl HttpBody for Still {
            type Data = axum::body::Bytes;
            type Error = std::convert::Infallible;
            fn poll_frame(
                self: Pin<&mut Self>,
                _: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>>
            {
                std::task::Poll::Pending
            }
        }
        static FREE: Room = Room::new();
        let scratch = Scratch::new("upload-still");
        let dir = scratch.join("uploads");
        let began = tokio::time::Instant::now();
        let still = receive(&dir, &FREE, "a.txt", None, 100, Body::new(Still)).await;
        assert_eq!(began.elapsed().as_secs(), 60);
        assert_eq!(status(still), Some(408));
        assert_eq!(files(&dir), 0);
    }

    #[test]
    fn only_old_leftovers_are_swept() {
        let scratch = Scratch::new("upload-sweep");
        let dir = scratch.join("uploads");
        std::fs::create_dir_all(&dir).expect("the folder");
        for name in ["old", "young"] {
            std::fs::write(dir.join(name), b"x").expect("a file");
        }
        let long_ago = std::time::SystemTime::now() - LEFTOVER_AFTER - Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(dir.join("old"))
            .and_then(|f| f.set_modified(long_ago))
            .expect("an old file");
        sweep(&dir);
        assert!(!dir.join("old").exists());
        assert!(dir.join("young").exists());
        sweep(&scratch.join("not-there"));
    }
}
