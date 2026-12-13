//! The shield against encryption: ransomware is recognised by what it does, not by bait files. Windows tells
//! DelphEye of every change in the person's own folders (Desktop, Documents, Pictures, Music, Videos,
//! Downloads); a file whose content no longer matches its type — a photo that no longer begins like a photo, a
//! text that turned into noise — is a broken file. Many broken files within half a minute, or many files
//! renamed to one new ending, is the pattern of encryption.
//!
//! Cloud placeholders (OneDrive "online only") are never opened, so watching never downloads anything, and a
//! file still being written is looked at again before it counts. On the pattern the busiest writer is
//! paused when the Guard may act by itself; the person decides on the Protection page.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Manager};

/// Files that broke within the window before it counts as encryption.
const BROKEN: usize = 6;
/// Files renamed to one new ending within the window.
const RENAMED: usize = 15;
const WINDOW: Duration = Duration::from_secs(30);
/// After an alarm, the same pattern is not told again for ten minutes.
const QUIET: Duration = Duration::from_secs(600);

static WATCHING: AtomicU32 = AtomicU32::new(0);
static LAST: AtomicI64 = AtomicI64::new(0);
static STARTED: AtomicBool = AtomicBool::new(false);
static ROOTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// How many of the person's folders are watched.
    pub folders: u32,
    pub roots: Vec<String>,
    /// When the pattern was last seen (unix seconds), 0 never.
    pub last: i64,
}

pub fn status() -> Status {
    Status { folders: WATCHING.load(Ordering::Relaxed), roots: ROOTS.lock().unwrap().clone(), last: LAST.load(Ordering::Relaxed) }
}

/// The beginning a file of this type must have; None for types without a fixed beginning.
fn magic_ok(ext: &str, head: &[u8]) -> Option<bool> {
    let starts = |m: &[u8]| head.starts_with(m);
    Some(match ext {
        "jpg" | "jpeg" | "jfif" => starts(&[0xFF, 0xD8, 0xFF]),
        "png" => starts(&[0x89, b'P', b'N', b'G']),
        "gif" => starts(b"GIF8"),
        "bmp" => starts(b"BM"),
        "tif" | "tiff" => starts(b"II*\0") || starts(b"MM\0*"),
        "webp" => starts(b"RIFF") && head.get(8..12) == Some(b"WEBP"),
        "psd" => starts(b"8BPS"),
        "pdf" => head.windows(4).take(1024).any(|w| w == b"%PDF"),
        "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "zip" | "epub" => starts(b"PK\x03\x04") || starts(b"PK\x05\x06") || starts(b"PK\x07\x08"),
        "doc" | "xls" | "ppt" | "msg" => starts(&[0xD0, 0xCF, 0x11, 0xE0]),
        "7z" => starts(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]),
        "rar" => starts(b"Rar!"),
        "mp3" => starts(b"ID3") || (head.len() > 1 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0),
        "flac" => starts(b"fLaC"),
        "ogg" | "opus" => starts(b"OggS"),
        "wav" | "avi" => starts(b"RIFF"),
        "mp4" | "m4a" | "m4v" | "mov" | "heic" | "3gp" => head.get(4..8) == Some(b"ftyp"),
        "mkv" | "webm" => starts(&[0x1A, 0x45, 0xDF, 0xA3]),
        _ => return None,
    })
}

/// Plain text kinds: no fixed beginning, but never noise.
fn is_text(ext: &str) -> bool {
    matches!(ext, "txt" | "csv" | "md" | "json" | "xml" | "html" | "htm" | "rtf" | "ini" | "log" | "srt")
}

/// Bits of information per byte: about 4–5 for text, close to 8 for encrypted (or packed) data.
pub fn entropy(data: &[u8]) -> f64 {
    if data.is_empty() {
        return 0.0;
    }
    let mut counts = [0u32; 256];
    for b in data {
        counts[*b as usize] += 1;
    }
    let n = data.len() as f64;
    counts.iter().filter(|c| **c > 0).map(|c| { let p = *c as f64 / n; -p * p.log2() }).sum()
}

/// Whether the beginning of a file says it was encrypted: a type with a known beginning that lost it, or text
/// turned into noise. A beginning of zeros (a file still being written) never counts.
pub fn looks_encrypted(ext: &str, head: &[u8]) -> bool {
    if head.len() < 64 || head.iter().take(64).all(|b| *b == 0) {
        return false;
    }
    match magic_ok(ext, head) {
        Some(true) => false,
        Some(false) => entropy(head) > 7.0,
        None => is_text(ext) && entropy(head) > 7.3,
    }
}

/// A new ending added on top of a real one ("photo.jpg" → "photo.jpg.locked"): the new ending, if so.
pub fn appended(old: &str, new: &str) -> Option<String> {
    let rest = new.strip_prefix(old)?.strip_prefix('.')?;
    let ext = rest.to_lowercase();
    let ordinary = ["tmp", "bak", "part", "crdownload", "download", "old", "orig", "backup", "partial", "!ut", "lnk", "url"];
    (!ext.is_empty() && ext.len() <= 24 && !ext.contains(['\\', '/']) && !ordinary.contains(&ext.as_str())).then_some(ext)
}

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Cloud placeholders and offline files are not opened: reading them would download them.
fn readable(p: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
    match std::fs::metadata(p) {
        Ok(m) => m.is_file() && m.len() >= 64 && m.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) == 0,
        Err(_) => false,
    }
}

fn head(p: &Path) -> Option<Vec<u8>> {
    use std::os::windows::fs::OpenOptionsExt;
    // Shared for reading, writing and deleting: the watcher never stands in anybody's way.
    let mut f = std::fs::OpenOptions::new().read(true).share_mode(0x7).open(p).ok()?;
    let mut buf = vec![0u8; 4096];
    let n = f.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(buf)
}

/// Folders inside the person's folders that change in bulk by design and are not their documents.
fn skipped(low: &str) -> bool {
    ["\\node_modules\\", "\\.git\\", "\\appdata\\", "\\$recycle.bin\\", "\\.vs\\", "\\target\\", "\\__pycache__\\", "delpheye"].iter().any(|s| low.contains(s))
}

enum Change {
    Written(PathBuf),
    Renamed { from: String, to: PathBuf },
}

/// Starts the watch over the person's folders, once.
pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let (tx, rx) = channel::<Change>();
    let roots = crate::eye::context::user_folders();
    *ROOTS.lock().unwrap() = roots.iter().map(|r| r.display().to_string()).collect();
    for root in roots {
        let tx = tx.clone();
        std::thread::spawn(move || watch(root, tx));
    }
    std::thread::spawn(move || judge(app, rx));
}

/// Reads Windows' change notices for one folder tree, for the life of the app.
fn watch(root: PathBuf, tx: Sender<Change>) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_ACTION_ADDED, FILE_ACTION_MODIFIED, FILE_ACTION_RENAMED_NEW_NAME, FILE_ACTION_RENAMED_OLD_NAME, FILE_FLAG_BACKUP_SEMANTICS, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_INFORMATION, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, ReadDirectoryChangesW};
    use windows::core::HSTRING;
    // SAFETY: a folder handle opened for change notices and closed when the loop ends.
    let Ok(h) = (unsafe { CreateFileW(&HSTRING::from(root.as_os_str()), FILE_LIST_DIRECTORY.0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, None) }) else {
        crate::errlog::write("ransom", &format!("cannot watch {}", root.display()));
        return;
    };
    WATCHING.fetch_add(1, Ordering::Relaxed);
    // u64 for the alignment FILE_NOTIFY_INFORMATION needs.
    let mut buf = vec![0u64; 8192];
    let mut renamed_from: Option<String> = None;
    loop {
        let mut got = 0u32;
        // SAFETY: a buffer we own, read synchronously (no OVERLAPPED), so it stays put for the call.
        let ok = unsafe { ReadDirectoryChangesW(h, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, true, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE, Some(&mut got), None, None) };
        if ok.is_err() {
            break;
        }
        if got == 0 {
            // The buffer overflowed: too many changes at once. The next notices still come.
            continue;
        }
        let base = buf.as_ptr() as *const u8;
        let mut offset = 0usize;
        loop {
            // SAFETY: Windows wrote a chain of records into the buffer; each says where the next one starts.
            let info = unsafe { &*(base.add(offset) as *const FILE_NOTIFY_INFORMATION) };
            let len = info.FileNameLength as usize / 2;
            // SAFETY: the name follows the record, `len` UTF-16 units long.
            let name = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(info.FileName.as_ptr(), len) });
            let path = root.join(&name);
            let change = match info.Action {
                a if a == FILE_ACTION_RENAMED_OLD_NAME => {
                    renamed_from = Some(name);
                    None
                }
                a if a == FILE_ACTION_RENAMED_NEW_NAME => renamed_from.take().map(|from| Change::Renamed { from, to: path }),
                a if a == FILE_ACTION_ADDED || a == FILE_ACTION_MODIFIED => Some(Change::Written(path)),
                _ => None,
            };
            if let Some(c) = change {
                if tx.send(c).is_err() {
                    // SAFETY: our handle.
                    unsafe {
                        let _ = CloseHandle(h);
                    }
                    return;
                }
            }
            if info.NextEntryOffset == 0 {
                break;
            }
            offset += info.NextEntryOffset as usize;
        }
    }
    WATCHING.fetch_sub(1, Ordering::Relaxed);
    // SAFETY: our handle.
    unsafe {
        let _ = CloseHandle(h);
    }
}

/// Turns the stream of changes into a verdict.
fn judge(app: AppHandle, rx: Receiver<Change>) {
    let mut due: HashMap<PathBuf, Instant> = HashMap::new();
    let mut broken: VecDeque<(Instant, PathBuf)> = VecDeque::new();
    let mut renames: VecDeque<(Instant, String)> = VecDeque::new();
    let mut quiet_until: Option<Instant> = None;
    let mut sys: Option<System> = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Change::Written(p)) => {
                let low = p.to_string_lossy().to_lowercase();
                let ext = ext_of(&p);
                if !skipped(&low) && (magic_ok(&ext, b"").is_some() || is_text(&ext)) {
                    // Looked at once it has been still for a moment.
                    due.insert(p, Instant::now() + Duration::from_millis(1500));
                }
            }
            Ok(Change::Renamed { from, to }) => {
                let low = to.to_string_lossy().to_lowercase();
                let from_name = Path::new(&from).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(from);
                let to_name = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                if !skipped(&low) {
                    if let Some(ext) = appended(&from_name, &to_name) {
                        renames.push_back((Instant::now(), ext));
                    }
                    due.insert(to, Instant::now() + Duration::from_millis(1500));
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => return,
        }
        let now = Instant::now();
        // A big copy can queue thousands of files: a few hundred looks per pass at most.
        let ready: Vec<PathBuf> = due.iter().filter(|(_, t)| **t <= now).map(|(p, _)| p.clone()).take(300).collect();
        for p in ready {
            due.remove(&p);
            if !readable(&p) {
                continue;
            }
            // Still being written: looked at again a bit later.
            let fresh = std::fs::metadata(&p).and_then(|m| m.modified()).ok().and_then(|m| m.elapsed().ok()).is_some_and(|e| e < Duration::from_millis(800));
            if fresh {
                due.insert(p, now + Duration::from_secs(2));
                continue;
            }
            if head(&p).is_some_and(|h| looks_encrypted(&ext_of(&p), &h)) && !broken.iter().any(|(_, b)| *b == p) {
                broken.push_back((now, p));
            }
        }
        while broken.front().is_some_and(|(t, _)| now.duration_since(*t) > WINDOW) {
            broken.pop_front();
        }
        while renames.front().is_some_and(|(t, _)| now.duration_since(*t) > WINDOW) {
            renames.pop_front();
        }
        if quiet_until.is_some_and(|q| now < q) {
            continue;
        }
        let mut by_ext: HashMap<&str, usize> = HashMap::new();
        for (_, e) in &renames {
            *by_ext.entry(e.as_str()).or_default() += 1;
        }
        let (top_ext, top_n) = by_ext.iter().max_by_key(|(_, n)| **n).map(|(e, n)| (e.to_string(), *n)).unwrap_or_default();
        let alarm = broken.len() >= BROKEN || top_n >= RENAMED || (broken.len() >= 3 && top_n >= 5);
        if !alarm {
            continue;
        }
        quiet_until = Some(now + QUIET);
        let files: Vec<String> = broken.iter().map(|(_, p)| p.display().to_string()).collect();
        if sys.is_none() {
            sys = System::new().ok();
        }
        alarm_raised(&app, sys.as_mut(), &files, &top_ext, broken.len().max(top_n));
        broken.clear();
        renames.clear();
    }
}

/// The process writing the most right now, other than DelphEye, Windows' own and browsers (a download is
/// not encryption, and pausing a browser or the shell would only confuse).
fn busiest_writer(sys: &mut System) -> Option<(u32, String, String)> {
    let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet).with_cmd(UpdateKind::OnlyIfNotSet).with_disk_usage();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    std::thread::sleep(Duration::from_millis(1200));
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let windows = crate::system::Dirs::real().map(|d| d.windows.display().to_string().to_lowercase()).unwrap_or_else(|| r"c:\windows".into());
    let never: HashSet<&str> = ["explorer.exe", "onedrive.exe", "msedge.exe", "chrome.exe", "firefox.exe", "opera.exe", "brave.exe", "msedgewebview2.exe", "searchindexer.exe", "msmpeng.exe", "dropbox.exe", "googledrivefs.exe"].into_iter().collect();
    sys.processes()
        .iter()
        .filter(|(pid, p)| {
            let name = p.name().to_string_lossy().to_lowercase();
            let exe = p.exe().map(|e| e.display().to_string().to_lowercase()).unwrap_or_default();
            !never.contains(name.as_str()) && !exe.starts_with(&windows) && !super::guard::ours(pid.as_u32(), sys) && !name.contains("delpheye")
        })
        .map(|(pid, p)| (pid.as_u32(), p.disk_usage().written_bytes, p))
        .filter(|(_, w, _)| *w >= 2 * 1024 * 1024)
        .max_by_key(|(_, w, _)| *w)
        .map(|(pid, _, p)| (pid, p.name().to_string_lossy().into_owned(), p.cmd().iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" ")))
}

fn alarm_raised(app: &AppHandle, sys: Option<&mut System>, files: &[String], ext: &str, n: usize) {
    if !crate::settings::on(&app.state::<crate::journal::Journal>(), "shield_ransom") {
        return;
    }
    LAST.store(crate::timeline::now(), Ordering::Relaxed);
    // The whole list, for putting the files back from a snapshot later.
    super::rollback::keep(files, ext);
    let culprit = sys.and_then(busiest_writer);
    let paused = match &culprit {
        Some((pid, name, cmd)) if super::guard::auto(app) && crate::modules::may(&app.state::<crate::journal::Journal>(), "ransom", "process.pause") => super::guard::hold(app, *pid, name, cmd, "ransomware"),
        _ => false,
    };
    let name = culprit.as_ref().map(|c| c.1.clone()).unwrap_or_default();
    super::guard::record(app, json!({ "action": "ransom", "name": name, "files": n, "ext": ext, "paused": paused, "sample": files.iter().take(5).collect::<Vec<_>>() }));
    crate::errlog::write("ransom", &format!("pattern: {n} files, ending '{ext}', writer '{name}', paused {paused}"));
    let who_uk = if name.is_empty() { "Хто це робить — не видно.".to_string() } else if paused { format!("Призупинено «{name}»: вирішуй на сторінці «Захист» — продовжити чи завершити.") } else { format!("Найбільше пише «{name}». Перевір його на сторінці «Захист».") };
    let who_en = if name.is_empty() { "Which program does it is not clear.".to_string() } else if paused { format!("“{name}” is paused: decide on the Protection page — continue or end it.") } else { format!("“{name}” writes the most. Check it on the Protection page.") };
    super::guard::tell(
        app,
        "risk",
        ("Схоже на шифрувальника".into(), format!("За пів хвилини зіпсовано або перейменовано {n} твоїх файлів. {who_uk}")),
        ("This looks like ransomware".into(), format!("{n} of your files were scrambled or renamed within half a minute. {who_en}")),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_real_photo_is_not_encrypted() {
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg.extend((0..2000u32).map(|i| (i * 7 % 251) as u8));
        assert!(!looks_encrypted("jpg", &jpg));
    }

    #[test]
    fn noise_in_a_photo_is() {
        // A cheap stand-in for encrypted bytes: a well-mixed sequence.
        let mut x: u32 = 12345;
        let noise: Vec<u8> = (0..4096).map(|_| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; (x & 0xFF) as u8 }).collect();
        assert!(entropy(&noise) > 7.5);
        assert!(looks_encrypted("jpg", &noise));
        assert!(looks_encrypted("docx", &noise));
        assert!(looks_encrypted("txt", &noise));
        // A file still being written (zeros) never counts.
        assert!(!looks_encrypted("jpg", &[0u8; 4096]));
    }

    #[test]
    fn text_is_low_entropy() {
        let text = "Це звичайний текст документа, який людина написала сама. ".repeat(60);
        assert!(!looks_encrypted("txt", text.as_bytes()));
        // A type with no known beginning and not text is never judged.
        assert!(!looks_encrypted("blend", &[1u8; 4096]));
    }

    #[test]
    fn appended_endings() {
        assert_eq!(appended("photo.jpg", "photo.jpg.locked").as_deref(), Some("locked"));
        assert_eq!(appended("report.docx", "report.docx.8xk2a").as_deref(), Some("8xk2a"));
        assert_eq!(appended("a.zip", "a.zip.part"), None);
        assert_eq!(appended("a.zip", "b.zip.locked"), None);
    }
}
