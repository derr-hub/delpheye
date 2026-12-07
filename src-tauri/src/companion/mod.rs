//! The link to DelphEye Companion on the user's Android phone.
//!
//! While the user has pairing open, DelphEye listens on the home network. The phone first proves it
//! was shown the 6-digit code (from the screen or the QR code) and receives a token; with that it
//! sends a frame every second: the Wi-Fi it hears, its compass heading and its step count. Only
//! private (home-network) addresses are answered; five wrong codes replace the code.
//!
//! Once paired, the phone is also a remote panel: it asks for the PC's state (load, temperatures, FPS, the game
//! in front) and for new alerts. The pairing is kept in Windows' Credential Manager, so DelphEye listens again
//! after a restart and the phone does not have to pair anew; "Unpair" forgets it.
//!
//! The phone app itself comes from here too: the installer puts DelphEye-Companion.apk next to DelphEye, and
//! the phone downloads it over the home network from a QR code on the Phone page — no store, no internet.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

mod door;
mod remote;

pub const PORT: u16 = 47811;
/// Where the pairing is kept (Credential Manager).
const SECRET: &str = "delpheye-phone";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    pub bssid: String,
    #[serde(default)]
    pub ssid: String,
    pub rssi: i32,
    #[serde(default)]
    pub freq: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// Phone clock, Unix ms.
    pub t: i64,
    /// Compass heading, degrees clockwise from north, when the phone has one.
    pub heading: Option<f32>,
    /// Steps since the app started.
    #[serde(default)]
    pub steps: u32,
    /// The latest Wi-Fi scan (Android limits how often scans run), and when it was taken.
    #[serde(default)]
    pub scan: Vec<Heard>,
    #[serde(default)]
    pub scan_at: Option<i64>,
    /// The network the phone is on and its live signal.
    pub link_bssid: Option<String>,
    pub link_rssi: Option<i32>,
}

#[derive(Default)]
struct Shared {
    code: String,
    /// Every paired phone (a family has several): its token and its name.
    phones: Vec<Phone>,
    wrong: u32,
    last_frame_ms: i64,
    /// The last time the paired phone asked for anything (status, alerts, a frame), in ms.
    seen_ms: i64,
    /// The last time a phone (any device on the home network) reached DelphEye, and from where.
    last_hit: Option<(i64, String)>,
    /// The address that opened the QR page with the right code, and when: the app installed from that
    /// page on that phone pairs without typing the code again (for 15 minutes, once).
    vouched: Option<(String, std::time::Instant)>,
}

/// How long opening the QR page stands in for typing the code.
const VOUCH: Duration = Duration::from_secs(15 * 60);

/// Whether a pairing request carries the code, or comes from the phone that just opened the QR page.
fn may_pair(code: &str, given: &str, vouched: Option<&(String, std::time::Instant)>, peer: &str) -> bool {
    if code.is_empty() {
        return false;
    }
    if given.is_empty() {
        return vouched.is_some_and(|(ip, at)| ip == peer && at.elapsed() < VOUCH);
    }
    given == code
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Phone {
    token: String,
    device: Option<String>,
    #[serde(default)]
    at: i64,
    /// The address it last asked from: the home page names that device after the phone.
    #[serde(default)]
    ip: Option<String>,
}

impl Shared {
    fn knows(&self, token: Option<&str>) -> bool {
        token.is_some_and(|t| !t.is_empty() && self.phones.iter().any(|p| p.token == t))
    }
}

/// Keeps the paired phones in Windows' credential store (the tokens are secrets).
fn keep(s: &Shared) {
    if s.phones.is_empty() {
        crate::router::vault::forget_secret(SECRET);
    } else {
        let _ = crate::router::vault::save_secret(SECRET, &json!({ "phones": s.phones }).to_string());
    }
}

/// The phones kept, in this version's form or the single phone of earlier ones.
fn kept_phones(v: &Value) -> Vec<Phone> {
    if let Some(list) = v.get("phones").and_then(|p| serde_json::from_value::<Vec<Phone>>(p.clone()).ok()) {
        return list;
    }
    v["token"].as_str().map(|t| vec![Phone { token: t.to_string(), device: v["device"].as_str().map(str::to_string), at: 0, ip: None }]).unwrap_or_default()
}

#[derive(Default)]
pub struct CompanionState {
    running: Arc<AtomicBool>,
    shared: Arc<Mutex<Shared>>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub addresses: Vec<String>,
    pub port: u16,
    pub code: String,
    /// What the QR code holds.
    pub link: String,
    pub paired: bool,
    /// The phone paired last, and every paired phone's name.
    pub device: Option<String>,
    pub phones: Vec<String>,
    /// When the paired phone last asked for anything, and last sent a Wi-Fi frame (ms; 0 = not yet).
    pub seen_ms: i64,
    pub frame_ms: i64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Bytes from Windows' own cryptographic generator: codes and tokens no one can predict from the clock.
pub fn secure_bytes(n: usize) -> Vec<u8> {
    use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
    let mut buf = vec![0u8; n];
    // SAFETY: the buffer lives through the call and its length is passed with it.
    let ok = unsafe { BCryptGenRandom(None, &mut buf, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }.is_ok();
    assert!(ok, "BCryptGenRandom failed");
    buf
}

/// Random digits without bias: bytes of 250 and above are thrown away.
fn random_digits(n: usize) -> String {
    let mut out = String::with_capacity(n);
    while out.len() < n {
        for b in secure_bytes(n * 2) {
            if b < 250 && out.len() < n {
                out.push(char::from(b'0' + b % 10));
            }
        }
    }
    out
}

/// 256 random bits as hex.
pub fn token() -> String {
    secure_bytes(32).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// The computer's addresses on the home network, Wi-Fi and cable.
fn local_addresses() -> Vec<String> {
    let mut v: Vec<String> = crate::network::lan_ipv4().into_iter().filter(|ip| ip.is_private()).map(|ip| ip.to_string()).collect();
    v.dedup();
    v
}

fn respond(stream: &mut TcpStream, status: u16, body: &Value) {
    let text = body.to_string();
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        _ => "Not Found",
    };
    let _ = write!(stream, "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\n{text}", text.len());
}

/// One request: the method, the path and the JSON body (at most 256 KB).
fn read_request(stream: &mut TcpStream) -> Option<(String, String, Value)> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next()?.to_string(), parts.next()?.to_string());
    let mut length = 0usize;
    loop {
        let mut h = String::new();
        reader.read_line(&mut h).ok()?;
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().unwrap_or(0);
            }
        }
    }
    if length > 256 * 1024 {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    let json = if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).ok()? };
    Some((method, path, json))
}

const APK: &str = "DelphEye-Companion.apk";

/// The phone app installed next to DelphEye, if it is there.
fn apk_path() -> Option<std::path::PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.join(APK)).filter(|p| p.is_file())
}

/// Sends the phone app as a download.
fn send_apk(stream: &mut TcpStream) {
    send_file(stream, apk_path(), APK, "application/vnd.android.package-archive");
}

/// The Linux agent's builds, installed next to DelphEye like the phone app.
fn agent_path(arch: &str) -> Option<std::path::PathBuf> {
    let name = match arch {
        "x64" => "delpheye-agent-linux-x64",
        "arm64" => "delpheye-agent-linux-arm64",
        _ => return None,
    };
    Some(std::env::current_exe().ok()?.parent()?.join(name)).filter(|p| p.is_file())
}

/// The agent's installer, pointing back at this PC's address on the network it was asked from.
fn agent_script(stream: &TcpStream) -> String {
    let at = stream.local_addr().map(|a| format!("{}:{PORT}", a.ip())).unwrap_or_default();
    include_str!("../../../agent/install-agent.sh").replace("__PC__", &at)
}

fn send_file(stream: &mut TcpStream, path: Option<std::path::PathBuf>, name: &str, mime: &str) {
    let Some(mut file) = path.and_then(|p| std::fs::File::open(p).ok()) else {
        respond(stream, 404, &json!({ "error": "no-file" }));
        return;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let head = [
        "HTTP/1.1 200 OK".to_string(),
        format!("Content-Type: {mime}"),
        format!("Content-Length: {len}"),
        format!("Content-Disposition: attachment; filename=\"{name}\""),
        "Connection: close".to_string(),
        String::new(),
        String::new(),
    ]
    .join("\r\n");
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    if stream.write_all(head.as_bytes()).is_ok() {
        let _ = std::io::copy(&mut file, stream);
    }
}

fn handle(app: &AppHandle, shared: &Arc<Mutex<Shared>>, mut stream: TcpStream, peer: SocketAddr) {
    crate::errlog::write("companion", &format!("connection from {peer}"));
    if !private(peer.ip()) {
        respond(&mut stream, 403, &json!({ "error": "not-home-network" }));
        return;
    }
    let Some((method, path, body)) = read_request(&mut stream) else {
        crate::errlog::write("companion", &format!("unreadable request from {peer}"));
        respond(&mut stream, 400, &json!({ "error": "bad-request" }));
        return;
    };
    // Pairing steps only: frames come every second.
    if path == "/hello" || path == "/pair" {
        crate::errlog::write("companion", &format!("{method} {path} from {peer}"));
    }
    let (route, query) = path.split_once('?').unwrap_or((path.as_str(), ""));
    if method == "GET" {
        shared.lock().unwrap().last_hit = Some((crate::timeline::now(), peer.ip().to_string()));
    }
    let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    match (method.as_str(), route) {
        ("GET", "/agent/install.sh") => {
            crate::errlog::write("companion", &format!("agent installer sent to {peer}"));
            let body = agent_script(&stream);
            let head = ["HTTP/1.1 200 OK", "Content-Type: text/x-shellscript; charset=utf-8", &format!("Content-Length: {}", body.len()), "Connection: close", "", ""].join("\r\n");
            let _ = stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body.as_bytes()));
        }
        ("GET", "/agent/linux-x64" | "/agent/linux-arm64") => {
            let arch = route.rsplit('-').next().unwrap_or_default();
            crate::errlog::write("companion", &format!("agent ({arch}) sent to {peer}"));
            send_file(&mut stream, agent_path(arch), "delpheye-agent", "application/octet-stream");
        }
        ("GET", p) if p.eq_ignore_ascii_case(&format!("/{APK}")) => {
            crate::errlog::write("companion", &format!("phone app sent to {peer}"));
            let _ = app.emit("phone:reached", peer.ip().to_string());
            send_apk(&mut stream);
        }
        ("GET", "/" | "/get") => {
            // The code is shown only to whoever already has it (from the QR on this PC's screen).
            let given = query.split('&').find_map(|kv| kv.strip_prefix("c=")).unwrap_or_default();
            let current = shared.lock().unwrap().code.clone();
            let code = (!current.is_empty() && given == current).then_some(current.as_str());
            if code.is_some() {
                shared.lock().unwrap().vouched = Some((peer.ip().to_string(), std::time::Instant::now()));
            }
            let page = door::get_page(uk, APK, apk_path().is_some(), code, &sysinfo::System::host_name().unwrap_or_default());
            let _ = app.emit("phone:reached", peer.ip().to_string());
            door::html(&mut stream, &page);
        }
        ("GET", "/me") => {
            // A device without the app names itself: whoever opens this page names the address it came from.
            let name = query.split('&').find_map(|kv| kv.strip_prefix("name=")).map(door::url_decode).unwrap_or_default();
            let name: String = name.trim().chars().filter(|c| !c.is_control()).take(40).collect();
            let named = !name.is_empty() && crate::home::name_by_ip(app, &peer.ip().to_string(), &name).is_ok();
            door::html(&mut stream, &door::me_page(uk, &sysinfo::System::host_name().unwrap_or_default(), named.then_some(name.as_str())));
        }
        ("GET", "/check") => {
            crate::errlog::write("companion", &format!("check from {peer}"));
            let _ = app.emit("phone:reached", peer.ip().to_string());
            door::html(&mut stream, &door::check_page(uk));
        }
        ("GET", "/hello") => respond(&mut stream, 200, &json!({ "app": "delpheye", "version": env!("CARGO_PKG_VERSION"), "name": sysinfo::System::host_name().unwrap_or_default() })),
        ("POST", "/pair") => {
            let mut s = shared.lock().unwrap();
            let code = body["code"].as_str().unwrap_or_default();
            if may_pair(&s.code, code, s.vouched.as_ref(), &peer.ip().to_string()) {
                s.vouched = None;
                let t = token();
                let device: Option<String> = body["device"].as_str().map(|d| d.chars().take(60).collect());
                // The same phone pairing again replaces its old token; at most 8 phones are kept.
                s.phones.retain(|p| p.device.is_none() || p.device != device);
                s.phones.push(Phone { token: t.clone(), device, at: crate::timeline::now(), ip: Some(peer.ip().to_string()) });
                if s.phones.len() > 8 {
                    s.phones.remove(0);
                }
                s.wrong = 0;
                keep(&s);
                drop(s);
                crate::errlog::write("companion", "phone paired");
                let _ = app.emit("phone:paired", ());
                respond(&mut stream, 200, &json!({ "token": t }));
            } else if code.is_empty() {
                // The app asks first without a code; that is not a wrong guess.
                respond(&mut stream, 401, &json!({ "error": "need-code" }));
            } else {
                s.wrong += 1;
                if s.wrong >= 5 {
                    s.code = random_digits(6);
                    s.vouched = None;
                    s.wrong = 0;
                    let _ = app.emit("phone:code", s.code.clone());
                }
                respond(&mut stream, 401, &json!({ "error": "wrong-code" }));
            }
        }
        ("POST", "/status" | "/alerts" | "/act" | "/home" | "/home/set" | "/home/message" | "/ask" | "/procs" | "/phones" | "/message/send") if !paired(shared, &body, peer) => respond(&mut stream, 401, &json!({ "error": "not-paired" })),
        ("POST", "/home") => {
            let alerts: Vec<Value> = crate::home::recent(app, 3).into_iter().filter(|a| a["kind"] == "home").take(60).collect();
            respond(&mut stream, 200, &json!({ "home": crate::home::view(app), "alerts": alerts }));
        }
        ("POST", "/home/set") => {
            let mac = body["mac"].as_str().unwrap_or_default();
            let done = crate::home::set(app, mac, body["trusted"].as_bool(), body["watched"].as_bool(), body["name"].as_str().map(str::to_string))
                .and_then(|_| match body["trust"].as_str() {
                    Some(t) => crate::home::set_trust(app, mac, t, body["days"].as_i64()),
                    None => Ok(()),
                });
            match done {
                Ok(()) => respond(&mut stream, 200, &json!({ "home": crate::home::view(app) })),
                Err(e) => respond(&mut stream, 400, &json!({ "error": e })),
            }
        }
        // The home's messenger: who can be written to (this PC and the other paired phones), and sending.
        ("POST", "/phones") => {
            let me = who(shared, &body);
            let s = shared.lock().unwrap();
            let others: Vec<String> = s.phones.iter().map(|p| p.device.clone().unwrap_or_else(|| "Android".into())).filter(|d| Some(d) != me.as_ref()).collect();
            respond(&mut stream, 200, &json!({ "pc": sysinfo::System::host_name().unwrap_or_default(), "phones": others, "me": me }));
        }
        ("POST", "/message/send") => {
            let from = who(shared, &body).unwrap_or_else(|| "Android".into());
            let to = body["to"].as_str().unwrap_or_default().to_string();
            let text: String = body["text"].as_str().unwrap_or_default().trim().chars().take(300).collect();
            if text.is_empty() {
                respond(&mut stream, 400, &json!({ "error": "empty" }));
            } else if to == "pc" {
                // To the PC itself: an alert there (a notification, or the island).
                crate::watcher::raise(app, "message", "info", json!({ "from": from, "text": text, "to": "pc" }));
                respond(&mut stream, 200, &json!({ "to": sysinfo::System::host_name().unwrap_or_default() }));
            } else if shared.lock().unwrap().phones.iter().any(|p| p.device.as_deref() == Some(to.as_str())) {
                match send_message(app, &to, &from, &text) {
                    Ok(()) => respond(&mut stream, 200, &json!({ "to": to })),
                    Err(e) => respond(&mut stream, 400, &json!({ "error": e })),
                }
            } else {
                respond(&mut stream, 400, &json!({ "error": "no-app" }));
            }
        }
        ("POST", "/ask") => {
            let q: String = body["question"].as_str().unwrap_or_default().chars().take(500).collect();
            let nodes = body.get("nodes").cloned();
            respond(&mut stream, 200, &json!(crate::home::eye::ask(app, &q, nodes.as_ref())));
        }
        ("POST", "/procs") => {
            let mut rows = crate::processes::rows();
            rows.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.memory.cmp(&a.memory)));
            let list: Vec<Value> = rows
                .iter()
                .filter(|r| r.kind == "app" || r.cpu >= 1.0 || r.memory >= 300 * 1024 * 1024)
                .take(40)
                .map(|r| json!({ "pid": r.pid, "start": r.start, "name": r.name, "title": r.window.clone().or(r.description.clone()), "cpu": r.cpu, "memory": r.memory, "app": r.kind == "app" }))
                .collect();
            respond(&mut stream, 200, &json!({ "procs": list }));
        }
        ("POST", "/act") => {
            let action = body["action"].as_str().unwrap_or_default();
            crate::errlog::write("companion", &format!("the phone asked: {action}"));
            match remote::act(app, action, body["on"].as_bool(), &body) {
                Ok(()) => {
                    let _ = app.emit("phone:act", action);
                    respond(&mut stream, 200, &json!({ "status": status(app) }));
                }
                Err(e) => respond(&mut stream, 400, &json!({ "error": e })),
            }
        }
        ("POST", "/status") => respond(&mut stream, 200, &status(app)),
        ("POST", "/alerts") => {
            let after = body["after"].as_i64().unwrap_or(0);
            // A message reaches only the phone it was sent to.
            let me = who(shared, &body);
            let list: Vec<Value> = crate::watcher::alerts_after(app, after, 30).into_iter().filter(|a| a["kind"] != "message" || a["to"].as_str() == me.as_deref()).take(20).collect();
            respond(&mut stream, 200, &json!({ "alerts": list }));
        }
        ("POST", "/home/message") => {
            let from = who(shared, &body).unwrap_or_else(|| "Android".into());
            match crate::home::message(app, body["mac"].as_str().unwrap_or_default(), body["text"].as_str().unwrap_or_default(), &from) {
                Ok(to) => respond(&mut stream, 200, &json!({ "to": to })),
                Err(e) => respond(&mut stream, 400, &json!({ "error": e })),
            }
        }
        ("POST", "/frame") => {
            let ok = {
                let s = shared.lock().unwrap();
                s.knows(body["token"].as_str())
            };
            if !ok {
                respond(&mut stream, 401, &json!({ "error": "not-paired" }));
                return;
            }
            match serde_json::from_value::<Frame>(body["frame"].clone()) {
                Ok(frame) => {
                    {
                        let mut s = shared.lock().unwrap();
                        s.last_frame_ms = now_ms();
                        s.seen_ms = s.last_frame_ms;
                    }
                    let _ = app.emit("phone:frame", &frame);
                    respond(&mut stream, 200, &json!({}));
                }
                Err(_) => respond(&mut stream, 400, &json!({ "error": "bad-frame" })),
            }
        }
        _ => respond(&mut stream, 404, &json!({ "error": "not-found" })),
    }
}

fn paired(shared: &Arc<Mutex<Shared>>, body: &Value, peer: SocketAddr) -> bool {
    let mut s = shared.lock().unwrap();
    let ok = s.knows(body["token"].as_str());
    if ok {
        s.seen_ms = now_ms();
        let t = body["token"].as_str().unwrap_or_default();
        if let Some(p) = s.phones.iter_mut().find(|p| p.token == t) {
            p.ip = Some(peer.ip().to_string());
        }
    }
    ok
}

/// The name of the paired phone asking.
fn who(shared: &Arc<Mutex<Shared>>, body: &Value) -> Option<String> {
    let s = shared.lock().unwrap();
    let t = body["token"].as_str()?;
    s.phones.iter().find(|p| p.token == t).map(|p| p.device.clone().unwrap_or_else(|| "Android".into()))
}

/// Paired phones and the address each last asked from: (address, name).
pub fn phone_ips(app: &AppHandle) -> Vec<(String, String)> {
    let state = app.state::<CompanionState>();
    let s = state.shared.lock().unwrap();
    s.phones.iter().filter_map(|p| Some((p.ip.clone()?, p.device.clone().unwrap_or_else(|| "Android".into())))).collect()
}

/// A message to one paired phone: it comes with its alerts (a notification, even with the app closed).
pub fn send_message(app: &AppHandle, to: &str, from: &str, text: &str) -> Result<(), String> {
    let text: String = text.trim().chars().take(300).collect();
    let values = json!({ "to": to, "from": from, "text": text });
    app.state::<crate::journal::Journal>()
        .with(|db| db.execute("INSERT INTO watcher_alerts (at, kind, level, values_json) VALUES (?1, 'message', 'info', ?2)", rusqlite::params![crate::timeline::now(), values.to_string()]).map(|_| ()))
        .map_err(|e| e.to_string())
}

/// What the phone's panel shows, for the home's Eye too.
pub(crate) fn status_now(app: &AppHandle) -> Value {
    status(app)
}

/// What the phone's panel shows: load, temperatures, frames, the game in front and the latest alert.
fn status(app: &AppHandle) -> Value {
    let (cpu, ram) = crate::history::latest().unwrap_or((0.0, 0.0));
    let frame = app.state::<crate::monitor::MonitorState>().sensors.latest();
    let cpu_temp = frame.as_ref().and_then(|f| f.cpu_temp()).filter(|t| *t > 0.0 && *t < 130.0);
    let gpu_temp = frame.as_ref().and_then(|f| f.gpu_temp()).filter(|t| *t > 0.0 && *t < 130.0);
    let gpu = frame.as_ref().and_then(|f| f.sensors().filter(|(h, s)| h.kind.starts_with("Gpu") && s.kind == "Load" && (s.name == "GPU Core" || s.name == "D3D 3D")).map(|(_, s)| s.value).max_by(f64::total_cmp));
    let fps = crate::overlay::fps::current();
    let last = crate::watcher::alerts_after(app, 0, 1).into_iter().next();
    let awake = remote::awake();
    let glance = crate::metrics::glance().unwrap_or_default();
    json!({
        "name": sysinfo::System::host_name().unwrap_or_default(),
        "cpu": (cpu * 10.0).round() / 10.0,
        "ram": (ram * 10.0).round() / 10.0,
        "gpu": gpu.map(|g| g.round()),
        "cpuTemp": cpu_temp.map(|t| t.round()),
        "gpuTemp": gpu_temp.map(|t| t.round()),
        "fps": fps.as_ref().map(|f| f.fps.round()),
        "game": crate::games::current().map(|(name, minutes)| json!({ "name": name.trim_end_matches(".exe"), "minutes": minutes })),
        "gameMode": crate::gamemode::active(),
        // Every address the PC has now (cable and Wi-Fi): the phone tries the others when one goes quiet.
        "addresses": local_addresses(),
        // Since the PC was switched on or woken (not since the last full restart).
        "uptime": awake,
        "on": crate::timeline::now() - awake as i64,
        "gameModeAllowed": crate::gamemode::allowed_now(app),
        "battery": remote::battery(),
        "diskFree": glance.disk_free,
        "diskTotal": glance.disk_total,
        "netRx": glance.net_rx,
        "netTx": glance.net_tx,
        "busy": glance.busy,
        "protection": remote::protection(app),
        "lastAlert": last,
    })
}

fn pairing(state: &CompanionState) -> Pairing {
    let s = state.shared.lock().unwrap();
    let addresses = local_addresses();
    let first = addresses.first().cloned().unwrap_or_else(|| Ipv4Addr::LOCALHOST.to_string());
    Pairing {
        link: format!("delpheye://pair?h={}&p={PORT}&c={}", addresses.join(","), s.code),
        addresses: if addresses.is_empty() { vec![first] } else { addresses },
        port: PORT,
        code: s.code.clone(),
        paired: !s.phones.is_empty(),
        device: s.phones.last().and_then(|p| p.device.clone()),
        phones: s.phones.iter().map(|p| p.device.clone().unwrap_or_else(|| "Android".into())).collect(),
        seen_ms: s.seen_ms,
        frame_ms: s.last_frame_ms,
    }
}

/// Opens the link (if not open yet) and returns what the phone needs to find it.
#[tauri::command]
pub fn companion_start(app: AppHandle, state: State<'_, CompanionState>) -> Result<Pairing, String> {
    {
        let mut s = state.shared.lock().unwrap();
        if s.code.is_empty() {
            s.code = random_digits(6);
            s.vouched = None;
        }
    }
    listen(&app, &state)?;
    crate::errlog::write("companion", "pairing open");
    Ok(pairing(&state))
}

/// Starts answering the phone on the home network, if not already.
fn listen(app: &AppHandle, state: &CompanionState) -> Result<(), String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, PORT)).map_err(|e| {
        state.running.store(false, Ordering::SeqCst);
        format!("port-busy: {e}")
    })?;
    let (running, shared, app) = (state.running.clone(), state.shared.clone(), app.clone());
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            if !running.load(Ordering::SeqCst) {
                break;
            }
            if let Ok(stream) = conn {
                let peer = stream.peer_addr().unwrap_or_else(|_| SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)));
                let (app, shared) = (app.clone(), shared.clone());
                std::thread::spawn(move || handle(&app, &shared, stream, peer));
            }
        }
    });
    Ok(())
}

/// At start: a phone paired before is answered again (its panel works without pairing anew).
pub fn start(app: &AppHandle) {
    let Some(kept) = crate::router::vault::load_secret(SECRET).and_then(|v| serde_json::from_str::<Value>(&v).ok()) else { return };
    let state = app.state::<CompanionState>();
    {
        let mut s = state.shared.lock().unwrap();
        s.phones = kept_phones(&kept);
    }
    if listen(app, &state).is_ok() {
        crate::errlog::write("companion", "listening for the paired phone");
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ApkOffer {
    pub available: bool,
    pub mb: f64,
    /// Download addresses, one per home network address of this PC.
    pub urls: Vec<String>,
    /// The page behind the one QR code: download, install, then pair with the code it shows.
    pub pages: Vec<String>,
    pub code: String,
}

/// Opens the home-network door (if it is not open), opens pairing, and says where the phone gets its app:
/// one QR for both — the page downloads the app and shows the code the app then asks for.
#[tauri::command]
pub fn companion_apk(app: AppHandle, state: State<'_, CompanionState>) -> Result<ApkOffer, String> {
    {
        let mut s = state.shared.lock().unwrap();
        if s.code.is_empty() {
            s.code = random_digits(6);
            s.vouched = None;
        }
    }
    listen(&app, &state)?;
    let code = state.shared.lock().unwrap().code.clone();
    let addresses = local_addresses();
    let pages = addresses.iter().map(|a| format!("http://{a}:{PORT}/get?c={code}")).collect();
    let Some(path) = apk_path() else { return Ok(ApkOffer { available: false, mb: 0.0, urls: Vec::new(), pages, code }) };
    let mb = path.metadata().map(|m| (m.len() as f64 / 1_048_576.0 * 10.0).round() / 10.0).unwrap_or(0.0);
    Ok(ApkOffer { available: true, mb, urls: addresses.into_iter().map(|a| format!("http://{a}:{PORT}/{APK}")).collect(), pages, code })
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// DelphEye answers on the home network.
    pub listening: bool,
    pub addresses: Vec<String>,
    pub port: u16,
    pub firewall: door::Firewall,
    /// A VPN on this PC can send replies away from the home network.
    pub vpn: bool,
    /// When a phone last reached DelphEye (unix seconds), and from which address.
    pub last_hit: Option<(i64, String)>,
    /// Open on the phone: a green tick there means the phone reaches this PC.
    pub check_urls: Vec<String>,
}

/// Does the phone see this PC, and if not, what is in the way. Opens the door to make the check possible.
#[tauri::command]
pub async fn companion_check(app: AppHandle) -> Result<Check, String> {
    let state = app.state::<CompanionState>();
    let listening = listen(&app, &state).is_ok();
    let last_hit = state.shared.lock().unwrap().last_hit.clone();
    let addresses = local_addresses();
    let firewall = tauri::async_runtime::spawn_blocking(door::firewall).await.unwrap_or_default();
    Ok(Check { listening, check_urls: addresses.iter().map(|a| format!("http://{a}:{PORT}/check")).collect(), addresses, port: PORT, firewall, vpn: crate::network::vpn_up(), last_hit })
}

/// Lets the phone in through Windows' firewall: one rule, this program and port, home and work networks only.
#[tauri::command]
pub async fn companion_firewall_allow() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(door::allow).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn companion_state(state: State<'_, CompanionState>) -> Pairing {
    pairing(&state)
}

/// Closes the link and forgets the phone's token: it must pair again.
#[tauri::command]
pub fn companion_stop(state: State<'_, CompanionState>) {
    if state.running.swap(false, Ordering::SeqCst) {
        // Wake the listener so it sees it should stop.
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, PORT)), Duration::from_millis(300));
    }
    let mut s = state.shared.lock().unwrap();
    s.phones.clear();
    s.code.clear();
    crate::router::vault::forget_secret(SECRET);
}

/// Forgets one paired phone by its name; the others keep working.
#[tauri::command]
pub fn companion_forget_phone(state: State<'_, CompanionState>, device: String) -> Pairing {
    {
        let mut s = state.shared.lock().unwrap();
        s.phones.retain(|p| p.device.as_deref().unwrap_or("Android") != device);
        keep(&s);
    }
    pairing(&state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_name_comes_back_whole() {
        assert_eq!(door::url_decode("%D0%A2%D0%B5%D0%BB%D0%B5%D1%84%D0%BE%D0%BD+%D0%BC%D0%B0%D0%BC%D0%B8"), "Телефон мами");
        assert_eq!(door::url_decode("a%2"), "a%2");
        assert!(door::me_page(true, "PC", Some("<b>")).contains("&lt;b&gt;"));
    }

    #[test]
    fn keeps_every_phone_and_reads_the_old_single_one() {
        let old = kept_phones(&json!({ "token": "abc", "device": "Pixel" }));
        assert_eq!((old.len(), old[0].token.as_str(), old[0].device.as_deref()), (1, "abc", Some("Pixel")));
        let many = kept_phones(&json!({ "phones": [{ "token": "a", "device": "Galaxy" }, { "token": "b", "device": null, "at": 5 }] }));
        assert_eq!(many.len(), 2);
        let s = Shared { phones: many, ..Default::default() };
        assert!(s.knows(Some("b")) && !s.knows(Some("c")) && !s.knows(Some("")) && !s.knows(None));
    }

    #[test]
    fn the_qr_page_stands_in_for_the_code_on_that_phone_only() {
        let now = std::time::Instant::now();
        let v = ("192.168.1.20".to_string(), now);
        assert!(may_pair("123456", "123456", None, "192.168.1.30"));
        assert!(!may_pair("123456", "654321", Some(&v), "192.168.1.20"));
        assert!(may_pair("123456", "", Some(&v), "192.168.1.20"));
        assert!(!may_pair("123456", "", Some(&v), "192.168.1.30"));
        assert!(!may_pair("123456", "", None, "192.168.1.20"));
        // Pairing closed: nothing pairs.
        assert!(!may_pair("", "", Some(&v), "192.168.1.20"));
    }

    #[test]
    fn only_home_addresses() {
        assert!(private("192.168.50.10".parse().unwrap()));
        assert!(private("10.0.0.5".parse().unwrap()));
        assert!(!private("8.8.8.8".parse().unwrap()));
        assert!(!private("100.64.0.1".parse().unwrap()));
    }

    #[test]
    fn frames_parse() {
        let f: Frame = serde_json::from_value(json!({ "t": 1, "heading": 90.5, "steps": 12, "scan": [{ "bssid": "AA", "rssi": -50 }], "linkBssid": "AA", "linkRssi": -48 })).unwrap();
        assert_eq!((f.steps, f.scan.len(), f.link_rssi), (12, 1, Some(-48)));
        assert_eq!(random_digits(6).len(), 6);
    }
}
