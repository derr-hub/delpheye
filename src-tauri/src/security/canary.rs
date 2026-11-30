//! Anti-ransomware traps: small hidden files in Documents, Desktop and Pictures that nobody opens. Ransomware
//! walks folders and encrypts everything it finds, so a trap that changes, vanishes or is renamed is the
//! earliest sign of it — usually before your own files are touched (the names sort first and last, where an
//! alphabetical walk starts). The guard then pauses whatever is writing to the disk hardest.
//!
//! The traps are made only while this module is on, and taken away when it is switched off.

use std::collections::HashMap;
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set};

const NAMES: &[&str] = &["!DelphEye-pastka.docx", "~DelphEye-pastka.xlsx"];

pub fn on(j: &Journal) -> bool {
    kv_get(j, "canary_on").as_deref() != Some("0")
}

fn recorded(j: &Journal) -> HashMap<String, String> {
    kv_get(j, "canary_files").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn save(j: &Journal, m: &HashMap<String, String>) {
    kv_set(j, "canary_files", &serde_json::to_string(m).unwrap_or_default());
}

fn hash(p: &Path) -> Option<String> {
    std::fs::read(p).ok().map(|b| Sha256::digest(&b).iter().map(|x| format!("{x:02x}")).collect())
}

fn hide(p: &Path) {
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, SetFileAttributesW};
    // SAFETY: a path we just wrote, passed as an owned wide string.
    unsafe {
        let _ = SetFileAttributesW(&windows::core::HSTRING::from(p.as_os_str()), FILE_ATTRIBUTE_HIDDEN);
    }
}

/// A file that looks like an office document to anything that judges by name and header, and is noise inside.
fn body() -> Vec<u8> {
    let mut b = b"PK\x03\x04\x14\x00\x06\x00".to_vec();
    b.extend(crate::companion::secure_bytes(4096));
    b
}

/// Makes sure every trap is in place and remembered. Returns the trap paths.
pub fn ensure(j: &Journal) -> Vec<String> {
    ensure_in(j, &super::nerve::user_folders())
}

fn ensure_in(j: &Journal, folders: &[std::path::PathBuf]) -> Vec<String> {
    let mut m = recorded(j);
    for dir in folders {
        for name in NAMES {
            let p = dir.join(name);
            let key = p.display().to_string();
            let fine = m.get(&key).is_some_and(|h| hash(&p).as_ref() == Some(h));
            if !fine && std::fs::write(&p, body()).is_ok() {
                hide(&p);
                if let Some(h) = hash(&p) {
                    m.insert(key, h);
                }
            }
        }
    }
    save(j, &m);
    m.keys().cloned().collect()
}

/// Takes every trap away (the module was switched off).
pub fn remove(j: &Journal) {
    for path in recorded(j).keys() {
        let _ = std::fs::remove_file(path);
    }
    save(j, &HashMap::new());
}

/// Traps that changed or disappeared since they were made: (path, "changed" | "gone").
pub fn tripped(j: &Journal) -> Vec<(String, &'static str)> {
    recorded(j)
        .into_iter()
        .filter_map(|(path, h)| match hash(Path::new(&path)) {
            None => Some((path, "gone")),
            Some(now) if now != h => Some((path, "changed")),
            _ => None,
        })
        .collect()
}

/// Programs that may touch any file by design and must never be paused for it.
pub fn trusted(name: &str) -> bool {
    let n = name.to_lowercase();
    ["explorer.exe", "onedrive.exe", "msmpeng.exe", "searchindexer.exe", "searchprotocolhost.exe", "system", "registry", "mssense.exe", "nissrv.exe", "delpheye.exe", "dropbox.exe", "googledrivefs.exe"].contains(&n.as_str())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    on: bool,
    files: Vec<String>,
}

#[tauri::command]
pub fn security_canary(journal: tauri::State<'_, Journal>) -> View {
    View { on: on(&journal), files: recorded(&journal).keys().cloned().collect() }
}

#[tauri::command]
pub fn security_canary_set(journal: tauri::State<'_, Journal>, on: bool) -> View {
    kv_set(&journal, "canary_on", if on { "1" } else { "0" });
    if on {
        ensure(&journal);
    } else {
        remove(&journal);
    }
    security_canary(journal)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use super::*;

    #[test]
    fn traps_are_made_noticed_and_taken_away() {
        let j = Journal::in_memory();
        let dir = std::env::temp_dir().join("delpheye-canary-test");
        std::fs::create_dir_all(&dir).unwrap();
        let made = ensure_in(&j, &[dir.clone()]);
        assert_eq!(made.len(), 2);
        assert!(tripped(&j).is_empty(), "fresh traps are intact");
        let first = PathBuf::from(&made[0]);
        std::fs::write(&first, b"encrypted!").unwrap();
        let t = tripped(&j);
        assert_eq!(t, vec![(first.display().to_string(), "changed")]);
        ensure_in(&j, &[dir.clone()]);
        assert!(tripped(&j).is_empty(), "a changed trap is made again");
        std::fs::remove_file(&first).unwrap();
        assert_eq!(tripped(&j), vec![(first.display().to_string(), "gone")]);
        remove(&j);
        for p in &made {
            assert!(!Path::new(p).exists(), "{p} taken away");
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
