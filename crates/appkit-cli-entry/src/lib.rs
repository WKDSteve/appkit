//! The command of an app in the terminal ([`cli_entry`]), and the pieces it stands on: the environment ([`mod@env`]), a file
//! replaced in one step ([`fs`]), the registry of the user ([`winreg`], Windows) and the folder the apps of the family
//! share ([`family_dir`]).
//!
//! A crate of its own for its minimum Rust version: takt cannot take `appkit-core`. Every other app uses the same
//! modules through `appkit_core`, under the names they always had there.

#[cfg(windows)]
#[doc(hidden)]
pub mod acl;
pub mod cli_entry;
pub mod env;
pub mod family_dir;
pub mod fs;
#[cfg(windows)]
pub mod winreg;
