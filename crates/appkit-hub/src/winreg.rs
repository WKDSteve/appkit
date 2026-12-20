//! Windows: the few things the kit asks of the registry of the current user and the machine (a value of a key, whether a
//! key is there; a string value written or removed), through the registry API of the system. No `reg.exe`: a program
//! that starts the tools of the system to change the login entries is a pattern an endpoint protection reads as an
//! attack (appkit/edr-ausloeser-aus-allen-nativen-apps-entfernen).
//!
//! Keys are named as `reg.exe` names them (`HKCU\Software\...`, `HKLM\Software\...`). Strings are read and written
//! as UTF-16, so a path with any character comes back as it is (`reg.exe` printed in the code page of the console).
#![allow(unsafe_code)]

use windows_sys::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegDeleteKeyValueW, RegDeleteTreeW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
    RegQueryInfoKeyW, RegSetKeyValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
    REG_EXPAND_SZ, REG_SZ, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};

/// The largest value that is read: a path, or a command line.
const MAX_VALUE_UNITS: usize = 32 * 1024;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The root and the rest of a key named as `reg.exe` names it.
fn split(key: &str) -> Result<(HKEY, Vec<u16>), String> {
    let (root, rest) = key.split_once('\\').unwrap_or((key, ""));
    let root = match root.to_ascii_uppercase().as_str() {
        "HKCU" | "HKEY_CURRENT_USER" => HKEY_CURRENT_USER,
        "HKLM" | "HKEY_LOCAL_MACHINE" => HKEY_LOCAL_MACHINE,
        _ => return Err(format!("not a key of the user or the machine: {key}")),
    };
    Ok((root, wide(rest)))
}

fn os_error(code: u32) -> String {
    std::io::Error::from_raw_os_error(code as i32).to_string()
}

/// Whether `key` is there (and may be read).
///
/// # Errors
///
/// The key is not one of the user or the machine.
pub fn key_exists(key: &str) -> Result<bool, String> {
    let (root, sub) = split(key)?;
    let mut opened: HKEY = std::ptr::null_mut();
    // SAFETY: `sub` ends with a NUL; `opened` receives a key we close below.
    let code = unsafe { RegOpenKeyExW(root, sub.as_ptr(), 0, KEY_READ, &mut opened) };
    if code == ERROR_SUCCESS {
        // SAFETY: the key RegOpenKeyExW opened, closed once.
        unsafe { RegCloseKey(opened) };
        return Ok(true);
    }
    Ok(false)
}

/// The string `value` of `key` as it is stored (`%VAR%` not expanded); `None` when the key or the value is not there,
/// is not a string or may not be read.
///
/// # Errors
///
/// The key is not one of the user or the machine.
pub fn get(key: &str, value: &str) -> Result<Option<String>, String> {
    Ok(get_typed(key, value)?.map(|(text, _)| text))
}

/// Like [`get`], and whether the value is an expandable string (`REG_EXPAND_SZ`, which holds `%VAR%` that the system
/// expands when it reads it) rather than a plain one.
///
/// # Errors
///
/// The key is not one of the user or the machine.
pub fn get_typed(key: &str, value: &str) -> Result<Option<(String, bool)>, String> {
    Ok(match read_value(key, value)? {
        Read::Found(text, expand) => Some((text, expand)),
        Read::Missing | Read::Failed(_) => None,
    })
}

/// Like [`get_typed`], but `None` only when the key or the value is not there. Whoever writes the value back after
/// changing it reads with this: a value that is there and could not be read (no right to it, too large, not a
/// string) is an error, never "nothing there", or the write would replace what it could not see.
///
/// # Errors
///
/// The key is not one of the user or the machine, or the value is there and could not be read.
pub fn get_typed_strict(key: &str, value: &str) -> Result<Option<(String, bool)>, String> {
    match read_value(key, value)? {
        Read::Found(text, expand) => Ok(Some((text, expand))),
        Read::Missing => Ok(None),
        Read::Failed(why) => Err(why),
    }
}

/// What reading a string value came to.
enum Read {
    Found(String, bool),
    /// The key or the value is not there.
    Missing,
    /// It is there and could not be read: why.
    Failed(String),
}

fn read_value(key: &str, value: &str) -> Result<Read, String> {
    let (root, sub) = split(key)?;
    let name = wide(value);
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
    let mut bytes = 0u32;
    let mut kind = 0u32;
    // SAFETY: a call without a buffer only asks for the size.
    let code = unsafe {
        RegGetValueW(
            root,
            sub.as_ptr(),
            name.as_ptr(),
            flags,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut bytes,
        )
    };
    match code {
        ERROR_SUCCESS => {}
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => return Ok(Read::Missing),
        other => return Ok(Read::Failed(os_error(other))),
    }
    if bytes as usize > MAX_VALUE_UNITS * 2 {
        return Ok(Read::Failed(format!(
            "the value is larger than {MAX_VALUE_UNITS} characters"
        )));
    }
    let mut buf = vec![0u16; (bytes as usize).div_ceil(2) + 1];
    let mut size =
        u32::try_from(buf.len() * 2).map_err(|_| "a value that is too large".to_owned())?;
    // SAFETY: `buf` holds `size` bytes; `kind` receives the type of the value.
    let code = unsafe {
        RegGetValueW(
            root,
            sub.as_ptr(),
            name.as_ptr(),
            flags,
            &mut kind,
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if code != ERROR_SUCCESS {
        return Ok(Read::Failed(os_error(code)));
    }
    let units = (size as usize / 2).min(buf.len());
    let text = &buf[..units];
    let end = text.iter().position(|&u| u == 0).unwrap_or(text.len());
    Ok(Read::Found(
        String::from_utf16_lossy(&text[..end]),
        kind == REG_EXPAND_SZ,
    ))
}

/// A string value of a key, as [`values`] lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Value {
    pub name: String,
    /// As it is stored (`%VAR%` not expanded).
    pub text: String,
    /// Whether it is an expandable string (`REG_EXPAND_SZ`).
    pub expand: bool,
}

/// The string values of `key` (`REG_SZ` and `REG_EXPAND_SZ`), in the order the system lists them; values of
/// another type and values larger than a path or a command line are left out. A key that is not there has none.
/// This is how a program reads `HKCU\Environment`, whose names are whatever the user set.
///
/// # Errors
///
/// The key is not one of the user or the machine, it may not be read, or it kept changing while it was read.
pub fn values(key: &str) -> Result<Vec<Value>, String> {
    let (root, sub) = split(key)?;
    let mut opened: HKEY = std::ptr::null_mut();
    // SAFETY: `sub` ends with a NUL; `opened` receives a key we close below.
    let code = unsafe { RegOpenKeyExW(root, sub.as_ptr(), 0, KEY_READ, &mut opened) };
    match code {
        ERROR_SUCCESS => {}
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => return Ok(Vec::new()),
        other => return Err(os_error(other)),
    }
    // A value written between the size query and the read makes a buffer too small: read again, a few times.
    let mut result = Err("the key kept changing while it was read".to_owned());
    for _ in 0..3 {
        match enum_values(opened) {
            Err(code) if code == ERROR_MORE_DATA => {}
            Err(code) => {
                result = Err(os_error(code));
                break;
            }
            Ok(list) => {
                result = Ok(list);
                break;
            }
        }
    }
    // SAFETY: the key RegOpenKeyExW opened, closed once.
    unsafe { RegCloseKey(opened) };
    result
}

fn enum_values(key: HKEY) -> Result<Vec<Value>, u32> {
    let mut count = 0u32;
    let mut max_name = 0u32;
    let mut max_data = 0u32;
    // SAFETY: only the counts are asked for; every other pointer is null, which the call allows.
    let code = unsafe {
        RegQueryInfoKeyW(
            key,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut count,
            &mut max_name,
            &mut max_data,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if code != ERROR_SUCCESS {
        return Err(code);
    }
    let mut name = vec![0u16; max_name as usize + 1];
    let mut data = vec![0u16; (max_data as usize).div_ceil(2) + 1];
    let mut list = Vec::new();
    for index in 0.. {
        let mut name_len = u32::try_from(name.len()).map_err(|_| ERROR_MORE_DATA)?;
        let mut data_len = u32::try_from(data.len() * 2).map_err(|_| ERROR_MORE_DATA)?;
        let mut kind = 0u32;
        // SAFETY: `name` holds `name_len` characters and `data` holds `data_len` bytes; the call writes no more.
        let code = unsafe {
            RegEnumValueW(
                key,
                index,
                name.as_mut_ptr(),
                &mut name_len,
                std::ptr::null(),
                &mut kind,
                data.as_mut_ptr().cast(),
                &mut data_len,
            )
        };
        match code {
            ERROR_SUCCESS => {}
            ERROR_NO_MORE_ITEMS => break,
            other => return Err(other),
        }
        if (kind != REG_SZ && kind != REG_EXPAND_SZ) || data_len as usize > MAX_VALUE_UNITS * 2 {
            continue;
        }
        let units = (data_len as usize / 2).min(data.len());
        let text = &data[..units];
        let end = text.iter().position(|&u| u == 0).unwrap_or(text.len());
        let name_units = (name_len as usize).min(name.len());
        list.push(Value {
            name: String::from_utf16_lossy(&name[..name_units]),
            text: String::from_utf16_lossy(&text[..end]),
            expand: kind == REG_EXPAND_SZ,
        });
    }
    Ok(list)
}

/// Write the string `value` of `key` (the key is made when it is not there).
///
/// # Errors
///
/// What the system said.
pub fn set(key: &str, value: &str, data: &str) -> Result<(), String> {
    set_typed(key, value, data, false)
}

/// Write the string `value` of `key`, as an expandable string (`REG_EXPAND_SZ`) when `expand` is set: a value that
/// holds `%VAR%` and was expandable must stay so, or every `%VAR%` in it stops working.
///
/// # Errors
///
/// What the system said.
pub fn set_typed(key: &str, value: &str, data: &str, expand: bool) -> Result<(), String> {
    let (root, sub) = split(key)?;
    let name = wide(value);
    let text = wide(data);
    let bytes =
        u32::try_from(text.len() * 2).map_err(|_| "a value that is too large".to_owned())?;
    let kind = if expand { REG_EXPAND_SZ } else { REG_SZ };
    // SAFETY: all strings end with a NUL; `text` holds `bytes` bytes.
    let code = unsafe {
        RegSetKeyValueW(
            root,
            sub.as_ptr(),
            name.as_ptr(),
            kind,
            text.as_ptr().cast(),
            bytes,
        )
    };
    if code == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(os_error(code))
    }
}

/// Tell the programs of the session that the environment of the user changed (`WM_SETTINGCHANGE` with
/// `"Environment"`), as every installer does after it changed `PATH`: Explorer then gives the new value to the
/// terminals it starts from now on. A window that does not answer within a second is not waited for.
pub fn announce_environment() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };
    let area = wide("Environment");
    let mut result = 0usize;
    // SAFETY: `area` ends with a NUL and lives until the call returns; the call only reads it.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            area.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            1000,
            &mut result,
        );
    }
}

/// Remove `value` of `key`. Whether it was there: a value or key that is not there is not an error.
///
/// # Errors
///
/// What the system said (a value that is there and may not be removed).
pub fn delete(key: &str, value: &str) -> Result<bool, String> {
    let (root, sub) = split(key)?;
    let name = wide(value);
    // SAFETY: both strings end with a NUL.
    let code = unsafe { RegDeleteKeyValueW(root, sub.as_ptr(), name.as_ptr()) };
    match code {
        ERROR_SUCCESS => Ok(true),
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(false),
        other => Err(os_error(other)),
    }
}

/// Remove `key` with everything below it. Whether it was there: a key that is not there is not an error.
///
/// # Errors
///
/// What the system said (a key that is there and may not be removed).
pub fn delete_key(key: &str) -> Result<bool, String> {
    let (root, sub) = split(key)?;
    // Never a root itself: `RegDeleteTreeW` with no subkey empties the whole root.
    if sub.len() <= 1 {
        return Err(format!("not a key below a root: {key}"));
    }
    // SAFETY: `sub` ends with a NUL.
    let code = unsafe { RegDeleteTreeW(root, sub.as_ptr()) };
    match code {
        ERROR_SUCCESS => Ok(true),
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(false),
        other => Err(os_error(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reading only, and only what every Windows has: the tests never write the registry of the machine.
    #[test]
    fn a_key_and_a_value_of_every_windows_are_read_as_they_are() {
        assert!(key_exists(r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion").unwrap());
        assert!(!key_exists(r"HKCU\Software\appkit-test-no-such-key-6f1c").unwrap());
        let root = get(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "SystemRoot",
        )
        .unwrap();
        assert!(root.is_some_and(|r| r.len() > 3));
        assert_eq!(
            get(r"HKCU\Software\appkit-test-no-such-key-6f1c", "x").unwrap(),
            None
        );
        assert!(split(r"HKCR\x").is_err());
        assert_eq!(
            delete(r"HKCU\Software\appkit-test-no-such-key-6f1c", "x"),
            Ok(false)
        );
    }

    /// Removing a key that is not there is no error, and a root is never removed (it would empty the hive). The test
    /// writes nothing.
    #[test]
    fn a_key_that_is_not_there_is_not_an_error_and_a_root_is_refused() {
        assert_eq!(
            delete_key(r"HKCU\Software\appkit-test-no-such-key-6f1c"),
            Ok(false)
        );
        assert!(delete_key("HKCU").is_err());
        assert!(delete_key(r"HKCU\").is_err());
    }

    /// Listing the values of a key of every Windows: the system variables have `windir` and `Path`, one of them is an
    /// expandable string with a `%VAR%` in it (`TEMP` is `%SystemRoot%\TEMP`), and a value that is not a string (the
    /// `CurrentMajorVersionNumber` of `CurrentVersion`) is left out. A key that is not there has none.
    #[test]
    fn the_values_of_a_key_are_listed_with_their_type() {
        let env =
            values(r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment").unwrap();
        let windir = env.iter().find(|v| v.name.eq_ignore_ascii_case("windir"));
        assert!(windir.is_some_and(|v| v.text.len() > 3), "{env:?}");
        assert!(
            env.iter().any(|v| v.name.eq_ignore_ascii_case("Path")),
            "{env:?}"
        );
        assert!(
            env.iter().any(|v| v.expand && v.text.contains('%')),
            "{env:?}"
        );
        let version = values(r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion").unwrap();
        assert!(version.iter().any(|v| v.name == "SystemRoot"));
        assert!(!version
            .iter()
            .any(|v| v.name == "CurrentMajorVersionNumber"));
        assert_eq!(
            values(r"HKCU\Software\appkit-test-no-such-key-6f1c"),
            Ok(Vec::new())
        );
        assert!(values(r"HKCR\x").is_err());
    }

    /// The strict read tells a value that is not there from one that is there and cannot be read as a string: the
    /// number `CurrentMajorVersionNumber` (a `REG_DWORD` of every Windows 10 and 11). A writer that took the second
    /// for "nothing there" would replace a whole value (the `PATH` of the user) with one entry.
    #[test]
    fn a_value_that_is_there_but_cannot_be_read_is_an_error_not_nothing() {
        let key = r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        assert_eq!(get(key, "CurrentMajorVersionNumber").unwrap(), None);
        assert!(get_typed_strict(key, "CurrentMajorVersionNumber").is_err());
        assert_eq!(get_typed_strict(key, "appkit-no-such-value-6f1c"), Ok(None));
        assert_eq!(
            get_typed_strict(r"HKCU\Software\appkit-test-no-such-key-6f1c", "x"),
            Ok(None)
        );
        let (root, expand) = get_typed_strict(key, "SystemRoot").unwrap().unwrap();
        assert!(root.len() > 3 && !expand);
    }
}
