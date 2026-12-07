//! Program starts the moment they happen, from Windows' own event tracing (ETW, the Kernel-Process
//! provider): Windows tells us of every new process instead of the guard looking at the list every 1.5 s, so
//! even a script that runs for half a second cannot slip between two looks.
//!
//! Windows lets only administrators listen. Without the rights the guard keeps its regular look.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, OnceLock};

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Diagnostics::Etw::*;
use windows::core::{GUID, PCWSTR, PWSTR};

const SESSION: &str = "DelphEye-Process";
/// Microsoft-Windows-Kernel-Process; event 1 is ProcessStart.
const KERNEL_PROCESS: GUID = GUID::from_u128(0x22FB2CD6_0E7B_422B_A0C7_2FAD1FD0E716);
/// WINEVENT_KEYWORD_PROCESS: starts and ends; WINEVENT_KEYWORD_IMAGE: libraries loaded (event 5).
const KEYWORD_PROCESS: u64 = 0x10;
const KEYWORD_IMAGE: u64 = 0x40;
/// Microsoft-Windows-Kernel-Network: TCP connections, IPv4 and IPv6.
const KERNEL_NETWORK: GUID = GUID::from_u128(0x7DD42A49_5329_4832_8DFD_43D979153A88);
const KEYWORD_IPV4: u64 = 0x10;
const KEYWORD_IPV6: u64 = 0x20;
/// Connect (12 IPv4, 28 IPv6) and accept (15, 31): not the stream of sends and receives.
const NET_EVENTS: [u16; 4] = [12, 15, 28, 31];

/// 0 not started, 1 listening, 2 could not start.
static STATE: AtomicU8 = AtomicU8::new(0);
static TX: OnceLock<Mutex<Sender<u32>>> = OnceLock::new();
/// What was seen of each new program right as it started.
static STARTS: Mutex<VecDeque<Start>> = Mutex::new(VecDeque::new());

#[derive(Clone, Debug)]
pub struct Start {
    pub pid: u32,
    pub name: String,
    pub exe: Option<String>,
    pub cmd: String,
}

/// "listening", "off" (needs administrator) or "failed".
pub fn status() -> &'static str {
    match STATE.load(Ordering::SeqCst) {
        1 => "listening",
        2 => "failed",
        _ => "off",
    }
}

/// The programs that started since the last call, oldest first.
pub fn take() -> Vec<Start> {
    STARTS.lock().map(|mut q| q.drain(..).collect()).unwrap_or_default()
}

unsafe extern "system" fn on_event(record: *mut EVENT_RECORD) {
    let r = unsafe { &*record };
    if r.UserData.is_null() || r.UserDataLength < 4 {
        return;
    }
    // SAFETY: Windows hands the event's payload, UserDataLength bytes long.
    let data = unsafe { std::slice::from_raw_parts(r.UserData as *const u8, r.UserDataLength as usize) };
    let id = r.EventHeader.EventDescriptor.Id;
    if r.EventHeader.ProviderId == KERNEL_PROCESS {
        match id {
            // ProcessStart begins with the new process's id.
            1 => {
                let pid = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
                if let Some(tx) = TX.get().and_then(|m| m.lock().ok()) {
                    let _ = tx.send(pid);
                }
            }
            // ImageLoad: ImageBase, ImageSize (pointers), ProcessID, CheckSum, TimeDateStamp, DefaultBase, ImageName.
            5 => {
                let ptr = if r.EventHeader.Flags & EVENT_HEADER_FLAG_32_BIT_HEADER as u16 != 0 { 4 } else { 8 };
                let (pid_at, name_at) = (ptr * 2, ptr * 2 + 12 + ptr);
                if data.len() <= name_at + 2 {
                    return;
                }
                let pid = u32::from_le_bytes([data[pid_at], data[pid_at + 1], data[pid_at + 2], data[pid_at + 3]]);
                let units: Vec<u16> = data[name_at..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
                let path = String::from_utf16_lossy(&units);
                let low = path.to_lowercase();
                // Only libraries from the person's own folders go further; the thousands from Windows stop here.
                if low.contains(r"\users\") && low.ends_with(".dll") {
                    super::netwatch::feed_lib(super::netwatch::Lib { pid, path });
                }
            }
            _ => {}
        }
    } else if r.EventHeader.ProviderId == KERNEL_NETWORK && NET_EVENTS.contains(&id) {
        // PID, size, daddr, saddr, dport, sport…: IPv4 addresses are 4 bytes, IPv6 16; ports in network order.
        let pid = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
        let v6 = id == 28 || id == 31;
        let (port_at, ip) = if v6 {
            if data.len() < 42 {
                return;
            }
            let b: [u8; 16] = data[8..24].try_into().unwrap_or([0; 16]);
            (40, std::net::IpAddr::from(b))
        } else {
            if data.len() < 18 {
                return;
            }
            (16, std::net::IpAddr::from([data[8], data[9], data[10], data[11]]))
        };
        let port = u16::from_be_bytes([data[port_at], data[port_at + 1]]);
        super::netwatch::feed(super::netwatch::Conn { pid, ip, port, inbound: id == 15 || id == 31 });
    }
}

/// Turns on the network provider for connect and accept events only (Windows filters the rest out before
/// they reach DelphEye); without the filter (older Windows) all its events come and the callback drops them.
unsafe fn enable_network(session: CONTROLTRACE_HANDLE) -> bool {
    #[repr(C)]
    struct EventIds {
        filter_in: u8,
        reserved: u8,
        count: u16,
        events: [u16; 4],
    }
    let ids = EventIds { filter_in: 1, reserved: 0, count: NET_EVENTS.len() as u16, events: NET_EVENTS };
    let mut desc = EVENT_FILTER_DESCRIPTOR { Ptr: &ids as *const EventIds as u64, Size: std::mem::size_of::<EventIds>() as u32, Type: EVENT_FILTER_TYPE_EVENT_ID };
    let params = ENABLE_TRACE_PARAMETERS { Version: ENABLE_TRACE_PARAMETERS_VERSION_2, EnableFilterDesc: &mut desc, FilterDescCount: 1, ..Default::default() };
    let keywords = KEYWORD_IPV4 | KEYWORD_IPV6;
    // SAFETY: the filter lives on this stack through the call; Windows copies it.
    unsafe {
        if EnableTraceEx2(session, &KERNEL_NETWORK, EVENT_CONTROL_CODE_ENABLE_PROVIDER.0, TRACE_LEVEL_INFORMATION as u8, keywords, 0, 0, Some(&params)) == ERROR_SUCCESS {
            return true;
        }
        EnableTraceEx2(session, &KERNEL_NETWORK, EVENT_CONTROL_CODE_ENABLE_PROVIDER.0, TRACE_LEVEL_INFORMATION as u8, keywords, 0, 0, None) == ERROR_SUCCESS
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn properties(name: &[u16]) -> Vec<u64> {
    let head = std::mem::size_of::<EVENT_TRACE_PROPERTIES>();
    let size = head + name.len() * 2;
    let mut buf = vec![0u64; size.div_ceil(8)];
    let p = buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES;
    // SAFETY: the buffer is at least the struct's size and 8-byte aligned.
    unsafe {
        (*p).Wnode.BufferSize = size as u32;
        (*p).Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        (*p).Wnode.ClientContext = 2;
        (*p).LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
        (*p).FlushTimer = 1;
        (*p).LoggerNameOffset = head as u32;
    }
    buf
}

/// Starts listening, once, in its own threads. False without administrator rights. Each start wakes the
/// guard through the nervous system.
pub fn start() -> bool {
    if !crate::system::is_elevated() {
        return false;
    }
    if STATE.compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return STATE.load(Ordering::SeqCst) == 1;
    }
    let (tx, rx) = channel();
    let _ = TX.set(Mutex::new(tx));
    std::thread::spawn(move || look(rx));
    std::thread::spawn(|| {
        // SAFETY: the session's buffers live in this thread for as long as it listens.
        if let Err(e) = unsafe { listen() } {
            STATE.store(2, Ordering::SeqCst);
            crate::errlog::write("guard", &format!("process events: {e}"));
        }
    });
    true
}

/// Reads each new program at once, while it is still there: a short-lived one is gone a moment later.
fn look(rx: Receiver<u32>) {
    let Ok(mut sys) = System::new() else { return };
    let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_cmd(UpdateKind::Always);
    while let Ok(pid) = rx.recv() {
        let p = sysinfo::Pid::from_u32(pid);
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, kind);
        let Some(proc_) = sys.process(p) else { continue };
        let start = Start {
            pid,
            name: proc_.name().to_string_lossy().into_owned(),
            exe: proc_.exe().map(|e| e.display().to_string()),
            cmd: proc_.cmd().iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" "),
        };
        if let Ok(mut q) = STARTS.lock() {
            q.push_back(start);
            // A burst of starts (a build, an installer) is never kept without end.
            while q.len() > 500 {
                q.pop_front();
            }
        }
        super::nerve::send(super::nerve::Signal::Process);
    }
}

unsafe fn listen() -> Result<(), String> {
    let name = wide(SESSION);
    unsafe {
        // A session left from an earlier run (ended by force) would hold the name.
        let mut old = properties(&name);
        let _ = ControlTraceW(CONTROLTRACE_HANDLE::default(), PCWSTR(name.as_ptr()), old.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES, EVENT_TRACE_CONTROL_STOP);
        let mut props = properties(&name);
        let mut session = CONTROLTRACE_HANDLE::default();
        let e = StartTraceW(&mut session, PCWSTR(name.as_ptr()), props.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
        if e != ERROR_SUCCESS {
            return Err(format!("StartTrace {}", e.0));
        }
        let e = EnableTraceEx2(session, &KERNEL_PROCESS, EVENT_CONTROL_CODE_ENABLE_PROVIDER.0, TRACE_LEVEL_INFORMATION as u8, KEYWORD_PROCESS | KEYWORD_IMAGE, 0, 0, None);
        if e != ERROR_SUCCESS {
            stop();
            return Err(format!("EnableTrace {}", e.0));
        }
        // Connections too, on the same session; if Windows refuses, starts and libraries still work.
        let net = enable_network(session);
        super::netwatch::events_on(net, true);
        if !net {
            crate::errlog::write("guard", "network events: refused, the table is looked at instead");
        }
        let mut log = EVENT_TRACE_LOGFILEW { LoggerName: PWSTR(name.as_ptr() as *mut u16), ..Default::default() };
        log.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        log.Anonymous2.EventRecordCallback = Some(on_event);
        let trace = OpenTraceW(&mut log);
        if trace.Value == u64::MAX {
            stop();
            return Err("OpenTrace".into());
        }
        crate::errlog::write("guard", "process events: listening");
        // Blocks for the life of the app.
        let _ = ProcessTrace(&[trace], None, None);
        let _ = CloseTrace(trace);
    }
    Ok(())
}

/// Ends the session: Windows keeps a session alive after its program has gone, so DelphEye closes its own.
pub fn stop() {
    if STATE.load(Ordering::SeqCst) == 0 {
        return;
    }
    let name = wide(SESSION);
    let mut props = properties(&name);
    // SAFETY: a properties buffer made for this call.
    unsafe {
        let _ = ControlTraceW(CONTROLTRACE_HANDLE::default(), PCWSTR(name.as_ptr()), props.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES, EVENT_TRACE_CONTROL_STOP);
    }
}
