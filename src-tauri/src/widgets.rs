//! Desktop widgets (1.2): small live cards on the desktop itself — the PC's state, its load, temperatures, the
//! home, the drives, the Eye, a game's FPS. Each is its own transparent window kept under other windows, at a
//! place the person chose in the editor (or dragged it to on the desktop). The game overlay stays a separate
//! thing, as before.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use crate::journal::Journal;

const KEY: &str = "widgets";
const PREFIX: &str = "widget-";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Style {
    /// "glass" (frosted, Windows' Mica-like), "solid" or "clear" (text only, over the wallpaper).
    pub theme: String,
    /// 0.3–1.
    pub opacity: f64,
    /// A colour for the numbers and rings ("#8ab4ff"); none = the app's accent.
    pub accent: Option<String>,
}

impl Default for Style {
    fn default() -> Self {
        Self { theme: "glass".into(), opacity: 0.92, accent: None }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Widget {
    pub id: String,
    /// "state", "resources", "temp", "home", "disks", "eye", "game".
    pub kind: String,
    /// "s" (square), "m" (wide), "l" (big square).
    pub size: String,
    /// The top-left corner as a share of the screen's work area (0–1), so it stays put when the resolution changes.
    pub x: f64,
    pub y: f64,
    /// The screen, by its name; none or gone = the main one.
    pub monitor: Option<String>,
    pub style: Style,
    /// What a kind lets choose (a drive, which numbers…).
    pub opts: Value,
}

impl Default for Widget {
    fn default() -> Self {
        Self { id: String::new(), kind: "state".into(), size: "s".into(), x: 0.8, y: 0.05, monitor: None, style: Style::default(), opts: Value::Null }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub enabled: bool,
    pub items: Vec<Widget>,
}

/// A widget's size in logical pixels.
pub fn size_of(size: &str) -> (f64, f64) {
    match size {
        "m" => (344.0, 164.0),
        "l" => (344.0, 344.0),
        _ => (164.0, 164.0),
    }
}

pub fn load(app: &AppHandle) -> Layout {
    crate::watcher::kv_get(&app.state::<Journal>(), KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn save(app: &AppHandle, l: &Layout) {
    crate::watcher::kv_set(&app.state::<Journal>(), KEY, &serde_json::to_string(l).unwrap_or_default());
}

/// Ids made safe for a window label: letters, digits and dashes only, and not too long.
fn tidy(l: &mut Layout) {
    for (i, w) in l.items.iter_mut().enumerate() {
        w.id = w.id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect();
        if w.id.is_empty() {
            w.id = format!("w{}{i}", crate::timeline::now());
        }
        w.x = w.x.clamp(0.0, 1.0);
        w.y = w.y.clamp(0.0, 1.0);
        w.style.opacity = w.style.opacity.clamp(0.3, 1.0);
        if !["s", "m", "l"].contains(&w.size.as_str()) {
            w.size = "s".into();
        }
    }
    let mut seen = std::collections::HashSet::new();
    l.items.retain(|w| seen.insert(w.id.clone()));
    l.items.truncate(16);
}

/// The screens: name, work area (physical pixels) and scale — for the editor's picture of the desktop.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    primary: bool,
}

fn screens(app: &AppHandle) -> Vec<(Screen, tauri::Monitor)> {
    let main = app.get_webview_window("main");
    let primary = app.primary_monitor().ok().flatten().and_then(|m| m.name().cloned());
    let list = main.and_then(|w| w.available_monitors().ok()).or_else(|| app.available_monitors().ok()).unwrap_or_default();
    list.into_iter()
        .map(|m| {
            let a = m.work_area();
            let name = m.name().cloned().unwrap_or_default();
            (Screen { primary: Some(&name) == primary.as_ref(), name, x: a.position.x, y: a.position.y, width: a.size.width, height: a.size.height, scale: m.scale_factor() }, m)
        })
        .collect()
}

/// Puts every widget's window where the layout says; makes the missing ones, closes the ones no longer in it.
fn apply(app: &AppHandle, l: &Layout) {
    let all = screens(app);
    let wanted: Vec<String> = if l.enabled { l.items.iter().map(|w| format!("{PREFIX}{}", w.id)).collect() } else { Vec::new() };
    for (label, w) in app.webview_windows() {
        if label.starts_with(PREFIX) && !wanted.contains(&label) {
            let _ = w.close();
        }
    }
    if !l.enabled {
        return;
    }
    for item in &l.items {
        let Some((s, _)) = all.iter().find(|(s, _)| item.monitor.as_deref() == Some(s.name.as_str())).or_else(|| all.iter().find(|(s, _)| s.primary)).or(all.first()) else { continue };
        let (lw, lh) = size_of(&item.size);
        let (pw, ph) = ((lw * s.scale) as u32, (lh * s.scale) as u32);
        let px = s.x + ((s.width.saturating_sub(pw)) as f64 * item.x) as i32;
        let py = s.y + ((s.height.saturating_sub(ph)) as f64 * item.y) as i32;
        let label = format!("{PREFIX}{}", item.id);
        let w = match app.get_webview_window(&label) {
            Some(w) => w,
            None => match WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
                .title("DelphEye widget")
                .inner_size(lw, lh)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_bottom(true)
                .skip_taskbar(true)
                .resizable(false)
                .focused(false)
                .visible(true)
                .build()
            {
                Ok(w) => w,
                Err(e) => {
                    crate::errlog::write("widgets", &format!("window {label}: {e}"));
                    continue;
                }
            },
        };
        let _ = w.set_size(PhysicalSize::new(pw, ph));
        let _ = w.set_position(PhysicalPosition::new(px, py));
        to_bottom(&w);
    }
    let _ = app.emit("widgets:changed", l);
}

/// Under every other window, now: Windows keeps a window "at the bottom" only when the order changes, and a new
/// or moved window stays on top until then (the widgets covered DelphEye's own window).
fn to_bottom(w: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos};
    let _ = w.set_always_on_bottom(true);
    if let Ok(hwnd) = w.hwnd() {
        // SAFETY: the handle is this live window's own.
        unsafe {
            let _ = SetWindowPos(windows::Win32::Foundation::HWND(hwnd.0 as _), Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

/// At launch: the widgets as they were left.
pub fn start(app: &AppHandle) {
    let l = load(app);
    if l.enabled && !l.items.is_empty() {
        apply(app, &l);
    }
}

#[tauri::command]
pub fn widgets_get(app: AppHandle) -> Layout {
    load(&app)
}

#[tauri::command]
pub async fn widgets_set(app: AppHandle, layout: Layout) -> Layout {
    let mut l = layout;
    tidy(&mut l);
    save(&app, &l);
    apply(&app, &l);
    l
}

#[tauri::command]
pub async fn widgets_screens(app: AppHandle) -> Vec<Screen> {
    screens(&app).into_iter().map(|(s, _)| s).collect()
}

/// A widget dragged on the desktop itself: where its window is now becomes its place (and its screen).
#[tauri::command]
pub async fn widgets_moved(app: AppHandle, id: String) -> Option<Layout> {
    let w = app.get_webview_window(&format!("{PREFIX}{id}"))?;
    to_bottom(&w);
    let pos = w.outer_position().ok()?;
    let size = w.outer_size().ok()?;
    let all = screens(&app);
    let (cx, cy) = (pos.x + size.width as i32 / 2, pos.y + size.height as i32 / 2);
    let (s, _) = all.iter().find(|(s, _)| cx >= s.x && cx < s.x + s.width as i32 && cy >= s.y && cy < s.y + s.height as i32).or(all.first())?;
    let mut l = load(&app);
    let item = l.items.iter_mut().find(|i| i.id == id)?;
    item.monitor = Some(s.name.clone());
    item.x = ((pos.x - s.x) as f64 / (s.width.saturating_sub(size.width)).max(1) as f64).clamp(0.0, 1.0);
    item.y = ((pos.y - s.y) as f64 / (s.height.saturating_sub(size.height)).max(1) as f64).clamp(0.0, 1.0);
    save(&app, &l);
    let _ = app.emit("widgets:changed", &l);
    Some(l)
}

/// Arranging on the desktop itself: every widget shows its handles (or stops).
#[tauri::command]
pub fn widgets_edit(app: AppHandle, on: bool) {
    let _ = app.emit("widgets:edit", on);
}

/// A widget's fast numbers: temperatures, the card's load, the game in front and its FPS.
#[tauri::command]
pub fn widgets_tick(app: AppHandle) -> Value {
    let mut v = crate::overlay::tick_json(&app);
    v["game"] = crate::games::current().map(|(name, since)| serde_json::json!({ "name": name, "since": since })).unwrap_or(Value::Null);
    v
}

/// From a widget: open DelphEye at a page, or ask the Eye.
#[tauri::command]
pub fn widgets_open(app: AppHandle, page: Option<String>, ask: Option<String>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit_to("main", "widgets:open", serde_json::json!({ "page": page, "ask": ask }));
}

/// The desktop's wallpaper as a data URL, for the editor's picture of the desktop; none if Windows has none set
/// or it is too big to send.
#[tauri::command]
pub fn widgets_wallpaper() -> Option<String> {
    use base64::Engine;
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let path: String = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Control Panel\Desktop").ok()?.get_value("WallPaper").ok()?;
    let bytes = std::fs::read(&path).ok().filter(|b| b.len() < 12_000_000)?;
    let mime = if path.to_lowercase().ends_with(".png") { "image/png" } else { "image/jpeg" };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_layout_is_tidied() {
        let mut l = Layout { enabled: true, items: vec![Widget { id: "a/b".into(), x: 3.0, y: -1.0, size: "xl".into(), ..Default::default() }, Widget { id: "ab".into(), ..Default::default() }, Widget { id: "".into(), ..Default::default() }] };
        tidy(&mut l);
        assert_eq!(l.items[0].id, "ab");
        assert_eq!((l.items[0].x, l.items[0].y, l.items[0].size.as_str()), (1.0, 0.0, "s"));
        // The second "ab" is the same window: it goes.
        assert_eq!(l.items.len(), 2);
        assert!(!l.items[1].id.is_empty());
    }

    #[test]
    fn sizes() {
        assert_eq!(size_of("s"), (164.0, 164.0));
        assert_eq!(size_of("m").0, size_of("l").0);
    }
}
