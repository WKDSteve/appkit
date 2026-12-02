//! `--check-start`: would the app start? The crate `appkit-check-start`, with an [`answer`] and a [`usage`] that
//! first attach a window program to the console of the terminal it was started from ([`crate::console`]), so the
//! line reaches the caller also from a release build without a console of its own.

pub use appkit_check_start::{
    requested, Check, Report, EXIT_OK, EXIT_RED, EXIT_USAGE, PROVES, SCHEMA, SWITCH,
};

/// Write the line of `report` to the console of the caller and give the exit code for `std::process::exit`.
pub fn answer(report: &Report) -> i32 {
    crate::console::attach_parent();
    appkit_check_start::answer(report)
}

/// Wrong usage: the reason on stderr, exit 2.
pub fn usage(why: &str) -> i32 {
    crate::console::attach_parent();
    appkit_check_start::usage(why)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_core_hands_out_the_crate_of_its_own() {
        let r = Report::new("1", vec![Check::new("a", true, "b")]);
        assert_eq!(r.schema, SCHEMA);
        assert_eq!(requested(&[SWITCH]), Some(Ok(())));
        assert_eq!(r.exit_code(), EXIT_OK);
    }
}
