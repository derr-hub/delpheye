//! "Always as administrator": DelphEye starts with administrator rights without asking every time.
//!
//! Windows asks (UAC) each time a program wants those rights — except for a task in Task Scheduler that was
//! created, once, with "run with highest privileges". So switching this on creates such a task (Windows asks
//! one last time), and from then on a DelphEye started the ordinary way (its shortcut, autostart) hands over
//! to the task at once and closes: the copy the task starts is already an administrator. Switching it off
//! deletes the task. The task belongs to this DelphEye's own file (its name carries a hash of the path), so a
//! second copy elsewhere never hands over to the wrong program.
//!
//! The hand-over keeps what the start asked for (`--background` from autostart): the first copy writes it,
//! with its own process id, to a small note; the elevated copy reads the note and waits for the first to end.

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;
use serde_json::json;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// The argument the task starts DelphEye with.
pub const TASK_ARG: &str = "--elevated-task";

/// The task's name in Task Scheduler, in DelphEye's own folder: one per DelphEye file.
fn task_name() -> String {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_lowercase()).unwrap_or_default();
    // FNV-1a: short and stable across versions (the standard hasher is not).
    let mut h: u32 = 0x811c_9dc5;
    for b in exe.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!(r"\DelphEye\Run as administrator {h:08x}")
}

fn schtasks(args: &[&str]) -> bool {
    Command::new("schtasks.exe").args(args).creation_flags(CREATE_NO_WINDOW).output().map(|o| o.status.success()).unwrap_or(false)
}

/// Whether the task is there (the switch is on).
pub fn always() -> bool {
    schtasks(&["/query", "/tn", &task_name()])
}

fn note() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("DelphEye").join("handoff.json"))
}

/// Arguments the copy that handed over was started with (autostart's `--background`).
static HANDED: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();

/// The arguments this start was given: its own, or the ones handed over by the start it replaced (an
/// "always as administrator" relaunch).
pub fn start_args() -> Vec<String> {
    HANDED.get().cloned().unwrap_or_else(|| std::env::args().collect())
}

/// Whether DelphEye was asked to start hidden in the tray — by its own arguments, or the first copy's.
pub fn background() -> bool {
    std::env::args().any(|a| a == "--background") || HANDED.get().is_some_and(|a| a.iter().any(|x| x == "--background"))
}

/// At the very start. Not an administrator, but the task is there: hand over to it and say so (this copy then
/// ends). Started by the task: wait for the copy that handed over to end, and take on its arguments.
pub fn maybe_hand_off() -> bool {
    if std::env::args().any(|a| a == TASK_ARG) {
        if let Some(path) = note() {
            if let Some(v) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) {
                let _ = std::fs::remove_file(&path);
                if let Some(pid) = v["pid"].as_u64() {
                    crate::system::wait_for_exit(pid as u32, 8000);
                }
                let args = v["args"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
                let _ = HANDED.set(args);
            }
        }
        return false;
    }
    // A copy started for a purpose of its own (the elevated relaunch, an update's restart) goes on as it is.
    if crate::system::is_elevated() || std::env::args().any(|a| a.starts_with("--after=")) || !always() {
        return false;
    }
    let Some(path) = note() else { return false };
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    let args: Vec<String> = std::env::args().skip(1).collect();
    if std::fs::write(&path, json!({ "pid": std::process::id(), "args": args }).to_string()).is_err() {
        return false;
    }
    if schtasks(&["/run", "/tn", &task_name()]) {
        crate::errlog::write("admin", "handed over to the administrator task");
        return true;
    }
    let _ = std::fs::remove_file(&path);
    false
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The task, as Task Scheduler's XML: this user, highest privileges, no time limit, also on battery.
fn task_xml(exe: &str, user: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts DelphEye with administrator rights without asking each time. Switched on in DelphEye (the Administrator button in its side panel); switching it off there removes this task.</Description>
  </RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>"{exe}"</Command>
      <Arguments>{TASK_ARG}</Arguments>
    </Exec>
  </Actions>
</Task>
"#,
        exe = xml_escape(exe),
        user = xml_escape(user),
    )
}

/// Runs schtasks with administrator rights: directly if DelphEye has them, else through one UAC prompt.
/// Waits for it to finish. Fails with "declined" when the prompt is dismissed.
fn schtasks_elevated(args: &str) -> Result<(), String> {
    if crate::system::is_elevated() {
        let ok = Command::new("schtasks.exe").raw_arg(args).creation_flags(CREATE_NO_WINDOW).status().map(|s| s.success()).unwrap_or(false);
        return if ok { Ok(()) } else { Err("schtasks-failed".into()) };
    }
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::WaitForSingleObject;
    use windows::Win32::UI::Shell::{SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    use windows::core::{HSTRING, PCWSTR, w};
    let params = HSTRING::from(args);
    let file = w!("schtasks.exe");
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: file,
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: every string lives through the call; the process handle is closed below.
    unsafe {
        ShellExecuteExW(&mut info).map_err(|_| "declined".to_string())?;
        if !info.hProcess.is_invalid() {
            WaitForSingleObject(info.hProcess, 30_000);
            let _ = CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminStatus {
    pub elevated: bool,
    /// The task is there: DelphEye always starts as administrator, without asking.
    pub always: bool,
}

#[tauri::command]
pub fn admin_status() -> AdminStatus {
    AdminStatus { elevated: crate::system::is_elevated(), always: always() }
}

/// Switches "always as administrator" on (creates the task) or off (deletes it). Windows asks once.
#[tauri::command]
pub async fn admin_always_set(on: bool) -> Result<AdminStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = task_name();
        if on {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let user = format!("{}\\{}", std::env::var("USERDOMAIN").unwrap_or_default(), std::env::var("USERNAME").unwrap_or_default());
            let xml = task_xml(&exe.to_string_lossy(), &user);
            // Task Scheduler reads its XML as UTF-16 with a byte-order mark.
            let mut bytes = vec![0xFF, 0xFE];
            bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
            let file = std::env::temp_dir().join("delpheye-admin-task.xml");
            std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
            let r = schtasks_elevated(&format!("/create /tn \"{name}\" /xml \"{}\" /f", file.display()));
            let _ = std::fs::remove_file(&file);
            r?;
        } else {
            schtasks_elevated(&format!("/delete /tn \"{name}\" /f"))?;
        }
        let now = always();
        crate::errlog::write("admin", &format!("always as administrator: {now}"));
        if now != on {
            return Err("schtasks-failed".into());
        }
        Ok(admin_status())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_task_is_one_per_file_and_asks_for_highest_rights() {
        let n = task_name();
        assert!(n.starts_with(r"\DelphEye\Run as administrator ") && n.len() == r"\DelphEye\Run as administrator ".len() + 8, "{n}");
        assert_eq!(n, task_name(), "stable");
        let x = task_xml(r"C:\Games\Delph & Eye\delpheye.exe", r"PC\user");
        assert!(x.contains("<RunLevel>HighestAvailable</RunLevel>") && x.contains("&amp;") && x.contains(TASK_ARG));
    }
}
