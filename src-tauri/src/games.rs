//! Game sessions: while a game is in front, one light sample a second (frames per second and the slowest
//! frame, temperatures, load, and the busiest program in the background); when the game ends, a short report.
//! How smooth it ran (average and "1% low" FPS), how hot it got, and the moments the frame rate dropped with
//! the likely reason: heat, another program, a busy processor, or unknown.
//!
//! FPS comes from Windows' own frame events, which only administrators can read: without the rights a report
//! still has the time, temperatures and load. Reports are kept in a small file next to DelphEye's data.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// The game must be in front this long for a session to count, seconds.
const MIN_SECONDS: usize = 180;
/// A session ends when the game has not been in front this long (alt-tab and back is still one session).
const AWAY: i64 = 120;
/// At most six hours are kept per session (one sample a second).
const MAX_SAMPLES: usize = 6 * 3600;
const KEEP: usize = 60;
const FILE: &str = "game-sessions.json";

#[derive(Clone, Debug)]
struct Second {
    t: i64,
    fps: Option<f32>,
    cpu: f32,
    gpu: Option<f32>,
    cpu_temp: Option<f32>,
    gpu_temp: Option<f32>,
    hot: bool,
    /// The busiest program other than the game, and its share of the processor.
    other: Option<(String, f32)>,
}

struct Live {
    pid: u32,
    name: String,
    start: i64,
    last_front: i64,
    secs: Vec<Second>,
}

static LIVE: Mutex<Option<Live>> = Mutex::new(None);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Drop {
    pub t: i64,
    /// FPS just before and at the worst of the drop.
    pub from: f32,
    pub to: f32,
    pub seconds: u32,
    /// "heat", "background", "cpu" or "unknown".
    pub cause: String,
    /// The program behind a "background" drop.
    pub who: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub name: String,
    pub start: i64,
    pub end: i64,
    pub minutes: u32,
    pub fps_avg: Option<f32>,
    /// The average of the slowest 1% of seconds: how it felt at its worst.
    pub fps_low: Option<f32>,
    pub cpu_avg: f32,
    pub gpu_avg: Option<f32>,
    pub cpu_temp_max: Option<f32>,
    pub gpu_temp_max: Option<f32>,
    /// Seconds the processor slowed itself from heat.
    pub hot_seconds: u32,
    pub drops: Vec<Drop>,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The frame-rate drops of a session: below 60% of the last half minute's usual rate for two seconds or more.
fn drops(secs: &[Second]) -> Vec<Drop> {
    let mut out: Vec<Drop> = Vec::new();
    let mut window: VecDeque<f32> = VecDeque::new();
    let mut i = 0;
    while i < secs.len() {
        let Some(f) = secs[i].fps else {
            i += 1;
            continue;
        };
        let usual = {
            let mut v: Vec<f32> = window.iter().copied().collect();
            v.sort_by(f32::total_cmp);
            v.get(v.len() / 2).copied()
        };
        match usual {
            Some(u) if window.len() >= 15 && u >= 20.0 && f < u * 0.6 => {
                // Follow the drop to its end.
                let mut j = i;
                let mut low = f;
                while j < secs.len() && secs[j].fps.is_some_and(|x| x < u * 0.6) {
                    low = low.min(secs[j].fps.unwrap_or(low));
                    j += 1;
                }
                if j - i >= 2 {
                    let part = &secs[i..j];
                    let other = part.iter().filter_map(|s| s.other.clone()).max_by(|a, b| a.1.total_cmp(&b.1));
                    let (cause, who) = if part.iter().any(|s| s.hot) {
                        ("heat", None)
                    } else if let Some((name, share)) = other.filter(|(_, share)| *share >= 8.0) {
                        let _ = share;
                        ("background", Some(name))
                    } else if part.iter().any(|s| s.cpu >= 90.0) {
                        ("cpu", None)
                    } else {
                        ("unknown", None)
                    };
                    let d = Drop { t: secs[i].t, from: u.round(), to: low.round(), seconds: (j - i) as u32, cause: cause.into(), who };
                    // Drops close together are one.
                    match out.last_mut() {
                        Some(last) if d.t - last.t <= 20 => {
                            last.to = last.to.min(d.to);
                            last.seconds += d.seconds;
                            if last.cause == "unknown" {
                                last.cause = d.cause;
                                last.who = d.who;
                            }
                        }
                        _ => out.push(d),
                    }
                }
                i = j.max(i + 1);
                continue;
            }
            _ => {}
        }
        window.push_back(f);
        if window.len() > 30 {
            window.pop_front();
        }
        i += 1;
    }
    out
}

fn report(live: &Live) -> Report {
    let s = &live.secs;
    let n = s.len().max(1) as f32;
    let mut fps: Vec<f32> = s.iter().filter_map(|x| x.fps).collect();
    let fps_avg = (!fps.is_empty()).then(|| (fps.iter().sum::<f32>() / fps.len() as f32).round());
    fps.sort_by(f32::total_cmp);
    let low_n = (fps.len() / 100).max(1);
    let fps_low = (fps.len() >= 60).then(|| (fps[..low_n].iter().sum::<f32>() / low_n as f32).round());
    let gpus: Vec<f32> = s.iter().filter_map(|x| x.gpu).collect();
    let max = |f: fn(&Second) -> Option<f32>| s.iter().filter_map(f).max_by(f32::total_cmp);
    let mut d = drops(s);
    // The worst five, in time order.
    d.sort_by(|a, b| (b.from - b.to).total_cmp(&(a.from - a.to)));
    d.truncate(5);
    d.sort_by_key(|x| x.t);
    Report {
        name: live.name.clone(),
        start: live.start,
        end: live.last_front,
        minutes: ((live.last_front - live.start) / 60).max(1) as u32,
        fps_avg,
        fps_low,
        cpu_avg: (s.iter().map(|x| x.cpu).sum::<f32>() / n).round(),
        gpu_avg: (!gpus.is_empty()).then(|| (gpus.iter().sum::<f32>() / gpus.len() as f32).round()),
        cpu_temp_max: max(|x| x.cpu_temp).map(f32::round),
        gpu_temp_max: max(|x| x.gpu_temp).map(f32::round),
        hot_seconds: s.iter().filter(|x| x.hot).count() as u32,
        drops: d,
    }
}

fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(FILE))
}

pub fn load(app: &AppHandle) -> Vec<Report> {
    path(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(app: &AppHandle, r: &Report) {
    let mut all = load(app);
    all.insert(0, r.clone());
    all.truncate(KEEP);
    if let (Some(p), Ok(json)) = (path(app), serde_json::to_vec(&all)) {
        let _ = std::fs::write(p, json);
    }
}

fn finish(app: &AppHandle, live: Live) {
    if live.secs.len() < MIN_SECONDS {
        return;
    }
    let r = report(&live);
    save(app, &r);
    crate::errlog::write("games", &format!("session of {}: {} min", r.name, r.minutes));
    let _ = app.emit("game:session", &r);
    // A line on the island when it is on screen; no Windows notification for this.
    let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    let fps = r.fps_avg.map(|f| format!("{f} FPS")).unwrap_or_default();
    let (title, body) = if uk {
        (format!("Сесія: {} · {} хв", r.name.trim_end_matches(".exe"), r.minutes), format!("{fps}{}{}", r.cpu_temp_max.map(|t| format!(" · до {t} °C")).unwrap_or_default(), if r.drops.is_empty() { " · без просідань".into() } else { format!(" · просідань: {}", r.drops.len()) }))
    } else {
        (format!("Session: {} · {} min", r.name.trim_end_matches(".exe"), r.minutes), format!("{fps}{}{}", r.cpu_temp_max.map(|t| format!(" · up to {t} °C")).unwrap_or_default(), if r.drops.is_empty() { " · no drops".into() } else { format!(" · drops: {}", r.drops.len()) }))
    };
    crate::overlay::alert(app, "game", "info", &title, &body);
}

/// The program in front is a game: from a game library's folder, or showing frames full screen.
fn game_in_front(fps_seen: bool) -> Option<(u32, String)> {
    let pid = crate::overlay::fps::foreground_pid()?;
    if pid == std::process::id() {
        return None;
    }
    let name = crate::processes::peek(|s| s.iter().find(|x| x.pid == pid).map(|x| x.name.clone()))?;
    (crate::timeline::is_game(pid) || (fps_seen && crate::gamemode::full_screen())).then_some((pid, name))
}

fn tick(app: &AppHandle) {
    let fps = crate::overlay::fps::current();
    let front = game_in_front(fps.as_ref().is_some_and(|f| f.fps >= 5.0));
    let t = now();
    let mut slot = LIVE.lock().unwrap();
    if let Some((pid, name)) = front {
        if slot.as_ref().is_some_and(|l| l.pid != pid) {
            if let Some(old) = slot.take() {
                finish(app, old);
            }
        }
        let live = slot.get_or_insert_with(|| Live { pid, name, start: t, last_front: t, secs: Vec::new() });
        live.last_front = t;
        let frame = app.state::<crate::monitor::MonitorState>().sensors.latest();
        let cpu_temp = frame.as_ref().and_then(|f| f.cpu_temp()).filter(|x| *x > 0.0 && *x < 130.0).map(|x| x as f32);
        let gpu_temp = frame.as_ref().and_then(|f| f.gpu_temp()).filter(|x| *x > 0.0 && *x < 130.0).map(|x| x as f32);
        let gpu = frame.as_ref().and_then(|f| f.sensors().filter(|(h, s)| h.kind.starts_with("Gpu") && s.kind == "Load" && (s.name == "GPU Core" || s.name == "D3D 3D")).map(|(_, s)| s.value).max_by(f64::total_cmp)).map(|x| x as f32);
        let hot = frame.as_ref().and_then(|f| f.throttle.as_ref()).is_some_and(|th| matches!(th.state, crate::monitor::throttle::State::Thermal));
        let (cpu, other) = crate::processes::peek(|s| {
            let cpu: f32 = s.iter().map(|x| x.cpu).sum();
            let other = s.iter().filter(|x| x.pid != pid && x.name != live.name).max_by(|a, b| a.cpu.total_cmp(&b.cpu)).map(|x| (x.name.clone(), x.cpu));
            (cpu.min(100.0), other)
        });
        if live.secs.len() < MAX_SAMPLES {
            live.secs.push(Second { t, fps: fps.filter(|f| f.fps >= 1.0).map(|f| f.fps as f32), cpu, gpu, cpu_temp, gpu_temp, hot, other });
        }
    } else if slot.as_ref().is_some_and(|l| t - l.last_front > AWAY) {
        if let Some(old) = slot.take() {
            finish(app, old);
        }
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            tick(&app);
        }
    });
}

/// The game being played now and for how many minutes.
pub fn current() -> Option<(String, i64)> {
    LIVE.lock().unwrap().as_ref().map(|l| (l.name.clone(), (l.last_front - l.start) / 60))
}

/// Writes the session in progress when DelphEye closes.
pub fn close(app: &AppHandle) {
    if let Some(live) = LIVE.lock().unwrap().take() {
        finish(app, live);
    }
}

#[tauri::command]
pub fn games_sessions(app: AppHandle, limit: Option<usize>) -> Vec<Report> {
    let mut all = load(&app);
    all.truncate(limit.unwrap_or(KEEP));
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sec(t: i64, fps: f32) -> Second {
        Second { t, fps: Some(fps), cpu: 40.0, gpu: Some(90.0), cpu_temp: Some(70.0), gpu_temp: Some(65.0), hot: false, other: Some(("discord.exe".into(), 1.0)) }
    }

    #[test]
    fn a_steady_game_has_no_drops() {
        let s: Vec<Second> = (0..300).map(|t| sec(t, 120.0 + (t % 5) as f32)).collect();
        assert!(drops(&s).is_empty());
    }

    #[test]
    fn a_drop_is_found_with_its_cause() {
        let mut s: Vec<Second> = (0..120).map(|t| sec(t, 120.0)).collect();
        for x in &mut s[60..65] {
            x.fps = Some(40.0);
            x.other = Some(("steamwebhelper.exe".into(), 25.0));
        }
        for x in &mut s[100..104] {
            x.fps = Some(50.0);
            x.hot = true;
        }
        let d = drops(&s);
        assert_eq!(d.len(), 2);
        assert_eq!((d[0].cause.as_str(), d[0].who.as_deref(), d[0].from, d[0].to), ("background", Some("steamwebhelper.exe"), 120.0, 40.0));
        assert_eq!(d[1].cause, "heat");
    }

    #[test]
    fn one_slow_second_is_not_a_drop() {
        let mut s: Vec<Second> = (0..120).map(|t| sec(t, 120.0)).collect();
        s[70].fps = Some(30.0);
        assert!(drops(&s).is_empty());
    }

    #[test]
    fn the_report_counts_the_slowest_one_percent() {
        let mut s: Vec<Second> = (0..400).map(|t| sec(t, 100.0)).collect();
        for x in &mut s[..4] {
            x.fps = Some(20.0);
        }
        let r = report(&Live { pid: 1, name: "game.exe".into(), start: 0, last_front: 400, secs: s });
        assert_eq!((r.fps_low, r.minutes, r.cpu_temp_max), (Some(20.0), 6, Some(70.0)));
    }
}
