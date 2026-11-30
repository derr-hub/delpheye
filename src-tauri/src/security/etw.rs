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
/// WINEVENT_KEYWORD_PROCESS: starts and ends only, not threads or images.
const KEYWORD_PROCESS: u64 = 0x10;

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
    if r.EventHeader.ProviderId != KERNEL_PROCESS || r.EventHeader.EventDescriptor.Id != 1 || r.UserDataLength < 4 || r.UserData.is_null() {
        return;
    }
    // ProcessStart begins with the new process's id.
    let pid = unsafe { std::ptr::read_unaligned(r.UserData as *const u32) };
    if let Some(tx) = TX.get().and_then(|m| m.lock().ok()) {
        let _ = tx.send(pid);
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
        let e = EnableTraceEx2(session, &KERNEL_PROCESS, EVENT_CONTROL_CODE_ENABLE_PROVIDER.0, TRACE_LEVEL_INFORMATION as u8, KEYWORD_PROCESS, 0, 0, None);
        if e != ERROR_SUCCESS {
            stop();
            return Err(format!("EnableTrace {}", e.0));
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
