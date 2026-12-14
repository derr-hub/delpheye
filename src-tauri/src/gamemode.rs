//! Game mode: while a game (or anything else) fills the screen, DelphEye steps back. Its own priority drops,
//! the daily updates and the time machine's slow looks wait, and alerts that can wait are held and told in
//! one line when the game ends. Protection keeps working as always: threats are still told at once.
//!
//! "Fills the screen" is Windows' own answer (`SHQueryUserNotificationState`): a full-screen Direct3D game,
//! or a full-screen app in "busy" or presentation mode, which covers borderless games too.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::journal::Journal;

const KEY: &str = "gamemode";
/// How often the screen is looked at.
const TICK: Duration = Duration::from_secs(4);
/// A short alt-tab does not end game mode: it ends after the screen has been free this long.
const LINGER: Duration = Duration::from_secs(20);

static ACTIVE: AtomicBool = AtomicBool::new(false);
static HELD: AtomicU32 = AtomicU32::new(0);
static SINCE: Mutex<Option<Instant>> = Mutex::new(None);

/// Whether something fills the screen right now: a game, a full-screen video, a presentation.
pub fn full_screen() -> bool {
    use windows::Win32::UI::Shell::{QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState};
    // SAFETY: no arguments; only returns a value.
    let state = unsafe { SHQueryUserNotificationState() };
    if state.as_ref().is_ok_and(|s| *s == QUNS_RUNNING_D3D_FULL_SCREEN) {
        return !front_is_app();
    }
    // "Busy" is also Windows' "do not disturb" and a presentation: it counts only when the window in front
    // really fills its screen and is not an ordinary program (a browser, a messenger, an editor).
    state.is_ok_and(|s| s == QUNS_BUSY || s == QUNS_PRESENTATION_MODE) && front_fills_screen() && !front_is_app()
}

/// Programs that fill the screen without being games: browsers, messengers, editors, players, DelphEye itself.
const NOT_GAMES: &[&str] = &[
    "chrome", "msedge", "firefox", "brave", "opera", "opera_gx", "vivaldi", "zen", "arc", "yandex", "telegram", "discord", "slack", "teams", "ms-teams",
    "zoom", "whatsapp", "viber", "signal", "skype", "claude", "chatgpt", "code", "cursor", "codex", "windsurf", "devenv", "rider64", "idea64", "pycharm64",
    "webstorm64", "clion64", "studio64", "notepad", "notepad++", "obsidian", "notion", "spotify", "vlc", "mpc-hc64", "mpc-be64", "potplayermini64", "wmplayer",
    "video.ui", "photos", "microsoft.photos", "acrobat", "acrord32", "winword", "excel", "powerpnt", "outlook", "olk", "onenote", "explorer", "delpheye",
    "wallpaper32", "wallpaper64", "ui32", "obs64", "steamwebhelper", "steam", "epicgameslauncher", "riotclientux", "riotclientservices", "battle.net",
    "galaxyclient", "eadesktop", "ubisoftconnect", "applicationframehost", "searchhost", "shellexperiencehost", "msedgewebview2", "phoneexperiencehost",
    "lockapp", "filmora", "wondershare filmora", "premiere pro", "afterfx", "photoshop", "blender", "figma", "postman", "windowsterminal", "powershell",
];

/// A program by its file name ("chrome.exe" or a full path) that is never counted as a game.
pub fn is_app_not_game(name: &str) -> bool {
    let n = name.rsplit(['\\', '/']).next().unwrap_or(name).to_lowercase();
    NOT_GAMES.contains(&n.trim_end_matches(".exe"))
}

/// The window in front belongs to a Chromium or Electron program (Chrome, Edge, Discord, Claude, VS Code…) or to
/// a program from the list above.
pub fn front_is_app() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId};
    // SAFETY: reads the foreground window's class name and process id into local buffers.
    unsafe {
        let w = GetForegroundWindow();
        let mut buf = [0u16; 128];
        let n = GetClassNameW(w, &mut buf);
        let class = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        if class.starts_with("Chrome_WidgetWin") || class == "MozillaWindowClass" || class == "CabinetWClass" {
            return true;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(w, Some(&mut pid));
        pid == std::process::id() || crate::processes::peek(|s| s.iter().find(|x| x.pid == pid).map(|x| is_app_not_game(&x.name))).unwrap_or(false)
    }
}

/// The window in front covers its whole monitor (taskbar included), as a full-screen game does.
fn front_fills_screen() -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};
    // SAFETY: reads the foreground window's rectangle and its monitor's into local structs.
    unsafe {
        let w = GetForegroundWindow();
        let mut r = RECT::default();
        if GetWindowRect(w, &mut r).is_err() {
            return false;
        }
        let m = MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(m, &mut mi).as_bool() {
            return false;
        }
        let s = mi.rcMonitor;
        r.left <= s.left && r.top <= s.top && r.right >= s.right && r.bottom >= s.bottom
    }
}

/// Whether game mode is on right now.
pub fn active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

/// Whether the person lets game mode switch on by itself (on unless they turned it off).
fn allowed(j: &Journal) -> bool {
    crate::watcher::kv_get(j, KEY).as_deref() != Some("off")
}

/// An alert that can wait is held while a game runs; returns true when it was held instead of shown.
pub fn hold(kind: &str, level: &str) -> bool {
    // Threats and the guard's actions are never held; neither is anything the person must act on now.
    if !active() || level == "risk" || matches!(kind, "guard" | "threat" | "heat") {
        return false;
    }
    HELD.fetch_add(1, Ordering::Relaxed);
    true
}

fn own_priority(low: bool) {
    use windows::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, NORMAL_PRIORITY_CLASS, SetPriorityClass};
    // SAFETY: changes the priority class of this process only.
    unsafe {
        let _ = SetPriorityClass(GetCurrentProcess(), if low { BELOW_NORMAL_PRIORITY_CLASS } else { NORMAL_PRIORITY_CLASS });
    }
}

fn set(app: &AppHandle, on: bool) {
    if ACTIVE.swap(on, Ordering::SeqCst) == on {
        return;
    }
    own_priority(on);
    *SINCE.lock().unwrap() = on.then(Instant::now);
    crate::errlog::write("gamemode", if on { "on: something fills the screen" } else { "off" });
    let _ = app.emit("gamemode", status(app));
    if !on {
        let held = HELD.swap(0, Ordering::SeqCst);
        if held > 0 {
            let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
            let (title, body) = if uk {
                ("Поки ти грав".to_string(), format!("Відкладених сповіщень: {held}. Їх видно в «Наглядачі»."))
            } else {
                ("While you played".to_string(), format!("Alerts held back: {held}. They are in the Watcher."))
            };
            if !crate::overlay::alert(app, "gamemode", "info", &title, &body) {
                use tauri_plugin_notification::NotificationExt;
                let _ = app.notification().builder().title(&title).body(&body).show();
            }
        }
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut free_since: Option<Instant> = None;
        loop {
            std::thread::sleep(TICK);
            let wanted = allowed(&app.state::<Journal>());
            let full = wanted && full_screen();
            if full {
                free_since = None;
                set(&app, true);
            } else if active() {
                // Off only after the screen has stayed free a little while, or at once when switched off.
                let since = *free_since.get_or_insert_with(Instant::now);
                if !wanted || since.elapsed() >= LINGER {
                    free_since = None;
                    set(&app, false);
                }
            }
        }
    });
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The person lets it switch on by itself.
    on: bool,
    /// It is on right now.
    active: bool,
    /// Minutes it has been on.
    minutes: u64,
    /// Alerts held back so far.
    held: u32,
}

fn status(app: &AppHandle) -> Status {
    Status {
        on: allowed(&app.state::<Journal>()),
        active: active(),
        minutes: SINCE.lock().unwrap().map_or(0, |t| t.elapsed().as_secs() / 60),
        held: HELD.load(Ordering::Relaxed),
    }
}

#[tauri::command]
pub fn gamemode_status(app: AppHandle) -> Status {
    status(&app)
}

#[tauri::command]
pub fn gamemode_set(app: AppHandle, journal: State<'_, Journal>, on: bool) -> Status {
    let _ = journal;
    switch(&app, on);
    status(&app)
}

/// Game mode allowed (it comes on by itself in full screen) or off — from the settings or the phone.
pub fn switch(app: &AppHandle, on: bool) {
    crate::watcher::kv_set(&app.state::<Journal>(), KEY, if on { "auto" } else { "off" });
    if !on {
        set(app, false);
    }
}

/// Whether game mode may come on by itself.
pub fn allowed_now(app: &AppHandle) -> bool {
    allowed(&app.state::<Journal>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threats_are_never_held() {
        ACTIVE.store(true, Ordering::SeqCst);
        assert!(!hold("guard", "warn"));
        assert!(!hold("threat", "info"));
        assert!(!hold("autostart", "risk"));
        assert!(hold("weekly", "info"));
        assert!(hold("device", "warn"));
        ACTIVE.store(false, Ordering::SeqCst);
        assert!(!hold("weekly", "info"), "nothing is held outside a game");
        HELD.store(0, Ordering::SeqCst);
    }
}
