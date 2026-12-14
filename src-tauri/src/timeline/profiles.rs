//! Game profiles: every game played over the last months, from the time machine's own record (which programs
//! ran and were in front, and the minute-by-minute FPS and temperatures). For each game: its sessions, how it
//! ran on average, and whether it has got slower or faster lately, with the changes that came in between
//! (a driver, a Windows update, the game's own update) as the first places to look.

use serde::Serialize;

use super::{Event, Reading, Timeline, programs};

/// A run shorter than this in front is not a session.
const MIN_FRONT: i64 = 120;
/// Runs of one game closer than this are one session (a restart, a crash and back).
const JOIN: i64 = 600;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub start: i64,
    pub end: i64,
    /// Minutes the game was in front.
    pub minutes: i64,
    pub fps: Option<f64>,
    pub fps_low: Option<f64>,
    pub cpu_temp: Option<f64>,
    pub gpu_temp: Option<f64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Suspect {
    pub t: i64,
    /// "driver", "update" (Windows) or "program" (the game's own update or a new program).
    pub kind: String,
    pub name: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Trend {
    /// The latest sessions against the usual, percent (negative: slower).
    pub change: i64,
    /// The first of the latest sessions.
    pub since: i64,
    pub suspects: Vec<Suspect>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub name: String,
    pub title: Option<String>,
    pub hours: f64,
    pub fps: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub sessions: Vec<Session>,
    pub trend: Option<Trend>,
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// One session from its runs' minutes: only minutes that measured frames say what the game ran at.
fn session(start: i64, end: i64, front: i64, readings: &[Reading]) -> Session {
    let fps: Vec<f64> = readings.iter().filter_map(|r| r.fps).collect();
    let max = |f: fn(&Reading) -> Option<f64>| readings.iter().filter_map(f).max_by(f64::total_cmp);
    Session {
        start,
        end,
        minutes: (front / 60).max(1),
        fps: (!fps.is_empty()).then(|| round1(fps.iter().sum::<f64>() / fps.len() as f64)),
        fps_low: readings.iter().filter_map(|r| r.fps_low).min_by(f64::total_cmp).map(round1),
        cpu_temp: max(|r| r.cpu_temp_max.or(r.cpu_temp)).map(round1),
        gpu_temp: max(|r| r.gpu_temp).map(round1),
    }
}

/// Slower or faster lately: the last three sessions with FPS against the median of the ones before.
pub fn trend(sessions: &[Session], events: &[Event]) -> Option<Trend> {
    let with: Vec<&Session> = sessions.iter().filter(|s| s.fps.is_some()).collect();
    if with.len() < 5 {
        return None;
    }
    let (earlier, recent) = with.split_at(with.len() - 3);
    let mut usual: Vec<f64> = earlier.iter().rev().take(10).filter_map(|s| s.fps).collect();
    usual.sort_by(f64::total_cmp);
    let usual = usual[usual.len() / 2];
    let now = recent.iter().filter_map(|s| s.fps).sum::<f64>() / recent.len() as f64;
    let change = ((now / usual - 1.0) * 100.0).round() as i64;
    if change.abs() < 12 {
        return None;
    }
    let (from, to) = (earlier.last()?.end, recent.first()?.start);
    let suspects = events
        .iter()
        .filter(|e| e.t > from && e.t <= to && matches!(e.kind.as_str(), "driver" | "update") || (e.t > from && e.t <= to && e.kind == "program" && e.action == "changed"))
        .take(5)
        .map(|e| Suspect { t: e.t, kind: e.kind.clone(), name: e.name.rsplit('|').next().unwrap_or(&e.name).replace('_', " ") })
        .collect();
    Some(Trend { change, since: recent.first()?.start, suspects })
}

pub fn profiles(line: &Timeline, from: i64, to: i64) -> Vec<Profile> {
    let mut runs = line.with(|db| programs::load(db, from, to)).unwrap_or_default();
    runs.extend(line.runs.lock().unwrap().iter().cloned());
    runs.extend(programs::with(|t| t.going()));
    runs.retain(|r| (r.game || programs::in_game_folder(&r.exe)) && !crate::gamemode::is_app_not_game(&r.exe) && r.front >= MIN_FRONT);
    runs.sort_by_key(|r| r.start);
    runs.dedup_by(|b, a| a.exe == b.exe && a.start == b.start);

    let mut by_game: Vec<(String, Option<String>, Vec<programs::Run>)> = Vec::new();
    for r in runs {
        let key = r.name.to_lowercase();
        match by_game.iter_mut().find(|(k, ..)| *k == key) {
            Some((_, title, list)) => {
                if title.is_none() {
                    *title = r.title.clone();
                }
                list.push(r);
            }
            None => by_game.push((key, r.title.clone(), vec![r])),
        }
    }
    let events = line.events(from, to);
    let mut out: Vec<Profile> = by_game
        .into_iter()
        .map(|(name, title, list)| {
            // Runs close together are one session.
            let mut joined: Vec<(i64, i64, i64)> = Vec::new();
            for r in &list {
                match joined.last_mut() {
                    Some(last) if r.start - last.1 <= JOIN => {
                        last.1 = last.1.max(r.end);
                        last.2 += r.front;
                    }
                    _ => joined.push((r.start, r.end, r.front)),
                }
            }
            let sessions: Vec<Session> = joined.into_iter().map(|(s, e, f)| session(s, e, f, &line.readings(s, e + 60))).collect();
            let fps: Vec<f64> = sessions.iter().filter_map(|s| s.fps).collect();
            let max = |f: fn(&Session) -> Option<f64>| sessions.iter().filter_map(f).max_by(f64::total_cmp);
            Profile {
                trend: trend(&sessions, &events),
                hours: round1(sessions.iter().map(|s| s.minutes).sum::<i64>() as f64 / 60.0),
                fps: (!fps.is_empty()).then(|| round1(fps.iter().sum::<f64>() / fps.len() as f64)),
                cpu_temp_max: max(|s| s.cpu_temp),
                gpu_temp_max: max(|s| s.gpu_temp),
                sessions: sessions.into_iter().rev().take(40).rev().collect(),
                name,
                title,
            }
        })
        .collect();
    out.sort_by(|a, b| b.sessions.last().map(|s| s.end).cmp(&a.sessions.last().map(|s| s.end)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(start: i64, fps: f64) -> Session {
        Session { start, end: start + 3600, minutes: 60, fps: Some(fps), fps_low: None, cpu_temp: None, gpu_temp: None }
    }

    fn ev(t: i64, kind: &str, action: &str, name: &str) -> Event {
        Event { t, kind: kind.into(), action: action.into(), name: name.into(), was: None, now: None, source: "windows".into(), day_only: false, detail: None, uniq: String::new() }
    }

    #[test]
    fn a_slower_game_names_what_changed_in_between() {
        let sessions: Vec<Session> = [120.0, 118.0, 121.0, 119.0, 95.0, 97.0, 96.0].iter().enumerate().map(|(i, f)| s(i as i64 * 86_400, *f)).collect();
        let events = vec![ev(3 * 86_400 + 7200, "driver", "changed", "NVIDIA|Display|nvlddmkm"), ev(86_400 * 10, "driver", "changed", "later")];
        let t = trend(&sessions, &events).unwrap();
        assert_eq!(t.change, -20);
        assert_eq!(t.suspects.len(), 1);
        assert_eq!(t.suspects[0].name, "nvlddmkm");
    }

    #[test]
    fn small_swings_are_not_a_trend() {
        let sessions: Vec<Session> = [120.0, 110.0, 125.0, 118.0, 112.0, 115.0, 119.0].iter().enumerate().map(|(i, f)| s(i as i64 * 86_400, *f)).collect();
        assert!(trend(&sessions, &[]).is_none());
    }

    #[test]
    fn a_few_sessions_say_nothing_yet() {
        let sessions: Vec<Session> = [120.0, 60.0, 60.0].iter().enumerate().map(|(i, f)| s(i as i64 * 86_400, *f)).collect();
        assert!(trend(&sessions, &[]).is_none());
    }
}
