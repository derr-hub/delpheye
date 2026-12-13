//! What the Eye can look at and do: one table. Each skill reuses what DelphEye already measures; its JSON
//! becomes facts through `core::digest`. To teach the Eye something new, add a row here (and its title).

use serde_json::{Value, json};
use tauri::Manager;

use super::core::{Ctx, Risk, Skill};

/// An async command, waited for on the Eye's own thread.
fn wait<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}
fn val<T: serde::Serialize>(x: T) -> Result<Value, String> {
    serde_json::to_value(x).map_err(|e| e.to_string())
}
fn arg<'a>(a: &'a Value, k: &str) -> &'a str {
    a[k].as_str().unwrap_or_default()
}

const ALL_ROLES: &[&str] = &[];
const FAMILY: &[&str] = &["admin", "family"];
const ADMIN: &[&str] = &["admin"];

/// Names of skills for people: (name, Ukrainian, English).
pub const TITLES: &[(&str, &str, &str)] = &[
    ("now", "Зараз", "Right now"),
    ("home", "Дім", "The home"),
    ("disk", "Диски", "Disks"),
    ("processes", "Процеси", "Processes"),
    ("startup", "Автозапуск", "Startup"),
    ("updates", "Оновлення", "Updates"),
    ("network", "Мережа ПК", "The PC's network"),
    ("wifi", "Wi-Fi", "Wi-Fi"),
    ("privacy", "Камера й мікрофон", "Camera and microphone"),
    ("health", "Здоров'я", "Health"),
    ("journal", "Що змінював DelphEye", "What DelphEye changed"),
    ("games", "Ігри", "Games"),
    ("boot", "Запуск Windows", "Windows start"),
    ("alerts", "Сповіщення", "Alerts"),
    ("space", "Місце", "Space"),
    ("protection", "Захист", "Protection"),
    ("find_places", "Пошук", "Search"),
    ("list_folder", "Папка", "Folder"),
    ("send_to_phone", "На телефон", "To the phone"),
    ("why", "Причина", "The cause"),
    ("who_holds", "Хто тримає", "Who holds it"),
    ("close_holder", "Закрити програму", "Close a program"),
    ("report", "Звіт", "Report"),
    ("doctor", "Самоперевірка", "Self-check"),
    ("drivers", "Вразливі драйвери", "Vulnerable drivers"),
    ("fps", "FPS у грі", "FPS in a game"),
    ("rollback", "Повернення файлів", "Files back"),
    ("extensions", "Розширення браузерів", "Browser extensions"),
    ("enable_dumps", "Дампи збоїв", "Crash dumps"),
    ("close_app", "Закрити програму", "Close a program"),
    ("repair_settings", "Ремонт налаштувань", "Settings repair"),
    ("send_bug_report", "Звіт про помилку", "Bug report"),
    ("explorer", "Провідник", "Explorer"),
    ("memory_notes", "Що я пам'ятаю", "What I remember"),
    ("remember", "Запам'ятати", "Remember"),
    ("propose_desktop_tidy", "Робочий стіл", "Desktop"),
    ("propose_folders", "Папки", "Folders"),
    ("propose_run", "Запуск", "Run"),
    ("propose_action", "Дія", "Action"),
];

/// The groups of the Desktop's tidy, in the person's language.
fn desk_names(ctx: &Ctx) -> std::collections::HashMap<String, String> {
    let uk = [("games", "Ігри"), ("browsers", "Браузери"), ("chat", "Спілкування"), ("dev", "Розробка"), ("media", "Медіа"), ("docs", "Документи"), ("tools", "Програми"), ("other", "Інше"), ("versions", "версії")];
    let en = [("games", "Games"), ("browsers", "Browsers"), ("chat", "Chat"), ("dev", "Development"), ("media", "Media"), ("docs", "Documents"), ("tools", "Programs"), ("other", "Other"), ("versions", "versions")];
    (if ctx.uk { uk } else { en }).iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

pub const ALL: &[Skill] = &[
    Skill {
        name: "now",
        about: "This PC right now: processor and memory load, temperature, uptime, battery, the game in front, protection state, and the programs using the most.",
        words: &["зараз", "стан", "як справ", "гальм", "повільн", "навантаж", "процесор", "пам'ят", "памят", "гріє", "температур", "батаре", "now", "state", "slow", "load", "cpu", "memory", "hot", "temperature", "battery", "how is"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| {
            let mut s = crate::companion::status_now(&c.app);
            let mut top = crate::processes::rows();
            top.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));
            s["busiest"] = json!(top.iter().take(6).map(|r| json!({ "name": r.name, "cpu_percent": (r.cpu * 10.0).round() / 10.0, "memory": r.memory })).collect::<Vec<_>>());
            Ok(s)
        },
    },
    Skill {
        name: "home",
        about: "The home's network now and lately: devices online, new or unknown devices, the router, the network guard's alerts, other PCs and servers of the home, and the forecast.",
        words: &["дім", "дому", "дома", "вдома", "удома", "телефон", "мереж", "роутер", "пристро", "хто ", "інтернет", "wi-fi", "home", "network", "router", "device", "who ", "internet"],
        params: "",
        risk: Risk::Read,
        roles: ALL_ROLES,
        run: |c, _| Ok(json!({ "facts": crate::home::eye::facts(&c.app, &["now", "past", "network", "security"], "", c.uk, None) })),
    },
    Skill {
        name: "disk",
        about: "Drives with free and total space, and the biggest files and folders.",
        words: &["диск", "місц", "заповн", "гігабайт", "великі файл", "disk", "drive", "space", "full", "storage", "big files"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| {
            let drives = crate::disk::disk_drives()?;
            let largest = crate::disk::disk_largest(c.app.state(), 12).unwrap_or_default();
            Ok(json!({ "drives": val(drives)?, "largest": val(largest)? }))
        },
    },
    Skill {
        name: "processes",
        about: "Programs running now with their processor and memory use, heaviest first.",
        words: &["процес", "що працює", "що запущен", "жере", "process", "running now", "task manager"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |_, _| {
            let mut r = crate::processes::rows();
            r.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.memory.cmp(&a.memory)));
            Ok(json!(r.iter().filter(|r| r.cpu >= 0.5 || r.memory >= 200 * 1_048_576).take(20).map(|r| json!({ "name": r.name, "cpu_percent": (r.cpu * 10.0).round() / 10.0, "memory": r.memory, "kind": r.kind })).collect::<Vec<_>>()))
        },
    },
    Skill {
        name: "startup",
        about: "What starts with Windows, how much each slows the start, and which can be switched off.",
        words: &["автозапуск", "автозавантаж", "старт", "запуск windows", "вмикаєт", "startup", "autostart", "boot"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| {
            let r = val(wait(crate::startup::startup_list(c.app.state(), c.app.state()))?)?;
            // The ones that start now and are not Windows' own, heaviest first.
            let mut on: Vec<&Value> = r["entries"].as_array().map(|a| a.iter().filter(|e| e["enabled"] == true && e["windows"] != true).collect()).unwrap_or_default();
            on.sort_by(|a, b| b["footprint"]["memory"].as_f64().unwrap_or(0.0).total_cmp(&a["footprint"]["memory"].as_f64().unwrap_or(0.0)));
            let off: Vec<&&Value> = on.iter().filter(|e| e["advice"] == "disable").collect();
            let lines: Vec<String> = on.iter().take(8).map(|e| {
                let name = e["description"].as_str().filter(|d| !d.is_empty()).or(e["name"].as_str()).unwrap_or("?");
                let mem = e["footprint"]["memory"].as_f64().filter(|m| *m > 0.0).map(|m| format!(" — {}", super::core::size(m))).unwrap_or_default();
                let tip = if e["advice"] == "disable" { c.t(" · **можна вимкнути**", " · **can be turned off**") } else { String::new() };
                format!("- {name}{mem}{tip}")
            }).collect();
            let md = format!("{}\n\n{}{}", c.t(&format!("**Разом з Windows вмикаються {} програм.** Без шкоди можна вимкнути: {}.", on.len(), off.len()), &format!("**{} programs start with Windows.** Safe to turn off: {}.", on.len(), off.len())), lines.join("\n"), if off.is_empty() { String::new() } else { c.t("\n\n> Вимкнути можна в «Догляді» або попроси мене — усе вимкнене повертається в «Журналі».", "\n\n> Turn them off in Care, or ask me — anything switched off comes back from the Journal.") });
            Ok(json!({ "md": md, "report": r }))
        },
    },
    Skill {
        name: "updates",
        about: "Installed programs that have newer versions.",
        words: &["оновлен", "оновит", "нова версі", "застаріл", "update", "upgrade", "outdated"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(wait(crate::updates::updates_list(c.app.state()))?),
    },
    Skill {
        name: "network",
        about: "Which programs on this PC use the internet now, how much, and which ports are open.",
        words: &["трафік", "з'єднан", "порт", "хто качає", "інтернет на пк", "traffic", "connection", "port", "upload", "download"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(wait(crate::network::network_snapshot(c.app.state()))?),
    },
    Skill {
        name: "wifi",
        about: "The Wi-Fi this PC is on: signal, speed, channel and the networks around.",
        words: &["wi-fi", "wifi", "вайфай", "сигнал", "канал", "signal", "channel"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |_, _| val(wait(crate::wifi::wifi_snapshot(false))?),
    },
    Skill {
        name: "privacy",
        about: "Which programs used the camera and microphone, and when.",
        words: &["камер", "мікрофон", "підслух", "стеж", "camera", "microphone", "mic", "spy", "listen"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(wait(crate::privacy::privacy_usage(c.app.clone()))?),
    },
    Skill {
        name: "health",
        about: "The PC's health: disks' condition, battery wear, temperatures, crashes lately.",
        words: &["здоров", "знос", "стан диск", "health", "wear", "disk health"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| val(wait(crate::monitor::health_quick(c.app.state()))?),
    },
    Skill {
        name: "journal",
        about: "What DelphEye itself changed lately (cleanups, switched off startup items, moves), each can be undone.",
        words: &["змінив", "змінюв", "зробив", "журнал", "відкат", "changed", "journal", "undo", "did you"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(crate::journal::journal_list(c.app.state(), 20)?),
    },
    Skill {
        name: "games",
        about: "The latest game sessions: FPS, drops, temperatures and load.",
        words: &["гра", "грав", "ігр", "сесі", "game", "session", "played"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| val(crate::games::games_sessions(c.app.clone(), Some(5))),
    },
    Skill {
        name: "boot",
        about: "How long Windows takes to start, what slows it, and whether it got slower.",
        words: &["довго вмика", "запуск", "завантаження windows", "boot", "start up", "starts slow"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(wait(crate::boot::boot_history(c.app.clone()))),
    },
    Skill {
        name: "alerts",
        about: "DelphEye's alerts of the last day (new devices, threats, crashes, heat, disk), newest first.",
        words: &["сповіщен", "тривог", "було", "сталос", "вчора", "вночі", "alert", "happened", "yesterday", "night"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| {
            let since = crate::timeline::now() - 86_400;
            Ok(json!(crate::watcher::alerts_after(&c.app, 0, 60).into_iter().filter(|a| a["at"].as_i64().unwrap_or(0) >= since).take(30).collect::<Vec<_>>()))
        },
    },
    Skill {
        name: "space",
        about: "Advice on what to remove to free space: unused programs, caches, games not played for long.",
        words: &["звільн", "видалит", "почист", "free up", "remove", "clean"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(wait(crate::space::space_advice(c.app.clone()))?),
    },
    Skill {
        name: "protection",
        about: "Protection now: which defenders work, which are paused or off, and the latest attack met.",
        words: &["захист", "безпе", "вірус", "загроз", "атак", "злам", "protect", "secur", "safe", "virus", "threat", "attack", "hack"],
        params: "",
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, _| Ok(crate::companion::status_now(&c.app)["protection"].clone()),
    },
    Skill {
        name: "find_places",
        about: "Find where a game or program is installed, or where a game's mods are. Returns folders.",
        words: &["де встановл", "де лежить", "знайди", "моди", "where is", "find", "mods"],
        params: r#"{"type":"object","properties":{"query":{"type":"string","description":"game or program name"},"mods":{"type":"boolean"}},"required":["query"]}"#,
        risk: Risk::Read,
        roles: ADMIN,
        run: |_, a| val(wait(super::eye_find(arg(a, "query").to_string(), a["mods"].as_bool().unwrap_or(false), None))?),
    },
    Skill {
        name: "list_folder",
        about: "What a folder holds: its biggest files and subfolders with sizes. Use it before describing a folder; never guess.",
        words: &["що в папці", "вміст", "what is in", "folder contents"],
        params: r#"{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}"#,
        risk: Risk::Read,
        roles: ADMIN,
        run: |_, a| val(wait(super::eye_list(arg(a, "path").to_string()))?),
    },
    Skill {
        name: "why",
        about: "The exact cause of a problem from Windows' own records: what = 'crash' (a program or game closing by itself; the module it died in, e.g. a graphics driver or an overlay), 'hang' (a program not answering), 'off' (the PC going off by itself, blue screens). name = the program (empty = the latest), days = how far back (default 14). Returns a verdict with certainty (exact/likely/unknown), evidence and advice. Use it for every 'why did … crash / freeze / turn off'.",
        words: &["чому", "причин", "вилітає", "вилетів", "крашит", "падає", "закрив", "завис", "вимкнувся", "синій екран", "why", "cause", "crash", "freez", "hang", "turned off", "blue screen"],
        params: r#"{"type":"object","properties":{"what":{"type":"string","enum":["crash","hang","off"]},"name":{"type":"string"},"days":{"type":"integer"}}}"#,
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, a| {
            let what = match arg(a, "what") {
                "" => {
                    // Without a model: from the question's own words (kept in "q" by the rules path).
                    let q = arg(a, "q").to_lowercase();
                    if ["завис", "не відповід", "freez", "hang"].iter().any(|w| q.contains(w)) { "hang" } else if ["вимкн", "синій", "перезавантаж", "turned off", "blue", "restart"].iter().any(|w| q.contains(w)) { "off" } else { "crash" }
                }
                w => w,
            };
            Ok(super::causes::look(&c.app, what, arg(a, "name"), a["days"].as_i64().unwrap_or(14), c.uk))
        },
    },
    Skill {
        name: "who_holds",
        about: "Which programs hold a file, a folder or a drive (a USB stick) — the reason Windows says 'in use' and will not delete, move or eject it. path = the file, folder or drive (\"E:\\\\\"); empty = what is selected or open in Explorer. Returns each program, what it holds, and whether it can be closed.",
        words: &["тримає", "використовується", "не видаляється", "не можу видалити", "зайнят", "не витягується", "вийняти", "флешк", "in use", "cannot delete", "can't delete", "eject", "locked", "holding"],
        params: r#"{"type":"object","properties":{"path":{"type":"string"}}}"#,
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, a| {
            // Without a path: the thing selected in Explorer, else the folder open there; a drive letter in the
            // question ("флешка E") wins.
            let q = arg(a, "q").to_uppercase();
            let drive = q.split(|ch: char| !ch.is_ascii_alphabetic()).find(|w| w.len() == 1 && w.chars().all(|ch| ch.is_ascii_uppercase()) && *w != "I" && *w != "A").map(|d| format!("{d}:\\"));
            let ctx = super::context::now();
            // A path written in the question itself ("хто тримає C:\\Users\\me\\report.docx").
            let raw = arg(a, "q");
            let written = raw.char_indices().find(|(i, ch)| ch.is_ascii_alphabetic() && raw[*i..].get(1..3) == Some(":\\")).map(|(i, _)| raw[i..].trim_end_matches(['?', '»', '"', '\'', ' ', '.']).split(['«', '»', '"']).next().unwrap_or_default().trim().to_string()).unwrap_or_default();
            let path = [arg(a, "path").to_string(), written, drive.unwrap_or_default(), ctx.selected.first().cloned().unwrap_or_default(), ctx.folder.clone().unwrap_or_default()].into_iter().find(|p| !p.is_empty()).ok_or_else(|| c.t("Покажи, що саме: виділи файл чи папку в Провіднику або напиши шлях чи літеру диска (наприклад, «хто тримає флешку E»).", "Show what exactly: select the file or folder in Explorer, or write its path or drive letter (e.g. “who holds drive E”)."))?;
            let r = crate::locks::who_holds(&path).map_err(|e| match e.as_str() {
                "missing" => c.t(&format!("Не знайшов «{path}»."), &format!("Could not find “{path}”.")),
                _ => e,
            })?;
            let lines: Vec<String> = r.holders.iter().map(|h| {
                let what = match h.via {
                    "program" => c.t("запущена звідти", "runs from there"),
                    "explorer" => c.t("вікно Провідника з цією папкою — просто закрий його", "an Explorer window showing it — just close it"),
                    "service" => c.t("служба Windows", "a Windows service"),
                    _ => h.what.iter().take(2).map(|w| format!("`{}`", w.rsplit('\\').next().unwrap_or(w))).collect::<Vec<_>>().join(", "),
                };
                format!("- **{}** (PID {}) — {what}", h.name.trim_end_matches(".exe"), h.pid)
            }).collect();
            let md = if r.holders.is_empty() {
                c.t(&format!("**Зараз «{}» ніхто не тримає** — спробуй ще раз видалити чи вийняти.", r.path), &format!("**Nothing holds “{}” right now** — try deleting or ejecting again.", r.path))
            } else {
                format!("{}\n{}\n\n{}", c.t(&format!("**«{}» тримають:**", r.path), &format!("**“{}” is held by:**", r.path)), lines.join("\n"), c.t("> Збережи роботу в цих програмах і закрий їх — або скажи мені «закрий …», і я закрию з твоєї згоди.", "> Save your work in these programs and close them — or tell me “close …” and I will, with your yes."))
            } + &if r.partial { c.t("\n\n*Частину програм, що працюють від адміністратора, видно лише з правами адміністратора.*", "\n\n*Some programs running as administrator are visible only with administrator rights.*") } else { String::new() };
            // A "close" card for each program it is safe to close (not Windows' own, not Explorer, not a service).
            let plans: Vec<Value> = r.holders.iter().filter(|h| !h.system && h.via != "explorer" && h.via != "service").take(4).map(|h| {
                let a = json!({ "pid": h.pid, "name": h.name.trim_end_matches(".exe") });
                super::doctor::plan("close_holder", &a, c.t(&format!("Закрити {}", h.name.trim_end_matches(".exe")), &format!("Close {}", h.name.trim_end_matches(".exe"))), vec![c.t("Звичайна команда «закрити», як від хрестика: програма може спитати, чи зберегти.", "The ordinary “close”, as from its ✕: the program may ask whether to save.")], None)
            }).collect();
            Ok(json!({ "md": md, "answer": r, "plans": plans }))
        },
    },
    Skill {
        name: "close_holder",
        about: "Propose closing a program that holds a file, folder or drive (found by who_holds). pid and name from who_holds; force = end it at once without asking it to save (only if closing normally did not work).",
        words: &["закрий програм", "закрий її", "close the program", "close it"],
        params: r#"{"type":"object","properties":{"pid":{"type":"integer"},"name":{"type":"string"},"force":{"type":"boolean"}},"required":["pid"]}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |c, a| {
            let name = arg(a, "name").to_string();
            let force = a["force"].as_bool().unwrap_or(false);
            Ok(super::doctor::plan("close_holder", a, c.t(&format!("Закрити {name}"), &format!("Close {name}")), vec![
                if force { c.t("Програму буде завершено одразу: незбережене в ній пропаде.", "The program is ended at once: anything unsaved in it is lost.") } else { c.t("Програма отримає звичайну команду «закрити» — як від хрестика; вона може спитати, чи зберегти.", "The program gets the ordinary “close” — as from its ✕; it may ask whether to save.") },
            ], None))
        },
    },
    Skill {
        name: "report",
        about: "What happened while the person was away: how the PC slept, hibernated or was off (from Windows' records), DelphEye's alerts, crashes and sudden shutdowns with their causes, and what is worth doing. hours = how far back (default 12).",
        words: &["що було", "вчора", "вночі", "поки мене", "поки я", "звіт", "за ніч", "зранку", "while i was", "last night", "report", "overnight"],
        params: r#"{"type":"object","properties":{"hours":{"type":"integer"}}}"#,
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, a| {
            let hours = a["hours"].as_i64().unwrap_or(12).clamp(1, 24 * 14);
            let (md, headline) = super::report::build(&c.app, crate::timeline::now() - hours * 3600, c.uk, hours >= 24 * 7);
            Ok(json!({ "md": md, "headline": headline }))
        },
    },
    Skill {
        name: "fps",
        about: "Why the frame rate of a game jumps or drops, from its latest session measured second by second: one core at its limit while the card waits, the card at its limit, video or system memory full, heat, background programs, shader hitches. name = the game (empty = the latest). Returns a laid-out answer with the numbers and what to do.",
        words: &["fps", "фпс", "кадр", "просіда", "стриба", "лагає", "фриз", "смика", "stutter", "frame", "lag", "drops", "jump"],
        params: r#"{"type":"object","properties":{"name":{"type":"string"}}}"#,
        risk: Risk::Read,
        roles: FAMILY,
        run: |c, a| {
            let name = arg(a, "name").to_lowercase();
            let list = crate::games::games_sessions(c.app.clone(), Some(30));
            let r = list.into_iter().find(|r| name.is_empty() || r.name.to_lowercase().contains(&name));
            Ok(match r {
                Some(r) => json!({ "md": crate::games::explain(&r, c.uk), "session": r }),
                None => json!({ "md": c.t("Ще немає записаної ігрової сесії: зіграй хоча б 3 хвилини, і я розберу FPS посекундно (точніше — з DelphEye від адміністратора).", "No game session recorded yet: play for at least 3 minutes and I will break the FPS down second by second (more precisely with DelphEye as administrator).") }),
            })
        },
    },
    Skill {
        name: "drivers",
        about: "Known vulnerable kernel drivers on this PC (ones attackers abuse to switch protection off, or left by old hardware tools): which are installed, which are loaded now, who they belong to, and whether Windows' vulnerable driver blocklist is on.",
        words: &["драйвер", "вразлив", "driver", "vulnerab", "byovd"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| {
            let found = crate::security::drivers::found();
            let block = crate::security::drivers::blocklist().unwrap_or(true);
            let md = if found.is_empty() {
                c.t("**Відомих вразливих драйверів немає.**", "**No known vulnerable drivers.**")
            } else {
                format!("{}\n{}", c.t(&format!("**Знайдено вразливих драйверів: {}.**", found.len()), &format!("**Vulnerable drivers found: {}.**", found.len())), found.iter().map(|d| format!("- `{}` — {}{}", d.file, d.owner, if d.loaded { c.t(" · **працює зараз**", " · **running now**") } else { String::new() })).collect::<Vec<_>>().join("\n"))
            } + &if block { c.t("\n\n> Захист Windows від таких драйверів увімкнено.", "\n\n> Windows' protection against such drivers is on.") } else { c.t("\n\n> ⚠️ Захист Windows від вразливих драйверів **вимкнено**: Безпека Windows → Безпека пристрою → Ізоляція ядра.", "\n\n> ⚠️ Windows' protection against vulnerable drivers is **off**: Windows Security → Device security → Core isolation.") } + &c.t("\n\n*Перевіряю найвідоміші; невідомий драйвер ще не означає безпечний.*", "\n\n*The best-known ones are checked; an unknown driver is not proven safe.*");
            Ok(json!({ "md": md, "vulnerable_drivers": found, "windows_blocklist_on": block }))
        },
    },
    Skill {
        name: "extensions",
        about: "Browser extensions in every browser with their risk: access to every site, powerful permissions, installed outside the store.",
        words: &["розширен", "плагін браузер", "extension", "add-on", "addon"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |_, _| {
            let mut l = crate::security::extensions::list();
            l.sort_by_key(|e| match e.risk { "high" => 0, "medium" => 1, _ => 2 });
            val(l)
        },
    },
    Skill {
        name: "rollback",
        about: "Propose putting back the files the last ransomware attack scrambled, from Windows' snapshot made before it (the broken ones are kept aside). Needs administrator rights.",
        words: &["поверни файли", "відкат", "шифрувальник", "зашифрував", "restore files", "roll back", "ransomware"],
        params: "",
        risk: Risk::Admin,
        roles: ADMIN,
        run: |c, a| {
            let p = crate::security::rollback::plan().map_err(|e| match e.as_str() {
                "no-attack" => c.t("Атак шифрувальника не було — повертати нічого.", "There was no ransomware attack — nothing to put back."),
                "no-snapshot" => c.t("Немає знімка Windows, зробленого до атаки: повернути файли так не вийде. Увімкни «Захист системи» для диска, щоб надалі знімки були.", "There is no Windows snapshot from before the attack: the files cannot come back this way. Turn on System Protection for the drive so snapshots are kept from now on."),
                "needs-admin" => "needs-admin".to_string(),
                e => e.to_string(),
            })?;
            let (n, can) = (p["files"].as_u64().unwrap_or(0), p["can_restore"].as_u64().unwrap_or(0));
            Ok(super::doctor::plan("rollback", a, c.t("Повернути файли після шифрувальника", "Put files back after ransomware"), vec![
                c.t(&format!("Зіпсованих файлів: {n}; є цілі копії у знімку Windows: {can}."), &format!("Broken files: {n}; whole copies in the Windows snapshot: {can}.")),
                c.t("Зіпсовані не видаляються — їх буде відкладено в окрему папку.", "The broken ones are not deleted — they are set aside in a folder of their own."),
                c.t("Зміни у файлах після знімка (до атаки) буде втрачено.", "Changes made to the files after the snapshot (before the attack) are lost."),
            ], None))
        },
    },
    Skill {
        name: "doctor",
        about: "DelphEye's own health: background work that stalled, its recent errors, broken settings, whether Windows keeps crash dumps — each problem with the fix the Eye can offer (enable_dumps, repair_settings, send_bug_report).",
        words: &["delpheye", "сам себе", "самоперевір", "твої помилки", "ти зламав", "глючиш", "працюєш", "self-check", "your errors", "are you ok", "broken"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| {
            let v = super::doctor::check(&c.app, c.uk);
            let problems: Vec<String> = v["problems"].as_array().map(|a| a.iter().filter_map(|p| p["what"].as_str().map(|w| format!("- {w}"))).collect()).unwrap_or_default();
            let errors: Vec<String> = v["recent_errors"].as_array().map(|a| a.iter().map(|e| format!("- `{}` ×{}", e["error"].as_str().unwrap_or_default().trim(), e["times"])).collect()).unwrap_or_default();
            let mut md = if problems.is_empty() && errors.is_empty() { c.t("**З DelphEye усе гаразд:** фонова робота йде, помилок немає.", "**DelphEye is fine:** background work runs, no errors.") } else { c.t("**Є що полагодити:**", "**Something to fix:**") };
            if !problems.is_empty() {
                md += &format!("\n{}", problems.join("\n"));
            }
            if !errors.is_empty() {
                md += &format!("\n\n### {}\n{}\n\n{}", c.t("Недавні помилки", "Recent errors"), errors.join("\n"), c.t("> Можу надіслати їх розробнику — скажи «надішли звіт про помилку».", "> I can send them to the maker — say “send a bug report”."));
            }
            if v["elevated"] == false {
                md += &c.t("\n\n*DelphEye працює без прав адміністратора: частина захисту й точний FPS недоступні.*", "\n\n*DelphEye runs without administrator rights: part of the protection and exact FPS are unavailable.*");
            }
            let mut v = v;
            v["md"] = json!(md);
            Ok(v)
        },
    },
    Skill {
        name: "enable_dumps",
        about: "Propose turning on Windows' crash dumps (small blue-screen dumps and program crash dumps), so the exact driver or module behind the next crash can be named. Needs administrator rights.",
        words: &["дамп", "dump"],
        params: "",
        risk: Risk::Admin,
        roles: ADMIN,
        run: |c, a| Ok(super::doctor::plan("enable_dumps", a, c.t("Увімкнути збереження дампів збоїв", "Turn on crash dumps"), vec![c.t("Windows зберігатиме малий дамп при синьому екрані (кілька сотень КБ).", "Windows will keep a small dump on a blue screen (a few hundred KB)."), c.t("І до 5 малих дампів збоїв програм.", "And up to 5 small dumps of program crashes."), c.t("Тоді наступного разу Око назве точний драйвер чи модуль.", "Next time the Eye can name the exact driver or module.")], None)),
    },
    Skill {
        name: "close_app",
        about: "Propose closing a running program by name (its windows get \"close\", as if the person closed them; it may still ask to save). name = the program's name, e.g. chrome or steam.",
        words: &["закрий", "заверши", "вимкни програм", "close app", "close the", "kill"],
        params: r#"{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |c, a| {
            let name = a["name"].as_str().map(str::to_string).unwrap_or_else(|| app_in(a["q"].as_str().unwrap_or_default()));
            let want = name.trim().trim_end_matches(".exe").to_lowercase();
            if want.chars().count() < 3 {
                return Err(c.t("Скажи, яку саме програму закрити — наприклад «закрий steam».", "Say which program to close — for example “close steam”."));
            }
            let Ok(mut sys) = sysinfo::System::new() else { return Err("processes".into()) };
            sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing());
            let mut found: Vec<(u32, String)> = sys.processes().iter().map(|(pid, p)| (pid.as_u32(), p.name().to_string_lossy().to_string())).filter(|(_, n)| n.to_lowercase().trim_end_matches(".exe").contains(&want)).collect();
            found.sort_by(|a, b| a.1.cmp(&b.1));
            if found.is_empty() {
                return Err(c.t(&format!("Програму «{name}» зараз не запущено."), &format!("“{name}” is not running now.")));
            }
            let mut names: Vec<String> = found.iter().map(|(_, n)| n.clone()).collect();
            names.dedup();
            let pids: Vec<u32> = found.iter().map(|(p, _)| *p).collect();
            Ok(super::doctor::plan("close_app", &json!({ "pids": pids, "name": name }), c.t(&format!("Закрити {}", names.join(", ")), &format!("Close {}", names.join(", "))), vec![c.t(&format!("Процесів: {}. Вікна отримають «закрити» — програма ще може спитати про збереження.", pids.len()), &format!("Processes: {}. Their windows get “close” — the program may still ask to save.", pids.len()))], None))
        },
    },
    Skill {
        name: "repair_settings",
        about: "Propose resetting DelphEye's settings that hold invalid values to their defaults.",
        words: &["полагод налаштуван", "repair settings"],
        params: "",
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |c, a| Ok(super::doctor::plan("repair_settings", a, c.t("Полагодити зіпсовані налаштування", "Repair broken settings"), vec![c.t("Налаштування з неприпустимими значеннями повернуться до стандартних.", "Settings with invalid values go back to their defaults.")], None)),
    },
    Skill {
        name: "send_bug_report",
        about: "Propose sending DelphEye's recent error log to its maker as a bug report (the person confirms). note = what went wrong in a sentence.",
        words: &["повідом розробник", "відправ помилк", "bug report", "tell the developer"],
        params: r#"{"type":"object","properties":{"note":{"type":"string"}}}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |c, a| Ok(super::doctor::plan("send_bug_report", a, c.t("Надіслати звіт про помилку розробнику DelphEye", "Send a bug report to DelphEye's maker"), vec![c.t("Піде журнал помилок DelphEye (без твоїх файлів і паролів) і версія Windows.", "DelphEye's error log goes (no files or passwords of yours) and the Windows version."), a["note"].as_str().unwrap_or_default().to_string()], None)),
    },
    Skill {
        name: "explorer",
        about: "The folder open in Explorer now, the files selected in it, and where the Desktop and Documents are. Use it when the person says 'this', 'here', 'this file'.",
        words: &["цей файл", "ця папка", "тут", "виділен", "this file", "this folder", "here", "selected"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |_, _| val(super::context::now()),
    },
    Skill {
        name: "memory_notes",
        about: "What the Eye remembers about this computer and its person (notes kept earlier).",
        words: &["пам'ятаєш", "пам’ятаєш", "запам", "remember", "do you know"],
        params: "",
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, _| val(super::eye_memory(c.app.clone())),
    },
    Skill {
        name: "remember",
        about: "Remember a short fact about this computer or its person for later (only when it will help next time).",
        words: &["запам'ятай", "запам’ятай", "remember that"],
        params: r#"{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}"#,
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, a| super::eye_remember(c.app.clone(), arg(a, "text").to_string(), 25).map(|_| json!({ "remembered": true })),
    },
    Skill {
        name: "send_to_phone",
        about: "Send a message to the person's phone (Markdown, it arrives as a notification). Use it when asked to tell the phone, e.g. 'find the cause and tell me on the phone'. 'to' = a phone's name, empty = the person's own phone.",
        words: &["на телефон", "надішли", "повідом", "to my phone", "send", "notify"],
        params: r#"{"type":"object","properties":{"text":{"type":"string"},"to":{"type":"string"}},"required":["text"]}"#,
        risk: Risk::Read,
        roles: ADMIN,
        run: |c, a| crate::companion::send_to_phone(&c.app, arg(a, "to"), arg(a, "text")).map(|_| json!({ "sent": true })),
    },
    Skill {
        name: "propose_desktop_tidy",
        about: "Propose grouping the Desktop's shortcuts and files into folders by theme (the person confirms).",
        words: &["впорядкуй", "розклади", "робочий стіл", "tidy", "desktop"],
        params: "",
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |c, _| {
            let moves = super::eye_desktop_plan(desk_names(c))?;
            Ok(json!({ "kind": "desktop", "moves": moves, "state": "plan" }))
        },
    },
    Skill {
        name: "propose_folders",
        about: "Propose creating folders (the person confirms). Paths relative to base, '/' separated, e.g. 'Mods/Maps'; empty base = the open Explorer folder or the Desktop.",
        words: &["створи папк", "make folder", "create folder"],
        params: r#"{"type":"object","properties":{"base":{"type":"string"},"folders":{"type":"array","items":{"type":"string"}}},"required":["folders"]}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |_, a| {
            let base = if arg(a, "base").is_empty() { super::context::known_desktop().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default() } else { arg(a, "base").to_string() };
            Ok(json!({ "kind": "mkdirs", "base": base, "folders": a["folders"].clone(), "state": "plan" }))
        },
    },
    Skill {
        name: "propose_run",
        about: "Propose running a program, script (.ps1, .bat) or file (the person confirms).",
        words: &["запусти", "run "],
        params: r#"{"type":"object","properties":{"path":{"type":"string"},"admin":{"type":"boolean"}},"required":["path"]}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        run: |_, a| Ok(json!({ "kind": "run", "path": arg(a, "path"), "admin": a["admin"].as_bool().unwrap_or(false), "state": "plan" })),
    },
    Skill {
        name: "propose_action",
        about: "Propose one of DelphEye's actions (the person confirms): shield.set {shield, on}, gamemode.set {on}, startup.off {name}, program.uninstall {name}, and the others DelphEye offers on its pages.",
        words: &["вимкни", "увімкни", "видали програм", "turn off", "turn on", "uninstall"],
        params: r#"{"type":"object","properties":{"action":{"type":"string"},"args":{"type":"object"}},"required":["action"]}"#,
        risk: Risk::Confirm,
        roles: ADMIN,
        // The PC's panel turns it into its card (the actions live with the pages that own them).
        run: |_, a| Ok(json!({ "kind": "act-plan", "action": arg(a, "action"), "args": a["args"].clone() })),
    },
];

/// The program named in "закрий steam" / "close the chrome": the words after the verb.
fn app_in(q: &str) -> String {
    let l = q.to_lowercase();
    for verb in ["закрий програму", "закрий", "заверши", "close the", "close", "kill"] {
        if let Some(i) = l.find(verb) {
            return l[i + verb.len()..].trim().trim_matches(|c: char| !c.is_alphanumeric()).split_whitespace().next().unwrap_or_default().trim_matches(|c: char| !c.is_alphanumeric() && c != '.').to_string();
        }
    }
    String::new()
}

#[cfg(test)]
mod app_in_tests {
    #[test]
    fn names_the_program() {
        assert_eq!(super::app_in("Закрий Steam, будь ласка"), "steam");
        assert_eq!(super::app_in("close the chrome"), "chrome");
        assert_eq!(super::app_in("що там"), "");
    }
}
