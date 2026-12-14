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
    /// The busiest single processor core (%): a game resting on one core shows here, not in the total.
    core_max: Option<f32>,
    /// Video memory and the PC's memory in use (%).
    vram: Option<f32>,
    mem: Option<f32>,
    /// The slowest frame of the second (ms): stutter shows here even when the average holds.
    worst_ms: Option<f32>,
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
    /// Seconds with a frame far slower than the rest (a hitch you feel even when the average holds) — 1.1.
    #[serde(default)]
    pub stutters: u32,
    /// The busiest core at its limit while the card was not (share of seconds, %) — 1.1.
    #[serde(default)]
    pub core_bound_pct: u32,
    /// The card at its limit (share of seconds, %) — 1.1.
    #[serde(default)]
    pub gpu_bound_pct: u32,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Why the frame rate fell in these seconds, from what was measured in them. In order: heat; the card's video
/// memory full; the PC's memory full; another program taking the processor; one core at its limit while the
/// card waits (the commonest reason a game "jumps" with a half-idle card); the whole processor busy; the
/// card at its limit; or unknown.
fn cause_of(part: &[Second], other: Option<(String, f32)>) -> (&'static str, Option<String>) {
    let most = |f: fn(&Second) -> Option<f32>| part.iter().filter_map(f).fold(None, |m: Option<f32>, x| Some(m.map_or(x, |m| m.max(x))));
    let gpu = most(|s| s.gpu);
    if part.iter().any(|s| s.hot) {
        ("heat", None)
    } else if most(|s| s.vram).is_some_and(|v| v >= 95.0) {
        ("vram", None)
    } else if most(|s| s.mem).is_some_and(|m| m >= 92.0) {
        ("memory", None)
    } else if let Some((name, _)) = other.filter(|(_, share)| *share >= 8.0) {
        ("background", Some(name))
    } else if most(|s| s.core_max).is_some_and(|c| c >= 95.0) && part.iter().all(|s| s.cpu < 85.0) && gpu.is_none_or(|g| g < 80.0) {
        ("core", None)
    } else if part.iter().any(|s| s.cpu >= 90.0) {
        ("cpu", None)
    } else if gpu.is_some_and(|g| g >= 97.0) {
        ("gpu", None)
    } else {
        ("unknown", None)
    }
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
                    let (cause, who) = cause_of(part, other);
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
        stutters: s.iter().filter(|x| x.fps.zip(x.worst_ms).is_some_and(|(f, w)| f >= 20.0 && w >= 50.0 && w >= 3.0 * 1000.0 / f)).count() as u32,
        core_bound_pct: share(s, |x| x.core_max.is_some_and(|c| c >= 95.0) && x.gpu.is_none_or(|g| g < 80.0)),
        gpu_bound_pct: share(s, |x| x.gpu.is_some_and(|g| g >= 97.0)),
    }
}

/// The share of seconds (%) where `f` holds.
fn share(s: &[Second], f: impl Fn(&Second) -> bool) -> u32 {
    if s.is_empty() { 0 } else { (s.iter().filter(|x| f(x)).count() * 100 / s.len()) as u32 }
}

/// Why the frame rate of a session jumps, as a page: the main reason with its numbers, then the drops.
pub fn explain(r: &Report, uk: bool) -> String {
    let t = |a: String, b: String| if uk { a } else { b };
    let game = r.name.trim_end_matches(".exe");
    let mut causes: Vec<(&str, u32)> = Vec::new();
    for d in &r.drops {
        match causes.iter_mut().find(|(c, _)| *c == d.cause) {
            Some(x) => x.1 += d.seconds,
            None => causes.push((&d.cause, d.seconds)),
        }
    }
    causes.sort_by(|a, b| b.1.cmp(&a.1));
    let main = causes.first().map(|c| c.0).unwrap_or(if r.core_bound_pct >= 20 { "core" } else if r.gpu_bound_pct >= 30 { "gpu" } else { "" });
    let why = match (main, uk) {
        ("core", true) => format!("гра впирається в **одне ядро процесора** (воно на межі {}% часу), а відеокарта в цей час чекає — тому її навантаження низьке.", r.core_bound_pct),
        ("core", false) => format!("the game rests on **one processor core** (at its limit {}% of the time) while the graphics card waits — which is why the card's load is low.", r.core_bound_pct),
        ("gpu", true) => format!("**відеокарта на межі** ({}% часу): налаштування графіки зависокі для неї.", r.gpu_bound_pct),
        ("gpu", false) => format!("**the graphics card is at its limit** ({}% of the time): the graphics settings are too high for it.", r.gpu_bound_pct),
        ("vram", true) => "**закінчується відеопам'ять**: текстури підвантажуються з оперативної пам'яті.".into(),
        ("vram", false) => "**video memory runs out**: textures are fetched from the PC's memory.".into(),
        ("memory", true) => "**закінчується оперативна пам'ять**: Windows скидає частину на диск.".into(),
        ("memory", false) => "**the PC's memory runs out**: Windows moves part of it to the disk.".into(),
        ("heat", true) => "**процесор гальмує від нагріву**.".into(),
        ("heat", false) => "**the processor slows itself from heat**.".into(),
        ("background", true) => format!("**інша програма** забирає процесор ({}).", r.drops.iter().find_map(|d| d.who.clone()).unwrap_or_default()),
        ("background", false) => format!("**another program** takes the processor ({}).", r.drops.iter().find_map(|d| d.who.clone()).unwrap_or_default()),
        ("cpu", true) => "**увесь процесор завантажений** повністю.".into(),
        ("cpu", false) => "**the whole processor** is fully loaded.".into(),
        (_, true) => "явної причини в замірах немає.".into(),
        (_, false) => "the measurements show no clear reason.".into(),
    };
    let fix = match (main, uk) {
        ("core", true) => "Зменш навантаження на процесор у грі: дальність прорисовки, кількість об'єктів/юнітів, обмеж FPS трохи нижче звичайного; закрий фонові програми. Налаштування графіки відеокарти тут майже не допоможуть.",
        ("core", false) => "Lighten the processor's work in the game: view distance, number of objects or units, cap FPS a little below its usual; close background programs. The card's graphics settings will barely help here.",
        ("gpu", true) => "Знизь роздільну здатність рендеру, тіні, згладжування або увімкни DLSS/FSR.",
        ("gpu", false) => "Lower the render resolution, shadows, anti-aliasing, or turn on DLSS/FSR.",
        ("vram", true) => "Знизь якість текстур на один рівень.",
        ("vram", false) => "Lower texture quality by one step.",
        ("memory", true) => "Закрий браузер та інші важкі програми під час гри.",
        ("memory", false) => "Close the browser and other heavy programs while playing.",
        ("heat", true) => "Почисть систему охолодження й став ноутбук на тверду поверхню.",
        ("heat", false) => "Clean the cooling and put the laptop on a hard surface.",
        ("background", true) | ("cpu", true) => "Закрий програми, що працюють у фоні, на час гри.",
        ("background", false) | ("cpu", false) => "Close programs running in the background while playing.",
        (_, true) => "Зіграй ще раз з DelphEye від адміністратора — тоді FPS міряється точніше.",
        (_, false) => "Play again with DelphEye as administrator — FPS is measured more precisely then.",
    };
    let mut out = t(format!("## FPS у {game}
**Головне:** {why}

| | |
|---|--:|
| Середній FPS | **{}** |
| 1% найгірших | **{}** |
| Процесор / відеокарта | **{}% / {}%** |
| Різкі смикання | **{}** |", r.fps_avg.map(|x| x.to_string()).unwrap_or("—".into()), r.fps_low.map(|x| x.to_string()).unwrap_or("—".into()), r.cpu_avg, r.gpu_avg.map(|x| x.to_string()).unwrap_or("—".into()), r.stutters), format!("## FPS in {game}
**The main thing:** {why}

| | |
|---|--:|
| Average FPS | **{}** |
| 1% lows | **{}** |
| Processor / card | **{}% / {}%** |
| Sharp hitches | **{}** |", r.fps_avg.map(|x| x.to_string()).unwrap_or("—".into()), r.fps_low.map(|x| x.to_string()).unwrap_or("—".into()), r.cpu_avg, r.gpu_avg.map(|x| x.to_string()).unwrap_or("—".into()), r.stutters));
    if r.stutters > 10 && main != "core" {
        out += &t("

> Смикання без падіння середнього FPS — це підвантаження шейдерів чи текстур. Часто минає після перших хвилин гри або після повторного запуску.".into(), "

> Hitches without a lower average are shaders or textures being loaded. They often pass after the first minutes or the next launch.".into());
    }
    out += &t(format!("

### Що зробити
{fix}"), format!("

### What to do
{fix}"));
    out
}

fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(FILE))
}

pub fn load(app: &AppHandle) -> Vec<Report> {
    let all: Vec<Report> = path(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    // Sessions recorded before 1.2.1 for programs that are not games (a browser, a messenger) are not shown.
    all.into_iter().filter(|r| !crate::gamemode::is_app_not_game(&r.name)).collect()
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
    if crate::gamemode::is_app_not_game(&name) {
        return None;
    }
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
        // The busiest core, video memory in use, the PC's memory in use.
        let core_max = frame.as_ref().and_then(|f| f.sensors().filter(|(h, s)| h.kind == "Cpu" && s.kind == "Load" && s.name.starts_with("CPU Core")).map(|(_, s)| s.value).max_by(f64::total_cmp)).map(|x| x as f32);
        let vram = frame.as_ref().and_then(|f| {
            let used = f.sensors().find(|(h, s)| h.kind.starts_with("Gpu") && s.kind == "SmallData" && (s.name == "GPU Memory Used" || s.name == "D3D Dedicated Memory Used")).map(|(_, s)| s.value);
            let total = f.sensors().find(|(h, s)| h.kind.starts_with("Gpu") && s.kind == "SmallData" && (s.name == "GPU Memory Total" || s.name == "D3D Dedicated Memory Total")).map(|(_, s)| s.value);
            used.zip(total).filter(|(_, t)| *t > 0.0).map(|(u, t)| (u / t * 100.0) as f32)
        });
        let mem = crate::monitor::slowdown::memory_load().map(|m| m as f32);
        let worst_ms = fps.as_ref().filter(|f| f.worst_ms > 0.0).map(|f| f.worst_ms as f32);
        let (cpu, other) = crate::processes::peek(|s| {
            let cpu: f32 = s.iter().map(|x| x.cpu).sum();
            let other = s.iter().filter(|x| x.pid != pid && x.name != live.name).max_by(|a, b| a.cpu.total_cmp(&b.cpu)).map(|x| (x.name.clone(), x.cpu));
            (cpu.min(100.0), other)
        });
        if live.secs.len() < MAX_SAMPLES {
            live.secs.push(Second { t, fps: fps.filter(|f| f.fps >= 1.0).map(|f| f.fps as f32), cpu, gpu, cpu_temp, gpu_temp, hot, other, core_max, vram, mem, worst_ms });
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

    #[test]
    fn a_game_on_one_core_is_told() {
        // A steady 130 FPS, then the main core at its limit, the card at 31% and FPS at 50 for ten seconds.
        let mut v: Vec<Second> = (0..40).map(|t| sec(t, 130.0)).collect();
        for t in 40..50 {
            let mut x = sec(t, 50.0);
            x.core_max = Some(100.0);
            x.gpu = Some(31.0);
            x.cpu = 28.0;
            v.push(x);
        }
        let d = drops(&v);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].cause, "core", "{d:?}");
        let r = Report { name: "League of Legends.exe".into(), start: 0, end: 60, minutes: 1, fps_avg: Some(110.0), fps_low: Some(50.0), cpu_avg: 30.0, gpu_avg: Some(40.0), cpu_temp_max: None, gpu_temp_max: None, hot_seconds: 0, drops: d, stutters: 0, core_bound_pct: 20, gpu_bound_pct: 0 };
        let md = explain(&r, true);
        assert!(md.contains("одне ядро") && md.contains("League of Legends"), "{md}");
    }

    fn sec(t: i64, fps: f32) -> Second {
        Second { t, fps: Some(fps), cpu: 40.0, gpu: Some(90.0), cpu_temp: Some(70.0), gpu_temp: Some(65.0), hot: false, other: Some(("discord.exe".into(), 1.0)), core_max: Some(60.0), vram: Some(50.0), mem: Some(60.0), worst_ms: Some(20.0) }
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
