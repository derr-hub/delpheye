//! Where things are: games from every library this computer has, installed programs, and the folders their
//! mods and saves live in. Only looked at, never changed.

use std::path::{Path, PathBuf};

use serde::Serialize;
use winreg::RegKey;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    pub path: String,
    /// "steam", "epic", "gog", "program", "documents", "appdata", "workshop".
    pub source: &'static str,
    /// "game", "program", "mods", "saves", "config".
    pub kind: &'static str,
}

/// Words of a name, lower case, without punctuation: "The Witcher 3: Wild Hunt" → witcher, 3, wild, hunt.
pub fn words(s: &str) -> Vec<String> {
    const SKIP: [&str; 6] = ["the", "of", "and", "a", "edition", "game"];
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty() && !SKIP.contains(w))
        .map(str::to_string)
        .collect()
}

/// How well a name answers a query, 0..1: every word of the query should be in the name (or start one).
pub fn score(query: &str, name: &str) -> f64 {
    let q = words(query);
    if q.is_empty() {
        return 0.0;
    }
    let n = words(name);
    let joined = n.concat();
    let hit = q.iter().filter(|w| n.iter().any(|x| x == *w || x.starts_with(w.as_str()) || (w.len() >= 4 && x.contains(w.as_str()))) || joined.contains(w.as_str())).count();
    // Initials too: "bfme" for "Battle for Middle-earth".
    let initials: String = s_initials(name);
    let by_initials = q.len() == 1 && q[0].len() >= 3 && initials.starts_with(&q[0]);
    let base = hit as f64 / q.len() as f64;
    if by_initials { base.max(0.8) } else { base * (0.75 + 0.25 * (q.len() as f64 / n.len().max(1) as f64).min(1.0)) }
}

fn s_initials(name: &str) -> String {
    name.split(|c: char| !c.is_alphanumeric()).filter_map(|w| w.chars().next()).flat_map(char::to_lowercase).collect()
}

fn steam_root() -> Option<PathBuf> {
    let k = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Valve\Steam").ok()?;
    let p: String = k.get_value("SteamPath").ok()?;
    Some(PathBuf::from(p.replace('/', "\\")))
}

/// Every Steam library: the main one and those listed in libraryfolders.vdf.
fn steam_libraries() -> Vec<PathBuf> {
    let Some(root) = steam_root() else { return Vec::new() };
    let mut out = vec![root.clone()];
    if let Ok(text) = std::fs::read_to_string(root.join("steamapps").join("libraryfolders.vdf")) {
        for line in text.lines() {
            let l = line.trim();
            if let Some(rest) = l.strip_prefix("\"path\"") {
                let p = rest.trim().trim_matches('"').replace("\\\\", "\\");
                let p = PathBuf::from(p);
                if !out.contains(&p) {
                    out.push(p);
                }
            }
        }
    }
    out.into_iter().filter(|p| p.join("steamapps").is_dir()).collect()
}

fn acf_field(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|l| {
        let l = l.trim();
        let rest = l.strip_prefix(&format!("\"{key}\""))?;
        Some(rest.trim().trim_matches('"').to_string())
    })
}

/// Steam games with their folder and, when there is one, their Workshop folder (where Steam keeps mods).
fn steam_games() -> Vec<(Place, Option<PathBuf>)> {
    let mut out = Vec::new();
    for lib in steam_libraries() {
        let apps = lib.join("steamapps");
        for e in std::fs::read_dir(&apps).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.starts_with("appmanifest_") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
            let (Some(title), Some(dir), Some(id)) = (acf_field(&text, "name"), acf_field(&text, "installdir"), acf_field(&text, "appid")) else { continue };
            let path = apps.join("common").join(dir);
            if !path.is_dir() {
                continue;
            }
            let workshop = apps.join("workshop").join("content").join(&id);
            out.push((Place { name: title, path: path.to_string_lossy().into_owned(), source: "steam", kind: "game" }, workshop.is_dir().then_some(workshop)));
        }
    }
    out
}

/// An installed game with what its launcher says about it: size on disk and, for Steam, its app id.
#[derive(Clone, Debug)]
pub struct Game {
    pub name: String,
    pub path: PathBuf,
    /// "steam", "epic" or "gog".
    pub source: &'static str,
    pub appid: Option<String>,
    /// From the launcher's own records; `None` when it does not say (the folder is then measured).
    pub bytes: Option<u64>,
    /// When the launcher says it was last played (Steam keeps this), unix seconds.
    pub last_played: Option<i64>,
    /// When it was installed or last updated: a game that just arrived is not advice material.
    pub installed: Option<i64>,
}

/// When a folder was made, unix seconds.
fn created(p: &Path) -> Option<i64> {
    p.metadata().ok()?.created().ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs() as i64)
}

/// Every game the launchers on this computer have installed.
pub fn installed_games() -> Vec<Game> {
    let mut out = Vec::new();
    for lib in steam_libraries() {
        let apps = lib.join("steamapps");
        for e in std::fs::read_dir(&apps).into_iter().flatten().flatten() {
            if !e.file_name().to_string_lossy().starts_with("appmanifest_") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
            let (Some(name), Some(dir)) = (acf_field(&text, "name"), acf_field(&text, "installdir")) else { continue };
            let path = apps.join("common").join(dir);
            if path.is_dir() {
                let num = |k: &str| acf_field(&text, k).and_then(|s| s.parse::<i64>().ok()).filter(|t| *t > 0);
                let installed = num("LastUpdated").max(created(&path));
                out.push(Game { name, path, source: "steam", appid: acf_field(&text, "appid"), bytes: acf_field(&text, "SizeOnDisk").and_then(|s| s.parse().ok()).filter(|b| *b > 0), last_played: num("LastPlayed"), installed });
            }
        }
    }
    let epic = PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into())).join(r"Epic\EpicGamesLauncher\Data\Manifests");
    for e in std::fs::read_dir(epic).into_iter().flatten().flatten() {
        let Some(v) = std::fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) else { continue };
        let Some(path) = v["InstallLocation"].as_str().map(PathBuf::from).filter(|p| p.is_dir()) else { continue };
        let installed = created(&path);
        out.push(Game { name: v["DisplayName"].as_str().unwrap_or("?").to_string(), path, source: "epic", appid: None, bytes: v["InstallSize"].as_u64().filter(|b| *b > 0), last_played: None, installed });
    }
    for p in gog_games() {
        let path = PathBuf::from(p.path);
        let installed = created(&path);
        out.push(Game { name: p.name, path, source: "gog", appid: None, bytes: None, last_played: None, installed });
    }
    // Steam lists its main library again among the libraries, sometimes spelled differently: one game once.
    let mut seen = std::collections::HashSet::new();
    out.retain(|g| seen.insert(std::fs::canonicalize(&g.path).unwrap_or_else(|_| g.path.clone()).to_string_lossy().to_lowercase()));
    out
}

fn epic_games() -> Vec<Place> {
    let dir = PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into())).join(r"Epic\EpicGamesLauncher\Data\Manifests");
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(e.path()).ok()?).ok()?;
            let path = v["InstallLocation"].as_str()?.to_string();
            Path::new(&path).is_dir().then(|| Place { name: v["DisplayName"].as_str().unwrap_or("?").to_string(), path, source: "epic", kind: "game" })
        })
        .collect()
}

fn gog_games() -> Vec<Place> {
    let mut out = Vec::new();
    for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
        let Ok(list) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(r"SOFTWARE\GOG.com\Games", KEY_READ | view) else { continue };
        for id in list.enum_keys().flatten() {
            let Ok(k) = list.open_subkey_with_flags(&id, KEY_READ | view) else { continue };
            let (Ok(name), Ok(path)) = (k.get_value::<String, _>("gameName"), k.get_value::<String, _>("path")) else { continue };
            if Path::new(&path).is_dir() && !out.iter().any(|p: &Place| p.path == path) {
                out.push(Place { name, path, source: "gog", kind: "game" });
            }
        }
    }
    out
}

/// Installed programs with a folder, from the uninstall lists.
fn programs() -> Vec<Place> {
    const UNINSTALL: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
    let mut out: Vec<Place> = Vec::new();
    for (hive, view) in [(HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY), (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY), (HKEY_CURRENT_USER, 0)] {
        let Ok(list) = RegKey::predef(hive).open_subkey_with_flags(UNINSTALL, KEY_READ | view) else { continue };
        for id in list.enum_keys().flatten() {
            let Ok(k) = list.open_subkey_with_flags(&id, KEY_READ | view) else { continue };
            let Ok(name) = k.get_value::<String, _>("DisplayName") else { continue };
            let place: String = k.get_value("InstallLocation").unwrap_or_default();
            let place = place.trim().trim_matches('"').trim_end_matches('\\').to_string();
            if place.len() > 3 && Path::new(&place).is_dir() && !out.iter().any(|p| p.path.eq_ignore_ascii_case(&place)) {
                out.push(Place { name, path: place, source: "program", kind: "program" });
            }
        }
    }
    out
}

/// Folders named after a game or program in Documents\My Games, Documents, AppData: saves, configs, mods.
fn user_folders(query: &str) -> Vec<Place> {
    let Some(d) = crate::system::Dirs::real() else { return Vec::new() };
    let docs = super::context::known_documents().unwrap_or_else(|| d.home.join("Documents"));
    let mut out = Vec::new();
    for (root, source) in [(docs.join("My Games"), "documents"), (docs.clone(), "documents"), (d.roaming.clone(), "appdata"), (d.local.clone(), "appdata")] {
        for e in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if score(query, &name) >= 0.75 {
                out.push(Place { name: name.clone(), path: e.path().to_string_lossy().into_owned(), source, kind: "saves" });
            }
        }
    }
    out
}

const MOD_DIRS: [&str; 9] = ["mods", "mod", "addons", "plugins", "workshop", "data\\mods", "bepinex\\plugins", "_mods", "modding"];

/// Mod folders inside a game folder, not deeper than three levels.
fn mod_folders(base: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut look = vec![(base.to_path_buf(), 0)];
    let mut seen = 0;
    while let Some((d, depth)) = look.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            seen += 1;
            if seen > 4000 {
                return out;
            }
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let p = e.path();
            let rel = p.strip_prefix(base).map(|r| r.to_string_lossy().to_lowercase()).unwrap_or_default();
            let name = e.file_name().to_string_lossy().to_lowercase();
            if MOD_DIRS.iter().any(|m| name == *m || rel.ends_with(m)) {
                out.push(p.clone());
            } else if depth < 2 {
                look.push((p, depth + 1));
            }
        }
    }
    out
}

/// Folders of programs the time machine saw running, as (name, folder): they count even when no launcher
/// knows them (a game unpacked into Downloads, say).
pub fn recorded(extra: &[(String, String)], query: &str) -> Vec<Place> {
    let mut out: Vec<Place> = Vec::new();
    for (name, dir) in extra {
        if score(query, name) >= 0.6 && Path::new(dir).is_dir() && !out.iter().any(|p| p.path.eq_ignore_ascii_case(dir)) {
            out.push(Place { name: name.clone(), path: dir.clone(), source: "recorded", kind: "game" });
        }
    }
    out
}

/// Games and programs matching a query, best first.
pub fn find(query: &str) -> Vec<Place> {
    let mut all: Vec<(f64, Place)> = Vec::new();
    for (p, _) in steam_games() {
        all.push((score(query, &p.name), p));
    }
    for p in epic_games().into_iter().chain(gog_games()).chain(programs()) {
        all.push((score(query, &p.name), p));
    }
    let mut out: Vec<(f64, Place)> = all.into_iter().filter(|(s, _)| *s >= 0.6).collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut places: Vec<Place> = Vec::new();
    for (_, p) in out {
        if !places.iter().any(|x| x.path.eq_ignore_ascii_case(&p.path)) {
            places.push(p);
        }
    }
    places.extend(user_folders(query));
    places.truncate(12);
    places
}

/// Where the mods of a game are: folders inside the game, its Workshop, and its folders in Documents.
pub fn mods(query: &str, extra: &[(String, String)]) -> Vec<Place> {
    let mut out: Vec<Place> = Vec::new();
    let mut push = |p: Place| {
        if !out.iter().any(|x| x.path.eq_ignore_ascii_case(&p.path)) {
            out.push(p);
        }
    };
    let mut games: Vec<(f64, Place, Option<PathBuf>)> = steam_games().into_iter().map(|(p, w)| (score(query, &p.name), p, w)).collect();
    games.extend(epic_games().into_iter().chain(gog_games()).map(|p| (score(query, &p.name), p, None)));
    games.retain(|g| g.0 >= 0.6);
    games.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (_, game, workshop) in games.into_iter().take(2) {
        if let Some(w) = workshop {
            push(Place { name: format!("{} · Steam Workshop", game.name), path: w.to_string_lossy().into_owned(), source: "workshop", kind: "mods" });
        }
        for m in mod_folders(Path::new(&game.path)) {
            push(Place { name: game.name.clone(), path: m.to_string_lossy().into_owned(), source: game.source, kind: "mods" });
        }
        push(game);
    }
    for game in recorded(extra, query).into_iter().take(2) {
        // A game unpacked by hand: its mods sit next to it or one level up.
        let base = Path::new(&game.path);
        for b in [Some(base), base.parent()].into_iter().flatten() {
            for m in mod_folders(b) {
                push(Place { name: game.name.clone(), path: m.to_string_lossy().into_owned(), source: "recorded", kind: "mods" });
            }
        }
        push(game);
    }
    for f in user_folders(query) {
        for m in mod_folders(Path::new(&f.path)) {
            push(Place { name: f.name.clone(), path: m.to_string_lossy().into_owned(), source: f.source, kind: "mods" });
        }
        push(f);
    }
    out.truncate(12);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_matched_by_words_and_initials() {
        assert!(score("witcher", "The Witcher 3: Wild Hunt") >= 0.6);
        assert!(score("witcher 3", "The Witcher 3: Wild Hunt") >= 0.6);
        assert!(score("bfme", "Battle for Middle Earth") >= 0.6);
        assert!(score("cyberpunk", "The Witcher 3: Wild Hunt") < 0.6);
        assert_eq!(acf_field("\"appid\"\t\t\"292030\"\n\"name\"\t\t\"The Witcher 3\"", "name").as_deref(), Some("The Witcher 3"));
    }
}
