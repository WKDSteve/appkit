//! A program with nothing but an icon in the notification area, to try the steps `tray` and `notice` against the real
//! shell by hand: its menu has `Notify` (a notification) and `Quit`, a click on the icon prints `clicked`.
//!
//!   cargo run -p sheet-driver --example `tray_fixture`

#[cfg(not(windows))]
fn main() {
    println!("only on Windows");
}

#[cfg(windows)]
fn main() {
    fixture::run();
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod fixture {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE,
        NIM_MODIFY, NOTIFYICONDATAW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
        DispatchMessageW, GetCursorPos, GetMessageW, LoadIconW, PostQuitMessage, RegisterClassW,
        SetForegroundWindow, TrackPopupMenu, IDI_APPLICATION, MF_STRING, MSG, TPM_RIGHTBUTTON,
        WINDOW_EX_STYLE, WM_APP, WM_COMMAND, WM_DESTROY, WM_LBUTTONUP, WM_RBUTTONUP, WNDCLASSW,
        WS_OVERLAPPED,
    };

    const TOLD: u32 = WM_APP + 1;
    const NOTIFY: usize = 1;
    const QUIT: usize = 2;

    fn put(to: &mut [u16], s: &str) {
        for (at, unit) in to.iter_mut().zip(s.encode_utf16().chain([0])) {
            *at = unit;
        }
    }

    fn icon(hwnd: HWND) -> NOTIFYICONDATAW {
        let mut data = NOTIFYICONDATAW {
            cbSize: u32::try_from(size_of::<NOTIFYICONDATAW>()).unwrap_or(0),
            hWnd: hwnd,
            uID: 1,
            uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage: TOLD,
            // SAFETY: an icon of the system, shared, never freed.
            hIcon: unsafe { LoadIconW(None, IDI_APPLICATION) }.unwrap_or_default(),
            ..NOTIFYICONDATAW::default()
        };
        put(&mut data.szTip, "sheet-driver fixture");
        data
    }

    extern "system" fn answer(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        // SAFETY: the messages of the window this program made, on its own thread.
        unsafe {
            match (msg, u32::try_from(lparam.0).unwrap_or(0), wparam.0 & 0xffff) {
                (TOLD, WM_LBUTTONUP, _) => println!("clicked"),
                (TOLD, WM_RBUTTONUP, _) => {
                    let Ok(menu) = CreatePopupMenu() else {
                        return LRESULT(0);
                    };
                    let _ = AppendMenuW(menu, MF_STRING, NOTIFY, w!("&Notify"));
                    let _ = AppendMenuW(menu, MF_STRING, QUIT, w!("&Quit"));
                    let mut at = POINT::default();
                    let _ = GetCursorPos(&raw mut at);
                    let _ = SetForegroundWindow(hwnd);
                    let _ = TrackPopupMenu(menu, TPM_RIGHTBUTTON, at.x, at.y, None, hwnd, None);
                    let _ = DestroyMenu(menu);
                }
                (WM_COMMAND, _, NOTIFY) => {
                    let mut data = icon(hwnd);
                    data.uFlags |= NIF_INFO;
                    put(&mut data.szInfoTitle, "Fixture title");
                    put(&mut data.szInfo, "Fixture text, 3 of 40");
                    println!(
                        "told: {}",
                        Shell_NotifyIconW(NIM_MODIFY, &raw const data).as_bool()
                    );
                }
                (WM_COMMAND, _, QUIT) => {
                    let _ = DestroyWindow(hwnd);
                }
                (WM_DESTROY, _, _) => {
                    let _ = Shell_NotifyIconW(NIM_DELETE, &icon(hwnd));
                    PostQuitMessage(0);
                }
                _ => return DefWindowProcW(hwnd, msg, wparam, lparam),
            }
        }
        LRESULT(0)
    }

    pub fn run() {
        // SAFETY: a class, a window that is never shown and a message loop, all on this thread.
        unsafe {
            let instance = GetModuleHandleW(PCWSTR::null())
                .expect("this program")
                .into();
            let class = WNDCLASSW {
                lpfnWndProc: Some(answer),
                hInstance: instance,
                lpszClassName: w!("sheet-driver-tray-fixture"),
                ..WNDCLASSW::default()
            };
            RegisterClassW(&raw const class);
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                class.lpszClassName,
                w!("tray fixture"),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                None,
            )
            .expect("a window");
            assert!(Shell_NotifyIconW(NIM_ADD, &icon(hwnd)).as_bool());
            println!("pid {}", std::process::id());
            let mut msg = MSG::default();
            while GetMessageW(&raw mut msg, None, 0, 0).as_bool() {
                DispatchMessageW(&raw const msg);
            }
        }
    }
}
