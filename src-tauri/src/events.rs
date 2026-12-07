//! One stream of everything that happened, from every part of DelphEye that keeps a record: the time
//! machine (programs, drivers, updates, crashes…), what DelphEye itself did (the journal: cleanups, the
//! guard's actions, startup changes), the watcher's alerts, game sessions, new USB devices and programs going
//! online for the first time.
//!
//! Nothing is copied: each part keeps its own records, and this reads them all in one shape, so connections
//! between them ("after this driver both the start and the game got slower") are one query away — for the
//! Overview's "three main things", for the Eye and for the event feed in the Journal.

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::journal::Journal;
use crate::timeline::Timeline;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub at: i64,
    /// "timeline", "action", "alert", "game", "device" or "net".
    pub source: &'static str,
    pub kind: String,
    /// "info", "warn" or "risk".
    pub level: &'static str,
    /// What it is about, in the name people know (a program, a driver, a device).
    pub name: String,
    /// Ready words where the source has them (alerts and the guard's tellings), in both languages.
    pub title_uk: Option<String>,
    pub title_en: Option<String>,
    pub body_uk: Option<String>,
    pub body_en: Option<String>,
    /// The rest, shaped by the source.
    pub data: Value,
}

fn timeline_level(kind: &str) -> &'static str {
    match kind {
        "crash" => "risk",
        "appcrash" | "hang" | "svccrash" | "io" | "alert" => "warn",
        _ => "info",
    }
}

/// Everything between two moments, newest first, at most `limit` items.
pub fn collect(app: &AppHandle, from: i64, to: i64, limit: usize) -> Vec<Item> {
    let mut out: Vec<Item> = Vec::new();
    // The time machine's record of the computer.
    if let Some(line) = app.try_state::<Timeline>() {
        for e in line.events_between(from, to) {
            if e.kind == "recorder" {
                continue;
            }
            out.push(Item {
                at: e.t,
                source: "timeline",
                level: timeline_level(&e.kind),
                name: e.name.clone(),
                kind: e.kind.clone(),
                title_uk: None,
                title_en: None,
                body_uk: None,
                body_en: None,
                data: json!({ "action": e.action, "was": e.was, "now": e.now, "source": e.source, "dayOnly": e.day_only, "detail": e.detail }),
            });
        }
    }
    let journal = app.state::<Journal>();
    // What DelphEye did.
    for e in journal.between(from, to).unwrap_or_default() {
        let action = e.details["action"].as_str().unwrap_or_default().to_string();
        let name = e.details["name"].as_str().map(str::to_string).unwrap_or_else(|| if action.is_empty() { e.kind.clone() } else { action.clone() });
        let level = match (e.kind.as_str(), action.as_str()) {
            ("guard", "ransom") => "risk",
            ("guard", "usb" | "net" | "dll" | "pause" | "autostart" | "proxy" | "restarted") => "warn",
            _ => "info",
        };
        out.push(Item { at: e.at, source: "action", kind: if action.is_empty() { e.kind.clone() } else { format!("{}.{action}", e.kind) }, level, name, title_uk: None, title_en: None, body_uk: None, body_en: None, data: json!({ "id": e.id, "bytes": e.bytes, "files": e.files, "details": e.details }) });
    }
    // The watcher's alerts, worded in both languages.
    let alerts: Vec<(i64, String, String, String)> = journal
        .with(|db| {
            let mut q = db.prepare("SELECT at, kind, level, values_json FROM watcher_alerts WHERE at >= ?1 AND at < ?2 ORDER BY at DESC LIMIT 400")?;
            q.query_map([from, to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect()
        })
        .unwrap_or_default();
    for (at, kind, level, values) in alerts {
        let v: Value = serde_json::from_str(&values).unwrap_or(Value::Null);
        let (tu, bu) = crate::watcher::text::render("uk", &kind, &v);
        let (te, be) = crate::watcher::text::render("en", &kind, &v);
        let level = match level.as_str() {
            "risk" => "risk",
            "warn" => "warn",
            _ => "info",
        };
        let name = v["name"].as_str().unwrap_or_default().to_string();
        out.push(Item { at, source: "alert", kind, level, name, title_uk: Some(tu), title_en: Some(te), body_uk: Some(bu), body_en: Some(be), data: v });
    }
    // Game sessions.
    for g in crate::games::load(app).into_iter().filter(|g| g.end >= from && g.start < to) {
        let level = if g.drops.len() >= 5 || g.hot_seconds >= 60 { "warn" } else { "info" };
        out.push(Item {
            at: g.end,
            source: "game",
            kind: "session".into(),
            level,
            name: g.name.trim_end_matches(".exe").to_string(),
            title_uk: None,
            title_en: None,
            body_uk: None,
            body_en: None,
            data: json!({ "start": g.start, "minutes": g.minutes, "fpsAvg": g.fps_avg, "fpsLow": g.fps_low, "drops": g.drops.len(), "hotSeconds": g.hot_seconds }),
        });
    }
    // Devices seen for the first time.
    for d in crate::security::usb::added_between(&journal, from, to) {
        let level = if crate::security::usb::concern(&d.class, "USB\\").is_some_and(|c| c == "warn") { "warn" } else { "info" };
        out.push(Item { at: d.first, source: "device", kind: d.class.to_lowercase(), level, name: d.name.clone(), title_uk: None, title_en: None, body_uk: None, body_en: None, data: json!({ "class": d.class }) });
    }
    // Programs online for the first time (this run).
    for s in crate::security::netwatch::firsts_between(from, to) {
        out.push(Item {
            at: s.at,
            source: "net",
            kind: if s.why.is_some() { "suspicious".into() } else { "first".into() },
            level: if s.why.is_some() { "warn" } else { "info" },
            name: s.name.clone(),
            title_uk: None,
            title_en: None,
            body_uk: None,
            body_en: None,
            data: json!({ "exe": s.exe, "remote": s.remote, "port": s.port, "why": s.why }),
        });
    }
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out.truncate(limit);
    out
}

/// Everything that happened between two moments (unix seconds), newest first.
#[tauri::command]
pub fn events_list(app: AppHandle, from: i64, to: Option<i64>, limit: Option<usize>, _journal: State<'_, Journal>) -> Vec<Item> {
    collect(&app, from, to.unwrap_or_else(|| crate::timeline::now() + 60), limit.unwrap_or(300).min(2000))
}
