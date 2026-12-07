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
    unsafe { SHQueryUserNotificationState() }.is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_BUSY || s == QUNS_PRESENTATION_MODE)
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
