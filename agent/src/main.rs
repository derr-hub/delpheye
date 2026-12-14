//! DelphEye agent: a small program for a Linux server (a home server, a NAS, a Raspberry Pi) that lets the
//! DelphEye phone app see it next to the home's PCs — its state, what goes wrong on it (SSH password
//! guessing, a full disk, a failed service, a new open port, a reboot) — and that keeps watching the home
//! network while the PCs sleep (new devices, someone posing as the router, the internet gone).
//!
//! It talks only to the home network (private addresses), on port 47812, to a phone that paired with the
//! code it prints. No server, no cloud.
//!
//!   delpheye-agent          run (as a systemd service; see install-agent.sh)
//!   delpheye-agent code     print the pairing code
//!   delpheye-agent forget   forget the paired phone (a new code is made)

mod lan;
mod probe;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const PORT: u16 = 47812;
const VERSION: &str = env!("CARGO_PKG_VERSION");

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// What is kept between runs.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Saved {
    token: Option<String>,
    device: Option<String>,
    code: String,
    gw_mac: Option<String>,
    macs: Vec<String>,
    first_seen: Vec<(String, i64)>,
    learned: bool,
    units: Vec<String>,
    ports: Vec<u16>,
    ports_learned: bool,
    boot_id: String,
    alerts: Vec<Value>,
    next_id: i64,
    /// The home's centre (0.11): "member" leaves the network's alerts to the centre; anything else (and never
    /// told) watches the network for the home, as before.
    role: String,
    centre: String,
    /// This server's own static key on the secure link (base64 private half), made once.
    link_key: String,
    /// Phones paired over the secure link: (their public key, their name).
    phones: Vec<(String, String)>,
    /// The home's centre, introduced by the phone: (its public key) — it may read this server's state.
    centre_key: String,
    /// When the phone last set the role (0: never told).
    role_at: i64,
}

fn dir() -> PathBuf {
    let system = PathBuf::from("/var/lib/delpheye-agent");
    if cfg!(target_os = "linux") && std::fs::create_dir_all(&system).is_ok() && std::fs::metadata(&system).is_ok_and(|m| !m.permissions().readonly()) && std::fs::write(system.join(".w"), b"").is_ok() {
        return system;
    }
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_else(|_| ".".into());
    let d = PathBuf::from(home).join(".config").join("delpheye-agent");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn load() -> Saved {
    std::fs::read_to_string(dir().join("state.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn store(s: &Saved) {
    let path = dir().join("state.json");
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec(s).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Bytes no one can predict: the kernel's generator (on Linux), else the clock mixed (for a test run).
fn random(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_ok() {
        return b;
    }
    let mut x = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(7) ^ (std::process::id() as u64) << 32;
    for v in b.iter_mut() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        *v = x as u8;
    }
    b
}

fn new_code() -> String {
    random(6).iter().map(|b| char::from(b'0' + b % 10)).collect()
}

fn new_token() -> String {
    random(24).iter().map(|b| format!("{b:02x}")).collect()
}

fn host_name() -> String {
    probe::read("/etc/hostname").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).or_else(|| std::env::var("COMPUTERNAME").ok()).unwrap_or_else(|| "server".into())
}

fn uk() -> bool {
    std::env::var("DELPHEYE_LANG").map(|l| l != "en").unwrap_or(true)
}

struct Agent {
    saved: Mutex<Saved>,
    wrong: Mutex<u32>,
    /// Requests over the link seen lately (none may come twice), and code pairings tried with this code.
    replay: Mutex<link::Replay>,
    pake_tries: Mutex<u32>,
    cpu: Mutex<(u64, u64, f64)>,
    net: Mutex<(u64, u64, Instant, u64, u64)>,
}

impl Agent {
    /// Records an alert worded in both languages.
    fn alert(&self, level: &str, event: &str, uk_words: (String, String), en_words: (String, String)) {
        let mut s = self.saved.lock().unwrap();
        s.next_id += 1;
        let (title, body) = if uk() { uk_words.clone() } else { en_words.clone() };
        let a = json!({ "id": s.next_id, "at": now(), "kind": "server", "event": event, "level": level, "title": title, "body": body, "titleUk": uk_words.0, "bodyUk": uk_words.1, "titleEn": en_words.0, "bodyEn": en_words.1 });
        println!("alert: {title} — {body}");
        s.alerts.insert(0, a);
        s.alerts.truncate(300);
        store(&s);
    }

    fn status(&self) -> Value {
        let cpu = self.cpu.lock().unwrap().2;
        let (ram, mem_total) = probe::read("/proc/meminfo").and_then(|m| probe::memory(&m)).unwrap_or((0.0, 0));
        let disks = probe::run("df", &["-P", "-B1"]).map(|d| probe::disks(&d)).unwrap_or_default();
        let uptime = probe::read("/proc/uptime").and_then(|u| u.split_whitespace().next().and_then(|x| x.parse::<f64>().ok())).unwrap_or(0.0) as i64;
        let load: Vec<f64> = probe::read("/proc/loadavg").map(|l| l.split_whitespace().take(3).filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
        let failed = probe::run("systemctl", &["--failed", "--no-legend", "--plain"]).map(|o| probe::failed_units(&o)).unwrap_or_default();
        let busy: Vec<probe::Proc> = probe::run("ps", &["-eo", "pid=,comm=,pcpu=,rss=", "--sort=-pcpu"]).map(|p| probe::procs(&p)).unwrap_or_default().into_iter().take(3).collect();
        let (_, _, _, rx, tx) = *self.net.lock().unwrap();
        let s = self.saved.lock().unwrap();
        json!({
            "kind": "linux",
            "name": host_name(),
            "role": { "role": if s.role == "member" { "member" } else { "centre" }, "centre": s.centre, "at": s.role_at },
            "power": "active",
            "os": probe::read("/etc/os-release").and_then(|r| probe::os_name(&r)),
            "kernel": probe::read("/proc/sys/kernel/osrelease").map(|k| k.trim().to_string()),
            "version": VERSION,
            "cpu": (cpu * 10.0).round() / 10.0,
            "cores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
            "load": load,
            "ram": (ram * 10.0).round() / 10.0,
            "memTotal": mem_total,
            "cpuTemp": probe::temperature().map(|t| t.round()),
            "disks": disks,
            "uptime": uptime,
            "on": now() - uptime,
            "failed": failed,
            "busy": busy,
            "netRx": rx,
            "netTx": tx,
            "ports": s.ports,
            "lastAlert": s.alerts.first(),
        })
    }
}

fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_private() || v.is_loopback() || v.is_link_local(),
        IpAddr::V6(v) => v.is_loopback() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80,
    }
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
    let _ = write!(stream, "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
}

fn read_request(stream: &mut TcpStream) -> Option<(String, String, Value)> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut r = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    r.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next()?.to_string(), parts.next()?.to_string());
    let mut len = 0usize;
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).ok()? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().ok()?;
            }
        }
    }
    if len > 64 * 1024 {
        return None;
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).ok()?;
    Some((method, path, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

/// A request in the open with the token: only from a phone paired before 0.12, and only while no phone is on
/// the secure link (once one is, a token that travelled in the open proves nothing).
fn paired(a: &Agent, body: &Value) -> bool {
    let s = a.saved.lock().unwrap();
    s.phones.is_empty() && s.token.is_some() && s.token.as_deref() == body["token"].as_str()
}

fn keys(a: &Agent) -> link::Keys {
    link::Keys::from_private(&link::unb64(&a.saved.lock().unwrap().link_key).unwrap_or_default()).unwrap_or_else(|_| link::Keys::new())
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// A request over the secure link: a phone paired over it (everything), a phone pairing (with the code), or
/// the home's centre reading this server (its state and alerts only).
fn link_request(a: &Agent, wire: &Value) -> Value {
    let me = keys(a);
    let inc = match link::receive(&me, wire, &mut a.replay.lock().unwrap(), now_ms()) {
        Ok(i) => i,
        Err(e) if e == "version" => return link::version_error(),
        Err(e) => return json!({ "error": e }),
    };
    let key = link::b64(&inc.peer);
    let (phone, centre) = {
        let s = a.saved.lock().unwrap();
        (s.phones.iter().any(|(k, _)| *k == key), !s.centre_key.is_empty() && s.centre_key == key)
    };
    let (status, answer) = if inc.path == "/pair" {
        let mut s = a.saved.lock().unwrap();
        let code = inc.body["code"].as_str().unwrap_or_default();
        if code.is_empty() {
            (401, json!({ "error": "need-code" }))
        } else if s.code.is_empty() || code != s.code {
            let mut w = a.wrong.lock().unwrap();
            *w += 1;
            if *w >= 5 {
                s.code = new_code();
                store(&s);
                *w = 0;
                println!("too many wrong codes; the new pairing code is {}", s.code);
            }
            (401, json!({ "error": "wrong-code" }))
        } else {
            let device: String = inc.body["device"].as_str().unwrap_or("Android").chars().take(60).collect();
            s.phones.retain(|(k, d)| *k != key && *d != device);
            s.phones.push((key.clone(), device.clone()));
            s.phones.truncate(8);
            store(&s);
            *a.wrong.lock().unwrap() = 0;
            *a.pake_tries.lock().unwrap() = 0;
            println!("paired over the secure link with {device}");
            (200, json!({ "name": host_name(), "fingerprint": link::fingerprint(&me.public) }))
        }
    } else if phone {
        api(a, &inc.path, &inc.body)
    } else if centre && matches!(inc.path.as_str(), "/status" | "/alerts") {
        api(a, &inc.path, &inc.body)
    } else {
        (401, json!({ "error": "not-paired" }))
    };
    inc.reply(status, &answer).unwrap_or_else(|e| json!({ "error": e }))
}

fn act(a: &Agent, body: &Value) -> Result<(), &'static str> {
    let ok = |o: Option<String>| o.map(|_| ()).ok_or("failed");
    match body["action"].as_str().unwrap_or_default() {
        "reboot" => ok(probe::run("shutdown", &["-r", "+1", "DelphEye: restart from the phone in a minute"])),
        "shutdown" => ok(probe::run("shutdown", &["-h", "+1", "DelphEye: shutdown from the phone in a minute"])),
        "cancel-power" => ok(probe::run("shutdown", &["-c"])),
        "restart-service" => {
            let name = body["name"].as_str().unwrap_or_default();
            if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "@._-".contains(c)) {
                return Err("bad-request");
            }
            ok(probe::run("systemctl", &["restart", name]))
        }
        "end" => {
            let pid = body["pid"].as_u64().ok_or("bad-request")?;
            if pid <= 1 {
                return Err("critical");
            }
            ok(probe::run("kill", &["-TERM", &pid.to_string()]))
        }
        _ => {
            let _ = a;
            Err("unknown-action")
        }
    }
}

fn handle(a: &Agent, mut stream: TcpStream, peer: SocketAddr) {
    if !private(peer.ip()) {
        respond(&mut stream, 403, &json!({ "error": "not-home-network" }));
        return;
    }
    let Some((method, path, body)) = read_request(&mut stream) else {
        respond(&mut stream, 400, &json!({ "error": "bad-request" }));
        return;
    };
    match (method.as_str(), path.as_str()) {
        ("GET", "/hello") => respond(&mut stream, 200, &json!({ "app": "delpheye-agent", "kind": "linux", "name": host_name(), "version": VERSION, "link": link::SPEAKS, "now": now_ms() })),
        ("POST", "/pair") if !a.saved.lock().unwrap().phones.is_empty() => respond(&mut stream, 400, &json!({ "error": "update-app" })),
        ("POST", "/pair") => {
            let mut s = a.saved.lock().unwrap();
            let code = body["code"].as_str().unwrap_or_default();
            if !s.code.is_empty() && code == s.code {
                let t = new_token();
                s.token = Some(t.clone());
                s.device = body["device"].as_str().map(|d| d.chars().take(60).collect());
                store(&s);
                *a.wrong.lock().unwrap() = 0;
                println!("paired with {}", s.device.as_deref().unwrap_or("a phone"));
                respond(&mut stream, 200, &json!({ "token": t }));
            } else if code.is_empty() {
                respond(&mut stream, 401, &json!({ "error": "need-code" }));
            } else {
                let mut w = a.wrong.lock().unwrap();
                *w += 1;
                if *w >= 5 {
                    s.code = new_code();
                    store(&s);
                    *w = 0;
                    println!("too many wrong codes; the new pairing code is {}", s.code);
                }
                respond(&mut stream, 401, &json!({ "error": "wrong-code" }));
            }
        }
        ("POST", "/v1/link") => {
            let answer = link_request(a, &body);
            respond(&mut stream, if answer.get("error").is_some() { 400 } else { 200 }, &answer);
        }
        // Pairing with the code alone: SPAKE2 hands the phone this server's key, which only the code opens.
        ("POST", "/v1/pake") => {
            let code = a.saved.lock().unwrap().code.clone();
            let mut tries = a.pake_tries.lock().unwrap();
            *tries += 1;
            if *tries > 5 {
                let mut s = a.saved.lock().unwrap();
                s.code = new_code();
                store(&s);
                *tries = 0;
                println!("too many pairing tries; the new pairing code is {}", s.code);
                respond(&mut stream, 401, &json!({ "error": "wrong-code" }));
            } else {
                match link::pake_answer(&code, &body, &keys(a).public) {
                    Ok(v) => respond(&mut stream, 200, &v),
                    Err(e) => respond(&mut stream, 400, &json!({ "error": e })),
                }
            }
        }
        // A phone paired before 0.12 moves to the secure link once, with its token.
        ("POST", "/v1/upgrade") => {
            let mut s = a.saved.lock().unwrap();
            let key = body["key"].as_str().unwrap_or_default().to_string();
            if s.token.is_none() || s.token.as_deref() != body["token"].as_str() {
                respond(&mut stream, 401, &json!({ "error": "not-paired" }));
            } else if link::unb64(&key).map(|k| k.len() != 32).unwrap_or(true) {
                respond(&mut stream, 400, &json!({ "error": "bad-key" }));
            } else {
                let device = s.device.clone().unwrap_or_else(|| "Android".into());
                s.phones.retain(|(k, _)| *k != key);
                s.phones.push((key, device));
                store(&s);
                drop(s);
                println!("a phone moved to the secure link");
                respond(&mut stream, 200, &json!({ "v": link::VERSION, "key": link::b64(&keys(a).public) }));
            }
        }
        ("POST", p) if p != "/pair" => {
            let (st, v) = if paired(a, &body) { api(a, p, &body) } else { (401, json!({ "error": if a.saved.lock().unwrap().phones.is_empty() { "not-paired" } else { "use-link" } })) };
            respond(&mut stream, st, &v);
        }
        _ => respond(&mut stream, 404, &json!({ "error": "not-found" })),
    }
}

/// What a paired phone may ask (in the open before 0.12, over the secure link since), and the answer.
fn api(a: &Agent, path: &str, body: &Value) -> (u16, Value) {
    match path {
        "/status" => (200, a.status()),
        // The phone's Home map chose the home's centre: this server is it, or a member.
        "/role/set" => {
            let role = body["role"].as_str().unwrap_or_default();
            if role == "none" {
                let mut s = a.saved.lock().unwrap();
                s.role = String::new();
                s.role_at = 0;
                s.centre = String::new();
                s.centre_key = String::new();
                store(&s);
                (200, json!({ "role": { "role": "centre", "centre": "", "at": 0 } }))
            } else if role != "centre" && role != "member" {
                (400, json!({ "error": "bad-role" }))
            } else {
                let me = link::b64(&keys(a).public);
                let mut s = a.saved.lock().unwrap();
                s.role = role.to_string();
                s.role_at = now();
                s.centre = body["centre"].as_str().unwrap_or_default().chars().take(60).collect();
                // The phone introduces the home's centre: it may read this server's state and alerts.
                s.centre_key = body["peers"].as_array().and_then(|l| l.iter().find(|p| p["role"] == "centre")).and_then(|p| p["key"].as_str()).unwrap_or_default().to_string();
                store(&s);
                println!("role: {role}");
                (200, json!({ "role": { "role": role, "centre": s.centre, "at": s.role_at }, "key": me }))
            }
        }
        "/alerts" => {
            let after = body["after"].as_i64().unwrap_or(0);
            let s = a.saved.lock().unwrap();
            let list: Vec<&Value> = s.alerts.iter().filter(|x| x["id"].as_i64().unwrap_or(0) > after).take(20).collect();
            (200, json!({ "alerts": list }))
        }
        "/procs" => {
            let list = probe::run("ps", &["-eo", "pid=,comm=,pcpu=,rss=", "--sort=-pcpu"]).map(|p| probe::procs(&p)).unwrap_or_default();
            (200, json!({ "procs": list.into_iter().take(40).map(|p| json!({ "pid": p.pid, "name": p.name, "cpu": p.cpu, "memory": p.memory })).collect::<Vec<_>>() }))
        }
        "/home" => {
            let s = a.saved.lock().unwrap();
            let table = probe::read("/proc/net/arp").map(|t| lan::arp(&t)).unwrap_or_default();
            let gw = probe::read("/proc/net/route").and_then(|r| lan::gateway(&r));
            let devices: Vec<Value> = table
                .iter()
                .map(|n| json!({ "ip": n.ip.to_string(), "mac": n.mac, "gateway": Some(n.ip) == gw, "online": true, "firstSeen": s.first_seen.iter().find(|f| f.0 == n.mac).map(|f| f.1).unwrap_or(0) }))
                .collect();
            (200, json!({ "home": { "devices": devices, "gateway": gw.map(|g| g.to_string()) } }))
        }
        "/act" => match act(a, &body) {
            Ok(()) => (200, json!({ "status": a.status() })),
            Err(e) => (400, json!({ "error": e })),
        },
        _ => (404, json!({ "error": "not-found" })),
    }
}

/// Counters between looks.
#[derive(Default)]
struct Look {
    hot: bool,
    full: Vec<String>,
    mem: bool,
    gw_fail: u32,
    gw_down: Option<i64>,
    net_fail: u32,
    net_down: Option<i64>,
    tick: u64,
    told: Vec<(String, Instant)>,
}

impl Look {
    fn once(&mut self, key: &str, secs: u64) -> bool {
        self.told.retain(|(_, t)| t.elapsed() < Duration::from_secs(secs.max(60)));
        if self.told.iter().any(|(k, _)| k == key) {
            return false;
        }
        self.told.push((key.to_string(), Instant::now()));
        true
    }
}

fn mins(s: i64) -> i64 {
    (s / 60).max(1)
}

/// Everything watched, once a minute (the network every five).
fn watch(a: &Agent, l: &mut Look) {
    l.tick += 1;
    // Processor load (between two looks) and network speed.
    if let Some((busy, total)) = probe::read("/proc/stat").and_then(|s| probe::cpu_times(&s)) {
        let mut c = a.cpu.lock().unwrap();
        if total > c.1 {
            c.2 = (busy - c.0) as f64 * 100.0 / (total - c.1) as f64;
        }
        (c.0, c.1) = (busy, total);
    }
    if let Some(dev) = probe::read("/proc/net/dev") {
        let (rx, tx) = probe::net_bytes(&dev);
        let mut n = a.net.lock().unwrap();
        let secs = n.2.elapsed().as_secs_f64().max(1.0);
        if n.0 > 0 {
            n.3 = ((rx.saturating_sub(n.0)) as f64 / secs) as u64;
            n.4 = ((tx.saturating_sub(n.1)) as f64 / secs) as u64;
        }
        (n.0, n.1, n.2) = (rx, tx, Instant::now());
    }

    // A reboot.
    if let Some(id) = probe::read("/proc/sys/kernel/random/boot_id").map(|b| b.trim().to_string()) {
        let was = std::mem::replace(&mut a.saved.lock().unwrap().boot_id, id.clone());
        if !was.is_empty() && was != id {
            a.alert("info", "reboot", ("Сервер перезавантажився".into(), format!("{} щойно запустився знову.", host_name())), ("The server restarted".into(), format!("{} has just started again.", host_name())));
        }
    }

    // Heat, memory, disks.
    if let Some(t) = probe::temperature() {
        if t >= 85.0 && !l.hot {
            l.hot = true;
            a.alert("warn", "heat", (format!("Сервер перегрівається ({t:.0} °C)"), "Перевір охолодження й пил.".into()), (format!("The server is overheating ({t:.0} °C)"), "Check the cooling and dust.".into()));
        } else if t < 78.0 {
            l.hot = false;
        }
    }
    if let Some((pct, _)) = probe::read("/proc/meminfo").and_then(|m| probe::memory(&m)) {
        if pct >= 95.0 && !l.mem {
            l.mem = true;
            a.alert("warn", "memory", ("На сервері закінчується пам'ять".into(), format!("Зайнято {pct:.0} %. Щось може впасти.")), ("The server is running out of memory".into(), format!("{pct:.0} % in use. Something may crash.")));
        } else if pct < 85.0 {
            l.mem = false;
        }
    }
    for d in probe::run("df", &["-P", "-B1"]).map(|d| probe::disks(&d)).unwrap_or_default() {
        let pct = d.used as f64 * 100.0 / d.total.max(1) as f64;
        let told = l.full.contains(&d.mount);
        if pct >= 90.0 && !told {
            l.full.push(d.mount.clone());
            a.alert(if pct >= 97.0 { "risk" } else { "warn" }, "disk", (format!("Диск {} майже повний", d.mount), format!("Зайнято {pct:.0} %.")), (format!("Disk {} is nearly full", d.mount), format!("{pct:.0} % used.")));
        } else if pct < 85.0 && told {
            l.full.retain(|m| *m != d.mount);
        }
    }

    // Services that failed.
    if let Some(out) = probe::run("systemctl", &["--failed", "--no-legend", "--plain"]) {
        let now_failed = probe::failed_units(&out);
        let before = std::mem::replace(&mut a.saved.lock().unwrap().units, now_failed.clone());
        for u in now_failed.iter().filter(|u| !before.contains(u)) {
            a.alert("warn", "service", (format!("Служба {u} впала"), "systemd позначив її як failed. З телефона можна спробувати перезапустити.".into()), (format!("Service {u} failed"), "systemd marked it failed. You can try restarting it from the phone.".into()));
        }
    }

    // New doors open to the network.
    let mut ports = Vec::new();
    for f in ["/proc/net/tcp", "/proc/net/tcp6"] {
        ports.extend(probe::read(f).map(|t| probe::listening(&t)).unwrap_or_default());
    }
    ports.sort_unstable();
    ports.dedup();
    if !ports.is_empty() {
        let (before, learned) = {
            let mut s = a.saved.lock().unwrap();
            let b = std::mem::replace(&mut s.ports, ports.clone());
            (b, std::mem::replace(&mut s.ports_learned, true))
        };
        if learned {
            for p in ports.iter().filter(|p| !before.contains(p)) {
                a.alert("warn", "port", (format!("На сервері відкрився порт {p}"), "Нова програма слухає мережу. Якщо ти нічого не встановлював — перевір, що це.".into()), (format!("Port {p} opened on the server"), "A new program listens to the network. If you installed nothing, check what it is.".into()));
            }
        }
    }

    // SSH: password guessing and sign-ins.
    let ssh = probe::ssh(&probe::ssh_log(2));
    for (ip, n) in ssh.failed.iter().filter(|x| x.1 >= 5) {
        if l.once(&format!("ssh:{ip}"), 1800) {
            a.alert("risk", "ssh-guess", ("Хтось підбирає пароль до сервера".into(), format!("{n} невдалих спроб увійти по SSH за 2 хв з {ip}. Увімкни вхід лише за ключами й fail2ban.")), ("Someone is guessing the server's password".into(), format!("{n} failed SSH sign-ins in 2 min from {ip}. Allow keys only and use fail2ban.")));
        }
    }
    for (user, ip) in &ssh.accepted {
        if l.once(&format!("in:{user}:{ip}"), 600) {
            a.alert("info", "ssh-in", (format!("Вхід на сервер: {user}"), format!("По SSH з {ip}. Якщо це не ти — негайно зміни пароль.")), (format!("Signed in to the server: {user}"), format!("Over SSH from {ip}. If it was not you, change the password now.")));
        }
    }

    // The network: the router, the internet, every minute; who is on it, every five. A member leaves it to
    // the home's centre, so the family is told once.
    if a.saved.lock().unwrap().role == "member" {
        return;
    }
    let Some(gw) = probe::read("/proc/net/route").and_then(|r| lan::gateway(&r)) else { return };
    let t = now();
    if lan::answers(gw, &[53, 80, 443]) {
        l.gw_fail = 0;
        if let Some(since) = l.gw_down.take() {
            a.alert("info", "gateway-up", ("Роутер знову на зв'язку".into(), format!("Його не було {} хв.", mins(t - since))), ("The router is back".into(), format!("It was gone for {} min.", mins(t - since))));
        }
        if lan::internet() {
            l.net_fail = 0;
            if let Some(since) = l.net_down.take() {
                a.alert("info", "internet-up", ("Інтернет повернувся".into(), format!("Його не було {} хв.", mins(t - since))), ("The internet is back".into(), format!("It was gone for {} min.", mins(t - since))));
            }
        } else {
            l.net_fail += 1;
            if l.net_fail == 2 {
                l.net_down = Some(t - 120);
                a.alert("warn", "internet-down", ("Інтернет зник".into(), "Роутер на зв'язку, але інтернету немає вже 2 хв.".into()), ("The internet is gone".into(), "The router answers, but there has been no internet for 2 min.".into()));
            }
        }
    } else {
        l.gw_fail += 1;
        if l.gw_fail == 3 {
            l.gw_down = Some(t - 180);
            a.alert("warn", "gateway-down", ("Роутер не відповідає".into(), format!("Уже 3 хв немає відповіді від {gw}.")), ("The router does not answer".into(), format!("No answer from {gw} for 3 min.")));
        }
    }
    if l.tick % 5 != 1 {
        return;
    }
    if let Some(own) = lan::own_address(gw) {
        lan::nudge(own);
    }
    let table = probe::read("/proc/net/arp").map(|t| lan::arp(&t)).unwrap_or_default();
    let verdict = lan::judge(a.saved.lock().unwrap().gw_mac.as_deref(), &table, gw);
    match verdict {
        lan::Gw::Learn(mac) => a.saved.lock().unwrap().gw_mac = Some(mac),
        lan::Gw::Spoof { now: mac, other } => {
            if l.once(&format!("spoof:{mac}"), 1800) {
                a.alert("risk", "spoof", ("Хтось видає себе за роутер".into(), format!("Пристрій {other} ({mac}) відповідає за адресу роутера {gw}. Так підслуховують мережу. Перевір, чий це пристрій.")), ("Someone poses as the router".into(), format!("Device {other} ({mac}) answers for the router's address {gw}. This is how a network is eavesdropped on. Check whose device it is.")));
            }
        }
        lan::Gw::Changed { now: mac } => {
            a.saved.lock().unwrap().gw_mac = Some(mac.clone());
            a.alert("warn", "router-changed", ("Роутер змінився".into(), format!("За адресою {gw} тепер інший пристрій ({mac}).")), ("The router changed".into(), format!("A different device now answers at {gw} ({mac}).")));
        }
        _ => {}
    }
    let fresh: Vec<lan::Neighbour> = {
        let mut s = a.saved.lock().unwrap();
        let fresh: Vec<lan::Neighbour> = table.iter().filter(|n| !s.macs.contains(&n.mac)).cloned().collect();
        for n in &fresh {
            s.macs.push(n.mac.clone());
            s.first_seen.push((n.mac.clone(), t));
        }
        let learned = std::mem::replace(&mut s.learned, true);
        store(&s);
        if learned { fresh } else { Vec::new() }
    };
    for n in fresh {
        a.alert("warn", "new-device", (format!("Новий пристрій у мережі: {}", n.ip), format!("{}. Якщо це не твій — зміни пароль Wi-Fi.", n.mac)), (format!("New device on the network: {}", n.ip), format!("{}. If it is not yours, change the Wi-Fi password.", n.mac)));
    }
}

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_default();
    let mut saved = load();
    if arg == "forget" {
        saved.token = None;
        saved.device = None;
        saved.code = new_code();
        store(&saved);
        println!("The phone is forgotten. New pairing code: {}", saved.code);
        return;
    }
    if saved.code.is_empty() {
        saved.code = new_code();
        store(&saved);
    }
    if arg == "code" {
        println!("{}", saved.code);
        return;
    }
    if arg == "--version" || arg == "version" {
        println!("delpheye-agent {VERSION}");
        return;
    }
    println!("DelphEye agent {VERSION} on {} — port {PORT}", host_name());
    if saved.token.is_none() {
        println!("Pairing code for the DelphEye phone app: {}", saved.code);
    }
    if saved.link_key.is_empty() {
        saved.link_key = link::b64(&link::Keys::new().private);
        store(&saved);
    }
    let agent = Arc::new(Agent { saved: Mutex::new(saved), wrong: Mutex::new(0), replay: Mutex::new(link::Replay::default()), pake_tries: Mutex::new(0), cpu: Mutex::new((0, 0, 0.0)), net: Mutex::new((0, 0, Instant::now(), 0, 0)) });
    {
        let a = agent.clone();
        std::thread::spawn(move || {
            let mut l = Look::default();
            loop {
                watch(&a, &mut l);
                std::thread::sleep(Duration::from_secs(60));
            }
        });
    }
    // DELPHEYE_AGENT_BIND=127.0.0.1 keeps a test run off the network.
    let bind: Ipv4Addr = std::env::var("DELPHEYE_AGENT_BIND").ok().and_then(|b| b.parse().ok()).unwrap_or(Ipv4Addr::UNSPECIFIED);
    let listener = match TcpListener::bind((bind, PORT)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("cannot listen on port {PORT}: {e}");
            std::process::exit(1);
        }
    };
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let Ok(peer) = stream.peer_addr() else { continue };
        let a = agent.clone();
        std::thread::spawn(move || handle(&a, stream, peer));
    }
}
