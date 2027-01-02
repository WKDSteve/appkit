//! The browser arguments of a second webview: the same as the first one's on the same profile.
//!
//! WebView2 (Windows) runs one browser per user data folder, with the arguments the first webview named. A second
//! webview of the app on that folder with other arguments is refused: `0x8007139F`, "The group or resource is not in
//! the correct state to perform the requested operation". It happens where nobody looks for it: the main window takes
//! one more switch in a test run, and the window that is made later does not.
//!
//! An app with a second window of its own (a capture window, a panel) asks [`WebviewArgs`] for every one of them:
//!
//! ```
//! use appkit_core::webview_args::WebviewArgs;
//! use std::path::Path;
//!
//! static ARGS: WebviewArgs = WebviewArgs::new();
//!
//! let profile = Path::new("profile");
//! let main = ARGS.for_window(Some(profile), Some("--disable-popup-blocking"));
//! let capture = ARGS.for_window(Some(profile), None);
//! assert_eq!(main.as_deref(), Some("--disable-popup-blocking"));
//! assert_eq!(capture, main);
//! ```
//!
//! With Tauri the answer goes to `WebviewWindowBuilder::additional_browser_args`; `None` means: do not call it. That
//! call replaces the switches wry sets by itself (`--disable-features=…`, also the one for `autoplay` and for a
//! proxy), so an app that names arguments repeats those it needs, and two windows that name none have the same
//! `autoplay` and proxy.
//!
//! What this does not cover:
//!
//! - The other settings of the environment have to agree as well: browser extensions and the style of the scroll bars.
//! - A window the page opens (`window.open`, `on_new_window`) takes over the environment of its opener and needs
//!   nothing from here.
//! - Another process on the same folder is not known here. A run that needs arguments of its own takes a profile of its
//!   own.
//! - When the window is made: a second webview made in Tauri's `setup`, before the first has come up, was refused with
//!   the same code. Make it on `RunEvent::Ready`, when the event loop runs.
//!
//! On macOS and Linux a webview takes no such arguments; asking does no harm.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// The arguments the first webview on each user data folder was made with, for as long as the app runs.
#[derive(Debug, Default)]
pub struct WebviewArgs {
    first: Mutex<Vec<(Option<PathBuf>, Option<String>)>>,
}

impl WebviewArgs {
    /// Nothing asked for yet. One per program, a `static` or a managed state.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            first: Mutex::new(Vec::new()),
        }
    }

    /// The arguments to make a webview on `folder` with (`None`: the folder the shell takes by itself). The first
    /// window on a folder gets what it `wanted`; every later one gets the same as the first, whatever it `wanted`.
    /// `None`: name no arguments.
    #[must_use]
    pub fn for_window(&self, folder: Option<&Path>, wanted: Option<&str>) -> Option<String> {
        let folder = folder.map(key);
        let mut first = self.first.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, args)) = first.iter().find(|(of, _)| *of == folder) {
            return args.clone();
        }
        let args = wanted.map(str::to_owned);
        first.push((folder, args.clone()));
        args
    }
}

/// One folder, one key: absolute, and on Windows without regard to case. The folder need not exist yet, so links are
/// not resolved.
fn key(folder: &Path) -> PathBuf {
    let path = std::path::absolute(folder).unwrap_or_else(|_| folder.to_owned());
    // Collected anew: without a separator at the end.
    let path: PathBuf = path.components().collect();
    #[cfg(windows)]
    if let Some(text) = path.to_str() {
        return PathBuf::from(text.to_lowercase());
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;

    const SMOKE: &str = "--disable-popup-blocking";

    #[test]
    fn a_later_window_takes_the_arguments_of_the_first() {
        let args = WebviewArgs::new();
        let profile = Some(Path::new("profile"));
        assert_eq!(
            args.for_window(profile, Some(SMOKE)).as_deref(),
            Some(SMOKE)
        );
        assert_eq!(args.for_window(profile, None).as_deref(), Some(SMOKE));
        assert_eq!(
            args.for_window(profile, Some("--other")).as_deref(),
            Some(SMOKE)
        );
    }

    #[test]
    fn a_first_window_without_arguments_counts_too() {
        let args = WebviewArgs::new();
        assert_eq!(args.for_window(None, None), None);
        assert_eq!(args.for_window(None, Some(SMOKE)), None);
    }

    #[test]
    fn another_folder_has_arguments_of_its_own() {
        let args = WebviewArgs::new();
        assert_eq!(args.for_window(None, None), None);
        assert_eq!(
            args.for_window(Some(Path::new("a")), Some(SMOKE))
                .as_deref(),
            Some(SMOKE)
        );
        assert_eq!(
            args.for_window(Some(Path::new("b")), Some("--b"))
                .as_deref(),
            Some("--b")
        );
    }

    #[test]
    fn one_folder_written_in_two_ways_is_one_folder() {
        let args = WebviewArgs::new();
        let full = std::env::current_dir().unwrap().join("profile").join("");
        assert_eq!(
            args.for_window(Some(Path::new("profile")), Some(SMOKE))
                .as_deref(),
            Some(SMOKE)
        );
        assert_eq!(args.for_window(Some(&full), None).as_deref(), Some(SMOKE));
    }

    #[cfg(windows)]
    #[test]
    fn upper_and_lower_case_are_one_folder_on_windows() {
        let args = WebviewArgs::new();
        assert_eq!(
            args.for_window(Some(Path::new(r"C:\Data\Profile")), Some(SMOKE))
                .as_deref(),
            Some(SMOKE)
        );
        assert_eq!(
            args.for_window(Some(Path::new("c:/data/profile")), None)
                .as_deref(),
            Some(SMOKE)
        );
    }
}
