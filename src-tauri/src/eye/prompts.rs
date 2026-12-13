//! The Eye writes first (2.0): like a helper in a messenger, it starts the talk when it sees something worth a
//! person's word — and offers the answers as buttons. A tap answers it (sets a device's trust, asks the Eye
//! for the cause…); the talk can go on in words in the Eye's chat.
//!
//! What it asks about, at most once each:
//! - a device nobody has sorted, online for 3 minutes or more: "is this yours, a guest's or a stranger's?";
//! - a program that crashed twice today: "shall I find out why?";
//! - a drive nearly full: "shall I find what to remove?".
//!
//! Each prompt goes to the phone of the person at the home's PC (`my_phone`), as an Eye message with choices.

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::journal::Journal;

const ASKED: &str = "eye.prompts.asked";

/// A choice under the Eye's message: its words and what a tap does — a request to the PC (`route`, `body`)
/// or a question to the Eye (`ask`).
pub fn choice(label: &str, route: Option<(&str, Value)>, ask: Option<&str>) -> Value {
    match (route, ask) {
        (Some((r, b)), _) => json!({ "label": label, "route": r, "body": b }),
        (_, Some(q)) => json!({ "label": label, "ask": q }),
        _ => json!({ "label": label }),
    }
}

fn asked(j: &Journal) -> Vec<String> {
    crate::watcher::kv_get(j, ASKED).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn remember(j: &Journal, key: &str) {
    let mut list = asked(j);
    list.push(key.to_string());
    let n = list.len();
    if n > 400 {
        list.drain(..n - 400);
    }
    crate::watcher::kv_set(j, ASKED, &serde_json::to_string(&list).unwrap_or_default());
}

/// One look for what is worth asking (a scheduler job, every minute).
pub fn look(app: &AppHandle) {
    // Only the PC that speaks for the home asks (the centre, or a PC with no centre chosen).
    let role = crate::home::centre::role(app);
    if role.role == "member" {
        return;
    }
    let j = app.state::<Journal>();
    let done = asked(&j);
    let uk = app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en";
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let now = crate::timeline::now();

    // A device nobody sorted, here for 3 minutes or more.
    for d in crate::home::devices(app).into_iter().filter(|d| d.online && d.trust.is_empty() && !d.this_pc && !d.gateway && now - d.first_seen >= 180 && now - d.first_seen < 86_400) {
        let key = format!("device:{}", d.mac);
        if done.contains(&key) {
            continue;
        }
        let what = [d.model.clone(), d.maker.clone()].into_iter().flatten().next().unwrap_or_else(|| t("невідомий пристрій", "an unknown device"));
        let text = t(
            &format!("👀 **У мережі новий пристрій** уже {} хв: **{}** ({what}, {}).\n\nЦе твоє, гостя чи чуже?", (now - d.first_seen) / 60, d.name, d.ip),
            &format!("👀 **A new device is on the network** for {} min: **{}** ({what}, {}).\n\nIs it yours, a guest's or a stranger's?", (now - d.first_seen) / 60, d.name, d.ip),
        );
        let choices = vec![
            choice(&t("Моє", "Mine"), Some(("/home/set", json!({ "mac": d.mac, "trust": "mine" }))), None),
            choice(&t("Гість (на день)", "Guest (a day)"), Some(("/home/set", json!({ "mac": d.mac, "trust": "guest", "days": 1 }))), None),
            choice(&t("Чуже", "A stranger's"), Some(("/home/set", json!({ "mac": d.mac, "trust": "stranger" }))), None),
        ];
        if crate::companion::send_eye_prompt(app, &text, &choices, Some(&d.mac)).is_ok() {
            remember(&j, &key);
        }
    }

    // A program that crashed twice or more today.
    let crashes: Vec<super::causes::Crash> = super::causes::query("Application", "*[System[Provider[@Name='Application Error'] and TimeCreated[timediff(@SystemTime) <= 86400000]]]", 60).iter().filter_map(super::causes::crash_of).collect();
    let mut apps: Vec<String> = crashes.iter().map(|c| c.app.clone()).collect();
    apps.sort();
    apps.dedup();
    for app_name in apps {
        let n = crashes.iter().filter(|c| c.app == app_name).count();
        let key = format!("crash:{app_name}:{}", now / 86_400);
        if n < 2 || done.contains(&key) {
            continue;
        }
        let name = app_name.trim_end_matches(".exe");
        let text = t(&format!("💥 **{name}** сьогодні вилітав уже {n} раз(и). Знайти, чому?"), &format!("💥 **{name}** has crashed {n} times today. Shall I find out why?"));
        let choices = vec![choice(&t("Так, знайди причину", "Yes, find the cause"), None, Some(&t(&format!("Чому вилітає {name}?"), &format!("Why does {name} crash?")))), choice(&t("Не зараз", "Not now"), None, None)];
        if crate::companion::send_eye_prompt(app, &text, &choices, None).is_ok() {
            remember(&j, &key);
        }
    }

    // A drive nearly full (once a week).
    for d in crate::disk::disk_drives().unwrap_or_default() {
        let v = serde_json::to_value(&d).unwrap_or_default();
        let (free, total) = (v["available"].as_f64().or(v["free"].as_f64()).unwrap_or(0.0), v["total"].as_f64().unwrap_or(0.0));
        let mount = v["mount"].as_str().unwrap_or("?").to_string();
        let key = format!("disk:{mount}:{}", now / (7 * 86_400));
        if total <= 0.0 || free / total >= 0.06 || done.contains(&key) {
            continue;
        }
        let text = t(&format!("💾 На диску **{mount}** лишилось **{}**. Знайти, що можна безпечно видалити?", super::core::size(free)), &format!("💾 Drive **{mount}** has **{}** left. Shall I find what can be safely removed?", super::core::size(free)));
        let choices = vec![choice(&t("Так, покажи", "Yes, show me"), None, Some(&t("Що видалити, щоб звільнити місце?", "What can I remove to free space?"))), choice(&t("Не зараз", "Not now"), None, None)];
        if crate::companion::send_eye_prompt(app, &text, &choices, None).is_ok() {
            remember(&j, &key);
        }
    }
}
