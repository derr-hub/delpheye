//! The watchdog: malware's first move is often to kill the tools that watch it. A tiny second copy of
//! DelphEye waits for the first one to end; if it ended without closing properly (killed from Task Manager,
//! by a script, by a crash), it starts DelphEye again in the tray and the guard says what happened.
//!
//! A proper exit (Exit in the tray menu, Windows shutting down) leaves a mark first, so the watchdog stays
//! quiet then. It can be switched off.

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DETACHED_PROCESS: u32 = 0x0000_0008;

fn mark(dir: &Path) -> PathBuf {
    dir.join("clean-exit")
}

/// When this process was started as the watchdog, waits for DelphEye and returns true (the caller exits).
pub fn maybe_run() -> bool {
    let args: Vec<String> = std::env::args().collect();
    let Some(i) = args.iter().position(|a| a == "--watchdog") else { return false };
    let (Some(pid), Some(dir)) = (args.get(i + 1).and_then(|p| p.parse::<u32>().ok()), args.get(i + 2)) else { return true };
    let dir = PathBuf::from(dir);
    wait(pid);
    let clean = mark(&dir);
    if clean.exists() {
        let _ = std::fs::remove_file(clean);
        return true;
    }
    // Windows shutting down ends every program at once: give it a moment, and do nothing if it is happening.
    std::thread::sleep(std::time::Duration::from_secs(3));
    // An installer (an update, or a new version run by hand) closes DelphEye on purpose: starting it again
    // would stop the install ("could not close DelphEye"). The same for the uninstaller.
    if installing() || std::env::current_exe().is_ok_and(|e| !e.exists()) {
        return true;
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::process::Command::new(exe).args(["--background", "--restarted"]).creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS).spawn();
    }
    true
}

/// Whether DelphEye's installer or uninstaller is running ("DelphEye_0.8.0_x64-setup.exe", "uninstall.exe").
pub fn installer_name(name: &str) -> bool {
    let n = name.to_lowercase();
    (n.contains("delpheye") && (n.contains("setup") || n.contains("install"))) || n == "uninstall.exe"
}

fn installing() -> bool {
    use sysinfo::{ProcessRefreshKind, RefreshKind, System};
    let Ok(sys) = System::new_with_specifics(RefreshKind::nothing().with_processes(ProcessRefreshKind::nothing())) else { return false };
    sys.processes().values().any(|p| installer_name(&p.name().to_string_lossy()))
}

/// Before an update installs: a proper-exit mark, so the watchdog lets the installer close DelphEye.
#[tauri::command]
pub fn watchdog_stand_down(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(dir) = app.path().app_local_data_dir() {
        clean_exit(&dir);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn knows_its_installers() {
        assert!(super::installer_name("DelphEye_0.8.0_x64-setup.exe"));
        assert!(super::installer_name("uninstall.exe"));
        assert!(!super::installer_name("delpheye.exe"));
        assert!(!super::installer_name("setup.exe"));
    }
}

fn wait(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{INFINITE, OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject};
    // SAFETY: a handle we open, wait on and close.
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(h, INFINITE);
            let _ = CloseHandle(h);
        }
    }
}

/// Always: the watchdog is part of the core, so malware cannot switch DelphEye off by ending it.
pub fn on(_j: &crate::journal::Journal) -> bool {
    true
}

static SPAWNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Starts the watchdog for this run (and clears the mark of the last proper exit). One per run.
pub fn spawn(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::remove_file(mark(dir));
    if SPAWNED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::process::Command::new(exe)
            .args(["--watchdog", &std::process::id().to_string(), &dir.display().to_string()])
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn();
    }
}

/// A proper exit: the watchdog will not start DelphEye again.
pub fn clean_exit(dir: &Path) {
    let _ = std::fs::write(mark(dir), b"1");
}

#[tauri::command]
pub fn security_watchdog(journal: tauri::State<'_, crate::journal::Journal>) -> bool {
    on(&journal)
}

#[tauri::command]
pub fn security_watchdog_set(app: tauri::AppHandle, journal: tauri::State<'_, crate::journal::Journal>, on: bool) -> bool {
    use tauri::Manager;
    crate::watcher::kv_set(&journal, "watchdog_on", if on { "1" } else { "0" });
    if let Ok(dir) = app.path().app_local_data_dir() {
        if on {
            spawn(&dir);
        } else {
            // The running watchdog sees a proper-exit mark and leaves quietly when DelphEye ends.
            clean_exit(&dir);
        }
    }
    on
}
