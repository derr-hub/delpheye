//! Vulnerable drivers (1.1): signed drivers with a known hole that attackers bring along ("bring your own
//! vulnerable driver") to switch off protection from inside the kernel, or that stayed behind from old
//! hardware tools. Windows' own blocklist stops many of them; this tells which are on this PC at all, which
//! are loaded right now, and whether the blocklist is on.
//!
//! The list holds the best-known ones by their file name (each listed name is vulnerable in every published
//! build, or in all but the newest, as noted). It is not the whole LOLDrivers catalogue: an unknown driver is
//! not called safe, only not known to be bad.

use serde::Serialize;
use winreg::RegKey;
use winreg::enums::HKEY_LOCAL_MACHINE;

/// (file name, whose it is, what it allows).
pub const KNOWN: &[(&str, &str, &str)] = &[
    ("rtcore64.sys", "MSI Afterburner (old)", "read and write any kernel memory"),
    ("rtcore32.sys", "MSI Afterburner (old)", "read and write any kernel memory"),
    ("gdrv.sys", "Gigabyte tools", "read and write any memory"),
    ("asio.sys", "ASUS tools", "physical memory and ports"),
    ("asio2.sys", "ASUS tools", "physical memory and ports"),
    ("asio3.sys", "ASUS tools (older builds)", "physical memory and ports"),
    ("dbutil_2_3.sys", "Dell BIOS utility", "kernel memory write (CVE-2021-21551)"),
    ("winring0x64.sys", "WinRing0 (hardware monitors, fan tools)", "physical memory, ports and MSRs (CVE-2020-14979)"),
    ("winring0.sys", "WinRing0 (hardware monitors, fan tools)", "physical memory, ports and MSRs"),
    ("iqvw64e.sys", "Intel network diagnostics (old)", "kernel memory write (CVE-2015-2291)"),
    ("ene.sys", "ENE RGB lighting", "physical memory and ports"),
    ("eneio64.sys", "ENE / RGB tools", "physical memory and ports"),
    ("asrdrv101.sys", "ASRock tools", "physical memory and MSRs"),
    ("asrdrv103.sys", "ASRock tools", "physical memory and MSRs"),
    ("asrdrv104.sys", "ASRock tools", "physical memory and MSRs"),
    ("asrdrv106.sys", "ASRock tools", "physical memory and MSRs"),
    ("ntiolib_x64.sys", "MSI tools", "physical memory and ports"),
    ("msio64.sys", "MSI / Patriot RGB tools", "physical memory (CVE-2019-18845)"),
    ("glckio2.sys", "GIGABYTE / RGB tools", "physical memory and ports"),
    ("mhyprot2.sys", "Genshin Impact anti-cheat (old)", "end any process, used by ransomware"),
    ("mhyprot.sys", "miHoYo anti-cheat (old)", "end any process"),
    ("zamguard64.sys", "Zemana anti-malware", "end any process, used by attackers"),
    ("zam64.sys", "Zemana anti-malware", "end any process"),
    ("kprocesshacker.sys", "Process Hacker 2 (old driver)", "end protected processes"),
    ("procexp152.sys", "Process Explorer (old builds)", "end protected processes"),
    ("hw64.sys", "Marvin hardware tool", "physical memory"),
    ("physmem.sys", "physical memory driver", "physical memory"),
    ("amifldrv64.sys", "AMI BIOS flasher", "physical memory"),
    ("cpuz141_x64.sys", "CPU-Z 1.41 (old)", "physical memory and MSRs"),
    ("bs_def64.sys", "Biostar tools", "physical memory and ports"),
    ("atillk64.sys", "ATI diagnostics (old)", "physical memory"),
    ("speedfan.sys", "SpeedFan", "physical memory and ports"),
    ("aswarpot.sys", "Avast anti-rootkit (old)", "end any process, used by ransomware"),
    ("truesight.sys", "Adlice RogueKiller (old)", "end any process, used by ransomware"),
    ("viragt64.sys", "TG Soft Vir.IT (old)", "end any process"),
    ("pdfwkrnl.sys", "AMD Ryzen Master (old)", "physical memory"),
];

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub file: String,
    pub path: String,
    pub owner: &'static str,
    pub allows: &'static str,
    /// Its service would start (boot, system or automatic), not only on demand.
    pub starts: bool,
    /// Loaded in the kernel right now.
    pub loaded: bool,
}

/// The file name of a service's ImagePath ("\SystemRoot\System32\drivers\gdrv.sys" → "gdrv.sys").
pub fn file_of(image: &str) -> String {
    image.trim_matches('"').rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase()
}

pub fn known(file: &str) -> Option<(&'static str, &'static str)> {
    KNOWN.iter().find(|(f, _, _)| *f == file).map(|(_, o, a)| (*o, *a))
}

/// Drivers' file names loaded in the kernel now.
fn loaded() -> Vec<String> {
    use windows::Win32::System::ProcessStatus::{EnumDeviceDrivers, GetDeviceDriverBaseNameW};
    let mut bases = vec![std::ptr::null_mut(); 2048];
    let mut needed = 0u32;
    // SAFETY: the buffer is as large as said; names are read into a stack buffer.
    unsafe {
        if EnumDeviceDrivers(bases.as_mut_ptr(), (bases.len() * std::mem::size_of::<*mut core::ffi::c_void>()) as u32, &mut needed).is_err() {
            return Vec::new();
        }
        let n = (needed as usize / std::mem::size_of::<*mut core::ffi::c_void>()).min(bases.len());
        bases[..n]
            .iter()
            .filter_map(|b| {
                let mut name = [0u16; 260];
                let len = GetDeviceDriverBaseNameW(*b, &mut name);
                (len > 0).then(|| String::from_utf16_lossy(&name[..len as usize]).to_lowercase())
            })
            .collect()
    }
}

/// Known vulnerable drivers installed as services on this PC (and whether each is loaded now).
pub fn found() -> Vec<Found> {
    let now = loaded();
    let Ok(services) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SYSTEM\CurrentControlSet\Services") else { return Vec::new() };
    let mut out = Vec::new();
    for name in services.enum_keys().flatten() {
        let Ok(k) = services.open_subkey(&name) else { continue };
        // 1 = kernel driver, 2 = file system driver.
        if !matches!(k.get_value::<u32, _>("Type").unwrap_or(0), 1 | 2) {
            continue;
        }
        let image: String = k.get_value("ImagePath").unwrap_or_default();
        let file = if image.is_empty() { format!("{}.sys", name.to_lowercase()) } else { file_of(&image) };
        if let Some((owner, allows)) = known(&file) {
            let start: u32 = k.get_value("Start").unwrap_or(3);
            out.push(Found { loaded: now.contains(&file), file, path: image, owner, allows, starts: start <= 2 });
        }
    }
    // Loaded without a service entry (a tool that loads and unloads it): still worth telling.
    for f in now {
        if !out.iter().any(|x| x.file == f) {
            if let Some((owner, allows)) = known(&f) {
                out.push(Found { file: f, path: String::new(), owner, allows, starts: false, loaded: true });
            }
        }
    }
    out
}

/// Whether Windows' vulnerable driver blocklist is on (None = not set, which means on for most Windows 11).
pub fn blocklist() -> Option<bool> {
    RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SYSTEM\CurrentControlSet\Control\CI\Config").ok().and_then(|k| k.get_value::<u32, _>("VulnerableDriverBlocklistEnable").ok()).map(|v| v != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn driver_files_are_named_and_known() {
        assert_eq!(file_of(r"\SystemRoot\System32\drivers\GDRV.sys"), "gdrv.sys");
        assert_eq!(file_of(r#""C:\Program Files\X\RTCore64.sys""#), "rtcore64.sys");
        assert!(known("winring0x64.sys").is_some() && known("nvlddmkm.sys").is_none());
        assert!(KNOWN.iter().all(|(f, _, _)| f.ends_with(".sys") && *f == f.to_lowercase()));
    }
}
