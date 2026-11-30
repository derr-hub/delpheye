//! The nervous system: Windows itself tells DelphEye the moment something changes in the places attacks
//! touch — autostart lists, Winlogon, IFEO, the web proxy, network interfaces (DNS), the hosts file, the
//! startup folders — and the folders holding the anti-ransomware traps. Each notice becomes a signal on one
//! internal bus; the guard wakes on it at once instead of waiting for its next look.
//!
//! Notices can be missed (a key that did not exist yet, a watch Windows dropped), so this is the fast path
//! only: the guard still sweeps everything on its own every few seconds, and if this thread stops beating
//! the guard notices and sweeps more often.

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Storage::FileSystem::{FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification};
use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_NOTIFY, KEY_WOW64_64KEY, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME, RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW};
use windows::Win32::System::Threading::{CreateEventW, WaitForMultipleObjects};
use windows::core::HSTRING;

/// What changed, as broadly as the guard needs to know where to look.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Signal {
    Autostart,
    Proxy,
    Dns,
    Hosts,
    Canary,
}

static TX: OnceLock<Mutex<Sender<Signal>>> = OnceLock::new();
static RX: OnceLock<Mutex<Option<Receiver<Signal>>>> = OnceLock::new();
/// Unix seconds of the watcher's last turn: the guard's proof that the fast path is alive.
pub static BEAT: AtomicI64 = AtomicI64::new(0);
pub static SIGNALS: AtomicU64 = AtomicU64::new(0);
static WATCHES: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn bus() -> &'static Mutex<Sender<Signal>> {
    TX.get_or_init(|| {
        let (tx, rx) = channel();
        let _ = RX.set(Mutex::new(Some(rx)));
        Mutex::new(tx)
    })
}

/// The guard takes the receiving end once.
pub fn take_receiver() -> Option<Receiver<Signal>> {
    let _ = bus();
    RX.get()?.lock().unwrap().take()
}

/// Anyone may raise a signal (the canary check, a test).
pub fn send(s: Signal) {
    SIGNALS.fetch_add(1, Ordering::Relaxed);
    let _ = bus().lock().unwrap().send(s);
}

/// Whether the fast path is beating, and what it watches.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub alive: bool,
    pub watches: Vec<String>,
    pub signals: u64,
}

pub fn status() -> Status {
    Status { alive: now() - BEAT.load(Ordering::Relaxed) < 30, watches: WATCHES.lock().unwrap().clone(), signals: SIGNALS.load(Ordering::Relaxed) }
}

enum Watch {
    Key { hkey: HKEY, subtree: bool },
    Dir,
}

struct Armed {
    handle: HANDLE,
    watch: Watch,
    signal: Signal,
}

fn open_key(root: HKEY, path: &str) -> Option<HKEY> {
    let mut out = HKEY::default();
    // SAFETY: plain call with a path that lives through it and an out pointer we own.
    let ok = unsafe { RegOpenKeyExW(root, &HSTRING::from(path), Some(0), KEY_NOTIFY | KEY_WOW64_64KEY, &mut out) }.is_ok();
    ok.then_some(out)
}

fn arm_key(hkey: HKEY, subtree: bool, event: HANDLE) -> bool {
    // SAFETY: a key and an event we opened; asynchronous, so it returns at once and signals the event later.
    unsafe { RegNotifyChangeKeyValue(hkey, subtree, REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET, Some(event), true) }.is_ok()
}

/// The folders the traps live in, and the startup folders.
pub fn user_folders() -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Some(d) = crate::eye::context::known_desktop() {
        out.push(d);
    }
    if let Some(d) = crate::eye::context::known_documents() {
        out.push(d);
    }
    if let Some(p) = std::env::var_os("USERPROFILE").map(|h| std::path::Path::new(&h).join("Pictures")) {
        if p.is_dir() {
            out.push(p);
        }
    }
    // A cloud client rewrites and locks the files it syncs; traps there fire on every sync, in a loop.
    out.retain(|p| !cloud_synced(p));
    out
}

/// A folder OneDrive, Dropbox, Google Drive and the like keep in sync.
pub fn cloud_synced(p: &std::path::Path) -> bool {
    let s = format!("{}\\", p.to_string_lossy().to_lowercase().trim_end_matches('\\'));
    let roots: Vec<String> = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].iter().filter_map(|k| std::env::var(k).ok()).map(|v| format!("{}\\", v.to_lowercase().trim_end_matches('\\'))).filter(|v| v.len() > 4).collect();
    roots.iter().any(|r| s.starts_with(r.as_str()))
        || ["\\onedrive\\", "\\onedrive - ", "\\dropbox\\", "\\google drive\\", "\\icloud drive\\", "\\iclouddrive\\", "\\mega\\", "\\nextcloud\\", "\\yandex.disk\\", "\\pcloud drive\\"].iter().any(|w| s.contains(w))
}

pub fn start() {
    std::thread::spawn(move || {
        let mut armed: Vec<Armed> = Vec::new();
        let mut names = Vec::new();
        let keys: &[(HKEY, &str, bool, Signal)] = &[
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", false, Signal::Autostart),
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\RunOnce", false, Signal::Autostart),
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Policies", true, Signal::Autostart),
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows NT\CurrentVersion\Windows", false, Signal::Autostart),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", false, Signal::Autostart),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce", false, Signal::Autostart),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon", false, Signal::Autostart),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options", true, Signal::Autostart),
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings", false, Signal::Proxy),
            (HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces", true, Signal::Dns),
        ];
        for &(root, path, subtree, signal) in keys {
            let Some(hkey) = open_key(root, path) else { continue };
            // SAFETY: an auto-reset event owned by this thread for as long as the watch lives.
            let Ok(event) = (unsafe { CreateEventW(None, false, false, None) }) else { continue };
            if arm_key(hkey, subtree, event) {
                armed.push(Armed { handle: event, watch: Watch::Key { hkey, subtree }, signal });
                names.push(format!("{}\\{path}", if root == HKEY_LOCAL_MACHINE { "HKLM" } else { "HKCU" }));
            }
        }
        let mut dirs: Vec<(std::path::PathBuf, Signal)> = Vec::new();
        if let Some(d) = crate::system::Dirs::real() {
            dirs.push((d.windows.join(r"System32\drivers\etc"), Signal::Hosts));
        }
        if let Some(a) = std::env::var_os("APPDATA") {
            dirs.push((std::path::Path::new(&a).join(r"Microsoft\Windows\Start Menu\Programs\Startup"), Signal::Autostart));
        }
        for f in user_folders() {
            dirs.push((f, Signal::Canary));
        }
        for (dir, signal) in dirs {
            // SAFETY: a change-notification handle for a folder; closed with FindCloseChangeNotification.
            let h = unsafe { FindFirstChangeNotificationW(&HSTRING::from(dir.as_os_str()), false, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE) };
            if let Ok(h) = h {
                armed.push(Armed { handle: h, watch: Watch::Dir, signal });
                names.push(dir.display().to_string());
            }
        }
        *WATCHES.lock().unwrap() = names;
        // Windows waits on at most 64 handles at once; there are far fewer here.
        let handles: Vec<HANDLE> = armed.iter().map(|a| a.handle).collect();
        loop {
            BEAT.store(now(), Ordering::Relaxed);
            if handles.is_empty() {
                std::thread::sleep(std::time::Duration::from_secs(5));
                continue;
            }
            // SAFETY: handles we own, alive for the whole loop.
            let r = unsafe { WaitForMultipleObjects(&handles, false, 2000) };
            if r == WAIT_TIMEOUT {
                continue;
            }
            let i = (r.0.wrapping_sub(WAIT_OBJECT_0.0)) as usize;
            let Some(a) = armed.get(i) else {
                std::thread::sleep(std::time::Duration::from_millis(200));
                continue;
            };
            send(a.signal);
            // Re-arm: a registry watch fires once; a folder watch needs its next request.
            match &a.watch {
                Watch::Key { hkey, subtree } => {
                    arm_key(*hkey, *subtree, a.handle);
                }
                // SAFETY: the folder handle is still ours.
                Watch::Dir => unsafe {
                    let _ = FindNextChangeNotification(a.handle);
                },
            }
        }
        #[allow(unreachable_code)]
        for a in armed {
            // SAFETY: closing what was opened above.
            unsafe {
                match a.watch {
                    Watch::Key { hkey, .. } => {
                        let _ = RegCloseKey(hkey);
                        let _ = CloseHandle(a.handle);
                    }
                    Watch::Dir => {
                        let _ = FindCloseChangeNotification(a.handle);
                    }
                }
            }
        }
    });
}
