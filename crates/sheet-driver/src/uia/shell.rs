//! What a program shows outside its window: its icon in the notification area and its notifications. Both belong to
//! the shell, so they are looked for by the names the shell gives them (automation ids and classes, which do not
//! follow the language of the system), and only what a step names is read: the tooltips and notifications of other
//! programs are nobody's business here.
//!
//! The taskbar of Windows 11 (22H2 on), read on build 26300: every icon of a program is a button with the automation id
//! `NotifyItemIcon` and its tooltip as the name; the arrow is a `SystemTrayIcon` in front of them, and the icons behind
//! it exist only while its flyout is open, in a window of its own.

use std::time::{Duration, Instant};

use windows::core::{Interface, BSTR, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    IUIAutomationElement, IUIAutomationElement3, IUIAutomationInvokePattern, TreeScope_Children,
    TreeScope_Descendants, UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId,
    UIA_InvokePatternId, UIA_PROPERTY_ID,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayoutList, VK_ESCAPE};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, FindWindowW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_KEYDOWN,
};

use super::{role_of, text, Uia};
use crate::protocol::Notice;

/// The class of the taskbar of the main screen, which is the one with the icons.
const BAR: &str = "Shell_TrayWnd";
/// The class of the flyout behind the arrow.
const FLYOUT: &str = "TopLevelWindowForOverflowXamlIsland";
/// The class of every menu the system draws (`TrackPopupMenu`).
const MENU: &str = "#32768";
const ICON_ID: &str = "NotifyItemIcon";
const SYSTEM_ID: &str = "SystemTrayIcon";
const SYSTEM_CLASS: &str = "SystemTray.NormalButton";
/// The class of the window a notification comes in.
const TOAST_WINDOW: &str = "Windows.UI.Core.CoreWindow";
/// How long the shell or the program may take to open what was asked for.
const OPENS: Duration = Duration::from_millis(3000);
const LOOK: Duration = Duration::from_millis(50);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/// The visible window of this class, if there is one.
fn visible(class: &str) -> Option<HWND> {
    let class = wide(class);
    // SAFETY: a string that ends with 0 and outlives the call; both calls only read.
    unsafe {
        FindWindowW(PCWSTR(class.as_ptr()), PCWSTR::null())
            .ok()
            .filter(|w| IsWindowVisible(*w).as_bool())
    }
}

/// The menu that a window of process `pid` shows now.
fn menu_of(pid: u32) -> Option<HWND> {
    let class = wide(MENU);
    let mut after = None;
    loop {
        // SAFETY: as in `visible`; the search goes on after a window it found itself.
        let hwnd =
            unsafe { FindWindowExW(None, after, PCWSTR(class.as_ptr()), PCWSTR::null()) }.ok()?;
        let mut owner = 0;
        // SAFETY: a handle and a local to write to.
        let shown = unsafe {
            GetWindowThreadProcessId(hwnd, Some(&raw mut owner));
            IsWindowVisible(hwnd).as_bool()
        };
        if owner == pid && shown {
            return Some(hwnd);
        }
        after = Some(hwnd);
    }
}

fn wait_for<T>(mut look: impl FnMut() -> Option<T>) -> Option<T> {
    let deadline = Instant::now() + OPENS;
    loop {
        let found = look();
        if found.is_some() || Instant::now() >= deadline {
            return found;
        }
        std::thread::sleep(LOOK);
    }
}

fn invoke(element: &IUIAutomationElement) -> Result<(), String> {
    // SAFETY: counted references.
    unsafe {
        element
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .and_then(|p| p.Invoke())
    }
    .map_err(|e| text(&e))
}

fn name_of(element: &IUIAutomationElement) -> String {
    // SAFETY: a counted reference; what went away meanwhile reads as empty.
    unsafe { element.CurrentName() }.map_or_else(|_| String::new(), |n| n.to_string())
}

/// Which of the buttons of the bar is the arrow, from their automation ids in order. The arrow and the sign of the
/// keyboard layout have the same id and class: the arrow is in front of the icons, the sign behind them. Without an
/// icon in the bar the first of them is the arrow, unless it is the only one and the system has a sign to show.
fn arrow(ids: &[&str], has_layout_sign: bool) -> Option<usize> {
    let first = ids.iter().position(|id| *id == SYSTEM_ID)?;
    match ids.iter().position(|id| *id == ICON_ID) {
        Some(icon) => (first < icon).then_some(first),
        None => {
            let signs = ids.iter().filter(|id| **id == SYSTEM_ID).count();
            (signs > usize::from(has_layout_sign)).then_some(first)
        }
    }
}

impl Uia {
    fn below(
        &mut self,
        root: &IUIAutomationElement,
        deep: bool,
        property: UIA_PROPERTY_ID,
        wanted: &str,
    ) -> Result<Vec<IUIAutomationElement>, String> {
        let automation = self.automation()?;
        let scope = if deep {
            TreeScope_Descendants
        } else {
            TreeScope_Children
        };
        // SAFETY: counted references and a variant that outlive each call.
        unsafe {
            let condition = automation
                .CreatePropertyCondition(property, &VARIANT::from(BSTR::from(wanted)))
                .map_err(|e| text(&e))?;
            let found = root.FindAll(scope, &condition).map_err(|e| text(&e))?;
            let count = found.Length().map_err(|e| text(&e))?;
            (0..count)
                .map(|i| found.GetElement(i).map_err(|e| text(&e)))
                .collect()
        }
    }

    fn element_of(&mut self, hwnd: HWND) -> Result<IUIAutomationElement, String> {
        let automation = self.automation()?;
        // SAFETY: a window the system just named, the result is a counted reference.
        unsafe { automation.ElementFromHandle(hwnd) }.map_err(|e| text(&e))
    }

    /// Opens the flyout behind the arrow, if there is an arrow and it is not open yet.
    fn open_flyout(&mut self, bar: &IUIAutomationElement) -> Result<(), String> {
        if visible(FLYOUT).is_some() {
            return Ok(());
        }
        // The arrow and the icons in the order of the bar; other signs of the system (network, clock) have another
        // class.
        let mut buttons = self.below(bar, true, UIA_ClassNamePropertyId, SYSTEM_CLASS)?;
        let ids: Vec<String> = buttons
            .iter()
            // SAFETY: a counted reference; what went away meanwhile has no id.
            .map(|b| unsafe { b.CurrentAutomationId() }.map_or(String::new(), |i| i.to_string()))
            .collect();
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        // SAFETY: only the number of layouts is asked for.
        let layouts = unsafe { GetKeyboardLayoutList(None) };
        let Some(at) = arrow(&ids, layouts > 1) else {
            return Ok(());
        };
        invoke(&buttons.swap_remove(at))?;
        if wait_for(|| visible(FLYOUT)).is_none() {
            return Err("the flyout with the hidden icons did not open".to_owned());
        }
        self.flyout_opened = true;
        Ok(())
    }

    /// The icons with `icon` in their tooltip, in the bar and behind the arrow.
    fn tray_icons(&mut self, icon: &str) -> Result<Vec<IUIAutomationElement>, String> {
        let bar = visible(BAR).ok_or("there is no taskbar")?;
        let bar = self.element_of(bar)?;
        if self
            .below(&bar, true, UIA_AutomationIdPropertyId, SYSTEM_ID)?
            .is_empty()
        {
            return Err("this taskbar is not the one of Windows 11 (22H2 on)".to_owned());
        }
        self.open_flyout(&bar)?;
        let mut all = self.below(&bar, true, UIA_AutomationIdPropertyId, ICON_ID)?;
        if let Some(flyout) = visible(FLYOUT) {
            let flyout = self.element_of(flyout)?;
            all.extend(self.below(&flyout, true, UIA_AutomationIdPropertyId, ICON_ID)?);
        }
        all.retain(|e| name_of(e).contains(icon));
        Ok(all)
    }

    fn one_icon(&mut self, icon: &str) -> Result<IUIAutomationElement, String> {
        let mut found = self.tray_icons(icon)?;
        match found.len() {
            1 => Ok(found.remove(0)),
            n => Err(format!("{n} icons have {icon:?} in their tooltip, not 1")),
        }
    }

    pub(super) fn count_icons(&mut self, icon: &str) -> Result<usize, String> {
        Ok(self.tray_icons(icon)?.len())
    }

    pub(super) fn click_icon(&mut self, icon: &str) -> Result<(), String> {
        invoke(&self.one_icon(icon)?).map_err(|e| format!("the icon cannot be clicked: {e}"))
    }

    pub(super) fn choose(&mut self, icon: &str, item: &str) -> Result<(), String> {
        let pid = self.pid.ok_or("the app is not open")?;
        let element = self.one_icon(icon)?;
        // SAFETY: a counted reference; what a right click or the menu key does.
        unsafe {
            element
                .cast::<IUIAutomationElement3>()
                .and_then(|e| e.ShowContextMenu())
        }
        .map_err(|e| format!("the icon opens no menu: {}", text(&e)))?;
        // Only a menu of the app counts: the one another program shows at this moment is not touched.
        let Some(menu) = wait_for(|| menu_of(pid)) else {
            return Err(
                "the app shows no menu of the system (a menu it draws itself is not seen)"
                    .to_owned(),
            );
        };
        let chosen = self.choose_in(menu, item);
        if chosen.is_err() {
            // SAFETY: a menu of the app; Escape closes it, as a person would.
            let _ = unsafe {
                PostMessageW(
                    Some(menu),
                    WM_KEYDOWN,
                    WPARAM(usize::from(VK_ESCAPE.0)),
                    LPARAM(1),
                )
            };
        }
        chosen
    }

    fn choose_in(&mut self, menu: HWND, item: &str) -> Result<(), String> {
        let root = self.element_of(menu)?;
        let mut entries = self.elements_in(&root, item, crate::protocol::By::Name)?;
        entries.retain(|e| role_of(e) == "menuitem");
        match entries.as_slice() {
            [] => Err(format!("the menu has no entry {item:?}")),
            [one] => {
                // SAFETY: a counted reference.
                if unsafe { one.CurrentIsEnabled() }.is_ok_and(|e| !e.as_bool()) {
                    return Err(format!("the entry {item:?} is greyed out"));
                }
                invoke(one).map_err(|e| format!("the entry {item:?} cannot be chosen: {e}"))
            }
            many => Err(format!("{} entries are called {item:?}", many.len())),
        }
    }

    /// Closes the flyout this driver opened; the arrow is a toggle.
    pub(super) fn close_flyout(&mut self) {
        if !std::mem::take(&mut self.flyout_opened) {
            return;
        }
        let Some(flyout) = visible(FLYOUT) else {
            return;
        };
        // SAFETY: a window of the shell; Escape closes the flyout and nothing else.
        let _ = unsafe {
            PostMessageW(
                Some(flyout),
                WM_KEYDOWN,
                WPARAM(usize::from(VK_ESCAPE.0)),
                LPARAM(1),
            )
        };
    }

    pub(super) fn toasts(&mut self, sender: &str) -> Result<Vec<Notice>, String> {
        let automation = self.automation()?;
        // SAFETY: a counted reference.
        let desktop = unsafe { automation.GetRootElement() }.map_err(|e| text(&e))?;
        let mut out = Vec::new();
        for window in self.below(&desktop, false, UIA_ClassNamePropertyId, TOAST_WINDOW)? {
            let part = |uia: &mut Self, id: &str| -> Option<String> {
                uia.below(&window, true, UIA_AutomationIdPropertyId, id)
                    .ok()?
                    .first()
                    .map(name_of)
            };
            // The sender is read first, and nothing else of a notification that is not the app's.
            if part(self, "SenderName").as_deref() != Some(sender) {
                continue;
            }
            out.push(Notice {
                title: part(self, "TitleText").unwrap_or_default(),
                text: part(self, "MessageText").unwrap_or_default(),
            });
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::{arrow, ICON_ID, SYSTEM_ID};

    #[test]
    fn the_arrow_is_in_front_of_the_icons() {
        assert_eq!(arrow(&[SYSTEM_ID, ICON_ID, SYSTEM_ID], true), Some(0));
        assert_eq!(arrow(&[SYSTEM_ID, ICON_ID], false), Some(0));
        // no hidden icon: what stands behind the icons is the sign of the layout, not the arrow
        assert_eq!(arrow(&[ICON_ID, SYSTEM_ID], true), None);
        assert_eq!(arrow(&[ICON_ID], false), None);
    }

    #[test]
    fn without_an_icon_in_the_bar_the_sign_of_the_layout_is_not_taken_for_the_arrow() {
        assert_eq!(arrow(&[SYSTEM_ID, SYSTEM_ID], true), Some(0));
        assert_eq!(arrow(&[SYSTEM_ID], false), Some(0));
        assert_eq!(arrow(&[SYSTEM_ID], true), None);
        assert_eq!(arrow(&[], true), None);
    }
}
