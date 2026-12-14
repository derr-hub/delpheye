//! The home's centre as a hub (0.12): the phone talks to one device, and that device reaches the others.
//!
//! When the phone chooses the centre on its Home map it also **introduces** the devices to each other: the
//! centre learns every member's public key and addresses, every member learns the centre's. From then on:
//!
//! - **The centre reads its members**: every 15 s it asks each one for its state and new alerts over the
//!   secure link, as itself. A member answers its centre only that (state and alerts), nothing else.
//! - **A member tells its centre when it sleeps, wakes or is shut down** (Windows says so a moment before), so
//!   the family sees "asleep" or "off" instead of a bare "not answering".
//! - **The phone asks the centre once** for every device (`/members`), and waits on `/events`: the answer
//!   comes the moment something happens anywhere in the home, not on the next turn of a poll.
//! - **Commands still go to each device itself**: the phone seals a request to that device's own key and the
//!   centre only passes the sealed packet on (`/relay`). The centre can neither read nor forge it, and every
//!   device still answers only the phones it paired with. Without a centre, the phone talks to each directly.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set_raw};

/// Another DelphEye device this one knows by key, introduced by the phone.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub name: String,
    /// Its static key on the secure link (base64).
    pub key: String,
    #[serde(default)]
    pub hosts: Vec<String>,
    pub port: u16,
    /// "pc" or "linux".
    #[serde(default)]
    pub kind: String,
    /// "centre" or "member".
    #[serde(default)]
    pub role: String,
}

pub fn peers(app: &AppHandle) -> Vec<Peer> {
    kv_get(&app.state::<Journal>(), "home:peers").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

pub fn set_peers(app: &AppHandle, list: &[Peer]) {
    let list: Vec<Peer> = list
        .iter()
        .filter(|p| link::unb64(&p.key).map(|k| k.len() == 32).unwrap_or(false))
        .take(16)
        .map(|p| Peer { name: p.name.chars().take(60).collect(), hosts: p.hosts.iter().take(4).cloned().collect(), ..p.clone() })
        .collect();
    kv_set_raw(&app.state::<Journal>(), "home:peers", &serde_json::to_string(&list).unwrap_or_default());
}

pub fn peer_by_key(app: &AppHandle, key: &str) -> Option<Peer> {
    peers(app).into_iter().find(|p| p.key == key)
}

fn the_centre(app: &AppHandle) -> Option<Peer> {
    peers(app).into_iter().find(|p| p.role == "centre")
}

fn is_centre(app: &AppHandle) -> bool {
    let r = crate::home::centre::role(app);
    r.role == "centre" && r.at > 0
}

// ───────────────────────── this PC as a client of another device ─────────────────────────

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// How far each device's clock is from ours (ms), learnt when it refused a request as "stale" (more than two
/// minutes off its own time): a server with a wrong clock would otherwise never be reached again.
static SKEW: std::sync::Mutex<Option<std::collections::HashMap<String, i64>>> = std::sync::Mutex::new(None);

fn skew(host: &str) -> i64 {
    SKEW.lock().unwrap().as_ref().and_then(|m| m.get(host).copied()).unwrap_or(0)
}

/// Asks a device its time ("/hello", in the open) and keeps the difference; true when it told it.
fn learn_clock(host: &str, port: u16) -> bool {
    let Ok(addr) = format!("{host}:{port}").parse::<SocketAddr>() else { return false };
    let before = now_ms();
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(1500)) else { return false };
    s.set_read_timeout(Some(Duration::from_secs(3))).ok();
    if write!(s, "GET /hello HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n").is_err() {
        return false;
    }
    let mut r = Vec::new();
    let _ = s.read_to_end(&mut r);
    let after = now_ms();
    let r = String::from_utf8_lossy(&r);
    let Some(theirs) = r.split_once("\r\n\r\n").and_then(|x| serde_json::from_str::<Value>(x.1).ok()).and_then(|v| v["now"].as_i64()) else { return false };
    SKEW.lock().unwrap().get_or_insert_with(Default::default).insert(host.to_string(), theirs - (before + after) / 2);
    true
}

/// One HTTP POST on the home network, JSON in and out.
pub fn post(host: &str, port: u16, path: &str, body: &Value, timeout: Duration) -> Result<Value, String> {
    let ip: std::net::IpAddr = host.parse().map_err(|_| "bad-host".to_string())?;
    if !super::private(ip) {
        return Err("not-home-network".into());
    }
    let addr: SocketAddr = (host, port).to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("bad-host")?;
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(1500)).map_err(|e| format!("unreachable: {e}"))?;
    s.set_read_timeout(Some(timeout)).ok();
    s.set_write_timeout(Some(Duration::from_secs(4))).ok();
    let b = body.to_string();
    write!(s, "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", b.len()).map_err(|e| e.to_string())?;
    let mut r = Vec::new();
    s.read_to_end(&mut r).map_err(|e| e.to_string())?;
    let r = String::from_utf8_lossy(&r);
    let body = r.split_once("\r\n\r\n").map(|x| x.1).unwrap_or("");
    let v: Value = serde_json::from_str(body).map_err(|_| "bad-answer".to_string())?;
    // A refusal comes in the open ({"error": "stale"}): say it, rather than try to open it as a sealed answer.
    match v["error"].as_str() {
        Some(e) if v.get("ct").is_none() && v.get("c").is_none() => Err(e.to_string()),
        _ => Ok(v),
    }
}

/// One request to a peer over the secure link, as this PC (its own key), at whichever address answers.
pub fn ask_peer(p: &Peer, path: &str, body: &Value, timeout: Duration) -> Result<Value, String> {
    let me = super::pc_keys();
    let key = link::unb64(&p.key)?;
    let mut last = "unreachable".to_string();
    for host in &p.hosts {
        for attempt in 0..2 {
            let (wire, pending) = link::request(&me, &key, path, body, now_ms() + skew(host))?;
            match post(host, p.port, "/v1/link", &wire, timeout) {
                Ok(answer) => {
                    let (status, body) = pending.answer(&answer)?;
                    return if status >= 400 { Err(body["error"].as_str().unwrap_or("failed").to_string()) } else { Ok(body) };
                }
                // Clocks apart: learn by how much and send a new request once.
                Err(e) if e == "stale" && attempt == 0 && learn_clock(host, p.port) => last = e,
                Err(e) => {
                    last = e;
                    break;
                }
            }
        }
    }
    Err(last)
}

// ───────────────────────── what a peer may ask ─────────────────────────

/// A request from another DelphEye device (not a phone): a centre reading its member, a member telling its
/// centre about its power. Anything else is refused.
pub fn peer_request(app: &AppHandle, p: &Peer, path: &str, body: &Value) -> (u16, Value) {
    match (p.role.as_str(), path) {
        // Our centre reads us.
        ("centre", "/status") => (200, super::status_now(app)),
        ("centre", "/alerts") => {
            let after = body["after"].as_i64().unwrap_or(0);
            let list: Vec<Value> = crate::watcher::alerts_after(app, after, 30).into_iter().filter(|a| a["kind"] != "message").take(20).collect();
            (200, json!({ "alerts": list }))
        }
        // A member tells us, its centre, that it sleeps, wakes or is shut down.
        ("member", "/member/power") if is_centre(app) => {
            let state = body["state"].as_str().unwrap_or_default();
            if !matches!(state, "active" | "asleep" | "off") {
                return (400, json!({ "error": "bad-state" }));
            }
            note_power(&p.key, state);
            crate::errlog::write("home", &format!("{} says: {state}", p.name));
            (200, json!({}))
        }
        // A member has news (a new alert, a changed state): read it now, not at the next turn.
        ("member", "/member/nudge") if is_centre(app) => {
            let (app, p) = (app.clone(), p.clone());
            std::thread::spawn(move || read_one(&app, &p));
            (200, json!({}))
        }
        _ => (403, json!({ "error": "not-allowed" })),
    }
}

// ───────────────────────── the centre's picture of its members ─────────────────────────

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub name: String,
    pub key: String,
    pub kind: String,
    /// "active", "asleep", "off" or "lost" (not answering, without having said why).
    pub power: String,
    /// When it last answered (s); its last status.
    pub seen: i64,
    pub status: Value,
    #[serde(skip)]
    last_alert: i64,
    #[serde(skip)]
    said: Option<(String, i64)>,
}

fn fresh(key: &str) -> Member {
    Member { key: key.to_string(), last_alert: -1, power: "lost".into(), ..Default::default() }
}

struct Hub {
    members: HashMap<String, Member>,
    /// Alerts of the members (newest last), each marked with its device.
    alerts: Vec<Value>,
    /// Goes up with every change: `/events` waits for it.
    seq: u64,
}

static HUB: Mutex<Option<Hub>> = Mutex::new(None);
static CHANGED: Condvar = Condvar::new();

fn with_hub<T>(f: impl FnOnce(&mut Hub) -> T) -> T {
    let mut g = HUB.lock().unwrap();
    let h = g.get_or_insert_with(|| Hub { members: HashMap::new(), alerts: Vec::new(), seq: 1 });
    f(h)
}

/// Something changed (a member's state, a new alert here or there): whoever waits on `/events` is answered.
pub fn bump() {
    with_hub(|h| h.seq += 1);
    CHANGED.notify_all();
}

fn note_power(key: &str, state: &str) {
    with_hub(|h| {
        let m = h.members.entry(key.to_string()).or_insert_with(|| fresh(key));
        m.said = Some((state.to_string(), crate::timeline::now()));
        m.power = state.to_string();
    });
    bump();
}

/// A turn of the centre: each member's state and new alerts, all members at once (a sleeping one no longer
/// holds up the rest). Runs every 15 s on the centre, and at once for a member that nudges it.
pub fn read_members(app: &AppHandle) {
    if !is_centre(app) {
        return;
    }
    let list: Vec<Peer> = peers(app).into_iter().filter(|p| p.role == "member").collect();
    std::thread::scope(|s| {
        for p in &list {
            s.spawn(move || read_one(app, p));
        }
    });
}

/// Reads one member: its status and new alerts. Tells the phones when something changed.
fn read_one(_app: &AppHandle, p: &Peer) {
    let now = crate::timeline::now();
    let last = with_hub(|h| h.members.get(&p.key).map(|m| m.last_alert).unwrap_or(-1));
    let status = ask_peer(&p, "/status", &json!({}), Duration::from_secs(4));
    let mut changed = false;
    match status {
        Ok(st) => {
            let alerts = ask_peer(&p, "/alerts", &json!({ "after": last.max(0) }), Duration::from_secs(4)).ok();
            with_hub(|h| {
                let m = h.members.entry(p.key.clone()).or_insert_with(|| fresh(&p.key));
                changed |= m.power != "active";
                m.name = p.name.clone();
                m.key = p.key.clone();
                m.kind = p.kind.clone();
                m.power = "active".into();
                m.seen = now;
                m.status = st;
                m.said = None;
                let mut fresh = Vec::new();
                if let Some(list) = alerts.and_then(|a| a["alerts"].as_array().cloned()) {
                    // The first look only learns where the list stands.
                    let first = m.last_alert < 0;
                    let mut top = m.last_alert.max(0);
                    for a in list {
                        let id = a["id"].as_i64().unwrap_or(0);
                        if id > top {
                            if !first {
                                let mut a = a.clone();
                                a["node"] = json!(p.name);
                                a["nodeKey"] = json!(p.key);
                                fresh.push(a);
                            }
                            top = id;
                        }
                    }
                    m.last_alert = top;
                }
                if !fresh.is_empty() {
                    changed = true;
                    h.alerts.extend(fresh);
                    let n = h.alerts.len();
                    if n > 200 {
                        h.alerts.drain(..n - 200);
                    }
                }
            });
        }
        Err(_) => with_hub(|h| {
            let m = h.members.entry(p.key.clone()).or_insert_with(|| fresh(&p.key));
            m.name = p.name.clone();
            m.key = p.key.clone();
            m.kind = p.kind.clone();
            // Said it would sleep or shut down: that is what it is. Else simply not answering.
            let power = match &m.said {
                Some((s, _)) if s == "asleep" || s == "off" => s.clone(),
                _ => "lost".into(),
            };
            changed |= m.power != power;
            m.power = power;
        }),
    }
    if changed {
        bump();
    }
}

/// Every member as the centre sees it (for the phone): name, key, kind, power, last status.
pub fn members(app: &AppHandle) -> Vec<Member> {
    let known = peers(app);
    with_hub(|h| {
        known
            .iter()
            .filter(|p| p.role == "member")
            .map(|p| h.members.get(&p.key).cloned().unwrap_or(Member { name: p.name.clone(), key: p.key.clone(), kind: p.kind.clone(), power: "lost".into(), ..Default::default() }))
            .collect()
    })
}

/// `/events`: waits (up to `wait`) for something new after `after`, then answers what is new: the members'
/// alerts, every member's state, and this centre's own alerts after `own`.
pub fn events(app: &AppHandle, after: u64, own: i64, wait: Duration) -> Value {
    let start = std::time::Instant::now();
    {
        let mut g = HUB.lock().unwrap();
        g.get_or_insert_with(|| Hub { members: HashMap::new(), alerts: Vec::new(), seq: 1 });
        while g.as_ref().unwrap().seq <= after && start.elapsed() < wait {
            let left = wait.saturating_sub(start.elapsed());
            g = CHANGED.wait_timeout(g, left).unwrap().0;
        }
    }
    let (seq, alerts) = with_hub(|h| (h.seq, h.alerts.iter().rev().take(30).cloned().collect::<Vec<_>>()));
    let own_alerts: Vec<Value> = crate::watcher::alerts_after(app, own, 30).into_iter().take(20).collect();
    json!({ "seq": seq, "members": members(app), "memberAlerts": alerts, "alerts": own_alerts })
}

/// `/relay`: passes a sealed request from the phone to a member and its sealed answer back. The centre cannot
/// open either: they are sealed to the member's key and to the phone's handshake.
pub fn relay(app: &AppHandle, to: &str, wire: &Value) -> (u16, Value) {
    let Some(p) = peers(app).into_iter().find(|p| p.key == to && p.role == "member") else {
        return (404, json!({ "error": "unknown-member" }));
    };
    let mut last = "unreachable".to_string();
    for host in &p.hosts {
        match post(host, p.port, "/v1/link", wire, Duration::from_secs(90)) {
            Ok(answer) => return (200, json!({ "answer": answer })),
            Err(e) => last = e,
        }
    }
    (502, json!({ "error": last }))
}

// ───────────────────────── this PC as a member: telling the centre about its power ─────────────────────────

/// Tells the centre (if this PC is a member) that it sleeps, wakes or shuts down. Best effort and quick: a
/// PC about to sleep has only a moment.
pub fn tell_power(app: &AppHandle, state: &str) {
    let r = crate::home::centre::role(app);
    if r.role != "member" {
        return;
    }
    if let Some(c) = the_centre(app) {
        let _ = ask_peer(&c, "/member/power", &json!({ "state": state }), Duration::from_millis(1500));
    }
}

/// A member's news (a new alert): the centre is nudged to read it now. Several in a second make one nudge.
pub fn nudge(app: &AppHandle) {
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    {
        let mut l = LAST.lock().unwrap();
        if l.is_some_and(|t| t.elapsed() < Duration::from_secs(1)) {
            return;
        }
        *l = Some(std::time::Instant::now());
    }
    if crate::home::centre::role(app).role != "member" {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // Let the alert land in the list first.
        std::thread::sleep(Duration::from_millis(300));
        if let Some(c) = the_centre(&app) {
            let _ = ask_peer(&c, "/member/nudge", &json!({}), Duration::from_millis(2500));
        }
    });
}

/// Windows tells this callback a moment before the PC sleeps and right after it wakes.
unsafe extern "system" fn on_power(_context: *const core::ffi::c_void, kind: u32, _setting: *const core::ffi::c_void) -> u32 {
    const SUSPEND: u32 = 4;
    const RESUME_SUSPEND: u32 = 7;
    const RESUME_AUTOMATIC: u32 = 18;
    if let Some(app) = APP.get() {
        match kind {
            SUSPEND => {
                crate::errlog::write("home", "going to sleep");
                tell_power(app, "asleep");
            }
            RESUME_AUTOMATIC | RESUME_SUSPEND => {
                let app = app.clone();
                // The network comes back a little after waking.
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(5));
                    tell_power(&app, "active");
                });
            }
            _ => {}
        }
    }
    0
}

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// Starts listening for sleep and wake, and the centre's turn over its members.
pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    use windows::Win32::System::Power::{DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, PowerRegisterSuspendResumeNotification};
    use windows::Win32::UI::WindowsAndMessaging::DEVICE_NOTIFY_CALLBACK;
    // The parameters must outlive the registration: they are kept for the life of the app.
    static PARAMS: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let params = *PARAMS.get_or_init(|| Box::into_raw(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(on_power), Context: std::ptr::null_mut() })) as usize);
    let mut handle: *mut core::ffi::c_void = std::ptr::null_mut();
    // SAFETY: the parameters live for the life of the process; the handle is kept by Windows until exit.
    let r = unsafe { PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, windows::Win32::Foundation::HANDLE(params as *mut _), &mut handle) };
    crate::errlog::write("home", &format!("sleep and wake notices: {}", r.0 == 0));
    crate::scheduler::add("home.members", Duration::from_secs(3), Duration::from_secs(15), false, read_members);
    // The Eye's report "while you were away": looked at soon after start and every few minutes (a wake from
    // sleep is caught at the next turn), made only when it is due.
    // A daily snapshot of the files while the ransomware shield is on (with administrator rights).
    crate::scheduler::add("rollback.daily", Duration::from_secs(600), Duration::from_secs(3600), true, crate::security::rollback::daily);
    // The Eye writes first when something is worth a person's word.
    crate::scheduler::add("eye.prompts", Duration::from_secs(120), Duration::from_secs(60), false, crate::eye::prompts::look);
    crate::scheduler::add("eye.report", Duration::from_secs(90), Duration::from_secs(300), false, crate::eye::report::maybe);
    // A member just started: tell the centre it is awake.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        tell_power(&app, "active");
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_wait_for_a_change_and_say_the_sequence() {
        let before = with_hub(|h| h.seq);
        let t = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(80));
            bump();
        });
        let start = std::time::Instant::now();
        {
            let mut g = HUB.lock().unwrap();
            while g.as_ref().unwrap().seq <= before && start.elapsed() < Duration::from_secs(2) {
                g = CHANGED.wait_timeout(g, Duration::from_millis(500)).unwrap().0;
            }
        }
        t.join().unwrap();
        assert!(with_hub(|h| h.seq) > before);
        assert!(start.elapsed() < Duration::from_secs(1), "woken by the change, not the timeout");
    }

    #[test]
    fn power_said_before_going_quiet_is_kept() {
        note_power("k1", "asleep");
        assert_eq!(with_hub(|h| h.members["k1"].power.clone()), "asleep");
    }

    #[test]
    fn only_home_addresses_are_asked() {
        assert_eq!(post("8.8.8.8", 80, "/", &json!({}), Duration::from_millis(100)).err().as_deref(), Some("not-home-network"));
    }
}
