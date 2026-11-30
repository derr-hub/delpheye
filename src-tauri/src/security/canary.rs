//! The anti-ransomware traps were withdrawn: hidden bait files guessed too much and fought cloud sync.
//! What is left takes away the trap files an earlier version made, once, and forgets them.

use std::collections::HashMap;

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set};

const NAMES: &[&str] = &["!DelphEye-pastka.docx", "~DelphEye-pastka.xlsx"];

/// Removes the trap files an earlier version placed (the ones it remembered, and any left by those names in
/// the folders it used), and the setting.
pub fn cleanup(j: &Journal) {
    let recorded: HashMap<String, String> = kv_get(j, "canary_files").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let mut paths: Vec<std::path::PathBuf> = recorded.keys().map(std::path::PathBuf::from).collect();
    let mut dirs = Vec::new();
    if let Some(d) = crate::eye::context::known_desktop() {
        dirs.push(d);
    }
    if let Some(d) = crate::eye::context::known_documents() {
        dirs.push(d);
    }
    if let Some(h) = std::env::var_os("USERPROFILE") {
        dirs.push(std::path::Path::new(&h).join("Pictures"));
    }
    for d in dirs {
        for n in NAMES {
            paths.push(d.join(n));
        }
    }
    let mut removed = 0;
    for p in paths {
        if p.file_name().and_then(|n| n.to_str()).is_some_and(|n| NAMES.contains(&n)) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    if !recorded.is_empty() || kv_get(j, "canary_on").is_some() {
        kv_set(j, "canary_files", "{}");
        kv_set(j, "canary_on", "0");
    }
    if removed > 0 {
        crate::errlog::write("guard", &format!("removed {removed} trap file(s) left by an earlier version"));
    }
}
