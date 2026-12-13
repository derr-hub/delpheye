//! Settings in one table, with a list of what each setting is: its kind, its default and the values it may
//! take. Before, settings lay among the watcher's internal notes (`watcher_kv`) next to cursors and caches;
//! now the known ones live here, are checked on the way in, and the old notes are moved over the first time
//! each one is read. Modules keep reading them the way they did (`kv_get`/`kv_set` hand known keys here), so
//! nothing breaks while the rest moves over.

use std::collections::HashMap;
use std::sync::Mutex;

use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use tauri::State;

use crate::journal::Journal;

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);";

pub struct Known {
    pub key: &'static str,
    /// "bool" ("1"/"0"), "choice" or "text".
    pub kind: &'static str,
    pub default: &'static str,
    pub choices: &'static [&'static str],
}

pub const KNOWN: &[Known] = &[
    Known { key: "gamemode", kind: "choice", default: "auto", choices: &["auto", "off"] },
    Known { key: "guard_auto", kind: "bool", default: "1", choices: &[] },
    Known { key: "updates_auto", kind: "bool", default: "0", choices: &[] },
    Known { key: "eye_model", kind: "text", default: "", choices: &[] },
    Known { key: "shield_ransom", kind: "bool", default: "1", choices: &[] },
    Known { key: "shield_usb", kind: "bool", default: "1", choices: &[] },
    Known { key: "shield_net", kind: "bool", default: "1", choices: &[] },
    Known { key: "shield_persist", kind: "bool", default: "1", choices: &[] },
    Known { key: "shield_lolbin", kind: "bool", default: "1", choices: &[] },
    Known { key: "home_canary", kind: "bool", default: "1", choices: &[] },
    Known { key: "eye_brain", kind: "text", default: "", choices: &[] },
    Known { key: "my_phone", kind: "text", default: "", choices: &[] },
];

pub fn known(key: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|k| k.key == key)
}

/// Whether a value fits the setting.
pub fn valid(k: &Known, value: &str) -> bool {
    match k.kind {
        "bool" => value == "0" || value == "1",
        "choice" => k.choices.contains(&value),
        _ => value.len() <= 200 && !value.chars().any(char::is_control),
    }
}

/// Values read once and kept: the shields ask on every event.
static CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn ensure(j: &Journal) {
    let _ = j.with(|db| db.execute_batch(SCHEMA));
}

/// The stored value (moving it over from the old notes on first read), or None when never set.
pub fn read(j: &Journal, key: &str) -> Option<String> {
    if let Some(v) = CACHE.lock().unwrap().as_ref().and_then(|c| c.get(key).cloned()) {
        return Some(v);
    }
    ensure(j);
    let v: Option<String> = j.with(|db| db.query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0)).optional()).ok().flatten();
    let v = v.or_else(|| {
        let old: Option<String> = j.with(|db| db.query_row("SELECT value FROM watcher_kv WHERE key = ?1", params![key], |r| r.get(0)).optional()).ok().flatten();
        if let Some(o) = &old {
            write(j, key, o);
        }
        old
    });
    if let Some(v) = &v {
        CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(key.to_string(), v.clone());
    }
    v
}

pub fn write(j: &Journal, key: &str, value: &str) {
    ensure(j);
    let _ = j.with(|db| db.execute("INSERT INTO settings (key, value, at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at", params![key, value, crate::timeline::now()]));
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(key.to_string(), value.to_string());
}

/// The value, or the setting's default.
pub fn get(j: &Journal, key: &str) -> String {
    read(j, key).unwrap_or_else(|| known(key).map(|k| k.default.to_string()).unwrap_or_default())
}

/// A switch: on unless set to "0" or paused for now.
pub fn on(j: &Journal, key: &str) -> bool {
    get(j, key) != "0" && !paused(key)
}

/// Defenders that may be paused (1.0): a pause ends by itself, so protection is never left off by mistake.
pub const PAUSABLE: &[&str] = &["guard_auto", "shield_ransom", "shield_usb", "shield_net", "shield_persist", "shield_lolbin"];

/// Paused defenders: until a time (s), or 0 = until the app restarts. Kept in memory only, so a restart
/// always brings every defender back.
static PAUSES: Mutex<Option<HashMap<String, i64>>> = Mutex::new(None);

/// Whether the defender is paused right now (an expired pause is dropped).
pub fn paused(key: &str) -> bool {
    let mut g = PAUSES.lock().unwrap();
    let Some(m) = g.as_mut() else { return false };
    let now = crate::timeline::now();
    m.retain(|_, until| *until == 0 || *until > now);
    m.contains_key(key)
}

/// The pauses now: (key, until; 0 = until restart).
pub fn pauses() -> Vec<(String, i64)> {
    PAUSABLE.iter().filter(|k| paused(k)).map(|k| (k.to_string(), PAUSES.lock().unwrap().as_ref().and_then(|m| m.get(*k).copied()).unwrap_or(0))).collect()
}

/// Pauses a defender for `minutes` (None = until restart), or resumes it (`minutes` = Some(0)).
pub fn pause(key: &str, minutes: Option<i64>) -> Result<(), String> {
    if !PAUSABLE.contains(&key) {
        return Err("not-pausable".into());
    }
    let mut g = PAUSES.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    match minutes {
        Some(0) => {
            m.remove(key);
        }
        Some(n) => {
            m.insert(key.to_string(), crate::timeline::now() + n.clamp(1, 24 * 60) * 60);
        }
        None => {
            m.insert(key.to_string(), 0);
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Pause {
    pub key: String,
    /// Until (s); 0 = until the app restarts.
    pub until: i64,
}

#[tauri::command]
pub fn shield_pauses() -> Vec<Pause> {
    pauses().into_iter().map(|(key, until)| Pause { key, until }).collect()
}

/// Pauses (minutes > 0), pauses until restart (None) or resumes (0) a defender.
#[tauri::command]
pub fn shield_pause(key: String, minutes: Option<i64>) -> Result<(), String> {
    pause(&key, minutes)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub key: &'static str,
    pub kind: &'static str,
    pub value: String,
    pub default: &'static str,
    pub choices: &'static [&'static str],
}

#[tauri::command]
pub fn settings_all(journal: State<'_, Journal>) -> Vec<Item> {
    KNOWN.iter().map(|k| Item { key: k.key, kind: k.kind, value: get(&journal, k.key), default: k.default, choices: k.choices }).collect()
}

#[tauri::command]
pub fn settings_set(journal: State<'_, Journal>, key: String, value: String) -> Result<(), String> {
    let k = known(&key).ok_or("unknown-setting")?;
    if !valid(k, &value) {
        return Err("invalid-value".into());
    }
    write(&journal, k.key, &value);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_checked() {
        let g = known("gamemode").unwrap();
        assert!(valid(g, "auto") && valid(g, "off") && !valid(g, "always"));
        let b = known("guard_auto").unwrap();
        assert!(valid(b, "0") && valid(b, "1") && !valid(b, "yes"));
        assert!(known("nonsense").is_none());
    }

    #[test]
    fn pauses_end() {
        assert!(pause("gamemode", None).is_err());
        pause("shield_usb", Some(60)).unwrap();
        assert!(paused("shield_usb"));
        pause("shield_usb", Some(0)).unwrap();
        assert!(!paused("shield_usb"));
        pause("shield_net", None).unwrap();
        assert!(pauses().iter().any(|(k, u)| k == "shield_net" && *u == 0));
        pause("shield_net", Some(0)).unwrap();
    }

    #[test]
    fn old_notes_move_over() {
        let j = Journal::in_memory();
        crate::watcher::kv_set_raw(&j, "updates_auto", "1");
        assert_eq!(read(&j, "updates_auto").as_deref(), Some("1"));
        let moved: String = j.with(|db| db.query_row("SELECT value FROM settings WHERE key = 'updates_auto'", [], |r| r.get(0))).unwrap();
        assert_eq!(moved, "1");
    }
}
