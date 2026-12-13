//! The persistence watch (1.0): what makes a program come back after a restart, watched while the PC runs —
//! new scheduled tasks, new services and new WMI subscriptions. The full scan already judges what is there;
//! this tells, as it happens, that something new took root.
//!
//! What was seen is kept (task path + command, service name + program, WMI name), so a restart of DelphEye
//! does not tell of old ones again, and one added while DelphEye was closed is told of at the next start.
//! A new task or service that looks like an attack is told as a risk; an ordinary new one (an updater) only
//! as a quiet note, at most once.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::finding::Severity;
use super::{deep, persistence};
use crate::journal::Journal;

const KEY: &str = "persist.known";

/// One thing that brings a program back: its kind, its name and what it runs.
fn snapshot(windows: &PathBuf, wmi_too: bool) -> Option<BTreeSet<(String, String, String)>> {
    let xml = super::task_xml(windows);
    let tasks = persistence::task_commands(&xml);
    // A failed read of the task list must not look like every task being new later on.
    if tasks.is_empty() {
        return None;
    }
    let mut set: BTreeSet<(String, String, String)> = tasks.into_iter().map(|(t, c, _)| ("task".into(), t, c)).collect();
    // Per-user copies of Windows' own services ("CDPUserSvc_e15fd55") are made anew, with a new suffix, at
    // every sign-in: not something taking root.
    set.extend(deep::services_list().into_iter().filter(|s| !per_user(&s.name)).map(|s| ("service".into(), s.name, s.image)));
    if wmi_too {
        let facts = super::helper_facts();
        set.extend(facts.wmi_subscriptions.items.into_iter().filter(|s| s.kind == "command" || s.kind == "script").map(|s| ("wmi".into(), s.name, s.detail)));
    }
    Some(set)
}

/// A per-user service instance: a template's name, "_", and a hex suffix of 4–8 digits.
pub fn per_user(name: &str) -> bool {
    name.rsplit_once('_').is_some_and(|(head, tail)| !head.is_empty() && (4..=8).contains(&tail.len()) && tail.chars().all(|c| c.is_ascii_hexdigit()))
}

fn load(j: &Journal) -> Option<BTreeSet<(String, String, String)>> {
    crate::watcher::kv_get(j, KEY).and_then(|v| serde_json::from_str(&v).ok())
}

/// How risky a new entry looks: (High, reason) for an attack's shape, else None.
pub fn judge(kind: &str, name: &str, command: &str) -> Option<&'static str> {
    match kind {
        "task" => persistence::tasks(&[(name.to_string(), command.to_string(), None)]).into_iter().next().map(|_| "task"),
        "wmi" => Some("wmi"),
        _ => {
            let c = crate::startup::expand(command).to_lowercase();
            (super::patterns::command_risk(&c).is_some_and(|(s, _)| s == Severity::High) || super::patterns::in_risky_folder(&c)).then_some("service")
        }
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let windows = crate::system::Dirs::real().map(|d| d.windows).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        // Let the start settle first.
        std::thread::sleep(Duration::from_secs(45));
        let mut round: u32 = 0;
        loop {
            // WMI is read through the helper: every tenth round (about 15 minutes).
            let wmi_too = round % 10 == 0;
            round = round.wrapping_add(1);
            if let Some(now) = snapshot(&windows, wmi_too) {
                let j = app.state::<Journal>();
                match load(&j) {
                    None => {}
                    Some(known) if crate::settings::on(&j, "shield_persist") => {
                        for (kind, name, command) in now.iter().filter(|e| !known.contains(e)) {
                            // A WMI entry missing from this round's set is only unread, not gone.
                            let short_name = name.rsplit('\\').next().unwrap_or(name);
                            let risky = judge(kind, name, command);
                            let (uk_kind, en_kind) = match kind.as_str() {
                                "task" => ("Нове заплановане завдання", "New scheduled task"),
                                "service" => ("Нова служба", "New service"),
                                _ => ("Нова WMI-підписка", "New WMI subscription"),
                            };
                            let cmd: String = command.chars().take(90).collect();
                            super::guard::tell(&app, if risky.is_some() { "risk" } else { "info" },
                                (format!("{uk_kind}: {short_name}"), if risky.is_some() { format!("Воно запускає {cmd} — так закріплюються атаки. Якщо ти цього не ставив, відкрий «Захист».") } else { format!("Запускає {cmd}. Зазвичай це оновлювач програми — просто для відома.") }),
                                (format!("{en_kind}: {short_name}"), if risky.is_some() { format!("It runs {cmd} — the way attacks stay on a PC. If you did not set it up, open Protection.") } else { format!("Runs {cmd}. Usually an app's updater — just so you know.") }));
                        }
                    }
                    Some(_) => {}
                }
                // Keep WMI entries from the last round that read them.
                let mut keep = now;
                if !wmi_too {
                    if let Some(old) = load(&j) {
                        keep.extend(old.into_iter().filter(|e| e.0 == "wmi"));
                    }
                }
                crate::watcher::kv_set(&j, KEY, &serde_json::to_string(&keep).unwrap_or_default());
            }
            std::thread::sleep(Duration::from_secs(90));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn risky_entries_are_told_apart() {
        assert_eq!(judge("task", r"\Evil", r"powershell -w hidden -enc SQBFAFgA"), Some("task"));
        assert_eq!(judge("task", r"\GoogleUpdate", r#""C:\Program Files (x86)\Google\Update\GoogleUpdate.exe" /ua"#), None);
        assert_eq!(judge("service", "x", r"C:\Users\me\AppData\Local\Temp\svc.exe"), Some("service"));
        assert_eq!(judge("service", "Spooler", r"C:\Windows\System32\spoolsv.exe"), None);
        assert_eq!(judge("wmi", "x", "cmd"), Some("wmi"));
        assert!(per_user("CDPUserSvc_e15fd55") && per_user("BluetoothUserService_e15fd55"));
        assert!(!per_user("Spooler") && !per_user("my_service") && !per_user("Dhcp"));
    }
}
