//! The Windows calls of the install: a shortcut written through the shell, and the registry of
//! the user. Declared here instead of pulling in a crate, as `appkit-uninstall` does; this is the
//! one module of the crate that may hold `unsafe`.
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use crate::{Entry, Shortcut, System, ENTRY_NUMBERS, ENTRY_TEXTS};

type Handle = *mut c_void;

#[repr(C)]
struct Guid(u32, u16, u16, [u8; 8]);

#[repr(C)]
struct Unknown {
    query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}

type SetText = unsafe extern "system" fn(*mut c_void, *const u16) -> i32;

/// `IShellLinkW` in the order of its table; only the methods that are called are typed.
#[repr(C)]
struct ShellLinkCalls {
    unknown: Unknown,
    get_path: unsafe extern "system" fn(*mut c_void, *mut u16, i32, *mut c_void, u32) -> i32,
    get_id_list: usize,
    set_id_list: usize,
    get_description: usize,
    set_description: SetText,
    get_working_directory: usize,
    set_working_directory: SetText,
    get_arguments: usize,
    set_arguments: usize,
    get_hotkey: usize,
    set_hotkey: usize,
    get_show_cmd: usize,
    set_show_cmd: usize,
    get_icon_location: usize,
    set_icon_location: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32,
    set_relative_path: usize,
    resolve: usize,
    set_path: SetText,
}

/// `IPersistFile` in the order of its table.
#[repr(C)]
struct PersistFileCalls {
    unknown: Unknown,
    get_class_id: usize,
    is_dirty: usize,
    load: unsafe extern "system" fn(*mut c_void, *const u16, u32) -> i32,
    save: unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32,
}

#[link(name = "ole32")]
unsafe extern "system" {
    fn CoInitializeEx(reserved: *const c_void, kind: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        class: *const Guid,
        outer: *mut c_void,
        context: u32,
        interface: *const Guid,
        object: *mut *mut c_void,
    ) -> i32;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegGetValueW(
        key: Handle,
        subkey: *const u16,
        value: *const u16,
        flags: u32,
        kind: *mut u32,
        data: *mut c_void,
        size: *mut u32,
    ) -> i32;
    fn RegDeleteTreeW(key: Handle, subkey: *const u16) -> i32;
    fn RegSetKeyValueW(
        key: Handle,
        subkey: *const u16,
        value: *const u16,
        kind: u32,
        data: *const c_void,
        size: u32,
    ) -> i32;
}

/// `HKEY_CURRENT_USER`: `0x8000_0001` sign-extended to the width of a pointer.
const CURRENT_USER: Handle = 0x8000_0001_u32.cast_signed() as isize as Handle;
const ERROR_FILE_NOT_FOUND: i32 = 2;
const RRF_RT_REG_SZ: u32 = 0x2;
const RRF_RT_REG_DWORD: u32 = 0x10;
const REG_SZ: u32 = 1;
const REG_DWORD: u32 = 4;
const COINIT_APARTMENTTHREADED: u32 = 0x2;
const CLSCTX_INPROC_SERVER: u32 = 0x1;
const STGM_READ: u32 = 0x0;
const OLE: [u8; 8] = [0xc0, 0, 0, 0, 0, 0, 0, 0x46];
static CLSID_SHELL_LINK: Guid = Guid(0x0002_1401, 0, 0, OLE);
static IID_SHELL_LINK_W: Guid = Guid(0x0002_14f9, 0, 0, OLE);
static IID_PERSIST_FILE: Guid = Guid(0x0000_010b, 0, 0, OLE);
const PATH_ROOM: usize = 32_768;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn text(data: &[u16]) -> String {
    let len = data.iter().position(|&c| c == 0).unwrap_or(data.len());
    String::from_utf16_lossy(&data[..len])
}

fn problem(code: i32) -> String {
    io::Error::from_raw_os_error(code).to_string()
}

/// A COM object, released when dropped.
struct Object(*mut c_void);

impl Object {
    /// # Safety
    /// The object must have the interface whose table `T` describes.
    unsafe fn calls<T>(&self) -> &T {
        // SAFETY: a COM object starts with the pointer to the table of its interface, which
        // lives as long as the object; the caller says the table is a `T`.
        unsafe { &**self.0.cast::<*const T>() }
    }
}

impl Drop for Object {
    fn drop(&mut self) {
        // SAFETY: every COM interface starts with the calls of IUnknown; the object came from a
        // successful call and is released only here.
        unsafe { (self.calls::<Unknown>().release)(self.0) };
    }
}

/// A new shell link object and its `IPersistFile`.
///
/// # Safety
/// COM must be set up on this thread.
unsafe fn new_link() -> Result<(Object, Object), String> {
    let mut raw = std::ptr::null_mut();
    // SAFETY: the class and interface identifiers live across the call.
    let made = unsafe {
        CoCreateInstance(
            &raw const CLSID_SHELL_LINK,
            std::ptr::null_mut(),
            CLSCTX_INPROC_SERVER,
            &raw const IID_SHELL_LINK_W,
            &raw mut raw,
        )
    };
    if made < 0 || raw.is_null() {
        return Err(format!("no shell link object (0x{made:08x})"));
    }
    let link = Object(raw);
    let mut raw = std::ptr::null_mut();
    // SAFETY: the link object has the calls of IUnknown; the identifier lives across the call.
    let asked = unsafe {
        (link.calls::<Unknown>().query_interface)(link.0, &raw const IID_PERSIST_FILE, &raw mut raw)
    };
    if asked < 0 || raw.is_null() {
        return Err(format!("no IPersistFile on the shell link (0x{asked:08x})"));
    }
    Ok((link, Object(raw)))
}

/// Runs `body` with COM set up on this thread, and takes it down again when this call set it up.
fn with_com<T>(body: impl FnOnce() -> T) -> T {
    // SAFETY: CoInitializeEx takes no pointer that must outlive the call; CoUninitialize is
    // called only when this call's CoInitializeEx succeeded, after `body` (which has dropped
    // every object it made) returned.
    unsafe {
        let set_up = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED);
        let result = body();
        if set_up >= 0 {
            CoUninitialize();
        }
        result
    }
}

/// Writes the shortcut file `link` for `shortcut`.
fn write_link(link: &Path, shortcut: &Shortcut) -> Result<(), String> {
    let path = wide_path(link);
    let target = wide_path(&shortcut.target);
    let work = wide_path(&shortcut.work_dir);
    let icon = wide_path(&shortcut.target);
    let description = wide(&shortcut.description);
    with_com(|| {
        // SAFETY: COM is set up (with_com). Each object is called only through the table of the
        // interface it was asked for; every text ends with a NUL and lives across the calls.
        unsafe {
            let (shell, file) = new_link()?;
            let calls = shell.calls::<ShellLinkCalls>();
            let steps = [
                (calls.set_path)(shell.0, target.as_ptr()),
                (calls.set_working_directory)(shell.0, work.as_ptr()),
                (calls.set_icon_location)(shell.0, icon.as_ptr(), 0),
                (calls.set_description)(shell.0, description.as_ptr()),
            ];
            if let Some(bad) = steps.iter().find(|&&s| s < 0) {
                return Err(format!("the shell refused the shortcut (0x{bad:08x})"));
            }
            let saved = (file.calls::<PersistFileCalls>().save)(file.0, path.as_ptr(), 1);
            if saved < 0 {
                return Err(format!("the shortcut was not saved (0x{saved:08x})"));
            }
            Ok(())
        }
    })
}

/// The program the shortcut `link` starts; `None` when it cannot be read or names none.
#[must_use]
pub fn shortcut_target(link: &Path) -> Option<PathBuf> {
    let link = wide_path(link);
    with_com(|| {
        // SAFETY: as in `write_link`; `path` holds the length it is called with and no find
        // data is asked for (null).
        unsafe {
            let (shell, file) = new_link().ok()?;
            if (file.calls::<PersistFileCalls>().load)(file.0, link.as_ptr(), STGM_READ) < 0 {
                return None;
            }
            let mut path = vec![0u16; PATH_ROOM];
            let room = i32::try_from(path.len()).ok()?;
            let got = (shell.calls::<ShellLinkCalls>().get_path)(
                shell.0,
                path.as_mut_ptr(),
                room,
                std::ptr::null_mut(),
                0,
            );
            let target = text(&path);
            (got == 0 && !target.is_empty()).then(|| PathBuf::from(target))
        }
    })
}

fn set_registry(key: &str, name: &str, kind: u32, data: &[u8]) -> Result<(), String> {
    let (key, name) = (wide(key), wide(name));
    let size = u32::try_from(data.len()).map_err(|e| e.to_string())?;
    // SAFETY: the texts end with a NUL and live across the call; `size` is the size of `data`.
    let written = unsafe {
        RegSetKeyValueW(
            CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            kind,
            data.as_ptr().cast(),
            size,
        )
    };
    if written == 0 {
        Ok(())
    } else {
        Err(problem(written))
    }
}

/// Writes the text `value` as `name` under `HKEY_CURRENT_USER\<key>`.
///
/// # Errors
/// What Windows said.
pub fn write_registry_text(key: &str, name: &str, value: &str) -> Result<(), String> {
    let bytes: Vec<u8> = wide(value).iter().flat_map(|c| c.to_le_bytes()).collect();
    set_registry(key, name, REG_SZ, &bytes)
}

/// Writes the number `value` as `name` under `HKEY_CURRENT_USER\<key>`.
///
/// # Errors
/// What Windows said.
pub fn write_registry_number(key: &str, name: &str, value: u32) -> Result<(), String> {
    set_registry(key, name, REG_DWORD, &value.to_le_bytes())
}

/// The text of `name` under `HKEY_CURRENT_USER\<key>`; `None` when there is none or it is no text.
#[must_use]
pub fn registry_text(key: &str, name: &str) -> Option<String> {
    let (key, name) = (wide(key), wide(name));
    let mut bytes = 0u32;
    // SAFETY: the texts end with a NUL and live across the call; no data is asked for.
    let asked = unsafe {
        RegGetValueW(
            CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &raw mut bytes,
        )
    };
    if asked != 0 {
        return None;
    }
    let mut data = vec![0u16; (bytes as usize).div_ceil(2) + 1];
    bytes = u32::try_from(data.len() * 2).ok()?;
    // SAFETY: `data` holds `bytes` bytes; the texts end with a NUL and live across the call.
    let read = unsafe {
        RegGetValueW(
            CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            data.as_mut_ptr().cast(),
            &raw mut bytes,
        )
    };
    (read == 0).then(|| text(&data))
}

/// The number of `name` under `HKEY_CURRENT_USER\<key>`; `None` when there is none.
#[must_use]
pub fn registry_number(key: &str, name: &str) -> Option<u32> {
    let (key, name) = (wide(key), wide(name));
    let mut value = 0u32;
    let mut bytes = 4u32;
    // SAFETY: `value` holds the four bytes of `bytes`; the texts end with a NUL and live across the call.
    let read = unsafe {
        RegGetValueW(
            CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&raw mut value).cast(),
            &raw mut bytes,
        )
    };
    (read == 0).then_some(value)
}

/// Removes `HKEY_CURRENT_USER\<key>` with all below it; one that is not there is no error.
///
/// # Errors
/// What Windows said, or that `key` names no key of its own.
pub fn remove_registry_key(key: &str) -> Result<(), String> {
    if key.trim_matches('\\').is_empty() {
        // An empty name would mean everything below HKEY_CURRENT_USER.
        return Err("no key named".to_owned());
    }
    let key = wide(key);
    // SAFETY: `key` ends with a NUL and lives across the call.
    match unsafe { RegDeleteTreeW(CURRENT_USER, key.as_ptr()) } {
        0 | ERROR_FILE_NOT_FOUND => Ok(()),
        code => Err(problem(code)),
    }
}

/// The real [`System`]: files are moved with `std::fs`, shortcuts are written by the shell and the
/// entry goes to the registry of the current user (the key a [`Places`](crate::Places) names).
#[derive(Debug, Default)]
pub struct Native;

impl System for Native {
    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        std::fs::rename(from, to)
    }

    fn write_shortcut(&mut self, link: &Path, shortcut: &Shortcut) -> Result<(), String> {
        write_link(link, shortcut)
    }

    fn read_entry(&mut self, key: &str) -> Option<Entry> {
        let texts: Vec<(String, String)> = ENTRY_TEXTS
            .iter()
            .filter_map(|n| Some(((*n).to_owned(), registry_text(key, n)?)))
            .collect();
        let numbers: Vec<(String, u32)> = ENTRY_NUMBERS
            .iter()
            .filter_map(|n| Some(((*n).to_owned(), registry_number(key, n)?)))
            .collect();
        (!texts.is_empty() || !numbers.is_empty()).then_some(Entry { texts, numbers })
    }

    fn write_entry(&mut self, key: &str, entry: &Entry) -> Result<(), String> {
        // One entry per app, in place of the one there was.
        remove_registry_key(key)?;
        for (name, value) in &entry.texts {
            write_registry_text(key, name, value).map_err(|e| format!("{name}: {e}"))?;
        }
        for (name, value) in &entry.numbers {
            write_registry_number(key, name, *value).map_err(|e| format!("{name}: {e}"))?;
        }
        Ok(())
    }

    fn remove_entry(&mut self, key: &str) -> Result<(), String> {
        remove_registry_key(key)
    }
}

/// A key below `HKEY_CURRENT_USER\Software` that belongs to one test and is removed with it:
/// never a key of the user.
#[cfg(test)]
pub struct TestPlace(String);

#[cfg(test)]
impl TestPlace {
    pub fn new(what: &str) -> Self {
        Self(format!(
            r"Software\appkit-install-test-{what}-{}",
            std::process::id()
        ))
    }

    pub fn key(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
impl Drop for TestPlace {
    fn drop(&mut self) {
        let _ = remove_registry_key(&self.0);
    }
}
