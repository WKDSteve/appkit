//! No source of the workspace makes its own folder in the temp dir: tests get theirs from
//! `appkit_scratch::Scratch`, which removes it also when the test fails. A test that joined a name to
//! `std::env::temp_dir()` and removed the folder at its end (or never) left some thirty folders in
//! the temp dir on every run.
//!
//! Code that really needs the temp dir itself (not a test) says so on the same line with the marker
//! `temp-dir-ok` and why.

use std::path::{Path, PathBuf};

const MARKER: &str = "temp-dir-ok";

/// The `.rs` files below `dir`. It skips `target` and every folder whose name starts with `.`
/// (`.git`, `.claude/worktrees` of other sessions: their sources are not this checkout's). A folder
/// that is gone by the time it is read (another session removing its worktree) holds nothing.
fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => panic!("{}: {e}", dir.display()),
    };
    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let name = entry.file_name();
        if path.is_dir() {
            if name == "target" || name.to_string_lossy().starts_with('.') {
                continue;
            }
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// The folder of this crate. Cargo sets `CARGO_MANIFEST_DIR` also when it runs the test; that value
/// wins over the one compiled in, which is stale when the binary was built in another checkout that
/// shares the target folder (and that checkout may be gone).
fn own_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")))
}

#[test]
fn the_scan_skips_dot_folders_and_target_and_a_missing_folder() {
    let root = appkit_scratch::Scratch::new("temp-scan");
    let write = |rel: &str| {
        let file = root.join(rel);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "let d = std::env::temp_dir();\n").unwrap();
    };
    write("a/src/lib.rs");
    write(".claude/worktrees/x/crates/b/src/lib.rs");
    write(".git/c.rs");
    write("target/d.rs");
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    assert_eq!(files, [root.join("a").join("src").join("lib.rs")]);

    let mut none = Vec::new();
    rust_files(&root.join("gone"), &mut none);
    assert!(none.is_empty());
}

/// The lines of `text` that reach for the temp dir by hand, as `line: text`.
fn bare_uses(text: &str) -> Vec<String> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| line.contains("temp_dir()") && !line.contains(MARKER))
        .map(|(i, line)| format!("{}: {}", i + 1, line.trim()))
        .collect()
}

#[test]
fn the_detector_sees_a_bare_use_and_lets_the_marked_one_pass() {
    let text = "fn a() {\n    let d = std::env::temp_dir().join(\"x\");\n}\n\
                let t = std::env::temp_dir(); // temp-dir-ok: the folder of the OS\n";
    assert_eq!(
        bare_uses(text),
        ["2: let d = std::env::temp_dir().join(\"x\");"]
    );
}

#[test]
fn no_crate_reaches_for_the_temp_dir_by_hand() {
    let own_dir = own_dir();
    let own = own_dir.as_path();
    let crates = own.parent().expect("the crates folder").to_path_buf();
    let mut files = Vec::new();
    rust_files(&crates, &mut files);
    // The other crates are there: a scan of nothing would pass for the wrong reason.
    assert!(
        files
            .iter()
            .any(|f| f.ends_with(Path::new("src").join("registry.rs"))),
        "the sources of the other crates were not found below {}",
        crates.display()
    );
    let mut found = Vec::new();
    for file in files.iter().filter(|f| !f.starts_with(own)) {
        let text = std::fs::read_to_string(file).unwrap();
        for hit in bare_uses(&text) {
            found.push(format!("{}:{hit}", file.display()));
        }
    }
    assert!(
        found.is_empty(),
        "use appkit_scratch::Scratch for a test folder (it is removed also when the test fails); \
         mark a deliberate use with `{MARKER}`:\n{}",
        found.join("\n")
    );
}
