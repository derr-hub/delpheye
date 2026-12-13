//! Putting files back after ransomware (1.1). The shield stops the encryption; this brings back what it had
//! already scrambled, from Windows' own snapshots of the drive (volume shadow copies — the same ones restore
//! points are made of).
//!
//! - **Before**: while the ransomware shield is on and DelphEye has administrator rights, a restore point is
//!   made once a day, so there is always a snapshot of the files under a day old (Windows allows one a day).
//! - **At the attack**: the shield keeps the full list of the files it saw broken (`attack.json`).
//! - **After** (the person's yes, administrator rights): for each broken file, its copy in the newest
//!   snapshot made *before* the attack goes back in place; the broken one is moved aside (not deleted) to a
//!   folder of its own. Files with no copy in the snapshot are listed, not invented.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn dir() -> Option<PathBuf> {
    let d = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("com.delpheye.app").join("ransom");
    std::fs::create_dir_all(&d).ok()?;
    Some(d)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Attack {
    pub at: i64,
    /// The extension the files got ("" when only their contents changed).
    pub ext: String,
    pub files: Vec<String>,
    pub restored: bool,
}

/// The shield saw files broken: the whole list is kept for the way back.
pub fn keep(files: &[String], ext: &str) {
    let Some(d) = dir() else { return };
    let a = Attack { at: crate::timeline::now(), ext: ext.to_string(), files: files.iter().take(20_000).cloned().collect(), restored: false };
    let _ = std::fs::write(d.join("attack.json"), serde_json::to_vec(&a).unwrap_or_default());
}

pub fn last() -> Option<Attack> {
    serde_json::from_slice(&std::fs::read(dir()?.join("attack.json")).ok()?).ok()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// \\?\GLOBALROOT\Device\HarddiskVolumeShadowCopyN
    pub device: String,
    /// The drive it is of ("C:\").
    pub volume: String,
    pub at: i64,
}

fn powershell(script: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script]).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Windows' snapshots of the drives, newest first (needs administrator rights to see them).
pub fn snapshots() -> Result<Vec<Snapshot>, String> {
    if !crate::system::is_elevated() {
        return Err("needs-admin".into());
    }
    // The volume's drive letter comes from Win32_Volume by its id.
    let out = powershell("$v=@{}; Get-CimInstance Win32_Volume | ForEach-Object { $v[$_.DeviceID]=$_.Name }; Get-CimInstance Win32_ShadowCopy | ForEach-Object { '{0}|{1}|{2}' -f $_.DeviceObject, $v[$_.VolumeName], ([DateTimeOffset]$_.InstallDate).ToUnixTimeSeconds() }")?;
    let mut list: Vec<Snapshot> = out
        .lines()
        .filter_map(|l| {
            let mut p = l.trim().split('|');
            Some(Snapshot { device: p.next()?.to_string(), volume: p.next()?.to_string(), at: p.next()?.trim().parse().ok()? })
        })
        .filter(|s| s.device.contains("ShadowCopy"))
        .collect();
    list.sort_by(|a, b| b.at.cmp(&a.at));
    Ok(list)
}

/// The path of `file` inside a snapshot of its drive.
pub fn inside(snapshot: &Snapshot, file: &str) -> Option<PathBuf> {
    let vol = snapshot.volume.trim_end_matches('\\').to_lowercase();
    let f = file.to_lowercase();
    if !f.starts_with(&format!("{vol}\\")) {
        return None;
    }
    Some(PathBuf::from(format!("{}{}", snapshot.device, &file[vol.len()..])))
}

/// The file's name before the ransomware renamed it ("report.docx.locked" → "report.docx").
pub fn original(file: &str, ext: &str) -> String {
    if !ext.is_empty() && file.to_lowercase().ends_with(&ext.to_lowercase()) {
        let cut = file.len() - ext.len();
        return file[..cut].trim_end_matches('.').to_string();
    }
    file.to_string()
}

/// What putting the last attack's files back would do: how many have a copy in the snapshot before it.
pub fn plan() -> Result<Value, String> {
    let a = last().ok_or("no-attack")?;
    let snaps = snapshots()?;
    let snap = snaps.iter().find(|s| s.at < a.at).ok_or("no-snapshot")?;
    let can = a.files.iter().filter(|f| inside(snap, &original(f, &a.ext)).is_some_and(|p| p.exists())).count();
    Ok(json!({ "attack_at": a.at, "files": a.files.len(), "can_restore": can, "snapshot_at": snap.at, "restored_before": a.restored }))
}

/// Puts the last attack's files back from the newest snapshot before it.
pub fn restore() -> Result<Value, String> {
    let mut a = last().ok_or("no-attack")?;
    let snaps = snapshots()?;
    let snap = snaps.iter().find(|s| s.at < a.at).ok_or("no-snapshot")?.clone();
    let aside = dir().ok_or("dir")?.join(format!("broken-{}", a.at));
    let (mut back, mut missing) = (0usize, Vec::new());
    for f in &a.files {
        let orig = original(f, &a.ext);
        let Some(src) = inside(&snap, &orig).filter(|p| p.exists()) else {
            missing.push(orig);
            continue;
        };
        // The broken one is kept aside, under its own path, never deleted.
        if Path::new(f).exists() {
            let rel = f.replace(':', "");
            let to = aside.join(rel.trim_start_matches('\\'));
            if let Some(p) = to.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            if std::fs::rename(f, &to).is_err() {
                missing.push(orig);
                continue;
            }
        }
        if let Some(p) = Path::new(&orig).parent() {
            let _ = std::fs::create_dir_all(p);
        }
        match std::fs::copy(&src, &orig) {
            Ok(_) => back += 1,
            Err(_) => missing.push(orig),
        }
    }
    a.restored = true;
    if let Some(d) = dir() {
        let _ = std::fs::write(d.join("attack.json"), serde_json::to_vec(&a).unwrap_or_default());
    }
    crate::errlog::write("ransom", &format!("rolled back {back} files from the snapshot of {}; {} without a copy", snap.at, missing.len()));
    Ok(json!({ "restored": back, "without_copy": missing.len(), "without_copy_sample": missing.iter().take(10).collect::<Vec<_>>(), "broken_kept_in": aside.display().to_string(), "snapshot_at": snap.at }))
}

/// Once a day, while the ransomware shield is on and DelphEye has administrator rights: a restore point, so
/// a snapshot of the files under a day old is always there.
pub fn daily(app: &tauri::AppHandle) {
    use tauri::Manager;
    let j = app.state::<crate::journal::Journal>();
    if !crate::settings::on(&j, "shield_ransom") || !crate::system::is_elevated() {
        return;
    }
    let last = crate::watcher::kv_get(&j, "rollback.daily").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let now = crate::timeline::now();
    if now - last < 23 * 3600 {
        return;
    }
    crate::watcher::kv_set(&j, "rollback.daily", &now.to_string());
    let r = crate::restore::create_point("DelphEye: daily file safety");
    crate::errlog::write("rollback", &format!("daily snapshot: {r:?}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_found_in_a_snapshot() {
        let s = Snapshot { device: r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy4".into(), volume: r"C:\".into(), at: 1 };
        assert_eq!(inside(&s, r"C:\Users\me\Documents\a.docx").unwrap(), PathBuf::from(r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy4\Users\me\Documents\a.docx"));
        assert!(inside(&s, r"D:\x.txt").is_none());
        assert_eq!(original(r"C:\a\report.docx.locked", ".locked"), r"C:\a\report.docx");
        assert_eq!(original(r"C:\a\report.docx", ""), r"C:\a\report.docx");
    }
}
