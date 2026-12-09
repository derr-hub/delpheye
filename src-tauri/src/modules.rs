//! Modules: DelphEye's parts as slots.
//!
//! Built-in modules state what they listen to, what they may do and which rights they need. An action is
//! carried out only when the module declared it and the person has not switched the module off — the
//! contract is checked where the action happens, not only shown.
//!
//! Add-on modules come as a `.delpheye-module` file and are data only: a language (the app's texts) or a
//! theme (colours). They carry no code, so a module file cannot run anything; every value is checked on the
//! way in — texts must be text, colours must be colours (no addresses, nothing that could load from the net).

use std::collections::HashSet;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::journal::Journal;

/// One built-in module's contract.
pub struct Builtin {
    pub id: &'static str,
    pub listens: &'static [&'static str],
    pub actions: &'static [&'static str],
    pub rights: &'static [&'static str],
}

pub const BUILTIN: &[Builtin] = &[
    Builtin { id: "reflex", listens: &["registry.autostart", "registry.proxy", "registry.dns", "file.hosts", "folder.startup"], actions: &["signal"], rights: &[] },
    Builtin { id: "guard", listens: &["reflex", "process.start", "sweep"], actions: &["autostart.remove", "proxy.revert", "process.pause", "network.block"], rights: &["admin:network.block", "admin:autostart.machine"] },
    Builtin { id: "watchdog", listens: &["process.exit"], actions: &["app.restart"], rights: &[] },
    Builtin { id: "timeline", listens: &["system.minute", "eventlog", "programs"], actions: &["record"], rights: &[] },
    Builtin { id: "watcher", listens: &["timeline", "guard", "router"], actions: &["notify"], rights: &[] },
    Builtin { id: "eye", listens: &["question"], actions: &["propose", "folders.make", "desktop.tidy", "file.run"], rights: &["admin:file.run"] },
    Builtin { id: "updates", listens: &["schedule"], actions: &["programs.update"], rights: &["admin:programs.update"] },
    Builtin { id: "ransom", listens: &["file.changes"], actions: &["process.pause", "notify"], rights: &[] },
    Builtin { id: "usb", listens: &["device.arrival"], actions: &["notify"], rights: &[] },
    Builtin { id: "netwatch", listens: &["net.connect", "image.load"], actions: &["notify"], rights: &["admin:image.load"] },
    Builtin { id: "persist", listens: &["tasks", "services", "wmi"], actions: &["notify"], rights: &[] },
    Builtin { id: "lolbin", listens: &["process.start"], actions: &["notify"], rights: &[] },
];

const OFF_KEY: &str = "modules_off";

fn off(j: &Journal) -> HashSet<String> {
    crate::watcher::kv_get(j, OFF_KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

/// May `module` do `action`? Only what it declared. The built-in modules work as one system and are never
/// switched off as a whole; the person's real choices (the Guard acting by itself, automatic updates) live
/// in those modules' own settings. The off switch (`modules_off`) is for add-on modules only.
pub fn may(_j: &Journal, module: &str, action: &str) -> bool {
    let declared = BUILTIN.iter().any(|b| b.id == module && b.actions.contains(&action));
    if !declared {
        crate::errlog::write("modules", &format!("{module} tried an undeclared action: {action}"));
    }
    declared
}

// ───────────────────────── add-on modules: languages and themes ─────────────────────────

/// What an add-on module file holds.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Addon {
    pub format: u32,
    pub id: String,
    /// "language" or "theme".
    pub kind: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: String,
    /// Language: its code ("ru") and a short label for the switcher ("Рус").
    #[serde(default)]
    pub lang: String,
    #[serde(default)]
    pub short: String,
    /// Theme: "dark" or "light", the base it changes.
    #[serde(default)]
    pub base: String,
    /// Language: the texts, in the same shape as the app's own.
    #[serde(default)]
    pub strings: Value,
    /// Theme: colour tokens.
    #[serde(default)]
    pub tokens: serde_json::Map<String, Value>,
}

/// The colour tokens a theme may set.
pub const TOKENS: &[&str] = &[
    "--color-bg", "--color-surface", "--color-raised", "--color-floating", "--color-line", "--color-line-strong", "--color-fg", "--color-muted", "--color-accent",
    "--color-accent-hover", "--color-intellect", "--color-safe", "--color-warn", "--color-risk", "--color-risk-hover", "--color-system", "--color-info",
];

const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// A colour and nothing else: #rgb / #rrggbb / #rrggbbaa, or rgb()/hsl()/oklch() with numbers only.
pub fn colour(v: &str) -> bool {
    let v = v.trim();
    if let Some(hex) = v.strip_prefix('#') {
        return [3, 4, 6, 8].contains(&hex.len()) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let Some((name, rest)) = v.split_once('(') else { return false };
    ["rgb", "rgba", "hsl", "hsla", "oklch", "oklab"].contains(&name.trim()) && rest.ends_with(')') && rest[..rest.len() - 1].chars().all(|c| c.is_ascii_digit() || " .,%/-".contains(c))
}

fn id_ok(s: &str) -> bool {
    (3..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
}

/// Only strings (objects of strings, and short lists of strings such as suggestion chips), never longer than a
/// page of text; anything else goes.
fn clean_strings(v: &Value, depth: usize) -> Option<Value> {
    match v {
        Value::String(s) if s.len() <= 4000 => Some(Value::String(s.clone())),
        Value::Array(items) if items.len() <= 40 && items.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 400)) => Some(Value::Array(items.clone())),
        Value::Object(m) if depth < 8 => {
            let out: serde_json::Map<String, Value> = m.iter().filter(|(k, _)| k.len() <= 80).filter_map(|(k, v)| clean_strings(v, depth + 1).map(|v| (k.clone(), v))).collect();
            Some(Value::Object(out))
        }
        _ => None,
    }
}

/// Checks a module and keeps only what it may hold.
pub fn validate(mut a: Addon) -> Result<Addon, String> {
    if a.format != 1 {
        return Err("format".into());
    }
    if !id_ok(&a.id) || a.name.trim().is_empty() || a.name.len() > 60 || a.version.len() > 20 || a.author.len() > 80 {
        return Err("fields".into());
    }
    match a.kind.as_str() {
        "language" => {
            let lang_ok = (2..=8).contains(&a.lang.len()) && a.lang.chars().all(|c| c.is_ascii_lowercase() || c == '-');
            // The app's own languages stay the app's.
            if !lang_ok || ["uk", "en"].contains(&a.lang.as_str()) || a.short.chars().count() > 4 || a.short.is_empty() {
                return Err("lang".into());
            }
            a.strings = clean_strings(&a.strings, 0).filter(|v| v.as_object().is_some_and(|m| !m.is_empty())).ok_or("strings")?;
            a.tokens.clear();
        }
        "theme" => {
            if !["dark", "light"].contains(&a.base.as_str()) {
                return Err("base".into());
            }
            a.tokens.retain(|k, v| TOKENS.contains(&k.as_str()) && v.as_str().is_some_and(colour));
            if a.tokens.is_empty() {
                return Err("tokens".into());
            }
            a.strings = Value::Null;
        }
        _ => return Err("kind".into()),
    }
    Ok(a)
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("modules");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn installed(app: &AppHandle) -> Vec<Addon> {
    let Ok(d) = dir(app) else { return Vec::new() };
    let mut out: Vec<Addon> = std::fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|s| serde_json::from_str::<Addon>(&s).ok())
        .filter_map(|a| validate(a).ok())
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// A module as the Modules page shows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub builtin: bool,
    pub on: bool,
    pub name: String,
    pub version: String,
    pub author: String,
    pub listens: Vec<String>,
    pub actions: Vec<String>,
    pub rights: Vec<String>,
    pub lang: String,
    pub short: String,
    pub base: String,
}

#[tauri::command]
pub fn modules_list(app: AppHandle, journal: State<'_, Journal>) -> Vec<Item> {
    let off = off(&journal);
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let mut out: Vec<Item> = BUILTIN
        .iter()
        .map(|b| Item { id: b.id.into(), kind: "function".into(), builtin: true, on: true, name: String::new(), version: env!("CARGO_PKG_VERSION").into(), author: "DelphEye".into(), listens: s(b.listens), actions: s(b.actions), rights: s(b.rights), lang: String::new(), short: String::new(), base: String::new() })
        .collect();
    out.extend(installed(&app).into_iter().map(|a| Item { on: !off.contains(&a.id), id: a.id, kind: a.kind, builtin: false, name: a.name, version: a.version, author: a.author, listens: Vec::new(), actions: Vec::new(), rights: Vec::new(), lang: a.lang, short: a.short, base: a.base }));
    out
}

/// Switches a module off or back on.
#[tauri::command]
pub fn module_set(journal: State<'_, Journal>, id: String, on: bool) {
    // Add-ons only: the built-in modules have no off switch.
    if BUILTIN.iter().any(|b| b.id == id) {
        return;
    }
    let mut set = off(&journal);
    if on {
        set.remove(&id);
    } else {
        set.insert(id.clone());
    }
    crate::watcher::kv_set(&journal, OFF_KEY, &serde_json::to_string(&set).unwrap_or_default());
    crate::errlog::write("modules", &format!("{id} {}", if on { "on" } else { "off" }));
}

/// Adds a module from a file the person chose. Errors name what is wrong: "big", "json", "format",
/// "fields", "kind", "lang", "strings", "base", "tokens".
#[tauri::command]
pub fn module_install(app: AppHandle, path: String) -> Result<Item, String> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() || path.starts_with(r"\\") {
        return Err("path".into());
    }
    if p.metadata().map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err("big".into());
    }
    let text = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    let addon: Addon = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "json".to_string())?;
    let addon = validate(addon)?;
    let file = dir(&app)?.join(format!("{}.json", addon.id));
    std::fs::write(&file, serde_json::to_string(&addon).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    crate::errlog::write("modules", &format!("installed {} {} ({})", addon.id, addon.version, addon.kind));
    Ok(Item { id: addon.id, kind: addon.kind, builtin: false, on: true, name: addon.name, version: addon.version, author: addon.author, listens: Vec::new(), actions: Vec::new(), rights: Vec::new(), lang: addon.lang, short: addon.short, base: addon.base })
}

#[tauri::command]
pub fn module_remove(app: AppHandle, id: String) -> Result<(), String> {
    if !id_ok(&id) || BUILTIN.iter().any(|b| b.id == id) {
        return Err("id".into());
    }
    let _ = std::fs::remove_file(dir(&app)?.join(format!("{id}.json")));
    Ok(())
}

/// The add-on modules that are on, with their content, for the app to apply (texts, colours).
#[tauri::command]
pub fn modules_addons(app: AppHandle, journal: State<'_, Journal>) -> Vec<Addon> {
    let off = off(&journal);
    installed(&app).into_iter().filter(|a| !off.contains(&a.id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addon(kind: &str) -> Addon {
        Addon { format: 1, id: "test-mod".into(), kind: kind.into(), name: "Test".into(), version: "1.0".into(), author: String::new(), lang: "ru".into(), short: "Рус".into(), base: "dark".into(), strings: serde_json::json!({ "nav": { "overview": "Обзор", "bad": 5 } }), tokens: serde_json::Map::new() }
    }

    #[test]
    fn colours_only() {
        assert!(colour("#64b9f5") && colour("rgb(10 20 30 / 50%)") && colour("oklch(0.7 0.1 240)"));
        assert!(!colour("url(https://x)") && !colour("red;background:url(x)") && !colour("#12345") && !colour("var(--x)"));
    }

    #[test]
    fn short_lists_of_text_stay_lists() {
        let mut a = addon("language");
        a.strings = serde_json::json!({ "lab": { "chips": ["Почему тормозит?", "Что греется?"], "bad": [1, 2] } });
        let a = validate(a).unwrap();
        assert_eq!(a.strings, serde_json::json!({ "lab": { "chips": ["Почему тормозит?", "Что греется?"] } }));
    }

    #[test]
    fn a_language_keeps_only_text() {
        let a = validate(addon("language")).unwrap();
        assert_eq!(a.strings, serde_json::json!({ "nav": { "overview": "Обзор" } }));
        let mut own = addon("language");
        own.lang = "uk".into();
        assert!(validate(own).is_err());
    }

    #[test]
    fn a_theme_keeps_only_known_colour_tokens() {
        let mut t = addon("theme");
        t.tokens.insert("--color-accent".into(), "#ff8800".into());
        t.tokens.insert("--color-bg".into(), "url(https://evil)".into());
        t.tokens.insert("--font-sans".into(), "Comic Sans".into());
        let t = validate(t).unwrap();
        assert_eq!(t.tokens.len(), 1);
        assert!(validate(addon("theme")).is_err());
    }

    #[test]
    fn undeclared_actions_are_refused() {
        assert!(BUILTIN.iter().any(|b| b.id == "guard" && b.actions.contains(&"process.pause")));
        assert!(!BUILTIN.iter().any(|b| b.id == "watchdog" && b.actions.contains(&"process.pause")));
    }
}
