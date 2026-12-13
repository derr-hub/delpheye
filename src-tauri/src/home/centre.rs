//! The home's centre (0.11): which device watches the network for the whole home, and the home's groups.
//!
//! A home has one **centre**: the PC (or Linux server with the agent) that watches the network for everyone —
//! a router posing, DNS, the internet, new and strange devices, guests' time — and keeps the home's groups.
//! Every other PC is a **member**: it keeps its own alerts (its disk, its heat, password guessing on it, its
//! trap) and its own picture of the network, but leaves the network's alerts to the centre, so the family is
//! told once, not by every PC. The phone is the **remote**: it chooses the centre on its Home map and the
//! choice is told to every device. A device never told keeps acting as before 0.11 (a centre of its own).
//!
//! **Groups** are named sets of the network's devices ("Kids' room", "Cameras"). On a group at once: say
//! whose they are, watch them, or keep quiet about them (their alerts stay in the history, without a
//! notification). The Eye knows the groups.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set_raw};

/// Home alerts about this PC itself (not the network): every PC keeps them, centre or member.
const OWN_EVENTS: &[&str] = &["logon", "canary", "forecast"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "HomeRole", export_to = "../../src/bindings/"))]
#[serde(rename_all = "camelCase")]
pub struct Role {
    /// "centre" or "member".
    pub role: String,
    /// The centre's name, as the phone named it (this PC's own when it is the centre).
    pub centre: String,
    /// When the phone set it (0: never told — acting as a centre of its own).
    #[cfg_attr(test, ts(type = "number"))]
    pub at: i64,
}

fn read_role(j: &Journal) -> Role {
    kv_get(j, "home:role").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Role { role: "centre".into(), centre: String::new(), at: 0 })
}

pub fn role(app: &AppHandle) -> Role {
    read_role(&app.state::<Journal>())
}

pub fn set_role(app: &AppHandle, role: &str, centre: &str) -> Result<Role, String> {
    // "none": the home has no chosen centre any more — every device is its own again, as before 0.11.
    if role == "none" {
        let r = Role { role: "centre".into(), centre: String::new(), at: 0 };
        kv_set_raw(&app.state::<Journal>(), "home:role", &serde_json::to_string(&r).unwrap_or_default());
        crate::errlog::write("home", "role: no chosen centre");
        return Ok(r);
    }
    if !matches!(role, "centre" | "member") {
        return Err("bad-role".into());
    }
    let r = Role { role: role.into(), centre: centre.chars().take(60).collect(), at: crate::timeline::now() };
    kv_set_raw(&app.state::<Journal>(), "home:role", &serde_json::to_string(&r).unwrap_or_default());
    crate::errlog::write("home", &format!("role: {} (centre {})", r.role, r.centre));
    Ok(r)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "HomeGroup", export_to = "../../src/bindings/"))]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    /// The devices in it, by MAC.
    #[serde(default)]
    pub macs: Vec<String>,
    /// Keep quiet about these devices: their alerts go to the history without a notification.
    #[serde(default)]
    pub quiet: bool,
    /// Off the router's Wi-Fi now (through the router, with its saved login).
    #[serde(default)]
    pub wifi_off: bool,
    /// Off the Wi-Fi every day between these times ("22:00", "07:00"); None: no schedule.
    #[serde(default)]
    pub pause: Option<Pause>,
    /// Off the Wi-Fi until then (Unix seconds): a pause "for an hour" from the phone, ending by itself.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub off_until: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export, rename = "HomePause", export_to = "../../src/bindings/"))]
pub struct Pause {
    pub from: String,
    pub to: String,
}

fn minutes(t: &str) -> Option<u32> {
    let (h, m) = t.split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// Whether `now` (minutes since midnight) falls in the pause, which may run past midnight.
fn paused_at(p: &Pause, now: u32) -> bool {
    match (minutes(&p.from), minutes(&p.to)) {
        (Some(f), Some(t)) if f <= t => now >= f && now < t,
        (Some(f), Some(t)) => now >= f || now < t,
        _ => false,
    }
}

/// Once a minute on the centre: a group with a pause goes off the Wi-Fi when it starts and back when it ends.
pub fn keep_pauses(app: &AppHandle) {
    let r = role(app);
    if r.role != "centre" {
        return;
    }
    // SAFETY: GetLocalTime only fills the structure it returns.
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let m = u32::from(t.wHour) * 60 + u32::from(t.wMinute);
    let mut list = groups(app);
    let mut changed = false;
    let now = crate::timeline::now();
    for g in list.iter_mut() {
        // A pause for a while that has run out: over, unless the daily one holds it now.
        let held = g.off_until.is_some_and(|u| u > now);
        let ended = g.off_until.is_some() && !held;
        if ended {
            g.off_until = None;
            changed = true;
        }
        // Nothing here runs by the clock: the Wi-Fi switch is the person's own.
        if g.pause.is_none() && !held && !ended {
            continue;
        }
        let want = held || g.pause.as_ref().is_some_and(|p| paused_at(p, m));
        if want != g.wifi_off && !g.macs.is_empty() {
            match crate::router::block_macs(&g.macs, want) {
                Ok(()) => {
                    g.wifi_off = want;
                    changed = true;
                }
                Err(e) => crate::errlog::write("home", &format!("pause for {}: {e}", g.name)),
            }
        }
    }
    if changed {
        let _ = set_groups(app, list);
    }
}

fn read_groups(j: &Journal) -> Vec<Group> {
    kv_get(j, "home:groups").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub fn groups(app: &AppHandle) -> Vec<Group> {
    read_groups(&app.state::<Journal>())
}

/// The groups as the phone sends them, made tidy: names trimmed and kept short, each device in one group.
fn tidy(list: Vec<Group>) -> Result<Vec<Group>, String> {
    if list.len() > 24 {
        return Err("too-many".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (i, mut g) in list.into_iter().enumerate() {
        g.name = g.name.trim().chars().filter(|c| !c.is_control()).take(40).collect();
        if g.name.is_empty() {
            return Err("empty-name".into());
        }
        if g.id.is_empty() {
            g.id = format!("g{}-{i}", crate::timeline::now());
        }
        g.macs = g.macs.into_iter().map(|m| m.to_uppercase()).filter(|m| m.len() <= 17 && seen.insert(m.clone())).take(200).collect();
        out.push(g);
    }
    Ok(out)
}

pub fn set_groups(app: &AppHandle, list: Vec<Group>) -> Result<Vec<Group>, String> {
    let list = tidy(list)?;
    kv_set_raw(&app.state::<Journal>(), "home:groups", &serde_json::to_string(&list).unwrap_or_default());
    Ok(list)
}

/// One step on every device of a group: "trust" (value: mine/family/guest/stranger/"", days for a guest),
/// "watch" (value: true/false), "quiet" (value: true/false).
pub fn act(app: &AppHandle, id: &str, action: &str, value: &Value) -> Result<Vec<Group>, String> {
    let mut list = groups(app);
    let g = list.iter_mut().find(|g| g.id == id).ok_or("unknown-group")?;
    match action {
        "quiet" => g.quiet = value["on"].as_bool().unwrap_or(!g.quiet),
        "watch" => {
            let on = value["on"].as_bool().unwrap_or(true);
            for m in &g.macs {
                let _ = super::set(app, m, None, Some(on), None);
            }
        }
        "trust" => {
            let trust = value["trust"].as_str().unwrap_or_default();
            for m in &g.macs {
                super::set_trust(app, m, trust, value["days"].as_i64()).or_else(|e| if e == "unknown-device" { Ok(()) } else { Err(e) })?;
            }
        }
        // Off the Wi-Fi now, or back: through the router, with its saved login.
        // With "minutes": only for that long, then back by itself.
        "wifi" => {
            let off = !value["on"].as_bool().unwrap_or(true);
            crate::router::block_macs(&g.macs, off)?;
            g.wifi_off = off;
            g.off_until = value["minutes"].as_i64().filter(|m| off && *m > 0).map(|m| crate::timeline::now() + m * 60);
        }
        // A daily pause ("22:00" to "07:00"), or none.
        "pause" => {
            g.pause = match (value["from"].as_str(), value["to"].as_str()) {
                (Some(f), Some(t)) if minutes(f).is_some() && minutes(t).is_some() => Some(Pause { from: f.into(), to: t.into() }),
                _ => None,
            };
        }
        _ => return Err("unknown-action".into()),
    }
    set_groups(app, list)
}

/// Whether an alert is not this device's to tell: a member leaves the network to the centre, and a quiet
/// group's devices are not told about. The alert still goes to the history when `quiet` (not when `defer`).
pub enum Hush {
    Tell,
    /// The centre tells it; this member does not even keep it.
    Defer,
    /// Kept in the history, without a notification.
    Quiet,
}

fn hush_for(role: &Role, groups: &[Group], kind: &str, values: &Value) -> Hush {
    let network = kind == "device" || (kind == "home" && !OWN_EVENTS.contains(&values["event"].as_str().unwrap_or_default()));
    if network && role.role == "member" {
        return Hush::Defer;
    }
    let mac = values["mac"].as_str().unwrap_or_default().to_uppercase();
    if network && !mac.is_empty() && groups.iter().any(|g| g.quiet && g.macs.contains(&mac)) {
        return Hush::Quiet;
    }
    Hush::Tell
}

pub fn hush(app: &AppHandle, kind: &str, values: &Value) -> Hush {
    let j = app.state::<Journal>();
    hush_for(&read_role(&j), &read_groups(&j), kind, values)
}

/// The groups in words, for the Eye.
pub fn facts(app: &AppHandle, uk: bool) -> Vec<String> {
    let r = role(app);
    let mut f = Vec::new();
    if r.at > 0 {
        f.push(if r.role == "centre" {
            if uk { "Цей ПК — центр дому: він стежить за мережею за всіх.".to_string() } else { "This PC is the home's centre: it watches the network for everyone.".to_string() }
        } else if uk {
            format!("Центр дому — {}; цей ПК лише учасник (про мережу повідомляє центр).", r.centre)
        } else {
            format!("The home's centre is {}; this PC is a member (the centre tells about the network).", r.centre)
        });
    }
    for g in groups(app) {
        let quiet = if g.quiet { if uk { ", без сповіщень" } else { ", kept quiet" } } else { "" };
        f.push(format!("{} «{}»: {} {}{quiet}.", if uk { "Група" } else { "Group" }, g.name, g.macs.len(), if uk { "пристр." } else { "devices" }));
    }
    f
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn role(r: &str) -> Role {
        Role { role: r.into(), centre: "PC".into(), at: 1 }
    }

    #[test]
    fn a_member_leaves_the_network_to_the_centre_but_keeps_its_own() {
        let m = role("member");
        assert!(matches!(hush_for(&m, &[], "home", &json!({ "event": "new-device" })), Hush::Defer));
        assert!(matches!(hush_for(&m, &[], "device", &json!({})), Hush::Defer));
        assert!(matches!(hush_for(&m, &[], "home", &json!({ "event": "logon" })), Hush::Tell), "password guessing on this PC");
        assert!(matches!(hush_for(&m, &[], "heat", &json!({})), Hush::Tell));
        assert!(matches!(hush_for(&role("centre"), &[], "home", &json!({ "event": "dns" })), Hush::Tell));
    }

    #[test]
    fn a_quiet_group_keeps_its_devices_out_of_notifications() {
        let g = vec![Group { id: "a".into(), name: "Cams".into(), macs: vec!["AA:BB:CC:00:11:22".into()], quiet: true, wifi_off: false, pause: None, off_until: None }];
        assert!(matches!(hush_for(&role("centre"), &g, "home", &json!({ "event": "watched-down", "mac": "aa:bb:cc:00:11:22" })), Hush::Quiet));
        assert!(matches!(hush_for(&role("centre"), &g, "home", &json!({ "event": "new-device", "mac": "11:11:11:11:11:11" })), Hush::Tell));
    }

    #[test]
    fn a_pause_can_run_past_midnight() {
        let night = Pause { from: "22:00".into(), to: "07:00".into() };
        assert!(paused_at(&night, 23 * 60));
        assert!(paused_at(&night, 6 * 60 + 59));
        assert!(!paused_at(&night, 7 * 60));
        assert!(!paused_at(&night, 12 * 60));
        let day = Pause { from: "09:00".into(), to: "17:30".into() };
        assert!(paused_at(&day, 12 * 60) && !paused_at(&day, 18 * 60));
        assert!(!paused_at(&Pause { from: "25:00".into(), to: "07:00".into() }, 23 * 60));
    }

    #[test]
    fn groups_are_tidied() {
        let t = tidy(vec![
            Group { id: "".into(), name: "  Kids\n room ".into(), macs: vec!["aa:bb:cc:dd:ee:ff".into()], quiet: false, wifi_off: false, pause: None, off_until: None },
            Group { id: "x".into(), name: "Again".into(), macs: vec!["AA:BB:CC:DD:EE:FF".into(), "11:22:33:44:55:66".into()], quiet: false, wifi_off: false, pause: None, off_until: None },
        ])
        .unwrap();
        assert_eq!(t[0].name, "Kids room");
        assert!(!t[0].id.is_empty());
        assert_eq!(t[1].macs, vec!["11:22:33:44:55:66".to_string()], "a device sits in one group");
        assert!(tidy(vec![Group { id: "".into(), name: " ".into(), macs: vec![], quiet: false, wifi_off: false, pause: None, off_until: None }]).is_err());
    }
}
