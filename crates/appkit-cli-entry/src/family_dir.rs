//! The folder the apps of the family share: the starters, and the manifests of `appkit_core::family`.

use std::path::PathBuf;

/// The variable that names the family folder (tests, a portable setup).
pub const FAMILY_DIR_VAR: &str = "APPKIT_FAMILY_DIR";

/// A lookup of an environment variable as a path: `None` when it is not set or empty.
pub type Vars<'a> = &'a dyn Fn(&str) -> Option<PathBuf>;

/// The family folder of this machine.
#[must_use]
pub fn family_dir(vars: Vars<'_>) -> Option<PathBuf> {
    if let Some(dir) = vars(FAMILY_DIR_VAR) {
        return Some(dir);
    }
    let base = if cfg!(windows) {
        vars("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        vars("HOME").map(|h| h.join("Library").join("Application Support"))
    } else {
        vars("XDG_DATA_HOME").or_else(|| vars("HOME").map(|h| h.join(".local").join("share")))
    };
    base.map(|b| b.join("appkit-family"))
}
