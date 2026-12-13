//! Exact causes (1.1): what Windows itself recorded, read to the end, so the Eye can say *what* broke instead
//! of "maybe". Every verdict carries its evidence and how sure it is:
//!
//! - **exact** — a record names the culprit (the module a program died in, the stop code of a blue screen, a
//!   disk that stopped answering);
//! - **likely** — the records point one way but do not name it, and `missing` says what would settle it;
//! - **unknown** — nothing recorded; `missing` says why (no dump kept, the log was cleared…).
//!
//! Sources, all readable without administrator rights: the Application log (Application Error 1000, Application
//! Hang 1002), the System log (Kernel-Power 41/42/107, BugCheck 1001, EventLog 6008, disk 129/153, Power-
//! Troubleshooter 1) and the time machine's record of what changed (drivers and programs) before.

use std::os::windows::process::CommandExt;
use std::process::Command;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

/// One record of a Windows log.
#[derive(Clone, Debug, Default)]
pub struct Record {
    pub at: i64,
    pub provider: String,
    pub id: u32,
    /// Named fields by name; unnamed ones in order with an empty name.
    pub data: Vec<(String, String)>,
}

impl Record {
    fn get(&self, name: &str) -> Option<&str> {
        self.data.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
    /// The n-th field (unnamed records).
    fn nth(&self, n: usize) -> &str {
        self.data.get(n).map(|(_, v)| v.as_str()).unwrap_or_default()
    }
}

/// Seconds since 1970 from "2026-12-12T12:35:41.1234567Z".
fn unix(s: &str) -> Option<i64> {
    let d = s.get(0..19)?;
    let p = |a: usize, b: usize| d.get(a..b)?.parse::<i64>().ok();
    let (y, m, dd, h, mi, se) = (p(0, 4)?, p(5, 7)?, p(8, 10)?, p(11, 13)?, p(14, 16)?, p(17, 19)?);
    // Days from civil (Howard Hinnant).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400 + h * 3600 + mi * 60 + se)
}

/// Seconds since 1970 from an ISO time (for other modules).
pub fn unix_pub(s: &str) -> Option<i64> {
    unix(s)
}

/// The records `wevtutil` prints as XML.
pub fn parse(xml: &str) -> Vec<Record> {
    let wrapped = format!("<Events>{xml}</Events>");
    let Ok(doc) = roxmltree::Document::parse(&wrapped) else { return Vec::new() };
    let mut out = Vec::new();
    for e in doc.root_element().children().filter(|n| n.has_tag_name("Event")) {
        let Some(sys) = e.children().find(|n| n.has_tag_name("System")) else { continue };
        let f = |name: &str| sys.children().find(|n| n.has_tag_name(name));
        let mut r = Record {
            provider: f("Provider").and_then(|n| n.attribute("Name")).unwrap_or_default().to_string(),
            id: f("EventID").and_then(|n| n.text()).and_then(|t| t.trim().parse().ok()).unwrap_or(0),
            at: f("TimeCreated").and_then(|n| n.attribute("SystemTime")).and_then(unix).unwrap_or(0),
            data: Vec::new(),
        };
        for block in e.children().filter(|n| n.has_tag_name("EventData") || n.has_tag_name("UserData")) {
            for d in block.descendants().filter(|n| n.is_element() && (n.has_tag_name("Data") || n.parent().is_some_and(|p| p.parent() == Some(block)))) {
                if d.children().any(|c| c.is_element()) {
                    continue;
                }
                let name = d.attribute("Name").map(str::to_string).unwrap_or_else(|| if d.has_tag_name("Data") { String::new() } else { d.tag_name().name().to_string() });
                r.data.push((name, d.text().unwrap_or_default().trim().to_string()));
            }
        }
        out.push(r);
    }
    out
}

/// Records of a log by an XPath filter, newest first, at most `max`.
pub fn query(log: &str, filter: &str, max: u32) -> Vec<Record> {
    let windows = crate::system::Dirs::real().map(|d| d.windows).unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    let out = Command::new(windows.join("System32").join("wevtutil.exe"))
        .args(["qe", log, &format!("/q:{filter}"), "/f:xml", "/rd:true", &format!("/c:{max}")])
        .creation_flags(0x0800_0000)
        .output();
    out.ok().map(|o| parse(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

fn within(days: i64) -> String {
    format!("TimeCreated[timediff(@SystemTime) <= {}]", days.max(1) * 86_400_000)
}

// ───────────────────────── programs that crash ─────────────────────────

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Crash {
    pub at: i64,
    pub app: String,
    pub app_version: String,
    pub module: String,
    pub module_version: String,
    pub code: String,
}

/// Application Error (1000): app, version, …, faulting module, its version, …, exception code.
pub fn crash_of(r: &Record) -> Option<Crash> {
    if r.provider != "Application Error" || r.id != 1000 {
        return None;
    }
    let pick = |named: &str, n: usize| r.get(named).map(str::to_string).unwrap_or_else(|| r.nth(n).to_string());
    Some(Crash { at: r.at, app: pick("AppName", 0), app_version: pick("AppVersion", 1), module: pick("ModuleName", 3), module_version: pick("ModuleVersion", 4), code: pick("ExceptionCode", 6).trim_start_matches("0x").to_lowercase() })
}

/// What an exception code means, in plain words.
pub fn code_words(code: &str, uk: bool) -> &'static str {
    let c = code.trim_start_matches("0x").to_lowercase();
    match (c.as_str(), uk) {
        ("c0000005", true) => "звернення до чужої пам'яті",
        ("c0000005", false) => "access to memory it does not own",
        ("c0000409", true) => "програма сама зупинилась, помітивши пошкоджені дані",
        ("c0000409", false) => "the program stopped itself on finding corrupted data",
        ("c0000374", true) => "пошкоджена пам'ять програми",
        ("c0000374", false) => "the program's memory got corrupted",
        ("e0434352", true) => "необроблена помилка .NET у самій програмі",
        ("e0434352", false) => "an unhandled .NET error inside the program",
        ("c00000fd", true) => "переповнення стеку (нескінченний виклик)",
        ("c00000fd", false) => "a stack overflow (endless recursion)",
        ("80000003", true) => "програма зупинилась на власній перевірці",
        ("80000003", false) => "the program stopped at its own check",
        ("c0000142", true) => "програма не змогла запуститись (бібліотека не завантажилась)",
        ("c0000142", false) => "the program could not start (a library failed to load)",
        ("c06d007e", true) => "не знайдено потрібну бібліотеку",
        ("c06d007e", false) => "a needed library was not found",
        (_, true) => "збій",
        (_, false) => "a crash",
    }
}

/// Who a module belongs to: the program itself, a graphics driver, an overlay or hook, Windows, or another.
pub fn module_kind(app: &str, module: &str) -> &'static str {
    let m = module.to_lowercase();
    let a = app.to_lowercase();
    let stem = |s: &str| s.trim_end_matches(".exe").trim_end_matches(".dll").to_string();
    if stem(&m) == stem(&a) || m == "unknown" || m.is_empty() {
        return "self";
    }
    if ["igd", "igxe", "igc", "ig9", "ig7", "ig11", "nvwgf", "nvoglv", "nvd3dum", "nvcuda", "nvlddmkm", "atio", "atig", "amdxx", "amdvlk", "aticfx", "atiumd", "nvapi", "intelocl"].iter().any(|p| m.starts_with(p)) {
        return "graphics";
    }
    if ["gameoverlayrenderer", "discordhook", "discord_overlay", "rtsshooks", "rivatuner", "nvspcap", "obs-vulkan", "graphics-hook", "mediacapture", "reshade", "dxgi.dll_reshade", "bdcam", "fraps", "overlay"].iter().any(|p| m.contains(p)) {
        return "overlay";
    }
    if ["ntdll.dll", "kernelbase.dll", "kernel32.dll", "ucrtbase.dll", "msvcrt.dll", "vcruntime140.dll", "msvcp140.dll", "combase.dll", "user32.dll", "win32u.dll", "coreclr.dll", "clr.dll", "kernel.appcore.dll", "d3d11.dll", "d3d12.dll", "dxgi.dll", "d3d12core.dll", "windows.ui.xaml.dll"].contains(&m.as_str()) {
        return "windows";
    }
    "other"
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    /// The cause in one sentence.
    pub cause: String,
    /// "exact", "likely" or "unknown".
    pub certainty: &'static str,
    /// What would settle it, when not exact.
    pub missing: Option<String>,
    /// What to do.
    pub advice: Vec<String>,
    /// The records behind it, readable.
    pub evidence: Vec<String>,
}

/// "23 год тому" / "23 h ago".
fn when(at: i64, uk: bool) -> String {
    let d = (crate::timeline::now() - at).max(0);
    match (d, uk) {
        (d, true) if d < 3600 => format!("{} хв тому", (d / 60).max(1)),
        (d, false) if d < 3600 => format!("{} min ago", (d / 60).max(1)),
        (d, true) if d < 86_400 => format!("{} год тому", d / 3600),
        (d, false) if d < 86_400 => format!("{} h ago", d / 3600),
        (d, true) => format!("{} дн тому", d / 86_400),
        (d, false) => format!("{} days ago", d / 86_400),
    }
}

/// Why a program (or, empty `name`, the latest crashing one) crashes: its crashes of the last `days`, the
/// module named in them, and what changed before the first one.
pub fn why_crash(app: &AppHandle, name: &str, days: i64, uk: bool) -> Option<(Vec<Crash>, Verdict)> {
    let all: Vec<Crash> = query("Application", &format!("*[System[Provider[@Name='Application Error'] and {}]]", within(days)), 200).iter().filter_map(crash_of).collect();
    let n = name.to_lowercase().replace(".exe", "");
    let target = if n.is_empty() { all.first()?.app.clone() } else { all.iter().find(|c| c.app.to_lowercase().contains(&n))?.app.clone() };
    let mine: Vec<Crash> = all.into_iter().filter(|c| c.app == target).collect();
    let changes = changes_before(app, mine.last().map(|c| c.at).unwrap_or(0));
    Some((mine.clone(), verdict(&mine, &changes, uk)))
}

/// The verdict from a program's crashes (newest first) and what changed shortly before the first.
pub fn verdict(crashes: &[Crash], changes: &[String], uk: bool) -> Verdict {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let Some(last) = crashes.first() else {
        return Verdict { cause: t("Збоїв не записано.", "No crashes recorded."), certainty: "unknown", missing: Some(t("Windows не записав жодного збою цієї програми.", "Windows recorded no crash of this program.")), advice: vec![], evidence: vec![] };
    };
    // The module most crashes died in.
    let mut counts: Vec<(String, usize)> = Vec::new();
    for c in crashes {
        match counts.iter_mut().find(|(m, _)| m.eq_ignore_ascii_case(&c.module)) {
            Some(x) => x.1 += 1,
            None => counts.push((c.module.clone(), 1)),
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1));
    let (module, times) = counts[0].clone();
    let same = times == crashes.len();
    let kind = module_kind(&last.app, &module);
    let version = crashes.iter().find(|c| c.module.eq_ignore_ascii_case(&module)).map(|c| c.module_version.clone()).unwrap_or_default();
    let code = &crashes.iter().find(|c| c.module.eq_ignore_ascii_case(&module)).unwrap_or(last).code;
    let what = code_words(code, uk);
    let app = last.app.trim_end_matches(".exe");
    let (cause, certainty, missing, advice) = match kind {
        "graphics" => (
            t(&format!("{app} падає в драйвері відеокарти ({module}, версія {version}): {what}."), &format!("{app} crashes inside the graphics driver ({module}, version {version}): {what}.")),
            "exact",
            None,
            vec![t("Онови драйвер відеокарти з сайту виробника; якщо збої почались після оновлення — поверни попередню версію.", "Update the graphics driver from the maker's site; if the crashes began after an update, roll back to the previous version.")],
        ),
        "overlay" => (
            t(&format!("{app} падає в накладці іншої програми ({module}): {what}."), &format!("{app} crashes inside another program's overlay ({module}): {what}.")),
            "exact",
            None,
            vec![t("Вимкни накладку (Discord, Steam, RivaTuner, запис екрана) для цієї програми.", "Turn the overlay (Discord, Steam, RivaTuner, screen capture) off for this program.")],
        ),
        "self" => (
            t(&format!("Помилка всередині самої {app}: {what}."), &format!("An error inside {app} itself: {what}.")),
            "exact",
            None,
            vec![t("Онови програму; якщо не допоможе — перевстанови її або напиши її розробникам (код збою нижче).", "Update the program; if that does not help, reinstall it or tell its makers (the crash code is below).")],
        ),
        "windows" if code == "e0434352" => (
            t(&format!("Помилка всередині самої {app}: {what} (Windows лише передав її далі)."), &format!("An error inside {app} itself: {what} (Windows only passed it on).")),
            "exact",
            None,
            vec![t("Онови або перевстанови програму; збій у її власному коді, не в Windows.", "Update or reinstall the program; the fault is in its own code, not in Windows.")],
        ),
        "windows" => (
            t(&format!("{app} падає в системній бібліотеці {module}: {what}. Сама бібліотека Windows рідко винна — вона лише місце, де помилка проявилась."), &format!("{app} crashes in the Windows library {module}: {what}. That library is rarely at fault — it is only where the error showed.")),
            "likely",
            Some(t("Точно скаже лише дамп пам'яті програми: увімкни збереження дампів у DelphEye (потрібні права адміністратора) і дочекайся наступного збою.", "Only the program's memory dump can tell: turn on dump saving in DelphEye (needs administrator rights) and wait for the next crash.")),
            vec![t("Онови програму і Windows; перевір, чи збій лишається.", "Update the program and Windows; see whether the crash remains.")],
        ),
        _ => (
            t(&format!("{app} падає в стороннім модулі {module} (версія {version}): {what}."), &format!("{app} crashes in a third-party module {module} (version {version}): {what}.")),
            "exact",
            None,
            vec![t(&format!("Знайди, якій програмі належить {module} (антивірус, плагін, драйвер пристрою), і онови або вимкни її."), &format!("Find which program {module} belongs to (an antivirus, a plug-in, a device driver) and update or switch it off."))],
        ),
    };
    let mut evidence: Vec<String> = crashes.iter().take(6).map(|c| format!("{} — {} {} → {} {} (0x{})", when(c.at, uk), c.app, c.app_version, c.module, c.module_version, c.code)).collect();
    if crashes.len() > 6 {
        evidence.push(t(&format!("…і ще {} таких самих", crashes.len() - 6), &format!("…and {} more like these", crashes.len() - 6)));
    }
    if !same {
        evidence.push(t(&format!("У {times} з {} збоїв — той самий модуль {module}.", crashes.len()), &format!("{times} of {} crashes are in the same module {module}.", crashes.len())));
    }
    for c in changes.iter().take(4) {
        evidence.push(t(&format!("Перед першим збоєм змінилось: {c}"), &format!("Changed before the first crash: {c}")));
    }
    // Only one record and not the program's own module: say how sure that can be.
    let certainty = if crashes.len() == 1 && certainty == "exact" && kind != "self" { "exact" } else { certainty };
    Verdict { cause, certainty, missing, advice, evidence }
}

/// Drivers and programs the time machine saw change in the 3 days before `at`.
fn changes_before(app: &AppHandle, at: i64) -> Vec<String> {
    if at == 0 {
        return Vec::new();
    }
    let line = app.state::<crate::timeline::Timeline>();
    line.events_between(at - 3 * 86_400, at)
        .into_iter()
        .filter(|e| matches!(e.kind.as_str(), "driver" | "program" | "update" | "windows"))
        .map(|e| format!("{} {} ({}{})", e.kind, e.name, e.action, e.now.map(|v| format!(" → {v}")).unwrap_or_default()))
        .collect()
}

// ───────────────────────── hangs, shutdowns, blue screens ─────────────────────────

/// Why the PC went off without saying goodbye, and blue screens, over `days`.
pub fn why_off(days: i64, uk: bool) -> Vec<Verdict> {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let recs = query("System", &format!("*[System[(EventID=41 or EventID=1001 or EventID=6008 or EventID=129 or EventID=153) and {}]]", within(days)), 120);
    let mut out = Vec::new();
    for r in recs.iter().filter(|r| r.provider == "Microsoft-Windows-Kernel-Power" && r.id == 41) {
        let code = r.get("BugcheckCode").and_then(|c| c.parse::<u64>().ok()).unwrap_or(0);
        let button = r.get("PowerButtonTimestamp").is_some_and(|v| v != "0");
        let bug = recs.iter().find(|b| b.id == 1001 && b.provider.contains("WER-SystemErrorReporting") && (b.at - r.at).abs() < 900);
        let disk = recs.iter().filter(|d| (d.id == 129 || d.id == 153) && d.at <= r.at && r.at - d.at < 3600).count();
        let evidence = vec![format!("{} — Kernel-Power 41{}", when(r.at, uk), if code != 0 { format!(", stop code 0x{code:X}") } else { String::new() })];
        let v = if code != 0 || bug.is_some() {
            let stop = if code != 0 { format!("0x{code:X}") } else { bug.map(|b| b.nth(0).to_string()).unwrap_or_default() };
            Verdict {
                cause: t(&format!("Синій екран, код {stop}: {}.", stop_words(code, true)), &format!("A blue screen, code {stop}: {}.", stop_words(code, false))),
                certainty: "exact",
                missing: Some(t("Який саме драйвер — покаже файл дампу (C:\\Windows\\Minidump); увімкни його збереження в DelphEye.", "Which driver exactly — the dump file (C:\\Windows\\Minidump) shows it; turn dump saving on in DelphEye.")),
                advice: vec![t("Онови драйвери, що змінювались перед цим (див. машину часу), і BIOS.", "Update the drivers that changed before it (see the time machine) and the BIOS.")],
                evidence,
            }
        } else if button {
            Verdict { cause: t("Вимкнено довгим натисканням кнопки живлення.", "Turned off by holding the power button."), certainty: "exact", missing: None, advice: vec![t("Якщо ПК завис перед тим — запитай мене, чому він зависав.", "If the PC hung before that, ask me why it hung.")], evidence }
        } else if disk > 0 {
            Verdict { cause: t(&format!("Перед вимкненням диск {disk} раз(и) переставав відповідати — ПК, найімовірніше, завис через диск."), &format!("Before it went off the disk stopped answering {disk} time(s) — the PC most likely hung on the disk.")), certainty: "likely", missing: Some(t("Перевір стан диска (Здоров'я) і кабель/роз'єм.", "Check the disk's health (Health) and its cable or slot.")), advice: vec![t("Збережи важливе: диск, що перестає відповідати, може відмовити.", "Back up what matters: a disk that stops answering may fail.")], evidence }
        } else {
            Verdict { cause: t("Живлення зникло раптово: без синього екрана й без натискання кнопки (вимкнули світло, від'єднали, сіла батарея чи спрацював захист від перегріву).", "Power vanished suddenly: no blue screen, no button (a power cut, unplugged, a flat battery or the overheat guard)."), certainty: "likely", missing: Some(t("Що саме — покаже машина часу: температура й заряд у хвилини перед тим.", "Which one — the time machine shows it: temperature and charge in the minutes before.")), advice: vec![], evidence }
        };
        out.push(v);
    }
    out
}

/// The meaning of the commonest stop codes.
pub fn stop_words(code: u64, uk: bool) -> &'static str {
    match (code, uk) {
        (0x0A, true) | (0xD1, true) => "драйвер звернувся до пам'яті, якої не можна було торкатись",
        (0x0A, false) | (0xD1, false) => "a driver touched memory it must not",
        (0x50, true) => "звернення до неіснуючої пам'яті (драйвер або несправна пам'ять)",
        (0x50, false) => "access to memory that does not exist (a driver or faulty RAM)",
        (0x7E, true) | (0x3B, true) | (0x1E, true) => "необроблена помилка в драйвері чи системі",
        (0x7E, false) | (0x3B, false) | (0x1E, false) => "an unhandled error in a driver or the system",
        (0x9F, true) => "драйвер не впорався зі сном чи пробудженням",
        (0x9F, false) => "a driver failed at sleep or wake",
        (0x116, true) | (0x117, true) => "відеодрайвер перестав відповідати",
        (0x116, false) | (0x117, false) => "the graphics driver stopped answering",
        (0x124, true) => "апаратна помилка (процесор, пам'ять, перегрів або живлення)",
        (0x124, false) => "a hardware error (CPU, memory, heat or power)",
        (0x133, true) => "драйвер завис надовго",
        (0x133, false) => "a driver hung for too long",
        (0x7A, true) | (0x77, true) => "не вдалося прочитати дані з диска",
        (0x7A, false) | (0x77, false) => "data could not be read from the disk",
        (0xEF, true) => "впав критичний процес Windows",
        (0xEF, false) => "a critical Windows process died",
        (_, true) => "збій ядра Windows",
        (_, false) => "a Windows kernel failure",
    }
}

/// Programs that stopped answering (Application Hang 1002), and disk trouble around those moments.
pub fn why_hang(name: &str, days: i64, uk: bool) -> Option<Verdict> {
    let t = |a: &str, b: &str| if uk { a.to_string() } else { b.to_string() };
    let hangs: Vec<Record> = query("Application", &format!("*[System[Provider[@Name='Application Hang'] and {}]]", within(days)), 80).into_iter().filter(|r| name.is_empty() || r.nth(0).to_lowercase().contains(&name.to_lowercase())).collect();
    let first = hangs.first()?;
    let app = first.nth(0).trim_end_matches(".exe").to_string();
    let disk = query("System", &format!("*[System[(EventID=129 or EventID=153) and {}]]", within(days)), 80);
    let near = disk.iter().filter(|d| hangs.iter().any(|h| (h.at - d.at).abs() < 300)).count();
    let evidence: Vec<String> = hangs.iter().take(5).map(|h| format!("{} — {} {}", when(h.at, uk), h.nth(0), if uk { "не відповідав" } else { "stopped answering" })).collect();
    Some(if near > 0 {
        Verdict { cause: t(&format!("{app} зависав, коли диск переставав відповідати ({near} раз(и) поруч у часі)."), &format!("{app} hung while the disk stopped answering ({near} time(s) close by).")), certainty: "exact", missing: None, advice: vec![t("Перевір стан диска в «Здоров'ї» і збережи важливе.", "Check the disk in Health and back up what matters.")], evidence }
    } else {
        Verdict { cause: t(&format!("{app} переставав відповідати {} раз(и); диск і Windows у ці моменти в порядку — справа в самій програмі.", hangs.len()), &format!("{app} stopped answering {} time(s); the disk and Windows were fine then — it is the program itself.", hangs.len())), certainty: "likely", missing: Some(t("Що вона робила — покаже машина часу (навантаження й пам'ять у ті хвилини).", "What it was doing — the time machine shows it (load and memory in those minutes).")), advice: vec![t("Онови програму; закривай зайве, коли вона працює.", "Update the program; close what is not needed while it runs.")], evidence }
    })
}

impl Verdict {
    /// The verdict as a page: the cause, how sure, the evidence, what to do.
    pub fn md(&self, uk: bool) -> String {
        let sure = match (self.certainty, uk) {
            ("exact", true) => "Точно — це записано у Windows.",
            ("exact", false) => "Certain — Windows recorded it.",
            ("likely", true) => "Найімовірніше, але не напевно.",
            ("likely", false) => "Most likely, not certain.",
            (_, true) => "Невідомо.",
            (_, false) => "Not known.",
        };
        let mut out = format!("**{}**\n\n> {sure}", self.cause);
        if let Some(m) = &self.missing {
            out += &format!(" {m}");
        }
        if !self.evidence.is_empty() {
            out += &format!("\n\n### {}\n{}", if uk { "Докази" } else { "Evidence" }, self.evidence.iter().map(|e| format!("- {e}")).collect::<Vec<_>>().join("\n"));
        }
        if !self.advice.is_empty() {
            out += &format!("\n\n### {}\n{}", if uk { "Що зробити" } else { "What to do" }, self.advice.iter().enumerate().map(|(i, a)| format!("{}. {a}", i + 1)).collect::<Vec<_>>().join("\n"));
        }
        out
    }
}

/// The skill's JSON: crashes, hangs or shutdowns, as the person asked. "md" is the ready page for an answer
/// without a model.
pub fn look(app: &AppHandle, what: &str, name: &str, days: i64, uk: bool) -> Value {
    match what {
        "hang" => match why_hang(name, days, uk) {
            Some(v) => json!({ "md": v.md(uk), "verdict": v }),
            None => json!({ "md": if uk { "Зависань за цей час Windows не записав." } else { "Windows recorded no hangs in that time." } }),
        },
        "off" => {
            let list = why_off(days, uk);
            let md = if list.is_empty() { (if uk { "Раптових вимкнень і синіх екранів за цей час не було." } else { "No sudden shutdowns or blue screens in that time." }).to_string() } else { list.iter().map(|v| v.md(uk)).collect::<Vec<_>>().join("\n\n---\n\n") };
            json!({ "md": md, "verdicts": list })
        }
        _ => match why_crash(app, name, days, uk) {
            Some((crashes, v)) => json!({ "md": v.md(uk), "program": crashes.first().map(|c| c.app.clone()), "crashes": crashes.len(), "verdict": v }),
            None => json!({ "md": if uk { "Збоїв за цей час Windows не записав." } else { "Windows recorded no crashes in that time." } }),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = r#"<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='Application Error'/><EventID>1000</EventID><TimeCreated SystemTime='2026-12-12T12:35:41.000Z'/></System><EventData><Data Name='AppName'>SilverPalaceLauncherGlobal.exe</Data><Data Name='AppVersion'>1.2.8.2379</Data><Data Name='AppTimeStamp'>6b0a4fb3</Data><Data Name='ModuleName'>igd10umt64xe.DLL</Data><Data Name='ModuleVersion'>32.0.101.9175</Data><Data Name='ModuleTimeStamp'>6aeadc82</Data><Data Name='ExceptionCode'>c0000409</Data></EventData></Event>"#;

    #[test]
    fn a_crash_record_names_its_module() {
        let r = parse(XML);
        let c = crash_of(&r[0]).unwrap();
        assert_eq!((c.app.as_str(), c.module.as_str(), c.code.as_str()), ("SilverPalaceLauncherGlobal.exe", "igd10umt64xe.DLL", "c0000409"));
        assert_eq!(c.at, unix("2026-12-12T12:35:41").unwrap());
        let v = verdict(&[c.clone(), Crash { at: c.at - 1440, ..c }], &[], true);
        assert_eq!(v.certainty, "exact");
        assert!(v.cause.contains("драйвері відеокарти") && v.cause.contains("32.0.101.9175"), "{}", v.cause);
    }

    #[test]
    fn modules_are_told_apart() {
        assert_eq!(module_kind("Game.exe", "game.exe"), "self");
        assert_eq!(module_kind("Game.exe", "nvwgf2umx.dll"), "graphics");
        assert_eq!(module_kind("Game.exe", "gameoverlayrenderer64.dll"), "overlay");
        assert_eq!(module_kind("Game.exe", "KERNELBASE.dll"), "windows");
        assert_eq!(module_kind("Game.exe", "eac_launcher.dll"), "other");
        let net = Crash { at: 0, app: "QuickControls.exe".into(), app_version: "2.0".into(), module: "KERNELBASE.dll".into(), module_version: "10.0".into(), code: "e0434352".into() };
        assert_eq!(verdict(&[net], &[], false).certainty, "exact");
    }

    #[test]
    fn times_are_read() {
        assert_eq!(unix("1970-01-02T00:00:00Z"), Some(86_400));
        assert_eq!(unix("2026-12-12T00:00:00Z"), Some(1_797_033_600));
    }
}

#[cfg(test)]
mod live {
    use super::*;

    /// Reads this PC's own logs: `cargo test --lib eye::causes::live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn on_this_pc() {
        let all: Vec<Crash> = query("Application", &format!("*[System[Provider[@Name='Application Error'] and {}]]", within(30)), 200).iter().filter_map(crash_of).collect();
        let mut apps: Vec<String> = all.iter().map(|c| c.app.clone()).collect();
        apps.dedup();
        for app in apps.iter().take(4) {
            let mine: Vec<Crash> = all.iter().filter(|c| &c.app == app).cloned().collect();
            let v = verdict(&mine, &[], true);
            println!("\n== {app} ({} збоїв) [{}]\n{}\n{}", mine.len(), v.certainty, v.cause, v.evidence.join("\n"));
        }
        for v in why_off(60, true) {
            println!("\n== вимкнення [{}] {}\n{}", v.certainty, v.cause, v.evidence.join("\n"));
        }
        if let Some(v) = why_hang("", 30, true) {
            println!("\n== зависання [{}] {}", v.certainty, v.cause);
        }
    }
}
