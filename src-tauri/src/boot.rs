//! Windows start-up over time: how long each boot took (Windows' own boot diagnostics), which programs,
//! drivers, services and devices it named as slowing the start, and, when the start got longer lately, what
//! changed in between according to the time machine (new drivers, new startup entries and services).
//!
//! The boot diagnostics log can only be read by administrators.

use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::process::Command;

use serde::Serialize;
use tauri::{AppHandle, Manager};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BootRecord {
    pub t: i64,
    pub total_ms: u64,
    /// Until the desktop.
    pub main_ms: u64,
    /// After the desktop, until the system settled.
    pub post_ms: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Culprit {
    /// "app", "driver", "service" or "device".
    pub kind: String,
    pub name: String,
    /// Boots it slowed.
    pub times: u32,
    pub worst_ms: u64,
    pub last: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Suspect {
    pub t: i64,
    pub kind: String,
    pub name: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Trend {
    /// Recent boots against the usual, percent (positive: slower).
    pub change: i64,
    pub before_ms: u64,
    pub now_ms: u64,
    pub since: i64,
    pub suspects: Vec<Suspect>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub elevated: bool,
    /// Oldest first.
    pub boots: Vec<BootRecord>,
    pub culprits: Vec<Culprit>,
    pub trend: Option<Trend>,
}

#[derive(Default, Debug, PartialEq)]
struct Parsed {
    boots: Vec<BootRecord>,
    culprits: Vec<Culprit>,
}

fn parse(xml: &str) -> Parsed {
    let wrapped = format!("<Events>{xml}</Events>");
    let Ok(doc) = roxmltree::Document::parse(&wrapped) else { return Parsed::default() };
    let mut boots = Vec::new();
    let mut culprits: HashMap<(String, String), Culprit> = HashMap::new();
    for event in doc.root_element().children().filter(|n| n.has_tag_name("Event")) {
        let system = event.children().find(|n| n.has_tag_name("System"));
        let id: u32 = system.and_then(|s| s.children().find(|n| n.has_tag_name("EventID"))).and_then(|n| n.text()).and_then(|t| t.trim().parse().ok()).unwrap_or(0);
        let Some(t) = system.and_then(|s| s.children().find(|n| n.has_tag_name("TimeCreated"))).and_then(|n| n.attribute("SystemTime")).and_then(crate::monitor::health::iso_seconds) else { continue };
        let data: HashMap<&str, &str> = event.descendants().filter(|n| n.has_tag_name("Data")).filter_map(|n| Some((n.attribute("Name")?, n.text().unwrap_or("").trim()))).collect();
        let number = |k: &str| data.get(k).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        let kind = match id {
            100 => {
                if number("BootTime") > 0 {
                    boots.push(BootRecord { t, total_ms: number("BootTime"), main_ms: number("MainPathBootTime"), post_ms: number("BootPostBootTime") });
                }
                continue;
            }
            101 => "app",
            102 => "driver",
            103 => "service",
            109 => "device",
            _ => continue,
        };
        let name = data.get("FriendlyName").filter(|n| !n.is_empty()).or_else(|| data.get("Name")).map(|n| n.to_string()).unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let c = culprits.entry((kind.to_string(), name.to_lowercase())).or_insert(Culprit { kind: kind.into(), name, times: 0, worst_ms: 0, last: 0 });
        c.times += 1;
        c.worst_ms = c.worst_ms.max(number("DegradationTime"));
        c.last = c.last.max(t);
    }
    boots.sort_by_key(|b| b.t);
    let mut culprits: Vec<Culprit> = culprits.into_values().collect();
    culprits.sort_by(|a, b| b.last.cmp(&a.last).then(b.worst_ms.cmp(&a.worst_ms)));
    Parsed { boots, culprits }
}

fn median(mut v: Vec<u64>) -> u64 {
    v.sort_unstable();
    v[v.len() / 2]
}

/// Slower lately: the median of the last five boots against the median of the twenty before.
fn trend(boots: &[BootRecord]) -> Option<(i64, u64, u64, i64, i64)> {
    if boots.len() < 8 {
        return None;
    }
    let (earlier, recent) = boots.split_at(boots.len() - 5);
    let before = median(earlier.iter().rev().take(20).map(|b| b.total_ms).collect());
    let now = median(recent.iter().map(|b| b.total_ms).collect());
    let change = ((now as f64 / before.max(1) as f64 - 1.0) * 100.0).round() as i64;
    (change.abs() >= 20).then(|| (change, before, now, earlier.last().map_or(0, |b| b.t), recent[0].t))
}

fn read() -> Option<String> {
    let windows = crate::system::Dirs::real()?.windows;
    let out = Command::new(windows.join("System32").join("wevtutil.exe"))
        .args(["qe", "Microsoft-Windows-Diagnostics-Performance/Operational", "/q:*[System[(EventID=100 or EventID=101 or EventID=102 or EventID=103 or EventID=109)]]", "/c:1500", "/rd:true", "/f:xml"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn history(app: &AppHandle) -> History {
    let elevated = crate::system::is_elevated();
    let Some(xml) = elevated.then(read).flatten() else {
        return History { elevated, boots: Vec::new(), culprits: Vec::new(), trend: None };
    };
    let p = parse(&xml);
    let trend = trend(&p.boots).map(|(change, before_ms, now_ms, from, since)| {
        // What the time machine saw arrive between the last usual boot and the first slow one.
        let suspects = if change > 0 {
            app.state::<crate::timeline::Timeline>()
                .events_between(from, since + 1)
                .into_iter()
                .filter(|e| matches!((e.kind.as_str(), e.action.as_str()), ("driver", _) | ("startup", "added") | ("service", "added") | ("program", "added")))
                .take(6)
                .map(|e| Suspect { t: e.t, kind: e.kind, name: e.name.rsplit('|').next().unwrap_or(&e.name).replace('_', " ") })
                .collect()
        } else {
            Vec::new()
        };
        Trend { change, before_ms, now_ms, since, suspects }
    });
    History { elevated, boots: p.boots.into_iter().rev().take(60).rev().collect(), culprits: p.culprits.into_iter().take(12).collect(), trend }
}

/// Recorded boots, oldest first; empty without administrator rights (Windows keeps them from others).
pub fn boots() -> Vec<BootRecord> {
    if !crate::system::is_elevated() {
        return Vec::new();
    }
    read().map(|x| parse(&x).boots).unwrap_or_default()
}

#[tauri::command]
pub async fn boot_history(app: AppHandle) -> History {
    tauri::async_runtime::spawn_blocking(move || history(&app)).await.unwrap_or(History { elevated: false, boots: Vec::new(), culprits: Vec::new(), trend: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boot(day: i64, ms: u64) -> BootRecord {
        BootRecord { t: day * 86_400, total_ms: ms, main_ms: ms / 2, post_ms: ms / 2 }
    }

    #[test]
    fn boots_and_culprits_are_read() {
        let xml = "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>100</EventID><TimeCreated SystemTime='2026-11-10T08:00:00.0Z'/></System><EventData><Data Name='BootTime'>42000</Data><Data Name='MainPathBootTime'>20000</Data><Data Name='BootPostBootTime'>22000</Data></EventData></Event>\
<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>101</EventID><TimeCreated SystemTime='2026-11-10T08:01:00.0Z'/></System><EventData><Data Name='Name'>slow.exe</Data><Data Name='FriendlyName'>Slow App</Data><Data Name='DegradationTime'>3500</Data></EventData></Event>\
<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>102</EventID><TimeCreated SystemTime='2026-11-11T08:01:00.0Z'/></System><EventData><Data Name='Name'>drv.sys</Data><Data Name='DegradationTime'>900</Data></EventData></Event>\
<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>101</EventID><TimeCreated SystemTime='2026-11-12T08:01:00.0Z'/></System><EventData><Data Name='Name'>slow.exe</Data><Data Name='FriendlyName'>Slow App</Data><Data Name='DegradationTime'>5000</Data></EventData></Event>";
        let p = parse(xml);
        assert_eq!(p.boots.len(), 1);
        assert_eq!((p.boots[0].total_ms, p.boots[0].main_ms), (42000, 20000));
        let app = p.culprits.iter().find(|c| c.kind == "app").unwrap();
        assert_eq!((app.name.as_str(), app.times, app.worst_ms), ("Slow App", 2, 5000));
        assert!(p.culprits.iter().any(|c| c.kind == "driver" && c.name == "drv.sys"));
    }

    #[test]
    fn a_longer_start_is_a_trend() {
        let mut boots: Vec<BootRecord> = (0..10).map(|d| boot(d, 30_000)).collect();
        boots.extend((10..15).map(|d| boot(d, 45_000)));
        let (change, before, now, _, since) = trend(&boots).unwrap();
        assert_eq!((change, before, now, since), (50, 30_000, 45_000, 10 * 86_400));
    }

    #[test]
    fn a_steady_start_is_not() {
        let boots: Vec<BootRecord> = (0..15).map(|d| boot(d, 30_000 + (d as u64 % 3) * 1000)).collect();
        assert!(trend(&boots).is_none());
    }
}
