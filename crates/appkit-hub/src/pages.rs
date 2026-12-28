//! The files of an app's page, held in memory: what [`crate::Pages`] is for an app with a built page.
//!
//! The built page is part of the program: `appkit_embed::Pages` in the build script writes the table, and
//! [`embedded_pages!`](crate::embedded_pages) reads it. For development [`UiFiles::load`] reads a folder instead, once, at
//! the start. Either way the files sit in a table keyed by the name the page asks for. **A request is answered from the
//! table or not at all**: no path is ever joined and opened for a request, so there is nothing to climb out of, and no
//! folder is searched that somebody could have put a script in.
//!
//! A page that crosses a network can have gzip versions, made when the program is built (`appkit_embed::Folder::gzip`).
//! The hub sends one to a request that accepts it ([`crate::Pages::encoded`]); nothing is compressed per request.

use std::collections::HashMap;
use std::path::Path;

use appkit_embed::{content_type, plain_name, MAX_FILE};
use axum::body::Bytes;

use crate::{Page, Pages};

/// The most the files of a folder may be together.
const MAX_TOTAL: u64 = 32 * 1024 * 1024;

const INDEX: &str = "index.html";

/// A row of the table: name (`index.html`, `assets/x.js`, `m/index.html`), type, bytes, and the gzip version.
pub type Embedded = (
    &'static str,
    &'static str,
    &'static [u8],
    Option<&'static [u8]>,
);

/// The page that is part of this program, as [`pages::UiFiles`](crate::pages::UiFiles): none when it was built without
/// one. For a crate whose build script calls `appkit_embed::Pages::write`.
///
/// The doctests of a crate get an empty table: rustdoc reads the crate once more after cargo has let go of the target
/// folder. Trees that share one (worktrees) share the `OUT_DIR` too, so by then a build in another tree may have written
/// its table there, with the paths of that tree, which fail once it is gone.
#[macro_export]
macro_rules! embedded_pages {
    () => {{
        #[cfg(not(doctest))]
        const TABLE: &[$crate::pages::Embedded] =
            include!(concat!(env!("OUT_DIR"), "/ui_embedded.rs"));
        #[cfg(doctest)]
        const TABLE: &[$crate::pages::Embedded] = &[];
        $crate::pages::UiFiles::from_static(TABLE)
    }};
}

#[derive(Clone)]
pub struct UiFile {
    pub bytes: Bytes,
    pub content_type: &'static str,
    /// The same file compressed with gzip, where the build made one.
    pub gzip: Option<Bytes>,
}

/// The page of an app. Empty: the hub answers with its placeholder.
#[derive(Clone, Default)]
pub struct UiFiles {
    files: HashMap<String, UiFile>,
}

impl UiFiles {
    #[must_use]
    pub fn none() -> Self {
        Self::default()
    }

    /// The files of a table: the embedded page, or one of a test.
    #[must_use]
    pub fn from_static(table: &[Embedded]) -> Self {
        let files = table
            .iter()
            .map(|(name, content_type, bytes, gzip)| {
                let file = UiFile {
                    bytes: Bytes::from_static(bytes),
                    content_type,
                    gzip: gzip.map(Bytes::from_static),
                };
                ((*name).to_owned(), file)
            })
            .collect();
        Self { files }
    }

    /// Read a build folder: `index.html` and the files directly in `assets/`, as the build script takes them.
    ///
    /// # Errors
    ///
    /// The folder has no `index.html`, a file cannot be read, or one of them or all together are too large: a build that
    /// was cut short or went wrong is not served as if it were whole.
    pub fn load(dir: &Path) -> std::io::Result<Self> {
        let mut found = vec![(INDEX.to_owned(), dir.join(INDEX))];
        if let Ok(entries) = std::fs::read_dir(dir.join("assets")) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str()
                    && plain_name(name)
                {
                    found.push((format!("assets/{name}"), entry.path()));
                }
            }
        }
        let mut files = HashMap::new();
        let mut total = 0u64;
        for (name, path) in found {
            let Some(content_type) = content_type(&path) else {
                continue;
            };
            let meta = std::fs::metadata(&path)?;
            if !meta.is_file() {
                continue;
            }
            total += meta.len();
            if meta.len() > MAX_FILE || total > MAX_TOTAL {
                return Err(std::io::Error::other(format!(
                    "the interface is larger than allowed, at {}",
                    path.display()
                )));
            }
            let file = UiFile {
                bytes: Bytes::from(std::fs::read(&path)?),
                content_type,
                gzip: None,
            };
            files.insert(name, file);
        }
        if !files.contains_key(INDEX) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "no index.html in the interface folder",
            ));
        }
        Ok(Self { files })
    }

    /// The names of the table.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.files.keys().map(String::as_str)
    }

    #[must_use]
    pub fn has_index(&self) -> bool {
        self.files.contains_key(INDEX)
    }

    /// The file for a request path (`/`, `/index.html`, `/assets/x.js`, `/m/`): by its name in the table, as it stands.
    #[must_use]
    pub fn get(&self, request_path: &str) -> Option<&UiFile> {
        let name = match request_path {
            "/" => INDEX,
            // The page of a phone, which the kit serves below `/m/`.
            "/m/" => "m/index.html",
            other => other.strip_prefix('/')?,
        };
        self.files.get(name)
    }
}

impl Pages for UiFiles {
    fn page(&self, request_path: &str) -> Option<Page> {
        self.get(request_path).map(|file| Page {
            bytes: file.bytes.clone(),
            content_type: file.content_type,
        })
    }

    fn has_index(&self) -> bool {
        UiFiles::has_index(self)
    }

    fn encoded(&self, request_path: &str, encoding: &str) -> Option<Bytes> {
        match encoding {
            "gzip" => self.get(request_path)?.gzip.clone(),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use appkit_scratch::Scratch;

    use super::*;

    const HTML: &str = "text/html; charset=utf-8";

    /// A folder with a page and an empty `assets`.
    fn built(name: &str) -> Scratch {
        let dir = Scratch::new(&format!("pages-{name}"));
        std::fs::create_dir(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<html></html>").unwrap();
        dir
    }

    /// Every way to name a file that is there, but not in the table.
    #[test]
    fn a_request_never_opens_a_path_on_the_disk() {
        let dir = built("disk");
        std::fs::write(dir.join("assets").join("app-1.js"), "x").unwrap();
        std::fs::write(dir.join("assets").join("notes.txt"), "no").unwrap();
        std::fs::write(dir.join("secret.html"), "no").unwrap();
        let ui = UiFiles::load(&dir).unwrap();
        // What comes after the start is not served either, and what was read stays as it was.
        std::fs::write(dir.join("assets").join("late.js"), "late").unwrap();
        std::fs::write(dir.join("index.html"), "changed").unwrap();
        let full = dir.join("secret.html").display().to_string();
        for no in [
            "/assets/notes.txt",
            "/assets/late.js",
            "/secret.html",
            "/assets/../secret.html",
            "/assets/../index.html",
            "/assets/..%2findex.html",
            "/assets\\app-1.js",
            "/./index.html",
            "//index.html",
            "/assets/",
            "/assets",
            "/..",
            "",
            "index.html",
            "assets/app-1.js",
            "/C:/Windows/win.ini",
            "/etc/passwd",
            &full,
            &format!("/{full}"),
        ] {
            assert!(ui.page(no).is_none(), "{no}");
            assert!(ui.encoded(no, "gzip").is_none(), "{no}");
        }
        for path in ["/", "/index.html"] {
            let page = ui.page(path).unwrap();
            assert_eq!(
                (&page.bytes[..], page.content_type),
                (&b"<html></html>"[..], HTML)
            );
        }
        assert_eq!(&ui.page("/assets/app-1.js").unwrap().bytes[..], b"x");
    }

    #[test]
    fn the_phone_page_is_served_under_m() {
        let ui = UiFiles::from_static(&[
            ("index.html", HTML, b"desk", None),
            ("m/index.html", HTML, b"phone", Some(b"packed")),
            ("m/sw.js", "text/javascript; charset=utf-8", b"w", None),
        ]);
        assert_eq!(&ui.get("/m/").unwrap().bytes[..], b"phone");
        assert_eq!(&ui.get("/").unwrap().bytes[..], b"desk");
        assert!(ui.get("/m/sw.js").is_some());
        for no in ["/m", "/m/index", "/m/../index.html", "/m//sw.js"] {
            assert!(ui.get(no).is_none(), "{no}");
        }
        for path in ["/m/", "/m/index.html"] {
            assert_eq!(
                ui.encoded(path, "gzip").as_deref(),
                Some(b"packed".as_slice())
            );
        }
        assert_eq!(ui.encoded("/m/", "br"), None);
        assert_eq!(ui.encoded("/", "gzip"), None);
    }

    #[test]
    fn a_folder_without_an_index_is_an_error_and_no_page_has_none() {
        let dir = Scratch::new("pages-empty");
        assert!(UiFiles::load(&dir).is_err());
        assert!(!Pages::has_index(&UiFiles::none()));
        assert!(UiFiles::none().page("/").is_none());
    }

    #[test]
    fn a_folder_that_is_too_large_is_an_error_not_a_hole() {
        let dir = built("big");
        let file = |name: &str, len: u64| {
            let file = std::fs::File::create(dir.join("assets").join(name)).unwrap();
            file.set_len(len).unwrap();
        };
        file("big.js", MAX_FILE + 1);
        assert!(UiFiles::load(&dir).is_err());
        for i in 0..8 {
            file(&format!("part-{i}.js"), MAX_FILE);
        }
        file("big.js", 1);
        let why = UiFiles::load(&dir).err().expect("over the limit together");
        assert!(why.to_string().contains("larger than allowed"), "{why}");
    }
}
