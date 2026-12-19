//! The file part of an install: the payload is checked before anything is written, every file is
//! copied to `<name>.new` first and swapped in only when all copies worked, and a swap that fails
//! puts every file back, so an install is never a mix of versions.
//!
//! The swap does not end with the files: the old files stay as `<name>.old` until the later
//! steps of the install (shortcut, entry) have worked, and [`Swapped::rollback`] can still put
//! them back then. [`Swapped::commit`] is the point of no return. Portable: only `std::fs`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::Product;

/// A checked release folder.
#[derive(Debug)]
pub struct Payload {
    root: PathBuf,
    /// The first line of `VERSION`.
    pub version: String,
    /// Paths relative to the root, `/`-separated, that are copied.
    files: Vec<String>,
}

impl Payload {
    /// The paths that are installed, relative to the install folder, `/`-separated.
    #[must_use]
    pub fn files(&self) -> &[String] {
        &self.files
    }

    /// The size of the installed files in bytes.
    #[must_use]
    pub fn bytes(&self) -> u64 {
        self.files
            .iter()
            .filter_map(|rel| fs::metadata(dest_of(&self.root, rel)).ok())
            .map(|meta| meta.len())
            .sum()
    }
}

/// `1.2.3` or `1.2.3+abcdef0`.
#[must_use]
pub fn is_version(text: &str) -> bool {
    let (core, build) = match text.split_once('+') {
        Some((core, build)) => (core, Some(build)),
        None => (text, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    let number = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    parts.len() == 3
        && parts.iter().all(|p| number(p))
        && build.is_none_or(|b| {
            b.len() == 7
                && b.bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        })
}

/// Every file below `dir`, relative to `base`, `/`-separated. A link is refused: a release holds none.
fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("cannot read {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("cannot read {}: {e}", dir.display()))?;
        let path = entry.path();
        let kind = fs::symlink_metadata(&path)
            .map_err(|e| format!("cannot read {}: {e}", path.display()))?
            .file_type();
        if kind.is_dir() {
            walk(base, &path, out)?;
        } else if kind.is_file() {
            let rel = path
                .strip_prefix(base)
                .map_err(|e| e.to_string())?
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push(rel);
        } else {
            return Err(format!(
                "{} is a link, which a release does not hold",
                path.display()
            ));
        }
    }
    Ok(())
}

/// The path of `rel` (`/`-separated) below `base`.
fn dest_of(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(base.to_path_buf(), |p, c| p.join(c))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// The path of the program-folder prefix in `/` form: `bin/` or nothing.
fn program_prefix(product: &Product) -> String {
    if product.program_dir.is_empty() {
        String::new()
    } else {
        format!("{}/", product.program_dir)
    }
}

/// Checks that `dir` has the shape of the release of `product`, before anything is written.
///
/// # Errors
/// What is wrong with the folder; nothing was written.
pub fn read_payload(product: &Product, dir: &Path) -> Result<Payload, String> {
    if !dir.is_dir() {
        return Err(format!("no such folder: {}", dir.display()));
    }
    let top = fs::read_dir(dir).map_err(|e| format!("cannot read {}: {e}", dir.display()))?;
    for item in top {
        let name = item.map_err(|e| e.to_string())?.file_name();
        if !product.top_level.iter().any(|t| name == *t) {
            return Err(format!(
                "{} holds '{}', which a release does not: nothing was installed",
                dir.display(),
                name.to_string_lossy()
            ));
        }
    }
    let prefix = program_prefix(product);
    for name in product.programs {
        if !dest_of(dir, &format!("{prefix}{name}")).is_file() {
            return Err(format!(
                "no {prefix}{name} in {} (run this from the unpacked release)",
                dir.display()
            ));
        }
    }
    let mut all = Vec::new();
    walk(dir, dir, &mut all)?;
    if !prefix.is_empty() {
        for rel in &all {
            if let Some(extra) = rel.strip_prefix(&prefix)
                && !product.programs.contains(&extra)
            {
                return Err(format!(
                    "{prefix} holds '{extra}', which a release does not: nothing was installed"
                ));
            }
        }
    }
    for need in product.required.iter().chain(&["VERSION"]) {
        if !all.iter().any(|f| f == need) {
            return Err(format!("no {need} in {}", dir.display()));
        }
    }
    let text =
        fs::read_to_string(dir.join("VERSION")).map_err(|e| format!("cannot read VERSION: {e}"))?;
    let version = text.lines().next().unwrap_or("").trim().to_owned();
    if !is_version(&version) {
        return Err(format!(
            "VERSION says '{version}', which is not a version of a release"
        ));
    }
    all.retain(|f| !product.not_installed.contains(&f.as_str()));
    all.sort();
    Ok(Payload {
        root: dir.to_path_buf(),
        version,
        files: all,
    })
}

/// Whether `dir` holds an install of `product`: a program of it (also an `.new`/`.old` left by a
/// cut short install), in the program folder or in the layout before it (the root), or a `VERSION`.
fn is_installation(product: &Product, dir: &Path) -> bool {
    let prefix = program_prefix(product);
    for name in product.programs {
        for rel in [format!("{prefix}{name}"), (*name).to_owned()] {
            for suffix in ["", ".new", ".old"] {
                if with_suffix(&dest_of(dir, &rel), suffix).is_file() {
                    return true;
                }
            }
        }
    }
    dir.join("VERSION").is_file()
}

fn holds_any_file(dir: &Path) -> bool {
    let mut files = Vec::new();
    walk(dir, dir, &mut files).map_or(true, |()| !files.is_empty())
}

/// The install folder is new, empty or an earlier install of this app: somebody else's files
/// (an `extension` folder of a checkout, a `README.md`) are neither replaced nor swept away.
///
/// # Errors
/// The folder holds files that are not of an install of the app.
pub fn check_install_dir(product: &Product, dir: &Path) -> Result<(), String> {
    if dir.is_dir() && !is_installation(product, dir) && holds_any_file(dir) {
        return Err(format!(
            "{} holds files but no install of {}: nothing was installed; use an empty folder or none",
            dir.display(),
            product.name
        ));
    }
    Ok(())
}

fn copy_all(payload: &Payload, install: &Path) -> Result<(), String> {
    for rel in &payload.files {
        let new = with_suffix(&dest_of(install, rel), ".new");
        if let Some(parent) = new.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        fs::copy(dest_of(&payload.root, rel), &new)
            .map_err(|e| format!("{}: {e}", new.display()))?;
    }
    Ok(())
}

fn drop_new(payload: &Payload, install: &Path) {
    for rel in &payload.files {
        let _ = fs::remove_file(with_suffix(&dest_of(install, rel), ".new"));
    }
}

struct Placed {
    dest: PathBuf,
    had_old: bool,
    placed: bool,
}

/// The files of a swap that has worked, until the install ends: [`commit`](Self::commit) or
/// [`rollback`](Self::rollback).
#[must_use = "a swap that is neither committed nor rolled back leaves .old files behind"]
pub struct Swapped {
    steps: Vec<Placed>,
    dirs: Vec<PathBuf>,
}

impl Swapped {
    /// The install is final: the `.old` files go. One still held by someone stays; the uninstall
    /// takes it away later.
    pub fn commit(self) {
        for step in &self.steps {
            let _ = fs::remove_file(with_suffix(&step.dest, ".old"));
        }
    }

    /// Puts the old files back, takes the new ones away, and the folders that were made for them
    /// when they are empty again.
    pub fn rollback(self) {
        for step in self.steps.iter().rev() {
            if step.placed {
                let _ = fs::remove_file(&step.dest);
            }
            if step.had_old {
                let _ = fs::rename(with_suffix(&step.dest, ".old"), &step.dest);
            }
        }
        for dir in &self.dirs {
            let _ = fs::remove_dir(dir);
        }
    }
}

/// The folders `rel` paths lie in below `install`, deepest first, `install` itself last.
fn folders(payload: &Payload, install: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for rel in &payload.files {
        let mut dir = dest_of(install, rel);
        while dir.pop() && dir.starts_with(install) {
            if !dirs.contains(&dir) {
                dirs.push(dir.clone());
            }
            if dir == install {
                break;
            }
        }
    }
    dirs.sort_by_key(|d| std::cmp::Reverse(d.as_os_str().len()));
    dirs
}

/// Copies the payload next to its places (`.new`) and swaps it in all or nothing. `rename` is the
/// move (a parameter so a test can make one fail); a failure puts every file back.
///
/// # Errors
/// The first file that could not be copied or moved; the installed files are as they were.
pub fn swap_in(
    payload: &Payload,
    install: &Path,
    rename: &mut dyn FnMut(&Path, &Path) -> io::Result<()>,
) -> Result<Swapped, String> {
    // Which folders are new, for the rollback: only those are removed again.
    let made: Vec<PathBuf> = folders(payload, install)
        .into_iter()
        .filter(|d| !d.exists())
        .collect();
    let mut made_all = made;
    if !install.exists() {
        made_all.push(install.to_path_buf());
    }
    fs::create_dir_all(install).map_err(|e| format!("{}: {e}", install.display()))?;
    if let Err(why) = copy_all(payload, install) {
        drop_new(payload, install);
        for dir in &made_all {
            let _ = fs::remove_dir(dir);
        }
        return Err(format!(
            "copying the files failed, the installed ones are unchanged: {why}"
        ));
    }
    let mut swapped = Swapped {
        steps: Vec::new(),
        dirs: made_all,
    };
    let mut failure: Option<String> = None;
    for rel in &payload.files {
        let dest = dest_of(install, rel);
        let had_old = dest.exists();
        if had_old && let Err(e) = rename(&dest, &with_suffix(&dest, ".old")) {
            // Not moved aside: nothing of this step to put back.
            swapped.steps.push(Placed {
                dest: dest.clone(),
                had_old: false,
                placed: false,
            });
            failure = Some(format!("{}: {e}", dest.display()));
            break;
        }
        swapped.steps.push(Placed {
            dest: dest.clone(),
            had_old,
            placed: false,
        });
        match rename(&with_suffix(&dest, ".new"), &dest) {
            Ok(()) => swapped.steps.last_mut().expect("just pushed").placed = true,
            Err(e) => {
                failure = Some(format!("{}: {e}", dest.display()));
                break;
            }
        }
    }
    if let Some(why) = failure {
        swapped.rollback();
        drop_new(payload, install);
        return Err(format!(
            "replacing the files failed, the installed ones were put back: {why}"
        ));
    }
    Ok(swapped)
}

/// Removes what the earlier version had and this one has not: the files of the folders the app
/// sweeps (`Product::swept_dirs`) that went away, and the files of the layout before the program
/// folder (`Product::legacy`). Returns what it says about the legacy files. Call it after
/// [`Swapped::commit`]: it cannot be taken back.
#[must_use]
pub fn sweep_old(product: &Product, payload: &Payload, install: &Path) -> Vec<String> {
    let mut said = Vec::new();
    for name in product.swept_dirs {
        let dir = dest_of(install, name);
        if !dir.is_dir() {
            continue;
        }
        let mut present = Vec::new();
        if walk(install, &dir, &mut present).is_ok() {
            for rel in present {
                if !payload.files.contains(&rel) {
                    let _ = fs::remove_file(dest_of(install, &rel));
                }
            }
        }
        // Empty folders, deepest first (`remove_dir` refuses a folder that holds something).
        let mut dirs = Vec::new();
        collect_dirs(&dir, &mut dirs);
        dirs.sort_by_key(|d| std::cmp::Reverse(d.as_os_str().len()));
        for dir in dirs {
            let _ = fs::remove_dir(&dir);
        }
    }
    for name in product.legacy {
        let old = dest_of(install, name);
        if old.exists() && !payload.files.iter().any(|f| f == name) {
            match fs::remove_file(&old) {
                Ok(()) => said.push(format!("removed {} (an earlier layout)", old.display())),
                Err(e) => said.push(format!("could not remove {} : {e}", old.display())),
            }
        }
    }
    said
}

fn collect_dirs(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            collect_dirs(&path, out);
            out.push(path);
        }
    }
}
