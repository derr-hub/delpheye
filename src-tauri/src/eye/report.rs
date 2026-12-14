//! The Eye's report (1.1): "while you were away". Made at the first moment the PC is used in the morning (not
//! by the clock), or after a long absence, and covering everything since the last one; on Mondays it also
//! looks back over the week.
//!
//! The PC's own night comes from Windows' records, so the report is honest about it:
//! - **sleep / hibernation** (Power-Troubleshooter 1: when it fell asleep and woke; Kernel-Power 42's state:
//!   4 = sleep, 5 = hibernation);
//! - **modern standby** (Kernel-Power 506/507: how long, and how much of it the laptop was actually awake —
//!   it may go online then);
//! - **off** (Kernel-General 13 → 12).
//!
//! While this PC slept nothing on it happened, and if it is the home's centre, nobody watched the network then
//! unless a server of the home (the Linux agent) stayed up. That is said, not hidden.

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::causes::{Record, query};
use crate::journal::Journal;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub from: i64,
    pub to: i64,
    /// "sleep", "hibernate", "standby" or "off".
    pub state: &'static str,
    /// Modern standby: the share of it the PC was actually awake (%).
    pub awake_pct: Option<u8>,
}

fn time_of(r: &Record, name: &str) -> Option<i64> {
    r.data.iter().find(|(n, _)| n == name).and_then(|(_, v)| super::causes::unix_pub(v))
}
fn num(r: &Record, name: &str) -> f64 {
    r.data.iter().find(|(n, _)| n == name).and_then(|(_, v)| v.parse().ok()).unwrap_or(0.0)
}

/// The PC's sleep, hibernation, standby and off stretches from Windows' records, oldest first.
pub fn periods_from(recs: &[Record]) -> Vec<Period> {
    let mut out = Vec::new();
    for r in recs {
        match (r.provider.as_str(), r.id) {
            ("Microsoft-Windows-Power-Troubleshooter", 1) => {
                if let (Some(from), Some(to)) = (time_of(r, "SleepTime"), time_of(r, "WakeTime")) {
                    let state = if num(r, "EffectiveState") >= 5.0 || num(r, "HiberPagesWritten") > 0.0 { "hibernate" } else { "sleep" };
                    out.push(Period { from, to, state, awake_pct: None });
                }
            }
            ("Microsoft-Windows-Kernel-Power", 507) => {
                let dur = num(r, "DurationInUs") / 1e6;
                // Short screen-offs are not worth telling.
                if dur >= 20.0 * 60.0 {
                    let active = num(r, "ActiveResidencyInUs") / 1e6;
                    out.push(Period { from: r.at - dur as i64, to: r.at, state: "standby", awake_pct: Some(((active / dur) * 100.0).round().clamp(0.0, 100.0) as u8) });
                }
            }
            ("Microsoft-Windows-Kernel-General", 13) => {
                let from = time_of(r, "StopTime").unwrap_or(r.at);
                // The next start after it.
                let to = recs.iter().filter(|s| s.provider == "Microsoft-Windows-Kernel-General" && s.id == 12).filter_map(|s| time_of(s, "StartTime").or(Some(s.at))).filter(|t| *t > from).min();
                // A restart is not a time "off".
                if let Some(to) = to.filter(|to| to - from >= 120) {
                    out.push(Period { from, to, state: "off", awake_pct: None });
                }
            }
            _ => {}
        }
    }
    out.sort_by_key(|p| p.from);
    out.dedup_by(|a, b| a.from == b.from && a.state == b.state);
    out
}

pub fn periods(since: i64) -> Vec<Period> {
    let hours = ((crate::timeline::now() - since) / 3600 + 1).max(1);
    let filter = format!("*[System[(EventID=1 or EventID=507 or EventID=12 or EventID=13) and TimeCreated[timediff(@SystemTime) <= {}]]]", hours * 3_600_000);
    let recs: Vec<Record> = query("System", &filter, 300).into_iter().filter(|r| r.provider.contains("Power") || r.provider.contains("Kernel-General")).collect();
    periods_from(&recs).into_iter().filter(|p| p.to > since).collect()
}

fn clock(at: i64) -> String {
    use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
    let ft_val = (at as u64 + 11_644_473_600) * 10_000_000;
    let ft = FILETIME { dwLowDateTime: ft_val as u32, dwHighDateTime: (ft_val >> 32) as u32 };
    let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    // SAFETY: plain conversions of values on the stack.
    let ok = unsafe { FileTimeToSystemTime(&ft, &mut utc).is_ok() && SystemTimeToTzSpecificLocalTime(None, &utc, &mut local).is_ok() };
    if ok { format!("{:02}:{:02}", local.wHour, local.wMinute) } else { String::new() }
}

fn span(secs: i64, uk: bool) -> String {
    let (h, m) = (secs / 3600, (secs % 3600) / 60);
    match (h, uk) {
        (0, true) => format!("{m} хв"),
        (0, false) => format!("{m} min"),
        (_, true) => format!("{h} год {m} хв"),
        (_, false) => format!("{h} h {m} min"),
    }
}

fn state_words(p: &Period, uk: bool) -> String {
    match (p.state, uk) {
        ("hibernate", true) => "глибокий сон (гібернація)".into(),
        ("hibernate", false) => "hibernation".into(),
        ("sleep", true) => "сон".into(),
        ("sleep", false) => "sleep".into(),
        ("off", true) => "вимкнений".into(),
        ("off", false) => "off".into(),
        (_, true) => format!("сучасний сон (насправді не спав {}% часу)", p.awake_pct.unwrap_or(0)),
        (_, false) => format!("modern standby (actually awake {}% of it)", p.awake_pct.unwrap_or(0)),
    }
}

/// The report since `since`, as Markdown, and a one-line headline.
pub fn build(app: &AppHandle, since: i64, uk: bool, week: bool) -> (String, String) {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let now = crate::timeline::now();
    let mut sections = Vec::new();
    let mut worries: Vec<String> = Vec::new();

    // How the PC spent the time.
    let ps = periods(since);
    let away: i64 = ps.iter().filter(|p| p.state != "standby").map(|p| p.to.min(now) - p.from.max(since)).sum();
    if ps.is_empty() {
        sections.push(format!("### {}\n{}", t("Як був ПК", "How the PC was"), t("Увесь час працював, не спав і не вимикався.", "It was on the whole time: no sleep, no shutdown.")));
    } else {
        let lines: Vec<String> = ps.iter().map(|p| format!("- **{}–{}** — {} ({})", clock(p.from.max(since)), clock(p.to), state_words(p, uk), span(p.to.min(now) - p.from.max(since), uk))).collect();
        let mut s = format!("### {}\n{}", t("Як був ПК", "How the PC was"), lines.join("\n"));
        if ps.iter().any(|p| p.state != "standby") {
            s += &t("\n\n> Поки ПК спав чи був вимкнений, на ньому нічого не відбувалося.", "\n\n> While the PC slept or was off, nothing happened on it.");
        }
        if ps.iter().any(|p| p.state == "standby" && p.awake_pct.unwrap_or(0) >= 30) {
            s += &t("\n\n> У сучасному сні ноутбук частину часу не спав по-справжньому: так він може виходити в мережу й сідати батарея.", "\n\n> In modern standby the laptop was really awake part of the time: it may go online then and drain the battery.");
        }
        sections.push(s);
    }

    // The home: who watched the network.
    let role = crate::home::centre::role(app);
    if role.role == "centre" || role.role.is_empty() || role.role == "none" {
        let agents_up = crate::companion::hub::members(app).iter().any(|m| m.kind == "linux" && m.power == "active");
        if away > 30 * 60 && !agents_up {
            sections.push(format!("### {}\n{}", t("Дім", "The home"), t(&format!("Цей ПК стереже мережу дому, а він не працював {} — у цей час мережу ніхто не стеріг. Щоб дім стерегли й уночі, можна лишити увімкненим сервер з агентом DelphEye.", span(away, uk)), &format!("This PC watches the home's network, and it was not running for {} — nobody watched the network then. To have the home watched at night, keep a server with the DelphEye agent on.", span(away, false)))));
        }
    }

    // What happened: DelphEye's alerts since.
    let alerts: Vec<Value> = crate::watcher::alerts_after(app, 0, 200).into_iter().filter(|a| a["at"].as_i64().unwrap_or(0) >= since && a["kind"] != "message").collect();
    if alerts.is_empty() {
        sections.push(format!("### {}\n{}", t("Що сталося", "What happened"), t("Нічого тривожного.", "Nothing worrying.")));
    } else {
        let risky = alerts.iter().filter(|a| a["level"] == "risk").count();
        if risky > 0 {
            worries.push(t(&format!("{risky} серйозних сповіщень"), &format!("{risky} serious alerts")));
        }
        let lines: Vec<String> = alerts.iter().take(6).map(|a| {
            let title = if uk { a["titleUk"].as_str() } else { a["titleEn"].as_str() }.filter(|s| !s.is_empty()).or(a["title"].as_str()).unwrap_or_default();
            format!("- {}**{}** · {}", if a["level"] == "risk" { "⚠️ " } else { "" }, title, clock(a["at"].as_i64().unwrap_or(0)))
        }).collect();
        let more = if alerts.len() > 6 { t(&format!("\n- …і ще {}", alerts.len() - 6), &format!("\n- …and {} more", alerts.len() - 6)) } else { String::new() };
        sections.push(format!("### {}\n{}{more}", t("Що сталося", "What happened"), lines.join("\n")));
    }

    // Crashes and sudden shutdowns since, with their causes.
    let days = ((now - since) / 86_400 + 1).max(1);
    let off: Vec<super::causes::Verdict> = super::causes::why_off(days, uk);
    if !off.is_empty() && days <= 2 {
        worries.push(t("раптове вимкнення", "a sudden shutdown"));
        sections.push(format!("### {}\n{}", t("Раптові вимкнення", "Sudden shutdowns"), off.iter().map(|v| v.md(uk)).collect::<Vec<_>>().join("\n\n")));
    }
    if let Some((crashes, v)) = super::causes::why_crash(app, "", days, uk).filter(|(c, _)| c.first().is_some_and(|c| c.at >= since)) {
        worries.push(t("збій програми", "a program crash"));
        sections.push(format!("### {} {}\n{}", t("Збій:", "A crash:"), crashes[0].app.trim_end_matches(".exe"), v.md(uk)));
    }

    // Worth doing: the disk, paused protection.
    let mut todo = Vec::new();
    for d in crate::disk::disk_drives().unwrap_or_default() {
        let v = serde_json::to_value(&d).unwrap_or_default();
        let (free, total) = (v["free"].as_f64().or(v["available"].as_f64()).unwrap_or(0.0), v["total"].as_f64().unwrap_or(1.0));
        if total > 0.0 && free / total < 0.08 {
            todo.push(t(&format!("Диск {} майже повний: вільно {} — запитай мене «що видалити?».", v["mount"].as_str().unwrap_or("?"), super::core::size(free)), &format!("Drive {} is nearly full: {} free — ask me “what can I remove?”.", v["mount"].as_str().unwrap_or("?"), super::core::size(free))));
        }
    }
    for (k, _) in crate::settings::pauses() {
        todo.push(t(&format!("Захист «{k}» на паузі — відкрий «Захист», щоб увімкнути."), &format!("Protection “{k}” is paused — open Protection to turn it back on.")));
    }
    if !todo.is_empty() {
        sections.push(format!("### {}\n{}", t("Варто зробити", "Worth doing"), todo.iter().enumerate().map(|(i, x)| format!("{}. {x}", i + 1)).collect::<Vec<_>>().join("\n")));
    }

    // Mondays: the week.
    if week {
        let week_alerts = crate::watcher::alerts_after(app, 0, 500).into_iter().filter(|a| a["at"].as_i64().unwrap_or(0) >= now - 7 * 86_400 && a["kind"] != "message").count();
        let crashes = super::causes::query("Application", "*[System[Provider[@Name='Application Error'] and TimeCreated[timediff(@SystemTime) <= 604800000]]]", 300).len();
        sections.push(format!("### {}\n| | |\n|---|--:|\n| {} | **{week_alerts}** |\n| {} | **{crashes}** |", t("Тиждень", "The week"), t("Сповіщень", "Alerts"), t("Збоїв програм", "Program crashes")));
    }

    let headline = if worries.is_empty() { t("Усе спокійно.", "All calm.") } else { t(&format!("Варто глянути: {}.", worries.join(", ")), &format!("Worth a look: {}.", worries.join(", "))) };
    let title = t("## Поки тебе не було", "## While you were away");
    (format!("{title}\n**{headline}**\n\n{}", sections.join("\n\n")), headline)
}

/// The report as Stories (2.0): cards to swipe through on the phone, each with its picture's data — the
/// night's stretches, the events, a crash and its cause, the home's watch, what to do (with one-tap answers).
pub fn stories(app: &AppHandle, since: i64, uk: bool) -> Vec<Value> {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let now = crate::timeline::now();
    let mut cards = Vec::new();
    let ps = periods(since);
    let away: i64 = ps.iter().filter(|p| p.state != "standby").map(|p| p.to.min(now) - p.from.max(since)).sum();
    cards.push(json!({
        "kind": "night",
        "title": if ps.is_empty() { t("ПК не спав", "The PC stayed awake") } else { t("Як спав ПК", "How the PC slept") },
        "big": if away > 0 { span(away, uk) } else { t("увесь час працював", "on the whole time") },
        "from": since, "to": now,
        "periods": ps.iter().map(|p| json!({ "from": p.from.max(since), "to": p.to.min(now), "state": p.state, "awake": p.awake_pct, "words": state_words(p, uk) })).collect::<Vec<_>>(),
    }));
    let alerts: Vec<Value> = crate::watcher::alerts_after(app, 0, 200).into_iter().filter(|a| a["at"].as_i64().unwrap_or(0) >= since && a["kind"] != "message").collect();
    let risky = alerts.iter().filter(|a| a["level"] == "risk").count();
    cards.push(json!({
        "kind": "events",
        "title": if alerts.is_empty() { t("Тихо", "Quiet") } else { t("Що сталося", "What happened") },
        "big": alerts.len(),
        "risky": risky,
        "items": alerts.iter().take(5).map(|a| json!({ "title": if uk { a["titleUk"].clone() } else { a["titleEn"].clone() }, "fallback": a["title"], "level": a["level"], "at": a["at"] })).collect::<Vec<_>>(),
    }));
    let days = ((now - since) / 86_400 + 1).max(1);
    if let Some((crashes, v)) = super::causes::why_crash(app, "", days, uk).filter(|(c, _)| c.first().is_some_and(|c| c.at >= since)) {
        cards.push(json!({ "kind": "crash", "title": t("Збій", "A crash"), "app": crashes[0].app.trim_end_matches(".exe"), "times": crashes.len(), "cause": v.cause, "certainty": v.certainty, "advice": v.advice }));
    }
    let role = crate::home::centre::role(app);
    if (role.role == "centre" || role.role.is_empty() || role.role == "none") && away > 30 * 60 && !crate::companion::hub::members(app).iter().any(|m| m.kind == "linux" && m.power == "active") {
        cards.push(json!({ "kind": "watch", "title": t("Дім без нагляду", "The home unwatched"), "big": span(away, uk), "text": t("Мережу ніхто не стеріг, поки ПК не працював.", "Nobody watched the network while the PC was not running.") }));
    }
    let mut todo: Vec<Value> = Vec::new();
    for d in crate::disk::disk_drives().unwrap_or_default() {
        let v = serde_json::to_value(&d).unwrap_or_default();
        let (free, total) = (v["available"].as_f64().or(v["free"].as_f64()).unwrap_or(0.0), v["total"].as_f64().unwrap_or(1.0));
        if total > 0.0 && free / total < 0.08 {
            todo.push(json!({ "text": t(&format!("Диск {} майже повний ({} вільно)", v["mount"].as_str().unwrap_or("?"), super::core::size(free)), &format!("Drive {} is nearly full ({} free)", v["mount"].as_str().unwrap_or("?"), super::core::size(free))), "choice": super::prompts::choice(&t("Що видалити?", "What to remove?"), None, Some(&t("Що видалити, щоб звільнити місце?", "What can I remove to free space?"))) }));
        }
    }
    for (k, _) in crate::settings::pauses() {
        todo.push(json!({ "text": t(&format!("Захист «{k}» на паузі"), &format!("Protection “{k}” is paused")), "choice": super::prompts::choice(&t("Увімкнути", "Turn on"), Some(("/protect/pause", json!({ "name": match k.as_str() { "guard_auto" => "guard", "shield_ransom" => "ransom", "shield_usb" => "usb", "shield_persist" => "persist", "shield_lolbin" => "lolbin", _ => "net" }, "for": "resume" }))), None) }));
    }
    cards.push(json!({ "kind": "todo", "title": if todo.is_empty() { t("Нічого робити не треба", "Nothing to do") } else { t("Варто зробити", "Worth doing") }, "items": todo }));
    cards
}

const LAST: &str = "eye.report.at";

/// Makes the report when it is due: the first use in the morning (5:00–13:00, none in the last 14 hours), or
/// after a long absence (the PC was asleep or off for 6 hours or more since the last one). Delivered to the
/// Eye's panel and to the person's phone.
pub fn maybe(app: &AppHandle) {
    let j = app.state::<Journal>();
    let last = crate::watcher::kv_get(&j, LAST).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let now = crate::timeline::now();
    // A first run: start counting from now, no report about the unknown past.
    if last == 0 {
        crate::watcher::kv_set(&j, LAST, &now.to_string());
        return;
    }
    let hour = clock(now).get(0..2).and_then(|h| h.parse::<u32>().ok()).unwrap_or(12);
    let morning = (5..13).contains(&hour) && now - last > 14 * 3600;
    let long_away = periods(last).iter().any(|p| p.state != "standby" && p.to - p.from >= 6 * 3600) && now - last > 6 * 3600;
    if !morning && !long_away {
        return;
    }
    crate::watcher::kv_set(&j, LAST, &now.to_string());
    let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    let monday = {
        use windows::Win32::System::SystemInformation::GetLocalTime;
        // SAFETY: fills a struct on the stack.
        unsafe { GetLocalTime() }.wDayOfWeek == 1
    };
    let (md, headline) = build(app, last, uk, monday);
    crate::watcher::kv_set(&j, "eye.report.md", &md);
    let _ = app.emit("eye-report", json!({ "md": md, "headline": headline, "at": now }));
    let _ = crate::companion::send_to_phone(app, "", &md);
    crate::errlog::write("eye", &format!("report made: {headline}"));
}

/// The latest report (for the Eye's panel when it opens).
#[tauri::command]
pub fn eye_report(app: AppHandle) -> Value {
    let j = app.state::<Journal>();
    json!({ "md": crate::watcher::kv_get(&j, "eye.report.md"), "at": crate::watcher::kv_get(&j, LAST).and_then(|v| v.parse::<i64>().ok()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(provider: &str, id: u32, at: i64, data: &[(&str, &str)]) -> Record {
        Record { at, provider: provider.into(), id, data: data.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect() }
    }

    #[test]
    fn nights_are_told() {
        let recs = vec![
            rec("Microsoft-Windows-Power-Troubleshooter", 1, 2_000_000_000, &[("SleepTime", "2026-12-12T21:25:08.37Z"), ("WakeTime", "2026-12-13T08:51:56.72Z"), ("EffectiveState", "5"), ("HiberPagesWritten", "607468")]),
            rec("Microsoft-Windows-Kernel-Power", 507, 1_797_120_000, &[("DurationInUs", "3600000000"), ("ActiveResidencyInUs", "1800000000")]),
            rec("Microsoft-Windows-Kernel-Power", 507, 1_797_130_000, &[("DurationInUs", "24337642"), ("ActiveResidencyInUs", "24337642")]),
            rec("Microsoft-Windows-Kernel-General", 13, 1_797_000_000, &[("StopTime", "2026-12-12T13:24:46.69Z")]),
            rec("Microsoft-Windows-Kernel-General", 12, 1_797_003_000, &[("StartTime", "2026-12-12T14:08:24.50Z")]),
        ];
        let p = periods_from(&recs);
        let states: Vec<&str> = p.iter().map(|x| x.state).collect();
        assert_eq!(states, vec!["off", "hibernate", "standby"], "{p:?}");
        assert_eq!(p[0].to - p[0].from, 43 * 60 + 38);
        assert_eq!(p[1].to - p[1].from, 11 * 3600 + 26 * 60 + 48);
        // The short standby (24 s) is left out; the hour-long one was half awake.
        assert_eq!(p[2].awake_pct, Some(50));
    }
}

#[cfg(test)]
mod live {
    /// This PC's own last day: `cargo test --lib eye::report::live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn on_this_pc() {
        for p in super::periods(crate::timeline::now() - 3 * 86_400) {
            println!("{} – {} {} ({}) {:?}", super::clock(p.from), super::clock(p.to), p.state, super::span(p.to - p.from, true), p.awake_pct);
        }
    }
}
