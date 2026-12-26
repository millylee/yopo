//! Only the long-lived Windows daemon owns a notification icon. All HWND
//! operations run on its UI thread, never on Native Messaging's stdin thread.
use crate::App;
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    ptr::{null, null_mut},
    sync::{Arc, Weak, mpsc},
    thread,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    System::LibraryLoader::GetModuleHandleW,
    UI::{Shell::*, WindowsAndMessaging::*},
};

const EVENT: u32 = WM_APP + 81;
const OPEN: usize = 1;
const TOGGLE: usize = 2;
const EXIT: usize = 3;
const SETTINGS: usize = 4;

thread_local! {
    static APP: RefCell<Weak<App>> = const { RefCell::new(Weak::new()) };
    static RESTART: Cell<u32> = const { Cell::new(0) };
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn notify(hwnd: HWND, action: u32) -> bool {
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
        uCallbackMessage: EVENT,
        ..Default::default()
    };
    let mut tip = [0u16; 128];
    let label = wide(concat!("Yopo  ", env!("CARGO_PKG_VERSION")));
    tip[..label.len()].copy_from_slice(&label);
    data.szTip = tip;
    // SAFETY: ID 1 is the executable's shared icon. The shell copies the
    // initialized NOTIFYICONDATAW synchronously, before this stack frame exits.
    unsafe {
        data.hIcon = LoadIconW(GetModuleHandleW(null()), std::ptr::without_provenance(1));
        Shell_NotifyIconW(action, &data) != 0
    }
}

fn show(app: &App, settings: bool) {
    let suffix = if settings { "/#sync" } else { "/" };
    let _ = std::process::Command::new("explorer.exe")
        .arg(format!("{}{suffix}", app.session.url()))
        .spawn();
}

fn menu(hwnd: HWND, app: &App) {
    let Ok((locale, paused)) = app.preferences() else {
        return;
    };
    let label = |cn, tw, en| locale.label(cn, tw, en);
    // SAFETY: All handles belong to this thread. No SQLite lock is held
    // while displaying the menu. TrackPopupMenu returns before DestroyMenu.
    let command = unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        let mut point = POINT::default();
        GetCursorPos(&mut point);
        for (id, text) in [
            (OPEN, label("打开导航页", "開啟導覽頁", "Open Yopo")),
            (SETTINGS, label("同步设置", "同步設定", "Sync settings")),
            (
                TOGGLE,
                if paused {
                    label("继续云端同步", "繼續雲端同步", "Resume cloud sync")
                } else {
                    label("暂停云端同步", "暫停雲端同步", "Pause cloud sync")
                },
            ),
            (EXIT, label("退出 Yopo", "結束 Yopo", "Quit Yopo")),
        ] {
            if id == EXIT {
                AppendMenuW(menu, MF_SEPARATOR, 0, null());
            }
            let flags = MF_STRING;
            AppendMenuW(menu, flags, id, wide(text).as_ptr());
        }
        SetForegroundWindow(hwnd);
        let command = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            hwnd,
            null(),
        );
        PostMessageW(hwnd, WM_NULL, 0, 0);
        DestroyMenu(menu);
        command as usize
    };
    match command {
        OPEN | SETTINGS => show(app, command == SETTINGS),
        TOGGLE => {
            if let Err(e) = app.update_preferences(&json!({"syncPaused":!paused})) {
                eprintln!("Yopo: {e}")
            }
        }
        EXIT => app.stop.notify_one(),
        _ => {}
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        EVENT => {
            let app = APP.with(|p| p.borrow().upgrade());
            if let Some(app) = app {
                match l as u32 {
                    WM_LBUTTONUP => show(&app, false),
                    WM_RBUTTONUP | WM_CONTEXTMENU => menu(hwnd, &app),
                    _ => {}
                }
            }
        }
        WM_DESTROY => {
            notify(hwnd, NIM_DELETE);
            // SAFETY: WM_DESTROY runs in the icon's own message thread.
            unsafe { PostQuitMessage(0) };
        }
        _ if msg != 0 && RESTART.with(|id| id.get() == msg) => {
            notify(hwnd, NIM_ADD);
        }
        // SAFETY: Preserve default handling for WM_CLOSE and all other messages.
        _ => return unsafe { DefWindowProcW(hwnd, msg, w, l) },
    }
    0
}

pub struct Tray {
    hwnd: usize,
    thread: Option<thread::JoinHandle<()>>,
}
impl Drop for Tray {
    fn drop(&mut self) {
        // SAFETY: The handle is used only to request shutdown. Cancel an
        // open context menu so shutdown cannot wait on the user.
        unsafe {
            PostMessageW(self.hwnd as HWND, WM_CANCELMODE, 0, 0);
            PostMessageW(self.hwnd as HWND, WM_CLOSE, 0, 0);
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

pub fn start(app: &Arc<App>) -> Option<Tray> {
    if !enabled() {
        return None;
    }
    let weak = Arc::downgrade(app);
    let (tx, rx) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("yopo-tray".into())
        .spawn(move || {
            APP.with(|a| *a.borrow_mut() = weak);
            let class = wide("YopoNotificationWindow");
            // SAFETY: This hidden top-level window exists only for shell
            // notifications and TaskbarCreated broadcasts after Explorer restarts.
            unsafe {
                let instance = GetModuleHandleW(null());
                let wc = WNDCLASSW {
                    hInstance: instance,
                    lpfnWndProc: Some(window_proc),
                    lpszClassName: class.as_ptr(),
                    ..Default::default()
                };
                if RegisterClassW(&wc) == 0 {
                    return;
                }
                RESTART.with(|id| id.set(RegisterWindowMessageW(wide("TaskbarCreated").as_ptr())));
                let hwnd = CreateWindowExW(
                    0,
                    class.as_ptr(),
                    class.as_ptr(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    null_mut(),
                    null_mut(),
                    instance,
                    null(),
                );
                if hwnd.is_null() {
                    return;
                }
                if !notify(hwnd, NIM_ADD) {
                    eprintln!("Yopo tray unavailable");
                }
                if tx.send(hwnd as usize).is_err() {
                    DestroyWindow(hwnd);
                    return;
                }
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        })
        .ok()?;
    let hwnd = rx.recv_timeout(std::time::Duration::from_secs(3)).ok()?;
    Some(Tray {
        hwnd,
        thread: Some(thread),
    })
}

fn enabled() -> bool {
    match std::env::var("YOPO_TRAY").as_deref() {
        Ok("1") => true,
        Ok("0") => false,
        _ => std::env::var_os("YOPO_DATA_DIR").is_none(),
    }
}
