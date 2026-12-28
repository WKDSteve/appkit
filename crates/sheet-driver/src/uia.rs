//! The window of a program through Windows UI Automation: what a screen reader sees and does.
//!
//! Measured against `pult-app --demo` (testing.nvim, E2): the window does not need the focus and may
//! be covered or off the screen; a minimized window or one in the tray does not answer. An action
//! goes around the hit test of the mouse, so a covered button "works".
#![allow(unsafe_code)]

use std::time::{Duration, Instant};

use windows::core::{BOOL, BSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, ExpandCollapseState_Collapsed, ExpandCollapseState_Expanded, IUIAutomation,
    IUIAutomationElement, IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern,
    IUIAutomationRangeValuePattern, IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, IUIAutomationWindowPattern, ToggleState_On,
    TreeScope_Descendants, UIA_ControlTypePropertyId, UIA_ExpandCollapsePatternId,
    UIA_InvokePatternId, UIA_NamePropertyId, UIA_RangeValuePatternId, UIA_SelectionItemPatternId,
    UIA_TextControlTypeId, UIA_TogglePatternId, UIA_ValuePatternId, UIA_WindowPatternId,
};
use windows::Win32::UI::HiDpi::{
    GetWindowDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClientRect, GetWindowLongPtrW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetWindowPos, GWL_EXSTYLE, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOZORDER, WS_EX_TOOLWINDOW,
};

use crate::keys::Chord;
use crate::pick;
use crate::press::{self, Target};
use crate::protocol::{By, Desktop, Node, Picked, Running, Seen, Tree};

/// `PW_CLIENTONLY | PW_RENDERFULLCONTENT`: the client area only (the bitmap has its size; without the flag the
/// window is drawn from its frame, and the title bar pushes the bottom edge out of the picture), and also what the
/// GPU draws, which is all of an egui window.
const CLIENT_FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(1 | 2);

/// The title of the invisible window winit keeps next to the real one (E2).
const NOT_THE_WINDOW: &str = "Winit Thread Event Target";

#[derive(Default)]
pub struct Uia {
    automation: Option<IUIAutomation>,
    hwnd: Option<isize>,
    root: Option<IUIAutomationElement>,
    /// The app's process: its own windows are never "another program's".
    pid: Option<u32>,
    /// The tree read last, each element with its node: what `pick` points at.
    read: Vec<(IUIAutomationElement, Node)>,
}

struct Search {
    /// The process, or `None` for a window of any process.
    pid: Option<u32>,
    title: Option<String>,
    found: Vec<isize>,
    /// Stop at the first hit (the app's window) or collect them all (another program's).
    first: bool,
    /// A process whose windows do not count (the app's, when looking at another program's).
    skip: Option<u32>,
}

extern "system" fn look_at(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `data` is the `Search` that `find_window` keeps alive for the whole of EnumWindows,
    // which calls this on the same thread.
    let search = unsafe { &mut *(data.0 as *mut Search) };
    let mut pid = 0;
    // SAFETY: a window handle the system just gave us and a local to write to.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    // SAFETY: the same handle; both calls only read.
    let visible = unsafe { IsWindowVisible(hwnd) }.as_bool();
    if search.pid.is_some_and(|p| p != pid) || search.skip == Some(pid) || !visible {
        return true.into();
    }
    let mut buffer = [0u16; 512];
    // SAFETY: the buffer outlives the call and the length is taken from it.
    let length = unsafe { GetWindowTextW(hwnd, &mut buffer) };
    let text = String::from_utf16_lossy(&buffer[..usize::try_from(length).unwrap_or(0)]);
    let wanted = search.title.as_deref().is_none_or(|t| text.contains(t));
    if text == NOT_THE_WINDOW || !wanted {
        return true.into();
    }
    search.found.push(hwnd.0 as isize);
    (!search.first).into()
}

fn windows(pid: Option<u32>, title: Option<&str>, first: bool, skip: Option<u32>) -> Vec<isize> {
    let mut search = Search {
        pid,
        title: title.map(str::to_owned),
        found: Vec::new(),
        first,
        skip,
    };
    // SAFETY: the callback above uses the pointer only while EnumWindows runs, and `search` lives
    // past it. EnumWindows reports an error when the callback stops it, which is the hit.
    let _ = unsafe { EnumWindows(Some(look_at), LPARAM(&raw mut search as isize)) };
    search.found
}

fn find_window(pid: u32, title: Option<&str>) -> Option<isize> {
    windows(Some(pid), title, true, None).first().copied()
}

fn title_of(hwnd: HWND) -> String {
    let mut buffer = [0u16; 512];
    // SAFETY: a window handle; the buffer outlives the call and the length is taken from it.
    let length = unsafe { GetWindowTextW(hwnd, &mut buffer) };
    String::from_utf16_lossy(&buffer[..usize::try_from(length).unwrap_or(0)])
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: a window handle and a local to write to; a handle that is gone leaves 0.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    pid
}

/// Whether a person sees this window as one of a program: no tool window (a tooltip, a palette) and not one the system
/// hides (an app of the store that sleeps, a window on another desktop).
fn is_a_choice(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: a window handle and a local of the size named; an older system knows no cloaking and leaves 0.
    let style = unsafe {
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            u32::try_from(size_of::<u32>()).unwrap_or(4),
        );
        GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
    };
    cloaked == 0 && style & isize::try_from(WS_EX_TOOLWINDOW.0).unwrap_or(0) == 0
}

/// The file name of the program of a process, empty when the system does not tell (one of an administrator).
fn program_of(pid: u32) -> String {
    let mut buffer = [0u16; 1024];
    let mut length = 1024u32;
    // SAFETY: the least right there is, only the name is asked for; the handle is closed again, and the buffer
    // outlives the call.
    let known = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).is_ok_and(|process| {
            let named = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &raw mut length,
            );
            let _ = CloseHandle(process);
            named.is_ok()
        })
    };
    if !known {
        return String::new();
    }
    let path = String::from_utf16_lossy(&buffer[..usize::try_from(length).unwrap_or(0)]);
    path.rsplit('\\').next().unwrap_or_default().to_owned()
}

fn text(e: &windows::core::Error) -> String {
    format!("{} ({:#x})", e.message(), e.code().0)
}

impl Uia {
    fn automation(&mut self) -> Result<IUIAutomation, String> {
        if let Some(a) = &self.automation {
            return Ok(a.clone());
        }
        // SAFETY: first COM use of this thread; a second initialization only reports so.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        // SAFETY: a class id and interface of the system, the result is a counted reference.
        let a: IUIAutomation =
            unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("UI Automation is not there: {}", text(&e)))?;
        self.automation = Some(a.clone());
        Ok(a)
    }

    /// The elements called `name` below the window.
    fn elements(&mut self, name: &str, by: By) -> Result<Vec<IUIAutomationElement>, String> {
        self.window()?;
        let root = self.root.clone().ok_or("the window is not open")?;
        self.elements_in(&root, name, by)
    }

    /// The app's window and its process, as long as the window is there and still belongs to it.
    fn window(&self) -> Result<Target, String> {
        let (Some(hwnd), Some(pid)) = (self.hwnd, self.pid) else {
            return Err("the window is not open".to_owned());
        };
        let target = Target { hwnd, pid };
        if target.thread().is_none() {
            return Err("the window of the app is gone (did the program end?)".to_owned());
        }
        Ok(target)
    }

    /// The elements called `name` below `root`; with [`By::TextPart`] the texts whose name contains it.
    fn elements_in(
        &mut self,
        root: &IUIAutomationElement,
        name: &str,
        by: By,
    ) -> Result<Vec<IUIAutomationElement>, String> {
        let automation = self.automation()?;
        let (property, wanted) = match by {
            By::Name => (UIA_NamePropertyId, VARIANT::from(BSTR::from(name))),
            By::TextPart => (
                UIA_ControlTypePropertyId,
                VARIANT::from(UIA_TextControlTypeId.0),
            ),
        };
        // SAFETY: counted references and a variant that outlive each call.
        let all: Vec<IUIAutomationElement> = unsafe {
            let condition = automation
                .CreatePropertyCondition(property, &wanted)
                .map_err(|e| text(&e))?;
            let found = root
                .FindAll(TreeScope_Descendants, &condition)
                .map_err(|e| format!("the window does not answer: {}", text(&e)))?;
            let count = found.Length().map_err(|e| text(&e))?;
            (0..count)
                .map(|i| found.GetElement(i).map_err(|e| text(&e)))
                .collect::<Result<_, _>>()?
        };
        Ok(match by {
            By::Name => all,
            By::TextPart => all
                .into_iter()
                // SAFETY: a counted reference; a text that went away meanwhile has no name here.
                .filter(|e| unsafe { e.CurrentName() }.is_ok_and(|n| n.to_string().contains(name)))
                .collect(),
        })
    }

    /// The one element called `name`, for an action.
    fn one(&mut self, name: &str) -> Result<IUIAutomationElement, String> {
        let mut found = self.elements(name, By::Name)?;
        match found.len() {
            0 => Err(format!("no element is called {name:?}")),
            1 => Ok(found.remove(0)),
            n => Err(format!("{n} elements are called {name:?}")),
        }
    }

    /// The driver with this window open, for a test.
    #[cfg(test)]
    pub fn of(target: Target) -> Self {
        Self {
            hwnd: Some(target.hwnd),
            pid: Some(target.pid),
            ..Self::default()
        }
    }

    /// The text of the one element called `name` that takes text (as `fill` finds it), for a test.
    #[cfg(test)]
    fn field_text(&mut self, name: &str) -> Option<String> {
        let found = self.elements(name, By::Name).ok()?;
        // SAFETY: counted references.
        found.iter().find_map(|e| unsafe {
            e.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok()
                .filter(|p| p.CurrentIsReadOnly().is_ok_and(|r| !r.as_bool()))
                .and_then(|p| p.CurrentValue().ok())
                .map(|v| v.to_string())
        })
    }
}

/// The control types from `UIA_ButtonControlTypeId` (50000) on, in English and lower case: the localized name of a
/// control type follows the language of the system.
const ROLES: [&str; 41] = [
    "button",
    "calendar",
    "checkbox",
    "combobox",
    "edit",
    "hyperlink",
    "image",
    "listitem",
    "list",
    "menu",
    "menubar",
    "menuitem",
    "progressbar",
    "radiobutton",
    "scrollbar",
    "slider",
    "spinner",
    "statusbar",
    "tab",
    "tabitem",
    "text",
    "toolbar",
    "tooltip",
    "tree",
    "treeitem",
    "custom",
    "group",
    "thumb",
    "datagrid",
    "dataitem",
    "document",
    "splitbutton",
    "window",
    "pane",
    "header",
    "headeritem",
    "table",
    "titlebar",
    "separator",
    "semanticzoom",
    "appbar",
];

fn role_of(element: &IUIAutomationElement) -> String {
    // SAFETY: a counted reference; an element that went away meanwhile has no type.
    let id = unsafe { element.CurrentControlType() }.map_or(0, |t| t.0);
    id.checked_sub(50_000)
        .and_then(|i| usize::try_from(i).ok())
        .and_then(|i| ROLES.get(i))
        .map_or_else(|| format!("controltype{id}"), |r| (*r).to_owned())
}

/// The elements below `element` in the control view, depth first, each after its parent, while there are fewer than
/// `max`: `true` when some were left out.
fn walk(
    walker: &IUIAutomationTreeWalker,
    element: &IUIAutomationElement,
    parent: usize,
    out: &mut Vec<(IUIAutomationElement, Option<usize>)>,
    max: usize,
) -> bool {
    // SAFETY: counted references; no child (or one that went away) ends the list.
    let mut child = unsafe { walker.GetFirstChildElement(element) }.ok();
    while let Some(c) = child {
        if out.len() >= max {
            return true;
        }
        out.push((c.clone(), Some(parent)));
        if walk(walker, &c, out.len() - 1, out, max) {
            return true;
        }
        // SAFETY: as above.
        child = unsafe { walker.GetNextSiblingElement(&c) }.ok();
    }
    false
}

/// What a sheet sees of the one element in `found`: `None` without one, an error with several.
fn seen(mut found: Vec<IUIAutomationElement>, name: &str, by: By) -> Result<Option<Seen>, String> {
    match (found.len(), by) {
        (0, _) => return Ok(None),
        (1, _) => {}
        (n, By::Name) => return Err(format!("{n} elements are called {name:?}")),
        (n, By::TextPart) => return Err(format!("{n} texts contain {name:?}")),
    }
    let element = found.remove(0);
    // SAFETY: counted references; a pattern the element does not offer is an error, which here
    // means it has no such state.
    unsafe {
        let state = element
            .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
            .ok()
            .and_then(|p| p.CurrentToggleState().ok())
            .map(|s| s == ToggleState_On);
        let value = element
            .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
            .ok()
            .and_then(|p| p.CurrentValue().ok());
        let text = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .ok()
            .and_then(|p| p.CurrentValue().ok())
            .map(|v| v.to_string());
        // `None` for what does not fold: a leaf of a tree, a button that only opens a dialog.
        let expanded = element
            .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
            .ok()
            .and_then(|p| p.CurrentExpandCollapseState().ok())
            .and_then(|s| match s {
                s if s == ExpandCollapseState_Expanded => Some(true),
                s if s == ExpandCollapseState_Collapsed => Some(false),
                _ => None,
            });
        let focus = element
            .CurrentHasKeyboardFocus()
            .is_ok_and(|has| has.as_bool());
        Ok(Some(Seen {
            state,
            expanded,
            focus,
            value,
            text,
        }))
    }
}

impl Uia {
    /// Where each element of the tree read last is on the screen; `None` for one that is not seen.
    fn rects(&self) -> Vec<Option<RECT>> {
        self.read
            .iter()
            .map(|(e, _)| {
                // SAFETY: a counted reference; what went away meanwhile is nowhere.
                unsafe {
                    if e.CurrentIsOffscreen().is_ok_and(|off| off.as_bool()) {
                        return None;
                    }
                    e.CurrentBoundingRectangle().ok()
                }
            })
            .map(|r| r.filter(|r| r.right > r.left && r.bottom > r.top))
            .collect()
    }
}

impl Desktop for Uia {
    fn running(&mut self) -> Result<Vec<Running>, String> {
        let own = std::process::id();
        Ok(windows(None, None, false, Some(own))
            .into_iter()
            .map(|hwnd| (hwnd, HWND(hwnd as *mut _)))
            .filter(|(_, handle)| is_a_choice(*handle))
            .filter_map(|(hwnd, handle)| {
                let title = title_of(handle);
                let pid = pid_of(handle);
                if title.is_empty() || pid == 0 {
                    return None;
                }
                Some(Running {
                    id: u64::try_from(hwnd).ok()?,
                    pid,
                    title,
                    program: program_of(pid),
                    // SAFETY: a window handle, only read.
                    minimized: unsafe { IsIconic(handle) }.as_bool(),
                })
            })
            // the desktop itself is a window of the shell
            .filter(|w| {
                !(w.title == "Program Manager" && w.program.eq_ignore_ascii_case("explorer.exe"))
            })
            .collect())
    }

    fn attach(&mut self, id: u64, pid: u32) -> Result<(u32, u32), String> {
        let hwnd = isize::try_from(id).map_err(|_| "no such window".to_owned())?;
        let handle = HWND(hwnd as *mut _);
        // the system gives a handle to another window once its own is gone
        if pid == 0 || pid_of(handle) != pid {
            return Err("the window is gone (did the program end?)".to_owned());
        }
        // SAFETY: a window handle, only read.
        if unsafe { IsIconic(handle) }.as_bool() {
            return Err("the window is minimized: a minimized window does not answer".to_owned());
        }
        let automation = self.automation()?;
        // SAFETY: the same handle, the result is a counted reference.
        let root = unsafe { automation.ElementFromHandle(handle) }
            .map_err(|e| format!("the window has no automation tree: {}", text(&e)))?;
        self.hwnd = Some(hwnd);
        self.pid = Some(pid);
        self.root = Some(root);
        self.read.clear();
        let mut r = RECT::default();
        // SAFETY: the same handle and a local to write to; measured as `open` sizes, in the pixels of this process.
        unsafe { GetWindowRect(handle, &raw mut r) }.map_err(|e| text(&e))?;
        let side = |n: i32| u32::try_from(n).unwrap_or(0).max(1);
        Ok((side(r.right - r.left), side(r.bottom - r.top)))
    }

    fn pick(&mut self, wait: Duration) -> Result<Picked, String> {
        let hwnd = HWND(self.window()?.hwnd as *mut _);
        // the rectangles, the pointer and the frame in the real pixels of the screen, whatever its scale
        // SAFETY: the context of this thread is put back before the function returns.
        let before =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let rects = self.rects();
        let nodes: Vec<Node> = self.read.iter().map(|(_, n)| n.clone()).collect();
        let picked = pick::pick(hwnd, &nodes, &rects, wait);
        if !before.0.is_null() {
            // SAFETY: the context this thread had before.
            unsafe { SetThreadDpiAwarenessContext(before) };
        }
        picked
    }

    fn open(
        &mut self,
        pid: u32,
        title: Option<&str>,
        cols: u32,
        rows: u32,
        wait: Duration,
    ) -> Result<(), String> {
        let automation = self.automation()?;
        let deadline = Instant::now() + wait;
        let hwnd = loop {
            if let Some(hwnd) = find_window(pid, title) {
                break hwnd;
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "process {pid} shows no window{} in {} ms (in the tray, or it is minimized?)",
                    title.map_or(String::new(), |t| format!(" with {t:?} in its title")),
                    wait.as_millis()
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let handle = HWND(hwnd as *mut _);
        // SAFETY: a window of the process we were pointed at; size only, never the focus.
        unsafe {
            SetWindowPos(
                handle,
                None,
                0,
                0,
                i32::try_from(cols).unwrap_or(1000),
                i32::try_from(rows).unwrap_or(700),
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            )
        }
        .map_err(|e| format!("cannot size the window: {}", text(&e)))?;
        // SAFETY: the same handle, the result is a counted reference.
        let root = unsafe { automation.ElementFromHandle(handle) }
            .map_err(|e| format!("the window has no automation tree: {}", text(&e)))?;
        self.hwnd = Some(hwnd);
        self.pid = Some(pid);
        self.root = Some(root);
        Ok(())
    }

    fn find(&mut self, name: &str, by: By) -> Result<Option<Seen>, String> {
        let found = self.elements(name, by)?;
        seen(found, name, by)
    }

    fn look(&mut self, window: &str, name: &str, by: By) -> Result<Option<Option<Seen>>, String> {
        let automation = self.automation()?;
        let hits = windows(None, Some(window), false, self.pid);
        let hwnd = match hits.as_slice() {
            [] => return Ok(None),
            [one] => *one,
            many => {
                return Err(format!(
                    "{} windows have {window:?} in their title",
                    many.len()
                ))
            }
        };
        // SAFETY: a window the system just listed; reading its tree neither sizes nor focuses it.
        // It may close between the two calls, which is an error of this look, not of the run.
        let root = unsafe { automation.ElementFromHandle(HWND(hwnd as *mut _)) }
            .map_err(|e| format!("the window {window:?} has no automation tree: {}", text(&e)))?;
        let found = self.elements_in(&root, name, by)?;
        seen(found, name, by).map(Some)
    }

    fn shut(&mut self, window: &str) -> Result<bool, String> {
        let automation = self.automation()?;
        // without the app's process every window would be "another program's", the app's own too
        let pid = self.pid.ok_or("the app's window is not open")?;
        let hwnd = match windows(None, Some(window), false, Some(pid)).as_slice() {
            [] => return Ok(false),
            [one] => *one,
            many => {
                return Err(format!(
                    "{} windows have {window:?} in their title",
                    many.len()
                ))
            }
        };
        // SAFETY: a window the system just listed, the results are counted references. Close is
        // what the title bar's close button does: the program may ask first, and nothing is killed.
        unsafe {
            automation
                .ElementFromHandle(HWND(hwnd as *mut _))
                .and_then(|root| {
                    root.GetCurrentPatternAs::<IUIAutomationWindowPattern>(UIA_WindowPatternId)
                })
                .and_then(|p| p.Close())
        }
        .map_err(|e| format!("the window {window:?} cannot be closed: {}", text(&e)))?;
        Ok(true)
    }

    fn count(&mut self, window: &str) -> Result<usize, String> {
        let pid = self.pid.ok_or("the app's window is not open")?;
        Ok(windows(None, Some(window), false, Some(pid)).len())
    }

    fn toggle(&mut self, name: &str) -> Result<(), String> {
        let element = self.one(name)?;
        // SAFETY: counted references.
        unsafe {
            element
                .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .and_then(|p| p.Toggle())
        }
        .map_err(|e| format!("{name:?} cannot be toggled: {}", text(&e)))
    }

    fn click(&mut self, name: &str) -> Result<(), String> {
        let element = self.one(name)?;
        // SAFETY: counted references. A tab offers selection where a button offers invoke; a button that opens a menu
        // or folds a part of a page offers only to unfold and to fold, and a click does the one it is not.
        unsafe {
            if let Ok(p) =
                element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            {
                return p.Invoke().map_err(|e| text(&e));
            }
            if let Ok(p) = element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                UIA_SelectionItemPatternId,
            ) {
                return p.Select().map_err(|e| text(&e));
            }
            element
                .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
                    UIA_ExpandCollapsePatternId,
                )
                .and_then(|p| {
                    if p.CurrentExpandCollapseState()? == ExpandCollapseState_Expanded {
                        p.Collapse()
                    } else {
                        p.Expand()
                    }
                })
        }
        .map_err(|e| format!("{name:?} cannot be clicked: {}", text(&e)))
    }

    fn set(&mut self, name: &str, value: f64) -> Result<(), String> {
        let element = self.one(name)?;
        // SAFETY: counted references.
        unsafe {
            element
                .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
                .and_then(|p| p.SetValue(value))
        }
        .map_err(|e| format!("{name:?} cannot be set: {}", text(&e)))
    }

    fn fill(&mut self, name: &str, value: &str) -> Result<(), String> {
        let found = self.elements(name, By::Name)?;
        if found.is_empty() {
            return Err(format!("no element is called {name:?}"));
        }
        // A Win32 field takes the name of its label, so two elements share it: the one that takes text is meant.
        // SAFETY: counted references; an element without the pattern, or a read-only one, takes no text.
        let mut fields: Vec<IUIAutomationValuePattern> = found
            .iter()
            .filter_map(|e| unsafe {
                e.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .ok()
                    .filter(|p| p.CurrentIsReadOnly().is_ok_and(|r| !r.as_bool()))
            })
            .collect();
        let field = match fields.len() {
            0 => return Err(format!("{name:?} takes no text")),
            1 => fields.remove(0),
            n => return Err(format!("{n} elements called {name:?} take text")),
        };
        // SAFETY: a counted reference and a string that outlives the call. SetValue is what egui's TextEdit (0.37 on)
        // and a Win32 edit take from a screen reader: the whole text, no keys, no focus needed.
        unsafe { field.SetValue(&BSTR::from(value)) }
            .map_err(|e| format!("{name:?} cannot be filled: {}", text(&e)))
    }

    fn tree(&mut self, max: usize) -> Result<Tree, String> {
        let automation = self.automation()?;
        self.window()?;
        let root = self.root.clone().ok_or("the window is not open")?;
        // SAFETY: counted references.
        let walker = unsafe { automation.ControlViewWalker() }.map_err(|e| text(&e))?;
        let mut found = vec![(root.clone(), None)];
        let cut = walk(&walker, &root, 0, &mut found, max.max(1));
        // A step finds an element by its whole name below the window (`one`): asked here the same way, once per name,
        // and the one it finds compared with the element itself.
        let mut by_name: std::collections::HashMap<String, Vec<IUIAutomationElement>> =
            std::collections::HashMap::new();
        let mut nodes = Vec::with_capacity(found.len());
        for (element, parent) in &found {
            // SAFETY: counted references; what went away meanwhile reads as empty.
            let (name, automation_id) = unsafe {
                (
                    element
                        .CurrentName()
                        .map(|n| n.to_string())
                        .unwrap_or_default(),
                    element
                        .CurrentAutomationId()
                        .map(|n| n.to_string())
                        .unwrap_or_default(),
                )
            };
            let (mut matches, mut is_it) = (0, false);
            if parent.is_some() && !name.is_empty() {
                if !by_name.contains_key(&name) {
                    let hits = self.elements_in(&root, &name, By::Name)?;
                    by_name.insert(name.clone(), hits);
                }
                let hits = &by_name[&name];
                matches = hits.len();
                // SAFETY: counted references.
                is_it = matches == 1
                    && unsafe { automation.CompareElements(&hits[0], element) }
                        .is_ok_and(|same| same.as_bool());
            }
            nodes.push(Node {
                parent: *parent,
                role: role_of(element),
                name,
                automation_id,
                matches,
                is_it,
            });
        }
        let title = nodes.first().map(|n| n.name.clone()).unwrap_or_default();
        self.read = found
            .into_iter()
            .map(|(e, _)| e)
            .zip(nodes.iter().cloned())
            .collect();
        Ok(Tree { title, nodes, cut })
    }

    fn press(&mut self, chord: &Chord) -> Result<(), String> {
        let window = self.window()?;
        press::press(press::page_in(window)?.unwrap_or(window), chord)
    }

    fn shot(&mut self, file: &str) -> Result<(), String> {
        let hwnd = HWND(self.window()?.hwnd as *mut _);
        let (width, height, mut pixels) = capture(hwnd)?;
        // GDI gives blue, green, red; the alpha of a window is no information.
        for px in pixels.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
            px[3] = 255;
        }
        let out = std::fs::File::create(file).map_err(|e| format!("cannot write {file}: {e}"))?;
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(out), width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .and_then(|mut w| w.write_image_data(&pixels))
            .map_err(|e| format!("cannot write {file}: {e}"))
    }
}

/// The client area as top-down pixels of 4 bytes, measured and drawn in the DPI awareness of the window itself: this
/// driver is not DPI aware, so at 125 % `GetClientRect` of a DPI-aware window would give its scaled-down size while
/// `PrintWindow` draws its real pixels, and the picture would lose its right and bottom edge.
fn capture(hwnd: HWND) -> Result<(u32, u32, Vec<u8>), String> {
    // SAFETY: a window handle; the context of this thread is put back before the function returns.
    let before = unsafe { SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(hwnd)) };
    let shot = capture_client(hwnd);
    if !before.0.is_null() {
        // SAFETY: the context this thread had before.
        unsafe { SetThreadDpiAwarenessContext(before) };
    }
    shot
}

fn capture_client(hwnd: HWND) -> Result<(u32, u32, Vec<u8>), String> {
    let mut rect = RECT::default();
    // SAFETY: a window handle and a local to write to.
    unsafe { GetClientRect(hwnd, &mut rect) }.map_err(|e| text(&e))?;
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    if width <= 0 || height <= 0 {
        return Err("the window has no area (minimized?)".to_owned());
    }
    let mut pixels = vec![0u8; usize::try_from(width * height * 4).map_err(|e| e.to_string())?];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: u32::try_from(size_of::<BITMAPINFOHEADER>()).map_err(|e| e.to_string())?,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..BITMAPINFOHEADER::default()
        },
        ..BITMAPINFO::default()
    };
    // SAFETY: every handle is made and released here, the buffer is as large as the header says.
    let lines = unsafe {
        let window_dc = GetDC(Some(hwnd));
        let dc = CreateCompatibleDC(Some(window_dc));
        let bitmap = CreateCompatibleBitmap(window_dc, width, height);
        let old = SelectObject(dc, bitmap.into());
        let printed = PrintWindow(hwnd, dc, CLIENT_FULL_CONTENT).as_bool();
        SelectObject(dc, old);
        let lines = GetDIBits(
            dc,
            bitmap,
            0,
            height.unsigned_abs(),
            Some(pixels.as_mut_ptr().cast()),
            &raw mut info,
            DIB_RGB_COLORS,
        );
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(dc);
        ReleaseDC(Some(hwnd), window_dc);
        if printed {
            lines
        } else {
            0
        }
    };
    if lines == 0 {
        return Err("the window cannot be captured".to_owned());
    }
    Ok((width.unsigned_abs(), height.unsigned_abs(), pixels))
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, UpdateWindow, PAINTSTRUCT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
        PeekMessageW, RegisterClassW, ShowWindow, TranslateMessage, MSG, PM_REMOVE,
        SW_SHOWNOACTIVATE, WM_PAINT, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_OVERLAPPEDWINDOW,
    };

    use super::capture;

    /// The rows at the bottom of the client area that are red; the rest is white. Fewer than a title bar is high.
    const STRIP: i32 = 8;

    extern "system" fn paint(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        // SAFETY: the messages of a window this test made, answered on its own thread.
        unsafe {
            if msg == WM_PAINT {
                let mut ps = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &raw mut ps);
                let mut rect = RECT::default();
                let _ = GetClientRect(hwnd, &raw mut rect);
                let white = CreateSolidBrush(COLORREF(0x00FF_FFFF));
                FillRect(dc, &raw const rect, white);
                let red = CreateSolidBrush(COLORREF(0x0000_00FF));
                rect.top = rect.bottom - STRIP;
                FillRect(dc, &raw const rect, red);
                let _ = DeleteObject(white.into());
                let _ = DeleteObject(red.into());
                let _ = EndPaint(hwnd, &raw const ps);
                return LRESULT(0);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
    }

    fn pump() {
        let mut msg = MSG::default();
        // SAFETY: the message queue of this thread.
        unsafe {
            while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&raw const msg);
                DispatchMessageW(&raw const msg);
            }
        }
    }

    /// Blue, green, red of a pixel of a capture (GDI order).
    fn at(pixels: &[u8], width: u32, x: u32, y: u32) -> [u8; 3] {
        let i = usize::try_from((y * width + x) * 4).unwrap_or(usize::MAX);
        [pixels[i], pixels[i + 1], pixels[i + 2]]
    }

    #[test]
    fn a_shot_shows_the_client_area_down_to_its_bottom_edge() {
        // SAFETY: a window of this test, made, shown and destroyed on this thread.
        let hwnd = unsafe {
            let instance = GetModuleHandleW(None).expect("module handle");
            let class = WNDCLASSW {
                lpfnWndProc: Some(paint),
                hInstance: instance.into(),
                lpszClassName: w!("appkit-sheet-driver-shot-test"),
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("appkit-sheet-driver-shot-test"),
                w!("sheet-driver shot test"),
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
            .expect("a window")
        };
        // SAFETY: the window made above.
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = UpdateWindow(hwnd);
        }
        // The window is drawn once its first frame is composed: wait for its white, not for a time.
        let deadline = Instant::now() + Duration::from_secs(10);
        let shot = loop {
            pump();
            let shot = capture(hwnd);
            if let Ok((width, _, pixels)) = &shot {
                if at(pixels, *width, width / 2, 0) == [255, 255, 255] || Instant::now() > deadline
                {
                    break shot;
                }
            } else if Instant::now() > deadline {
                break shot;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        // SAFETY: the window made above.
        let _ = unsafe { DestroyWindow(hwnd) };
        let (width, height, pixels) = shot.expect("a capture");
        assert_eq!(
            at(&pixels, width, width / 2, 0),
            [255, 255, 255],
            "the top row is the client area, not the title bar"
        );
        assert_eq!(
            at(&pixels, width, width / 2, height - 1),
            [0, 0, 255],
            "the bottom row is the red strip at the bottom edge of the client area"
        );
    }
}

/// `scan` against a real window: a thread of this test owns it and answers UI Automation while the test reads it.
#[cfg(test)]
mod scan_tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW,
        FindWindowW, GetWindowRect, PeekMessageW, PostMessageW, RegisterClassW, ShowWindow,
        TranslateMessage, HMENU, MSG, PM_REMOVE, SW_SHOWNOACTIVATE, WM_LBUTTONUP, WM_MOUSEMOVE,
        WM_RBUTTONUP, WNDCLASSW, WS_CHILD, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_OVERLAPPEDWINDOW,
        WS_VISIBLE,
    };

    use super::{pid_of, title_of, Uia};
    use crate::pick::OVER;
    use crate::protocol::{Desktop, Picked};

    extern "system" fn plain(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        // SAFETY: the messages of a window this test made, answered on its own thread.
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    const TITLE: &str = "sheet-driver scan test";

    /// The window with a button "Save" and the text "Twice" twice, on a thread of its own until `stop`.
    fn window(stop: Arc<AtomicBool>, ready: mpsc::Sender<()>) {
        // SAFETY: a window of this thread, made, pumped and destroyed here.
        unsafe {
            let instance = GetModuleHandleW(None).expect("module handle");
            let class = WNDCLASSW {
                lpfnWndProc: Some(plain),
                hInstance: instance.into(),
                lpszClassName: w!("appkit-sheet-driver-scan-test"),
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("appkit-sheet-driver-scan-test"),
                w!("sheet-driver scan test"),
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
            let child = |class: PCWSTR, label: PCWSTR, y: i32| {
                CreateWindowExW(
                    Default::default(),
                    class,
                    label,
                    WS_CHILD | WS_VISIBLE,
                    10,
                    y,
                    120,
                    24,
                    Some(hwnd),
                    Some(HMENU::default()),
                    Some(instance.into()),
                    None,
                )
                .expect("a control")
            };
            child(w!("BUTTON"), w!("Save"), 10);
            child(w!("STATIC"), w!("Twice"), 40);
            child(w!("STATIC"), w!("Twice"), 70);
            // a field with a label before it, as a dialog lays it out: its name is the label's text
            child(w!("STATIC"), w!("Note:"), 100);
            child(w!("EDIT"), w!("old"), 130);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = ready.send(());
            let mut msg = MSG::default();
            while !stop.load(Ordering::SeqCst) {
                while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&raw const msg);
                    DispatchMessageW(&raw const msg);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            let _ = DestroyWindow(hwnd);
        }
    }

    /// One window of these tests at a time: `open` finds it by this process and its title, so a second one (a test on
    /// another thread) would be found instead, or one that is just going away.
    static ONE_WINDOW: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Runs `body` against the test window, which goes away afterwards.
    fn with_window<T>(body: impl FnOnce(&mut Uia) -> T) -> T {
        // A test that failed while it held the lock leaves it poisoned; the window is gone all the same.
        let _one = ONE_WINDOW
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let owner = {
            let stop = stop.clone();
            std::thread::spawn(move || window(stop, tx))
        };
        rx.recv_timeout(Duration::from_secs(10))
            .expect("the window");
        let mut uia = Uia::default();
        let out = body(&mut uia);
        stop.store(true, Ordering::SeqCst);
        let _ = owner.join();
        out
    }

    #[test]
    fn fill_puts_the_whole_text_into_a_real_field() {
        let (name, seen) = with_window(|uia| {
            uia.open(
                std::process::id(),
                Some(TITLE),
                420,
                320,
                Duration::from_secs(10),
            )
            .expect("open");
            let tree = uia.tree(100).expect("the tree");
            let field = tree
                .nodes
                .iter()
                .find(|n| n.role == "edit")
                .expect("the field")
                .name
                .clone();
            let filled = uia.fill(&field, "Grün & more");
            let seen = uia.field_text(&field);
            let refused = uia.fill("Save", "x");
            assert!(filled.is_ok(), "{filled:?}");
            assert!(
                refused.as_ref().is_err_and(|e| e.contains("takes no text")),
                "a button takes no text: {refused:?}"
            );
            (field, seen)
        });
        assert!(!name.is_empty(), "the field has a name");
        assert_eq!(seen.as_deref(), Some("Grün & more"));
    }

    /// The test window by its class.
    fn test_window() -> HWND {
        // SAFETY: only looks a window up.
        unsafe { FindWindowW(w!("appkit-sheet-driver-scan-test"), None) }.expect("the test window")
    }

    fn rect_of(hwnd: HWND) -> windows::Win32::Foundation::RECT {
        let mut r = Default::default();
        // SAFETY: a window handle and a local to write to, in the real pixels of the screen.
        unsafe {
            super::SetThreadDpiAwarenessContext(super::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            GetWindowRect(hwnd, &raw mut r).expect("its place");
        }
        r
    }

    /// Points at the middle of the button "Save" with the messages of a mouse (the pointer of the person stays where
    /// it is) and then sends `last`; whether the frame was around the button before.
    fn point(last: u32) -> std::thread::JoinHandle<bool> {
        std::thread::spawn(move || {
            let owner = test_window();
            // SAFETY: only looks a child window up.
            let save = unsafe { FindWindowExW(Some(owner), None, w!("BUTTON"), w!("Save")) }
                .expect("the button");
            let button = rect_of(save);
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let find = |title: PCWSTR| loop {
                // SAFETY: only looks a window up.
                if let Ok(found) = unsafe { FindWindowW(None, title) }
                    && pid_of(found) == std::process::id()
                {
                    return found;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "no window to point in"
                );
                std::thread::sleep(Duration::from_millis(10));
            };
            let glass = find(OVER);
            let over = rect_of(glass);
            let (x, y) = (
                (button.left + button.right) / 2 - over.left,
                (button.top + button.bottom) / 2 - over.top,
            );
            let at = LPARAM(isize::try_from((y << 16) | x).expect("a place in the window"));
            // SAFETY: messages to a window of this process.
            unsafe { PostMessageW(Some(glass), WM_MOUSEMOVE, WPARAM(0), at) }.expect("moved");
            let frame = find(w!("sheet-driver frame"));
            let framed = loop {
                let f = rect_of(frame);
                if (f.left, f.top, f.right, f.bottom)
                    == (
                        button.left - 3,
                        button.top - 3,
                        button.right + 3,
                        button.bottom + 3,
                    )
                {
                    break true;
                }
                if std::time::Instant::now() > deadline {
                    break false;
                }
                std::thread::sleep(Duration::from_millis(10));
            };
            // SAFETY: as above.
            unsafe { PostMessageW(Some(glass), last, WPARAM(0), at) }.expect("clicked");
            framed
        })
    }

    #[test]
    fn a_running_window_is_read_as_it_is_and_the_element_pointed_at_is_taken() {
        let me = std::process::id();
        with_window(|uia| {
            let hwnd = test_window();
            let id = u64::try_from(hwnd.0 as isize).expect("a handle");
            assert!(
                uia.attach(id, me + 1).is_err(),
                "a window of another process"
            );
            let before = rect_of(hwnd);
            // 400 by 300 in the pixels of this process, whatever the scale of the screen
            assert_eq!(uia.attach(id, me), Ok((400, 300)));
            assert_eq!(rect_of(hwnd), before, "neither moved nor sized");
            let tree = uia.tree(100).expect("the tree");
            assert_eq!(tree.title, TITLE);
            let save = tree
                .nodes
                .iter()
                .position(|n| n.name == "Save")
                .expect("the button");
            let mouse = point(WM_LBUTTONUP);
            let picked = uia.pick(Duration::from_secs(20));
            assert!(
                mouse.join().expect("the mouse"),
                "a frame around the button"
            );
            assert_eq!(picked, Ok(Picked::Taken(save)));
            let mouse = point(WM_RBUTTONUP);
            assert_eq!(uia.pick(Duration::from_secs(20)), Ok(Picked::Left));
            mouse.join().expect("the mouse");
            assert_eq!(uia.pick(Duration::from_millis(50)), Ok(Picked::TimedOut));
            // SAFETY: only looks a window up.
            assert!(
                unsafe { FindWindowW(w!("sheet-driver-pick"), None) }.is_err(),
                "nothing is left over the window"
            );
        });
    }

    #[test]
    fn the_running_windows_have_a_title_and_a_process_and_none_is_our_own() {
        with_window(|uia| {
            let list = uia.running().expect("the windows");
            // a runner without a desktop may show none
            for w in &list {
                assert!(!w.title.is_empty() && w.pid != std::process::id(), "{w:?}");
                assert!(!w.program.contains(['/', '\\']), "a name, no path: {w:?}");
            }
            assert!(
                !super::is_a_choice(test_window()),
                "a tool window is no choice"
            );
            assert_eq!(title_of(test_window()), TITLE);
            assert!(!super::program_of(std::process::id()).is_empty());
        });
    }

    #[test]
    fn scan_reads_the_tree_and_checks_each_name_against_its_element() {
        let read = with_window(|uia| {
            uia.open(
                std::process::id(),
                Some(TITLE),
                420,
                320,
                Duration::from_secs(10),
            )
            .and_then(|()| uia.tree(100))
        });
        let tree = read.expect("the tree");
        assert_eq!(tree.title, TITLE);
        assert!(!tree.cut);
        assert_eq!(tree.nodes[0].role, "window");
        assert_eq!(tree.nodes[0].parent, None);
        let save = tree
            .nodes
            .iter()
            .find(|n| n.name == "Save")
            .expect("the button");
        assert_eq!(save.role, "button");
        assert_eq!((save.matches, save.is_it), (1, true));
        let twice: Vec<_> = tree.nodes.iter().filter(|n| n.name == "Twice").collect();
        assert_eq!(twice.len(), 2, "{:?}", tree.nodes);
        assert!(twice
            .iter()
            .all(|n| n.role == "text" && n.matches == 2 && !n.is_it));
        assert!(tree.nodes.iter().skip(1).all(|n| n.parent.is_some()));
    }
}
