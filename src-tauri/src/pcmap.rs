//! The map of this computer: every program as one thing. Elsewhere the same program is a file name in
//! Processes, an entry in "Apps & features", an app id in Steam, a line in autostart and a name in the time
//! machine's crashes; here they are joined by where the program lives (its folder), so one card tells
//! everything: how big, when installed and last used, how much it is used, whether it starts with Windows,
//! runs now, crashed, goes online.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use winreg::RegKey;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};

use crate::timeline::Timeline;

const UNINSTALL: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
const DAY: i64 = 86_400;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    /// Its identity: the folder it lives in (lower case), or its program file when it has no folder of its own.
    pub key: String,
    pub name: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub folder: Option<String>,
    /// Its program files seen running (names only), most used first.
    pub exes: Vec<String>,
    pub bytes: Option<u64>,
    pub installed: Option<i64>,
    pub last_used: Option<i64>,
    /// Minutes in front over the last 30 days.
    pub use_minutes: i64,
    pub runs: i64,
    /// Crashes and hangs over the last 30 days.
    pub crashes: i64,
    /// Autostart entries that start it.
    pub autostart: Vec<String>,
    pub running: bool,
    pub memory: u64,
    /// Seen going to the internet.
    pub online: bool,
    pub game: bool,
    /// "installed" (Apps & features), "game" (a launcher's library) or "portable" (only seen running).
    pub source: &'static str,
    #[serde(skip)]
    pub uninstall: Option<String>,
    pub can_uninstall: bool,
    pub steam_appid: Option<String>,
}

fn lower(p: &Path) -> String {
    p.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase()
}

/// Folders that are never one program's own: a match there would join unrelated programs.
fn shared(folder: &str) -> bool {
    let f = folder.trim_end_matches('\\');
    let ends = ["\\program files", "\\program files (x86)", "\\windows", "\\windows\\system32", "\\windows\\syswow64", "\\programdata", "\\appdata\\local", "\\appdata\\roaming", "\\appdata\\local\\programs", "\\users", "\\common files", "\\steamapps\\common", "\\desktop", "\\downloads"];
    f.len() <= 3 || ends.iter().any(|e| f.ends_with(e))
}

fn text(key: &RegKey, name: &str) -> String {
    key.get_value::<String, _>(name).unwrap_or_default()
}

fn install_date(s: &str) -> Option<i64> {
    // "20241105" → that day at noon, local time does not matter at this scale.
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (y, m, d): (i64, i64, i64) = (s[..4].parse().ok()?, s[4..6].parse().ok()?, s[6..].parse().ok()?);
    if !(1990..=2100).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days from 1970-01-01 (civil-from-days, Howard Hinnant).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * DAY + 12 * 3600)
}

/// "Apps & features": the programs Windows knows as installed.
fn installed() -> Vec<Program> {
    let views = [(HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY), (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY), (HKEY_CURRENT_USER, 0)];
    let mut out = Vec::new();
    for (hive, view) in views {
        let Ok(list) = RegKey::predef(hive).open_subkey_with_flags(UNINSTALL, KEY_READ | view) else { continue };
        for id in list.enum_keys().flatten() {
            let Ok(e) = list.open_subkey_with_flags(&id, KEY_READ | view) else { continue };
            let name = text(&e, "DisplayName");
            let flag = |n: &str| e.get_value::<u32, _>(n).unwrap_or(0) == 1;
            if name.is_empty() || flag("SystemComponent") || !text(&e, "ParentKeyName").is_empty() {
                continue;
            }
            let location = text(&e, "InstallLocation");
            let folder = crate::leftovers::installed::command_path(&location)
                .or_else(|| (!location.trim().is_empty()).then(|| PathBuf::from(location.trim().trim_matches('"'))))
                .or_else(|| crate::leftovers::installed::command_path(&text(&e, "DisplayIcon")).and_then(|p| p.parent().map(Path::to_path_buf)))
                .filter(|p| p.is_dir())
                .map(|p| lower(&p))
                .filter(|f| !shared(f));
            let uninstall = text(&e, "UninstallString");
            let size = e.get_value::<u32, _>("EstimatedSize").ok().map(|kb| kb as u64 * 1024).filter(|b| *b > 0);
            out.push(Program {
                key: folder.clone().unwrap_or_else(|| format!("app:{}", name.to_lowercase())),
                name,
                publisher: Some(text(&e, "Publisher")).filter(|p| !p.is_empty()),
                version: Some(text(&e, "DisplayVersion")).filter(|p| !p.is_empty()),
                folder,
                bytes: size,
                installed: install_date(&text(&e, "InstallDate")),
                source: "installed",
                can_uninstall: !uninstall.is_empty(),
                uninstall: Some(uninstall).filter(|u| !u.is_empty()),
                ..Default::default()
            });
        }
    }
    // The same program listed in two views is kept once.
    let mut seen = HashSet::new();
    out.retain(|p| seen.insert(p.key.clone()));
    out
}

/// The longest program folder that holds `path`.
fn owner<'a>(folders: &'a [(String, usize)], path_lower: &str) -> Option<usize> {
    folders.iter().filter(|(f, _)| path_lower.len() > f.len() && path_lower.starts_with(f.as_str()) && path_lower.as_bytes()[f.len()] == b'\\').max_by_key(|(f, _)| f.len()).map(|(_, i)| *i)
}

fn file_name(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Builds the map from every source. A second or so: the result is kept for a minute.
pub fn build(app: &AppHandle) -> Vec<Program> {
    let mut list = installed();
    // Games from Steam, Epic and GOG: joined with their "Apps & features" entry when there is one.
    for g in crate::eye::find::installed_games() {
        let folder = lower(&g.path);
        match list.iter_mut().find(|p| p.folder.as_deref() == Some(folder.as_str())) {
            Some(p) => {
                p.game = true;
                p.bytes = p.bytes.or(g.bytes.filter(|b| *b > 0));
                p.steam_appid = g.appid.clone();
            }
            None => list.push(Program {
                key: folder.clone(),
                name: g.name.clone(),
                folder: Some(folder),
                bytes: g.bytes.filter(|b| *b > 0),
                installed: g.installed,
                last_used: g.last_played,
                game: true,
                source: "game",
                can_uninstall: g.appid.is_some(),
                steam_appid: g.appid.clone(),
                publisher: Some(g.source.to_string()),
                ..Default::default()
            }),
        }
    }
    let windows = crate::system::Dirs::real().map(|d| lower(&d.windows)).unwrap_or_else(|| r"c:\windows".into());
    let since = crate::timeline::now() - 30 * DAY;
    // How each program file was used: joined to the program whose folder holds it.
    let usage = app.try_state::<Timeline>().map(|l| l.usage_since(since)).unwrap_or_default();
    let mut folders: Vec<(String, usize)> = list.iter().enumerate().filter_map(|(i, p)| p.folder.clone().map(|f| (f, i))).collect();
    let mut by_exe: HashMap<String, usize> = HashMap::new();
    let mut fronts: HashMap<usize, Vec<(String, i64)>> = HashMap::new();
    for (exe, end, front, runs) in usage {
        let low = exe.to_lowercase();
        if low.starts_with(&windows) || low.is_empty() {
            continue;
        }
        let i = match owner(&folders, &low) {
            Some(i) => i,
            None => {
                // A program only seen running (portable, or installed without an entry): its own folder,
                // unless that folder is shared by many.
                if front < 600 && runs < 3 {
                    continue;
                }
                let dir = Path::new(&low).parent().map(lower).unwrap_or_default();
                let key = if shared(&dir) { low.clone() } else { dir.clone() };
                if let Some(i) = list.iter().position(|p| p.key == key) {
                    i
                } else {
                    list.push(Program { key: key.clone(), name: file_name(&exe).trim_end_matches(".exe").trim_end_matches(".EXE").to_string(), folder: (!shared(&dir)).then_some(dir.clone()), source: "portable", ..Default::default() });
                    let i = list.len() - 1;
                    if !shared(&dir) {
                        folders.push((dir, i));
                    }
                    i
                }
            }
        };
        let p = &mut list[i];
        p.last_used = p.last_used.max(Some(end));
        p.use_minutes += front / 60;
        p.runs += runs;
        by_exe.insert(file_name(&low), i);
        fronts.entry(i).or_default().push((file_name(&exe), front));
    }
    for (i, mut v) in fronts {
        v.sort_by_key(|(_, f)| -f);
        list[i].exes = v.into_iter().map(|(n, _)| n).take(6).collect();
    }
    // Crashes and hangs, by program file name.
    if let Some(line) = app.try_state::<Timeline>() {
        for e in line.events_between(since, crate::timeline::now() + 60) {
            if !matches!(e.kind.as_str(), "appcrash" | "hang") {
                continue;
            }
            let n = e.name.to_lowercase();
            let key = if n.ends_with(".exe") { n } else { format!("{n}.exe") };
            if let Some(i) = by_exe.get(&key) {
                list[*i].crashes += 1;
            }
        }
    }
    // Autostart: the run lists, by the program each entry starts.
    for e in crate::security::guard::autostart() {
        if let Some(path) = crate::leftovers::installed::command_path(&e.value) {
            let low = lower(&path);
            if let Some(i) = owner(&folders, &low).or_else(|| by_exe.get(&file_name(&low)).copied()) {
                list[i].autostart.push(e.name.clone());
            }
        }
    }
    // Running now, and memory.
    if let Ok(mut sys) = sysinfo::System::new() {
        sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always).with_memory());
        for p in sys.processes().values() {
            let Some(exe) = p.exe() else { continue };
            let low = lower(exe);
            if let Some(i) = owner(&folders, &low) {
                list[i].running = true;
                list[i].memory += p.memory();
            }
        }
    }
    // Online: programs the network shield has seen going out.
    let online: Vec<String> = crate::watcher::kv_get(&app.state::<crate::journal::Journal>(), "net_known").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    for exe in online {
        if let Some(i) = owner(&folders, &exe) {
            list[i].online = true;
        }
    }
    list.sort_by(|a, b| b.last_used.cmp(&a.last_used).then(b.bytes.cmp(&a.bytes)));
    list
}

static CACHE: Mutex<Option<(Instant, Vec<Program>)>> = Mutex::new(None);

pub fn programs(app: &AppHandle) -> Vec<Program> {
    if let Some((t, v)) = CACHE.lock().unwrap().as_ref() {
        if t.elapsed() < Duration::from_secs(60) {
            return v.clone();
        }
    }
    let v = build(app);
    *CACHE.lock().unwrap() = Some((Instant::now(), v.clone()));
    v
}

#[tauri::command]
pub async fn pcmap_programs(app: AppHandle, fresh: Option<bool>) -> Result<Vec<Program>, String> {
    if fresh == Some(true) {
        *CACHE.lock().unwrap() = None;
    }
    tauri::async_runtime::spawn_blocking(move || programs(&app)).await.map_err(|e| e.to_string())
}

/// Starts the program's own uninstaller (it asks and shows its own steps), or Steam's for a Steam game.
#[tauri::command]
pub fn pcmap_uninstall(app: AppHandle, key: String) -> Result<(), String> {
    let p = programs(&app).into_iter().find(|p| p.key == key).ok_or("gone")?;
    if let Some(id) = &p.steam_appid {
        return crate::space::space_uninstall_steam(id.clone());
    }
    let line = p.uninstall.ok_or("no-uninstaller")?;
    use std::os::windows::process::CommandExt;
    // Through cmd's "start", as Apps & features does: the uninstaller asks for rights itself if it needs them.
    std::process::Command::new("cmd").raw_arg(format!("/c start \"\" {line}")).creation_flags(0x0800_0000).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_dates() {
        assert_eq!(install_date("20000101"), Some(946_684_800 + 12 * 3600));
        assert_eq!(install_date("19700101"), None);
        assert_eq!(install_date("20241105"), Some(1_730_808_000));
        assert_eq!(install_date("2024"), None);
        assert_eq!(install_date("20241399"), None);
    }

    #[test]
    fn owners_are_the_deepest_folder() {
        let folders = vec![(r"c:\games\steam".to_string(), 0), (r"c:\games\steam\steamapps\common\portal".to_string(), 1)];
        assert_eq!(owner(&folders, r"c:\games\steam\steamapps\common\portal\portal.exe"), Some(1));
        assert_eq!(owner(&folders, r"c:\games\steam\steam.exe"), Some(0));
        assert_eq!(owner(&folders, r"c:\games\steamy\x.exe"), None);
    }

    #[test]
    fn shared_folders_are_not_programs() {
        assert!(shared(r"c:\program files"));
        assert!(shared(r"c:\users\a\appdata\local"));
        assert!(!shared(r"c:\program files\vlc"));
    }
}
