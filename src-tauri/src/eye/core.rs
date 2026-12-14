//! The Eye's core (1.1): one place where the Eye thinks, for every way it is asked — the PC's panel, a phone
//! of the home, and the Eye on its own (jobs, reports, what the watcher wakes it for).
//!
//! It is small on purpose and grows by adding skills, not code paths:
//!
//! - **A skill** is one entry in a table (`skills.rs`): a name, what it is for (the model reads this), its
//!   words (how a question without a model finds it), its risk, and a function that returns plain JSON —
//!   usually a call to what DelphEye already measures. Nothing else needs to change to add one.
//! - **Facts** are made from that JSON by one reader (`digest`) for every skill: a small model gets lines it
//!   can repeat ("free: 41.2 GB"), never raw fields.
//! - **Thinking** (`think`): with a model, it calls skills as tools in rounds and answers in Markdown; without
//!   one, the question's words pick the skills and their facts become the answer. Either way the answer names
//!   its evidence and never goes beyond it.
//! - **Risk**: `Read` skills run at once; `Confirm` ones only make a plan the person says yes to (a card on the
//!   PC); `Admin` ones also need administrator rights. Who asks matters: a phone's role limits the skills.
//! - **Jobs**: "find the cause and tell me on the phone" — the same thinking on a thread of its own, whose
//!   answer is delivered to the person's phone as a message.

use std::sync::Mutex;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::ai::{Message, Provider, Tool};
use crate::journal::Journal;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    /// Only reads: runs at once.
    Read,
    /// Changes something: only a plan, carried out after the person's yes.
    Confirm,
    /// Changes something that needs administrator rights (the rollback and repair skills).
    #[allow(dead_code)]
    Admin,
}

/// Who is asking: the person at this PC, a phone of the home (with its role), or the Eye itself.
#[derive(Clone, Debug)]
pub enum Who {
    Pc,
    Phone { device: String, role: String },
    Auto,
}

pub struct Ctx {
    pub app: AppHandle,
    pub who: Who,
    /// Answer in Ukrainian (else English).
    pub uk: bool,
    /// The PC's panel's own actions the model may propose (their ids, arguments and meaning), one per line.
    pub actions: String,
}

impl Ctx {
    pub fn t(&self, uk: &str, en: &str) -> String {
        if self.uk { uk.to_string() } else { en.to_string() }
    }
}

pub struct Skill {
    pub name: &'static str,
    /// For the model: what it gives and when to use it.
    pub about: &'static str,
    /// Words (lower case stems, Ukrainian and English) that pick it for a question without a model.
    pub words: &'static [&'static str],
    /// JSON Schema of its arguments ("" = none).
    pub params: &'static str,
    pub risk: Risk,
    /// Roles of a phone that may use it ("" = every role; the PC and the Eye itself always may).
    pub roles: &'static [&'static str],
    pub run: fn(&Ctx, &Value) -> Result<Value, String>,
}

impl Skill {
    fn allowed(&self, who: &Who) -> bool {
        match who {
            Who::Phone { role, .. } => self.roles.is_empty() || self.roles.contains(&role.as_str()),
            _ => true,
        }
    }
    fn tool(&self) -> Tool {
        let parameters = if self.params.is_empty() { json!({ "type": "object", "properties": {} }) } else { serde_json::from_str(self.params).unwrap_or_else(|_| json!({ "type": "object", "properties": {} })) };
        Tool { name: self.name.into(), description: self.about.into(), parameters }
    }
}

pub fn skill(name: &str) -> Option<&'static Skill> {
    super::skills::ALL.iter().find(|s| s.name == name)
}

// ───────────────────────── facts from any skill's JSON ─────────────────────────

/// Bytes as people say them.
pub fn size(b: f64) -> String {
    if b >= 1_073_741_824.0 { format!("{:.1} GB", b / 1_073_741_824.0) } else if b >= 1_048_576.0 { format!("{:.0} MB", b / 1_048_576.0) } else { format!("{:.0} KB", (b / 1024.0).max(1.0)) }
}

/// Field names that hold bytes and times.
fn is_bytes(k: &str) -> bool {
    let k = k.to_lowercase();
    ["bytes", "size", "free", "total", "used", "memory", "available", "reclaimable"].iter().any(|w| k == *w || k.ends_with(w)) && !k.contains("pct") && !k.contains("percent")
}
fn is_time(k: &str) -> bool {
    let k = k.to_lowercase();
    ["modified", "created", "accessed", "changed", "lastused", "last_used", "installed", "when", "time"].contains(&k.as_str()) || k == "at" || k.ends_with("_at") || k.ends_with("at") && k.len() <= 8 && (k.starts_with("last") || k.starts_with("seen") || k.starts_with("start") || k.starts_with("end")) || k == "since" || k == "seen" || k == "start" || k == "end"
}

/// Any skill's JSON as lines a person or a small model can read: nested names joined with "›", bytes as
/// GB/MB, times as "N min/h/days ago", long lists cut to their first items.
pub fn digest(v: &Value) -> String {
    let mut out = Vec::new();
    walk(v, "", 0, &mut out);
    out.join("\n")
}

fn walk(v: &Value, path: &str, depth: usize, out: &mut Vec<String>) {
    if out.len() > 120 || depth > 6 {
        return;
    }
    let key = path.rsplit(" › ").next().unwrap_or(path);
    match v {
        Value::Null => {}
        Value::Object(m) => {
            // A row with a name reads best as "name: rest".
            let name = ["name", "title", "label", "device", "path"].iter().find_map(|k| m.get(*k).and_then(Value::as_str));
            if let (Some(name), true) = (name, depth > 0) {
                let rest: Vec<String> = m.iter().filter(|(k, v)| !["name", "title", "label", "device", "path", "id", "key", "icon"].contains(&k.as_str()) && !v.is_object() && !v.is_array() && !v.is_null()).map(|(k, v)| format!("{k} {}", scalar(k, v))).take(6).collect();
                out.push(format!("- {name}{}", if rest.is_empty() { String::new() } else { format!(": {}", rest.join(", ")) }));
                for (k, v) in m.iter().filter(|(_, v)| v.is_object() || v.is_array()) {
                    walk(v, &format!("{name} › {k}"), depth + 1, out);
                }
                return;
            }
            for (k, v) in m {
                walk(v, &if path.is_empty() { k.clone() } else { format!("{path} › {k}") }, depth + 1, out);
            }
        }
        Value::Array(a) => {
            if a.is_empty() {
                out.push(format!("{path}: none"));
                return;
            }
            if a.iter().all(|x| !x.is_object() && !x.is_array()) {
                out.push(format!("{path}: {}", a.iter().take(12).map(|x| scalar(key, x)).collect::<Vec<_>>().join(", ")));
                return;
            }
            out.push(format!("{path} ({}):", a.len()));
            for x in a.iter().take(12) {
                walk(x, path, depth + 1, out);
            }
            if a.len() > 12 {
                out.push(format!("… and {} more", a.len() - 12));
            }
        }
        _ => out.push(format!("{path}: {}", scalar(key, v))),
    }
}

fn scalar(key: &str, v: &Value) -> String {
    match v {
        Value::Bool(b) => (if *b { "yes" } else { "no" }).into(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            if is_bytes(key) && f > 4096.0 {
                size(f)
            } else if is_time(key) && f > 1_000_000_000.0 {
                ago(if f > 1e12 { f / 1000.0 } else { f })
            } else if n.is_f64() {
                format!("{:.1}", f)
            } else {
                n.to_string()
            }
        }
        Value::String(s) => s.chars().take(160).collect(),
        _ => String::new(),
    }
}

/// The common reader's lines for a person rather than a model: field names in words, times in the person's
/// language ("616 MB, modified 3 days ago" → "616 МБ, змінено 3 дні тому").
pub fn people(text: &str, uk: bool) -> String {
    if !uk {
        return text.replace("_", " ");
    }
    const WORDS: [(&str, &str); 22] = [
        ("bytes ", "розмір "), ("size ", "розмір "), ("modified ", "змінено "), ("created ", "створено "), ("accessed ", "відкривали "),
        ("free ", "вільно "), ("total ", "усього "), ("used ", "зайнято "), ("available ", "доступно "), ("count ", "кількість "),
        ("cpu ", "процесор "), ("memory ", "пам'ять "), ("version ", "версія "), ("publisher ", "видавець "), ("installed ", "встановлено "),
        ("temp ", "температура "), ("online ", "у мережі "), ("level ", "рівень "), ("kind ", "вид "), ("since ", "з "),
        ("reclaimable ", "можна звільнити "), ("at ", "коли "),
    ];
    text.lines()
        .map(|line| {
            let mut l = line.to_string();
            for (en, ua) in WORDS {
                l = l.replace(&format!(": {en}"), &format!(": {ua}")).replace(&format!(", {en}"), &format!(", {ua}"));
            }
            l.replace(" GB", " ГБ").replace(" MB", " МБ").replace(" KB", " КБ").replace(" min ago", " хв тому").replace(" h ago", " год тому").replace(" days ago", " дн. тому")
                .replace(": yes", ": так").replace(": no", ": ні").replace(", yes", ", так").replace(", no", ", ні").replace(": none", ": немає").replace("… and ", "… і ще ").replace(" more", "")
                .replace("in the future", "щойно")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn ago(unix: f64) -> String {
    let d = crate::timeline::now() as f64 - unix;
    if d < 0.0 {
        "in the future".into()
    } else if d < 3600.0 {
        format!("{} min ago", (d / 60.0).round().max(1.0))
    } else if d < 86_400.0 {
        format!("{} h ago", (d / 3600.0).round())
    } else {
        format!("{} days ago", (d / 86_400.0).round())
    }
}

// ───────────────────────── thinking ─────────────────────────

/// What the Eye is doing, step by step: the PC's panel shows it as it happens.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Step {
    /// It is looking at something (a skill's name).
    Looking { skill: String },
    /// A plan the person is asked to confirm (a card on the PC).
    Plan { skill: String, card: Value },
    /// The answer, Markdown.
    Answer { text: String, evidence: Vec<String>, via: String },
}

/// The model chosen in the Eye's settings, if any (the same for the PC, the phones and the Eye itself).
pub fn brain(app: &AppHandle) -> Option<(Provider, String)> {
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

fn system(ctx: &Ctx, extra: &str) -> String {
    let who = match &ctx.who {
        Who::Pc => "the person sitting at this PC".to_string(),
        Who::Phone { device, role } => format!("a phone of the home ({device}, role: {role}); it is not at the PC, so never ask it to click anything here"),
        Who::Auto => "nobody right now: you work on your own, and your answer is delivered later as a message".to_string(),
    };
    format!(
        "You are the Eye of DelphEye, the guardian of this PC and its home. You are talking to {who}. Answer in {}.\n\
         Use your tools to look before answering; answer ONLY from what they returned, never invent numbers, programs, devices or events. \
         When something is not known, say exactly what is missing. When asked why something happened, keep looking (several tools, the time machine) until the cause is backed by evidence, and name the evidence; say 'probably' only when the evidence does not settle it, and then say what would.\n\
         Changing anything goes only through a propose_ tool: the person confirms it; never claim you did something you only proposed.\n\
         Be calm and exact; do not turn ordinary things into alarms.\n\n{}\n{extra}",
        if ctx.uk { "Ukrainian" } else { "English" },
        crate::home::eye::MARKDOWN_RULES
    )
}

/// One question, thought through. `history` is the talk so far (the PC's panel keeps it).
pub fn think(ctx: &Ctx, question: &str, history: &[Message], on: &dyn Fn(&Step)) -> Step {
    if let Some((provider, model)) = brain(&ctx.app) {
        if provider == Provider::Local {
            let _ = super::local::start(&ctx.app);
        }
        match with_model(ctx, provider, &model, question, history, on) {
            Ok(step) => return step,
            Err(e) => crate::errlog::write("eye", &format!("the model failed ({e}); answering from facts")),
        }
    }
    let step = by_words(ctx, question, on);
    on(&step);
    step
}

fn with_model(ctx: &Ctx, provider: Provider, model: &str, question: &str, history: &[Message], on: &dyn Fn(&Step)) -> Result<Step, String> {
    let tools: Vec<Tool> = super::skills::ALL.iter().filter(|s| s.allowed(&ctx.who)).map(Skill::tool).collect();
    let mut talk: Vec<Message> = history.iter().rev().take(12).rev().cloned().collect();
    talk.push(Message { role: "user".into(), content: question.into(), call: None, calls: Vec::new() });
    let mut evidence = Vec::new();
    let sys = system(ctx, &if ctx.actions.is_empty() { String::new() } else { format!("Actions for propose_action (id: arguments — what it does):\n{}", ctx.actions) });
    for _round in 0..8 {
        // A local model may still be loading: a few tries over about a minute.
        let mut reply = super::ai::chat(provider, model, &sys, &talk, &tools);
        for _ in 0..(if provider == Provider::Local { 11 } else { 0 }) {
            match &reply {
                Err(e) if !e.contains("nokey") => {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    reply = super::ai::chat(provider, model, &sys, &talk, &tools);
                }
                _ => break,
            }
        }
        let reply = reply?;
        talk.push(Message { role: "assistant".into(), content: reply.text.clone(), call: None, calls: reply.calls.clone() });
        if reply.calls.is_empty() {
            let step = Step::Answer { text: reply.text.trim().to_string(), evidence, via: "model".into() };
            on(&step);
            return Ok(step);
        }
        for c in &reply.calls {
            let result = match skill(&c.name).filter(|s| s.allowed(&ctx.who)) {
                None => "This tool is not available here.".to_string(),
                Some(s) => {
                    on(&Step::Looking { skill: s.name.into() });
                    match (s.run)(ctx, &c.args) {
                        Ok(v) if s.risk != Risk::Read => {
                            on(&Step::Plan { skill: s.name.into(), card: v });
                            "Shown to the person as a plan; it happens only after they confirm. Say so.".into()
                        }
                        Ok(v) => {
                            for card in v.get("plans").and_then(Value::as_array).into_iter().flatten() {
                                on(&Step::Plan { skill: card["skill"].as_str().unwrap_or(s.name).to_string(), card: card.clone() });
                            }
                            evidence.push(s.name.to_string());
                            let d = digest(&v);
                            if d.is_empty() { "nothing".into() } else { d }
                        }
                        Err(e) => format!("failed: {e}. Tell the person plainly."),
                    }
                }
            };
            talk.push(Message { role: "tool".into(), content: result, call: Some(c.id.clone()), calls: Vec::new() });
        }
    }
    Err("rounds".into())
}

/// Without a model, which skill a question goes to: an action asked for in so many words (its plan), else the
/// read-only skills its words match best (up to three). Every phone role sees only its own.
pub fn route(question: &str, who: &Who) -> (Option<&'static Skill>, Vec<&'static Skill>) {
    // Paths and file names in the question are not words of it ("delpheye-held\report.txt").
    let q: String = question.to_lowercase().split_whitespace().filter(|w| !w.contains(":\\") && !w.contains('\\') && !w.contains('/')).collect::<Vec<_>>().join(" ");
    // Longer, more telling words weigh more than short generic ones.
    let score = |s: &Skill| s.words.iter().filter(|w| q.contains(*w)).map(|w| w.chars().count()).sum::<usize>();
    let free = |s: &&Skill| s.allowed(who) && !s.params.contains("\"required\"");
    let mut reads: Vec<(usize, &'static Skill)> = super::skills::ALL.iter().filter(|s| s.risk == Risk::Read).filter(free).map(|s| (score(s), s)).filter(|(n, _)| *n > 0).collect();
    reads.sort_by(|a, b| b.0.cmp(&a.0));
    let action = super::skills::ALL.iter().filter(|s| s.risk != Risk::Read).filter(free).map(|s| (score(s), s)).filter(|(n, _)| *n > 0).max_by_key(|(n, _)| *n);
    let action = action.filter(|(n, _)| reads.first().is_none_or(|(m, _)| n >= m)).map(|(_, s)| s);
    // Only what the question is clearly about: others close to the best match, not every passing word.
    let best = reads.first().map(|(n, _)| *n).unwrap_or(0);
    (action, reads.into_iter().take(3).filter(|(n, _)| *n * 10 >= best * 7).map(|(_, s)| s).collect())
}

/// Without a model: the question's words pick the skills (read-only ones), and their facts are the answer.
fn by_words(ctx: &Ctx, question: &str, on: &dyn Fn(&Step)) -> Step {
    let q = question.to_lowercase();
    let (action, mut reads) = route(question, &ctx.who);
    // An action asked for in so many words ("turn on crash dumps", "put my files back"): its plan, to confirm.
    if let Some(s) = action {
        return match (s.run)(ctx, &json!({ "q": question })) {
            Ok(card) => {
                on(&Step::Plan { skill: s.name.into(), card });
                Step::Answer { text: ctx.t("Ось що я зроблю — підтвердь у картці вище.", "Here is what I will do — confirm it in the card above."), evidence: vec![s.name.into()], via: "rules".into() }
            }
            Err(e) => Step::Answer { text: if e == "needs-admin" { ctx.t("Для цього потрібні права адміністратора.", "This needs administrator rights.") } else { e }, evidence: vec![], via: "rules".into() },
        };
    }
    // The question is clearly about something this phone's role may not see: say so, not something else.
    if let Who::Phone { .. } = &ctx.who {
        let pc = route(question, &Who::Pc);
        let top = pc.0.or(pc.1.first().copied());
        if top.is_some_and(|t| !t.allowed(&ctx.who)) {
            return Step::Answer { text: ctx.t("Це може переглядати лише адміністратор дому. Попроси його — або спитай про інше: що зараз удома, хто в мережі, чи все гаразд.", "Only the home's admin can look at this. Ask them — or ask about something else: how the home is now, who is on the network, whether all is well."), evidence: vec![], via: "rules".into() };
        }
    }
    if reads.is_empty() {
        // Nothing matched: what is going on now is the most useful answer.
        reads = super::skills::ALL.iter().filter(|s| s.name == "now" && s.allowed(&ctx.who)).collect();
    }
    let mut parts = Vec::new();
    let mut evidence = Vec::new();
    for s in reads {
        on(&Step::Looking { skill: s.name.into() });
        // The question goes along: a skill without a model reads what was asked from it.
        let first = parts.is_empty() && evidence.is_empty();
        let got = (s.run)(ctx, &json!({ "q": question }));
        // The best-matching skill could not answer: its own words say why (a missing drive, nothing selected).
        if let (Err(e), true) = (&got, first) {
            parts.push(format!("### {}\n{e}", title(ctx, s.name)));
            evidence.push(s.name.to_string());
            continue;
        }
        if let Ok(v) = got {
            // A skill may give its whole answer laid out ("md"), or a short one ("say") above its facts.
            // A read skill may also offer plans to confirm right away (e.g. "close this program").
            for card in v.get("plans").and_then(Value::as_array).into_iter().flatten() {
                on(&Step::Plan { skill: card["skill"].as_str().unwrap_or(s.name).to_string(), card: card.clone() });
            }
            if let Some(md) = v.get("md").and_then(Value::as_str) {
                parts.push(format!("### {}\n{md}", title(ctx, s.name)));
                evidence.push(s.name.to_string());
                continue;
            }
            let say = v.get("say").and_then(Value::as_str).map(str::to_string);
            let body = v.get("facts").cloned().unwrap_or(v.clone());
            // Nothing there (no game played yet, no alerts): not worth a heading of its own.
            let empty = match &body {
                Value::Null => true,
                Value::Array(a) => a.is_empty(),
                Value::Object(o) => o.is_empty(),
                _ => false,
            };
            if empty && say.is_none() {
                continue;
            }
            // A list of sentences reads as a list; anything else through the common reader.
            let facts = match body.as_array() {
                Some(a) if a.iter().all(Value::is_string) => a.iter().filter_map(Value::as_str).map(|x| format!("- {x}")).collect::<Vec<_>>().join("\n"),
                _ => people(&digest(&body), ctx.uk),
            };
            parts.push(format!("### {}\n{}{}", title(ctx, s.name), say.map(|x| format!("**{x}**\n\n")).unwrap_or_default(), facts.lines().take(14).map(|l| if l.starts_with("- ") { l.to_string() } else { format!("- {l}") }).collect::<Vec<_>>().join("\n")));
            evidence.push(s.name.to_string());
        }
    }
    let mut text = if !parts.is_empty() {
        parts.join("\n\n")
    } else if matches!(ctx.who, Who::Phone { .. }) && !route(question, &Who::Pc).1.is_empty() {
        // The question is clear, but not for this phone's role.
        ctx.t("Це може переглядати лише адміністратор дому. Попроси його — або спитай про інше: що зараз удома, хто в мережі, чи все гаразд.", "Only the home's admin can look at this. Ask them — or ask about something else: how the home is now, who is on the network, whether all is well.")
    } else if evidence.is_empty() {
        ctx.t("Не вийшло нічого подивитись — спробуй інакше сформулювати.", "Could not look at anything — try asking another way.")
    } else {
        ctx.t("Подивився — тут поки нічого немає.", "I looked — there is nothing there yet.")
    };
    // "…and tell me on the phone": the answer itself goes to the person's phone.
    let to_phone = ["на телефон", "на мій телефон", "повідом мені", "to my phone", "on my phone", "text me"].iter().any(|w| q.contains(w));
    if to_phone && !parts.is_empty() && !matches!(ctx.who, Who::Phone { .. }) {
        on(&Step::Looking { skill: "send_to_phone".into() });
        let sent = crate::companion::send_to_phone(&ctx.app, "", &format!("{}\n\n{text}", ctx.t("**Око** — те, що ти просив знайти:", "**The Eye** — what you asked me to find:")));
        text += &match sent {
            Ok(()) => ctx.t("\n\n*Надіслав це на твій телефон.*", "\n\n*Sent this to your phone.*"),
            Err(e) if e.contains("no-phone") => ctx.t("\n\n*Не знаю, котрий телефон твій: познач його на сторінці «Телефон» («це мій»).*", "\n\n*I do not know which phone is yours: mark it on the Phone page (“this is mine”).*"),
            Err(e) => ctx.t(&format!("\n\n*Не вдалося надіслати на телефон: {e}.*"), &format!("\n\n*Could not send to the phone: {e}.*")),
        };
        evidence.push("send_to_phone".into());
    }
    Step::Answer { text, evidence, via: "rules".into() }
}

/// A skill's name for people.
pub fn title(ctx: &Ctx, name: &str) -> String {
    super::skills::TITLES.iter().find(|(n, _, _)| *n == name).map(|(_, uk, en)| if ctx.uk { uk.to_string() } else { en.to_string() }).unwrap_or_else(|| name.to_string())
}

// ───────────────────────── jobs: the Eye on its own ─────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub goal: String,
    /// A phone of the home to tell ("" = nobody: the answer stays in the Eye's history).
    pub deliver: String,
    pub state: String,
    pub answer: String,
    pub at: i64,
}

static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());

/// Starts a job: the Eye thinks about `goal` on its own and, when done, tells `deliver` (a phone's name).
pub fn start_job(app: &AppHandle, goal: &str, deliver: &str, uk: bool) -> u64 {
    let id = crate::timeline::now() as u64 * 1000 + (JOBS.lock().unwrap().len() as u64 % 1000);
    JOBS.lock().unwrap().push(Job { id, goal: goal.into(), deliver: deliver.into(), state: "running".into(), answer: String::new(), at: crate::timeline::now() });
    let (app, goal, deliver) = (app.clone(), goal.to_string(), deliver.to_string());
    std::thread::spawn(move || {
        let ctx = Ctx { app: app.clone(), who: Who::Auto, uk, actions: String::new() };
        let step = think(&ctx, &goal, &[], &|_| {});
        let text = match step {
            Step::Answer { text, .. } => text,
            _ => String::new(),
        };
        let delivered = !deliver.is_empty() && crate::companion::send_to_phone(&app, &deliver, &format!("{}\n\n{}", ctx.t("**Око:** ", "**The Eye:** ") + &goal, text)).is_ok();
        if let Some(j) = JOBS.lock().unwrap().iter_mut().find(|j| j.id == id) {
            j.state = if deliver.is_empty() || delivered { "done".into() } else { "undelivered".into() };
            j.answer = text.clone();
        }
        let _ = app.emit("eye-job", id);
        let _ = app.state::<Journal>().add("eye", 0, 1, 0, &json!({ "action": "job", "goal": goal, "deliver": deliver, "delivered": delivered }));
    });
    id
}

pub fn jobs() -> Vec<Job> {
    JOBS.lock().unwrap().iter().rev().take(20).cloned().collect()
}

// ───────────────────────── commands ─────────────────────────

/// The PC's panel asks: steps come as "eye-step" events, the answer is returned too.
#[tauri::command]
pub async fn eye_think(app: AppHandle, question: String, history: Vec<Message>, uk: bool, actions: Option<String>) -> Result<Step, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = Ctx { app: app.clone(), who: Who::Pc, uk, actions: actions.unwrap_or_default() };
        let emit = |s: &Step| {
            let _ = app.emit("eye-step", s);
        };
        think(&ctx, &question, &history, &emit)
    })
    .await
    .map_err(|e| e.to_string())
}

/// One read-only skill run directly (a page's button, Explorer's menu): its JSON, with "md" and "plans".
#[tauri::command]
pub async fn eye_skill(app: AppHandle, name: String, args: Value, uk: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = skill(&name).filter(|s| s.risk == Risk::Read).ok_or("unknown")?;
        (s.run)(&Ctx { app, who: Who::Pc, uk, actions: String::new() }, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The person said yes to a plan the core made: it is carried out (and journaled).
#[tauri::command]
pub async fn eye_do(app: AppHandle, skill: String, args: Value, uk: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || super::doctor::apply(&Ctx { app, who: Who::Pc, uk, actions: String::new() }, &skill, &args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn eye_job(app: AppHandle, goal: String, deliver: String, uk: bool) -> u64 {
    start_job(&app, &goal, &deliver, uk)
}

#[tauri::command]
pub fn eye_jobs() -> Vec<Job> {
    jobs()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn any_json_reads_as_lines() {
        let v = json!({ "drives": [{ "name": "C:", "free": 44_291_000_000u64, "total": 512_000_000_000u64 }], "cpu": 14, "hot": false });
        let d = digest(&v);
        assert!(d.contains("- C:: free 41.2 GB, total 476.8 GB") || d.contains("- C:: total 476.8 GB, free 41.2 GB"), "{d}");
        assert!(d.contains("cpu: 14") && d.contains("hot: no"), "{d}");
    }

    #[test]
    fn people_read_fields_in_words() {
        let v = json!({ "files": [{ "path": "C:\\a.avi", "bytes": 646_000_000u64, "modified": crate::timeline::now() - 3 * 86_400 }] });
        let p = people(&digest(&v), true);
        assert!(p.contains("розмір 616 МБ") && p.contains("змінено 3 дн. тому"), "{p}");
        assert!(!p.contains("bytes") && !p.contains("modified"), "{p}");
    }

    #[test]
    fn ready_questions_find_their_skills() {
        let pc = Who::Pc;
        let first = |q: &str| {
            let (a, r) = route(q, &pc);
            a.map(|s| s.name).or(r.first().map(|s| s.name)).unwrap_or("-")
        };
        for (q, want) in [
            ("Що вмикається разом з Windows?", "startup"),
            ("Які програми варто оновити?", "updates"),
            ("Що зараз удома?", "home"),
            ("Хто в мережі?", "home"),
            ("Чи все гаразд з роутером?", "home"),
            ("Що з телефонами дому?", "home"),
            ("Чи безпечний мій ПК?", "protection"),
            ("Хто вмикав камеру чи мікрофон?", "privacy"),
            ("Чи є вразливі драйвери?", "drivers"),
            ("Чи безпечні розширення браузера?", "extensions"),
            ("Поверни файли після шифрувальника", "rollback"),
            ("Чому стрибає FPS?", "fps"),
            ("Чому вилітає програма?", "why"),
            ("Чому зависала програма?", "why"),
            ("Чому ПК вимкнувся сам?", "why"),
            ("Був синій екран?", "why"),
            ("Що було, поки мене не було?", "report"),
            ("Що ти змінював?", "journal"),
            ("Чому довго вмикається Windows?", "boot"),
            ("Чи все гаразд з DelphEye?", "doctor"),
            ("Що видалити, щоб звільнити місце?", "space"),
            ("Увімкни збереження дампів збоїв", "enable_dumps"),
            ("Why does FPS jump?", "fps"),
            ("Хто тримає флешку E?", "who_holds"),
            ("Чому не видаляється папка? Пише, що використовується", "who_holds"),
            ("I cannot eject my USB, it is in use", "who_holds"),
            ("Is my PC safe?", "protection"),
        ] {
            assert_eq!(first(q), want, "{q}");
        }
        // A child's phone does not reach the PC's processes or the drivers.
        let child = Who::Phone { device: "x".into(), role: "child".into() };
        assert!(route("Чи є вразливі драйвери?", &child).1.iter().all(|s| s.name != "drivers"));
    }

    #[test]
    fn every_skill_is_whole() {
        for s in super::super::skills::ALL {
            assert!(!s.about.is_empty() && !s.words.is_empty(), "{}", s.name);
            assert!(s.params.is_empty() || serde_json::from_str::<Value>(s.params).is_ok(), "{}", s.name);
            assert!(super::super::skills::TITLES.iter().any(|(n, _, _)| *n == s.name), "no title: {}", s.name);
        }
    }
}
