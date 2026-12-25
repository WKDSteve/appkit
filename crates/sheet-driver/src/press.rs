//! A key into the window of the app, without the focus and without the keyboard of the person at the machine.
//!
//! The key goes as posted messages (`WM_KEYDOWN`, `WM_KEYUP`) to that one window, so no other window can get it:
//! `SendInput` would go to whatever has the focus. A posted key does not change the state `GetKeyState` answers, which
//! is where a program looks for Shift (and the system for the character of a key), so the driver shares the input
//! state of the window's thread while the key is down (`AttachThreadInput`), and sets it there. The keyboard state of
//! other threads, the layout and the lock keys stay as they are.
//!
//! A web page in the window (WebView2) reads the keys of a window of its own, which belongs to the browser's process and
//! lies inside the app's: a key posted to the app's window never reaches the page, so it goes there ([`page_in`]).
#![allow(unsafe_code)]

use std::time::Duration;

use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyboardLayout, MapVirtualKeyExW, SetKeyboardState, ToUnicodeEx, VkKeyScanExW, HKL,
    MAPVK_VK_TO_VSC, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE,
    VK_F1, VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME,
    VK_INSERT, VK_LCONTROL, VK_LEFT, VK_LMENU, VK_LSHIFT, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN,
    VK_RIGHT, VK_RMENU, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible, PeekMessageW,
    PostMessageW, SendMessageTimeoutW, MSG, PM_NOREMOVE, SMTO_ABORTIFHUNG, WM_KEYDOWN, WM_KEYUP,
    WM_NULL, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_USER,
};

use crate::keys::{Chord, Key};

/// How often the window has to answer before a posted key counts as handled. It answers between two messages of its
/// queue, so once is not enough: the first answer may come before it takes the key.
const ROUNDS: u32 = 5;
const ROUND: Duration = Duration::from_millis(10);
/// How long the window may take for one answer, in milliseconds.
const ANSWER_MS: u32 = 5000;

const DOWN: u8 = 0x80;

/// The window the keys go to, and the process it has to belong to.
#[derive(Debug, Clone, Copy)]
pub struct Target {
    pub hwnd: isize,
    pub pid: u32,
}

impl Target {
    fn handle(self) -> HWND {
        HWND(self.hwnd as *mut _)
    }

    /// The thread of the window; `None` when the window is gone, or its handle now names one of another process.
    pub fn thread(self) -> Option<u32> {
        let mut pid = 0;
        // SAFETY: a handle, which may be stale (the call then answers 0), and a local to write to.
        let thread = unsafe { GetWindowThreadProcessId(self.handle(), Some(&raw mut pid)) };
        (thread != 0 && pid == self.pid).then_some(thread)
    }
}

/// The class of the window in which Chromium, and so WebView2, takes the keys of a page.
const PAGE_CLASS: &str = "Chrome_RenderWidgetHostHWND";

extern "system" fn collect_page(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `data` is the list `page_in` keeps alive for the whole of EnumChildWindows, which calls this on its thread.
    let pages = unsafe { &mut *(data.0 as *mut Vec<Target>) };
    let mut class = [0u16; 64];
    // SAFETY: a window the system just listed and a buffer that outlives the call.
    let length = unsafe { GetClassNameW(hwnd, &mut class) };
    let class = String::from_utf16_lossy(&class[..usize::try_from(length).unwrap_or(0)]);
    // SAFETY: the same window, only read.
    if class == PAGE_CLASS && unsafe { IsWindowVisible(hwnd) }.as_bool() {
        let mut pid = 0;
        // SAFETY: the same window and a local to write to.
        unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
        pages.push(Target {
            hwnd: hwnd.0 as isize,
            pid,
        });
    }
    true.into()
}

/// The web page inside the app's window that takes its keys: `None` without one, an error with several (a guess would
/// press in the wrong page). Only a window inside the app's own is ever taken.
pub fn page_in(app: Target) -> Result<Option<Target>, String> {
    let mut pages: Vec<Target> = Vec::new();
    // SAFETY: the callback uses the pointer only while EnumChildWindows runs, and `pages` lives past it. The call
    // answers nothing of use.
    let _ = unsafe {
        EnumChildWindows(
            Some(app.handle()),
            Some(collect_page),
            LPARAM(&raw mut pages as isize),
        )
    };
    match pages.as_slice() {
        [] => Ok(None),
        [one] => Ok(Some(*one)),
        many => Err(format!(
            "the window shows {} web pages, and a key goes to one",
            many.len()
        )),
    }
}

/// A key of the keyboard and what is held with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stroke {
    vk: u16,
    scan: u8,
    /// One of the keys next to the number pad: their scan codes are those of the number pad with this flag.
    extended: bool,
    shift: bool,
    control: bool,
    alt: bool,
    /// Control and Alt are there as AltGr, which is the right Alt key.
    alt_gr: bool,
}

/// The key code of a name of [`crate::keys::NAMES`], and whether it is an extended key.
fn named(name: &str) -> Option<(VIRTUAL_KEY, bool)> {
    Some(match name {
        "Space" => (VK_SPACE, false),
        "Enter" => (VK_RETURN, false),
        "Escape" => (VK_ESCAPE, false),
        "Tab" => (VK_TAB, false),
        "Backspace" => (VK_BACK, false),
        "Insert" => (VK_INSERT, true),
        "Delete" => (VK_DELETE, true),
        "Home" => (VK_HOME, true),
        "End" => (VK_END, true),
        "PageUp" => (VK_PRIOR, true),
        "PageDown" => (VK_NEXT, true),
        "ArrowLeft" => (VK_LEFT, true),
        "ArrowUp" => (VK_UP, true),
        "ArrowRight" => (VK_RIGHT, true),
        "ArrowDown" => (VK_DOWN, true),
        "F1" => (VK_F1, false),
        "F2" => (VK_F2, false),
        "F3" => (VK_F3, false),
        "F4" => (VK_F4, false),
        "F5" => (VK_F5, false),
        "F6" => (VK_F6, false),
        "F7" => (VK_F7, false),
        "F8" => (VK_F8, false),
        "F9" => (VK_F9, false),
        "F10" => (VK_F10, false),
        "F11" => (VK_F11, false),
        "F12" => (VK_F12, false),
        _ => return None,
    })
}

/// The keyboard state with the modifiers of a stroke held, every other key up and every lock off.
fn state_of(stroke: &Stroke) -> [u8; 256] {
    let mut state = [0u8; 256];
    let mut hold = |keys: [VIRTUAL_KEY; 2]| {
        for vk in keys {
            state[usize::from(vk.0)] = DOWN;
        }
    };
    if stroke.shift {
        hold([VK_SHIFT, VK_LSHIFT]);
    }
    if stroke.control {
        hold([VK_CONTROL, VK_LCONTROL]);
    }
    if stroke.alt {
        hold([VK_MENU, if stroke.alt_gr { VK_RMENU } else { VK_LMENU }]);
    }
    state
}

/// The scan code of a key on `layout`, 0 without one.
fn scan_of(vk: u16, layout: HKL) -> u8 {
    // SAFETY: a table look-up of the system, no memory of ours.
    let scan = unsafe { MapVirtualKeyExW(u32::from(vk), MAPVK_VK_TO_VSC, Some(layout)) };
    u8::try_from(scan & 0xff).unwrap_or(0)
}

/// Where `layout` has the key of a chord.
fn stroke(chord: &Chord, layout: HKL) -> Result<Stroke, String> {
    let mut stroke = Stroke {
        vk: 0,
        scan: 0,
        extended: false,
        shift: false,
        control: false,
        alt: false,
        alt_gr: false,
    };
    match chord.key {
        Key::Named(name) => {
            let (vk, extended) = named(name).ok_or_else(|| format!("no key is called {name:?}"))?;
            (stroke.vk, stroke.extended) = (vk.0, extended);
            stroke.scan = scan_of(vk.0, layout);
        }
        Key::Char(c) => {
            let missing = || {
                format!(
                    "the keyboard layout of the window ({:04x}) has no key for {c:?}",
                    layout.0 as usize & 0xffff
                )
            };
            let mut units = [0u16; 2];
            let [unit] = *c.encode_utf16(&mut units) else {
                return Err(missing());
            };
            // SAFETY: a table look-up of the system, no memory of ours.
            let [vk, held] = unsafe { VkKeyScanExW(unit, layout) }.to_le_bytes();
            // 0xff in both: no such key. A bit above Shift, Control and Alt is a modifier of a few layouts (Kana).
            if held & !7 != 0 {
                return Err(missing());
            }
            stroke.vk = u16::from(vk);
            stroke.scan = scan_of(stroke.vk, layout);
            stroke.shift = held & 1 != 0;
            stroke.control = held & 2 != 0;
            stroke.alt = held & 4 != 0;
            stroke.alt_gr = stroke.control && stroke.alt;
            // The layout has the last word: a dead key (`^` on a German layout) gives no character of its own.
            let mut out = [0u16; 8];
            // SAFETY: buffers that outlive the call. Flag 4: the dead key state of the thread stays as it is.
            let count = unsafe {
                ToUnicodeEx(
                    u32::from(stroke.vk),
                    u32::from(stroke.scan),
                    &state_of(&stroke),
                    &mut out,
                    4,
                    Some(layout),
                )
            };
            if count < 0 {
                return Err(format!(
                    "{c:?} is a dead key on the keyboard layout of the window ({:04x}): it waits for a second key",
                    layout.0 as usize & 0xffff
                ));
            }
            if count != 1 || out[0] != unit {
                return Err(missing());
            }
        }
    }
    stroke.shift |= chord.shift;
    stroke.control |= chord.control;
    stroke.alt |= chord.alt;
    Ok(stroke)
}

/// The input state shared with the thread of the window, until this goes away.
struct Attached {
    own: u32,
    other: u32,
}

impl Attached {
    fn to(other: u32) -> Result<Self, String> {
        let mut msg = MSG::default();
        // SAFETY: gives this thread the message queue that sharing needs, takes nothing out of it.
        let _ = unsafe { PeekMessageW(&raw mut msg, None, WM_USER, WM_USER, PM_NOREMOVE) };
        // SAFETY: only the id of this thread.
        let own = unsafe { GetCurrentThreadId() };
        // SAFETY: two thread ids; undone in `drop`.
        if !unsafe { AttachThreadInput(own, other, true) }.as_bool() {
            return Err(
                "the window does not share its keyboard state (does the program run elevated?)"
                    .to_owned(),
            );
        }
        Ok(Self { own, other })
    }
}

impl Drop for Attached {
    fn drop(&mut self) {
        // SAFETY: the pair attached above; a thread that ended meanwhile is no longer attached.
        let _ = unsafe { AttachThreadInput(self.own, self.other, false) };
    }
}

/// Why a key did not get through.
enum Lost {
    /// The window went away: what a key like Escape may well do.
    Gone,
    Error(String),
}

/// Posts one message of a key, to a window that still belongs to the app.
fn post(target: Target, msg: u32, stroke: &Stroke, up: bool) -> Result<(), Lost> {
    let mut bits: u32 = 1 | (u32::from(stroke.scan) << 16);
    if stroke.extended {
        bits |= 1 << 24;
    }
    if msg == WM_SYSKEYDOWN || msg == WM_SYSKEYUP {
        bits |= 1 << 29;
    }
    if up {
        bits |= 0b11 << 30;
    }
    if target.thread().is_none() {
        return Err(Lost::Gone);
    }
    // SAFETY: a message without pointers to the window checked right above.
    let posted = unsafe {
        PostMessageW(
            Some(target.handle()),
            msg,
            WPARAM(usize::from(stroke.vk)),
            LPARAM(bits as isize),
        )
    };
    posted.map_err(|e| {
        if target.thread().is_none() {
            Lost::Gone
        } else {
            Lost::Error(format!("the window takes no key: {}", e.message()))
        }
    })
}

/// Waits until the window has handled what was posted to it.
fn settle(target: Target) -> Result<(), Lost> {
    for _ in 0..ROUNDS {
        std::thread::sleep(ROUND);
        if target.thread().is_none() {
            return Err(Lost::Gone);
        }
        // SAFETY: a message that asks for nothing, with an end to the wait.
        let answered = unsafe {
            SendMessageTimeoutW(
                target.handle(),
                WM_NULL,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                ANSWER_MS,
                None,
            )
        };
        if answered.0 == 0 {
            return Err(if target.thread().is_none() {
                Lost::Gone
            } else {
                Lost::Error("the window does not answer after the key".to_owned())
            });
        }
    }
    Ok(())
}

fn set_state(state: &[u8; 256]) -> Result<(), Lost> {
    // SAFETY: a buffer of the size the call takes; it changes the state shared with the window's thread only.
    unsafe { SetKeyboardState(state) }
        .map_err(|e| Lost::Error(format!("the keyboard state cannot be set: {}", e.message())))
}

/// The modifiers as keys of their own: a program may count their messages instead of asking for the state, and it
/// looks at the state again when the last one goes up (winit would else believe Shift is still held).
fn modifiers(stroke: &Stroke, layout: HKL) -> Vec<Stroke> {
    let key = |vk: VIRTUAL_KEY, extended: bool| Stroke {
        vk: vk.0,
        scan: scan_of(vk.0, layout),
        extended,
        ..*stroke
    };
    let mut keys = Vec::new();
    if stroke.shift {
        keys.push(key(VK_SHIFT, false));
    }
    if stroke.control {
        keys.push(key(VK_CONTROL, false));
    }
    if stroke.alt {
        keys.push(key(VK_MENU, stroke.alt_gr));
    }
    keys
}

fn send(target: Target, stroke: &Stroke, layout: HKL) -> Result<(), Lost> {
    let held = modifiers(stroke, layout);
    // Alt without Control makes a system key; the Alt key itself goes as a plain one, or its release opens the menu.
    let (down, up) = if stroke.alt && !stroke.control {
        (WM_SYSKEYDOWN, WM_SYSKEYUP)
    } else {
        (WM_KEYDOWN, WM_KEYUP)
    };
    set_state(&state_of(stroke))?;
    for key in &held {
        post(target, WM_KEYDOWN, key, false)?;
    }
    let pressed = post(target, down, stroke, false).and_then(|()| {
        // The character of the key is a message the window posts to itself: it has to come before the release.
        settle(target)
    });
    // Whatever happened: no key and no modifier stays down.
    let released = post(target, up, stroke, true).and_then(|()| settle(target));
    let cleared = set_state(&[0; 256]);
    for key in held.iter().rev() {
        post(target, WM_KEYUP, key, true)?;
    }
    if !held.is_empty() {
        settle(target)?;
    }
    pressed.and(released).and(cleared)
}

/// Presses and releases `chord` in the window. A window that goes away meanwhile took the key.
pub fn press(target: Target, chord: &Chord) -> Result<(), String> {
    let thread = target.thread().ok_or("the window of the app is gone")?;
    // SAFETY: only reads the layout of the thread.
    let layout = unsafe { GetKeyboardLayout(thread) };
    let stroke = stroke(chord, layout).map_err(|why| format!("cannot press {chord}: {why}"))?;
    let _attached = Attached::to(thread).map_err(|why| format!("cannot press {chord}: {why}"))?;
    match send(target, &stroke, layout) {
        Ok(()) | Err(Lost::Gone) => Ok(()),
        Err(Lost::Error(why)) => Err(format!("cannot press {chord}: {why}")),
    }
}

/// Against a real window of this test, on a thread of its own with a keyboard layout of its own.
#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        ActivateKeyboardLayout, GetKeyState, GetKeyboardLayoutList, LoadKeyboardLayoutW,
        UnloadKeyboardLayout, ACTIVATE_KEYBOARD_LAYOUT_FLAGS, KLF_NOTELLSHELL,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, RegisterClassW,
        ShowWindow, TranslateMessage, PM_REMOVE, SW_SHOWNOACTIVATE, WINDOW_EX_STYLE, WM_CHAR,
        WNDCLASSW, WS_CHILD, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

    use super::*;
    use crate::keys::{parse, NAMES};
    use crate::protocol::{By, Desktop};
    use crate::uia::Uia;

    const GERMAN: PCWSTR = w!("00000407");
    const US: PCWSTR = w!("00000409");

    /// What the window got: the message, its key or character, and whether Shift and Control were held for it.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    struct Got {
        msg: u32,
        code: usize,
        bits: isize,
        shift: bool,
        control: bool,
    }

    static GOT: Mutex<Vec<Got>> = Mutex::new(Vec::new());
    /// The keys that went down in a page inside the window.
    static IN_PAGE: Mutex<Vec<usize>> = Mutex::new(Vec::new());
    /// One window at a time: they share [`GOT`].
    static ONE_WINDOW: Mutex<()> = Mutex::new(());

    fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
        m.lock().unwrap_or_else(PoisonError::into_inner)
    }

    extern "system" fn record(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        // SAFETY: the messages of a window this test made, answered on its own thread.
        unsafe {
            if matches!(
                msg,
                WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP | WM_CHAR
            ) {
                lock(&GOT).push(Got {
                    msg,
                    code: wparam.0,
                    bits: lparam.0,
                    shift: GetKeyState(i32::from(VK_SHIFT.0)) < 0,
                    control: GetKeyState(i32::from(VK_CONTROL.0)) < 0,
                });
                if msg == WM_KEYDOWN && wparam.0 == usize::from(VK_ESCAPE.0) {
                    let _ = DestroyWindow(hwnd);
                }
                return LRESULT(0);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
    }

    extern "system" fn record_page(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_KEYDOWN {
            lock(&IN_PAGE).push(wparam.0);
            return LRESULT(0);
        }
        // SAFETY: the messages of a window this test made, answered on its own thread.
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    /// Shows the window of the test and puts `count` pages into it, with the class of Chromium's.
    fn add_pages(parent: HWND, count: i32) {
        // SAFETY: windows of this thread; they go away with their parent.
        unsafe {
            let instance = GetModuleHandleW(None).expect("module handle");
            let class = WNDCLASSW {
                lpfnWndProc: Some(record_page),
                hInstance: instance.into(),
                lpszClassName: w!("Chrome_RenderWidgetHostHWND"),
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
            let _ = ShowWindow(parent, SW_SHOWNOACTIVATE);
            for i in 0..count {
                CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("Chrome_RenderWidgetHostHWND"),
                    w!("page"),
                    WS_CHILD | WS_VISIBLE,
                    i * 50,
                    0,
                    50,
                    50,
                    Some(parent),
                    None,
                    Some(instance.into()),
                    None,
                )
                .expect("a page");
            }
        }
    }

    fn layouts() -> Vec<isize> {
        let mut list = [HKL::default(); 64];
        // SAFETY: a buffer that outlives the call.
        let count = unsafe { GetKeyboardLayoutList(Some(&mut list)) };
        list[..usize::try_from(count).unwrap_or(0)]
            .iter()
            .map(|l| l.0 as isize)
            .collect()
    }

    /// The window, hidden, on the thread that calls this, with `layout` for this thread only.
    fn window(layout: PCWSTR, pages: i32, stop: &AtomicBool, ready: &mpsc::Sender<isize>) {
        // SAFETY: a window and a layout of this thread, made and taken back here.
        unsafe {
            let before = layouts();
            let own = GetKeyboardLayout(0);
            let loaded = LoadKeyboardLayoutW(layout, KLF_NOTELLSHELL).expect("the layout");
            ActivateKeyboardLayout(loaded, ACTIVATE_KEYBOARD_LAYOUT_FLAGS(0)).expect("active");
            let instance = GetModuleHandleW(None).expect("module handle");
            let class = WNDCLASSW {
                lpfnWndProc: Some(record),
                hInstance: instance.into(),
                lpszClassName: w!("appkit-sheet-driver-press-test"),
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("appkit-sheet-driver-press-test"),
                w!("sheet-driver press test"),
                WS_OVERLAPPEDWINDOW,
                40,
                40,
                400,
                300,
                None,
                None,
                Some(instance.into()),
                None,
            )
            .expect("a window");
            if pages > 0 {
                add_pages(hwnd, pages);
            }
            let _ = ready.send(hwnd.0 as isize);
            let mut msg = MSG::default();
            while !stop.load(Ordering::SeqCst) {
                while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&raw const msg);
                    DispatchMessageW(&raw const msg);
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            let _ = DestroyWindow(hwnd);
            let _ = ActivateKeyboardLayout(own, ACTIVATE_KEYBOARD_LAYOUT_FLAGS(0));
            if !before.contains(&(loaded.0 as isize)) {
                let _ = UnloadKeyboardLayout(loaded);
            }
        }
    }

    /// Runs `body` against the test window of this process, which goes away afterwards.
    fn with_window<T>(layout: PCWSTR, body: impl FnOnce(Target) -> T) -> T {
        with_pages(layout, 0, body)
    }

    /// The same with `pages` web pages in the window.
    fn with_pages<T>(layout: PCWSTR, pages: i32, body: impl FnOnce(Target) -> T) -> T {
        let _one = lock(&ONE_WINDOW);
        lock(&GOT).clear();
        lock(&IN_PAGE).clear();
        let layout = layout.0 as usize;
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let owner = {
            let stop = stop.clone();
            std::thread::spawn(move || window(PCWSTR(layout as *const u16), pages, &stop, &tx))
        };
        let hwnd = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("the window");
        let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            body(Target {
                hwnd,
                pid: std::process::id(),
            })
        }));
        stop.store(true, Ordering::SeqCst);
        let _ = owner.join();
        out.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    }

    /// What the window got for one key.
    fn pressed(target: Target, key: &str) -> Vec<Got> {
        lock(&GOT).clear();
        let done = press(target, &parse(key).expect("a key"));
        assert_eq!(done, Ok(()), "{key}");
        lock(&GOT).clone()
    }

    fn characters(got: &[Got]) -> String {
        got.iter()
            .filter(|g| g.msg == WM_CHAR)
            .filter_map(|g| char::from_u32(u32::try_from(g.code).ok()?))
            .collect()
    }

    #[test]
    fn a_character_comes_as_itself_on_a_german_and_on_a_us_layout() {
        let before = layouts();
        for (layout, extra) in [(GERMAN, "äß@{"), (US, "[^~")] {
            with_window(layout, |target| {
                for c in "jJ09#<>?+/".chars().chain(extra.chars()) {
                    let got = pressed(target, &c.to_string());
                    assert_eq!(characters(&got), c.to_string(), "{got:?}");
                    // winit reads the character between the key down and the next key message
                    let at = got.iter().position(|g| g.msg == WM_CHAR).expect("a char");
                    assert_eq!(got[at - 1].msg, WM_KEYDOWN, "{got:?}");
                    assert_eq!(got[at + 1].msg, WM_KEYUP, "{got:?}");
                    assert_eq!(got[at + 1].code, got[at - 1].code, "{got:?}");
                }
            });
        }
        assert_eq!(
            layouts(),
            before,
            "the layouts of the session are as before"
        );
    }

    #[test]
    fn a_character_the_layout_has_no_key_for_is_refused_and_nothing_is_sent() {
        with_window(US, |target| {
            let why = press(target, &parse("ä").expect("a key"));
            assert!(
                why.as_ref().is_err_and(|e| e.contains("has no key for")),
                "{why:?}"
            );
            assert!(lock(&GOT).is_empty());
        });
        with_window(GERMAN, |target| {
            let why = press(target, &parse("^").expect("a key"));
            assert!(
                why.as_ref().is_err_and(|e| e.contains("dead key")),
                "{why:?}"
            );
            let why = press(target, &parse("😀").expect("a key"));
            assert!(why.is_err(), "{why:?}");
            assert!(lock(&GOT).is_empty());
        });
    }

    #[test]
    fn a_named_key_goes_down_once_and_up_once_with_its_scan_code() {
        with_window(GERMAN, |target| {
            for name in NAMES.into_iter().filter(|n| *n != "Escape") {
                let (vk, extended) = named(name).expect("every name has a key");
                let got: Vec<Got> = pressed(target, name)
                    .into_iter()
                    .filter(|g| g.msg != WM_CHAR)
                    .collect();
                assert_eq!(
                    got.iter().map(|g| (g.msg, g.code)).collect::<Vec<_>>(),
                    [
                        (WM_KEYDOWN, usize::from(vk.0)),
                        (WM_KEYUP, usize::from(vk.0))
                    ],
                    "{name}"
                );
                for g in &got {
                    assert_ne!((g.bits >> 16) & 0xff, 0, "{name} has a scan code");
                    assert_eq!((g.bits >> 24) & 1 == 1, extended, "{name}");
                    assert_eq!((g.bits >> 31) & 1 == 1, g.msg == WM_KEYUP, "{name}");
                    assert!(!g.shift && !g.control, "{name}");
                }
            }
        });
    }

    #[test]
    fn a_modifier_is_held_for_the_key_and_for_nothing_after_it() {
        with_window(GERMAN, |target| {
            let got = pressed(target, "Shift+ArrowLeft");
            let of = |vk: VIRTUAL_KEY, msg| {
                *got.iter()
                    .find(|g| g.code == usize::from(vk.0) && g.msg == msg)
                    .unwrap_or_else(|| panic!("{got:?}"))
            };
            assert!(of(VK_LEFT, WM_KEYDOWN).shift && of(VK_LEFT, WM_KEYUP).shift);
            assert!(!of(VK_LEFT, WM_KEYDOWN).control);
            let last = got.last().expect("messages");
            assert_eq!((last.msg, last.code), (WM_KEYUP, usize::from(VK_SHIFT.0)));
            assert!(!last.shift, "Shift is up when its release comes");
            let next = pressed(target, "ArrowLeft");
            assert!(next.iter().all(|g| !g.shift && !g.control), "{next:?}");
            assert_eq!(characters(&pressed(target, "Shift+a")), "A");
            assert_eq!(characters(&pressed(target, "Control+k")), "\u{b}");
            assert_eq!(characters(&pressed(target, "k")), "k");
            let got = pressed(target, "Alt+k");
            assert!(
                got.iter()
                    .any(|g| g.msg == WM_SYSKEYDOWN && (g.bits >> 29) & 1 == 1),
                "{got:?}"
            );
        });
    }

    #[test]
    fn a_key_goes_to_the_one_web_page_in_the_window() {
        let escape = parse("Escape").expect("a key");
        with_pages(GERMAN, 1, |target| {
            assert_eq!(Uia::of(target).press(&escape), Ok(()));
            assert_eq!(*lock(&IN_PAGE), [usize::from(VK_ESCAPE.0)]);
            assert!(lock(&GOT).is_empty(), "the window itself gets no key");
        });
        with_pages(GERMAN, 2, |target| {
            let why = Uia::of(target).press(&escape);
            assert!(
                why.as_ref().is_err_and(|e| e.contains("2 web pages")),
                "{why:?}"
            );
            assert!(lock(&IN_PAGE).is_empty() && lock(&GOT).is_empty());
        });
    }

    #[test]
    fn a_window_of_another_process_gets_no_key() {
        with_window(GERMAN, |target| {
            // the handle now names a window of a process that is not the app's
            let other = Target {
                pid: target.pid + 1,
                ..target
            };
            let chord = parse("j").expect("a key");
            assert!(press(other, &chord).is_err_and(|e| e.contains("gone")));
            assert!(matches!(
                post(other, WM_KEYDOWN, &stroke_of_j(), false),
                Err(Lost::Gone)
            ));
            assert!(settle(target).is_ok());
            assert!(lock(&GOT).is_empty());
        });
    }

    fn stroke_of_j() -> Stroke {
        Stroke {
            vk: u16::from(b'J'),
            scan: 0x24,
            extended: false,
            shift: false,
            control: false,
            alt: false,
            alt_gr: false,
        }
    }

    #[test]
    fn a_key_that_ends_the_window_is_pressed_and_the_next_step_says_it_is_gone() {
        with_window(GERMAN, |target| {
            let mut uia = Uia::of(target);
            assert_eq!(uia.press(&parse("Escape").expect("a key")), Ok(()));
            assert_eq!(lock(&GOT).len(), 1, "no release to a window that is gone");
            let chord = parse("j").expect("a key");
            for why in [
                uia.press(&chord),
                uia.find("x", By::Name).map(|_| ()),
                uia.shot("never-written.png"),
                uia.tree(10).map(|_| ()),
            ] {
                assert!(
                    why.as_ref()
                        .is_err_and(|e| e.contains("the window of the app is gone")),
                    "{why:?}"
                );
            }
        });
    }
}
