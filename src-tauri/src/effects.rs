//! Before and after: what each change DelphEye made actually did. Nothing is measured specially — the time
//! machine and Windows already record what is needed, so every effect is read back from those records:
//!
//! - switching programs off in autostart → how long Windows takes to start (Windows' own boot records, with
//!   administrator rights), otherwise how much memory the computer uses when idle;
//! - cleaning up, the Recycle Bin, space advice, leftovers → the space freed, and whether it stayed free.
//!
//! An effect waits until enough "after" has been seen (two boots, two days) before it says anything.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::journal::Journal;
use crate::timeline::{Reading, Timeline};

const DAY: i64 = 86_400;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Effect {
    /// The first journal entry of the change.
    pub id: i64,
    pub at: i64,
    /// "startup" or "space".
    pub kind: &'static str,
    /// Names of what was changed (programs switched off) or how many files.
    pub what: Vec<String>,
    /// "boot" (ms), "idleRam" (percent) or "space" (bytes).
    pub metric: &'static str,
    pub before: Option<f64>,
    pub after: Option<f64>,
    /// "better", "same", "worse" or "waiting".
    pub verdict: &'static str,
    /// When enough "after" will have been seen (for "waiting").
    pub ready_at: Option<i64>,
    /// Space only: how much of the freed space was filled again since.
    pub refilled: Option<f64>,
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(f64::total_cmp);
    Some(v[v.len() / 2])
}

/// Boot time before and after a moment: the median of up to five boots each side, two needed after.
pub fn boot_effect(boots: &[(i64, f64)], at: i64) -> (Option<f64>, Option<f64>, bool) {
    let before: Vec<f64> = boots.iter().filter(|(t, _)| *t < at).rev().take(5).map(|(_, ms)| *ms).collect();
    let after: Vec<f64> = boots.iter().filter(|(t, _)| *t > at).take(5).map(|(_, ms)| *ms).collect();
    let ready = after.len() >= 2;
    (median(before), if ready { median(after) } else { None }, ready)
}

/// Memory used while the computer is idle (processor under 25%), as an average percent.
pub fn idle_ram(rows: &[Reading]) -> Option<f64> {
    let (sum, n) = rows.iter().filter(|r| r.cpu.is_some_and(|c| c < 25.0)).filter_map(|r| Some((r.ram? * r.n as f64, r.n))).fold((0.0, 0i64), |a, b| (a.0 + b.0, a.1 + b.1));
    (n >= 60).then(|| sum / n as f64)
}

/// The judgement, with a dead zone so noise is "same": lower is better for every metric here.
pub fn verdict(before: Option<f64>, after: Option<f64>, zone: f64) -> &'static str {
    match (before, after) {
        (Some(b), Some(a)) if a < b - zone => "better",
        (Some(b), Some(a)) if a > b + zone => "worse",
        (Some(_), Some(_)) => "same",
        _ => "waiting",
    }
}

fn free_mb_near(line: &Timeline, at: i64, after: bool) -> Option<f64> {
    let rows = if after { line.readings_between(at, at + 3 * 3600) } else { line.readings_between(at - 3 * 3600, at) };
    let r = if after { rows.iter().find(|r| r.free_mb.is_some()) } else { rows.iter().rev().find(|r| r.free_mb.is_some()) };
    r.and_then(|r| r.free_mb).map(|m| m as f64)
}

pub fn list(app: &AppHandle, days: i64) -> Vec<Effect> {
    let now = crate::timeline::now();
    let journal = app.state::<Journal>();
    let Some(line) = app.try_state::<Timeline>() else { return Vec::new() };
    let entries = journal.between(now - days * DAY, now + 60).unwrap_or_default();
    let mut out = Vec::new();
    // Autostart: changes made within one hour are one change.
    let offs: Vec<_> = entries.iter().filter(|e| e.kind == "startup" && matches!(e.details["to"].as_str(), Some("disabled" | "removed" | "off" | "manual"))).collect();
    let mut groups: Vec<Vec<&crate::journal::Entry>> = Vec::new();
    for e in offs {
        match groups.last_mut() {
            Some(g) if e.at - g[0].at < 3600 => g.push(e),
            _ => groups.push(vec![e]),
        }
    }
    let boots: Vec<(i64, f64)> = if groups.is_empty() { Vec::new() } else { crate::boot::boots().into_iter().map(|b| (b.t, b.total_ms as f64)).collect() };
    for g in groups {
        let at = g.last().map(|e| e.at).unwrap_or(0);
        let what: Vec<String> = g.iter().filter_map(|e| e.details["name"].as_str().map(str::to_string)).collect();
        let (metric, before, after, ready_at, zone) = if !boots.is_empty() {
            let (b, a, ready) = boot_effect(&boots, at);
            ("boot", b, a, (!ready).then_some(at + DAY), 1500.0)
        } else {
            let b = idle_ram(&line.readings_between(at - 3 * DAY, at));
            let enough = now - at >= 2 * DAY;
            let a = if enough { idle_ram(&line.readings_between(at + 3600, (at + 4 * DAY).min(now))) } else { None };
            ("idleRam", b, a, (!enough).then_some(at + 2 * DAY), 2.0)
        };
        if before.is_none() {
            continue;
        }
        out.push(Effect { id: g[0].id, at, kind: "startup", what, metric, before, after, verdict: verdict(before, after, zone), ready_at, refilled: None });
    }
    // Space: each clean-up of at least 100 MB on its own.
    for e in entries.iter().filter(|e| matches!(e.kind.as_str(), "cleanup" | "trash" | "space" | "quarantine" | "leftovers" | "purge") && e.bytes >= 100 * 1_048_576) {
        let freed = e.bytes as f64;
        let after_free = free_mb_near(&line, e.at, true);
        let now_free = line.readings_between(now - 3 * 3600, now + 60).iter().rev().find_map(|r| r.free_mb).map(|m| m as f64);
        let refilled = match (after_free, now_free) {
            (Some(a), Some(n)) => Some(((a - n) * 1_048_576.0).max(0.0)),
            _ => None,
        };
        let enough = now - e.at >= 3 * DAY;
        let verdict = match refilled {
            Some(r) if enough && r < freed * 0.5 => "better",
            Some(r) if enough && r >= freed => "worse",
            Some(_) if enough => "same",
            _ => "waiting",
        };
        let what = vec![format!("{} files", e.files)];
        out.push(Effect { id: e.id, at: e.at, kind: "space", what, metric: "space", before: Some(freed), after: now_free.map(|m| m * 1_048_576.0), verdict, ready_at: (!enough).then_some(e.at + 3 * DAY), refilled });
    }
    out.sort_by_key(|e| -e.at);
    out
}

#[tauri::command]
pub async fn effects_list(app: AppHandle, days: Option<i64>) -> Vec<Effect> {
    let days = days.unwrap_or(30).clamp(1, 120);
    tauri::async_runtime::spawn_blocking(move || list(&app, days)).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boot_before_and_after() {
        let boots = vec![(100, 40_000.0), (200, 42_000.0), (300, 41_000.0), (500, 33_000.0), (600, 34_000.0)];
        let (b, a, ready) = boot_effect(&boots, 400);
        assert_eq!(b, Some(41_000.0));
        assert_eq!(a, Some(34_000.0));
        assert!(ready);
        assert_eq!(verdict(b, a, 1500.0), "better");
        // One boot after is not enough.
        let (_, a, ready) = boot_effect(&boots, 550);
        assert!(!ready && a.is_none());
    }

    #[test]
    fn idle_memory_needs_an_hour() {
        let row = |cpu, ram| Reading { t: 0, n: 1, cpu: Some(cpu), ram: Some(ram), ..Default::default() };
        let few: Vec<Reading> = (0..30).map(|_| row(5.0, 50.0)).collect();
        assert_eq!(idle_ram(&few), None);
        let mut many: Vec<Reading> = (0..90).map(|_| row(5.0, 50.0)).collect();
        many.extend((0..30).map(|_| row(90.0, 95.0)));
        assert_eq!(idle_ram(&many), Some(50.0));
    }

    #[test]
    fn verdicts_have_a_dead_zone() {
        assert_eq!(verdict(Some(50.0), Some(49.0), 2.0), "same");
        assert_eq!(verdict(Some(50.0), Some(45.0), 2.0), "better");
        assert_eq!(verdict(Some(50.0), Some(55.0), 2.0), "worse");
        assert_eq!(verdict(Some(50.0), None, 2.0), "waiting");
    }
}
