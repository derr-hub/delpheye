//! The local mind: a Qwen3 model run by llama.cpp's own server, both downloaded once at the person's request
//! and kept in DelphEye's folder. It listens only on 127.0.0.1; nothing leaves the computer.
//!
//! Three sizes to choose from, by what the computer can carry: 4B (light, any PC), 8B (noticeably smarter,
//! wants a graphics card with 6 GB or 16 GB of memory) and 30B-A3B (much smarter; a "mixture of experts" that
//! uses only 3B at a time, so it runs from ordinary memory, wants 32 GB).

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub const PORT: u16 = 18792;
pub struct Model {
    pub id: &'static str,
    repo: &'static str,
    file: &'static str,
    /// Size of the file, GB (rounded), and the least memory the computer should have for it.
    pub gb: f32,
    pub need_ram_gb: u64,
    /// Extra server options: the experts of the 30B model stay in ordinary memory, the rest on the card.
    extra: &'static [&'static str],
}

pub const MODELS: [Model; 3] = [
    Model { id: "qwen3-4b", repo: "Qwen/Qwen3-4B-GGUF", file: "Qwen3-4B-Q4_K_M.gguf", gb: 2.5, need_ram_gb: 8, extra: &[] },
    Model { id: "qwen3-8b", repo: "Qwen/Qwen3-8B-GGUF", file: "Qwen3-8B-Q4_K_M.gguf", gb: 5.0, need_ram_gb: 16, extra: &[] },
    Model { id: "qwen3-30b-a3b", repo: "Qwen/Qwen3-30B-A3B-GGUF", file: "Qwen3-30B-A3B-Q4_K_M.gguf", gb: 18.6, need_ram_gb: 32, extra: &["--cpu-moe"] },
];
const CHOICE_KEY: &str = "eye_model";

fn model(id: &str) -> &'static Model {
    MODELS.iter().find(|m| m.id == id).unwrap_or(&MODELS[0])
}

fn url(m: &Model) -> String {
    format!("https://huggingface.co/{}/resolve/main/{}", m.repo, m.file)
}

/// A downloaded model file, whole (a broken or partial one is not counted).
fn present(d: &std::path::Path, m: &Model) -> Option<PathBuf> {
    let p = d.join(m.file);
    p.metadata().is_ok_and(|x| x.len() as f32 > m.gb * 0.9 * 1e9).then_some(p)
}

/// The model the person chose; the light one until they choose.
pub fn chosen(app: &AppHandle) -> &'static Model {
    model(&crate::watcher::kv_get(&app.state::<crate::journal::Journal>(), CHOICE_KEY).unwrap_or_default())
}

pub fn choose(app: &AppHandle, id: &str) {
    crate::watcher::kv_set(&app.state::<crate::journal::Journal>(), CHOICE_KEY, model(id).id);
}

/// Memory of the computer and of its strongest graphics card, GB.
fn hardware() -> (u64, u64) {
    let ram = sysinfo::System::new().ok().map(|mut s| {
        s.refresh_memory();
        s.total_memory() / 1_000_000_000
    });
    let vram = crate::monitor::gpu::adapters().first().filter(|g| !g.integrated).map_or(0, |g| g.vram / 1_000_000_000);
    (ram.unwrap_or(0), vram)
}

/// The best model this computer carries comfortably.
fn recommend(ram: u64, vram: u64) -> &'static str {
    if ram >= 30 {
        "qwen3-30b-a3b"
    } else if ram >= 15 || vram >= 6 {
        "qwen3-8b"
    } else {
        "qwen3-4b"
    }
}
const RELEASES: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10";

static SERVER: Mutex<Option<Child>> = Mutex::new(None);
/// The local server answers only with this key, made fresh each time DelphEye runs: a web page open in a
/// browser on this computer (or any other program) cannot use the model through 127.0.0.1.
static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub fn key() -> &'static str {
    KEY.get_or_init(crate::companion::token)
}

fn dir(app: &AppHandle) -> Option<PathBuf> {
    let d = app.path().app_local_data_dir().ok()?.join("ai");
    std::fs::create_dir_all(&d).ok()?;
    Some(d)
}

fn server_exe(d: &std::path::Path) -> Option<PathBuf> {
    walk(d, 0).into_iter().find(|p| p.file_name().is_some_and(|n| n.eq_ignore_ascii_case("llama-server.exe")))
}

fn walk(d: &std::path::Path, depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() && depth < 2 {
            out.extend(walk(&p, depth + 1));
        } else {
            out.push(p);
        }
    }
    out
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub server: bool,
    /// The chosen model is downloaded.
    pub model: bool,
    pub running: bool,
    pub model_mb: u64,
    pub chosen: String,
    pub recommended: String,
    pub ram_gb: u64,
    pub vram_gb: u64,
    pub models: Vec<ModelInfo>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub gb: f32,
    pub need_ram_gb: u64,
    pub installed: bool,
    /// The computer has the memory it wants.
    pub fits: bool,
}

pub fn status(app: &AppHandle) -> Status {
    let d = dir(app);
    let pick = chosen(app);
    let model = d.as_deref().and_then(|d| present(d, pick));
    let running = SERVER.lock().unwrap().as_mut().is_some_and(|c| c.try_wait().ok().flatten().is_none());
    let (ram, vram) = hardware();
    let models = MODELS
        .iter()
        .map(|m| ModelInfo { id: m.id.into(), gb: m.gb, need_ram_gb: m.need_ram_gb, installed: d.as_deref().is_some_and(|d| present(d, m).is_some()), fits: ram + 1 >= m.need_ram_gb })
        .collect();
    Status {
        server: d.as_deref().and_then(server_exe).is_some(),
        model: model.is_some(),
        running,
        model_mb: model.and_then(|p| p.metadata().ok()).map(|m| m.len() / 1_048_576).unwrap_or(0),
        chosen: pick.id.into(),
        recommended: recommend(ram, vram).into(),
        ram_gb: ram,
        vram_gb: vram,
        models,
    }
}

/// Downloads a file with progress and checks it against the SHA-256 its publisher states. A file that does
/// not match is deleted and never used: a changed or broken download cannot run.
fn fetch(app: &AppHandle, url: &str, to: &std::path::Path, part: &str, sha256: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    if sha256.len() != 64 {
        return Err("nohash".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_connect(Some(std::time::Duration::from_secs(20))).build().into();
    let mut resp = agent.get(url).header("User-Agent", "DelphEye").call().map_err(|e| e.to_string())?;
    let total: u64 = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).unwrap_or(0);
    let tmp = to.with_extension("part");
    let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    let mut body = resp.body_mut().with_config().limit(8_000_000_000).reader();
    let mut buf = vec![0u8; 1 << 20];
    let (mut done, mut told) = (0u64, 0u64);
    let mut hash = Sha256::new();
    loop {
        let n = body.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        hash.update(&buf[..n]);
        done += n as u64;
        if done - told > 4 << 20 {
            told = done;
            let _ = app.emit("eye-download", serde_json::json!({ "part": part, "done": done, "total": total }));
        }
    }
    drop(file);
    let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if !got.eq_ignore_ascii_case(sha256) {
        let _ = std::fs::remove_file(&tmp);
        return Err("hash".into());
    }
    std::fs::rename(&tmp, to).map_err(|e| e.to_string())
}

/// The SHA-256 Hugging Face states for a stored file: the "x-linked-etag" of its download address.
fn hf_sha256(url: &str) -> Result<String, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).build().into();
    let r = agent.head(url).header("User-Agent", "DelphEye").call().map_err(|e| e.to_string())?;
    r.headers()
        .get("x-linked-etag")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim_matches('"').to_string())
        .filter(|v| v.len() == 64)
        .ok_or_else(|| "nohash".to_string())
}

/// Gets llama.cpp's server (the Vulkan build, which uses any graphics card, falling back to the processor)
/// and the model. Emits "eye-download" as it goes.
pub fn install(app: &AppHandle) -> Result<(), String> {
    let d = dir(app).ok_or("dir")?;
    if server_exe(&d).is_none() {
        let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
        let mut r = agent.get(RELEASES).header("User-Agent", "DelphEye").call().map_err(|e| e.to_string())?;
        let rels: serde_json::Value = r.body_mut().read_json().map_err(|e| e.to_string())?;
        // The builds come as numbered releases ("b12847"); a release without files (a version tag) is skipped.
        let assets: Vec<serde_json::Value> = rels.as_array().into_iter().flatten().filter(|r| !r["draft"].as_bool().unwrap_or(false)).flat_map(|r| r["assets"].as_array().cloned().unwrap_or_default()).collect();
        // GitHub states each file's SHA-256 as "digest": "sha256:…". The first match is the newest build.
        let pick = |want: &str| {
            assets.iter().find(|a| a["name"].as_str().is_some_and(|n| n.starts_with("llama-") && n.contains(want) && n.ends_with(".zip"))).and_then(|a| Some((a["browser_download_url"].as_str()?.to_string(), a["digest"].as_str()?.strip_prefix("sha256:")?.to_string())))
        };
        let (url, sha) = pick("bin-win-vulkan-x64").or_else(|| pick("bin-win-cpu-x64")).ok_or("no build")?;
        if !url.starts_with("https://github.com/ggml-org/llama.cpp/releases/download/") {
            return Err("source".into());
        }
        let zip = d.join("llama.zip");
        fetch(app, &url, &zip, "server", &sha)?;
        // Windows' own tar opens zip files.
        let ok = Command::new("tar").args(["-xf", &zip.to_string_lossy(), "-C", &d.to_string_lossy()]).status().map_err(|e| e.to_string())?.success();
        let _ = std::fs::remove_file(&zip);
        if !ok || server_exe(&d).is_none() {
            return Err("unpack".into());
        }
    }
    let pick = chosen(app);
    if present(&d, pick).is_none() {
        let sha = hf_sha256(&url(pick))?;
        fetch(app, &url(pick), &d.join(pick.file), "model", &sha)?;
        // The other sizes are not needed any more: their gigabytes go back to the disk.
        stop();
        for m in MODELS.iter().filter(|m| m.id != pick.id) {
            let _ = std::fs::remove_file(d.join(m.file));
        }
    }
    Ok(())
}

/// Starts the server if it is not running; it listens on this computer only.
pub fn start(app: &AppHandle) -> Result<(), String> {
    let mut slot = SERVER.lock().unwrap();
    if slot.as_mut().is_some_and(|c| c.try_wait().ok().flatten().is_none()) {
        return Ok(());
    }
    let d = dir(app).ok_or("dir")?;
    let exe = server_exe(&d).ok_or("noserver")?;
    // The chosen model; while it is not downloaded yet, any other that is.
    let pick = std::iter::once(chosen(app)).chain(MODELS.iter()).find(|m| present(&d, m).is_some()).ok_or("nomodel")?;
    let model = d.join(pick.file);
    // A server left from an earlier run (DelphEye ended by force, or crashed) holds the port with that run's
    // key, so the Eye would be refused: it is ended first. Only our own server, by its exact file.
    end_orphans(&exe);
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // All layers on the graphics card first; when the card is too small the server stops at once, and it is
    // started again with fewer layers on the card, and at last on the processor alone (slower, but it works).
    for layers in ["99", "20", "0"] {
        let mut child = Command::new(&exe)
            .args(["-m", &model.to_string_lossy(), "--host", "127.0.0.1", "--port", &PORT.to_string(), "-ngl", layers, "-c", "8192", "--jinja", "--alias", "local", "--api-key", key()])
            .args(pick.extra)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_secs(4));
        if child.try_wait().ok().flatten().is_none() {
            crate::errlog::write("eye", &format!("local model {} started with {layers} layers on the card", pick.id));
            *slot = Some(child);
            return Ok(());
        }
        crate::errlog::write("eye", &format!("local model {} stopped with {layers} layers on the card", pick.id));
    }
    Err("nostart".into())
}

fn end_orphans(exe: &std::path::Path) {
    let Ok(mut sys) = sysinfo::System::new() else { return };
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always));
    let mut ended = false;
    for p in sys.processes().values() {
        if p.exe().is_some_and(|e| same_server(e, exe)) && p.kill() {
            ended = true;
        }
    }
    if ended {
        // The port is free a moment after the process is gone.
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
}

pub fn stop() {
    if let Some(mut c) = SERVER.lock().unwrap().take() {
        let _ = c.kill();
    }
}

/// Removes the server and the model.
pub fn remove(app: &AppHandle) {
    stop();
    if let Some(d) = dir(app) {
        let _ = std::fs::remove_dir_all(d);
    }
}

/// The same server file, compared by its last three parts ("<app folder>\ai\llama-server.exe"): Windows may show
/// a packaged app's data folder under a redirected path, so the full paths can differ for one and the same file.
fn same_server(a: &std::path::Path, b: &std::path::Path) -> bool {
    let tail = |p: &std::path::Path| p.components().rev().take(3).map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect::<Vec<_>>();
    let (x, y) = (tail(a), tail(b));
    x.len() == 3 && x == y
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_redirected_path_is_the_same_server() {
        let real = std::path::Path::new(r"C:\Users\u\AppData\Local\Packages\X\LocalCache\Local\com.delpheye.app\ai\llama-server.exe");
        let seen = std::path::Path::new(r"C:\Users\u\AppData\Local\com.delpheye.app\ai\llama-server.exe");
        assert!(same_server(real, seen));
        assert!(!same_server(std::path::Path::new(r"C:\Other\ai\llama-server.exe"), seen));
    }
}
