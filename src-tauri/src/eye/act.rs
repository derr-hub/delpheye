//! What the Eye can do: make folders, tidy the Desktop into groups, open and run things. Every change is
//! written to the journal with what it takes to undo it, and undoing touches only what the Eye itself made.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// A folder path relative to a base: "Mods/Maps". Nothing that climbs out of the base or names a drive.
pub fn safe_rel(rel: &str) -> Option<PathBuf> {
    let rel = rel.trim().replace('/', "\\");
    if rel.is_empty() || rel.contains(':') || rel.starts_with('\\') {
        return None;
    }
    let bad = ['<', '>', '"', '|', '?', '*'];
    let mut out = PathBuf::new();
    for part in rel.split('\\').map(str::trim).filter(|p| !p.is_empty()) {
        if part == "." || part == ".." || part.chars().any(|c| bad.contains(&c) || (c as u32) < 32) || part.ends_with('.') {
            return None;
        }
        out.push(part);
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// Makes the folders that are not there yet; returns those it made, parents first.
pub fn mkdirs(base: &Path, rels: &[String]) -> Result<Vec<String>, String> {
    if !base.is_dir() {
        return Err("base".into());
    }
    let mut made = Vec::new();
    for rel in rels {
        let Some(r) = safe_rel(rel) else { return Err(format!("name:{rel}")) };
        let mut at = base.to_path_buf();
        for part in r.components() {
            at.push(part);
            if !at.exists() {
                std::fs::create_dir(&at).map_err(|e| e.to_string())?;
                made.push(at.to_string_lossy().into_owned());
            }
        }
    }
    Ok(made)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Move {
    pub from: String,
    pub to: String,
    /// The group it goes to: "games", "browsers", …
    pub group: String,
}

/// Which group a thing on the Desktop belongs to, from its name, kind and, for web links, where it points.
pub fn group_of(name: &str, ext: &str, url: &str) -> &'static str {
    let n = name.to_lowercase();
    let has = |list: &[&str]| list.iter().any(|w| n.contains(w));
    let game_place = ["steamapps", "epic games", "gog games", "gog galaxy\\games", "riot games", "xboxgames", "paradox interactive", "\\games\\", "ubisoft game launcher", "battle.net"].iter().any(|w| url.contains(w));
    // A "Games" folder is only a hint: tools put there by hand (DelphEye itself, say) are not games.
    let game_place = game_place && !has(&["delpheye"]);
    if game_place || url.starts_with("steam://") || url.starts_with("com.epicgames") || url.contains("rungameid") || has(&["steam", "epic games", "gog galaxy", "battle.net", "ubisoft", "ea app", "origin", "riot", "league of legends", "valorant", "minecraft", "game", "гра"]) {
        "games"
    } else if has(&["chrome", "firefox", "edge", "opera", "brave", "vivaldi", "yandex", "tor browser", "arc"]) {
        "browsers"
    } else if has(&["telegram", "discord", "zoom", "teams", "skype", "whatsapp", "viber", "signal", "slack"]) {
        "chat"
    } else if has(&["visual studio", "code", "pycharm", "intellij", "webstorm", "git", "docker", "postman", "node", "android studio", "unity", "unreal", "terminal", "powershell", "cursor", "claude"]) {
        "dev"
    } else if has(&["spotify", "vlc", "obs", "photoshop", "premiere", "after effects", "blender", "gimp", "audacity", "aimp", "davinci", "capcut", "figma"]) || ["jpg", "jpeg", "png", "gif", "webp", "mp4", "mkv", "mov", "mp3", "wav", "flac"].contains(&ext) {
        "media"
    } else if has(&["word", "excel", "powerpoint", "office", "obsidian", "notion", "acrobat", "onenote", "outlook"]) || ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf", "txt", "md", "odt", "rtf", "csv"].contains(&ext) {
        "docs"
    } else if ["lnk", "url", "exe"].contains(&ext) {
        "tools"
    } else {
        "other"
    }
}

/// A folder named like one version of something ("DelphEye-0.12.0", "Project v2.1"): its name without the
/// version, when it has one.
pub fn version_prefix(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let bytes: Vec<char> = lower.chars().collect();
    // The version: digits and dots at the end, at least one dot ("0.12.0", "2.1"), maybe after a "v".
    let mut i = bytes.len();
    while i > 0 && (bytes[i - 1].is_ascii_digit() || bytes[i - 1] == '.') {
        i -= 1;
    }
    let ver: String = bytes[i..].iter().collect();
    if !ver.contains('.') || !ver.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut head: String = name.chars().take(i).collect();
    if head.to_lowercase().ends_with('v') && head.len() > 1 && head.chars().rev().nth(1).is_some_and(|c| c == ' ' || c == '-' || c == '_') {
        head.pop();
    }
    let head = head.trim_end_matches([' ', '-', '_', '—']).trim().to_string();
    (!head.is_empty()).then_some(head)
}

/// A plan for the Desktop: each shortcut and file to the folder of its group — the person's own Desktop and
/// the one shared by all users (`shared`, where installers put their shortcuts; moving from there needs
/// administrator rights). Folders stay where they are, except versions of one thing ("X-1.0", "X-1.1"),
/// which go together into one folder.
pub fn desktop_plan(desktop: &Path, shared: Option<&Path>, names: &dyn Fn(&str) -> String) -> Vec<Move> {
    let groups: Vec<String> = ["games", "browsers", "chat", "dev", "media", "docs", "tools", "other"].iter().map(|g| names(g)).collect();
    let mut out = Vec::new();
    let mut folders: Vec<(String, PathBuf)> = Vec::new();
    for place in std::iter::once(desktop).chain(shared) {
    for e in std::fs::read_dir(place).into_iter().flatten().flatten() {
        let p = e.path();
        let file = e.file_name().to_string_lossy().into_owned();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            if place == desktop {
                folders.push((file, p));
            }
            continue;
        }
        if !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        if file.eq_ignore_ascii_case("desktop.ini") || file.starts_with('~') {
            continue;
        }
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let url = if ext == "url" {
            std::fs::read_to_string(&p).unwrap_or_default().lines().find_map(|l| l.strip_prefix("URL=").map(str::to_string)).unwrap_or_default()
        } else if ext == "lnk" {
            // A shortcut stores its target's path as text inside it; enough to tell a game folder.
            let bytes = std::fs::read(&p).unwrap_or_default();
            let wide: String = String::from_utf16_lossy(&bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>());
            format!("{} {}", String::from_utf8_lossy(&bytes), wide).to_lowercase()
        } else {
            String::new()
        };
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let g = group_of(&stem, &ext, &url);
        let folder = names(g);
        if groups.iter().any(|x| x.eq_ignore_ascii_case(&stem)) {
            continue;
        }
        out.push(Move { from: p.to_string_lossy().into_owned(), to: desktop.join(&folder).join(&file).to_string_lossy().into_owned(), group: g.to_string() });
    }
    }
    // Versions of one thing: two or more folders with the same name before the version.
    let mut by: std::collections::BTreeMap<String, Vec<(String, PathBuf)>> = std::collections::BTreeMap::new();
    for (name, p) in folders {
        if let Some(prefix) = version_prefix(&name) {
            by.entry(prefix).or_default().push((name, p));
        }
    }
    for (prefix, list) in by.into_iter().filter(|(_, l)| l.len() >= 2) {
        let folder = format!("{prefix} — {}", names("versions"));
        for (name, p) in list {
            out.push(Move { from: p.to_string_lossy().into_owned(), to: desktop.join(&folder).join(&name).to_string_lossy().into_owned(), group: "versions".into() });
        }
    }
    out.sort_by(|a, b| a.group.cmp(&b.group).then(a.from.cmp(&b.from)));
    out
}

/// The Desktop shared by all users (C:\Users\Public\Desktop).
pub fn shared_desktop() -> Option<PathBuf> {
    std::env::var_os("PUBLIC").map(|p| PathBuf::from(p).join("Desktop")).filter(|p| p.is_dir())
}

/// Carries out moves; a name already taken at the target gets " (2)". Returns the moves really made.
pub fn apply_moves(moves: &[Move]) -> Vec<Move> {
    let mut done = Vec::new();
    for m in moves {
        let from = Path::new(&m.from);
        let mut to = PathBuf::from(&m.to);
        if !from.exists() {
            continue;
        }
        if let Some(dir) = to.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let mut n = 2;
        while to.exists() {
            let stem = Path::new(&m.to).file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let ext = Path::new(&m.to).extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
            to = Path::new(&m.to).with_file_name(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        if std::fs::rename(from, &to).is_ok() {
            done.push(Move { from: m.from.clone(), to: to.to_string_lossy().into_owned(), group: m.group.clone() });
        }
    }
    done
}

/// Puts back what was moved, and removes the group folders it made if they are empty again.
pub fn undo_moves(done: &[Move]) -> usize {
    let mut back = 0;
    for m in done.iter().rev() {
        if Path::new(&m.to).exists() && !Path::new(&m.from).exists() && std::fs::rename(&m.to, &m.from).is_ok() {
            back += 1;
        }
    }
    let mut dirs: Vec<PathBuf> = done.iter().filter_map(|m| Path::new(&m.to).parent().map(Path::to_path_buf)).collect();
    dirs.sort();
    dirs.dedup();
    for d in dirs {
        let _ = std::fs::remove_dir(d);
    }
    back
}

/// Removes folders the Eye made, deepest first, only while they are still empty.
pub fn undo_mkdirs(made: &[String]) -> usize {
    made.iter().rev().filter(|d| std::fs::remove_dir(d).is_ok()).count()
}

/// Starts a program, a script or a document the person pointed at.
/// A Desktop move the Eye may make: a thing lying right on the Desktop, into a folder right on the Desktop,
/// with no "." or ".." anywhere in either path.
pub fn desktop_move_ok(desk: &Path, shared: Option<&Path>, from: &str, to: &str) -> bool {
    use std::path::Component;
    let plain = |p: &Path| p.components().all(|c| !matches!(c, Component::ParentDir | Component::CurDir));
    let (from, to) = (Path::new(from), Path::new(to));
    let source = from.parent() == Some(desk) || (shared.is_some() && from.parent() == shared);
    plain(from) && plain(to) && source && to.parent().and_then(Path::parent) == Some(desk)
}

pub fn run(path: &Path, admin: bool) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::HSTRING;
    // Only a file on this computer: not a folder, not a share on another machine (\\server\...), not a web
    // address. Whatever the request says, it must point at something the person can see in Explorer.
    let s = path.to_string_lossy();
    if !path.is_absolute() || s.starts_with(r"\\") || s.contains("://") || !path.is_file() {
        return Err("missing".into());
    }
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let dir = path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
    // A PowerShell script runs in its own window, which stays open so its output can be read.
    let (file, args) = match ext.as_str() {
        "ps1" => ("powershell.exe".to_string(), format!("-NoProfile -ExecutionPolicy Bypass -NoExit -File \"{}\"", path.display())),
        "bat" | "cmd" => ("cmd.exe".to_string(), format!("/k \"{}\"", path.display())),
        _ => (path.to_string_lossy().into_owned(), String::new()),
    };
    let verb = if admin { "runas" } else { "open" };
    // SAFETY: plain call with owned strings that live through it.
    let r = unsafe { ShellExecuteW(None, &HSTRING::from(verb), &HSTRING::from(file), &HSTRING::from(args), &HSTRING::from(dir), SW_SHOWNORMAL) };
    if r.0 as isize > 32 { Ok(()) } else { Err(format!("shell {}", r.0 as isize)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_moves_stay_on_the_desktop() {
        let desk = Path::new(r"C:\Users\u\Desktop");
        assert!(desktop_move_ok(desk, None, r"C:\Users\u\Desktop\Steam.lnk", r"C:\Users\u\Desktop\Ігри\Steam.lnk"));
        assert!(!desktop_move_ok(desk, None, r"C:\Users\u\Desktop\..\..\..\Windows\win.ini", r"C:\Users\u\Desktop\Ігри\win.ini"));
        assert!(!desktop_move_ok(desk, None, r"C:\Users\u\Desktop\a.txt", r"C:\Users\u\Desktop\x\..\..\a.txt"));
        assert!(!desktop_move_ok(desk, None, r"C:\Windows\a.txt", r"C:\Users\u\Desktop\x\a.txt"));
        assert!(!desktop_move_ok(desk, None, r"C:\Users\u\Desktop\a.txt", r"C:\Users\u\Desktop\x\y\a.txt"));
    }

    #[test]
    fn folder_names_cannot_escape() {
        assert_eq!(safe_rel("Mods/Maps").unwrap(), PathBuf::from("Mods\\Maps"));
        assert!(safe_rel("..\\Windows").is_none());
        assert!(safe_rel("C:\\x").is_none());
        assert!(safe_rel("a|b").is_none());
    }

    #[test]
    fn folders_are_made_and_undone() {
        let base = std::env::temp_dir().join(format!("delpheye-eye-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let made = mkdirs(&base, &["Mods/Maps".into(), "Mods/Skins".into(), "Saves".into()]).unwrap();
        assert_eq!(made.len(), 4);
        assert!(base.join("Mods").join("Skins").is_dir());
        assert_eq!(undo_mkdirs(&made), 4);
        assert!(!base.join("Mods").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn versions_of_one_thing_are_told() {
        assert_eq!(version_prefix("DelphEye-0.12.0").as_deref(), Some("DelphEye"));
        assert_eq!(version_prefix("DelphEye 0.2.0 release"), None);
        assert_eq!(version_prefix("Project v2.1").as_deref(), Some("Project"));
        assert_eq!(version_prefix("Лаба 4"), None);
        assert_eq!(version_prefix("1.0"), None);
    }

    #[test]
    fn shared_shortcuts_and_versions_join_the_plan() {
        let base = std::env::temp_dir().join(format!("delpheye-desk2-{}", std::process::id()));
        let (d, shared) = (base.join("me"), base.join("all"));
        let _ = std::fs::remove_dir_all(&base);
        for p in [&d, &shared, &d.join("App-1.0"), &d.join("App-1.1"), &d.join("Notes")] {
            std::fs::create_dir_all(p).unwrap();
        }
        std::fs::write(shared.join("Discord.lnk"), "x").unwrap();
        let plan = desktop_plan(&d, Some(&shared), &|g| g.to_string());
        assert!(plan.iter().any(|m| m.from.ends_with("Discord.lnk") && m.to.contains("chat")));
        assert_eq!(plan.iter().filter(|m| m.group == "versions").count(), 2);
        assert!(!plan.iter().any(|m| m.from.ends_with("Notes")));
        assert!(plan.iter().all(|m| desktop_move_ok(&d, Some(&shared), &m.from, &m.to)));
        let done = apply_moves(&plan);
        assert!(d.join("App — versions").join("App-1.1").is_dir());
        assert_eq!(undo_moves(&done), 3);
        assert!(shared.join("Discord.lnk").exists() && d.join("App-1.0").is_dir());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_desktop_is_grouped_and_put_back() {
        let d = std::env::temp_dir().join(format!("delpheye-desk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for f in ["Google Chrome.lnk", "Telegram.lnk", "report.docx", "Witcher 3.url"] {
            std::fs::write(d.join(f), if f.ends_with(".url") { "[InternetShortcut]\nURL=steam://rungameid/292030\n" } else { "x" }).unwrap();
        }
        let plan = desktop_plan(&d, None, &|g| g.to_string());
        let groups: Vec<&str> = plan.iter().map(|m| m.group.as_str()).collect();
        assert!(groups.contains(&"games") && groups.contains(&"browsers") && groups.contains(&"chat") && groups.contains(&"docs"), "{groups:?}");
        let done = apply_moves(&plan);
        assert_eq!(done.len(), 4);
        assert!(d.join("browsers").join("Google Chrome.lnk").exists());
        assert_eq!(undo_moves(&done), 4);
        assert!(d.join("Google Chrome.lnk").exists() && !d.join("browsers").exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
