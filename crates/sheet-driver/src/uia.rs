//! The window of a program through Windows UI Automation: what a screen reader sees and does.
//!
//! Measured against `pult-app --demo` (testing.nvim, E2): the window does not need the focus and may
//! be covered or off the screen; a minimized window or one in the tray does not answer. An action
//! goes around the hit test of the mouse, so a covered button "works".
#![allow(unsafe_code)]

use std::time::{Duration, Instant};

use windows::core::{BOOL, BSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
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
use windows::Win32::UI::HiDpi::{GetWindowDpiAwarenessContext, SetThreadDpiAwarenessContext};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClientRect, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
};

use crate::keys::Chord;
use crate::press::{self, Target};
use crate::protocol::{By, Desktop, Node, Notice, Seen, Tree};

mod shell;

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
    /// The flyout behind the arrow of the taskbar is open because this driver opened it.
    flyout_opened: bool,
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

impl Desktop for Uia {
    fn attend(&mut self, pid: u32) -> Result<(), String> {
        self.automation()?;
        self.hwnd = None;
        self.root = None;
        self.pid = Some(pid);
        Ok(())
    }

    fn icons(&mut self, icon: &str) -> Result<usize, String> {
        self.count_icons(icon)
    }

    fn icon_click(&mut self, icon: &str) -> Result<(), String> {
        self.click_icon(icon)
    }

    fn icon_menu(&mut self, icon: &str, item: &str) -> Result<(), String> {
        self.choose(icon, item)
    }

    fn tray_done(&mut self) {
        self.close_flyout();
    }

    fn notices(&mut self, sender: &str) -> Result<Vec<Notice>, String> {
        self.toasts(sender)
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
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
        RegisterClassW, ShowWindow, TranslateMessage, HMENU, MSG, PM_REMOVE, SW_SHOWNOACTIVATE,
        WNDCLASSW, WS_CHILD, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

    use super::Uia;
    use crate::protocol::Desktop;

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
