//! The Eye's answers about the home: what is going on now, what happened (last night, yesterday, this
//! week) and what is coming — over this PC, the network and every device the phone brings along. With a
//! model chosen in the Eye's settings (an API or the local one) the model words the answer from these
//! facts; without one, the answer is put together from the facts directly. Only facts, never guesses.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::journal::Journal;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub text: String,
    /// What the question was found to be about: "now", "past", "future", "network", "security".
    pub about: Vec<&'static str>,
    /// "rules" or "model".
    pub via: &'static str,
}

/// What a question asks about, by its words (Ukrainian or English).
pub fn about(q: &str) -> Vec<&'static str> {
    let q = q.to_lowercase();
    let any = |w: &[&str]| w.iter().any(|x| q.contains(x));
    let mut v = Vec::new();
    if any(&["вчора", "вночі", "ночі", "було", "сталос", "трапил", "відбувал", "минул", "історі", "тижн", "зранку", "вранці", "yesterday", "night", "happened", "earlier", "history", "past", "week", "this morning"]) {
        v.push("past");
    }
    if any(&["буде", "прогноз", "заповн", "скоро", "чекати", "майбутн", "передбач", "наперед", "will", "forecast", "predict", "future", "going to", "expect", "soon"]) {
        v.push("future");
    }
    if any(&["мереж", "роутер", "пристро", "хто ", "хто,", "інтернет", "wi-fi", "wifi", "вайфай", "network", "router", "device", "who ", "internet"]) {
        v.push("network");
    }
    if any(&["злам", "атак", "підслух", "безпе", "захист", "загроз", "вірус", "небезпе", "ліз", "hack", "attack", "spy", "eavesdrop", "secur", "threat", "safe", "virus", "intrud"]) {
        v.push("security");
    }
    if v.is_empty() || any(&["зараз", "стан", "як справ", "все гаразд", "усе гаразд", "now", "status", "how is", "all right", "ok?"]) {
        v.insert(0, "now");
    }
    v
}

/// Seconds since local midnight.
fn since_midnight() -> i64 {
    // SAFETY: plain call.
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    t.wHour as i64 * 3600 + t.wMinute as i64 * 60 + t.wSecond as i64
}

/// The time the question means for "what happened": last night, yesterday, the week, or the last day.
pub fn window(q: &str, now: i64, midnight_ago: i64) -> (i64, i64, &'static str, &'static str) {
    let q = q.to_lowercase();
    let midnight = now - midnight_ago;
    if q.contains("вчора") || q.contains("yesterday") {
        (midnight - 86_400, midnight, "учора", "yesterday")
    } else if q.contains("ночі") || q.contains("вночі") || q.contains("night") {
        let end = if midnight_ago >= 7 * 3600 { midnight + 7 * 3600 } else { now };
        (midnight - 2 * 3600, end, "уночі", "last night")
    } else if q.contains("тижн") || q.contains("week") {
        (now - 7 * 86_400, now, "за тиждень", "this week")
    } else {
        (now - 86_400, now, "за останню добу", "in the last day")
    }
}

/// Titles, each once, with how many times when more than once.
fn once(titles: impl Iterator<Item = String>, max: usize) -> Vec<String> {
    let mut seen: Vec<(String, u32)> = Vec::new();
    for t in titles {
        let t = t.trim_end_matches('.').to_string();
        match seen.iter_mut().find(|x| x.0 == t) {
            Some(x) => x.1 += 1,
            None => seen.push((t, 1)),
        }
    }
    seen.into_iter().take(max).map(|(t, n)| if n > 1 { format!("{t} (×{n})") } else { t }).collect()
}

fn pick(a: &Value, uk: bool, k: &str) -> String {
    let lang = if uk { format!("{k}Uk") } else { format!("{k}En") };
    a[&lang].as_str().or(a[k].as_str()).unwrap_or_default().to_string()
}

/// The facts, as short lines in the question's language.
pub(crate) fn facts(app: &AppHandle, about: &[&str], q: &str, uk: bool, nodes: Option<&Value>) -> Vec<String> {
    let now = crate::timeline::now();
    let mut f = Vec::new();
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let s = crate::companion::status_now(app);
    let devices = super::devices(app);
    let alerts = crate::watcher::alerts_after(app, 0, 300);

    if about.contains(&"now") {
        let name = s["name"].as_str().unwrap_or_default();
        let mut line = format!("{} {name}: {} {}%, {} {}%", t("Цей ПК", "This PC"), t("процесор", "CPU"), s["cpu"].as_f64().unwrap_or(0.0).round(), t("пам'ять", "memory"), s["ram"].as_f64().unwrap_or(0.0).round());
        if let Some(c) = s["cpuTemp"].as_f64() {
            line += &format!(", {} {c:.0} °C", t("процесор гріється до", "CPU at"));
        }
        if let (Some(free), Some(total)) = (s["diskFree"].as_f64(), s["diskTotal"].as_f64()) {
            line += &format!(", {} {:.0} {} ({:.0} %)", t("вільно", "free"), free / 1024f64.powi(3), t("ГБ", "GB"), free / total.max(1.0) * 100.0);
        }
        if let Some(g) = s["game"]["name"].as_str() {
            line += &format!(", {} {g}", t("зараз гра", "playing"));
        }
        f.push(line + ".");
        let online = devices.iter().filter(|d| d.online).count();
        f.push(format!("{} {online} {} {}.", t("У мережі зараз", "On the network now:"), t("пристроїв із", "devices of"), devices.len()));
        f.extend(super::centre::facts(app, uk));
        if let Some(r) = devices.iter().find(|d| d.gateway && d.online) {
            f.push(format!("{} {} ({}).", t("Роутер цього дому (свій, не підозрілий):", "This home's own router (not suspicious):"), if r.name.is_empty() { &r.ip } else { &r.name }, r.ip));
        }
        let open = once(alerts.iter().filter(|a| a["at"].as_i64().unwrap_or(0) > now - 6 * 3600 && a["level"] != "info").map(|a| pick(a, uk, "title")), 4);
        f.push(if open.is_empty() { t("За останні 6 год тривог не було.", "No alerts in the last 6 hours.") } else { format!("{} {}.", t("Останні тривоги:", "Recent alerts:"), open.join("; ")) });
        if let Some(list) = nodes.and_then(|n| n.as_array()) {
            for n in list {
                let name = n["name"].as_str().unwrap_or("?");
                if !n["online"].as_bool().unwrap_or(false) {
                    f.push(format!("{name}: {}.", t("не на зв'язку", "not reachable")));
                    continue;
                }
                let mut line = format!("{name}: {} {}%", t("процесор", "CPU"), n["cpu"].as_f64().unwrap_or(0.0).round());
                if let Some(x) = n["ram"].as_f64() {
                    line += &format!(", {} {x:.0}%", t("пам'ять", "memory"));
                }
                if let Some(x) = n["temp"].as_f64() {
                    line += &format!(", {x:.0} °C");
                }
                if let Some(x) = n["disk"].as_f64() {
                    line += &format!(", {} {x:.0}%", t("диск зайнятий на", "disk used"));
                }
                if let Some(x) = n["alerts"].as_u64().filter(|x| *x > 0) {
                    line += &format!(", {} {x}", t("тривог за добу:", "alerts today:"));
                }
                f.push(line + ".");
            }
        }
    }

    if about.contains(&"past") {
        let (from, to, uk_w, en_w) = window(q, now, since_midnight());
        let mut seen: Vec<(String, u32)> = Vec::new();
        for a in alerts.iter().filter(|a| (from..to).contains(&a["at"].as_i64().unwrap_or(0))) {
            let title = pick(a, uk, "title");
            match seen.iter_mut().find(|x| x.0 == title) {
                Some(x) => x.1 += 1,
                None => seen.push((title, 1)),
            }
        }
        let events = crate::events::collect(app, from, to, 60);
        let crashes = events.iter().filter(|e| e.kind == "crash").count();
        let apps = events.iter().filter(|e| matches!(e.kind.as_str(), "appcrash" | "hang")).count();
        if seen.is_empty() && crashes == 0 && apps == 0 {
            f.push(format!("{} {} {}", t("Нічого тривожного", "Nothing worrying"), t(uk_w, en_w), t("не сталося.", "happened.")));
        } else {
            let list: Vec<String> = seen.iter().take(8).map(|(n, c)| if *c > 1 { format!("{n} (×{c})") } else { n.clone() }).collect();
            if !list.is_empty() {
                f.push(format!("{} {}: {}.", t("Тривоги", "Alerts"), t(uk_w, en_w), list.join("; ")));
            }
            if crashes > 0 {
                f.push(format!("{} {crashes}.", t("Збоїв Windows:", "Windows crashes:")));
            }
            if apps > 0 {
                f.push(format!("{} {apps}.", t("Програм, що падали чи зависали:", "Programs that crashed or hung:")));
            }
        }
        let installed: Vec<String> = events.iter().filter(|e| e.kind == "install").take(5).map(|e| e.name.clone()).collect();
        if !installed.is_empty() {
            f.push(format!("{} {}.", t("Встановлено:", "Installed:"), installed.join(", ")));
        }
    }

    if about.contains(&"future") {
        let fc = super::forecast::all(app);
        if fc.is_empty() {
            f.push(t("Для прогнозу ще мало даних: DelphEye вчиться на кількох тижнях спостережень.", "Too little data for a forecast yet: DelphEye learns from a few weeks of watching."));
        }
        for x in fc {
            f.push(if uk { format!("{} — {}", x.title_uk, x.text_uk) } else { format!("{} — {}", x.title_en, x.text_en) });
        }
    }

    if about.contains(&"network") {
        let online: Vec<String> = devices.iter().filter(|d| d.online && !d.this_pc).take(12).map(|d| if d.name.is_empty() { d.ip.clone() } else { d.name.clone() }).collect();
        f.push(format!("{} {}.", t("У мережі:", "On the network:"), if online.is_empty() { t("нікого, крім цього ПК", "no one but this PC") } else { online.join(", ") }));
        // Not the ones found on the very first look: those were already here.
        let learned: i64 = crate::watcher::kv_get(&app.state::<Journal>(), "home:learned").and_then(|v| v.parse().ok()).unwrap_or(now);
        let fresh: Vec<String> = devices.iter().filter(|d| d.first_seen > now - 86_400 && d.first_seen > learned + 60 && !d.this_pc).map(|d| if d.name.is_empty() { d.ip.clone() } else { d.name.clone() }).collect();
        if !fresh.is_empty() {
            f.push(format!("{} {}.", t("Нові за добу:", "New today:"), fresh.join(", ")));
        }
        // What the person said about the devices.
        let named = |tr: &str| devices.iter().filter(|d| d.trust == tr && d.online).map(|d| if d.name.is_empty() { d.ip.clone() } else { d.name.clone() }).collect::<Vec<_>>();
        for (tr, uk_w, en_w) in [("stranger", "Зараз у мережі ЧУЖІ (так їх позначили):", "STRANGERS on the network now (marked so):"), ("guest", "Гості в мережі:", "Guests on the network:")] {
            let list = named(tr);
            if !list.is_empty() {
                f.push(format!("{} {}.", t(uk_w, en_w), list.join(", ")));
            }
        }
        let unsorted = devices.iter().filter(|d| d.trust.is_empty() && !d.this_pc && !d.gateway).count();
        if unsorted > 0 {
            f.push(format!("{} {unsorted}.", t("Пристроїв, про які ще не сказано, свої вони чи ні:", "Devices not yet marked as ours or not:")));
        }
        let state = app.state::<super::HomeState>();
        match state.upnp.lock().unwrap().as_ref() {
            Some(m) if !m.is_empty() => f.push(format!("{} {}.", t("Відчинених у роутері дверей (UPnP):", "Doors opened in the router (UPnP):"), m.len())),
            Some(_) => f.push(t("У роутері немає відчинених через UPnP дверей.", "No doors opened in the router through UPnP.")),
            None => {}
        }
        let last_net = alerts.iter().find(|a| a["kind"] == "home" && matches!(a["event"].as_str(), Some("internet-down" | "internet-up" | "gateway-down" | "gateway-up")));
        if let Some(a) = last_net {
            f.push(format!("{} {}.", t("Остання подія зв'язку:", "Last connection event:"), pick(a, uk, "title")));
        }
    }

    if about.contains(&"security") {
        let p = &s["protection"];
        if let Some(hit) = p["hit"].as_object() {
            f.push(format!("{} {}.", t("Захист щойно зупинив:", "The protection just stopped:"), hit.get("name").and_then(|n| n.as_str()).unwrap_or("?")));
        }
        let off: Vec<&str> = p["off"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
        f.push(if off.is_empty() { t("Усі щити DelphEye увімкнені.", "All of DelphEye's shields are on.") } else { format!("{} {}.", t("Вимкнено:", "Switched off:"), off.join(", ")) });
        // The network apart from this PC's own protection: they answer different questions.
        let week = |a: &&Value| a["at"].as_i64().unwrap_or(0) > now - 7 * 86_400 && a["level"] == "risk";
        let net = once(alerts.iter().filter(week).filter(|a| a["kind"] == "home" && a["event"] != "forecast").map(|a| pick(a, uk, "title")), 6);
        f.push(if net.is_empty() {
            t("У мережі за тиждень спокійно: ніхто не видавав себе за роутер, не сканував і не підбирав паролі.", "The network was calm this week: no one posed as the router, scanned or guessed passwords.")
        } else {
            format!("{} {}.", t("У мережі за тиждень:", "On the network this week:"), net.join("; "))
        });
        let pc = once(alerts.iter().filter(week).filter(|a| a["kind"] != "home").map(|a| pick(a, uk, "title")), 4);
        if !pc.is_empty() {
            f.push(format!("{} {}.", t("На цьому ПК захист спрацьовував:", "On this PC the protection stepped in:"), pc.join("; ")));
        }
    }
    f
}

/// The model the Eye's settings chose, if the advanced mode is on: (provider, model).
fn brain(app: &AppHandle) -> Option<(crate::eye::ai::Provider, String)> {
    use crate::eye::ai::Provider;
    let v: Value = serde_json::from_str(&crate::settings::get(&app.state::<Journal>(), "eye_brain")).ok()?;
    if v["mode"] != "advanced" {
        return None;
    }
    if v["brain"] == "local" {
        return Some((Provider::Local, "local".into()));
    }
    let p: Provider = serde_json::from_value(v["provider"].clone()).ok()?;
    Some((p, v["model"].as_str()?.to_string()))
}

pub fn ask(app: &AppHandle, question: &str, nodes: Option<&Value>) -> Answer {
    let q = question.trim();
    let uk = q.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) || (!q.chars().any(|c| c.is_ascii_alphabetic()) && app.state::<crate::watcher::WatcherState>().settings.lock().unwrap().lang != "en");
    let about = about(q);
    let facts = facts(app, &about, q, uk, nodes);

    if let Some((provider, model)) = brain(app) {
        use crate::eye::ai::{Message, Provider};
        if provider == Provider::Local {
            let _ = crate::eye::local::start(app);
        }
        let system = format!(
            "You are the Eye of DelphEye, the guardian of a home's computers and network. Answer the question in {} plainly, for a non-technical person. Use ONLY these facts gathered just now; never invent numbers, devices or events; if the facts do not cover it, say so. When something needs action, say what to do. Be calm and exact: the home's own router is named in the facts and is not suspicious; a 'new device' alert only means a device was seen for the first time (often a family phone); only alerts marked serious are threats, and 'suspicious start' alerts are about programs on this PC, not the network. Do not turn ordinary things into alarms.\n\n{}\n\nFacts:\n- {}",
            if uk { "Ukrainian" } else { "English" },
            MARKDOWN_RULES,
            facts.join("\n- ")
        );
        let messages = vec![Message { role: "user".into(), content: q.to_string(), call: None, calls: Vec::new() }];
        // A local model may still be loading: a few tries over about a minute.
        for attempt in 0..(if provider == Provider::Local { 12 } else { 1 }) {
            match crate::eye::ai::chat(provider, &model, &system, &messages, &[]) {
                Ok(r) if !r.text.trim().is_empty() => return Answer { text: r.text.trim().to_string(), about, via: "model" },
                Ok(_) => break,
                Err(_) if attempt < 11 && provider == Provider::Local => std::thread::sleep(std::time::Duration::from_secs(5)),
                Err(_) => break,
            }
        }
    }
    Answer { text: laid_out(&facts), about, via: "rules" }
}

/// The facts without a model, still as a page: the first as the answer, the rest as a list.
fn laid_out(facts: &[String]) -> String {
    match facts {
        [] => String::new(),
        [one] => one.clone(),
        [first, rest @ ..] => format!("**{}**

{}", first.trim_end_matches('.'), rest.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("
")),
    }
}

/// How a model lays out an answer (the same rules as the PC's Eye, src/lib/md.tsx): the phone renders all of it.
pub const MARKDOWN_RULES: &str = "Format every answer in Markdown so it reads like a well-made page, never one run of text:
- Start with the short answer in one sentence; for anything longer split it into blocks with ## headings (### inside them).
- **Bold** the key facts and numbers, *italic* for examples and remarks, ~~strikethrough~~ for what is no longer true.
- Lists: '- ' for items without order, '1. ' for steps; nest with 2 spaces. One item per line.
- '> ' for an important warning or the conclusion.
- Tables (| a | b | with a |---| line) for comparisons, several devices or values side by side.
- `inline code` only for commands, settings, file and program names — never for numbers, percents or temperatures (those are **bold**); ``` blocks for longer text or scripts.
- --- between two big topics.
- For numbers over time or several values to compare, add a chart block: ```chart then JSON {\"type\":\"bar\" or \"line\",\"title\":\"…\",\"unit\":\"…\",\"labels\":[…],\"values\":[…]} then ```. Only with real numbers from the facts.
Keep it short: a short question gets 1-3 lines, not headings.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn understands_what_is_asked() {
        assert_eq!(about("Що зараз удома?"), vec!["now"]);
        assert_eq!(about("Що було вночі?"), vec!["past"]);
        assert_eq!(about("Коли заповниться диск, який прогноз?"), vec!["future"]);
        assert_eq!(about("Чи хтось ліз у мережу вчора?"), vec!["past", "network", "security"]);
        assert_eq!(about("Is anyone attacking the router?"), vec!["network", "security"]);
    }

    #[test]
    fn the_night_and_yesterday_are_real_windows() {
        let now = 1_000_000;
        // At 10:00: last night is 22:00 → 07:00.
        let (from, to, _, _) = window("що було вночі", now, 10 * 3600);
        assert_eq!((now - from, now - to), (12 * 3600, 3 * 3600));
        let (from, to, _, _) = window("yesterday?", now, 10 * 3600);
        assert_eq!((now - from, now - to), (34 * 3600, 10 * 3600));
    }
}
