//! The Eye: DelphEye's assistant. It answers about this computer and does things in it - finds games and
//! their mods, makes folders, tidies the Desktop, opens and runs what the person points at. Every change is
//! shown first, confirmed by the person, written to the journal and can be undone.

pub mod act;
pub mod ai;
pub mod causes;
pub mod core;
pub mod doctor;
pub mod prompts;
pub mod report;
pub mod skills;
pub mod context;
pub mod find;
pub mod local;

use std::path::PathBuf;

use serde_json::json;
use tauri::{AppHandle, State};

use crate::journal::Journal;

fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string()) }
}

#[tauri::command]
pub async fn eye_context() -> Result<context::Context, String> {
    blocking(context::now).await
}

#[tauri::command]
pub async fn eye_find(query: String, mods: bool, seen: Option<Vec<(String, String)>>) -> Result<Vec<find::Place>, String> {
    let seen = seen.unwrap_or_default();
    blocking(move || {
        if mods {
            find::mods(&query, &seen)
        } else {
            let mut all = find::recorded(&seen, &query);
            for p in find::find(&query) {
                if !all.iter().any(|x| x.path.eq_ignore_ascii_case(&p.path)) {
                    all.push(p);
                }
            }
            all.truncate(12);
            all
        }
    })
    .await
}

/// One thing inside a folder, for the Eye to say what a folder holds.
#[derive(serde::Serialize)]
pub struct Item {
    name: String,
    dir: bool,
    bytes: u64,
}

/// What a folder holds: its biggest things first, folders sized by a quick look one level down. Only read.
#[tauri::command]
pub async fn eye_list(path: String) -> Result<Vec<Item>, String> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() || path.starts_with(r"\\") || !p.is_dir() {
        return Err("missing".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let size_of = |d: &std::path::Path| -> u64 { std::fs::read_dir(d).into_iter().flatten().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum() };
        let mut items: Vec<Item> = std::fs::read_dir(&p)
            .map_err(|e| e.to_string())?
            .flatten()
            .take(400)
            .filter_map(|e| {
                let m = e.metadata().ok()?;
                let dir = m.is_dir();
                Some(Item { name: e.file_name().to_string_lossy().into_owned(), dir, bytes: if dir { size_of(&e.path()) } else { m.len() } })
            })
            .collect();
        items.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        items.truncate(40);
        Ok(items)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens a folder in Explorer, or shows a file selected in its folder.
#[tauri::command]
pub fn eye_open(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() || path.starts_with(r"\\") || !p.exists() {
        return Err("missing".into());
    }
    let arg = if p.is_dir() { path } else { format!("/select,{path}") };
    std::process::Command::new("explorer.exe").arg(arg).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn eye_mkdirs(journal: State<'_, Journal>, base: String, folders: Vec<String>) -> Result<i64, String> {
    let made = act::mkdirs(&PathBuf::from(&base), &folders)?;
    journal.add("eye", 0, made.len() as u64, 0, &json!({ "action": "mkdirs", "base": base, "made": made })).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn eye_desktop_plan(names: std::collections::HashMap<String, String>) -> Result<Vec<act::Move>, String> {
    let desk = context::known_desktop().ok_or("desktop")?;
    Ok(act::desktop_plan(&desk, act::shared_desktop().as_deref(), &|g| names.get(g).cloned().unwrap_or_else(|| g.to_string())))
}

#[tauri::command]
pub fn eye_desktop_apply(journal: State<'_, Journal>, moves: Vec<act::Move>) -> Result<serde_json::Value, String> {
    let desk = context::known_desktop().ok_or("desktop")?;
    // Only files lying on the Desktop itself, only into a folder right on it. Checked by the exact parent, not
    // by a prefix: "Desktop\..\Windows\x" starts with the Desktop too.
    let shared = act::shared_desktop();
    if moves.iter().any(|m| !act::desktop_move_ok(&desk, shared.as_deref(), &m.from, &m.to)) {
        return Err("outside".into());
    }
    let done = act::apply_moves(&moves);
    let failed = moves.len() - done.len();
    let id = journal.add("eye", 0, done.len() as u64, failed as u64, &json!({ "action": "desktop", "moves": done })).map_err(|e| e.to_string())?;
    // What could not move is almost always the shared Desktop without administrator rights.
    let shared_failed = moves.iter().filter(|m| !done.iter().any(|d| d.from == m.from) && shared.as_deref().is_some_and(|s| std::path::Path::new(&m.from).parent() == Some(s))).count();
    Ok(json!({ "undo": id, "moved": done.len(), "failed": failed, "sharedFailed": shared_failed }))
}

#[tauri::command]
pub fn eye_run(journal: State<'_, Journal>, path: String, admin: bool) -> Result<(), String> {
    act::run(&PathBuf::from(&path), admin)?;
    let _ = journal.add("eye", 0, 1, 0, &json!({ "action": "run", "path": path, "admin": admin }));
    Ok(())
}

/// Takes back an Eye action from the journal.
#[tauri::command]
pub fn eye_undo(journal: State<'_, Journal>, id: i64) -> Result<usize, String> {
    let e = journal.get(id).map_err(|e| e.to_string())?.ok_or("gone")?;
    if e.kind != "eye" {
        return Err("kind".into());
    }
    let d = &e.details;
    let n = match d["action"].as_str() {
        Some("mkdirs") => act::undo_mkdirs(&serde_json::from_value::<Vec<String>>(d["made"].clone()).unwrap_or_default()),
        Some("desktop") => act::undo_moves(&serde_json::from_value::<Vec<act::Move>>(d["moves"].clone()).unwrap_or_default()),
        _ => return Err("cannot".into()),
    };
    let _ = journal.add("eye", 0, n as u64, 0, &json!({ "action": "undo", "of": id }));
    Ok(n)
}

#[tauri::command]
pub fn eye_ai_status() -> serde_json::Value {
    json!({
        "claude": ai::has_key(ai::Provider::Claude), "gpt": ai::has_key(ai::Provider::Gpt),
        "gemini": ai::has_key(ai::Provider::Gemini), "deepseek": ai::has_key(ai::Provider::Deepseek),
    })
}

#[tauri::command]
pub fn eye_ai_key(provider: ai::Provider, key: Option<String>) -> Result<(), String> {
    match key {
        Some(k) if !k.trim().is_empty() => ai::save_key(provider, &k),
        _ => {
            ai::forget_key(provider);
            Ok(())
        }
    }
}

#[tauri::command]
pub async fn eye_ai_models(provider: ai::Provider) -> Result<Vec<String>, String> {
    blocking(move || ai::models(provider)).await?
}

#[tauri::command]
pub async fn eye_ai_chat(provider: ai::Provider, model: String, system: String, messages: Vec<ai::Message>, tools: Vec<ai::Tool>) -> Result<ai::Reply, String> {
    blocking(move || ai::chat(provider, &model, &system, &messages, &tools)).await?
}

#[tauri::command]
pub fn eye_local_status(app: AppHandle) -> local::Status {
    local::status(&app)
}

#[tauri::command]
pub async fn eye_local_install(app: AppHandle) -> Result<(), String> {
    blocking(move || local::install(&app)).await?
}

/// Async: a start may try the card, then fewer layers, then the processor, a few seconds each.
#[tauri::command]
pub async fn eye_local_start(app: AppHandle) -> Result<(), String> {
    blocking(move || local::start(&app)).await?
}

/// Chooses the size of the local model; it is downloaded on the next install.
#[tauri::command]
pub fn eye_local_choose(app: AppHandle, id: String) -> local::Status {
    local::choose(&app, &id);
    local::status(&app)
}

#[tauri::command]
pub fn eye_local_remove(app: AppHandle) {
    local::remove(&app)
}

// ───────────────────────── the Eye's memory ─────────────────────────

/// What the Eye was allowed to remember: short notes about this computer and its person, in one file
/// next to DelphEye's data. Off unless the person turns it on; kept under the size they chose.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct Note {
    pub id: u64,
    pub at: i64,
    pub text: String,
}

fn memory_file(app: &AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let d = app.path().app_local_data_dir().ok()?;
    std::fs::create_dir_all(&d).ok()?;
    Some(d.join("eye-memory.json"))
}

fn notes(app: &AppHandle) -> Vec<Note> {
    memory_file(app).and_then(|f| std::fs::read_to_string(f).ok()).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn eye_memory(app: AppHandle) -> Vec<Note> {
    notes(&app)
}

#[tauri::command]
pub fn eye_remember(app: AppHandle, text: String, limit_mb: u64) -> Result<(), String> {
    let text = text.trim().chars().take(500).collect::<String>();
    if text.is_empty() {
        return Ok(());
    }
    let mut all = notes(&app);
    if all.iter().any(|n| n.text.eq_ignore_ascii_case(&text)) {
        return Ok(());
    }
    let id = all.iter().map(|n| n.id).max().unwrap_or(0) + 1;
    all.push(Note { id, at: crate::timeline::now(), text });
    // Over the chosen size, the oldest notes go first.
    let limit = (limit_mb.clamp(1, 50) * 1_048_576) as usize;
    while serde_json::to_string(&all).map(|s| s.len()).unwrap_or(0) > limit && all.len() > 1 {
        all.remove(0);
    }
    let f = memory_file(&app).ok_or("dir")?;
    std::fs::write(f, serde_json::to_string(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Forgets one note, or all of them when no id is given.
#[tauri::command]
pub fn eye_forget(app: AppHandle, id: Option<u64>) -> Result<(), String> {
    let f = memory_file(&app).ok_or("dir")?;
    match id {
        Some(id) => {
            let all: Vec<Note> = notes(&app).into_iter().filter(|n| n.id != id).collect();
            std::fs::write(f, serde_json::to_string(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        }
        None => {
            let _ = std::fs::remove_file(f);
            Ok(())
        }
    }
}

#[tauri::command]
pub fn eye_local_stop() {
    local::stop()
}
