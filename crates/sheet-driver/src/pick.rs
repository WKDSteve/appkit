//! Pointing at an element of a window: the one under the pointer gets a frame, a click takes it.
//!
//! The click never reaches the program and nothing listens to the mouse of the system: a window of this process lies
//! over the other one, all but invisible, and the pointer is over that one. What is below the pointer is looked up in
//! the rectangles of the elements read before; the program is not asked again while the person points. A right click
//! ends it without an element, and so does the time.
#![allow(unsafe_code)]

use std::cell::RefCell;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, CreateSolidBrush, DeleteObject, SetWindowRgn, RGN_DIFF,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetWindowLongPtrW,
    GetWindowRect, IsIconic, IsWindow, LoadCursorW, PeekMessageW, RegisterClassW,
    SetLayeredWindowAttributes, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_NOTOPMOST,
    HWND_TOPMOST, IDC_CROSS, LWA_ALPHA, MA_NOACTIVATE, MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, WM_LBUTTONUP, WM_MOUSEACTIVATE,
    WM_MOUSEMOVE, WM_RBUTTONUP, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use crate::protocol::{Node, Picked};

/// How thick the frame around an element is, in pixels.
const FRAME: i32 = 3;
/// The colour of the frame (blue, green, red): an orange that stands out on light and dark windows.
const COLOUR: COLORREF = COLORREF(0x0000_5AFF);
/// The least alpha a window has that still takes the mouse.
const UNSEEN: u8 = 1;
const POLL: Duration = Duration::from_millis(10);

/// The title of the window over the other one, for a test that clicks into it.
#[cfg(test)]
pub const OVER: windows::core::PCWSTR = w!("sheet-driver pick");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mouse {
    Over(i32, i32),
    Take(i32, i32),
    Leave,
}

thread_local! {
    /// What the mouse did over the window of this thread, in its client coordinates.
    static MOUSE: RefCell<VecDeque<Mouse>> = const { RefCell::new(VecDeque::new()) };
}

extern "system" fn over(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    // the low and the high word are signed: a window left of the main screen has negative coordinates
    #[allow(clippy::cast_possible_truncation)]
    let (x, y) = (
        i32::from(lparam.0 as i16),
        i32::from((lparam.0 >> 16) as i16),
    );
    let mouse = match msg {
        WM_MOUSEMOVE => Mouse::Over(x, y),
        // on the way up: taken on the way down, the program below would get the rest of the click
        WM_LBUTTONUP => Mouse::Take(x, y),
        WM_RBUTTONUP => Mouse::Leave,
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        // SAFETY: a message of a window of this thread, passed on as it came.
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    };
    MOUSE.with_borrow_mut(|m| m.push_back(mouse));
    LRESULT(0)
}

fn holds(r: &RECT, x: i32, y: i32) -> bool {
    r.left <= x && x < r.right && r.top <= y && y < r.bottom
}

/// The element at a point of the screen: the smallest one there, of two of one size the later (the deeper) one. The
/// window itself is none. A text inside an element of the same name (the label of a button) stands for that element.
fn hit(nodes: &[Node], rects: &[Option<RECT>], x: i32, y: i32) -> Option<usize> {
    let area = |r: &RECT| i64::from(r.right - r.left) * i64::from(r.bottom - r.top);
    let (mut at, _) = rects
        .iter()
        .enumerate()
        .skip(1)
        .filter_map(|(i, r)| r.as_ref().filter(|r| holds(r, x, y)).map(|r| (i, area(r))))
        .min_by_key(|(i, area)| (*area, std::cmp::Reverse(*i)))?;
    while nodes[at].role == "text" {
        match nodes[at].parent {
            Some(p) if p > 0 && nodes[p].name == nodes[at].name => at = p,
            _ => break,
        }
    }
    Some(at)
}

/// A window of this process that goes away with the value.
struct Own(HWND);

impl Drop for Own {
    fn drop(&mut self) {
        // SAFETY: a window this thread made.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

fn error(e: &windows::core::Error) -> String {
    format!("cannot point at the window: {}", e.message())
}

/// The window that takes the mouse, over `r`, and the frame, not shown yet.
fn windows_over(r: &RECT) -> Result<(Own, Own), String> {
    // SAFETY: two classes and two windows of this thread; registering a class again only reports so.
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| error(&e))?;
        let cursor = LoadCursorW(None, IDC_CROSS).map_err(|e| error(&e))?;
        let brush = CreateSolidBrush(COLOUR);
        for class in [w!("sheet-driver-pick"), w!("sheet-driver-frame")] {
            let class = WNDCLASSW {
                lpfnWndProc: Some(over),
                hInstance: instance.into(),
                hCursor: cursor,
                hbrBackground: brush,
                lpszClassName: class,
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
        }
        let common = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        let glass = Own(CreateWindowExW(
            common,
            w!("sheet-driver-pick"),
            w!("sheet-driver pick"),
            WS_POPUP,
            r.left,
            r.top,
            r.right - r.left,
            r.bottom - r.top,
            None,
            None,
            Some(instance.into()),
            None,
        )
        .map_err(|e| error(&e))?);
        SetLayeredWindowAttributes(glass.0, COLORREF(0), UNSEEN, LWA_ALPHA)
            .map_err(|e| error(&e))?;
        // the mouse goes through the frame to the window above
        let frame = Own(CreateWindowExW(
            common | WS_EX_TRANSPARENT,
            w!("sheet-driver-frame"),
            w!("sheet-driver frame"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        )
        .map_err(|e| error(&e))?);
        SetLayeredWindowAttributes(frame.0, COLORREF(0), 255, LWA_ALPHA).map_err(|e| error(&e))?;
        Ok((glass, frame))
    }
}

/// Puts the frame around `r`, or away.
fn show_frame(frame: HWND, r: Option<&RECT>) {
    // SAFETY: a window of this thread. The system owns the region after `SetWindowRgn`; the inner one is deleted here.
    unsafe {
        let Some(r) = r else {
            let _ = ShowWindow(frame, SW_HIDE);
            return;
        };
        let (width, height) = (r.right - r.left + 2 * FRAME, r.bottom - r.top + 2 * FRAME);
        let ring = CreateRectRgn(0, 0, width, height);
        let inner = CreateRectRgn(FRAME, FRAME, width - FRAME, height - FRAME);
        CombineRgn(Some(ring), Some(ring), Some(inner), RGN_DIFF);
        let _ = DeleteObject(inner.into());
        SetWindowRgn(frame, Some(ring), true);
        let _ = SetWindowPos(
            frame,
            Some(HWND_TOPMOST),
            r.left - FRAME,
            r.top - FRAME,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

/// Brings the window before the others without giving it the focus: a person points at what they see. One that is
/// always on top stays so.
fn raise(hwnd: HWND) {
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
    // SAFETY: a window handle; only its place in the stack changes.
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if style & isize::try_from(WS_EX_TOPMOST.0).unwrap_or(0) == 0 {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
        }
    }
}

fn place(hwnd: HWND) -> Option<RECT> {
    let mut r = RECT::default();
    // SAFETY: a window handle and a local to write to; a window that is gone is an error.
    unsafe {
        (IsWindow(Some(hwnd)).as_bool() && !IsIconic(hwnd).as_bool())
            .then(|| GetWindowRect(hwnd, &raw mut r).ok())
            .flatten()
            .map(|()| r)
    }
}

/// Lets the person point at one of `nodes` in the window, for `wait` at most. `rects`: where each is on the screen,
/// `None` for one that is not seen.
pub fn pick(
    hwnd: HWND,
    nodes: &[Node],
    rects: &[Option<RECT>],
    wait: Duration,
) -> Result<Picked, String> {
    let gone = || "the window is gone or minimized".to_owned();
    let start = place(hwnd).ok_or_else(gone)?;
    raise(hwnd);
    let (glass, frame) = windows_over(&start)?;
    MOUSE.with_borrow_mut(VecDeque::clear);
    // SAFETY: the window made above.
    let _ = unsafe { ShowWindow(glass.0, SW_SHOWNOACTIVATE) };
    let origin = POINT {
        x: start.left,
        y: start.top,
    };
    let deadline = Instant::now() + wait;
    let mut framed = None;
    loop {
        let mut msg = MSG::default();
        // SAFETY: the message queue of this thread.
        unsafe {
            while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&raw const msg);
            }
        }
        while let Some(mouse) = MOUSE.with_borrow_mut(VecDeque::pop_front) {
            let at = |x: i32, y: i32| hit(nodes, rects, x + origin.x, y + origin.y);
            match mouse {
                Mouse::Leave => return Ok(Picked::Left),
                Mouse::Take(x, y) => {
                    // a click beside every element takes none: the person points on
                    if let Some(i) = at(x, y) {
                        return Ok(Picked::Taken(i));
                    }
                }
                Mouse::Over(x, y) => {
                    let now = at(x, y);
                    if now != framed {
                        show_frame(frame.0, now.and_then(|i| rects[i].as_ref()));
                        framed = now;
                    }
                }
            }
        }
        if place(hwnd).ok_or_else(gone)? != start {
            return Err("the window moved or changed its size while pointing".to_owned());
        }
        if Instant::now() >= deadline {
            return Ok(Picked::TimedOut);
        }
        std::thread::sleep(POLL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(role: &str, name: &str, parent: usize) -> Node {
        Node {
            parent: Some(parent),
            role: role.to_owned(),
            name: name.to_owned(),
            ..Node::default()
        }
    }

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> Option<RECT> {
        Some(RECT {
            left,
            top,
            right,
            bottom,
        })
    }

    #[test]
    fn the_smallest_element_under_the_pointer_is_meant_and_the_window_is_none() {
        let nodes = [
            Node::default(),
            node("group", "Sound", 0),
            node("button", "Save", 1),
            node("text", "Save", 2),
            node("text", "Hint", 1),
            node("button", "Hidden", 1),
        ];
        let rects = [
            rect(-100, 0, 300, 300),
            rect(-90, 10, 200, 200),
            rect(-80, 20, 0, 40),
            rect(-60, 25, -20, 35),
            rect(10, 20, 60, 40),
            None,
        ];
        let at = |x, y| hit(&nodes, &rects, x, y);
        assert_eq!(at(-70, 30), Some(2), "the button");
        assert_eq!(at(-40, 30), Some(2), "its label stands for it");
        assert_eq!(at(20, 30), Some(4), "a text of its own is itself");
        assert_eq!(at(100, 100), Some(1), "the group between its elements");
        assert_eq!(at(250, 250), None, "the bare window");
        assert_eq!(at(0, 30), Some(1), "the right edge is outside");
        assert_eq!(at(500, 500), None);
    }
}
