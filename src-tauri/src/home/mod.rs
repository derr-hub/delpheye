//! Home: the network around this PC as one living place. Every device on it (named, its kind guessed,
//! new ones told), the guard that watches for what should not happen in a home network (someone posing
//! as the router, the router or the internet gone, changed DNS, a watched server silent, a port scan, a
//! door opened to the internet, password guessing), the forecast of what is coming, and the Eye's answers
//! about all of it. The phone sees the same through the paired link.

pub mod centre;
pub mod eye;
pub mod forecast;
pub mod guard;
pub mod lan;
pub mod upnp;

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set};
use lan::Device;

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS home_devices (mac TEXT PRIMARY KEY, data TEXT NOT NULL);";

#[derive(Default)]
pub struct HomeState {
    devices: Mutex<HashMap<String, Device>>,
    loaded: Mutex<bool>,
    guard: Mutex<guard::State>,
    upnp: Mutex<Option<Vec<upnp::Mapping>>>,
    last_scan: Mutex<i64>,
    scanning: Mutex<bool>,
}

fn load(app: &AppHandle) {
    let state = app.state::<HomeState>();
    let mut loaded = state.loaded.lock().unwrap();
    if *loaded {
        return;
    }
    *loaded = true;
    let rows: Vec<String> = app
        .state::<Journal>()
        .with(|db| {
            let mut q = db.prepare("SELECT data FROM home_devices")?;
            let r = q.query_map([], |r| r.get::<_, String>(0))?.filter_map(Result::ok).collect();
            Ok(r)
        })
        .unwrap_or_default();
    let mut d = state.devices.lock().unwrap();
    for row in rows {
        if let Ok(mut dev) = serde_json::from_str::<Device>(&row) {
            // Until the first look of this run: as it was, if seen in the last ten minutes.
            dev.online = crate::timeline::now() - dev.last_seen < 600;
            d.insert(dev.mac.clone(), dev);
        }
    }
}

fn save(app: &AppHandle, devices: &[&Device]) {
    let _ = app.state::<Journal>().with(|db| {
        for d in devices {
            db.execute("INSERT OR REPLACE INTO home_devices (mac, data) VALUES (?1, ?2)", rusqlite::params![d.mac, serde_json::to_string(d).unwrap_or_default()])?;
        }
        Ok(())
    });
}

/// The name a home address is known by, if any.
pub fn known_name(app: &AppHandle, ip: &str) -> Option<String> {
    load(app);
    app.state::<HomeState>().devices.lock().unwrap().values().find(|d| d.ip == ip && !d.name.is_empty()).map(|d| d.name.clone())
}

pub fn devices(app: &AppHandle) -> Vec<Device> {
    load(app);
    let mut v: Vec<Device> = app.state::<HomeState>().devices.lock().unwrap().values().cloned().collect();
    // What each one is, from what is known now (a device seen only by an older version kept its old guess:
    // a phone that once shared its internet stayed "a router" long after).
    for d in v.iter_mut().filter(|d| !d.this_pc) {
        d.kind = lan::kind_of(&d.name, d.maker.as_deref(), &d.ports, d.gateway, d.random_mac).to_string();
    }
    // This PC once, with every address it has (a cable and Wi-Fi are two "devices" to the network).
    let mut mine: Vec<Device> = v.iter().filter(|d| d.this_pc).cloned().collect();
    if mine.len() > 1 {
        // The address it has now first (a network it left long ago last); online if any of them is.
        mine.sort_by_key(|d| (!d.online, std::cmp::Reverse(d.last_seen)));
        let mut one = mine[0].clone();
        one.online = mine.iter().any(|d| d.online);
        one.also = mine[1..].iter().filter(|d| d.online).map(|d| d.ip.clone()).collect();
        v.retain(|d| !d.this_pc);
        v.push(one);
    }
    // Phones with the DelphEye app are known by name: they asked from these addresses.
    let phones = crate::companion::phone_ips(app);
    for d in v.iter_mut() {
        if let Some((_, name)) = phones.iter().find(|(ip, _)| *ip == d.ip) {
            d.app = Some(name.clone());
            if d.name_from != "user" && d.name_from != "self-named" {
                d.name = name.clone();
                d.name_from = "app".into();
                d.kind = "phone".into();
            }
        }
    }
    v.sort_by_key(|d| (!d.this_pc, !d.gateway, !d.online, d.name.is_empty(), d.name.to_lowercase(), d.ip.clone()));
    v
}

fn kind_words(kind: &str, uk: bool) -> &'static str {
    match (kind, uk) {
        ("router", true) => "роутер",
        ("pc", true) => "комп'ютер",
        ("phone", true) => "телефон",
        ("tv", true) => "телевізор",
        ("printer", true) => "принтер",
        ("camera", true) => "камера",
        ("nas", true) => "сховище",
        ("server", true) => "сервер",
        ("iot", true) => "розумний пристрій",
        ("console", true) => "приставка",
        ("speaker", true) => "колонка",
        ("delpheye", true) => "ПК з DelphEye",
        ("agent", true) => "сервер з агентом DelphEye",
        (_, true) => "пристрій",
        ("router", false) => "router",
        ("pc", false) => "computer",
        ("phone", false) => "phone",
        ("tv", false) => "TV",
        ("printer", false) => "printer",
        ("camera", false) => "camera",
        ("nas", false) => "storage",
        ("server", false) => "server",
        ("iot", false) => "smart device",
        ("console", false) => "console",
        ("speaker", false) => "speaker",
        ("delpheye", false) => "PC with DelphEye",
        ("agent", false) => "server with the DelphEye agent",
        (_, false) => "device",
    }
}

/// One look around the network: who is there, their names and doors, and who is new.
pub fn scan(app: &AppHandle) {
    {
        let state = app.state::<HomeState>();
        let mut busy = state.scanning.lock().unwrap();
        if *busy {
            return;
        }
        *busy = true;
    }
    load(app);
    let nets = lan::networks();
    let now = crate::timeline::now();
    if !nets.is_empty() {
        let mut answered = Vec::new();
        for n in &nets {
            answered.extend(lan::sweep(n));
        }
        let ours = |ip: &Ipv4Addr| nets.iter().any(|n| n.own.octets()[..3] == ip.octets()[..3]);
        let seen: Vec<lan::Neighbour> = lan::neighbours().into_iter().filter(|n| ours(&n.ip)).collect();
        let state = app.state::<HomeState>();
        let mut known = state.devices.lock().unwrap().clone();
        let j = app.state::<Journal>();
        // Each network is learned on its own: the first look at a network (known by its router's hardware
        // address) only learns who lives there. A laptop that met the home network after a phone's hotspot
        // would otherwise tell the home router and every family phone as new.
        let mut nets_known: Vec<String> = kv_get(&j, "home:nets").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
        let gw_macs: Vec<String> = nets.iter().filter_map(|n| seen.iter().find(|x| x.ip == n.gateway).map(|x| x.mac.clone())).collect();
        let new_net = gw_macs.iter().any(|m| !nets_known.contains(m));
        let learning = kv_get(&j, "home:learned").is_none() || new_net;
        if new_net {
            nets_known.extend(gw_macs.iter().filter(|m| !nets_known.contains(m)).cloned().collect::<Vec<_>>());
            kv_set(&j, "home:nets", &serde_json::to_string(&nets_known).unwrap_or_default());
        }
        let was_online: std::collections::HashSet<String> = known.values().filter(|d| d.online).map(|d| d.mac.clone()).collect();
        let fresh = lan::merge(&mut known, &seen, &answered, &nets, now);
        // What the person said about each device decides what is told about it.
        for d in known.values().filter(|d| d.online && !d.this_pc) {
            let who = if d.name.is_empty() { d.ip.clone() } else { d.name.clone() };
            match d.trust.as_str() {
                // A device marked as not ours is back: that is never ordinary.
                "stranger" if !was_online.contains(&d.mac) => guard::alert(
                    app,
                    "risk",
                    "stranger",
                    (format!("Чужий пристрій знову в мережі: {who}"), format!("Ти позначив {} як чужий, а він підключився до твоєї мережі. Зміни пароль Wi-Fi — і він більше не зайде.", d.mac)),
                    (format!("A stranger is back on the network: {who}"), format!("You marked {} as not yours, and it joined your network. Change the Wi-Fi password and it will not get in again.", d.mac)),
                    json!({ "mac": d.mac }),
                ),
                // A guest whose days are over, still here: asked once a day.
                "guest" if d.guest_until > 0 && d.guest_until < now && guard::cooled(&format!("guest:{}", d.mac), 86_400) => guard::alert(
                    app,
                    "warn",
                    "guest-over",
                    (format!("Гостьовий час скінчився: {who}"), "Пристрій гостя досі в мережі. Продовж його час, познач як свій — або зміни пароль Wi-Fi.".to_string()),
                    (format!("Guest time is over: {who}"), "The guest's device is still on the network. Extend its time, mark it as yours, or change the Wi-Fi password.".to_string()),
                    json!({ "mac": d.mac }),
                ),
                _ => {}
            }
        }

        // Names and doors: for new devices, and once a day for the rest that are here.
        let todo: Vec<String> = known.values().filter(|d| !d.this_pc && d.online && now - d.looked > 86_400).map(|d| d.mac.clone()).take(24).collect();
        let looked: Vec<(String, Option<(String, &'static str)>, Vec<u16>)> = std::thread::scope(|s| {
            let hs: Vec<_> = todo
                .iter()
                .filter_map(|mac| known.get(mac).and_then(|d| d.ip.parse::<Ipv4Addr>().ok()).map(|ip| (mac.clone(), ip)))
                .map(|(mac, ip)| s.spawn(move || (mac, lan::name_of(ip), lan::ports(ip))))
                .collect();
            hs.into_iter().filter_map(|h| h.join().ok()).collect()
        });
        // What devices say about themselves (UPnP): maker, model, their own name, kind — asked when there was
        // anything to look at, all at once.
        let said = if todo.is_empty() { Default::default() } else { upnp::who_is_who() };
        for (mac, name, ports) in looked {
            if let Some(d) = known.get_mut(&mac) {
                if let Some((n, from)) = name {
                    if d.name_from != "user" && d.name_from != "self-named" {
                        d.name = n;
                        d.name_from = from.to_string();
                    }
                }
                d.ports = ports;
                d.looked = now;
                // Devices known before the full registry (1.1) learn their maker now.
                if d.maker.is_none() && !d.random_mac {
                    d.maker = lan::maker(&d.mac).map(str::to_string);
                }
                d.kind = lan::kind_of(&d.name, d.maker.as_deref(), &d.ports, d.gateway, d.random_mac).to_string();
                if let Some(s) = d.ip.parse::<Ipv4Addr>().ok().and_then(|ip| said.get(&ip)) {
                    if d.maker.is_none() {
                        d.maker = s.maker.clone();
                    }
                    d.model = s.model.clone().or(d.model.take());
                    // Its own name beats a guess, never the person's.
                    if let Some(n) = &s.name {
                        if !matches!(d.name_from.as_str(), "user" | "self-named" | "router") {
                            d.name = n.clone();
                            d.name_from = "upnp".into();
                        }
                    }
                    if let Some(k) = s.kind {
                        if matches!(d.kind.as_str(), "unknown" | "server" | "iot") || (k == "router" && d.gateway) {
                            d.kind = k.to_string();
                        }
                    }
                }
            }
        }
        *state.devices.lock().unwrap() = known.clone();
        save(app, &known.values().collect::<Vec<_>>());
        *state.last_scan.lock().unwrap() = now;

        if learning {
            kv_set(&j, "home:learned", &now.to_string());
            // The router watcher's list too, so neither tells these as new.
            let mut set: std::collections::HashSet<String> = kv_get(&j, "devices").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
            set.extend(known.keys().cloned());
            kv_set(&j, "devices", &serde_json::to_string(&set).unwrap_or_default());
        } else {
            let mut set: std::collections::HashSet<String> = kv_get(&j, "devices").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
            for mac in fresh.iter().filter(|m| !set.contains(*m)) {
                let Some(d) = known.get(mac) else { continue };
                let what = |uk: bool| if d.name.is_empty() { d.maker.clone().map(|m| format!("{} {m}", kind_words(&d.kind, uk))).unwrap_or_else(|| kind_words(&d.kind, uk).to_string()) } else { d.name.clone() };
                guard::alert(
                    app,
                    "warn",
                    "new-device",
                    (format!("Новий пристрій у мережі: {}", what(true)), format!("{} · {}. Якщо це не твій і ніхто з домашніх його не підключав — зміни пароль Wi-Fi.", d.ip, d.mac)),
                    (format!("New device on the network: {}", what(false)), format!("{} · {}. If it is not yours and no one at home connected it, change the Wi-Fi password.", d.ip, d.mac)),
                    json!({ "mac": d.mac, "ip": d.ip, "name": d.name, "kind": d.kind }),
                );
            }
            set.extend(fresh);
            kv_set(&j, "devices", &serde_json::to_string(&set).unwrap_or_default());
        }
    }
    *app.state::<HomeState>().scanning.lock().unwrap() = false;
}

fn minute(app: &AppHandle) {
    load(app);
    let nets = lan::networks();
    let state = app.state::<HomeState>();
    let known = state.devices.lock().unwrap().clone();
    let mut st = state.guard.lock().unwrap();
    guard::minute(app, &mut st, &nets, &known);
}

fn doors(app: &AppHandle) {
    let j = app.state::<Journal>();
    for net in lan::networks() {
        let Some(list) = upnp::mappings(net.gateway) else {
            *app.state::<HomeState>().upnp.lock().unwrap() = None;
            continue;
        };
        let learned: Option<Vec<String>> = kv_get(&j, "home:upnp").and_then(|v| serde_json::from_str(&v).ok());
        if let Some(before) = &learned {
            for m in list.iter().filter(|m| !before.contains(&m.key())) {
                let who = known_name(app, &m.client).unwrap_or_else(|| m.client.clone());
                let what = if m.description.is_empty() { String::new() } else { format!(" («{}»)", m.description) };
                guard::alert(
                    app,
                    if upnp::dangerous(m.internal) { "risk" } else { "warn" },
                    "upnp",
                    (
                        format!("{who} відчинив двері в інтернет"),
                        format!("Через UPnP роутер тепер пропускає з інтернету порт {} ({}) на {}:{}{what}. Ігри й приставки так роблять; якщо ти не знаєш, що це, — вимкни UPnP у роутері.", m.external, m.protocol, m.client, m.internal),
                    ),
                    (
                        format!("{who} opened a door to the internet"),
                        format!("Through UPnP the router now lets port {} ({}) in from the internet to {}:{}{what}. Games and consoles do this; if you do not know what it is, turn UPnP off in the router.", m.external, m.protocol, m.client, m.internal),
                    ),
                    json!({ "port": m.external, "client": m.client }),
                );
            }
        }
        kv_set(&j, "home:upnp", &serde_json::to_string(&list.iter().map(|m| m.key()).collect::<Vec<_>>()).unwrap_or_default());
        *app.state::<HomeState>().upnp.lock().unwrap() = Some(list);
    }
}

pub fn start(app: &AppHandle) {
    guard::start_canary(app);
    let s = Duration::from_secs;
    crate::scheduler::add("home.scan", s(45), s(300), false, scan);
    crate::scheduler::add("home.guard", s(70), s(60), false, minute);
    crate::scheduler::add("home.doors", s(120), s(600), false, doors);
    crate::scheduler::add("home.pause", s(90), s(60), false, centre::keep_pauses);
    crate::scheduler::add("home.forecast", s(300), s(6 * 3600), false, forecast::tell);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Net {
    pub own: String,
    pub gateway: String,
    pub adapter: String,
    pub dns: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub devices: Vec<Device>,
    pub nets: Vec<Net>,
    pub last_scan: i64,
    pub scanning: bool,
    /// Doors forwarded by the router through UPnP; None when the router has no UPnP (or it is off).
    pub upnp: Option<Vec<upnp::Mapping>>,
    pub canary: bool,
    pub canary_ports: Vec<u16>,
    /// Failed sign-ins can be read (only as administrator).
    pub signins: bool,
    pub forecast: Vec<forecast::Forecast>,
    /// When the first look was done: devices first seen then were already here, not new.
    pub learned_at: i64,
    /// This PC's place in the home (centre or member), and the home's groups.
    pub role: centre::Role,
    pub groups: Vec<centre::Group>,
}

pub fn view(app: &AppHandle) -> View {
    let state = app.state::<HomeState>();
    View {
        devices: devices(app),
        nets: lan::networks().into_iter().map(|n| Net { own: n.own.to_string(), gateway: n.gateway.to_string(), adapter: n.adapter, dns: n.dns }).collect(),
        last_scan: *state.last_scan.lock().unwrap(),
        scanning: *state.scanning.lock().unwrap(),
        upnp: state.upnp.lock().unwrap().clone(),
        canary: crate::settings::on(&app.state::<Journal>(), "home_canary"),
        canary_ports: guard::CANARY_UP.lock().unwrap().clone(),
        signins: crate::system::is_elevated(),
        forecast: forecast::all(app),
        learned_at: kv_get(&app.state::<Journal>(), "home:learned").and_then(|v| v.parse().ok()).unwrap_or(0),
        role: centre::role(app),
        groups: centre::groups(app),
    }
}

/// Marks a device: trusted (known, not to be told about), watched (told when it goes silent), its name.
pub fn set(app: &AppHandle, mac: &str, trusted: Option<bool>, watched: Option<bool>, name: Option<String>) -> Result<(), String> {
    load(app);
    let state = app.state::<HomeState>();
    let mut d = state.devices.lock().unwrap();
    let dev = d.get_mut(mac).ok_or("unknown-device")?;
    if let Some(t) = trusted {
        dev.trusted = t;
    }
    if let Some(w) = watched {
        dev.watched = w;
    }
    if let Some(n) = name {
        let n: String = n.trim().chars().take(60).collect();
        dev.name_from = if n.is_empty() { String::new() } else { "user".into() };
        dev.name = n;
        if dev.name.is_empty() {
            dev.looked = 0;
        }
    }
    let copy = dev.clone();
    drop(d);
    save(app, &[&copy]);
    Ok(())
}

/// Says what a device is to this home: "mine", "family", "guest" (for `days`, 0 = no limit), "stranger",
/// or "" (not sorted). A stranger is told every time it comes back; a guest when its time is over.
pub fn set_trust(app: &AppHandle, mac: &str, trust: &str, days: Option<i64>) -> Result<(), String> {
    if !matches!(trust, "" | "mine" | "family" | "guest" | "stranger") {
        return Err("bad-request".into());
    }
    load(app);
    let state = app.state::<HomeState>();
    let copy = {
        let mut d = state.devices.lock().unwrap();
        let dev = d.get_mut(mac).ok_or("unknown-device")?;
        dev.trust = trust.to_string();
        dev.trusted = matches!(trust, "mine" | "family");
        dev.guest_until = match (trust, days) {
            ("guest", Some(n)) if n > 0 => crate::timeline::now() + n * 86_400,
            _ => 0,
        };
        dev.clone()
    };
    save(app, &[&copy]);
    Ok(())
}

/// The PC's own screen (the first-run setup): this PC is the home's centre ("centre"), or not chosen ("none").
#[tauri::command]
pub fn home_set_role(app: AppHandle, role: String) -> Result<centre::Role, String> {
    let name = sysinfo::System::host_name().unwrap_or_default();
    centre::set_role(&app, &role, &name)
}

#[tauri::command]
pub fn home_trust(app: AppHandle, mac: String, trust: String, days: Option<i64>) -> Result<View, String> {
    set_trust(&app, &mac, &trust, days)?;
    Ok(view(&app))
}

/// Names the device at an address (a device without the app naming itself on the PC's page).
pub fn name_by_ip(app: &AppHandle, ip: &str, name: &str) -> Result<(), String> {
    load(app);
    let mac = app.state::<HomeState>().devices.lock().unwrap().values().find(|d| d.ip == ip && !d.this_pc).map(|d| d.mac.clone()).ok_or("unknown-device")?;
    set(app, &mac, Some(true), None, Some(name.to_string()))?;
    // Someone at home naming their own device: family, unless already sorted otherwise.
    if app.state::<HomeState>().devices.lock().unwrap().get(&mac).is_some_and(|d| d.trust.is_empty()) {
        set_trust(app, &mac, "family", None)?;
    }
    let state = app.state::<HomeState>();
    let copy = {
        let mut d = state.devices.lock().unwrap();
        let dev = d.get_mut(&mac).ok_or("unknown-device")?;
        dev.name_from = "self-named".into();
        dev.clone()
    };
    save(app, &[&copy]);
    Ok(())
}

/// A message to the device: it reaches it if it is a phone with the DelphEye app paired to this PC.
/// Err("no-app") otherwise (a phone without the app cannot be sent anything from the network).
pub fn message(app: &AppHandle, mac: &str, text: &str, from: &str) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err("empty".into());
    }
    let to = devices(app).into_iter().find(|d| d.mac == mac).ok_or("unknown-device")?.app.ok_or("no-app")?;
    crate::companion::send_message(app, &to, from, text)?;
    Ok(to)
}

#[tauri::command]
pub fn home_message(app: AppHandle, mac: String, text: String) -> Result<String, String> {
    message(&app, &mac, &text, &sysinfo::System::host_name().unwrap_or_default())
}

#[tauri::command]
pub fn home_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command]
pub async fn home_scan(app: AppHandle) -> Result<View, String> {
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || scan(&a)).await.map_err(|e| e.to_string())?;
    Ok(view(&app))
}

#[tauri::command]
pub fn home_set(app: AppHandle, mac: String, trusted: Option<bool>, watched: Option<bool>, name: Option<String>) -> Result<View, String> {
    set(&app, &mac, trusted, watched, name)?;
    Ok(view(&app))
}

#[tauri::command]
pub async fn home_ask(app: AppHandle, question: String, nodes: Option<Value>) -> Result<eye::Answer, String> {
    tauri::async_runtime::spawn_blocking(move || eye::ask(&app, &question, nodes.as_ref())).await.map_err(|e| e.to_string())
}

/// Home alerts of the last days, newest first (for the page and the phone).
pub fn recent(app: &AppHandle, days: i64) -> Vec<Value> {
    crate::watcher::alerts_after(app, 0, 200).into_iter().filter(|a| a["at"].as_i64().unwrap_or(0) > crate::timeline::now() - days * 86_400).collect()
}
