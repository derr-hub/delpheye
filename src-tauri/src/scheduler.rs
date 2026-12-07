//! One schedule for DelphEye's background work instead of a thread and a sleep loop per module. Each job
//! says how often it runs and whether it is heavy (reads a lot, starts installers, scans). The schedule knows
//! the computer's moment — a game in front, running on battery, the processor already busy — and holds heavy
//! jobs until it passes; light ones (an alert check) always run. Game mode is just one of these rules.
//!
//! Real-time parts (the guard, the reflex, the network and file shields, game sampling) stay on their own:
//! they react to Windows' events in milliseconds and are not "jobs".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::AppHandle;

type Run = Arc<dyn Fn(&AppHandle) + Send + Sync>;

struct Job {
    name: &'static str,
    every: Duration,
    heavy: bool,
    next: Instant,
    last_run: Option<i64>,
    last_ms: u64,
    runs: u64,
    busy: Arc<AtomicBool>,
    waiting: Option<&'static str>,
    run: Run,
}

static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());
static STARTED: AtomicBool = AtomicBool::new(false);

/// Adds a job: first run after `first`, then every `every`. A heavy job runs on its own thread so a long one
/// never holds the light ones; the same job never runs twice at once.
pub fn add(name: &'static str, first: Duration, every: Duration, heavy: bool, run: impl Fn(&AppHandle) + Send + Sync + 'static) {
    JOBS.lock().unwrap().push(Job { name, every, heavy, next: Instant::now() + first, last_run: None, last_ms: 0, runs: 0, busy: Arc::new(AtomicBool::new(false)), waiting: None, run: Arc::new(run) });
}

/// Why heavy work should wait now, if it should.
pub fn hold_reason(game: bool, on_battery: bool, battery_saver: bool, cpu: f32) -> Option<&'static str> {
    if game {
        Some("game")
    } else if battery_saver {
        Some("saver")
    } else if on_battery {
        Some("battery")
    } else if cpu >= 85.0 {
        Some("busy")
    } else {
        None
    }
}

fn moment() -> Option<&'static str> {
    let power = crate::monitor::power_status();
    let cpu = crate::history::latest().map(|(c, _)| c).unwrap_or(0.0);
    hold_reason(crate::gamemode::active(), power.mains == Some(false), power.saver, cpu)
}

/// Heavy work never waits longer than this: a computer that is always busy still gets its checks.
const LONGEST_WAIT: Duration = Duration::from_secs(6 * 3600);

pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let now = Instant::now();
            let hold = moment();
            let due: Vec<(Run, Arc<AtomicBool>, bool, &'static str)> = {
                let mut jobs = JOBS.lock().unwrap();
                jobs.iter_mut()
                    .filter(|j| j.next <= now && !j.busy.load(Ordering::SeqCst))
                    .filter_map(|j| {
                        if j.heavy {
                            if let Some(r) = hold {
                                // Held, unless it has waited too long already.
                                if now.duration_since(j.next) < LONGEST_WAIT {
                                    j.waiting = Some(r);
                                    return None;
                                }
                            }
                        }
                        j.waiting = None;
                        j.next = now + j.every;
                        j.busy.store(true, Ordering::SeqCst);
                        Some((j.run.clone(), j.busy.clone(), j.heavy, j.name))
                    })
                    .collect()
            };
            for (run, busy, heavy, name) in due {
                let app = app.clone();
                let work = move || {
                    let t = Instant::now();
                    run(&app);
                    let ms = t.elapsed().as_millis() as u64;
                    busy.store(false, Ordering::SeqCst);
                    if let Some(j) = JOBS.lock().unwrap().iter_mut().find(|j| j.name == name) {
                        j.last_run = Some(crate::timeline::now());
                        j.last_ms = ms;
                        j.runs += 1;
                    }
                };
                if heavy {
                    std::thread::spawn(work);
                } else {
                    work();
                }
            }
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub name: &'static str,
    pub every_secs: u64,
    pub heavy: bool,
    pub last_run: Option<i64>,
    pub last_ms: u64,
    pub runs: u64,
    pub running: bool,
    /// Seconds until the next run (0 when due or held).
    pub next_in: u64,
    /// Why it is held now: "game", "battery", "saver" or "busy".
    pub waiting: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub jobs: Vec<JobView>,
    /// What holds heavy work right now, if anything.
    pub hold: Option<&'static str>,
}

#[tauri::command]
pub fn scheduler_status() -> View {
    let now = Instant::now();
    let jobs = JOBS
        .lock()
        .unwrap()
        .iter()
        .map(|j| JobView {
            name: j.name,
            every_secs: j.every.as_secs(),
            heavy: j.heavy,
            last_run: j.last_run,
            last_ms: j.last_ms,
            runs: j.runs,
            running: j.busy.load(Ordering::SeqCst),
            next_in: j.next.saturating_duration_since(now).as_secs(),
            waiting: j.waiting,
        })
        .collect();
    View { jobs, hold: moment() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_holds_heavy_work() {
        assert_eq!(hold_reason(true, false, false, 10.0), Some("game"));
        assert_eq!(hold_reason(false, true, false, 10.0), Some("battery"));
        assert_eq!(hold_reason(false, true, true, 10.0), Some("saver"));
        assert_eq!(hold_reason(false, false, false, 92.0), Some("busy"));
        assert_eq!(hold_reason(false, false, false, 30.0), None);
    }
}
