//! The key of a `press` step, by the names Playwright uses (as in a browser sheet): `Space`, `Escape`, `ArrowLeft`,
//! `F3`, one character (`j`, `#`, `?`), each with `Shift+`, `Control+` or `Alt+` before it.

use std::fmt;

/// What is pressed, without the modifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    /// One of [`NAMES`].
    Named(&'static str),
    /// The character the program is to get, wherever the keyboard layout of its window has it.
    Char(char),
}

/// A key with the modifiers the sheet names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chord {
    pub shift: bool,
    pub control: bool,
    pub alt: bool,
    pub key: Key,
}

/// The keys that are pressed by name.
pub const NAMES: [&str; 27] = [
    "Space",
    "Enter",
    "Escape",
    "Tab",
    "Backspace",
    "Insert",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowLeft",
    "ArrowUp",
    "ArrowRight",
    "ArrowDown",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
];

impl fmt::Display for Chord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (held, name) in [
            (self.control, "Control"),
            (self.shift, "Shift"),
            (self.alt, "Alt"),
        ] {
            if held {
                write!(f, "{name}+")?;
            }
        }
        match self.key {
            Key::Named(name) => f.write_str(name),
            Key::Char(c) => write!(f, "{c}"),
        }
    }
}

/// Reads `Control+Shift+k`, `+`, `Shift+ArrowLeft`.
pub fn parse(press: &str) -> Result<Chord, String> {
    // The last `+` is the key itself when nothing follows it: `+`, `Control++`.
    let (held, key) = match press.strip_suffix('+') {
        Some("") => ("", "+"),
        Some(rest) if rest.ends_with('+') => (rest, "+"),
        _ => press
            .rfind('+')
            .map_or(("", press), |at| press.split_at(at + 1)),
    };
    let mut one = key.chars();
    let key = match (NAMES.iter().find(|n| **n == key), one.next(), one.next()) {
        (Some(name), _, _) => Key::Named(name),
        (None, Some(' '), None) => Key::Named("Space"),
        (None, Some(c), None) if !c.is_control() => Key::Char(c),
        _ => {
            return Err(format!(
                "press: unknown key {key:?} in {press:?} (one character, or one of {})",
                NAMES.join(", ")
            ))
        }
    };
    let mut chord = Chord {
        shift: false,
        control: false,
        alt: false,
        key,
    };
    for name in held.split_terminator('+') {
        let flag = match name {
            "Shift" => &mut chord.shift,
            "Control" => &mut chord.control,
            "Alt" => &mut chord.alt,
            _ => {
                return Err(format!(
                    "press: unknown modifier {name:?} in {press:?} (Shift, Control, Alt)"
                ))
            }
        };
        if std::mem::replace(flag, true) {
            return Err(format!("press: {name} is twice in {press:?}"));
        }
    }
    Ok(chord)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chord(shift: bool, control: bool, alt: bool, key: Key) -> Chord {
        Chord {
            shift,
            control,
            alt,
            key,
        }
    }

    #[test]
    fn a_key_is_a_name_or_one_character() {
        for name in NAMES {
            assert_eq!(
                parse(name),
                Ok(chord(false, false, false, Key::Named(name)))
            );
        }
        for c in ['j', 'J', '#', '<', '?', 'ä', '+'] {
            assert_eq!(
                parse(&c.to_string()),
                Ok(chord(false, false, false, Key::Char(c)))
            );
        }
        assert_eq!(parse(" "), parse("Space"));
    }

    #[test]
    fn modifiers_come_before_the_key_and_a_plus_can_be_the_key() {
        assert_eq!(
            parse("Shift+ArrowLeft"),
            Ok(chord(true, false, false, Key::Named("ArrowLeft")))
        );
        assert_eq!(
            parse("Control+Alt+k"),
            Ok(chord(false, true, true, Key::Char('k')))
        );
        assert_eq!(
            parse("Control++"),
            Ok(chord(false, true, false, Key::Char('+')))
        );
        assert_eq!(
            parse("Alt+Control+k").map(|c| c.to_string()),
            Ok("Control+Alt+k".to_owned())
        );
    }

    #[test]
    fn what_is_no_key_is_refused() {
        for press in [
            "",
            "jk",
            "escape",
            "Shift",
            "Shift+",
            "+j",
            "++j",
            "+++",
            "Meta+k",
            "shift+k",
            "Shift+Shift+k",
            "k+Shift",
            "\n",
            "\u{7f}",
        ] {
            assert!(parse(press).is_err(), "{press:?}: {:?}", parse(press));
        }
    }
}
