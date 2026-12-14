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
//! Since 0.10 every request from a phone goes over DelphEye's secure link (the `link` crate: Noise IK, one
//! handshake per request, the protocol's version on the wire). The PC has one static key for good; the phone
//! learns it from the QR code, or with the 6-digit code through SPAKE2, and from then on only this PC can read
//! the phone's requests or answer them. Phones paired by earlier versions (a token, sent in the open) move to
//! the link once, on their first request with the new app; after that their token alone is refused.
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
pub mod hub;
mod roles;
mod remote;

pub const DEFAULT_PORT: u16 = 47811;

/// The door's port: 47811, or (debug builds only) `DELPHEYE_PHONE_PORT`, so a test copy can run beside the
/// installed DelphEye without taking its door.
#[allow(non_snake_case)]
fn PORT() -> u16 {
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var("DELPHEYE_PHONE_PORT").ok().and_then(|p| p.parse().ok()) {
        return p;
    }
    DEFAULT_PORT
}
/// Where the pairing is kept (Credential Manager).
const SECRET: &str = "delpheye-phone";
/// Where the PC's own static key for the secure link is kept (Credential Manager).
const LINK_KEY: &str = "delpheye-link-key";
/// Code pairings (SPAKE2) one code allows before it is replaced: each is one guess at it.
const PAKE_TRIES: u32 = 5;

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
    /// Requests over the link seen lately: none may come twice.
    replay: link::Replay,
    /// Code pairings started with the current code.
    pake_tries: u32,
    /// Invites made by an admin, each for one new phone with its role (1.0).
    invites: Vec<roles::Invite>,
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
    /// Its static key on the secure link (base64); none for a phone paired by an earlier version.
    #[serde(default)]
    key: Option<String>,
    /// Its owner agreed to show the family when it is at home.
    #[serde(default)]
    presence: bool,
    /// When it last asked for anything (s): a phone asking from the home network is at home.
    #[serde(default)]
    seen: i64,
    /// Its role in the home (1.0): admin, family, child, guest. Phones paired before 1.0 are admins.
    #[serde(default = "admin_role")]
    role: String,
    /// What the phone says about itself with each request (1.0.1): its app version and battery.
    #[serde(default)]
    app: Option<String>,
    #[serde(default)]
    battery: Option<u8>,
}

fn admin_role() -> String {
    "admin".into()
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
    v["token"].as_str().map(|t| vec![Phone { token: t.to_string(), device: v["device"].as_str().map(str::to_string), at: 0, ip: None, key: None, presence: false, seen: 0, role: admin_role(), app: None, battery: None }]).unwrap_or_default()
}

/// The PC's own static key for the secure link: made once, kept in Credential Manager.
fn pc_keys() -> link::Keys {
    static KEYS: std::sync::OnceLock<link::Keys> = std::sync::OnceLock::new();
    KEYS.get_or_init(|| {
        if let Some(k) = crate::router::vault::load_secret(LINK_KEY).and_then(|s| link::unb64(&s).ok()).and_then(|b| link::Keys::from_private(&b).ok()) {
            return k;
        }
        let k = link::Keys::new();
        let _ = crate::router::vault::save_secret(LINK_KEY, &link::b64(&k.private));
        crate::errlog::write("companion", "made the PC's key for the secure link");
        k
    })
    .clone()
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
    /// The PC's key in short, to compare with what the phone shows after pairing.
    pub fingerprint: String,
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
    // A photo for the Eye is the largest thing a phone sends (a few hundred KB).
    if length > 1024 * 1024 {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    let json = if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).ok()? };
    Some((method, path, json))
}

const APK: &str = "DelphEye-Companion.apk";

/// The version of the phone app that comes with this DelphEye (it has its own numbers): the phone compares its
/// own with this one, not with DelphEye's, to know whether an update is waiting.
fn phone_app_version() -> &'static str {
    static V: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    V.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("../../../companion/src-tauri/tauri.conf.json")).ok().and_then(|v| v["version"].as_str().map(str::to_string)).unwrap_or_default()
    })
}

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
    let port = PORT();
    let at = stream.local_addr().map(|a| format!("{}:{port}", a.ip())).unwrap_or_default();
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
        ("GET", "/hello") => respond(&mut stream, 200, &json!({ "app": "delpheye", "version": env!("CARGO_PKG_VERSION"), "name": sysinfo::System::host_name().unwrap_or_default(), "link": link::SPEAKS, "now": now_ms(), "phoneApp": if apk_path().is_some() { phone_app_version() } else { "" } })),
        ("POST", "/v1/link") => {
            let answer = link_request(app, shared, &body, peer);
            respond(&mut stream, if answer.get("error").is_some() { 400 } else { 200 }, &answer);
        }
        ("POST", "/v1/pake") => {
            let (status, answer) = pake(app, shared, &body);
            respond(&mut stream, status, &answer);
        }
        ("POST", "/v1/upgrade") => {
            let (status, answer) = upgrade(shared, &body);
            respond(&mut stream, status, &answer);
        }
        // Pairing in the open (before 0.10) is over: the app that comes with this DelphEye pairs over the link.
        ("POST", "/pair") => respond(&mut stream, 400, &json!({ "error": "update-app" })),
        // Test builds only, from this PC only: the Eye's core asked directly (as this PC, or as a phone role).
        #[cfg(debug_assertions)]
        ("POST", "/debug/think") if peer.ip().is_loopback() => {
            let q = body["q"].as_str().unwrap_or_default().to_string();
            let who = match body["role"].as_str() {
                Some(r) => crate::eye::core::Who::Phone { device: "debug".into(), role: r.into() },
                None => crate::eye::core::Who::Pc,
            };
            let ctx = crate::eye::core::Ctx { app: app.clone(), who, uk: !body["en"].as_bool().unwrap_or(false), actions: String::new() };
            let steps = std::sync::Mutex::new(Vec::new());
            let step = crate::eye::core::think(&ctx, &q, &[], &|s| steps.lock().unwrap().push(serde_json::to_value(s).unwrap_or_default()));
            respond(&mut stream, 200, &json!({ "answer": step, "steps": steps.into_inner().unwrap() }));
        }
        ("POST", r) => {
            let (status, answer) = api(app, shared, r, body, peer, false);
            respond(&mut stream, status, &answer);
        }
        _ => respond(&mut stream, 404, &json!({ "error": "not-found" })),
    }
}

/// One request of a paired phone: what it asks, and the answer (status, body). The same over the secure link
/// (`secure`) and, for a phone paired before 0.10 and not moved to the link yet, in the open.
fn api(app: &AppHandle, shared: &Arc<Mutex<Shared>>, route: &str, body: Value, peer: SocketAddr, secure: bool) -> (u16, Value) {
    // Only a paired phone is answered, before anything else (in the open: only one not moved to the link).
    // Every route here, so a new one can never be left open by forgetting to list it.
    if !paired(shared, &body, peer, secure) {
        return (401, json!({ "error": if secure { "not-paired" } else { "use-link" } }));
    }
    // The asker's role, by its token (the PC's own note of the phone, never the phone's own word).
    let role = {
        let s = shared.lock().unwrap();
        let t = body["token"].as_str().unwrap_or_default();
        s.phones.iter().find(|p| !t.is_empty() && p.token == t).map(|p| p.role.clone())
    };
    if let Some(role) = &role {
        let key = if route == "/home/groups" && body.get("groups").is_none() { "/home/groups:read" } else { route };
        if !roles::allowed(role, key) {
            return (403, json!({ "error": "not-allowed", "role": role }));
        }
    }
    match route {
        // Who this phone is to the home.
        "/whoami" => (200, json!({ "name": who(shared, &body), "role": role, "pc": sysinfo::System::host_name().unwrap_or_default() })),
        // An invite for a new phone, its role chosen now (admin only, checked above).
        "/invite" => match make_invite(shared, body["role"].as_str().unwrap_or("family"), body["name"].as_str().unwrap_or_default()) {
            Ok(v) => (200, v),
            Err(e) => (400, json!({ "error": e })),
        },
        // The home's phones and their roles, and changing one (admin only).
        "/phones/list" => (200, json!({ "phones": people(shared) })),
        "/phones/role" => match set_role(shared, body["device"].as_str().unwrap_or_default(), body["role"].as_str().unwrap_or_default()) {
            Ok(()) => (200, json!({ "phones": people(shared) })),
            Err(e) => (400, json!({ "error": e })),
        },
        "/home" => {
            let alerts: Vec<Value> = crate::home::recent(app, 3).into_iter().filter(|a| a["kind"] == "home").take(60).collect();
            (200, json!({ "home": crate::home::view(app), "alerts": alerts }))
        }
        "/home/set" => {
            let mac = body["mac"].as_str().unwrap_or_default();
            let done = crate::home::set(app, mac, body["trusted"].as_bool(), body["watched"].as_bool(), body["name"].as_str().map(str::to_string))
                .and_then(|_| match body["trust"].as_str() {
                    Some(t) => crate::home::set_trust(app, mac, t, body["days"].as_i64()),
                    None => Ok(()),
                });
            match done {
                Ok(()) => (200, json!({ "home": crate::home::view(app) })),
                Err(e) => (400, json!({ "error": e })),
            }
        }
        // The home's messenger: who can be written to (this PC and the other paired phones), and sending.
        "/phones" => {
            let me = who(shared, &body);
            let s = shared.lock().unwrap();
            let others: Vec<String> = s.phones.iter().map(|p| p.device.clone().unwrap_or_else(|| "Android".into())).filter(|d| Some(d) != me.as_ref()).collect();
            let my_role = s.phones.iter().find(|p| Some(p.device.clone().unwrap_or_else(|| "Android".into())) == me).map(|p| p.role.clone());
            (200, json!({ "pc": sysinfo::System::host_name().unwrap_or_default(), "phones": others, "me": me, "role": my_role }))
        }
        "/message/send" => {
            let from = who(shared, &body).unwrap_or_else(|| "Android".into());
            let to = body["to"].as_str().unwrap_or_default().to_string();
            let text: String = body["text"].as_str().unwrap_or_default().trim().chars().take(300).collect();
            if text.is_empty() {
                (400, json!({ "error": "empty" }))
            } else if to == "pc" {
                // To the PC itself: an alert there (a notification, or the island).
                crate::watcher::raise(app, "message", "info", json!({ "from": from, "text": text, "to": "pc" }));
                (200, json!({ "to": sysinfo::System::host_name().unwrap_or_default() }))
            } else if shared.lock().unwrap().phones.iter().any(|p| p.device.as_deref() == Some(to.as_str())) {
                match send_message(app, &to, &from, &text) {
                    Ok(()) => (200, json!({ "to": to })),
                    Err(e) => (400, json!({ "error": e })),
                }
            } else {
                (400, json!({ "error": "no-app" }))
            }
        }
        "/ask" => {
            let q: String = body["question"].as_str().unwrap_or_default().chars().take(500).collect();
            // The Eye's core answers, as this phone: its role limits what the Eye looks at for it.
            let (device, role) = {
                let s = shared.lock().unwrap();
                let t = body["token"].as_str().unwrap_or_default();
                s.phones.iter().find(|p| !t.is_empty() && p.token == t).map(|p| (p.device.clone().unwrap_or_else(|| "Android".into()), p.role.clone())).unwrap_or_else(|| ("Android".into(), "admin".into()))
            };
            let uk = q.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) || app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
            let ctx = crate::eye::core::Ctx { app: app.clone(), who: crate::eye::core::Who::Phone { device, role }, uk, actions: String::new() };
            // Plans the Eye made (a change to confirm) go back with the answer: the phone asks for the person's
            // fingerprint, then "/eye/do" carries one out.
            let plans = std::sync::Mutex::new(Vec::new());
            let step = crate::eye::core::think(&ctx, &q, &[], &|s| {
                if let crate::eye::core::Step::Plan { card, .. } = s {
                    if card["kind"] == "core-plan" {
                        plans.lock().unwrap().push(card.clone());
                    }
                }
            });
            let plans = plans.into_inner().unwrap();
            match step {
                crate::eye::core::Step::Answer { text, evidence, via } => (200, json!({ "text": text, "about": evidence, "via": via, "plans": plans })),
                _ => (200, json!({ "text": "", "via": "rules", "plans": plans })),
            }
        }
        // The Eye does what a phone confirmed (admin only, by the role check; the phone asked for a fingerprint).
        "/eye/do" => {
            let device = who(shared, &body).unwrap_or_else(|| "phone".into());
            let ctx = crate::eye::core::Ctx { app: app.clone(), who: crate::eye::core::Who::Phone { device: device.clone(), role: "admin".into() }, uk: true, actions: String::new() };
            let skill = body["skill"].as_str().unwrap_or_default();
            crate::errlog::write("eye", &format!("{device} confirmed {skill}"));
            match crate::eye::doctor::apply(&ctx, skill, &body["args"]) {
                Ok(v) => (200, json!({ "done": v })),
                Err(e) => (400, json!({ "error": e })),
            }
        }
        // What takes the space, folder by folder (a drive indexed on the PC this session), for the phone's
        // "matryoshka": drive → folder → folder. "/disk/index" starts indexing a drive in the background.
        "/disk" => {
            let state = app.state::<crate::disk::DiskState>();
            let folder = body["drive"].as_str().map(|d| crate::disk::phone_folder(&state, d, body["id"].as_u64().map(|x| x as u32)));
            let (folder, error) = match folder {
                Some(Ok(f)) => (serde_json::to_value(f).unwrap_or_default(), Value::Null),
                Some(Err(e)) => (Value::Null, json!(e)),
                None => (Value::Null, Value::Null),
            };
            (200, json!({ "drives": crate::disk::disk_drives().unwrap_or_default(), "busy": crate::disk::is_busy(&state), "folder": folder, "error": error }))
        }
        "/disk/index" => {
            let drive = body["drive"].as_str().unwrap_or_default().to_string();
            if crate::disk::is_busy(&app.state::<crate::disk::DiskState>()) {
                (409, json!({ "error": "busy" }))
            } else {
                let a = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = crate::disk::disk_index(a.clone(), a.state::<crate::disk::DiskState>(), drive).await;
                });
                (200, json!({ "started": true }))
            }
        }
        // The last game sessions, each with how it went in words (FPS, the slowest moments and why).
        "/games" => {
            let uk = !body["en"].as_bool().unwrap_or(false);
            let list: Vec<Value> = crate::games::load(app).into_iter().take(10).map(|r| {
                let text = crate::games::explain(&r, uk);
                let mut v = serde_json::to_value(&r).unwrap_or_default();
                v["text"] = json!(text);
                v
            }).collect();
            (200, json!({ "sessions": list }))
        }
        // The guest Wi-Fi's name and password, for a QR on the admin's phone (admin only, by the role check).
        "/home/guest" => match crate::router::guest_wifi() {
            Ok(list) => (200, json!({ "guests": list })),
            Err(e) => (409, json!({ "error": e })),
        },
        // The remote's "clean up": what a safe clean-up frees ({run: false}), or doing it ({run: true}).
        "/clean" => match crate::cleanup::quick(app, body["run"].as_bool().unwrap_or(false)) {
            Ok(v) => (200, v),
            Err(e) => (409, json!({ "error": e })),
        },
        // The home's Stories: the report as cards for the phone, since `since` (default: the last 12 hours).
        "/stories" => {
            let since = body["since"].as_i64().unwrap_or(crate::timeline::now() - 12 * 3600);
            let uk = !body["en"].as_bool().unwrap_or(false);
            (200, json!({ "cards": crate::eye::report::stories(app, since, uk) }))
        }
        // "Photo → explain": what the phone photographed (an error, a blue screen, a router's sticker) and the text
        // it read from it on the phone. A model that sees looks at the photo; otherwise the Eye reads the text.
        "/look" => {
            let image = body["image"].as_str().unwrap_or_default();
            let text: String = body["text"].as_str().unwrap_or_default().chars().take(2000).collect();
            let uk = !body["en"].as_bool().unwrap_or(false);
            let prompt = if uk {
                format!("Ти — Око, домашній помічник DelphEye. Людина сфотографувала телефоном те, що бачить (помилка на екрані, синій екран Windows, наклейка роутера, повідомлення). Коротко українською, Markdown: **що це** одним реченням, **що означає** простими словами, **що робити** — 1–3 кроки. Якщо на фото пароль Wi-Fi чи інші секрети — не повторюй їх повністю, лише назви мережі. Текст, розпізнаний на телефоні: «{text}»")
            } else {
                format!("You are the Eye, DelphEye's home helper. The person photographed what they see (an error, a Windows blue screen, a router sticker, a message). Briefly, in Markdown: **what it is** in a sentence, **what it means** plainly, **what to do** — 1–3 steps. If there is a Wi-Fi password or other secret, do not repeat it in full. Text read on the phone: “{text}”")
            };
            let seen = crate::eye::core::brain(app).filter(|_| !image.is_empty()).map(|(p, m)| crate::eye::ai::see(p, &m, &prompt, image));
            match seen {
                Some(Ok(md)) if !md.trim().is_empty() => (200, json!({ "text": md, "via": "model" })),
                _ if !text.trim().is_empty() => {
                    let ctx = crate::eye::core::Ctx { app: app.clone(), who: crate::eye::core::Who::Phone { device: who(shared, &body).unwrap_or_else(|| "Android".into()), role: "admin".into() }, uk, actions: String::new() };
                    let q = format!("{} {text}", if uk { "Поясни, що це означає:" } else { "Explain what this means:" });
                    match crate::eye::core::think(&ctx, &q, &[], &|_| {}) {
                        crate::eye::core::Step::Answer { text: a, via, .. } => {
                            let quote = text.lines().map(|l| format!("> {l}")).collect::<Vec<_>>().join("\n");
                            (200, json!({ "text": format!("{}\n{quote}\n\n{a}", if uk { "Я прочитав на фото:" } else { "I read on the photo:" }), "via": via }))
                        }
                        _ => (200, json!({ "text": "", "via": "rules" })),
                    }
                }
                Some(Err(e)) => (400, json!({ "error": e })),
                _ => (400, json!({ "error": "no-vision" })),
            }
        }
        // The Eye's answer in a natural voice (MP3, base64) — only if this PC's Eye has a GPT key.
        "/speak" => {
            let text = body["text"].as_str().unwrap_or_default().to_string();
            let uk = !body["en"].as_bool().unwrap_or(false);
            match crate::eye::ai::speech(&text, uk) {
                Ok(mp3) => (200, json!({ "mp3": link::b64(&mp3) })),
                Err(e) => (400, json!({ "error": if e.contains("nokey") || e.contains("key") { "no-voice-key".to_string() } else { e } })),
            }
        }
        "/procs" => {
            let mut rows = crate::processes::rows();
            rows.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.memory.cmp(&a.memory)));
            let list: Vec<Value> = rows
                .iter()
                .filter(|r| r.kind == "app" || r.cpu >= 1.0 || r.memory >= 300 * 1024 * 1024)
                .take(40)
                .map(|r| json!({ "pid": r.pid, "start": r.start, "name": r.name, "title": r.window.clone().or(r.description.clone()), "cpu": r.cpu, "memory": r.memory, "app": r.kind == "app" }))
                .collect();
            (200, json!({ "procs": list }))
        }
        "/act" => {
            let action = body["action"].as_str().unwrap_or_default();
            crate::errlog::write("companion", &format!("the phone asked: {action}"));
            match remote::act(app, action, body["on"].as_bool(), &body) {
                Ok(()) => {
                    let _ = app.emit("phone:act", action);
                    (200, json!({ "status": status(app) }))
                }
                Err(e) => (400, json!({ "error": e })),
            }
        }
        "/status" => (200, status(app)),
        // The home's centre, as the phone chose it on its Home map.
        "/role/set" => match crate::home::centre::set_role(app, body["role"].as_str().unwrap_or_default(), body["centre"].as_str().unwrap_or_default()) {
            Ok(r) => {
                // The phone introduces the home's other devices: their keys and addresses.
                if let Some(list) = body.get("peers").and_then(|p| serde_json::from_value::<Vec<hub::Peer>>(p.clone()).ok()) {
                    hub::set_peers(app, &list);
                }
                hub::bump();
                (200, json!({ "role": r, "key": link::b64(&pc_keys().public) }))
            }
            Err(e) => (400, json!({ "error": e })),
        },
        // The centre: every member at once; what changed (waiting for it); passing a sealed request on.
        "/members" => (200, json!({ "members": hub::members(app) })),
        "/events" => {
            let wait = Duration::from_secs(body["wait"].as_u64().unwrap_or(25).min(28));
            let mut v = hub::events(app, body["after"].as_u64().unwrap_or(0), body["own"].as_i64().unwrap_or(0), wait);
            // A message reaches only the phone it was sent to.
            let me = who(shared, &body);
            if let Some(list) = v["alerts"].as_array_mut() {
                list.retain(|a| a["kind"] != "message" || a["to"].as_str() == me.as_deref());
            }
            (200, v)
        }
        "/relay" => hub::relay(app, body["to"].as_str().unwrap_or_default(), &body["wire"]),
        // Who is at home: the family's phones whose owners agreed to show it.
        // Pauses a defender for an hour, until restart, or resumes it (admin only, by the role check above).
        "/protect/pause" => {
            let key = match body["name"].as_str().unwrap_or_default() { "guard" => "guard_auto", "ransom" => "shield_ransom", "usb" => "shield_usb", "net" => "shield_net", "persist" => "shield_persist", "lolbin" => "shield_lolbin", _ => "" };
            let minutes = match body["for"].as_str().unwrap_or_default() { "hour" => Some(60), "restart" => None, _ => Some(0) };
            match crate::settings::pause(key, minutes) {
                Ok(()) => (200, json!({ "protection": remote::protection(app) })),
                Err(e) => (400, json!({ "error": e })),
            }
        }
        "/presence/set" => {
            let t = body["token"].as_str().unwrap_or_default().to_string();
            let mut s = shared.lock().unwrap();
            if let Some(p) = s.phones.iter_mut().find(|p| p.token == t) {
                p.presence = body["on"].as_bool().unwrap_or(false);
            }
            keep(&s);
            (200, json!({}))
        }
        "/presence" => {
            let now = crate::timeline::now();
            let online: Vec<String> = crate::home::devices(app).into_iter().filter(|d| d.online).map(|d| d.ip).collect();
            let s = shared.lock().unwrap();
            let people: Vec<Value> = s
                .phones
                .iter()
                .filter(|p| p.presence)
                .map(|p| {
                    let home = now - p.seen < 300 || p.ip.as_ref().is_some_and(|ip| online.contains(ip));
                    json!({ "name": p.device.clone().unwrap_or_else(|| "Android".into()), "home": home, "since": p.seen })
                })
                .collect();
            (200, json!({ "people": people }))
        }
        // The home's groups: the whole list when `groups` is given, and one step on a group.
        "/home/groups" => {
            let done = match body.get("groups") {
                Some(g) => serde_json::from_value::<Vec<crate::home::centre::Group>>(g.clone()).map_err(|_| "bad-request".to_string()).and_then(|g| crate::home::centre::set_groups(app, g)),
                None => Ok(crate::home::centre::groups(app)),
            };
            match done {
                Ok(g) => (200, json!({ "groups": g })),
                Err(e) => (400, json!({ "error": e })),
            }
        }
        "/home/group/act" => match crate::home::centre::act(app, body["id"].as_str().unwrap_or_default(), body["action"].as_str().unwrap_or_default(), &body) {
            Ok(g) => (200, json!({ "groups": g, "home": crate::home::view(app) })),
            Err(e) => (400, json!({ "error": e })),
        },
        "/alerts" => {
            let after = body["after"].as_i64().unwrap_or(0);
            // A message reaches only the phone it was sent to.
            let me = who(shared, &body);
            let list: Vec<Value> = crate::watcher::alerts_after(app, after, 30).into_iter().filter(|a| a["kind"] != "message" || a["to"].as_str() == me.as_deref()).take(20).collect();
            (200, json!({ "alerts": list }))
        }
        "/home/message" => {
            let from = who(shared, &body).unwrap_or_else(|| "Android".into());
            match crate::home::message(app, body["mac"].as_str().unwrap_or_default(), body["text"].as_str().unwrap_or_default(), &from) {
                Ok(to) => (200, json!({ "to": to })),
                Err(e) => (400, json!({ "error": e })),
            }
        }
        "/frame" => {
            let ok = paired(shared, &body, peer, secure);
            if !ok {
                return (401, json!({ "error": "not-paired" }));
            }
            match serde_json::from_value::<Frame>(body["frame"].clone()) {
                Ok(frame) => {
                    {
                        let mut s = shared.lock().unwrap();
                        s.last_frame_ms = now_ms();
                        s.seen_ms = s.last_frame_ms;
                    }
                    let _ = app.emit("phone:frame", &frame);
                    (200, json!({}))
                }
                Err(_) => (400, json!({ "error": "bad-frame" })),
            }
        }
        _ => (404, json!({ "error": "not-found" })),
    }
}

/// The home's phones with their roles, for an admin (on the phone or the PC).
fn people(shared: &Arc<Mutex<Shared>>) -> Vec<Value> {
    let s = shared.lock().unwrap();
    s.phones
        .iter()
        .map(|p| {
            let fingerprint = p.key.as_deref().and_then(|k| link::unb64(k).ok()).map(|k| link::fingerprint(&k));
            json!({ "device": p.device.clone().unwrap_or_else(|| "Android".into()), "role": p.role, "seen": p.seen, "secure": p.key.is_some(), "presence": p.presence, "paired": p.at, "ip": p.ip, "app": p.app, "battery": p.battery, "fingerprint": fingerprint })
        })
        .collect()
}

/// Changes a phone's role; the home keeps at least one admin.
fn set_role(shared: &Arc<Mutex<Shared>>, device: &str, role: &str) -> Result<(), String> {
    let mut s = shared.lock().unwrap();
    let roles_now: Vec<String> = s.phones.iter().map(|p| p.role.clone()).collect();
    let at = s.phones.iter().position(|p| p.device.as_deref().unwrap_or("Android") == device).ok_or("unknown-phone")?;
    roles::can_change(&roles_now, at, role)?;
    s.phones[at].role = role.to_string();
    keep(&s);
    crate::errlog::write("companion", &format!("{device} is now {role}"));
    Ok(())
}

/// An invite: its QR code downloads the app from this PC and lets the new phone join with the role chosen.
fn make_invite(shared: &Arc<Mutex<Shared>>, role: &str, name: &str) -> Result<Value, String> {
    let invite = roles::Invite::new(role, name, crate::timeline::now())?;
    let mut s = shared.lock().unwrap();
    s.invites.retain(|i| i.until > crate::timeline::now());
    s.invites.push(invite.clone());
    s.invites.truncate(20);
    drop(s);
    let port = PORT();
    let key = link::b64(&pc_keys().public);
    let addresses = local_addresses();
    let pages: Vec<String> = addresses.iter().map(|a| format!("http://{a}:{port}/get?i={}&k={key}", invite.token)).collect();
    let link = format!("delpheye://pair?h={}&p={port}&k={key}&v={}&i={}", addresses.join(","), link::VERSION, invite.token);
    crate::errlog::write("companion", &format!("invite made: {role}"));
    Ok(json!({ "invite": invite, "pages": pages, "link": link }))
}

/// A request over the secure link: opened with the PC's key, answered sealed to the same handshake.
fn link_request(app: &AppHandle, shared: &Arc<Mutex<Shared>>, wire: &Value, peer: SocketAddr) -> Value {
    let keys = pc_keys();
    let inc = {
        let mut s = shared.lock().unwrap();
        link::receive(&keys, wire, &mut s.replay, now_ms())
    };
    let inc = match inc {
        Ok(i) => i,
        Err(e) if e == "version" => return link::version_error(),
        Err(e) => {
            crate::errlog::write("companion", &format!("link request from {peer} refused: {e}"));
            return json!({ "error": e });
        }
    };
    let key = link::b64(&inc.peer);
    let (status, answer) = if inc.path == "/pair" {
        pair(app, shared, &inc.body, &key, peer)
    } else {
        // The phone is who its key says: its token (the PC's own note of it) goes with the request.
        let token = shared.lock().unwrap().phones.iter().find(|p| p.key.as_deref() == Some(key.as_str())).map(|p| p.token.clone());
        match token {
            Some(t) => {
                let mut body = if inc.body.is_object() { inc.body.clone() } else { json!({}) };
                body["token"] = json!(t);
                api(app, shared, &inc.path.clone(), body, peer, true)
            }
            // Another DelphEye of this home (introduced by the phone): only what a centre and its members
            // ask of each other.
            None => match hub::peer_by_key(app, &key) {
                Some(p) => hub::peer_request(app, &p, &inc.path, &inc.body),
                None => (401, json!({ "error": "not-paired" })),
            },
        }
    };
    inc.reply(status, &answer).unwrap_or_else(|e| json!({ "error": e }))
}

/// Pairing over the link: the code proves the phone was shown this PC's screen; its key is kept from now on.
fn pair(app: &AppHandle, shared: &Arc<Mutex<Shared>>, body: &Value, key: &str, peer: SocketAddr) -> (u16, Value) {
    let mut s = shared.lock().unwrap();
    // An invite made by the home's admin: the role (and the person's name) chosen beforehand, no code.
    let invited = match body["invite"].as_str() {
        Some(t) => match roles::redeem(&mut s.invites, t, crate::timeline::now()) {
            Some(i) => Some(i),
            None => return (401, json!({ "error": "bad-invite" })),
        },
        None => None,
    };
    let code = body["code"].as_str().unwrap_or_default();
    if invited.is_none() && code.is_empty() {
        return (401, json!({ "error": "need-code" }));
    }
    if invited.is_none() && !may_pair(&s.code, code, None, &peer.ip().to_string()) {
        s.wrong += 1;
        if s.wrong >= 5 {
            s.code = random_digits(6);
            s.wrong = 0;
            s.pake_tries = 0;
            let _ = app.emit("phone:code", s.code.clone());
        }
        return (401, json!({ "error": "wrong-code" }));
    }
    let device: Option<String> = invited
        .as_ref()
        .map(|i| i.name.clone())
        .filter(|n| !n.is_empty())
        .or_else(|| body["device"].as_str().map(|d| d.chars().take(60).collect()));
    // The code from this PC's screen: whoever sits at the home's PC. The first phone is the home's admin,
    // the next are family until an admin says otherwise.
    let role = invited.as_ref().map(|i| i.role.clone()).unwrap_or_else(|| if s.phones.iter().any(|p| p.role == "admin") { "family".into() } else { "admin".into() });
    // The same phone pairing again (by its key or its name) replaces its old entry; at most 8 are kept.
    s.phones.retain(|p| p.key.as_deref() != Some(key) && (p.device.is_none() || p.device != device));
    s.phones.push(Phone { token: token(), device, at: crate::timeline::now(), ip: Some(peer.ip().to_string()), key: Some(key.to_string()), presence: false, seen: crate::timeline::now(), role: role.clone(), app: None, battery: None });
    if s.phones.len() > 8 {
        s.phones.remove(0);
    }
    s.wrong = 0;
    s.pake_tries = 0;
    s.vouched = None;
    keep(&s);
    drop(s);
    crate::errlog::write("companion", "phone paired over the secure link");
    let _ = app.emit("phone:paired", ());
    (200, json!({ "name": sysinfo::System::host_name().unwrap_or_default(), "fingerprint": link::fingerprint(&pc_keys().public), "role": role }))
}

/// Pairing with the code alone: SPAKE2 hands the phone this PC's key, sealed with what only the code opens.
fn pake(app: &AppHandle, shared: &Arc<Mutex<Shared>>, wire: &Value) -> (u16, Value) {
    let mut s = shared.lock().unwrap();
    if s.code.is_empty() {
        return (401, json!({ "error": "need-code" }));
    }
    s.pake_tries += 1;
    if s.pake_tries > PAKE_TRIES {
        // Each try is one guess at the code: after a few, a new code.
        s.code = random_digits(6);
        s.pake_tries = 0;
        s.wrong = 0;
        let _ = app.emit("phone:code", s.code.clone());
        return (401, json!({ "error": "wrong-code" }));
    }
    match link::pake_answer(&s.code, wire, &pc_keys().public) {
        Ok(v) => (200, v),
        Err(e) if e == "version" => (400, link::version_error()),
        Err(e) => (400, json!({ "error": e })),
    }
}

/// A phone paired before 0.10 moves to the link: with its token it hands over its key and learns the PC's.
/// Once moved, its token alone is no longer answered.
fn upgrade(shared: &Arc<Mutex<Shared>>, body: &Value) -> (u16, Value) {
    let mut s = shared.lock().unwrap();
    let token = body["token"].as_str().unwrap_or_default();
    let key = body["key"].as_str().unwrap_or_default();
    if link::unb64(key).map(|k| k.len() != 32).unwrap_or(true) {
        return (400, json!({ "error": "bad-key" }));
    }
    let Some(phone) = s.phones.iter_mut().find(|p| !token.is_empty() && p.token == token) else {
        return (401, json!({ "error": "not-paired" }));
    };
    if phone.key.is_some() {
        return (401, json!({ "error": "use-link" }));
    }
    phone.key = Some(key.to_string());
    keep(&s);
    crate::errlog::write("companion", "a phone moved to the secure link");
    (200, json!({ "v": link::VERSION, "key": link::b64(&pc_keys().public), "fingerprint": link::fingerprint(&pc_keys().public) }))
}

/// Whether the request comes from a paired phone. In the open (not `secure`) only a phone not moved to the
/// link yet is answered: a moved phone's token alone proves nothing (it once travelled in the open).
fn paired(shared: &Arc<Mutex<Shared>>, body: &Value, peer: SocketAddr, secure: bool) -> bool {
    let mut s = shared.lock().unwrap();
    let t = body["token"].as_str().unwrap_or_default();
    let ok = s.knows(Some(t)) && (secure || s.phones.iter().any(|p| p.token == t && p.key.is_none()));
    if ok {
        s.seen_ms = now_ms();
        let t = body["token"].as_str().unwrap_or_default();
        if let Some(p) = s.phones.iter_mut().find(|p| p.token == t) {
            p.ip = Some(peer.ip().to_string());
            p.seen = crate::timeline::now();
            if let Some(v) = body["phoneApp"].as_str().filter(|v| v.len() <= 20 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')) {
                p.app = Some(v.to_string());
            }
            if let Some(b) = body["phoneBattery"].as_u64().filter(|b| *b <= 100) {
                p.battery = Some(b as u8);
            }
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
    // Where to send the "wake up" packet when this PC sleeps or is off: its wired and Wi-Fi cards.
    let wake: Vec<Value> = crate::network::win::adapters()
        .into_iter()
        .filter(|a| (a.kind == "ethernet" || a.kind == "wifi") && !a.ipv4.is_empty() && a.mac.len() == 17)
        .map(|a| json!({ "mac": a.mac, "ip": a.ipv4[0], "kind": a.kind }))
        .collect();
    json!({
        "wake": wake,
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
        "role": crate::home::centre::role(app),
        // Answering at all means awake; asleep and off are told by the home's centre.
        "power": "active",
        "lastAlert": last,
    })
}

fn pairing(state: &CompanionState) -> Pairing {
    let port = PORT();
    let s = state.shared.lock().unwrap();
    let addresses = local_addresses();
    let first = addresses.first().cloned().unwrap_or_else(|| Ipv4Addr::LOCALHOST.to_string());
    Pairing {
        // The QR code carries the PC's key: the phone then talks to this PC and no other from the first word.
        link: format!("delpheye://pair?h={}&p={port}&c={}&k={}&v={}", addresses.join(","), s.code, link::b64(&pc_keys().public), link::VERSION),
        addresses: if addresses.is_empty() { vec![first] } else { addresses },
        port: PORT(),
        code: s.code.clone(),
        paired: !s.phones.is_empty(),
        device: s.phones.last().and_then(|p| p.device.clone()),
        phones: s.phones.iter().map(|p| p.device.clone().unwrap_or_else(|| "Android".into())).collect(),
        seen_ms: s.seen_ms,
        frame_ms: s.last_frame_ms,
        fingerprint: link::fingerprint(&pc_keys().public),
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
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, PORT())).map_err(|e| {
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
        return;
    }
    // The port was busy (the previous DelphEye still closing, a restart after an update): the phone would
    // never be answered until pairing was opened by hand. Try again for a while.
    let app = app.clone();
    std::thread::spawn(move || {
        for _ in 0..60 {
            std::thread::sleep(Duration::from_secs(5));
            let state = app.state::<CompanionState>();
            if state.shared.lock().unwrap().phones.is_empty() || listen(&app, &state).is_ok() {
                crate::errlog::write("companion", "listening for the paired phone (after a retry)");
                return;
            }
        }
        crate::errlog::write("companion", "the phone's port stays busy");
    });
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
    // The one QR code: a page the camera opens, and for the app the PC's key on the secure link beside the code.
    let key = link::b64(&pc_keys().public);
    let port = PORT();
    let pages = addresses.iter().map(|a| format!("http://{a}:{port}/get?c={code}&k={key}")).collect();
    let Some(path) = apk_path() else { return Ok(ApkOffer { available: false, mb: 0.0, urls: Vec::new(), pages, code }) };
    let mb = path.metadata().map(|m| (m.len() as f64 / 1_048_576.0 * 10.0).round() / 10.0).unwrap_or(0.0);
    Ok(ApkOffer { available: true, mb, urls: addresses.into_iter().map(|a| format!("http://{a}:{port}/{APK}")).collect(), pages, code })
}

/// Just the app, for one more phone (Simple mode's "App" section): its download addresses on the home network,
/// without opening pairing. The door is opened, as a download needs it.
#[tauri::command]
pub fn companion_download(app: AppHandle, state: State<'_, CompanionState>) -> Result<ApkOffer, String> {
    listen(&app, &state)?;
    let port = PORT();
    let addresses = local_addresses();
    let Some(path) = apk_path() else { return Ok(ApkOffer { available: false, mb: 0.0, urls: Vec::new(), pages: Vec::new(), code: String::new() }) };
    let mb = path.metadata().map(|m| (m.len() as f64 / 1_048_576.0 * 10.0).round() / 10.0).unwrap_or(0.0);
    Ok(ApkOffer { available: true, mb, urls: addresses.into_iter().map(|a| format!("http://{a}:{port}/{APK}")).collect(), pages: Vec::new(), code: String::new() })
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
    let port = PORT();
    Ok(Check { listening, check_urls: addresses.iter().map(|a| format!("http://{a}:{port}/check")).collect(), addresses, port: PORT(), firewall, vpn: crate::network::vpn_up(), last_hit })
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
        let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, PORT())), Duration::from_millis(300));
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

/// The PC's own screen writes to a phone of the home — or makes it ring ("find my phone"), loud even when
/// it is silenced (its background watch plays the alarm sound).
#[tauri::command]
pub fn companion_message(app: AppHandle, state: State<'_, CompanionState>, to: String, text: String, ring: bool) -> Result<(), String> {
    if !state.shared.lock().unwrap().phones.iter().any(|p| p.device.as_deref().unwrap_or("Android") == to) {
        return Err("unknown-phone".into());
    }
    let from = sysinfo::System::host_name().unwrap_or_default();
    let text: String = text.trim().chars().take(300).collect();
    let values = json!({ "to": to, "from": from, "text": text, "ring": ring });
    app.state::<crate::journal::Journal>()
        .with(|db| db.execute("INSERT INTO watcher_alerts (at, kind, level, values_json) VALUES (?1, 'message', ?2, ?3)", rusqlite::params![crate::timeline::now(), if ring { "risk" } else { "info" }, values.to_string()]).map(|_| ()))
        .map_err(|e| e.to_string())?;
    hub::bump();
    Ok(())
}

/// The Eye tells a phone of the home something long (a found cause, a report): Markdown, up to 6000 characters.
/// `to` is the phone's name; "" = this PC's person's own phone (see `my_phone`).
pub fn send_to_phone(app: &AppHandle, to: &str, text: &str) -> Result<(), String> {
    let state = app.state::<CompanionState>();
    let to = if to.is_empty() { my_phone(app).ok_or("no-phone")? } else { to.to_string() };
    if !state.shared.lock().unwrap().phones.iter().any(|p| p.device.as_deref().unwrap_or("Android") == to) {
        return Err("unknown-phone".into());
    }
    let from = sysinfo::System::host_name().unwrap_or_default();
    let text: String = text.trim().chars().take(6000).collect();
    let values = json!({ "to": to, "from": from, "text": text, "ring": false, "md": true, "eye": true });
    app.state::<crate::journal::Journal>()
        .with(|db| db.execute("INSERT INTO watcher_alerts (at, kind, level, values_json) VALUES (?1, 'message', 'info', ?2)", rusqlite::params![crate::timeline::now(), values.to_string()]).map(|_| ()))
        .map_err(|e| e.to_string())?;
    hub::bump();
    Ok(())
}

/// The Eye starts a talk (2.0): a message with answer buttons, to the person's phone (or, when that is not
/// known, every admin phone). `mac`: a device it is about, so the notification offers the same answers.
pub fn send_eye_prompt(app: &AppHandle, text: &str, choices: &[Value], mac: Option<&str>) -> Result<(), String> {
    let state = app.state::<CompanionState>();
    let to: Vec<String> = match my_phone(app) {
        Some(p) => vec![p],
        None => state.shared.lock().unwrap().phones.iter().filter(|p| p.role == "admin").map(|p| p.device.clone().unwrap_or_else(|| "Android".into())).collect(),
    };
    if to.is_empty() {
        return Err("no-phone".into());
    }
    let from = sysinfo::System::host_name().unwrap_or_default();
    for phone in to {
        let values = json!({ "to": phone, "from": from, "text": text, "ring": false, "md": true, "eye": true, "choices": choices, "mac": mac, "event": if mac.is_some() { "new-device" } else { "" } });
        app.state::<crate::journal::Journal>()
            .with(|db| db.execute("INSERT INTO watcher_alerts (at, kind, level, values_json) VALUES (?1, 'message', 'info', ?2)", rusqlite::params![crate::timeline::now(), values.to_string()]).map(|_| ()))
            .map_err(|e| e.to_string())?;
    }
    hub::bump();
    Ok(())
}

/// The phone of the person at this PC: the one chosen on the Phone page, else the only admin phone, else the
/// only phone. None when it cannot be told.
pub fn my_phone(app: &AppHandle) -> Option<String> {
    let s = app.state::<CompanionState>();
    let s = s.shared.lock().unwrap();
    let names: Vec<(String, String)> = s.phones.iter().map(|p| (p.device.clone().unwrap_or_else(|| "Android".into()), p.role.clone())).collect();
    let chosen = crate::settings::get(&app.state::<crate::journal::Journal>(), "my_phone");
    if names.iter().any(|(n, _)| *n == chosen) {
        return Some(chosen);
    }
    let admins: Vec<&String> = names.iter().filter(|(_, r)| r == "admin").map(|(n, _)| n).collect();
    match (admins.len(), names.len()) {
        (1, _) => Some(admins[0].clone()),
        (_, 1) => Some(names[0].0.clone()),
        _ => None,
    }
}

/// The PC's own screen makes an invite (whoever sits at the home's PC may).
#[tauri::command]
pub fn companion_invite(app: AppHandle, state: State<'_, CompanionState>, role: String, name: String) -> Result<Value, String> {
    listen(&app, &state)?;
    make_invite(&state.shared, &role, &name)
}

/// The PC's own screen sets a phone's role — also the way back to an admin when the admin's phone is lost.
#[tauri::command]
pub fn companion_set_role(state: State<'_, CompanionState>, device: String, role: String) -> Result<Vec<Value>, String> {
    {
        let mut s = state.shared.lock().unwrap();
        if !roles::ROLES.contains(&role.as_str()) {
            return Err("bad-role".into());
        }
        // At the PC itself the last admin may be replaced, but not removed: someone must stay admin.
        let at = s.phones.iter().position(|p| p.device.as_deref().unwrap_or("Android") == device).ok_or("unknown-phone")?;
        let admins = s.phones.iter().filter(|p| p.role == "admin").count();
        if s.phones[at].role == "admin" && role != "admin" && admins <= 1 {
            return Err("last-admin".into());
        }
        s.phones[at].role = role;
        keep(&s);
    }
    Ok(people(&state.shared))
}

/// The home's phones and their roles, for the PC's Phone page.
#[tauri::command]
pub fn companion_people(state: State<'_, CompanionState>) -> Vec<Value> {
    people(&state.shared)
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
    fn a_token_alone_works_only_until_the_phone_moves_to_the_link() {
        let shared = Arc::new(Mutex::new(Shared::default()));
        let peer = SocketAddr::from(([192, 168, 1, 5], 5000));
        let old = Phone { token: "t-old".into(), device: Some("Old".into()), at: 0, ip: None, key: None, presence: false, seen: 0, role: "admin".into(), app: None, battery: None };
        let moved = Phone { token: "t-new".into(), device: Some("New".into()), at: 0, ip: None, key: Some(link::b64(&[7u8; 32])), presence: false, seen: 0, role: "admin".into(), app: None, battery: None };
        shared.lock().unwrap().phones = vec![old, moved];
        assert!(paired(&shared, &json!({ "token": "t-old" }), peer, false), "not moved yet: still answered");
        assert!(!paired(&shared, &json!({ "token": "t-new" }), peer, false), "moved: its token alone is refused");
        assert!(paired(&shared, &json!({ "token": "t-new" }), peer, true), "over the link it is the phone itself");
        assert!(!paired(&shared, &json!({ "token": "nope" }), peer, true));
    }

    #[test]
    fn the_qr_code_carries_the_pc_key_and_the_version() {
        let l = pairing(&CompanionState::default()).link;
        assert!(l.contains("&k=") && l.ends_with(&format!("&v={}", link::VERSION)), "{l}");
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
