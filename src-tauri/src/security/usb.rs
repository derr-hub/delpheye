//! USB devices: what is plugged in, and what is new. A "flash drive" that turns out to be a keyboard typing
//! commands (BadUSB) or a USB network card that reroutes the traffic is how a computer is attacked from its
//! own ports; both are told the first time they appear. Flash drives and phones are noted, other devices only
//! recorded. Devices are recognised by maker and model, so the same mouse in another port is not "new".

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager};
use windows::Win32::Devices::DeviceAndDriverInstallation::*;
use windows::core::{HSTRING, PCWSTR};

use crate::journal::Journal;

const KEY: &str = "usb_known";
static STARTED: AtomicBool = AtomicBool::new(false);
static PRESENT: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub name: String,
    /// Windows' class: Keyboard, Mouse, DiskDrive, WPD (phones), Net, Image, Media…
    pub class: String,
    pub first: i64,
    pub last: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub watching: bool,
    /// Plugged in now, newest first.
    pub present: Vec<(String, Device)>,
    /// Seen for the first time in the last day.
    pub new_today: usize,
    pub known: usize,
}

/// What kind of risk a new device of this class is: "warn" (can type or reroute), "info" (storage), or none.
pub fn concern(class: &str, id: &str) -> Option<&'static str> {
    let c = class.to_lowercase();
    let id = id.to_uppercase();
    // A laptop's own keyboard sits on ACPI or I2C, never on USB: only keyboards on USB or HID-over-USB count.
    if c == "keyboard" && (id.starts_with("HID\\VID_") || id.starts_with("USB\\")) {
        return Some("warn");
    }
    if c == "net" && id.starts_with("USB\\") {
        return Some("warn");
    }
    if c == "diskdrive" || c == "wpd" || id.starts_with("USBSTOR\\") {
        return Some("info");
    }
    None
}

/// The device's model, without the part that changes with the port: "USB\VID_046D&PID_C52B\5&2a…" → "USB\VID_046D&PID_C52B".
pub fn model_key(instance: &str) -> String {
    let mut parts = instance.split('\\');
    match (parts.next(), parts.next()) {
        (Some(a), Some(b)) => format!("{a}\\{b}").to_uppercase(),
        _ => instance.to_uppercase(),
    }
}

/// Device instance ids present now under one enumerator (USB, USBSTOR, HID).
fn present(enumerator: &str) -> Vec<String> {
    let filter = HSTRING::from(enumerator);
    let flags = CM_GETIDLIST_FILTER_ENUMERATOR | CM_GETIDLIST_FILTER_PRESENT;
    let mut len = 0u32;
    // SAFETY: plain calls; the buffer is sized by the first.
    unsafe {
        if CM_Get_Device_ID_List_SizeW(&mut len, PCWSTR(filter.as_ptr()), flags) != CR_SUCCESS || len == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u16; len as usize + 64];
        if CM_Get_Device_ID_ListW(PCWSTR(filter.as_ptr()), &mut buf, flags) != CR_SUCCESS {
            return Vec::new();
        }
        buf.split(|c| *c == 0).filter(|s| !s.is_empty()).map(String::from_utf16_lossy).collect()
    }
}

fn property(instance: &str, prop: u32) -> Option<String> {
    let id = HSTRING::from(instance);
    let mut node = 0u32;
    // SAFETY: plain calls with buffers that outlive them.
    unsafe {
        if CM_Locate_DevNodeW(&mut node, PCWSTR(id.as_ptr()), CM_LOCATE_DEVNODE_NORMAL) != CR_SUCCESS {
            return None;
        }
        let mut buf = [0u16; 260];
        let mut size = (buf.len() * 2) as u32;
        if CM_Get_DevNode_Registry_PropertyW(node, prop, None, Some(buf.as_mut_ptr().cast()), &mut size, 0) != CR_SUCCESS {
            return None;
        }
        let s = String::from_utf16_lossy(&buf[..(size as usize / 2).min(buf.len())]);
        let s = s.trim_end_matches('\0').trim().to_string();
        (!s.is_empty()).then_some(s)
    }
}

fn describe(instance: &str) -> (String, String) {
    let name = property(instance, CM_DRP_FRIENDLYNAME).or_else(|| property(instance, CM_DRP_DEVICEDESC)).unwrap_or_else(|| model_key(instance));
    let class = property(instance, CM_DRP_CLASS).unwrap_or_default();
    (name, class)
}

fn load(j: &Journal) -> BTreeMap<String, Device> {
    crate::watcher::kv_get(j, KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn save(j: &Journal, known: &BTreeMap<String, Device>) {
    crate::watcher::kv_set(j, KEY, &serde_json::to_string(known).unwrap_or_default());
}

/// Starts watching the ports, once: a look every 3 seconds (one call to Windows' device list, no polling of
/// each device).
pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        let mut known = load(&app.state::<Journal>());
        // The very first look only learns what is there; nothing plugged in before is "new".
        let learning = known.is_empty();
        let mut last_ids: HashSet<String> = HashSet::new();
        let mut last_save = std::time::Instant::now();
        let mut first = true;
        loop {
            let ids: HashSet<String> = ["USB", "USBSTOR", "HID"].iter().flat_map(|e| present(e)).collect();
            if ids != last_ids || first {
                let now = crate::timeline::now();
                let mut changed = false;
                for id in ids.difference(&last_ids) {
                    let key = model_key(id);
                    match known.get_mut(&key) {
                        Some(d) => d.last = now,
                        None => {
                            let (name, class) = describe(id);
                            // A child device that only repeats its parent (HID under a USB keyboard) adds nothing.
                            if class.is_empty() && id.starts_with("HID\\") {
                                continue;
                            }
                            // Found on the very first look ever: it was there before DelphEye watched, so it has no
                            // "first seen" moment of its own (0) and never shows up as news.
                            let at = if learning && first { 0 } else { now };
                            known.insert(key.clone(), Device { name: name.clone(), class: class.clone(), first: at, last: now });
                            changed = true;
                            // Plugged in while DelphEye was closed is known at the first look of a start; only
                            // what arrives while it watches is told.
                            if !first {
                                tell(&app, &name, &class, id);
                            }
                        }
                    }
                }
                *PRESENT.lock().unwrap() = ids.iter().map(|i| model_key(i)).collect::<HashSet<_>>().into_iter().collect();
                if changed || first {
                    save(&app.state::<Journal>(), &known);
                    last_save = std::time::Instant::now();
                }
                last_ids = ids;
                first = false;
            }
            // Last-seen times are kept every ten minutes, not on each look.
            if last_save.elapsed() > Duration::from_secs(600) {
                let now = crate::timeline::now();
                for k in PRESENT.lock().unwrap().iter() {
                    if let Some(d) = known.get_mut(k) {
                        d.last = now;
                    }
                }
                save(&app.state::<Journal>(), &known);
                last_save = std::time::Instant::now();
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

fn tell(app: &AppHandle, name: &str, class: &str, id: &str) {
    let Some(level) = concern(class, id) else { return };
    if !crate::settings::on(&app.state::<Journal>(), "shield_usb") {
        return;
    }
    let c = class.to_lowercase();
    super::guard::record(app, json!({ "action": "usb", "name": name, "class": class, "level": level }));
    let (uk, en) = if c == "keyboard" {
        (
            ("Під'єднано нову клавіатуру".to_string(), format!("«{name}» з'явилась уперше. Якщо ти не під'єднував клавіатуру — витягни щойно вставлений пристрій: так працюють «флешки», що самі друкують команди.")),
            ("A new keyboard was plugged in".to_string(), format!("“{name}” appeared for the first time. If you did not plug in a keyboard, pull out what you just inserted: this is how “flash drives” that type commands work.")),
        )
    } else if c == "net" {
        (
            ("Нова мережева карта через USB".to_string(), format!("«{name}» може пустити інтернет комп'ютера через себе. Якщо це не твій адаптер чи телефон у режимі модема — витягни його.")),
            ("A new USB network adapter".to_string(), format!("“{name}” can route this computer's internet through itself. If it is not your adapter or a phone sharing its connection, unplug it.")),
        )
    } else {
        (
            ("Новий пристрій пам'яті".to_string(), format!("«{name}» під'єднано вперше. Не запускай із нього програм, яких не чекаєш.")),
            ("A new storage device".to_string(), format!("“{name}” was plugged in for the first time. Do not run programs from it you did not expect.")),
        )
    };
    super::guard::tell(app, level, uk, en);
}

/// What is plugged in now and what the ports have seen.
#[tauri::command]
pub fn security_usb(journal: tauri::State<'_, Journal>) -> View {
    let known = load(&journal);
    let present: HashSet<String> = PRESENT.lock().unwrap().iter().cloned().collect();
    let day = crate::timeline::now() - 86_400;
    let mut list: Vec<(String, Device)> = known.iter().filter(|(k, _)| present.contains(*k)).map(|(k, d)| (k.clone(), d.clone())).collect();
    list.sort_by_key(|(_, d)| -d.first);
    View { watching: STARTED.load(Ordering::SeqCst), present: list, new_today: known.values().filter(|d| d.first >= day).count(), known: known.len() }
}

/// Devices first seen between two moments, for the event stream.
pub fn added_between(j: &Journal, from: i64, to: i64) -> Vec<Device> {
    load(j).into_values().filter(|d| d.first >= from && d.first < to).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_keys_ignore_the_port() {
        assert_eq!(model_key(r"USB\VID_046D&PID_C52B\5&2a7b&0&2"), r"USB\VID_046D&PID_C52B");
        assert_eq!(model_key(r"HID\VID_046D&PID_C52B&MI_00\7&1&0&0000"), r"HID\VID_046D&PID_C52B&MI_00");
    }

    #[test]
    fn what_is_a_concern() {
        assert_eq!(concern("Keyboard", r"HID\VID_1234&PID_0001&MI_00\x"), Some("warn"));
        // The laptop's own keyboard is not on USB.
        assert_eq!(concern("Keyboard", r"ACPI\ATK3001\4&1"), None);
        assert_eq!(concern("Net", r"USB\VID_0B95&PID_1790\x"), Some("warn"));
        assert_eq!(concern("DiskDrive", r"USBSTOR\Disk&Ven_SanDisk\x"), Some("info"));
        assert_eq!(concern("Mouse", r"HID\VID_046D&PID_C077\x"), None);
    }
}
