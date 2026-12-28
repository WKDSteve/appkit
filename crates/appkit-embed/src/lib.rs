//! The build script of an app with a page: the built page goes into the program as a table of names, types and bytes.
//!
//! ```no_run
//! // build.rs
//! appkit_embed::Pages::new("../../ui")
//!     .folder(appkit_embed::Folder::new("dist"))
//!     .write();
//! appkit_embed::program_icon("../../assets/tasks-desktop.res");
//! ```
//!
//! The program reads the table with `appkit_hub::embedded_pages!()`. A request is answered from the table or not at all;
//! what may be a name in it ([`plain_name`]) and which types there are ([`content_type`]) stands here once, for the table
//! and for the folder a developer's hub reads (`appkit_hub::pages::UiFiles::load`).
//!
//! A build without the page embeds nothing and the hub shows its placeholder.
//!
//! Cargo decides by modification times whether to run a build script again, and every run makes it compile the crate
//! again, whatever the script wrote. So [`Pages::write`] names the folders whose change matters:
//!
//! * While every folder is there it watches those (cargo looks at every file in them): a new build of the page, a changed
//!   or added file.
//! * While one is missing it watches the folder they appear in. A folder that is moved back into place keeps the old times
//!   of its files, but moving it in changes the time of the one above, so the next build sees it.
//!
//! What it writes holds a hash of the files and is written only when it differs. One case is left: a folder swapped for
//! another one with no build in between; `cargo clean -p <crate>` builds it again.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// The most one file may be, here and in a folder that is read at the start.
pub const MAX_FILE: u64 = 4 * 1024 * 1024;

/// The file `Pages::write` makes in `OUT_DIR`.
const TABLE: &str = "ui_embedded.rs";

/// The type a file of the page is sent as; `None` for a kind a page has no use for, which is then no part of it.
#[must_use]
pub fn content_type(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "webmanifest" => "application/manifest+json",
        _ => return None,
    })
}

/// Whether `name` can stand in an address as it is and names one file: letters, digits, `.`, `_` and `-`, not hidden.
#[must_use]
pub fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Whether a file of this type is worth compressing: text. Pictures and fonts are compressed in their own format.
#[must_use]
pub fn compressible(content_type: &str) -> bool {
    content_type.starts_with("text/")
        || content_type.starts_with("application/json")
        || content_type.starts_with("application/manifest+json")
        || content_type.starts_with("image/svg+xml")
}

/// The file compressed with gzip, at the best level, when that makes it smaller. The same bytes give the same result (no
/// time or name in the header), so a build with the same page embeds the same files.
#[cfg(feature = "gzip")]
#[must_use]
pub fn gzip(bytes: &[u8]) -> Option<Vec<u8>> {
    use std::io::Write as _;
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    encoder.write_all(bytes).ok()?;
    let packed = encoder.finish().ok()?;
    (packed.len() < bytes.len()).then_some(packed)
}

/// One built page: its `index.html` and the files directly in some folders beside it. Files of other places, names that
/// are not plain and unknown types are left out.
pub struct Folder {
    name: String,
    under: String,
    files: Vec<String>,
    folders: Vec<String>,
    required: Option<(String, String)>,
    gzip: bool,
}

impl Folder {
    /// The page of the app, in the folder `name`: `index.html` and what lies directly in `assets`.
    #[must_use]
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            under: String::new(),
            files: vec!["index.html".to_owned()],
            folders: vec!["assets".to_owned()],
            required: None,
            gzip: false,
        }
    }

    /// The installable page of a phone, which the kit serves under `/m/`: also its manifest, its worker and `icons`.
    #[must_use]
    pub fn phone(name: &str) -> Self {
        let mut page = Self::new(name);
        page.under = "m/".to_owned();
        page.files
            .extend(["manifest.webmanifest", "sw.js"].map(str::to_owned));
        page.folders.push("icons".to_owned());
        page
    }

    /// Where the variable `env` is set, a build without this page fails with `hint` instead of making a program that
    /// lacks it: for CI and releases.
    #[must_use]
    pub fn required_by(mut self, env: &str, hint: &str) -> Self {
        self.required = Some((env.to_owned(), hint.to_owned()));
        self
    }

    /// Put a gzip version of each text beside it. For a page that crosses a network; on loopback it saves nothing that can
    /// be measured and makes the program larger.
    #[cfg(feature = "gzip")]
    #[must_use]
    pub fn gzip(mut self) -> Self {
        self.gzip = true;
        self
    }

    /// The files of the page as (name in the table, path); none without an `index.html`.
    fn entries(&self, dir: &Path) -> Vec<(String, PathBuf)> {
        let mut entries = Vec::new();
        if !dir.join("index.html").is_file() {
            return entries;
        }
        for name in &self.files {
            let path = dir.join(name);
            if path.is_file() {
                entries.push((format!("{}{name}", self.under), path));
            }
        }
        for folder in &self.folders {
            let Ok(found) = std::fs::read_dir(dir.join(folder)) else {
                continue;
            };
            for entry in found.flatten() {
                let (name, path) = (entry.file_name(), entry.path());
                if let Some(name) = name.to_str()
                    && plain_name(name)
                    && path.is_file()
                    && content_type(&path).is_some()
                {
                    entries.push((format!("{}{folder}/{name}", self.under), path));
                }
            }
        }
        entries
    }
}

/// The pages of a program, below one folder.
pub struct Pages {
    ui: PathBuf,
    folders: Vec<Folder>,
    hint: Option<String>,
}

impl Pages {
    /// `ui` is the folder the built pages appear in, from the folder of the crate.
    #[must_use]
    pub fn new(ui: impl Into<PathBuf>) -> Self {
        Self {
            ui: ui.into(),
            folders: Vec::new(),
            hint: None,
        }
    }

    #[must_use]
    pub fn folder(mut self, folder: Folder) -> Self {
        self.folders.push(folder);
        self
    }

    /// Say `text` as a warning of the build when no page is there: how it is built.
    #[must_use]
    pub fn hint(mut self, text: &str) -> Self {
        self.hint = Some(text.to_owned());
        self
    }

    /// Write the table and tell cargo what to watch. For a build script.
    ///
    /// # Panics
    ///
    /// Outside of a build script, when a page that is required is missing, and when a file is too large or cannot be
    /// read or written: a build that went on would make a program with a hole.
    pub fn write(&self) {
        let var = |name: &str| {
            PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set")))
        };
        let manifest = var("CARGO_MANIFEST_DIR");
        let said = self
            .build(&manifest, &var("OUT_DIR"), |env| {
                std::env::var_os(env).is_some()
            })
            .unwrap_or_else(|why| panic!("{why}"));
        for line in said {
            println!("cargo:{line}");
        }
    }

    /// Writes the table to `out` and gives the lines for cargo.
    fn build(
        &self,
        manifest: &Path,
        out: &Path,
        is_set: impl Fn(&str) -> bool,
    ) -> Result<Vec<String>, String> {
        let ui = manifest.join(&self.ui);
        let mut said = Vec::new();
        let dirs: Vec<PathBuf> = self.folders.iter().map(|f| ui.join(&f.name)).collect();
        // A path that is not there counts as changed on every build, so without `ui` (the crate built on its own) the
        // script itself is watched.
        let watched = if dirs.iter().all(|dir| dir.is_dir()) {
            dirs.clone()
        } else if ui.is_dir() {
            vec![ui]
        } else {
            vec![manifest.join("build.rs")]
        };
        said.extend(
            watched
                .iter()
                .map(|path| format!("rerun-if-changed={}", path.display())),
        );

        let mut entries = Vec::new();
        for (folder, dir) in self.folders.iter().zip(&dirs) {
            let found = folder.entries(dir);
            if let Some((env, hint)) = &folder.required {
                said.push(format!("rerun-if-env-changed={env}"));
                if found.is_empty() && is_set(env) {
                    return Err(format!(
                        "{env} is set but {} is missing: {hint}",
                        dir.join("index.html").display()
                    ));
                }
            }
            entries.extend(
                found
                    .into_iter()
                    .map(|(key, path)| (key, path, folder.gzip)),
            );
        }
        entries.sort();
        if entries.is_empty()
            && let Some(hint) = &self.hint
        {
            said.push(format!("warning={hint}"));
        }
        let table = table(&entries, out)?;
        write_changed(&out.join(TABLE), table.as_bytes())?;
        Ok(said)
    }
}

/// The table as the source of a slice: `(name, type, bytes, gzip version)`.
fn table(entries: &[(String, PathBuf, bool)], out: &Path) -> Result<String, String> {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut rows = String::new();
    for (key, path, compress) in entries {
        let bytes =
            std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        if bytes.len() as u64 > MAX_FILE {
            return Err(format!(
                "{} is larger than {MAX_FILE} bytes",
                path.display()
            ));
        }
        fnv(&mut hash, key.as_bytes());
        fnv(&mut hash, &bytes);
        let kind =
            content_type(path).ok_or_else(|| format!("{} has no known type", path.display()))?;
        let packed = packed(key, kind, &bytes, *compress, out)?
            .map_or_else(|| "None".to_owned(), |file| format!("Some({file})"));
        writeln!(
            rows,
            "    ({key:?}, {kind:?}, {}, {packed}),",
            include(path)
        )
        .expect("write to a string");
    }
    Ok(format!(
        "// generated by appkit-embed; the files hash to {hash:016x}\n&[\n{rows}]\n"
    ))
}

/// The expression that puts `path` into the program. `{:?}` escapes the backslashes of a Windows path.
fn include(path: &Path) -> String {
    let full = path.canonicalize().unwrap_or_else(|_| path.to_owned());
    format!(
        "include_bytes!({:?}).as_slice()",
        full.display().to_string()
    )
}

/// The gzip version of a text, written below `out`.
#[cfg(feature = "gzip")]
fn packed(
    key: &str,
    kind: &str,
    bytes: &[u8],
    compress: bool,
    out: &Path,
) -> Result<Option<String>, String> {
    if !compress || !compressible(kind) {
        return Ok(None);
    }
    let Some(packed) = gzip(bytes) else {
        return Ok(None);
    };
    let dir = out.join("ui_gzip");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
    // `+` is in no plain name, so two files never get the same one.
    let file = dir.join(format!("{}.gz", key.replace('/', "+")));
    write_changed(&file, &packed)?;
    Ok(Some(include(&file)))
}

#[cfg(not(feature = "gzip"))]
#[allow(clippy::unnecessary_wraps)]
fn packed(_: &str, _: &str, _: &[u8], _: bool, _: &Path) -> Result<Option<String>, String> {
    Ok(None)
}

/// Written only when it differs: an unchanged file does not make the crate build again.
fn write_changed(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if std::fs::read(path).ok().as_deref() == Some(bytes) {
        return Ok(());
    }
    std::fs::write(path, bytes).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

/// FNV-1a, 64 bit: a fingerprint of the files, not a security measure.
fn fnv(hash: &mut u64, bytes: &[u8]) {
    for b in bytes {
        *hash ^= u64::from(*b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

/// The icon of the program, which Explorer shows and a link takes from its target: the compiled resource the icon
/// generator writes, from the folder of the crate. The linker of MSVC takes it as it is; elsewhere nothing happens.
///
/// # Panics
///
/// Outside of a build script.
pub fn program_icon(resource: impl AsRef<Path>) {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let manifest = std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set");
        let resource = Path::new(&manifest).join(resource);
        println!("cargo:rerun-if-changed={}", resource.display());
        println!("cargo:rustc-link-arg-bins={}", resource.display());
    }
}

#[cfg(test)]
mod tests {
    use appkit_scratch::Scratch;

    use super::*;

    fn put(dir: &Path, files: &[(&str, &str)]) {
        for (name, text) in files {
            let path = dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    /// A crate folder with `ui` beside it, and an empty `out`.
    fn app(name: &str, files: &[(&str, &str)]) -> (Scratch, PathBuf, PathBuf) {
        let dir = Scratch::new(&format!("embed-{name}"));
        let (manifest, out) = (dir.join("hub"), dir.join("out"));
        for folder in [&manifest, &out] {
            std::fs::create_dir(folder).unwrap();
        }
        put(&dir.join("ui"), files);
        (dir, manifest, out)
    }

    fn names(out: &Path) -> Vec<String> {
        let text = std::fs::read_to_string(out.join(TABLE)).unwrap();
        text.lines()
            .filter_map(|l| l.trim().strip_prefix("(\"")?.split('"').next())
            .map(str::to_owned)
            .collect()
    }

    fn page() -> Pages {
        Pages::new("../ui").folder(Folder::new("dist"))
    }

    #[test]
    fn only_the_page_and_plain_files_of_known_types_directly_in_its_folders_are_embedded() {
        let (_dir, manifest, out) = app(
            "names",
            &[
                ("dist/index.html", "<html>"),
                ("dist/other.html", "no"),
                ("dist/assets/app-1.js", "x"),
                ("dist/assets/.hidden.js", "no"),
                ("dist/assets/a b.js", "no"),
                ("dist/assets/notes.txt", "no"),
                ("dist/assets/deep/x.js", "no"),
                ("dist/icons/i.png", "no: only a phone page has icons"),
                ("dist-mobile/index.html", "phone"),
                ("dist-mobile/sw.js", "w"),
                ("dist-mobile/icons/i.png", "p"),
                ("secret.html", "no"),
            ],
        );
        page()
            .folder(Folder::phone("dist-mobile"))
            .build(&manifest, &out, |_| false)
            .unwrap();
        assert_eq!(
            names(&out),
            [
                "assets/app-1.js",
                "index.html",
                "m/icons/i.png",
                "m/index.html",
                "m/sw.js"
            ]
        );
    }

    #[test]
    fn a_folder_without_an_index_is_no_page_and_the_build_says_how_to_make_one() {
        let (_dir, manifest, out) = app("none", &[("dist/assets/app.js", "x")]);
        let said = page()
            .hint("pnpm build")
            .build(&manifest, &out, |_| false)
            .unwrap();
        assert_eq!(names(&out), [""; 0]);
        assert!(said.contains(&"warning=pnpm build".to_owned()), "{said:?}");
    }

    #[test]
    fn a_page_that_is_required_and_missing_ends_the_build() {
        let (_dir, manifest, out) = app("required", &[("dist/index.html", "x")]);
        let pages = page().folder(Folder::phone("dist-mobile").required_by("NEED_PHONE", "run it"));
        let said = pages.build(&manifest, &out, |_| false).unwrap();
        assert!(said.contains(&"rerun-if-env-changed=NEED_PHONE".to_owned()));
        let why = pages
            .build(&manifest, &out, |env| env == "NEED_PHONE")
            .unwrap_err();
        assert!(
            why.contains("NEED_PHONE") && why.contains("run it"),
            "{why}"
        );
    }

    #[test]
    fn cargo_watches_the_pages_or_the_folder_they_appear_in() {
        let watched = |said: Vec<String>| -> Vec<String> {
            said.iter()
                .filter_map(|l| l.strip_prefix("rerun-if-changed="))
                .map(|p| {
                    Path::new(p)
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned()
                })
                .collect()
        };
        let (dir, manifest, out) = app("watch", &[("dist/index.html", "x")]);
        let two = || page().folder(Folder::phone("dist-mobile"));
        let see = |pages: Pages| watched(pages.build(&manifest, &out, |_| false).unwrap());
        assert_eq!(see(page()), ["dist"]);
        assert_eq!(see(two()), ["ui"]);
        std::fs::create_dir(dir.join("ui").join("dist-mobile")).unwrap();
        assert_eq!(see(two()), ["dist", "dist-mobile"]);
        std::fs::remove_dir_all(dir.join("ui")).unwrap();
        assert_eq!(see(two()), ["build.rs"]);
    }

    #[test]
    fn the_table_changes_with_the_files_and_is_left_alone_otherwise() {
        let (dir, manifest, out) = app("hash", &[("dist/index.html", "one")]);
        let table = out.join(TABLE);
        page().build(&manifest, &out, |_| false).unwrap();
        let first = std::fs::read_to_string(&table).unwrap();
        // A file nobody may write shows whether it is written again.
        let mut rights = std::fs::metadata(&table).unwrap().permissions();
        rights.set_readonly(true);
        std::fs::set_permissions(&table, rights.clone()).unwrap();
        page()
            .build(&manifest, &out, |_| false)
            .expect("the same files write nothing");
        #[allow(clippy::permissions_set_readonly_false)] // a file of this test, gone in a moment
        rights.set_readonly(false);
        std::fs::set_permissions(&table, rights).unwrap();
        put(&dir.join("ui"), &[("dist/index.html", "two")]);
        page().build(&manifest, &out, |_| false).unwrap();
        assert_ne!(std::fs::read_to_string(&table).unwrap(), first);
    }

    #[test]
    fn a_file_over_the_limit_ends_the_build() {
        let (dir, manifest, out) = app("big", &[("dist/index.html", "x")]);
        let big = "x".repeat(usize::try_from(MAX_FILE).unwrap() + 1);
        put(&dir.join("ui"), &[("dist/assets/big.js", &big)]);
        let why = page().build(&manifest, &out, |_| false).unwrap_err();
        assert!(why.contains("larger than"), "{why}");
    }

    #[test]
    fn names_are_plain() {
        for ok in ["a.js", "index-C2Rauptk.js", "x_y-1.css"] {
            assert!(plain_name(ok), "{ok}");
        }
        let long = "a".repeat(129);
        for bad in [
            "", ".", "..", ".hidden", "a b.js", "a/b.js", "a\\b.js", "a%2e.js", "C:x", &long,
        ] {
            assert!(!plain_name(bad), "{bad}");
        }
    }

    #[cfg(feature = "gzip")]
    #[test]
    fn a_page_that_asks_for_it_gets_gzip_versions_of_its_texts() {
        use std::io::Read as _;
        let js = "console.log('the same line');\n".repeat(100);
        let (_dir, manifest, out) = app(
            "gzip",
            &[
                ("dist/index.html", &js),
                ("dist-mobile/index.html", "tiny"),
                ("dist-mobile/assets/app.js", &js),
                ("dist-mobile/icons/i.png", &js),
            ],
        );
        page()
            .folder(Folder::phone("dist-mobile").gzip())
            .build(&manifest, &out, |_| false)
            .unwrap();
        let made: Vec<_> = std::fs::read_dir(out.join("ui_gzip"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        // Not the page on loopback, not a picture, not a text that would grow.
        assert_eq!(made, ["m+assets+app.js.gz"]);
        let packed = std::fs::read(out.join("ui_gzip").join(&made[0])).unwrap();
        let mut plain = String::new();
        flate2::read::GzDecoder::new(packed.as_slice())
            .read_to_string(&mut plain)
            .unwrap();
        assert_eq!(plain, js);
        let table = std::fs::read_to_string(out.join(TABLE)).unwrap();
        assert_eq!(table.matches("Some(").count(), 1, "{table}");
    }
}
