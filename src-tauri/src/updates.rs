//! Program updates through winget, Windows' own package manager: which installed programs have
//! a newer version, and installing it — one, or all in turn.
//!
//! winget prints tables, not data. They are read by the column positions the header line gives,
//! which works whatever language the headers are in.

use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub name: String,
    pub id: String,
    pub version: String,
    pub available: String,
    pub source: String,
    /// winget lists it, but will only upgrade it when asked for by name (pinned or similar).
    pub explicit: bool,
    /// Kept up to date by its own launcher or updater; winget only gets in the way (Epic Online Services
    /// even asks "are you sure?" while winget removes the old version).
    pub own_updater: bool,
}

const OWN_UPDATER: &[&str] = &["EpicGames.EpicOnlineServices", "EpicGames.EpicGamesLauncher", "Valve.Steam", "GOG.Galaxy", "Microsoft.OneDrive", "Microsoft.Edge", "Google.Chrome", "Discord.Discord", "Microsoft.Teams", "ElectronicArts.EADesktop", "Ubisoft.Connect", "Blizzard.BattleNet", "Wargaming.GameCenter", "RiotGames.RiotClient"];

/// Reads every table winget printed. Rows end at the first empty line after a table.
pub fn parse(output: &str) -> Vec<Package> {
    let lines: Vec<&str> = output.lines().map(|l| l.trim_end_matches('\r')).collect();
    let mut out = Vec::new();
    let mut tables = 0;
    let mut i = 0;
    while i < lines.len() {
        // A table is a header line followed by a line of dashes.
        let is_rule = |l: &str| l.len() > 10 && l.chars().all(|c| c == '-');
        if i + 1 < lines.len() && is_rule(lines[i + 1].trim()) && !lines[i].trim().is_empty() {
            let header: Vec<char> = lines[i].chars().collect();
            // A column starts where a non-space follows a space (or the line starts).
            let starts: Vec<usize> = (0..header.len()).filter(|&k| header[k] != ' ' && (k == 0 || header[k - 1] == ' ')).collect();
            tables += 1;
            let mut j = i + 2;
            while j < lines.len() && !lines[j].trim().is_empty() {
                let row: Vec<char> = lines[j].chars().collect();
                let cell = |n: usize| -> String {
                    let from = starts.get(n).copied().unwrap_or(row.len()).min(row.len());
                    let to = starts.get(n + 1).copied().unwrap_or(row.len()).min(row.len());
                    row[from..to].iter().collect::<String>().trim().to_string()
                };
                if starts.len() >= 4 {
                    let pkg = Package {
                        name: cell(0),
                        id: cell(1),
                        version: cell(2),
                        available: cell(3),
                        source: if starts.len() >= 5 { cell(4) } else { String::new() },
                        explicit: tables > 1,
                        own_updater: false,
                    };
                    // Summary lines ("12 upgrades available.") have no id-shaped second column.
                    if !pkg.id.is_empty() && !pkg.id.contains(' ') && !pkg.available.is_empty() {
                        let own_updater = OWN_UPDATER.iter().any(|o| o.eq_ignore_ascii_case(&pkg.id));
                        out.push(Package { own_updater, ..pkg });
                    }
                }
                j += 1;
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

fn winget(args: &[&str]) -> Result<(i32, String), String> {
    let output = Command::new("winget")
        .args(args)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "no-winget".to_string() } else { e.to_string() })?;
    Ok((output.status.code().unwrap_or(-1), String::from_utf8_lossy(&output.stdout).into_owned()))
}

#[derive(Default)]
pub struct UpdatesState {
    running: AtomicBool,
    cancel: AtomicBool,
    last: Mutex<Vec<Package>>,
}

/// Every installed program winget knows a newer version of. Errors: "no-winget".
#[tauri::command]
pub async fn updates_list(state: State<'_, UpdatesState>) -> Result<Vec<Package>, String> {
    let (_, text) = tauri::async_runtime::spawn_blocking(|| winget(&["upgrade", "--include-unknown", "--accept-source-agreements", "--disable-interactivity"]))
        .await
        .map_err(|e| e.to_string())??;
    let list = parse(&text);
    *state.last.lock().unwrap() = list.clone();
    Ok(list)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub id: String,
    pub ok: bool,
    /// winget's exit code, for the ones that failed.
    pub code: i32,
}

/// What a winget exit code means, for the UI.
pub fn reason(code: i32) -> &'static str {
    match code as u32 {
        0 => "ok",
        0x8A15_002B => "nothing-new",
        0x8A15_0011 | 0x8A15_0010 => "not-found",
        0x8A15_0101 | 0x8A15_0102 => "in-use",
        0x8A15_0103 | 0x8A15_0107 => "reboot",
        0x8A15_0104 | 0x8A15_0105 => "no-space",
        0x8A15_0109 => "cancelled",
        0x8A15_0061 | 0x8A15_0056 => "different-installer",
        0x8A15_0019 | 0x8A15_0007 => "admin-declined",
        // The old machine-wide version could not be removed: there were no administrator rights.
        0x8A15_0030 => "needs-admin",
        // The runner ended an installer that waited too long (usually on a window of its own).
        0xFFFF_FFFE => "timeout",
        0x8A15_0068 | 0x8A15_0069 => "network",
        _ => "failed",
    }
}

/// Installs the newer version of each id, reporting `updates:progress` before and after each.
///
/// The whole queue goes to one runner with administrator rights: through the "DelphEye\Updates" task
/// when the person allowed it once (no prompt at all), or with one Windows prompt for the whole queue.
/// Without those rights, installers that remove an old machine-wide version fail quietly (winget's
/// 0x8A150030), which is why updates used to "not work" for some programs.
#[tauri::command]
pub async fn updates_install(app: AppHandle, state: State<'_, UpdatesState>, ids: Vec<String>) -> Result<Vec<Outcome>, String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    // Only ids from the last listing: never pass anything else to winget.
    let last = state.last.lock().unwrap().clone();
    let queue: Vec<Package> = ids.iter().filter_map(|id| last.iter().find(|p| &p.id == id).cloned()).collect();
    let app2 = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let st = app2.state::<UpdatesState>();
        run_queue(&app2, queue, &st.cancel)
    })
    .await
    .map_err(|e| e.to_string());
    state.running.store(false, Ordering::SeqCst);
    result?
}

/// Stops after the program being updated now.
#[tauri::command]
pub fn updates_cancel(state: State<'_, UpdatesState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

// ───────────────────────── one runner for the whole queue ─────────────────────────

const RUNNER: &str = include_str!("updates_runner.ps1");
const TASK: &str = r"\DelphEye\Updates";

/// Big installs go last, so the quick ones are done while they download.
fn heavy(id: &str) -> bool {
    let id = id.to_lowercase();
    ["visualstudio", "postgresql", "virtualbox", "androidstudio", "unity", "unreal", "docker", "matlab", "office"].iter().any(|w| id.contains(w))
}

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("updates");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// The runner's home once allowed: under Program Files, which only administrators can change, so the
/// task never runs anything a program without rights could have written.
fn task_dir() -> std::path::PathBuf {
    let pf = std::env::var("ProgramW6432").or_else(|_| std::env::var("ProgramFiles")).unwrap_or_else(|_| r"C:\Program Files".into());
    std::path::Path::new(&pf).join("DelphEye Updater")
}

fn system32(file: &str) -> std::path::PathBuf {
    crate::system::Dirs::real().map(|d| d.windows).unwrap_or_else(|| r"C:\Windows".into()).join("System32").join(file)
}

fn powershell() -> std::path::PathBuf {
    system32(r"WindowsPowerShell\v1.0\powershell.exe")
}

/// The task exists and its runner is in place.
fn task_ready() -> bool {
    task_dir().join("update.ps1").is_file()
        && Command::new(system32("schtasks.exe")).args(["/query", "/tn", TASK]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW).status().is_ok_and(|s| s.success())
}

/// A started process we wait for: one we spawned, or one Windows started with administrator rights.
enum Runner {
    Child(std::process::Child),
    Elevated(windows::Win32::Foundation::HANDLE),
    Task,
}

impl Runner {
    fn finished(&mut self) -> bool {
        match self {
            Runner::Child(c) => c.try_wait().ok().flatten().is_some(),
            // SAFETY: the handle came from ShellExecuteExW and stays open until drop.
            Runner::Elevated(h) => unsafe { windows::Win32::System::Threading::WaitForSingleObject(*h, 0) == windows::Win32::Foundation::WAIT_OBJECT_0 },
            Runner::Task => false,
        }
    }
}

impl Drop for Runner {
    fn drop(&mut self) {
        if let Runner::Elevated(h) = self {
            // SAFETY: closed once, here.
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(*h);
            }
        }
    }
}

/// Starts `exe args` with administrator rights through Windows' own prompt. Err("declined") when the
/// person says no.
pub(crate) fn start_elevated(exe: &std::path::Path, args: &str) -> Result<windows::Win32::Foundation::HANDLE, String> {
    use windows::Win32::UI::Shell::{SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    use windows::core::{HSTRING, PCWSTR, w};
    let file = HSTRING::from(exe.as_os_str());
    let params = HSTRING::from(args);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: the strings outlive the call; the struct is sized and zeroed as the API expects.
    match unsafe { ShellExecuteExW(&mut info) } {
        Ok(()) if !info.hProcess.is_invalid() => Ok(info.hProcess),
        Ok(()) => Err("noprocess".into()),
        Err(e) if e.code().0 as u32 == 0x8007_04C7 => Err("declined".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// A path that can go between quotes on a command line.
fn quotable(p: &std::path::Path) -> Result<String, String> {
    let s = p.to_string_lossy().into_owned();
    if s.contains('"') || s.chars().any(char::is_control) { Err("path".into()) } else { Ok(s) }
}

/// One parsed log line.
#[derive(Debug, PartialEq)]
enum Step {
    Start(String),
    End(String, i32),
    Done,
}

fn step(line: &str) -> Option<Step> {
    let line = line.trim().trim_start_matches('\u{feff}');
    if line == "DONE" {
        return Some(Step::Done);
    }
    if let Some(id) = line.strip_prefix("START ") {
        return Some(Step::Start(id.trim().to_string()));
    }
    let rest = line.strip_prefix("END ")?;
    let (id, code) = rest.trim().rsplit_once(' ')?;
    // An empty exit code means winget did not run at all.
    Some(Step::End(id.to_string(), code.trim().parse().unwrap_or(-1)))
}

/// Programs installed for this person alone update without administrator rights, the rest with them.
/// Run as administrator, an installer for one person ends by starting its program "as the user" through
/// Explorer, which fails with "no program associated with this file" — one such window per program.
fn run_queue(app: &AppHandle, mut queue: Vec<Package>, cancel: &AtomicBool) -> Result<Vec<Outcome>, String> {
    queue.sort_by_key(|p| heavy(&p.id));
    let (mine, machine): (Vec<Package>, Vec<Package>) = queue.into_iter().partition(|p| for_me_only(&p.name));
    let mut out = run_part(app, mine, false, cancel)?;
    if !cancel.load(Ordering::SeqCst) {
        out.extend(run_part(app, machine, true, cancel)?);
    }
    Ok(out)
}

/// Windows lists the program among this person's own installs and not among the computer's.
fn for_me_only(name: &str) -> bool {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let want: String = name.to_lowercase().chars().take(12).collect();
    let listed = |root, path: &str| {
        RegKey::predef(root).open_subkey(path).ok().is_some_and(|k| {
            k.enum_keys().flatten().any(|sub| k.open_subkey(&sub).ok().and_then(|e| e.get_value::<String, _>("DisplayName").ok()).is_some_and(|d| d.to_lowercase().starts_with(&want)))
        })
    };
    listed(HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall")
        && !listed(HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall")
        && !listed(HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall")
}

/// Writes the queue, starts the runner (with administrator rights when `admin`) and follows its log.
fn run_part(app: &AppHandle, queue: Vec<Package>, admin: bool, cancel: &AtomicBool) -> Result<Vec<Outcome>, String> {
    if queue.is_empty() {
        return Ok(Vec::new());
    }
    let dir = data_dir(app)?;
    let qfile = dir.join("queue.txt");
    let stop = dir.join("queue.txt.cancel");
    let _ = std::fs::remove_file(&stop);
    let token: String = crate::companion::token().chars().take(32).collect();
    let mut text = format!("RUN {token}\r\n");
    for p in &queue {
        let source = if p.source.chars().all(|c| c.is_ascii_lowercase()) && !p.source.is_empty() { p.source.as_str() } else { "" };
        text.push_str(&format!("{} {source}\r\n", p.id));
    }
    std::fs::write(&qfile, text).map_err(|e| e.to_string())?;

    let (log, mut runner) = if admin && task_ready() {
        let ok = Command::new(system32("schtasks.exe")).args(["/run", "/tn", TASK]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW).status().is_ok_and(|s| s.success());
        if !ok {
            return Err("task".into());
        }
        (task_dir().join("updates.log"), Runner::Task)
    } else {
        let script = dir.join("runner.ps1");
        std::fs::write(&script, RUNNER).map_err(|e| e.to_string())?;
        let log = dir.join("run.log");
        let _ = std::fs::remove_file(&log);
        let args = format!("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{}\" -Queue \"{}\" -Log \"{}\"", quotable(&script)?, quotable(&qfile)?, quotable(&log)?);
        let plain = || -> Result<Runner, String> {
            Command::new(powershell())
                .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&script)
                .arg("-Queue")
                .arg(&qfile)
                .arg("-Log")
                .arg(&log)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map(Runner::Child)
                .map_err(|e| e.to_string())
        };
        let runner = if !admin || crate::system::is_elevated() {
            plain()?
        } else {
            match start_elevated(&powershell(), &args) {
                Ok(h) => Runner::Elevated(h),
                // Without rights, programs installed for this person alone still update.
                Err(e) if e == "declined" => {
                    let _ = app.emit("updates:noadmin", ());
                    plain()?
                }
                Err(e) => return Err(e),
            }
        };
        (log, runner)
    };

    let head = format!("RUN {token}");
    let started = std::time::Instant::now();
    let mut quiet = std::time::Instant::now();
    let mut seen = 0usize;
    let mut outcomes = Vec::new();
    let mut asked_stop = false;
    let mut ended_at: Option<std::time::Instant> = None;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(400));
        if cancel.load(Ordering::SeqCst) && !asked_stop {
            asked_stop = true;
            let _ = std::fs::write(&stop, b"");
        }
        let body = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        let lines: Vec<&str> = body.lines().collect();
        // A log from an earlier run is not ours.
        if lines.first().map(|l| l.trim().trim_start_matches('\u{feff}')) != Some(head.as_str()) {
            if runner.finished() || started.elapsed() > std::time::Duration::from_secs(120) {
                return Err("runner".into());
            }
            continue;
        }
        let mut done = false;
        for l in lines.iter().skip(1 + seen) {
            seen += 1;
            quiet = std::time::Instant::now();
            match step(l) {
                Some(Step::Start(id)) => {
                    let _ = app.emit("updates:progress", serde_json::json!({ "id": id, "state": "running" }));
                }
                Some(Step::End(id, code)) => {
                    let ok = code == 0;
                    let _ = app.emit("updates:progress", serde_json::json!({ "id": id, "state": if ok { "done" } else { "failed" }, "code": code, "reason": reason(code) }));
                    crate::errlog::write("updates", &if ok { format!("updated {id}") } else { format!("could not update {id}: 0x{:08X}", code as u32) });
                    outcomes.push(Outcome { id, ok, code });
                }
                Some(Step::Done) => done = true,
                None => {}
            }
        }
        if done {
            break;
        }
        // The runner ended without its last line: read once more, then stop.
        if runner.finished() {
            match ended_at {
                Some(t) if t.elapsed() > std::time::Duration::from_secs(2) => break,
                Some(_) => {}
                None => ended_at = Some(std::time::Instant::now()),
            }
        }
        // A single installer can take long (Visual Studio), but not this long.
        if quiet.elapsed() > std::time::Duration::from_secs(3 * 3600) {
            break;
        }
    }
    let _ = std::fs::remove_file(&stop);
    Ok(outcomes)
}

// ───────────────────────── allowed once: updates without prompts, and on their own ─────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Auto {
    /// The task is in place: updates run without a Windows prompt.
    pub ready: bool,
    /// Updates are installed on their own, once a day.
    pub auto: bool,
    pub last: i64,
}

fn auto_on(app: &AppHandle) -> bool {
    crate::watcher::kv_get(&app.state::<crate::journal::Journal>(), "updates_auto").as_deref() == Some("1")
}

#[tauri::command]
pub async fn updates_auto(app: AppHandle) -> Result<Auto, String> {
    let ready = tauri::async_runtime::spawn_blocking(task_ready).await.map_err(|e| e.to_string())?;
    let last = crate::watcher::kv_get(&app.state::<crate::journal::Journal>(), "updates_auto_last").and_then(|v| v.parse().ok()).unwrap_or(0);
    Ok(Auto { ready, auto: auto_on(&app), last })
}

/// Turns automatic updates on or off. They need the task, so turning them on first sets it up.
#[tauri::command]
pub async fn updates_auto_set(app: AppHandle, on: bool) -> Result<Auto, String> {
    if on && !tauri::async_runtime::spawn_blocking(task_ready).await.map_err(|e| e.to_string())? {
        updates_permit(app.clone(), true).await?;
    }
    crate::watcher::kv_set(&app.state::<crate::journal::Journal>(), "updates_auto", if on { "1" } else { "0" });
    updates_auto(app).await
}

/// Sets up (or removes) the "DelphEye\Updates" task with one Windows prompt. The runner is written into
/// Program Files by that same elevated step, never copied from a folder others could change.
#[tauri::command]
pub async fn updates_permit(app: AppHandle, on: bool) -> Result<Auto, String> {
    let dir = data_dir(&app)?;
    let queue = quotable(&dir.join("queue.txt"))?;
    let user = format!("{}\\{}", std::env::var("USERDOMAIN").unwrap_or_default(), std::env::var("USERNAME").unwrap_or_default());
    if user.contains(['"', '\'']) || user.len() < 3 {
        return Err("user".into());
    }
    if RUNNER.lines().any(|l| l.starts_with("'@")) {
        return Err("runner".into());
    }
    let script = if on {
        format!(
            r#"$ErrorActionPreference = 'Stop'
$dir = '{dir}'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$runner = @'
{RUNNER}
'@
[System.IO.File]::WriteAllText((Join-Path $dir 'update.ps1'), $runner, (New-Object System.Text.UTF8Encoding($true)))
$args = '--headless "{ps}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + (Join-Path $dir 'update.ps1') + '" -Queue "{queue}" -Log "' + (Join-Path $dir 'updates.log') + '"'
$action = New-ScheduledTaskAction -Execute '{conhost}' -Argument $args
$principal = New-ScheduledTaskPrincipal -UserId '{user}' -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskPath '\DelphEye\' -TaskName 'Updates' -Action $action -Principal $principal -Settings $settings -Description 'DelphEye: installs program updates the person chose, without a prompt each time.' -Force | Out-Null
"#,
            dir = quotable(&task_dir())?.replace('\'', "''"),
            ps = quotable(&powershell())?,
            conhost = quotable(&system32("conhost.exe"))?,
            queue = queue.replace('\'', "''"),
            user = user,
        )
    } else {
        format!(
            "Unregister-ScheduledTask -TaskPath '\\DelphEye\\' -TaskName 'Updates' -Confirm:$false -ErrorAction SilentlyContinue\r\nRemove-Item -LiteralPath '{}' -Recurse -Force -ErrorAction SilentlyContinue\r\n",
            quotable(&task_dir())?.replace('\'', "''")
        )
    };
    let file = dir.join(if on { "permit.ps1" } else { "unpermit.ps1" });
    // With a byte-order mark, so Windows PowerShell reads the folder names right in any language.
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(script.replace("\r\n", "\n").replace('\n', "\r\n").as_bytes());
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    let args = format!("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{}\"", quotable(&file)?);
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let h = start_elevated(&powershell(), &args)?;
        let runner = Runner::Elevated(h);
        // SAFETY: the handle is valid until `runner` drops.
        if let Runner::Elevated(h) = &runner {
            unsafe {
                let _ = windows::Win32::System::Threading::WaitForSingleObject(*h, 120_000);
            }
        }
        let _ = std::fs::remove_file(&file);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    let ready = tauri::async_runtime::spawn_blocking(task_ready).await.map_err(|e| e.to_string())?;
    if ready != on {
        return Err("permit".into());
    }
    if !on {
        crate::watcher::kv_set(&app.state::<crate::journal::Journal>(), "updates_auto", "0");
    }
    crate::errlog::write("updates", if on { "updates allowed without a prompt" } else { "updates without a prompt removed" });
    updates_auto(app).await
}

/// Once a day, when automatic updates are on: everything with a known version, except programs that are
/// open right now (an installer would close them) — those wait for the next day.
/// Daily automatic updates, as a heavy job on DelphEye's schedule: not in the first minutes after Windows
/// starts, and never during a game or on battery (the schedule holds it).
pub fn start_auto(_app: AppHandle) {
    crate::scheduler::add("updates.auto", std::time::Duration::from_secs(10 * 60), std::time::Duration::from_secs(30 * 60), true, auto_once);
}

fn auto_once(app: &AppHandle) {
    // Never during a game: installers take the disk and sometimes the screen. The next turn comes in 30 minutes.
    if crate::gamemode::active() {
        return;
    }
    if !auto_on(app) {
        return;
    }
    let journal = app.state::<crate::journal::Journal>();
    let last: i64 = crate::watcher::kv_get(&journal, "updates_auto_last").and_then(|v| v.parse().ok()).unwrap_or(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    if now - last < 20 * 3600 || !task_ready() {
        return;
    }
    let state = app.state::<UpdatesState>();
    if state.running.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::watcher::kv_set(&journal, "updates_auto_last", &now.to_string());
    let list = winget(&["upgrade", "--include-unknown", "--accept-source-agreements", "--disable-interactivity"]).map(|(_, t)| parse(&t)).unwrap_or_default();
    *state.last.lock().unwrap() = list.clone();
    let (open, queue): (Vec<Package>, Vec<Package>) = list.into_iter().filter(|p| !p.explicit && !p.own_updater && !p.version.eq_ignore_ascii_case("unknown")).partition(|p| !blockers_for(&p.id, &p.name).is_empty());
    state.cancel.store(false, Ordering::SeqCst);
    // The same safety net as updating from the page: a restore point first, when the person wants them.
    if !queue.is_empty() {
        let point = crate::restore::before(app, "updates");
        crate::errlog::write("updates", &format!("auto: restore point {point}"));
    }
    let outcomes = run_queue(app, queue, &state.cancel).unwrap_or_default();
    state.running.store(false, Ordering::SeqCst);
    let done: Vec<String> = outcomes.iter().filter(|o| o.ok).map(|o| o.id.clone()).collect();
    let failed = outcomes.iter().filter(|o| !o.ok).count();
    crate::errlog::write("updates", &format!("auto: {} updated, {failed} failed, {} open and left for later", done.len(), open.len()));
    if done.is_empty() && failed == 0 {
        return;
    }
    let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    let names = |ids: &[String]| ids.iter().take(4).map(|id| id.rsplit('.').next().unwrap_or(id).to_string()).collect::<Vec<_>>().join(", ");
    let uk_text = (format!("Оновлено програм: {}", done.len()), format!("{}{}{}", names(&done), if failed > 0 { format!(". Не вдалося: {failed}") } else { String::new() }, if open.is_empty() { String::new() } else { format!(". Відкриті ({}) оновляться наступного разу", open.len()) }));
    let en_text = (format!("Programs updated: {}", done.len()), format!("{}{}{}", names(&done), if failed > 0 { format!(". Failed: {failed}") } else { String::new() }, if open.is_empty() { String::new() } else { format!(". Open ones ({}) will update next time", open.len()) }));
    crate::watcher::raise(app, "updates", "info", crate::watcher::text::both(uk_text, en_text, uk));
}

// ───────────────────────── a program that is open blocks its update ─────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Blocker {
    pub pid: u32,
    pub name: String,
}

/// Words from a package that its program's files would carry: "Discord.Discord" → "discord".
pub fn tokens(id: &str, name: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for part in id.split(['.', '-', '_']).chain(name.split([' ', '-', '.', '(', ')'])) {
        let p = part.trim().to_lowercase();
        if p.len() >= 4 && !["microsoft", "windows", "inc", "corporation", "software", "x64", "x86", "64-bit", "update", "edition", "desktop", "app", "services", "service", "online", "games", "game", "launcher", "client", "runtime", "helper", "tools", "studio", "player", "center", "connect"].contains(&p.as_str()) && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// Where Windows says the package is installed (its uninstall entry), when it says.
fn install_dirs(name: &str) -> Vec<String> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let mut dirs = Vec::new();
    for (root, path) in [
        (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    ] {
        let Ok(k) = RegKey::predef(root).open_subkey(path) else { continue };
        for sub in k.enum_keys().flatten() {
            let Ok(e) = k.open_subkey(&sub) else { continue };
            let display: String = e.get_value("DisplayName").unwrap_or_default();
            if display.is_empty() || !display.to_lowercase().starts_with(&name.to_lowercase().chars().take(12).collect::<String>()) {
                continue;
            }
            let loc: String = e.get_value("InstallLocation").unwrap_or_default();
            let loc = loc.trim().trim_matches('"').trim_end_matches('\\').to_lowercase();
            if loc.len() > 6 && !dirs.contains(&loc) {
                dirs.push(loc);
            }
        }
    }
    dirs
}

/// The open programs that belong to the package: under its install folder, or named after it.
pub fn blockers_for(id: &str, name: &str) -> Vec<Blocker> {
    let dirs = install_dirs(name);
    let words = tokens(id, name);
    let me = std::process::id();
    let Ok(mut sys) = sysinfo::System::new() else { return Vec::new() };
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut out: Vec<Blocker> = Vec::new();
    for (pid, p) in sys.processes() {
        let pid = pid.as_u32();
        if pid == me || pid <= 4 {
            continue;
        }
        let Some(exe) = p.exe().map(|e| e.to_string_lossy().to_lowercase()) else { continue };
        if exe.contains(r"\windows\") {
            continue;
        }
        let file = exe.rsplit('\\').next().unwrap_or_default().trim_end_matches(".exe").to_string();
        let under = dirs.iter().any(|d| exe.starts_with(d.as_str()));
        let named = words.iter().any(|w| file.contains(w.as_str()) || exe.contains(&format!(r"\{w}\")));
        if under || named {
            out.push(Blocker { pid, name: p.name().to_string_lossy().into_owned() });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[tauri::command]
pub async fn updates_blockers(state: State<'_, UpdatesState>, id: String) -> Result<Vec<Blocker>, String> {
    let name = state.last.lock().unwrap().iter().find(|p| p.id == id).map(|p| p.name.clone()).ok_or("unknown")?;
    tauri::async_runtime::spawn_blocking(move || blockers_for(&id, &name)).await.map_err(|e| e.to_string())
}

/// Closes the package's open programs — politely first, as when its window is closed, then by
/// force for the ones that do not answer — and updates it again.
#[tauri::command]
pub async fn updates_close_and_retry(app: AppHandle, state: State<'_, UpdatesState>, id: String) -> Result<Vec<Outcome>, String> {
    let name = state.last.lock().unwrap().iter().find(|p| p.id == id).map(|p| p.name.clone()).ok_or("unknown")?;
    let (id2, name2) = (id.clone(), name.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let windows = crate::system::Dirs::real().map(|d| d.windows).unwrap_or_default();
        let taskkill = windows.join(r"System32\taskkill.exe");
        let pids: Vec<u32> = blockers_for(&id2, &name2).iter().map(|b| b.pid).collect();
        for pid in &pids {
            let _ = Command::new(&taskkill).args(["/PID", &pid.to_string()]).creation_flags(CREATE_NO_WINDOW).output();
        }
        // Give them a few seconds to save and close.
        for _ in 0..16 {
            if blockers_for(&id2, &name2).is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        for b in blockers_for(&id2, &name2) {
            let _ = Command::new(&taskkill).args(["/PID", &b.pid.to_string(), "/T", "/F"]).creation_flags(CREATE_NO_WINDOW).output();
        }
        crate::errlog::write("updates", &format!("closed {} process(es) of {id2} to update it", pids.len()));
    })
    .await
    .map_err(|e| e.to_string())?;
    updates_install(app, state, vec![id]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "   -    \\    |  \r
Name                                                         Id                                    Version          Available        Source\r
-------------------------------------------------------------------------------------------------------------------------------------------\r
7-Zip 26.00 (x64)                                            7zip.7zip                             26.00            26.06            winget\r
Microsoft Visual C++ v14 Redistributable (x64) - 14.51.36247 Microsoft.VCRedist.2015+.x64          14.51.36247.0    14.52.37029.0    winget\r
Discord                                                      Discord.Discord                       Unknown          1.0.9200         winget\r
13 upgrades available.\r
\r
The following packages have an upgrade available, but require explicit targeting for upgrade:\r
Ім'я         Ідентифікатор     Версія  Доступно Джерело\r
------------------------------------------------------\r
Spotify      Spotify.Spotify   1.2.3   1.2.9    winget\r
";

    #[test]
    fn tables_are_read_by_column_in_any_language() {
        let list = parse(SAMPLE);
        assert_eq!(list.len(), 4, "{list:#?}");
        assert_eq!(list[0], Package { name: "7-Zip 26.00 (x64)".into(), id: "7zip.7zip".into(), version: "26.00".into(), available: "26.06".into(), source: "winget".into(), explicit: false, own_updater: false });
        assert_eq!(list[1].name, "Microsoft Visual C++ v14 Redistributable (x64) - 14.51.36247");
        assert_eq!(list[1].id, "Microsoft.VCRedist.2015+.x64");
        assert_eq!((list[2].version.as_str(), list[2].available.as_str()), ("Unknown", "1.0.9200"));
        assert_eq!((list[3].id.as_str(), list[3].explicit), ("Spotify.Spotify", true));
    }

    #[test]
    fn nothing_to_update_is_an_empty_list() {
        assert!(parse("No installed package found matching input criteria.\r\n").is_empty());
    }

    #[test]
    fn package_words() {
        assert_eq!(tokens("Discord.Discord", "Discord"), vec!["discord".to_string()]);
        assert!(tokens("Mozilla.Firefox", "Mozilla Firefox (x64 uk)").contains(&"firefox".to_string()));
        assert!(!tokens("Microsoft.Teams", "Microsoft Teams").contains(&"microsoft".to_string()));
    }

    #[test]
    fn runner_log_lines() {
        assert_eq!(step("\u{feff}START Oracle.JavaRuntimeEnvironment"), Some(Step::Start("Oracle.JavaRuntimeEnvironment".into())));
        assert_eq!(step("END Microsoft.VCRedist.2015+.x64 -1978335184"), Some(Step::End("Microsoft.VCRedist.2015+.x64".into(), 0x8A15_0030u32 as i32)));
        assert_eq!(step("END 7zip.7zip 0"), Some(Step::End("7zip.7zip".into(), 0)));
        assert_eq!(step("DONE"), Some(Step::Done));
        assert_eq!(step("RUN abc"), None);
        assert_eq!(reason(0x8A15_0030u32 as i32), "needs-admin");
    }

    #[test]
    fn big_installs_go_last() {
        assert!(heavy("Microsoft.VisualStudio.2022.Community") && heavy("PostgreSQL.PostgreSQL.17"));
        assert!(!heavy("Obsidian.Obsidian"));
    }

    #[test]
    fn the_runner_cannot_end_its_own_here_string() {
        assert!(!RUNNER.lines().any(|l| l.starts_with("'@")));
    }

    #[test]
    fn exit_codes_have_reasons() {
        assert_eq!(reason(0), "ok");
        assert_eq!(reason(0x8A15_002Bu32 as i32), "nothing-new");
        assert_eq!(reason(0x8A15_0101u32 as i32), "in-use");
        assert_eq!(reason(12345), "failed");
    }
}
