//! The Eye looks after DelphEye itself (1.1): its own errors, its background work, its parts — and fixes
//! what it knows how to fix, after the person's yes. It never rewrites its own code: what it cannot fix, it
//! can send to DelphEye's maker (with the person's consent) as a bug report.
//!
//! Also here: what the core's `Confirm`/`Admin` skills do once confirmed (`apply`), so every change the
//! Eye can make is in one place with its journal entry.

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use super::core::{Ctx, Risk};
use crate::journal::Journal;

/// What is wrong with DelphEye now, as facts with ready fixes.
pub fn check(app: &AppHandle, uk: bool) -> Value {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let mut problems: Vec<Value> = Vec::new();
    // Background work that has not run when it should have, or runs far too long.
    let now = crate::timeline::now();
    for j in crate::scheduler::scheduler_status().jobs {
        let late = j.last_run.is_some_and(|l| now - l > (j.every_secs as i64) * 6 + 600) && j.waiting.is_none();
        if late {
            problems.push(json!({ "what": t(&format!("Фонова робота «{}» давно не запускалась", j.name), &format!("Background work “{}” has not run for long", j.name)), "fix": "restart_hint" }));
        }
        if j.last_ms > 120_000 {
            problems.push(json!({ "what": t(&format!("Фонова робота «{}» триває {} с", j.name, j.last_ms / 1000), &format!("Background work “{}” takes {} s", j.name, j.last_ms / 1000)), "fix": null }));
        }
    }
    // Its own error log: what went wrong lately, grouped.
    let log = crate::errlog::folder().map(|d| d.join("delpheye.log")).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let mut errors: Vec<(String, usize)> = Vec::new();
    for l in log.lines().rev().take(400) {
        let low = l.to_lowercase();
        if !(low.contains("panic") || low.contains("error") || low.contains("failed") || low.contains("uncaught")) {
            continue;
        }
        // The kind of error, without its time and numbers.
        let key: String = l.split("] ").nth(1).unwrap_or(l).chars().filter(|c| !c.is_ascii_digit()).take(90).collect();
        match errors.iter_mut().find(|(k, _)| *k == key) {
            Some(e) => e.1 += 1,
            None => errors.push((key, 1)),
        }
    }
    // Settings that hold a value they may not (an old version, a broken write).
    let j = app.state::<Journal>();
    let broken: Vec<&str> = crate::settings::KNOWN.iter().filter(|k| crate::settings::read(&j, k.key).is_some_and(|v| !crate::settings::valid(k, &v))).map(|k| k.key).collect();
    if !broken.is_empty() {
        problems.push(json!({ "what": t(&format!("Зіпсовані налаштування: {}", broken.join(", ")), &format!("Broken settings: {}", broken.join(", "))), "fix": "repair_settings" }));
    }
    // Crash dumps: without them a blue screen or a crash cannot be traced to its exact driver.
    let dumps = dumps_on();
    if !dumps {
        problems.push(json!({ "what": t("Windows не зберігає дампи збоїв — точну причину синього екрана чи збою не встановити", "Windows keeps no crash dumps — the exact cause of a blue screen or crash cannot be found"), "fix": "enable_dumps" }));
    }
    json!({
        "healthy": problems.is_empty() && errors.is_empty(),
        "problems": problems,
        "recent_errors": errors.iter().take(8).map(|(k, n)| json!({ "error": k, "times": n })).collect::<Vec<_>>(),
        "elevated": crate::system::is_elevated(),
        "crash_dumps": dumps,
    })
}

/// Whether Windows saves crash dumps (blue screens and program crashes).
pub fn dumps_on() -> bool {
    use winreg::RegKey;
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let kernel = hklm.open_subkey(r"SYSTEM\CurrentControlSet\Control\CrashControl").ok().and_then(|k| k.get_value::<u32, _>("CrashDumpEnabled").ok()).unwrap_or(0) != 0;
    let apps = hklm.open_subkey(r"SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps").is_ok();
    kernel && apps
}

/// A plan card for a core action: what will happen, in the person's words.
pub fn plan(skill: &str, args: &Value, title: String, lines: Vec<String>, warn: Option<String>) -> Value {
    json!({ "kind": "core-plan", "skill": skill, "args": args, "title": title, "lines": lines, "warn": warn })
}

/// Carries out a confirmed core action. Only skills that change something get here, and an `Admin` one only
/// with administrator rights.
pub fn apply(ctx: &Ctx, skill: &str, args: &Value) -> Result<Value, String> {
    let s = super::core::skill(skill).ok_or("unknown")?;
    if s.risk == Risk::Read {
        return Err("not-an-action".into());
    }
    if s.risk == Risk::Admin && !crate::system::is_elevated() {
        return Err("needs-admin".into());
    }
    let done = match skill {
        "enable_dumps" => enable_dumps(),
        "repair_settings" => repair_settings(&ctx.app),
        "send_bug_report" => send_bug_report(ctx, args),
        "rollback" => crate::security::rollback::restore(),
        "close_app" => {
            let pids: Vec<u32> = args["pids"].as_array().into_iter().flatten().filter_map(|p| p.as_u64()).map(|p| p as u32).collect();
            let closed = pids.iter().filter(|p| crate::locks::close(**p, false).unwrap_or(false)).count();
            Ok(json!({ "closed": closed, "of": pids.len() }))
        }
        "close_holder" => {
            let pid = args["pid"].as_u64().ok_or("pid")? as u32;
            let closed = crate::locks::close(pid, args["force"].as_bool().unwrap_or(false))?;
            if !closed {
                return Err("still-open".into());
            }
            Ok(json!({ "closed": true }))
        }
        _ => Err("no-apply".into()),
    }?;
    let _ = ctx.app.state::<Journal>().add("eye", 0, 1, 0, &json!({ "action": "core", "skill": skill, "args": args, "done": done }));
    Ok(done)
}

fn enable_dumps() -> Result<Value, String> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE};
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let cc = hklm.open_subkey_with_flags(r"SYSTEM\CurrentControlSet\Control\CrashControl", KEY_READ | KEY_WRITE).map_err(|e| e.to_string())?;
    // Only when nothing is saved: a larger dump the person chose is left as it is.
    if cc.get_value::<u32, _>("CrashDumpEnabled").unwrap_or(0) == 0 {
        cc.set_value("CrashDumpEnabled", &3u32).map_err(|e| e.to_string())?;
    }
    let (ld, _) = hklm.create_subkey(r"SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps").map_err(|e| e.to_string())?;
    if ld.get_value::<u32, _>("DumpType").is_err() {
        ld.set_value("DumpType", &1u32).map_err(|e| e.to_string())?;
        ld.set_value("DumpCount", &5u32).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "dumps": true }))
}

fn repair_settings(app: &AppHandle) -> Result<Value, String> {
    let j = app.state::<Journal>();
    let mut fixed = Vec::new();
    for k in crate::settings::KNOWN {
        if crate::settings::read(&j, k.key).is_some_and(|v| !crate::settings::valid(k, &v)) {
            crate::settings::write(&j, k.key, k.default);
            fixed.push(k.key);
        }
    }
    Ok(json!({ "fixed": fixed }))
}

/// Sends DelphEye's own recent errors to its maker, through the feedback channel (only after the yes). The
/// error log goes along as a file, the way the feedback window sends it.
fn send_bug_report(_ctx: &Ctx, args: &Value) -> Result<Value, String> {
    let fb: crate::feedback::Feedback = serde_json::from_value(json!({ "kind": "bug", "text": format!("[Око / The Eye] {}", args["note"].as_str().unwrap_or("self-check")), "contact": "", "technical": true, "files": [] })).map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(crate::feedback::feedback_send(fb))?;
    Ok(json!({ "sent": true }))
}
