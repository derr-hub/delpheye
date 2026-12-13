//! Who holds it (1.1): "the folder is in use", "the device is busy, cannot eject" — Windows says that, but not
//! *who*. This finds the programs holding a file, a folder or a whole drive (a USB stick), so the person can
//! close exactly that one.
//!
//! - **A file**: Windows' Restart Manager — the same thing installers use to ask "close these programs first".
//!   Exact, and it names services and Explorer too.
//! - **A folder or a drive**: every program's open files are looked through (as Process Explorer does) for the
//!   ones inside it; a program started from it (a portable app on the stick) counts too.
//!
//! Without administrator rights, programs running as administrator or as services cannot be looked into; the
//! answer says so instead of claiming nobody holds it.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub pid: u32,
    pub name: String,
    /// What it holds there (a few paths), or why it counts ("runs from here").
    pub what: Vec<String>,
    /// "file" (has a file open), "program" (started from there), "service", "explorer" (a window showing it).
    pub via: &'static str,
    /// Windows' own or a service: closing it is not offered.
    pub system: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub path: String,
    pub holders: Vec<Holder>,
    /// Some programs could not be looked into (they run as administrator) — run DelphEye as administrator.
    pub partial: bool,
}

/// Programs that hold `path` (a file, a folder or a drive like "E:\").
pub fn who_holds(path: &str) -> Result<Answer, String> {
    let p = Path::new(path.trim().trim_matches('"'));
    if !p.is_absolute() || path.starts_with(r"\\") {
        return Err("path".into());
    }
    if !p.exists() {
        return Err("missing".into());
    }
    let full = p.to_string_lossy().to_string();
    let mut holders: BTreeMap<u32, Holder> = BTreeMap::new();
    let mut partial = false;
    if p.is_file() {
        for (pid, name, service) in restart_manager(&[full.clone()])? {
            let explorer = name.eq_ignore_ascii_case("explorer.exe") || name.eq_ignore_ascii_case("Windows Explorer");
            holders.insert(pid, Holder { pid, name, what: vec![full.clone()], via: if service { "service" } else if explorer { "explorer" } else { "file" }, system: service });
        }
    } else {
        let prefix = with_slash(&full.to_lowercase());
        let (found, denied) = open_files_under(&prefix);
        partial = denied;
        for (pid, files) in found {
            let name = process_name(pid);
            let explorer = name.eq_ignore_ascii_case("explorer.exe");
            holders.insert(pid, Holder { pid, system: is_system(&name, pid), via: if explorer { "explorer" } else { "file" }, name, what: files.into_iter().take(5).collect() });
        }
        // Programs started from there (their program file is inside).
        for (pid, name, exe) in started_from(&prefix) {
            holders.entry(pid).or_insert_with(|| Holder { pid, system: false, via: "program", name, what: vec![exe] });
        }
    }
    let mut list: Vec<Holder> = holders.into_values().filter(|h| h.pid != std::process::id()).collect();
    list.sort_by_key(|h| (h.system, h.via == "explorer", h.name.to_lowercase()));
    Ok(Answer { path: full, holders: list, partial })
}

fn with_slash(p: &str) -> String {
    if p.ends_with('\\') { p.to_string() } else { format!("{p}\\") }
}

fn is_system(name: &str, pid: u32) -> bool {
    pid <= 4 || ["system", "svchost.exe", "csrss.exe", "lsass.exe", "services.exe", "wininit.exe", "smss.exe", "searchindexer.exe", "msmpeng.exe", "searchprotocolhost.exe"].contains(&name.to_lowercase().as_str())
}

fn process_name(pid: u32) -> String {
    crate::processes::peek(|s| s.iter().find(|x| x.pid == pid).map(|x| x.name.clone())).unwrap_or_else(|| format!("PID {pid}"))
}

/// Restart Manager: who has these files open — (pid, name, is a service).
fn restart_manager(files: &[String]) -> Result<Vec<(u32, String, bool)>, String> {
    use windows::Win32::Foundation::{ERROR_MORE_DATA, WIN32_ERROR};
    use windows::Win32::System::RestartManager::{CCH_RM_SESSION_KEY, RM_PROCESS_INFO, RmEndSession, RmGetList, RmRegisterResources, RmService, RmStartSession};
    use windows::core::{PCWSTR, PWSTR};
    let mut session = 0u32;
    let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
    // SAFETY: plain calls with buffers that live through them; the session is always ended.
    unsafe {
        let r = RmStartSession(&mut session, None, PWSTR(key.as_mut_ptr()));
        if r != WIN32_ERROR(0) {
            return Err(format!("rm {}", r.0));
        }
        let wide: Vec<Vec<u16>> = files.iter().map(|f| f.encode_utf16().chain(std::iter::once(0)).collect()).collect();
        let ptrs: Vec<PCWSTR> = wide.iter().map(|w| PCWSTR(w.as_ptr())).collect();
        let mut out = Vec::new();
        if RmRegisterResources(session, Some(&ptrs), None, None) == WIN32_ERROR(0) {
            let mut needed = 0u32;
            let mut reason = 0u32;
            let mut infos: Vec<RM_PROCESS_INFO> = vec![RM_PROCESS_INFO::default(); 64];
            let mut count = infos.len() as u32;
            let mut r = RmGetList(session, &mut needed, &mut count, Some(infos.as_mut_ptr()), &mut reason);
            if r == ERROR_MORE_DATA {
                infos = vec![RM_PROCESS_INFO::default(); needed as usize + 8];
                count = infos.len() as u32;
                r = RmGetList(session, &mut needed, &mut count, Some(infos.as_mut_ptr()), &mut reason);
            }
            if r == WIN32_ERROR(0) {
                for i in &infos[..count as usize] {
                    let name = String::from_utf16_lossy(&i.strAppName).trim_end_matches('\0').to_string();
                    out.push((i.Process.dwProcessId, name, i.ApplicationType == RmService));
                }
            }
        }
        let _ = RmEndSession(session);
        Ok(out)
    }
}

#[repr(C)]
struct HandleEntry {
    object: usize,
    pid: usize,
    handle: usize,
    access: u32,
    creator_back_trace_index: u16,
    object_type_index: u16,
    attributes: u32,
    reserved: u32,
}

thread_local! {
    static MARKER: std::cell::RefCell<Option<(u8, usize)>> = const { std::cell::RefCell::new(None) };
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQuerySystemInformation(class: u32, info: *mut core::ffi::c_void, len: u32, ret: *mut u32) -> i32;
}

/// Every program's open files inside `prefix` (lower case, ending in "\"): pid → paths. The second value says
/// whether some programs could not be looked into.
fn open_files_under(prefix: &str) -> (BTreeMap<u32, Vec<String>>, bool) {
    use windows::Win32::Foundation::{CloseHandle, DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE};
    use windows::Win32::Storage::FileSystem::{FILE_NAME_NORMALIZED, FILE_TYPE_DISK, GetFileType, GetFinalPathNameByHandleW};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcess, PROCESS_DUP_HANDLE};
    const SYSTEM_EXTENDED_HANDLE_INFORMATION: u32 = 64;
    let mut found: BTreeMap<u32, Vec<String>> = BTreeMap::new();
    let mut denied = false;
    // A file of our own, open while the list is taken (see `file_type` below).
    let marker = std::fs::File::open(std::env::current_exe().unwrap_or_default()).ok();
    MARKER.with(|m| *m.borrow_mut() = marker.as_ref().map(|f| (0u8, { use std::os::windows::io::AsRawHandle; f.as_raw_handle() as usize })));
    // The list of every open handle in the system (it grows while asked: try a larger buffer).
    let mut buf: Vec<u8> = vec![0; 4 << 20];
    let mut ok = false;
    for _ in 0..6 {
        let mut ret = 0u32;
        // SAFETY: the buffer is as large as said.
        let st = unsafe { NtQuerySystemInformation(SYSTEM_EXTENDED_HANDLE_INFORMATION, buf.as_mut_ptr().cast(), buf.len() as u32, &mut ret) };
        if st == 0 {
            ok = true;
            break;
        }
        buf = vec![0; (ret as usize).max(buf.len() * 2)];
    }
    if !ok || buf.len() < 16 {
        return (found, true);
    }
    let count = usize::from_ne_bytes(buf[..8].try_into().unwrap_or_default());
    let size = std::mem::size_of::<HandleEntry>();
    let base = 16;
    let me = std::process::id();
    // Which handle type is "file": the type of a file this process opened itself (kept open while the list is
    // taken). Only those handles are looked into — fast, and nothing that could block a name query.
    let entry = |i: usize| -> Option<&HandleEntry> {
        let at = base + i * size;
        // SAFETY: inside the buffer.
        (at + size <= buf.len()).then(|| unsafe { &*(buf.as_ptr().add(at) as *const HandleEntry) })
    };
    let file_type = MARKER.with(|m| m.borrow().as_ref().map(|(_, h)| *h)).and_then(|h| (0..count).filter_map(entry).find(|e| e.pid as u32 == me && e.handle == h).map(|e| e.object_type_index));
    let mut procs: BTreeMap<u32, Option<HANDLE>> = BTreeMap::new();
    // SAFETY: the entries are read inside the buffer; handles opened here are closed at the end.
    unsafe {
        let current = GetCurrentProcess();
        for i in 0..count {
            let at = base + i * size;
            if at + size > buf.len() {
                break;
            }
            let e = &*(buf.as_ptr().add(at) as *const HandleEntry);
            let pid = e.pid as u32;
            if pid == me || pid <= 4 || file_type.is_some_and(|t| t != e.object_type_index) {
                continue;
            }
            // Access 0x0012019f/0x001a019f with a pipe could block a name query: only disk files are asked.
            let proc = *procs.entry(pid).or_insert_with(|| match OpenProcess(PROCESS_DUP_HANDLE, false, pid) {
                Ok(h) => Some(h),
                Err(_) => {
                    denied = true;
                    None
                }
            });
            let Some(proc) = proc else { continue };
            let mut dup = HANDLE::default();
            if DuplicateHandle(proc, HANDLE(e.handle as *mut _), current, &mut dup, 0, false, DUPLICATE_SAME_ACCESS).is_err() {
                continue;
            }
            if GetFileType(dup) == FILE_TYPE_DISK {
                let mut name = [0u16; 1024];
                let n = GetFinalPathNameByHandleW(dup, &mut name, FILE_NAME_NORMALIZED) as usize;
                if n > 0 && n < name.len() {
                    let path = String::from_utf16_lossy(&name[..n]);
                    let path = path.strip_prefix(r"\\?\").unwrap_or(&path).to_string();
                    let low = path.to_lowercase();
                    if low.starts_with(prefix) || with_slash(&low) == prefix {
                        let list = found.entry(pid).or_default();
                        if !list.contains(&path) {
                            list.push(path);
                        }
                    }
                }
            }
            let _ = CloseHandle(dup);
        }
        for h in procs.into_values().flatten() {
            let _ = CloseHandle(h);
        }
    }
    MARKER.with(|m| *m.borrow_mut() = None);
    drop(marker);
    (found, denied)
}

/// Programs whose program file is inside `prefix`.
fn started_from(prefix: &str) -> Vec<(u32, String, String)> {
    let Ok(mut sys) = sysinfo::System::new() else { return Vec::new() };
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always));
    sys.processes()
        .iter()
        .filter_map(|(pid, p)| {
            let exe = p.exe()?.display().to_string();
            exe.to_lowercase().starts_with(prefix).then(|| (pid.as_u32(), p.name().to_string_lossy().into_owned(), exe))
        })
        .collect()
}

/// Asks a program to close (its windows get "close"), as if the person closed them; it can still ask to save.
/// `force` ends it at once (unsaved work is lost).
pub fn close(pid: u32, force: bool) -> Result<bool, String> {
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE};
    let name = process_name(pid);
    if pid == std::process::id() || is_system(&name, pid) || name.eq_ignore_ascii_case("explorer.exe") {
        return Err("not-this-one".into());
    }
    // SAFETY: plain window and process calls; the process handle is closed.
    unsafe {
        if force {
            let h = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(|e| e.to_string())?;
            let r = TerminateProcess(h, 1).is_ok();
            let _ = CloseHandle(h);
            return Ok(r);
        }
        unsafe extern "system" fn each(w: HWND, l: LPARAM) -> windows::core::BOOL {
            let mut pid = 0u32;
            // SAFETY: a window handle from EnumWindows.
            unsafe {
                GetWindowThreadProcessId(w, Some(&mut pid));
                if pid == l.0 as u32 && IsWindowVisible(w).as_bool() {
                    let _ = PostMessageW(Some(w), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
            true.into()
        }
        let _ = EnumWindows(Some(each), LPARAM(pid as isize));
    }
    // Give it a moment to close.
    for _ in 0..20 {
        std::thread::sleep(std::time::Duration::from_millis(250));
        if !alive(pid) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether a process is still running.
fn alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: the handle is closed.
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut code = 0u32;
        let running = GetExitCodeProcess(h, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
        let _ = CloseHandle(h);
        running
    }
}

/// "Who holds it? (DelphEye)" in Explorer's right-click menu, for files, folders and drives (USB sticks).
/// Only for this user (no administrator rights); the uninstaller takes it away. On Windows 11 it shows under
/// "Show more options".
pub fn register_menu(uk: bool) {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let Ok(exe) = std::env::current_exe() else { return };
    // A test build never puts itself into Explorer.
    if cfg!(debug_assertions) {
        return;
    }
    let exe = exe.display().to_string();
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for base in [r"Software\Classes\*\shell\DelphEyeWhoHolds", r"Software\Classes\Directory\shell\DelphEyeWhoHolds", r"Software\Classes\Drive\shell\DelphEyeWhoHolds"] {
        if let Ok((k, _)) = hkcu.create_subkey(base) {
            let _ = k.set_value("", &(if uk { "Хто це тримає? (DelphEye)" } else { "Who is holding this? (DelphEye)" }).to_string());
            let _ = k.set_value("Icon", &format!("\"{exe}\",0"));
            if let Ok((c, _)) = k.create_subkey("command") {
                let _ = c.set_value("", &format!("\"{exe}\" --who-holds \"%1\""));
            }
        }
    }
}

static PENDING: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// DelphEye was asked from Explorer's menu ("--who-holds <path>"): kept until the window asks for it.
pub fn asked(app: &tauri::AppHandle, args: &[String]) {
    use tauri::Emitter;
    if let Some(i) = args.iter().position(|a| a == "--who-holds") {
        if let Some(p) = args.get(i + 1) {
            *PENDING.lock().unwrap() = Some(p.clone());
            let _ = app.emit("who-holds", p.clone());
        }
    }
}

/// The path asked from Explorer, once.
#[tauri::command]
pub fn locks_pending() -> Option<String> {
    PENDING.lock().unwrap().take()
}

#[tauri::command]
pub async fn locks_who(path: String) -> Result<Answer, String> {
    tauri::async_runtime::spawn_blocking(move || who_holds(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn locks_close(pid: u32, force: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || close(pid, force)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_program_holding_a_file_is_found() {
        let dir = std::env::temp_dir().join(format!("delpheye-locks-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("held.txt");
        std::fs::write(&f, "x").unwrap();
        // PowerShell opens the file and keeps it open for a few seconds.
        let script = format!("$f=[IO.File]::Open('{}','Open','Read','None'); Start-Sleep -Seconds 6; $f.Close()", f.display());
        let mut child = std::process::Command::new("powershell.exe").args(["-NoProfile", "-Command", &script]).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(3));
        let by_file = who_holds(&f.display().to_string()).unwrap();
        let by_folder = who_holds(&dir.display().to_string()).unwrap();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(by_file.holders.iter().any(|h| h.pid == child.id()), "file: {:?}", by_file.holders);
        assert!(by_folder.holders.iter().any(|h| h.pid == child.id() && h.what.iter().any(|w| w.ends_with("held.txt"))), "folder: {:?}", by_folder.holders);
    }
}
