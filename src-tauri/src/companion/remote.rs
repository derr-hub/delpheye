//! What the paired phone sees beyond the load numbers — when the PC was really switched on, the battery and
//! protection — and the few things it may ask for: lock the PC, switch the screen off, put it to sleep, allow
//! or stop game mode. Only a paired phone on the home network reaches this.

use std::collections::HashSet;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::journal::Journal;

/// Seconds awake, from Windows' tick count and the moment of its last wake (both in 100 ns since boot).
/// Without a wake since the boot, the whole time since the boot.
pub fn awake_secs(since_boot_100ns: u128, last_wake_100ns: u64) -> u64 {
    let wake = last_wake_100ns as u128;
    let span = if wake > 0 && wake <= since_boot_100ns { since_boot_100ns - wake } else { since_boot_100ns };
    (span / 10_000_000) as u64
}

/// How long the PC has been switched on: since the last wake from sleep, hibernation or fast startup.
/// Windows' own "uptime" counts from the last full restart, which with fast startup can be a week ago
/// although the laptop was switched on this morning.
pub fn awake() -> u64 {
    use windows::Win32::System::Power::{CallNtPowerInformation, LastWakeTime};
    use windows::Win32::System::SystemInformation::GetTickCount64;
    // SAFETY: plain calls; the output buffer is a u64 that lives through the call, its size passed with it.
    let since_boot = unsafe { GetTickCount64() } as u128 * 10_000;
    let mut wake: u64 = 0;
    let ok = unsafe { CallNtPowerInformation(LastWakeTime, None, 0, Some(&mut wake as *mut u64 as *mut core::ffi::c_void), 8) }.is_ok();
    awake_secs(since_boot, if ok { wake } else { 0 })
}

/// The battery's charge and whether the charger is in; null on a PC without a battery.
pub fn battery() -> Value {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s = SYSTEM_POWER_STATUS::default();
    // SAFETY: fills the struct passed in.
    if unsafe { GetSystemPowerStatus(&mut s) }.is_err() || s.BatteryFlag & 128 != 0 || s.BatteryLifePercent > 100 {
        return Value::Null;
    }
    json!({ "percent": s.BatteryLifePercent, "plugged": s.ACLineStatus == 1, "charging": s.BatteryFlag != 255 && s.BatteryFlag & 8 != 0 })
}

/// Guard records that mean an attack was met (not the "new device" kind of notice).
const HITS: &[&str] = &["autostart", "pause", "restarted", "proxy", "block", "ransom"];

/// The protection in one line: which defenders are switched off, and the attack met in the last 10 minutes.
pub fn protection(app: &AppHandle) -> Value {
    let j = app.state::<Journal>();
    let off: Vec<&str> = [("guard_auto", "guard"), ("shield_ransom", "ransom"), ("shield_usb", "usb"), ("shield_net", "net"), ("shield_persist", "persist"), ("shield_lolbin", "lolbin")]
        .into_iter()
        .filter(|(k, _)| crate::settings::get(&j, k) == "0")
        .map(|(_, n)| n)
        .collect();
    let names = |k: &str| match k { "guard_auto" => "guard", "shield_ransom" => "ransom", "shield_usb" => "usb", "shield_persist" => "persist", "shield_lolbin" => "lolbin", _ => "net" };
    let paused: Vec<Value> = crate::settings::pauses().into_iter().map(|(k, until)| json!({ "name": names(&k), "until": until })).collect();
    let list = j.list(100).unwrap_or_default();
    let undone: HashSet<i64> = list.iter().filter(|e| e.kind == "guard" && e.details["action"] == "undo").filter_map(|e| e.details["of"].as_i64()).collect();
    let now = crate::timeline::now();
    let hit = list.iter().find(|e| e.kind == "guard" && now - e.at < 600 && !undone.contains(&e.id) && e.details["action"].as_str().is_some_and(|a| HITS.contains(&a)));
    json!({
        "off": off,
        "paused": paused,
        "hit": hit.map(|e| json!({ "at": e.at, "action": e.details["action"], "name": e.details["name"], "paused": e.details["paused"] })),
    })
}

/// Lets this process use its shutdown right, which Windows asks for before it puts the PC to sleep.
fn shutdown_right() {
    use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
    use windows::Win32::Security::{AdjustTokenPrivileges, LUID_AND_ATTRIBUTES, LookupPrivilegeValueW, SE_PRIVILEGE_ENABLED, SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    // SAFETY: the token handle is closed after use; the structures live through the calls.
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token).is_err() {
            return;
        }
        let mut luid = LUID::default();
        if LookupPrivilegeValueW(None, SE_SHUTDOWN_NAME, &mut luid).is_ok() {
            let tp = TOKEN_PRIVILEGES { PrivilegeCount: 1, Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }] };
            let _ = AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None);
        }
        let _ = CloseHandle(token);
    }
}

/// Windows' own restart or shutdown, with a minute's notice on the screen (and a way back: "cancel-power").
fn power(args: &[&str]) -> Result<(), &'static str> {
    use std::os::windows::process::CommandExt;
    let windows = crate::system::Dirs::real().ok_or("failed")?.windows;
    let ok = std::process::Command::new(windows.join("System32").join("shutdown.exe")).args(args).creation_flags(0x0800_0000).status().map_err(|_| "failed")?.success();
    if ok { Ok(()) } else { Err("failed") }
}

/// What the phone may ask for. Sleep and the screen go a moment later, so the answer reaches the phone first.
pub fn act(app: &AppHandle, action: &str, on: Option<bool>, body: &Value) -> Result<(), &'static str> {
    match action {
        "restart" => power(&["/r", "/t", "60", "/c", "DelphEye: перезавантаження з телефона за хвилину. / Restart from the phone in a minute."]),
        "shutdown" => power(&["/s", "/t", "60", "/c", "DelphEye: вимкнення з телефона за хвилину. / Shutdown from the phone in a minute."]),
        "cancel-power" => power(&["/a"]),
        "end" => {
            let pid = body["pid"].as_u64().ok_or("bad-request")? as u32;
            let start = body["start"].as_u64().ok_or("bad-request")?;
            let r = tauri::async_runtime::block_on(crate::processes::process_end(app.state::<Journal>(), pid, start, true));
            match r {
                Ok(e) if e.ended > 0 => Ok(()),
                Ok(_) => Err("failed"),
                Err(e) if e == "critical" => Err("critical"),
                Err(e) if e == "own" => Err("own"),
                Err(e) if e == "gone" => Err("gone"),
                Err(_) => Err("failed"),
            }
        }
        "lock" => {
            use windows::Win32::System::Shutdown::LockWorkStation;
            // SAFETY: plain call.
            unsafe { LockWorkStation() }.map_err(|_| "failed")
        }
        "screen-off" => {
            std::thread::spawn(|| {
                use windows::Win32::Foundation::{LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::{HWND_BROADCAST, PostMessageW, SC_MONITORPOWER, WM_SYSCOMMAND};
                std::thread::sleep(Duration::from_millis(600));
                // SAFETY: a posted system command; 2 = the display off.
                let _ = unsafe { PostMessageW(Some(HWND_BROADCAST), WM_SYSCOMMAND, WPARAM(SC_MONITORPOWER as usize), LPARAM(2)) };
            });
            Ok(())
        }
        "sleep" => {
            std::thread::spawn(|| {
                use windows::Win32::System::Power::SetSuspendState;
                std::thread::sleep(Duration::from_millis(1200));
                shutdown_right();
                // SAFETY: plain call: sleep (not hibernate), letting programs object, wake events on.
                let _ = unsafe { SetSuspendState(false, false, false) };
            });
            Ok(())
        }
        "gamemode" => {
            crate::gamemode::switch(app, on.ok_or("bad-request")?);
            Ok(())
        }
        _ => Err("unknown-action"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn awake_counts_from_the_last_wake_not_the_restart() {
        let h = |x: u128| x * 3600 * 10_000_000;
        // Restarted 190 h ago, woke 11 h ago.
        assert_eq!(awake_secs(h(190), h(179) as u64), 11 * 3600);
        // Never slept since the restart.
        assert_eq!(awake_secs(h(5), 0), 5 * 3600);
        // A wake time from the future (a bad read) is ignored.
        assert_eq!(awake_secs(h(5), h(6) as u64), 5 * 3600);
    }
}

#[cfg(test)]
mod live {
    /// Prints what this PC says (run by hand: cargo test --lib live_reading -- --ignored --nocapture).
    #[test]
    #[ignore]
    fn live_reading() {
        let a = super::awake();
        println!("awake {} h {} min; battery {}", a / 3600, a % 3600 / 60, super::battery());
    }
}
