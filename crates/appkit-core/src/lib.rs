//! Building blocks of the local app server, free of any task or Tauri knowledge.
//!
//! The boundary is held from day one (concept 9.6): this crate knows neither
//! tasks nor the shell, so it can move into its own repository when a second
//! app needs the same hardening. Modules arrive with the phase that needs
//! them: `proc` (child processes), `authn` (secrets, host and origin rules,
//! pairing, sessions, rate limit) and `registry` (the discovery file) now;
//! `sse` and `pathguard` follow.

pub mod authn;
pub mod auto_update;
pub mod beat;
pub mod check_start;
pub mod child;
pub mod classes;
pub mod code_ref;
pub mod console;
pub mod family;
#[cfg(windows)]
pub mod handles;
pub mod identity;
pub mod job;
pub mod launch;
pub mod pair_compare;
pub mod proc;
pub mod registry;
pub mod webview_args;
pub mod wish;

// A crate of its own, with the minimum Rust version of the oldest app; here under the names they always had.
#[cfg(windows)]
use appkit_cli_entry::acl;
#[cfg(windows)]
pub use appkit_cli_entry::winreg;
pub use appkit_cli_entry::{cli_entry, env, fs};
