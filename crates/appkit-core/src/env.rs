//! The process environment of a hub, copied once.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;

/// The process environment, copied once. Tests hand in their own.
#[derive(Debug, Clone, Default)]
pub struct Env {
    vars: HashMap<String, OsString>,
    /// Names of variables the engine gets besides the fixed ones of `child_env` (the app's list, which a person may
    /// change in its settings): [`Env::pass`].
    passed: Vec<String>,
}

/// The longest name of a variable a hub passes on.
pub const MAX_PASS_NAME: usize = 64;
/// At most this many names are passed on.
pub const MAX_PASS: usize = 32;

/// Names that change how the engine's Neovim, its Lua or its git start or where they look (`-u NONE` does not keep
/// them out): never passed on, whatever an app's list says. Exact names, then prefixes, compared without case.
const KEPT_OUT: [&str; 5] = ["NVIM", "MYVIMRC", "EXINIT", "VIMINIT", "VIMRUNTIME"];
const KEPT_OUT_PREFIXES: [&str; 6] = ["LIB_NVIM_", "NVIM_", "VIM", "GIT_", "XDG_", "LUA_"];

/// A name a hub may pass on to its engine: a letter or `_`, then letters, digits or `_`, at most
/// [`MAX_PASS_NAME`] bytes, and none that changes how Neovim, Lua or git start (`NVIM_APPNAME`, `VIM*`, `GIT_DIR`,
/// `XDG_*`, `LUA_PATH`, `LIB_NVIM_*`). Anything else (a `=`, a blank, a name with a path in it) is refused.
#[must_use]
pub fn valid_pass_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    let upper = name.to_ascii_uppercase();
    matches!(bytes.next(), Some(b) if b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && name.len() <= MAX_PASS_NAME
        && !KEPT_OUT.contains(&upper.as_str())
        && !KEPT_OUT_PREFIXES.iter().any(|p| upper.starts_with(p))
}

impl Env {
    #[must_use]
    pub fn from_process() -> Self {
        Self {
            vars: std::env::vars_os()
                .filter_map(|(k, v)| k.into_string().ok().map(|k| (key(&k), v)))
                .collect(),
            passed: Vec::new(),
        }
    }

    #[must_use]
    pub fn from_pairs<I, K, V>(pairs: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: AsRef<str>,
        V: Into<OsString>,
    {
        Self {
            vars: pairs
                .into_iter()
                .map(|(k, v)| (key(k.as_ref()), v.into()))
                .collect(),
            passed: Vec::new(),
        }
    }

    /// A variable that is set and not empty.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&OsString> {
        self.vars.get(&key(name)).filter(|v| !v.is_empty())
    }

    #[must_use]
    pub fn path(&self, name: &str) -> Option<PathBuf> {
        self.get(name).map(PathBuf::from)
    }

    /// The same environment, with `names` passed on to the engine besides the fixed ones (`child_env`): a variable the
    /// engine reads that the app knows of (tasks.nvim's `RULES_VAULT`), as the app names it or as a person changed the
    /// list in its settings. A name that is not one ([`valid_pass_name`]) is left out, each name counts once (compared
    /// as [`Env::get`] compares them), and at most [`MAX_PASS`] are kept. The values stay those of the environment: an
    /// unset variable is not passed.
    #[must_use]
    pub fn pass<I, S>(mut self, names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut out: Vec<String> = Vec::new();
        for name in names {
            let name = name.as_ref();
            if valid_pass_name(name)
                && !out.iter().any(|n| key(n) == key(name))
                && out.len() < MAX_PASS
            {
                out.push(name.to_owned());
            }
        }
        self.passed = out;
        self
    }

    /// The names [`Env::pass`] kept, in its order.
    #[must_use]
    pub fn passed(&self) -> &[String] {
        &self.passed
    }

    /// Whether a variable is set (and not empty), without its value: all a settings page may say about one.
    #[must_use]
    pub fn is_set(&self, name: &str) -> bool {
        self.get(name).is_some()
    }
}

/// Variable names are case-insensitive on Windows only.
fn key(name: &str) -> String {
    if cfg!(windows) {
        name.to_ascii_uppercase()
    } else {
        name.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_to_pass_is_a_letter_or_underscore_then_letters_digits_underscores() {
        for good in ["RULES_VAULT", "_X", "a1", &"A".repeat(MAX_PASS_NAME)] {
            assert!(valid_pass_name(good), "{good}");
        }
        for bad in [
            "",
            "1A",
            "A-B",
            "A B",
            "A=B",
            "A/B",
            "Ä",
            &"A".repeat(MAX_PASS_NAME + 1),
        ] {
            assert!(!valid_pass_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_name_that_changes_how_neovim_lua_or_git_start_is_never_passed() {
        for kept_out in [
            "LIB_NVIM_DIR",
            "lib_nvim_path",
            "GIT_DIR",
            "git_work_tree",
            "NVIM_APPNAME",
            "NVIM",
            "VIMINIT",
            "VIMRUNTIME",
            "MYVIMRC",
            "XDG_CONFIG_HOME",
            "xdg_data_home",
            "LUA_PATH",
            "LUA_CPATH",
        ] {
            assert!(!valid_pass_name(kept_out), "{kept_out}");
        }
        for fine in ["RULES_VAULT", "NVIMX", "GITHUB_ACTIONS_X", "MY_VIM"] {
            assert!(valid_pass_name(fine), "{fine}");
        }
    }

    #[test]
    fn pass_keeps_valid_names_once_in_order_and_at_most_the_limit() {
        let env = Env::default().pass(["B", "A=1", "A", "B", "C"]);
        assert_eq!(env.passed(), ["B", "A", "C"]);
        let many: Vec<String> = (0..MAX_PASS + 5).map(|i| format!("V{i}")).collect();
        assert_eq!(Env::default().pass(&many).passed().len(), MAX_PASS);
    }

    #[test]
    fn is_set_says_whether_without_the_value() {
        let env = Env::from_pairs([("SET", "x"), ("EMPTY", "")]);
        assert!(env.is_set("SET"));
        assert!(!env.is_set("EMPTY"));
        assert!(!env.is_set("NONE"));
    }
}
