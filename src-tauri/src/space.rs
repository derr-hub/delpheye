//! Advice on space: what could go to free the most, by joining what DelphEye already knows. Installed games
//! and their size (from the launchers' own records), when each was last played (from the time machine), and
//! old files in Downloads. Only looked at; games are removed by their own launcher, files go to the Recycle Bin
//! and only after the person picks them.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::journal::Journal;

/// A file in Downloads untouched this long counts as old.
const OLD_DAYS: i64 = 180;
/// A game not played this long is worth a thought.
const IDLE_DAYS: i64 = 30;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAdvice {
    pub name: String,
    pub path: String,
    pub source: String,
    pub bytes: u64,
    /// Last time it was played: the launcher's own record or DelphEye's, whichever is later.
    pub last_played: Option<i64>,
    /// When it was installed or last updated.
    pub installed: Option<i64>,
    /// Where to remove it the proper way (Steam's own uninstall link), when known.
    pub uninstall: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OldFile {
    pub path: String,
    pub bytes: u64,
    pub modified: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Advice {
    /// Games not played for a month or more (or never since the record began), biggest first.
    pub idle_games: Vec<GameAdvice>,
    /// Every installed game, for the full picture.
    pub games_bytes: u64,
    pub games_count: usize,
    /// Since when DelphEye records which programs run: "not played" means "not since then".
    pub recording_since: Option<i64>,
    pub downloads: String,
    pub old_downloads: Vec<OldFile>,
    pub old_downloads_bytes: u64,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Size of everything in a folder, links not followed.
fn folder_bytes(dir: &Path) -> u64 {
    use std::os::windows::fs::MetadataExt;
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let Ok(md) = e.metadata() else { continue };
            if md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            if md.is_dir() {
                stack.push(e.path());
            } else {
                total += md.len();
            }
        }
    }
    total
}

fn downloads_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("Downloads")).filter(|p| p.is_dir())
}

/// Files in Downloads older than `OLD_DAYS`, biggest first.
fn old_downloads(dir: &Path, at: i64) -> Vec<OldFile> {
    use std::os::windows::fs::MetadataExt;
    let cutoff = at - OLD_DAYS * 86_400;
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let Ok(md) = e.metadata() else { continue };
            if md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            if md.is_dir() {
                stack.push(e.path());
                continue;
            }
            let modified = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64);
            if modified > 0 && modified < cutoff && md.len() >= 1_048_576 {
                out.push(OldFile { path: e.path().to_string_lossy().into_owned(), bytes: md.len(), modified });
            }
        }
    }
    out.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    out
}

fn advise(app: &AppHandle) -> Advice {
    let at = now();
    let line = app.state::<crate::timeline::Timeline>();
    let since = line.recording_since();
    let games = crate::eye::find::installed_games();
    let mut all: Vec<GameAdvice> = games
        .into_iter()
        .map(|g| {
            let bytes = g.bytes.unwrap_or_else(|| folder_bytes(&g.path));
            let path = g.path.to_string_lossy().into_owned();
            GameAdvice {
                last_played: g.last_played.max(line.last_run_under(&path)),
                installed: g.installed,
                uninstall: (g.source == "steam").then(|| g.appid.clone().map(|id| format!("steam://uninstall/{id}"))).flatten(),
                name: g.name,
                path,
                source: g.source.into(),
                bytes,
            }
        })
        .collect();
    all.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let games_bytes = all.iter().map(|g| g.bytes).sum();
    let games_count = all.len();
    let idle = |t: Option<i64>| t.is_none_or(|t| at - t >= IDLE_DAYS * 86_400);
    // Not played for a month, and not just installed (a new game waits to be played, it is not forgotten).
    let idle_games = all.into_iter().filter(|g| g.bytes >= 1_000_000_000 && idle(g.last_played) && idle(g.installed)).collect();
    let dir = downloads_dir();
    let old = dir.as_deref().map(|d| old_downloads(d, at)).unwrap_or_default();
    Advice {
        idle_games,
        games_bytes,
        games_count,
        recording_since: since,
        downloads: dir.map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        old_downloads_bytes: old.iter().map(|f| f.bytes).sum(),
        old_downloads: old.into_iter().take(40).collect(),
    }
}

#[tauri::command]
pub async fn space_advice(app: AppHandle) -> Result<Advice, String> {
    tauri::async_runtime::spawn_blocking(move || advise(&app)).await.map_err(|e| e.to_string())
}

/// Moves the chosen old downloads to the Recycle Bin (they come back from there). Only files inside
/// Downloads are accepted. Returns how many went.
#[tauri::command]
pub async fn space_trash(journal: State<'_, Journal>, paths: Vec<String>) -> Result<u32, String> {
    let dir = downloads_dir().ok_or("nodownloads")?;
    let root = std::fs::canonicalize(&dir).map_err(|e| e.to_string())?;
    let (mut moved, mut bytes, mut names) = (0u32, 0u64, Vec::new());
    for p in paths {
        let path = PathBuf::from(&p);
        // Inside Downloads for real, links resolved: nothing else can be sent here.
        let Ok(real) = std::fs::canonicalize(&path) else { continue };
        if !real.starts_with(&root) || !real.is_file() {
            continue;
        }
        let size = real.metadata().map(|m| m.len()).unwrap_or(0);
        if crate::disk::trash::recycle(&path) {
            moved += 1;
            bytes += size;
            names.push(p);
        }
    }
    if moved > 0 {
        let _ = journal.add("space", bytes, moved as u64, 0, &serde_json::json!({ "recycled": names }));
    }
    Ok(moved)
}

/// Opens Steam's own uninstall for a game (Steam asks the person to confirm). Only a numeric app id is taken.
#[tauri::command]
pub fn space_uninstall_steam(appid: String) -> Result<(), String> {
    if appid.is_empty() || !appid.chars().all(|c| c.is_ascii_digit()) {
        return Err("appid".into());
    }
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer.exe").arg(format!("steam://uninstall/{appid}")).creation_flags(0x0800_0000).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Shows a game's folder in Explorer.
#[tauri::command]
pub fn space_show(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() || !p.exists() {
        return Err("path".into());
    }
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer.exe").arg(&p).creation_flags(0x0800_0000).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_big_old_files_count_as_old_downloads() {
        let dir = std::env::temp_dir().join(format!("delpheye-space-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("old.iso");
        let fresh = dir.join("fresh.iso");
        let tiny = dir.join("tiny.txt");
        std::fs::write(&old, vec![0u8; 2_000_000]).unwrap();
        std::fs::write(&fresh, vec![0u8; 2_000_000]).unwrap();
        std::fs::write(&tiny, b"x").unwrap();
        let year_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(365 * 86_400);
        for f in [&old, &tiny] {
            std::fs::File::options().write(true).open(f).unwrap().set_modified(year_ago).unwrap();
        }
        let found = old_downloads(&dir, now());
        assert_eq!(found.len(), 1);
        assert!(found[0].path.ends_with("old.iso"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
