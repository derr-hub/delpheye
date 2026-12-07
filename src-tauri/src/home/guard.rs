//! The home's guard: what in the network is not as it should be, told the moment it is seen.
//!
//! - someone answering for the router (ARP spoofing: the way to listen in on a whole home network);
//! - the router itself or the internet gone, and back (with how long it was gone);
//! - the DNS servers changed (the way to send every site to a fake one);
//! - a device under watch (a server, a NAS, a camera) not answering;
//! - someone knocking on doors no one in a home uses (a port scan: the first step of a break-in);
//! - a device opening a door to the internet through the router (UPnP);
//! - password guessing at this PC (failed sign-ins; Windows lets administrators read them).

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use super::lan::{Device, Neighbour, Net};
use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set};

/// Raises a home alert worded in both languages; `event` says which kind, for the Eye and the phone.
pub fn alert(app: &AppHandle, level: &str, event: &str, uk: (String, String), en: (String, String), extra: Value) {
    let now_uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    let mut v = crate::watcher::text::both(uk, en, now_uk);
    v["event"] = json!(event);
    if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
        o.extend(e);
    }
    crate::watcher::raise(app, "home", level, v);
}

/// What the router's address answers with now, against what was learned.
#[derive(Debug, PartialEq)]
pub enum Gw {
    /// As learned.
    Same,
    /// Not learned yet: learn this.
    Learn(String),
    /// Another device on the network answers for the router: someone listens in.
    Spoof { was: String, now: String, other: Ipv4Addr },
    /// A new hardware address no one else uses: most likely a new router.
    Changed { was: String, now: String },
    /// The router is not in the table right now.
    Unknown,
}

pub fn judge_gateway(learned: Option<&str>, table: &[Neighbour], gw: Ipv4Addr) -> Gw {
    let Some(now) = table.iter().find(|n| n.ip == gw).map(|n| n.mac.clone()) else { return Gw::Unknown };
    let Some(was) = learned else { return Gw::Learn(now) };
    if was == now {
        return Gw::Same;
    }
    match table.iter().find(|n| n.mac == now && n.ip != gw) {
        Some(o) => Gw::Spoof { was: was.to_string(), now, other: o.ip },
        None => Gw::Changed { was: was.to_string(), now },
    }
}

/// Counters between minutes.
#[derive(Default)]
pub struct State {
    gw_fail: HashMap<Ipv4Addr, u32>,
    gw_down: HashMap<Ipv4Addr, i64>,
    net_fail: u32,
    net_down: Option<i64>,
    watch_fail: HashMap<String, u32>,
    watch_down: HashMap<String, i64>,
    last_logons: Option<Instant>,
}

fn name_of(d: &Device) -> String {
    if !d.name.is_empty() {
        d.name.clone()
    } else {
        format!("{} ({})", d.ip, d.mac)
    }
}

fn mins(secs: i64) -> i64 {
    (secs / 60).max(1)
}

/// Everything checked once a minute.
pub fn minute(app: &AppHandle, st: &mut State, nets: &[Net], known: &HashMap<String, Device>) {
    let j = app.state::<Journal>();
    let now = crate::timeline::now();
    let table = super::lan::neighbours();

    for net in nets {
        // Someone answering for the router.
        let key = format!("home:gw:{}", net.gateway);
        match judge_gateway(kv_get(&j, &key).as_deref(), &table, net.gateway) {
            Gw::Learn(mac) => kv_set(&j, &key, &mac),
            Gw::Spoof { was, now: mac, other } => {
                if cooled(&format!("spoof:{mac}"), 1800) {
                    let who = known.get(&mac).map(name_of).unwrap_or_else(|| other.to_string());
                    alert(
                        app,
                        "risk",
                        "spoof",
                        (
                            "Хтось видає себе за роутер".into(),
                            format!("Пристрій {who} відповідає за адресу роутера {}. Так перехоплюють увесь трафік мережі (підслуховування). Не вводь паролі, доки це не зникне; перевір, чий це пристрій, і перезавантаж роутер.", net.gateway),
                        ),
                        (
                            "Someone poses as the router".into(),
                            format!("Device {who} answers for the router's address {}. This is how a whole network's traffic is intercepted (eavesdropping). Do not type passwords until it is gone; check whose device it is and restart the router.", net.gateway),
                        ),
                        json!({ "was": was, "now": mac, "other": other.to_string(), "gateway": net.gateway.to_string() }),
                    );
                }
            }
            Gw::Changed { was, now: mac } => {
                kv_set(&j, &key, &mac);
                alert(
                    app,
                    "warn",
                    "router-changed",
                    ("Роутер змінився".into(), format!("За адресою {} тепер інший пристрій ({mac} замість {was}). Якщо ти міняв роутер — усе гаразд; якщо ні, перевір, що це твій.", net.gateway)),
                    ("The router changed".into(), format!("A different device now answers at {} ({mac} instead of {was}). Fine if you replaced the router; if not, check it is yours.", net.gateway)),
                    json!({ "was": was, "now": mac }),
                );
            }
            Gw::Same | Gw::Unknown => {}
        }

        // The DNS servers this network hands out.
        // Per network (its router), not per adapter: moving from a hotspot to home is not a DNS change.
        let gw_mac = table.iter().find(|n| n.ip == net.gateway).map(|n| n.mac.clone()).unwrap_or_default();
        let dkey = format!("home:dns:{gw_mac}");
        let dns = net.dns.iter().filter(|d| !d.contains(':')).cloned().collect::<Vec<_>>().join(", ");
        match kv_get(&j, &dkey) {
            _ if gw_mac.is_empty() => {}
            None if !dns.is_empty() => kv_set(&j, &dkey, &dns),
            Some(was) if !dns.is_empty() && was != dns => {
                kv_set(&j, &dkey, &dns);
                alert(
                    app,
                    "warn",
                    "dns",
                    ("Змінилися DNS-сервери".into(), format!("Мережа «{}» тепер питає адреси сайтів у {dns} (було {was}). Якщо ти цього не робив — так підміняють сайти на підроблені; перевір налаштування роутера.", net.adapter)),
                    ("The DNS servers changed".into(), format!("Network \u{201c}{}\u{201d} now asks {dns} for site addresses (was {was}). If you did not do this, it is how sites are swapped for fakes; check the router's settings.", net.adapter)),
                    json!({ "was": was, "now": dns }),
                );
            }
            _ => {}
        }

        // The router answering at all.
        let up = crate::network::win::ping(net.gateway, 1000).is_some() || table.iter().any(|n| n.ip == net.gateway && n.fresh);
        let fails = st.gw_fail.entry(net.gateway).or_default();
        if up {
            *fails = 0;
            if let Some(since) = st.gw_down.remove(&net.gateway) {
                alert(
                    app,
                    "info",
                    "gateway-up",
                    ("Роутер знову на зв'язку".into(), format!("Його не було {} хв.", mins(now - since))),
                    ("The router is back".into(), format!("It was gone for {} min.", mins(now - since))),
                    json!({ "minutes": mins(now - since) }),
                );
            }
        } else {
            *fails += 1;
            if *fails == 3 {
                st.gw_down.insert(net.gateway, now - 180);
                alert(
                    app,
                    "warn",
                    "gateway-down",
                    ("Роутер не відповідає".into(), format!("Уже 3 хв немає відповіді від {}. Перевір живлення роутера.", net.gateway)),
                    ("The router does not answer".into(), format!("No answer from {} for 3 min. Check the router's power.", net.gateway)),
                    json!({}),
                );
            }
        }
    }

    // The internet behind the router.
    if !nets.is_empty() {
        match crate::network::win::windows_online() {
            Some(true) => {
                st.net_fail = 0;
                if let Some(since) = st.net_down.take() {
                    alert(
                        app,
                        "info",
                        "internet-up",
                        ("Інтернет повернувся".into(), format!("Його не було {} хв.", mins(now - since))),
                        ("The internet is back".into(), format!("It was gone for {} min.", mins(now - since))),
                        json!({ "minutes": mins(now - since) }),
                    );
                }
            }
            Some(false) => {
                st.net_fail += 1;
                if st.net_fail == 2 {
                    st.net_down = Some(now - 120);
                    alert(
                        app,
                        "warn",
                        "internet-down",
                        ("Інтернет зник".into(), "Роутер на зв'язку, але інтернету за ним немає вже 2 хв. Часто це провайдер.".into()),
                        ("The internet is gone".into(), "The router answers, but there has been no internet behind it for 2 min. Often the provider.".into()),
                        json!({}),
                    );
                }
            }
            None => {}
        }
    }

    // Devices under watch.
    for d in known.values().filter(|d| d.watched && !d.this_pc) {
        let Ok(ip) = d.ip.parse::<Ipv4Addr>() else { continue };
        let alive = crate::network::win::ping(ip, 1000).is_some()
            || table.iter().any(|n| n.mac == d.mac && n.fresh)
            || d.ports.iter().take(2).any(|p| TcpStream::connect_timeout(&SocketAddr::from((ip, *p)), Duration::from_millis(600)).is_ok());
        let fails = st.watch_fail.entry(d.mac.clone()).or_default();
        if alive {
            *fails = 0;
            if let Some(since) = st.watch_down.remove(&d.mac) {
                let n = name_of(d);
                alert(
                    app,
                    "info",
                    "watched-up",
                    (format!("{n} знову на зв'язку"), format!("Не відповідав {} хв.", mins(now - since))),
                    (format!("{n} is back"), format!("It did not answer for {} min.", mins(now - since))),
                    json!({ "mac": d.mac, "minutes": mins(now - since) }),
                );
            }
        } else {
            *fails += 1;
            if *fails == 3 {
                st.watch_down.insert(d.mac.clone(), now - 180);
                let n = name_of(d);
                alert(
                    app,
                    if matches!(d.kind.as_str(), "server" | "nas" | "camera" | "agent") { "risk" } else { "warn" },
                    "watched-down",
                    (format!("{n} не відповідає"), format!("Пристрій під наглядом ({}) мовчить уже 3 хв.", d.ip)),
                    (format!("{n} does not answer"), format!("The watched device ({}) has been silent for 3 min.", d.ip)),
                    json!({ "mac": d.mac }),
                );
            }
        }
    }

    // Password guessing at this PC: Windows lets only administrators read sign-in failures.
    if crate::system::is_elevated() && st.last_logons.is_none_or(|t| t.elapsed() >= Duration::from_secs(120)) {
        st.last_logons = Some(Instant::now());
        logons(app);
    }
}

/// True at most once per `secs` for the same key (in this run).
pub fn cooled(key: &str, secs: u64) -> bool {
    static LAST: Mutex<Vec<(String, Instant)>> = Mutex::new(Vec::new());
    let mut l = LAST.lock().unwrap();
    l.retain(|(_, t)| t.elapsed() < Duration::from_secs(secs.max(60)));
    if l.iter().any(|(k, _)| k == key) {
        return false;
    }
    l.push((key.to_string(), Instant::now()));
    true
}

/// Failed sign-ins in the last 5 minutes, by where they came from: (source, user, count).
pub fn failed_signins(xml: &str) -> Vec<(String, String, u32)> {
    let mut by: HashMap<(String, String), u32> = HashMap::new();
    for ev in xml.split("</Event>") {
        let data = |name: &str| {
            let tag = format!("<Data Name='{name}'>");
            ev.find(&tag).and_then(|i| ev[i + tag.len()..].split('<').next()).map(str::to_string).unwrap_or_default()
        };
        if !ev.contains("<EventID>4625</EventID>") {
            continue;
        }
        let ip = data("IpAddress");
        let ip = if ip.is_empty() || ip == "-" { "local".to_string() } else { ip };
        *by.entry((ip, data("TargetUserName"))).or_default() += 1;
    }
    let mut v: Vec<_> = by.into_iter().map(|((ip, u), n)| (ip, u, n)).collect();
    v.sort_by(|a, b| b.2.cmp(&a.2));
    v
}

fn logons(app: &AppHandle) {
    use std::os::windows::process::CommandExt;
    let Some(windows) = crate::system::Dirs::real().map(|d| d.windows) else { return };
    let q = "*[System[(EventID=4625) and TimeCreated[timediff(@SystemTime) <= 300000]]]";
    let Ok(out) = std::process::Command::new(windows.join("System32").join("wevtutil.exe")).args(["qe", "Security", &format!("/q:{q}"), "/f:xml", "/c:300"]).creation_flags(0x0800_0000).output() else { return };
    let xml = String::from_utf8_lossy(&out.stdout);
    for (ip, user, n) in failed_signins(&xml).into_iter().filter(|x| x.2 >= 3) {
        if !cooled(&format!("logon:{ip}"), 1800) {
            continue;
        }
        let from_uk = if ip == "local" { "на самому комп'ютері".to_string() } else { format!("з {ip}") };
        let from_en = if ip == "local" { "at the computer itself".to_string() } else { format!("from {ip}") };
        alert(
            app,
            "risk",
            "logon",
            ("Хтось підбирає пароль до цього ПК".into(), format!("{n} невдалих спроб увійти за 5 хв {from_uk} (ім'я «{user}»). Якщо це не ти — переконайся, що пароль надійний, і вимкни віддалений доступ, якщо він не потрібен.")),
            ("Someone is guessing this PC's password".into(), format!("{n} failed sign-ins in 5 min {from_en} (user \u{201c}{user}\u{201d}). If it is not you, make sure the password is strong and turn off remote access if you do not need it.")),
            json!({ "ip": ip, "user": user, "count": n }),
        );
    }
}

/// Doors no one in a home uses: telnet (and its IoT twin), FTP and VNC. A knock on one is someone
/// trying doors — scanning the network for a way in.
pub const CANARY: &[u16] = &[23, 2323, 21, 5900];

/// Which canary doors are listening (the others are taken by real programs).
pub static CANARY_UP: Mutex<Vec<u16>> = Mutex::new(Vec::new());

pub fn start_canary(app: &AppHandle) {
    for &port in CANARY {
        let Ok(listener) = TcpListener::bind(("0.0.0.0", port)) else { continue };
        CANARY_UP.lock().unwrap().push(port);
        let app = app.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let Ok(peer) = stream.peer_addr() else { continue };
                drop(stream);
                if !crate::settings::on(&app.state::<Journal>(), "home_canary") {
                    continue;
                }
                let IpAddr::V4(ip) = peer.ip() else { continue };
                if ip.is_loopback() || !(ip.is_private() || ip.is_link_local()) || super::lan::networks().iter().any(|n| n.own == ip) {
                    continue;
                }
                if !cooled(&format!("canary:{ip}"), 3600) {
                    continue;
                }
                let who = super::known_name(&app, &ip.to_string()).unwrap_or_else(|| ip.to_string());
                alert(
                    &app,
                    "risk",
                    "canary",
                    ("Хтось перевіряє цей ПК на вразливі місця".into(), format!("{who} постукав у порт {port}, яким удома ніхто не користується. Так сканують мережу перед зломом. Якщо це не ти запускав сканер — з'ясуй, що це за пристрій, і зміни пароль Wi-Fi.")),
                    ("Someone is probing this PC for a way in".into(), format!("{who} knocked on port {port}, which nothing in a home uses. Networks are scanned like this before a break-in. If you did not run a scanner, find out what that device is and change the Wi-Fi password.")),
                    json!({ "ip": ip.to_string(), "port": port }),
                );
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(ip: [u8; 4], mac: &str) -> Neighbour {
        Neighbour { ip: Ipv4Addr::from(ip), mac: mac.into(), fresh: true }
    }

    #[test]
    fn tells_a_spoofed_router_from_a_new_one() {
        let gw = Ipv4Addr::new(192, 168, 1, 1);
        let table = vec![n([192, 168, 1, 1], "AA"), n([192, 168, 1, 7], "BB")];
        assert_eq!(judge_gateway(None, &table, gw), Gw::Learn("AA".into()));
        assert_eq!(judge_gateway(Some("AA"), &table, gw), Gw::Same);
        // The router's address now answers with the hardware address of 192.168.1.7.
        let spoofed = vec![n([192, 168, 1, 1], "BB"), n([192, 168, 1, 7], "BB")];
        assert_eq!(judge_gateway(Some("AA"), &spoofed, gw), Gw::Spoof { was: "AA".into(), now: "BB".into(), other: Ipv4Addr::new(192, 168, 1, 7) });
        let replaced = vec![n([192, 168, 1, 1], "CC")];
        assert_eq!(judge_gateway(Some("AA"), &replaced, gw), Gw::Changed { was: "AA".into(), now: "CC".into() });
        assert_eq!(judge_gateway(Some("AA"), &[], gw), Gw::Unknown);
    }

    #[test]
    fn counts_failed_signins_by_source() {
        let ev = |ip: &str, user: &str| format!("<Event><System><EventID>4625</EventID></System><EventData><Data Name='TargetUserName'>{user}</Data><Data Name='IpAddress'>{ip}</Data></EventData></Event>");
        let xml = [ev("192.168.1.9", "admin"), ev("192.168.1.9", "admin"), ev("192.168.1.9", "admin"), ev("-", "danii")].join("\n");
        let v = failed_signins(&xml);
        assert_eq!(v[0], ("192.168.1.9".into(), "admin".into(), 3));
        assert_eq!(v[1], ("local".into(), "danii".into(), 1));
    }
}
