//! Who goes out to the internet. With administrator rights Windows itself tells DelphEye of every new
//! connection the moment it is made (ETW, Kernel-Network); without them a look at the connection table every
//! five seconds. Each program's first trip out is noted (the event stream shows it), and one going out from
//! where programs should not live (Temp, Downloads, the Recycle Bin, Public) or to ports that remote-control
//! tools, botnets and miners use is told at once.
//!
//! The same shield hears which libraries (DLLs) programs load, from the same Windows events: a Windows or
//! installed program loading a library from a downloads or temporary folder is how "DLL side-loading" hides
//! malicious code inside a trusted program.

use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Manager};

use crate::journal::Journal;

/// One connection Windows told of (or the table showed).
#[derive(Clone, Debug)]
pub struct Conn {
    pub pid: u32,
    pub ip: IpAddr,
    pub port: u16,
    /// Someone from outside connected to this computer (rather than a program going out).
    pub inbound: bool,
}

/// A library a program loaded from a place libraries should not come from.
#[derive(Clone, Debug)]
pub struct Lib {
    pub pid: u32,
    pub path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub at: i64,
    pub name: String,
    pub exe: String,
    pub remote: String,
    pub port: u16,
    pub inbound: bool,
    /// The first time this program was seen talking to the internet.
    pub first: bool,
    /// Why it was told, if it was: "place" (Temp, Downloads…), "port" (an unusual port).
    pub why: Option<&'static str>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LibSeen {
    pub at: i64,
    pub name: String,
    pub exe: String,
    pub library: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// "events" (Windows tells at once), "table" (a look every 5 s) or "off".
    pub source: &'static str,
    /// Whether library loads are heard (administrator only).
    pub libraries: bool,
    pub recent: Vec<Seen>,
    pub odd_libraries: Vec<LibSeen>,
    pub programs_known: usize,
}

static CONN_TX: OnceLock<Mutex<Sender<Conn>>> = OnceLock::new();
static LIB_TX: OnceLock<Mutex<Sender<Lib>>> = OnceLock::new();
/// 0 off, 1 table, 2 events.
static SOURCE: AtomicU8 = AtomicU8::new(0);
static LIBS_ON: AtomicBool = AtomicBool::new(false);
static RECENT: Mutex<VecDeque<Seen>> = Mutex::new(VecDeque::new());
static ODD_LIBS: Mutex<VecDeque<LibSeen>> = Mutex::new(VecDeque::new());
static KNOWN: Mutex<Option<HashSet<String>>> = Mutex::new(None);
const KEY: &str = "net_known";

/// Called from the ETW callback: as cheap as a channel send.
pub fn feed(c: Conn) {
    if let Some(tx) = CONN_TX.get().and_then(|m| m.lock().ok()) {
        let _ = tx.send(c);
    }
}

pub fn feed_lib(l: Lib) {
    if let Some(tx) = LIB_TX.get().and_then(|m| m.lock().ok()) {
        let _ = tx.send(l);
    }
}

/// Windows' events are flowing: with connections among them the table is no longer needed.
pub fn events_on(connections: bool, libraries: bool) {
    if connections {
        SOURCE.store(2, Ordering::SeqCst);
    }
    LIBS_ON.store(libraries, Ordering::SeqCst);
}

/// Where programs should not run from.
pub fn odd_place(exe_lower: &str) -> bool {
    ["\\appdata\\local\\temp\\", "\\windows\\temp\\", "\\downloads\\", "\\users\\public\\", "\\$recycle.bin\\", "\\desktop\\"].iter().any(|p| exe_lower.contains(p))
}

/// A trusted program (Windows' own or installed) loading a library from a user-writable place.
pub fn side_loaded(exe_lower: &str, lib_lower: &str) -> bool {
    let trusted = exe_lower.contains("\\windows\\system32\\") || exe_lower.contains("\\windows\\syswow64\\") || exe_lower.contains("\\program files");
    let odd_lib = ["\\appdata\\local\\temp\\", "\\windows\\temp\\", "\\downloads\\", "\\users\\public\\", "\\desktop\\", "\\appdata\\roaming\\"].iter().any(|p| lib_lower.contains(p));
    // Programs that legitimately load plug-ins from the person's roaming folder.
    let plugins = ["\\microsoft\\", "\\mozilla\\", "\\google\\", "\\jetbrains\\", "\\code\\", "\\obs-studio\\"].iter().any(|p| lib_lower.contains(p));
    trusted && odd_lib && !plugins && lib_lower.ends_with(".dll")
}

fn public(ip: &IpAddr) -> bool {
    !crate::network::is_private(ip) && !ip.is_unspecified() && !ip.is_multicast()
}

struct Who {
    name: String,
    exe: String,
}

fn who(sys: &mut System, cache: &mut HashMap<u32, (Instant, Option<(String, String)>)>, pid: u32) -> Option<Who> {
    if let Some((t, v)) = cache.get(&pid) {
        if t.elapsed() < Duration::from_secs(120) {
            return v.as_ref().map(|(n, e)| Who { name: n.clone(), exe: e.clone() });
        }
    }
    let p = sysinfo::Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, ProcessRefreshKind::nothing().with_exe(UpdateKind::Always));
    let v = sys.process(p).map(|x| (x.name().to_string_lossy().into_owned(), x.exe().map(|e| e.display().to_string()).unwrap_or_default()));
    if cache.len() > 4000 {
        cache.clear();
    }
    cache.insert(pid, (Instant::now(), v.clone()));
    v.map(|(name, exe)| Who { name, exe })
}

pub fn start(app: AppHandle) {
    let (tx, rx) = channel::<Conn>();
    let _ = CONN_TX.set(Mutex::new(tx));
    let (ltx, lrx) = channel::<Lib>();
    let _ = LIB_TX.set(Mutex::new(ltx));
    {
        let known: HashSet<String> = crate::watcher::kv_get(&app.state::<Journal>(), KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
        *KNOWN.lock().unwrap() = Some(known);
    }
    let a = app.clone();
    std::thread::spawn(move || libraries(a, lrx));
    std::thread::spawn(move || connections(app, rx));
}

fn connections(app: AppHandle, rx: Receiver<Conn>) {
    std::thread::sleep(Duration::from_secs(20));
    let Ok(mut sys) = System::new() else { return };
    let mut cache = HashMap::new();
    let mut seen_pairs: HashSet<(u32, IpAddr, u16)> = HashSet::new();
    let mut told: HashMap<String, Instant> = HashMap::new();
    let mut last_table = Instant::now() - Duration::from_secs(60);
    let mut last_save = Instant::now();
    let mut dirty = false;
    // The very first time, everything is "new": the first quarter of an hour only learns, quietly, what this
    // computer's programs normally do, so the list of firsts starts with real news, not with every program.
    let learning_until = if KNOWN.lock().unwrap().as_ref().is_none_or(|k| k.is_empty()) { Instant::now() + Duration::from_secs(900) } else { Instant::now() };
    if SOURCE.load(Ordering::SeqCst) == 0 {
        SOURCE.store(1, Ordering::SeqCst);
    }
    loop {
        let mut batch: Vec<Conn> = Vec::new();
        if let Ok(c) = rx.recv_timeout(Duration::from_secs(1)) {
            batch.push(c);
            batch.extend(rx.try_iter().take(500));
        }
        // Without Windows' events: the table, every five seconds.
        if SOURCE.load(Ordering::SeqCst) != 2 && last_table.elapsed() >= Duration::from_secs(5) {
            last_table = Instant::now();
            let now: HashSet<(u32, IpAddr, u16)> = crate::network::established().into_iter().collect();
            for (pid, ip, port) in now.difference(&seen_pairs) {
                batch.push(Conn { pid: *pid, ip: *ip, port: *port, inbound: false });
            }
            seen_pairs = now;
        }
        for c in batch {
            if !public(&c.ip) || c.pid <= 4 {
                continue;
            }
            let Some(w) = who(&mut sys, &mut cache, c.pid) else { continue };
            let low = w.exe.to_lowercase();
            let key = if low.is_empty() { w.name.to_lowercase() } else { low.clone() };
            let new = KNOWN.lock().unwrap().as_mut().is_some_and(|k| k.insert(key.clone()));
            dirty |= new;
            let first = new && Instant::now() >= learning_until;
            let why = if !c.inbound && odd_place(&low) {
                Some("place")
            } else if !c.inbound && crate::network::odd_port(c.port) {
                Some("port")
            } else {
                None
            };
            let seen = Seen { at: crate::timeline::now(), name: w.name.clone(), exe: w.exe.clone(), remote: c.ip.to_string(), port: c.port, inbound: c.inbound, first, why };
            if first || why.is_some() {
                let mut r = RECENT.lock().unwrap();
                r.push_front(seen.clone());
                r.truncate(60);
            }
            if let Some(why) = why {
                let k = format!("{key}|{why}");
                if told.get(&k).is_none_or(|t| t.elapsed() > Duration::from_secs(86_400)) && super::guard::watching(&app) {
                    told.insert(k, Instant::now());
                    tell(&app, &seen, why);
                }
            }
        }
        if dirty && last_save.elapsed() > Duration::from_secs(60) {
            if let Some(k) = KNOWN.lock().unwrap().as_ref() {
                crate::watcher::kv_set(&app.state::<Journal>(), KEY, &serde_json::to_string(k).unwrap_or_default());
            }
            dirty = false;
            last_save = Instant::now();
        }
    }
}

fn tell(app: &AppHandle, s: &Seen, why: &str) {
    if !crate::settings::on(&app.state::<Journal>(), "shield_net") {
        return;
    }
    super::guard::record(app, json!({ "action": "net", "name": s.name, "exe": s.exe, "remote": format!("{}:{}", s.remote, s.port), "why": why }));
    let (uk, en) = if why == "place" {
        (
            format!("«{}» виходить в інтернет з папки, де програми не живуть ({}). Якщо ти її не запускав — відріж її від мережі на сторінці «Мережа» або «Захист».", s.name, short_dir(&s.exe)),
            format!("“{}” goes online from a folder programs do not live in ({}). If you did not start it, cut it off on the Network or Protection page.", s.name, short_dir(&s.exe)),
        )
    } else {
        (
            format!("«{}» з'єднується з {}:{} — такий порт уживають програми віддаленого керування, боти й майнери.", s.name, s.remote, s.port),
            format!("“{}” connects to {}:{}, a port used by remote-control tools, bots and miners.", s.name, s.remote, s.port),
        )
    };
    super::guard::tell(app, "warn", ("Підозрілий вихід в інтернет".into(), uk), ("Suspicious connection".into(), en));
}

fn short_dir(exe: &str) -> String {
    let p = std::path::Path::new(exe);
    p.parent().and_then(|d| d.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn libraries(app: AppHandle, rx: Receiver<Lib>) {
    let Ok(mut sys) = System::new() else { return };
    let mut cache = HashMap::new();
    let mut told: HashMap<String, Instant> = HashMap::new();
    let drives = crate::system::dos_devices();
    while let Ok(l) = rx.recv() {
        let Some(w) = who(&mut sys, &mut cache, l.pid) else { continue };
        let library = crate::system::from_device_path(&l.path, &drives);
        let (exe_low, lib_low) = (w.exe.to_lowercase(), library.to_lowercase());
        if !side_loaded(&exe_low, &lib_low) {
            continue;
        }
        let entry = LibSeen { at: crate::timeline::now(), name: w.name.clone(), exe: w.exe.clone(), library: library.clone() };
        {
            let mut q = ODD_LIBS.lock().unwrap();
            q.push_front(entry);
            q.truncate(40);
        }
        let k = format!("{exe_low}|{lib_low}");
        if told.get(&k).is_none_or(|t| t.elapsed() > Duration::from_secs(86_400)) && super::guard::watching(&app) && crate::settings::on(&app.state::<Journal>(), "shield_net") {
            told.insert(k, Instant::now());
            let file = std::path::Path::new(&library).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
            super::guard::record(&app, json!({ "action": "dll", "name": w.name, "exe": w.exe, "library": library }));
            super::guard::tell(
                &app,
                "warn",
                ("Програма завантажила чужу бібліотеку".into(), format!("«{}» завантажила «{file}» з папки {}. Так шкідливий код ховається всередині довіреної програми. Якщо ти нічого такого не встановлював — перевір «Захист».", w.name, short_dir(&library))),
                ("A program loaded a stray library".into(), format!("“{}” loaded “{file}” from the {} folder. This is how malicious code hides inside a trusted program. If you did not install anything like that, check Protection.", w.name, short_dir(&library))),
            );
        }
    }
}

pub fn status() -> (&'static str, bool) {
    let source = match SOURCE.load(Ordering::SeqCst) {
        2 => "events",
        1 => "table",
        _ => "off",
    };
    (source, LIBS_ON.load(Ordering::SeqCst))
}

/// Programs' first trips out and anything suspicious, newest first.
#[tauri::command]
pub fn security_net() -> View {
    let (source, libraries) = status();
    View {
        source,
        libraries,
        recent: RECENT.lock().unwrap().iter().cloned().collect(),
        odd_libraries: ODD_LIBS.lock().unwrap().iter().cloned().collect(),
        programs_known: KNOWN.lock().unwrap().as_ref().map_or(0, |k| k.len()),
    }
}

/// First trips out between two moments (this run only), for the event stream.
pub fn firsts_between(from: i64, to: i64) -> Vec<Seen> {
    RECENT.lock().unwrap().iter().filter(|s| s.at >= from && s.at < to).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_places() {
        assert!(odd_place(r"c:\users\a\appdata\local\temp\x\run.exe"));
        assert!(odd_place(r"c:\users\a\downloads\setup.exe"));
        assert!(!odd_place(r"c:\program files\app\app.exe"));
    }

    #[test]
    fn side_loading() {
        assert!(side_loaded(r"c:\windows\system32\rundll32.exe", r"c:\users\a\appdata\local\temp\evil.dll"));
        assert!(side_loaded(r"c:\program files\vendor\signed.exe", r"c:\users\a\downloads\version.dll"));
        // A portable program next to its own libraries in Downloads is not judged.
        assert!(!side_loaded(r"c:\users\a\downloads\tool\tool.exe", r"c:\users\a\downloads\tool\lib.dll"));
        // Plug-ins in known roaming folders are ordinary.
        assert!(!side_loaded(r"c:\program files\mozilla firefox\firefox.exe", r"c:\users\a\appdata\roaming\mozilla\firefox\x.dll"));
        assert!(!side_loaded(r"c:\windows\system32\svchost.exe", r"c:\windows\system32\kernel32.dll"));
    }
}
