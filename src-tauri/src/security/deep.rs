//! The deeper look: the footholds and redirections the first checks did not reach.
//!
//! Threats: services and COM objects pointing into user folders, the policy and legacy run lists, boot-time
//! programs, verifier DLLs, a swapped accessibility tool (the "sticky keys" back door), and what running
//! programs were started with. Tampering: the system-wide (WinHTTP) and environment proxies, the DNS the
//! router hands out, DNS policy rules, Defender and Windows Update switched off by policy, browser start
//! and search pages forced by policy.
//!
//! Each check reads only. The rules are pure functions over what was read, so every one has a test.

use std::path::Path;

use winreg::RegKey;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};

use super::finding::{Finding, Severity};
use super::patterns::{self, command_risk};
use crate::leftovers::command_path;

fn machine() -> RegKey {
    RegKey::predef(HKEY_LOCAL_MACHINE)
}
fn user() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}
fn text(key: &RegKey, name: &str) -> Option<String> {
    key.get_value::<String, _>(name).ok().map(|v| v.trim_matches('\0').trim().to_string()).filter(|v| !v.is_empty())
}
fn dword(key: &RegKey, name: &str) -> Option<u32> {
    key.get_value::<u32, _>(name).ok()
}

/// Folders an ordinary user can write to: a program there can be swapped without a UAC prompt.
pub fn user_writable(path_lower: &str) -> bool {
    patterns::in_risky_folder(path_lower) || [r"\appdata\", r"\users\public\", r"\programdata\"].iter().any(|f| path_lower.contains(f)) && !path_lower.contains(r"\programdata\microsoft\windows defender\")
}

/// Where installed software lives.
fn installed(path_lower: &str, windows_lower: &str) -> bool {
    path_lower.starts_with(windows_lower) || path_lower.contains(r"\program files\") || path_lower.contains(r"\program files (x86)\")
}

// ───────────────────────── threats ─────────────────────────

/// The "Run" lists set by policy and the old `Load`/`Run` values: rarely used by software today, a favourite
/// of malware because few tools look there.
pub fn odd_run_lists() -> Vec<Finding> {
    let mut found = Vec::new();
    let policy = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run";
    for (hive, name) in [(user(), "HKCU"), (machine(), "HKLM")] {
        let Ok(key) = hive.open_subkey(policy) else { continue };
        for (value, data) in key.enum_values().flatten() {
            let command = crate::startup::expand(data.to_string().trim_matches('\0'));
            let (severity, reason) = command_risk(&command).unwrap_or((Severity::Medium, "policy-run"));
            found.push(Finding::new("persistence", "policy-run", severity, value, command.clone(), format!(r"{name}\{policy}")).reason(reason).file(command_path(&command).map(|p| p.display().to_string())));
        }
    }
    let legacy = r"Software\Microsoft\Windows NT\CurrentVersion\Windows";
    if let Ok(key) = user().open_subkey(legacy) {
        for value in ["Load", "Run"] {
            if let Some(command) = text(&key, value) {
                found.push(Finding::new("persistence", "legacy-load", Severity::High, value, command.clone(), format!(r"HKCU\{legacy}")).file(command_path(&command).map(|p| p.display().to_string())));
            }
        }
    }
    found
}

/// What runs before Windows itself has started: normally only the disk check.
pub fn boot_execute_rule(entries: &[String]) -> Vec<String> {
    entries
        .iter()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .filter(|e| {
            let l = e.to_lowercase();
            !(l.starts_with("autocheck autochk") || l == "autocheck autochk *")
        })
        .collect()
}

pub fn boot_execute() -> Vec<Finding> {
    let path = r"SYSTEM\CurrentControlSet\Control\Session Manager";
    let Ok(key) = machine().open_subkey(path) else { return Vec::new() };
    let entries: Vec<String> = key.get_value("BootExecute").unwrap_or_default();
    boot_execute_rule(&entries).into_iter().map(|e| Finding::new("persistence", "boot-execute", Severity::High, e.clone(), e, format!(r"HKLM\{path}"))).collect()
}

/// Application Verifier DLLs: a debugging aid that loads a DLL into a program at every start.
pub fn verifier_dlls() -> Vec<Finding> {
    let root = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options";
    let Ok(ifeo) = machine().open_subkey_with_flags(root, KEY_READ | KEY_WOW64_64KEY) else { return Vec::new() };
    let mut found = Vec::new();
    for exe in ifeo.enum_keys().flatten() {
        let Ok(key) = ifeo.open_subkey(&exe) else { continue };
        if let Some(dlls) = text(&key, "VerifierDlls") {
            found.push(Finding::new("persistence", "verifier-dll", Severity::High, exe.clone(), dlls, format!(r"HKLM\{root}\{exe}")).key(format!(r"HKLM\{root}\{exe}")));
        }
    }
    found
}

/// One service as read from the registry.
pub struct Service {
    pub name: String,
    pub image: String,
    /// For services hosted by svchost: the DLL that is the service.
    pub dll: Option<String>,
    /// 2 = automatic, 3 = manual, 4 = disabled.
    pub start: u32,
}

pub fn services_list() -> Vec<Service> {
    let root = r"SYSTEM\CurrentControlSet\Services";
    let Ok(services) = machine().open_subkey(root) else { return Vec::new() };
    let mut out = Vec::new();
    for name in services.enum_keys().flatten() {
        let Ok(key) = services.open_subkey(&name) else { continue };
        // Drivers (types 1, 2, 8) are the kernel's business; only programs that run as services here.
        let kind = dword(&key, "Type").unwrap_or(0);
        if kind & 0x30 == 0 {
            continue;
        }
        let Some(image) = key.get_value::<String, _>("ImagePath").ok().map(|v| crate::startup::expand(v.trim_matches('\0'))) else { continue };
        let dll = key.open_subkey("Parameters").ok().and_then(|p| p.get_value::<String, _>("ServiceDll").ok()).map(|d| crate::startup::expand(d.trim_matches('\0')));
        out.push(Service { name, image, dll, start: dword(&key, "Start").unwrap_or(3) });
    }
    out
}

/// Services whose program sits where any user can replace it, or that are unsigned outside the usual
/// places; svchost services whose DLL lives outside Windows.
pub fn services(list: &[Service], windows: &Path, signed: &dyn Fn(&str) -> Option<bool>) -> Vec<Finding> {
    let windows_lower = windows.display().to_string().to_lowercase();
    let mut found = Vec::new();
    for s in list.iter().filter(|s| s.start != 4) {
        let location = format!(r"HKLM\SYSTEM\CurrentControlSet\Services\{}", s.name);
        if let Some(dll) = &s.dll {
            let lower = dll.to_lowercase();
            if !lower.starts_with(&windows_lower) && !lower.starts_with("%systemroot%") {
                let severity = if user_writable(&lower) { Severity::High } else { Severity::Medium };
                found.push(Finding::new("persistence", "service-dll", severity, s.name.clone(), dll.clone(), location.clone()).file(Some(dll.clone())).key(location.clone()));
            }
            continue;
        }
        if let Some((severity, reason)) = command_risk(&s.image) {
            found.push(Finding::new("persistence", "service", severity, s.name.clone(), s.image.clone(), location.clone()).reason(reason).key(location));
            continue;
        }
        let Some(program) = command_path(&s.image) else { continue };
        let shown = program.display().to_string();
        let lower = shown.to_lowercase();
        if installed(&lower, &windows_lower) {
            continue;
        }
        // Game launchers and drivers' helpers keep signed services in ProgramData or AppData: normal. The same
        // place with an unsigned program is how malware runs as a service.
        let sig = signed(&shown);
        if sig == Some(true) {
            continue;
        }
        if user_writable(&lower) {
            found.push(Finding::new("persistence", "service", Severity::High, s.name.clone(), s.image.clone(), location.clone()).reason("user-folder").file(Some(shown)).key(location));
        } else if sig == Some(false) {
            found.push(Finding::new("persistence", "service", Severity::Medium, s.name.clone(), s.image.clone(), location.clone()).reason("unsigned").file(Some(shown)).key(location));
        }
    }
    found
}

/// A per-user COM registration: (CLSID, server path, whether the machine registers the same CLSID).
pub struct ComEntry {
    pub clsid: String,
    pub server: String,
    pub overrides: bool,
}

pub fn com_entries() -> Vec<ComEntry> {
    let Ok(classes) = user().open_subkey(r"Software\Classes\CLSID") else { return Vec::new() };
    let machine_classes = machine().open_subkey(r"SOFTWARE\Classes\CLSID").ok();
    let mut out = Vec::new();
    for clsid in classes.enum_keys().flatten() {
        let Ok(key) = classes.open_subkey(&clsid) else { continue };
        for server in ["InprocServer32", "LocalServer32"] {
            let Some(path) = key.open_subkey(server).ok().and_then(|s| text(&s, "")) else { continue };
            let overrides = machine_classes.as_ref().is_some_and(|m| m.open_subkey(&clsid).is_ok());
            out.push(ComEntry { clsid: clsid.clone(), server: crate::startup::expand(&path), overrides });
        }
    }
    out
}

/// COM hijacking: a per-user registration that takes over a class Windows or a program already has,
/// pointing at a file that is unsigned or missing. Signed per-user servers (OneDrive, Teams) are normal.
pub fn com_hijack(entries: &[ComEntry], signed: &dyn Fn(&str) -> Option<bool>) -> Vec<Finding> {
    let mut found = Vec::new();
    for e in entries {
        let Some(file) = command_path(&e.server) else { continue };
        let shown = file.display().to_string();
        let lower = shown.to_lowercase();
        let exists = file.is_file();
        let sig = if exists { signed(&shown) } else { None };
        if sig == Some(true) {
            continue;
        }
        let severity = match (e.overrides, exists, user_writable(&lower)) {
            (true, true, _) => Severity::High,
            (true, false, _) => Severity::Medium,
            (false, true, true) => Severity::Medium,
            _ => continue,
        };
        let reason = if e.overrides { "overrides" } else { "user-folder" };
        found.push(
            Finding::new("persistence", "com-hijack", severity, e.clsid.clone(), shown.clone(), format!(r"HKCU\Software\Classes\CLSID\{}", e.clsid))
                .reason(reason)
                .file(exists.then_some(shown))
                .key(format!(r"HKCU\Software\Classes\CLSID\{}", e.clsid)),
        );
    }
    found
}

/// The accessibility tools the sign-in screen can start without a password. Replacing one with cmd.exe gives
/// a system command prompt to anyone at the keyboard. Compared by content with the shells it gets swapped for.
pub fn accessibility(windows: &Path) -> Vec<Finding> {
    let system32 = windows.join("System32");
    let hash = |p: &Path| -> Option<Vec<u8>> {
        use sha2::{Digest, Sha256};
        std::fs::read(p).ok().map(|b| Sha256::digest(&b).to_vec())
    };
    let shells: Vec<(String, Vec<u8>)> = ["cmd.exe", "WindowsPowerShell\\v1.0\\powershell.exe", "explorer.exe", "taskmgr.exe", "conhost.exe"]
        .iter()
        .filter_map(|s| {
            let p = if *s == "explorer.exe" { windows.join(s) } else { system32.join(s) };
            hash(&p).map(|h| (s.rsplit('\\').next().unwrap_or(s).to_string(), h))
        })
        .collect();
    let mut found = Vec::new();
    for tool in ["sethc.exe", "utilman.exe", "osk.exe", "Magnify.exe", "Narrator.exe", "DisplaySwitch.exe", "AtBroker.exe"] {
        let path = system32.join(tool);
        let Some(h) = hash(&path) else { continue };
        if let Some((shell, _)) = shells.iter().find(|(_, s)| *s == h) {
            found.push(Finding::new("persistence", "accessibility-swap", Severity::High, tool, shell.clone(), path.display().to_string()));
        }
    }
    found
}

/// What running programs were started with: an encoded PowerShell command or a script pulled from the
/// internet, running right now.
pub fn running_commands(processes: &[super::processes::Running]) -> Vec<Finding> {
    let mine = std::process::id();
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for p in processes.iter().filter(|p| p.pid != mine && !p.cmd.is_empty()) {
        if let Some((severity, reason)) = command_risk(&p.cmd) {
            if seen.insert(p.cmd.clone()) {
                found.push(Finding::new("process", "running-command", severity, p.name.clone(), p.cmd.clone(), p.exe.clone().unwrap_or_default()).reason(reason).pid(p.pid));
            }
        }
    }
    found
}

// ───────────────────────── tampering ─────────────────────────

/// The proxy in a `WinHttpSettings` blob: a version, a counter, flags (1 = direct), then a length and the
/// proxy text. Returns the proxy when one is set.
pub fn winhttp_rule(blob: &[u8]) -> Option<String> {
    let word = |at: usize| blob.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let flags = word(8)?;
    let len = word(12)? as usize;
    if flags & 0x2 == 0 || len == 0 {
        return None;
    }
    let text = String::from_utf8_lossy(blob.get(16..16 + len)?).trim_matches('\0').trim().to_string();
    (!text.is_empty()).then_some(text)
}

pub fn winhttp_proxy() -> Vec<Finding> {
    let path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections";
    let Ok(key) = machine().open_subkey(path) else { return Vec::new() };
    let Ok(raw) = key.get_raw_value("WinHttpSettings") else { return Vec::new() };
    winhttp_rule(&raw.bytes)
        .map(|proxy| {
            let local = proxy.starts_with("127.") || proxy.starts_with("localhost");
            vec![Finding::new("tamper", "winhttp-proxy", if local { Severity::Low } else { Severity::Medium }, "WinHTTP", proxy, format!(r"HKLM\{path}")).reason(if local { "local" } else { "remote" })]
        })
        .unwrap_or_default()
}

/// Proxies set through environment variables: command-line tools and many programs obey them silently.
pub fn env_proxy() -> Vec<Finding> {
    let places = [(user(), r"Environment", "HKCU"), (machine(), r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment", "HKLM")];
    let mut found = Vec::new();
    for (hive, path, name) in places {
        let Ok(key) = hive.open_subkey(path) else { continue };
        for var in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy"] {
            if let Some(v) = text(&key, var) {
                let local = v.contains("127.0.0.1") || v.contains("localhost");
                found.push(Finding::new("tamper", "env-proxy", if local { Severity::Low } else { Severity::Medium }, var, v, format!(r"{name}\{path}")).reason(if local { "local" } else { "remote" }));
            }
        }
    }
    found
}

/// DNS the router hands out. A home router normally gives its own address (or the provider's); an unknown
/// public resolver there means the router's settings were changed — a known attack on home routers.
pub fn router_dns_rule(servers: &str, known: &[&str], private: &dyn Fn(&str) -> bool) -> Vec<String> {
    servers.split([',', ' ']).map(str::trim).filter(|s| !s.is_empty() && !private(s) && !known.contains(s)).map(str::to_string).collect()
}

pub fn router_dns(known: &[&str], private: &dyn Fn(&str) -> bool) -> Vec<Finding> {
    let root = r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces";
    let Ok(interfaces) = machine().open_subkey(root) else { return Vec::new() };
    let mut found = Vec::new();
    for id in interfaces.enum_keys().flatten() {
        let Ok(key) = interfaces.open_subkey(&id) else { continue };
        // Only an interface that is in use: it has a lease from a DHCP server.
        if text(&key, "DhcpIPAddress").is_none_or(|ip| ip == "0.0.0.0") {
            continue;
        }
        let servers = text(&key, "DhcpNameServer").unwrap_or_default();
        for s in router_dns_rule(&servers, known, private) {
            // The provider's own resolver also comes this way; a medium warning, explained, not an alarm.
            found.push(Finding::new("tamper", "router-dns", Severity::Low, s.clone(), s, format!(r"HKLM\{root}\{id}")));
        }
    }
    found
}

/// Name Resolution Policy rules: send chosen domains to chosen DNS servers. Used by companies; at home it is
/// a way to redirect, say, a bank's domain.
pub fn nrpt() -> Vec<Finding> {
    let path = r"SOFTWARE\Policies\Microsoft\Windows NT\DNSClient\DnsPolicyConfig";
    let Ok(key) = machine().open_subkey(path) else { return Vec::new() };
    key.enum_keys()
        .flatten()
        .filter_map(|rule| {
            let r = key.open_subkey(&rule).ok()?;
            let names: Vec<String> = r.get_value("Name").unwrap_or_default();
            let servers = text(&r, "GenericDNSServers").unwrap_or_default();
            Some(Finding::new("tamper", "dns-policy", Severity::Medium, names.join(", "), servers, format!(r"HKLM\{path}\{rule}")))
        })
        .collect()
}

/// Settings that switch Microsoft Defender off by policy — the first thing much malware does.
pub fn defender_policy_rule(values: &[(&str, u32)]) -> Vec<&'static str> {
    const OFF: &[&str] = &["DisableAntiSpyware", "DisableAntiVirus", "DisableRealtimeMonitoring", "DisableBehaviorMonitoring", "DisableOnAccessProtection", "DisableIOAVProtection", "DisableScanOnRealtimeEnable"];
    OFF.iter().copied().filter(|name| values.iter().any(|(n, v)| n == name && *v == 1)).collect()
}

pub fn defender_policies() -> Vec<Finding> {
    let root = r"SOFTWARE\Policies\Microsoft\Windows Defender";
    let mut values: Vec<(String, u32)> = Vec::new();
    for path in [root.to_string(), format!(r"{root}\Real-Time Protection")] {
        if let Ok(key) = machine().open_subkey(&path) {
            values.extend(key.enum_values().flatten().filter_map(|(n, v)| u32::from_reg_value(&v).ok().map(|d| (n, d))));
        }
    }
    let pairs: Vec<(&str, u32)> = values.iter().map(|(n, v)| (n.as_str(), *v)).collect();
    defender_policy_rule(&pairs).into_iter().map(|name| Finding::new("tamper", "defender-off", Severity::High, name, "1", format!(r"HKLM\{root}"))).collect()
}

use winreg::types::FromRegValue;

/// Windows Update switched off by policy or by disabling its service: no more security fixes.
pub fn updates_blocked() -> Vec<Finding> {
    let mut found = Vec::new();
    let au = r"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU";
    if machine().open_subkey(au).ok().and_then(|k| dword(&k, "NoAutoUpdate")) == Some(1) {
        found.push(Finding::new("tamper", "updates-off", Severity::Medium, "NoAutoUpdate", "1", format!(r"HKLM\{au}")).reason("policy"));
    }
    let svc = r"SYSTEM\CurrentControlSet\Services\wuauserv";
    if machine().open_subkey(svc).ok().and_then(|k| dword(&k, "Start")) == Some(4) {
        found.push(Finding::new("tamper", "updates-off", Severity::Medium, "wuauserv", "Start = 4", format!(r"HKLM\{svc}")).reason("service"));
    }
    found
}

/// Start pages, new-tab pages and search engines forced on the browser by policy: the classic hijacker
/// that turns every search into its ads, and that the browser's own settings cannot undo.
pub fn browser_start_policies() -> Vec<Finding> {
    let browsers = [(r"SOFTWARE\Policies\Google\Chrome", "Google Chrome"), (r"SOFTWARE\Policies\Microsoft\Edge", "Microsoft Edge"), (r"SOFTWARE\Policies\BraveSoftware\Brave", "Brave")];
    let mut found = Vec::new();
    for (hive, hive_name) in [(machine(), "HKLM"), (user(), "HKCU")] {
        for (path, browser) in browsers {
            let Ok(policy) = hive.open_subkey(path) else { continue };
            for setting in ["HomepageLocation", "NewTabPageLocation", "DefaultSearchProviderSearchURL"] {
                if let Some(v) = text(&policy, setting) {
                    found.push(Finding::new("tamper", "browser-start-policy", Severity::Medium, browser, format!("{setting}: {v}"), format!(r"{hive_name}\{path}")));
                }
            }
            if let Ok(urls) = policy.open_subkey("RestoreOnStartupURLs") {
                for (_, v) in urls.enum_values().flatten() {
                    found.push(Finding::new("tamper", "browser-start-policy", Severity::Medium, browser, format!("RestoreOnStartupURLs: {}", v.to_string().trim_matches('\0')), format!(r"{hive_name}\{path}\RestoreOnStartupURLs")));
                }
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_disk_check_runs_before_windows() {
        let ok = vec!["autocheck autochk *".to_string(), String::new()];
        assert!(boot_execute_rule(&ok).is_empty());
        let bad = vec!["autocheck autochk *".to_string(), "evil.exe /run".to_string()];
        assert_eq!(boot_execute_rule(&bad), ["evil.exe /run"]);
    }

    #[test]
    fn services_are_judged_by_where_their_program_lies() {
        let list = [
            Service { name: "Spooler".into(), image: r"C:\Windows\System32\spoolsv.exe".into(), dll: None, start: 2 },
            Service { name: "Steam Client Service".into(), image: r#""C:\Program Files (x86)\Common Files\Steam\steamservice.exe" /RunAsService"#.into(), dll: None, start: 3 },
            Service { name: "Updater".into(), image: r"C:\Users\me\AppData\Roaming\upd\svc.exe".into(), dll: None, start: 2 },
            Service { name: "Launcher".into(), image: r"C:\ProgramData\Vendor\helper.exe".into(), dll: None, start: 2 },
            Service { name: "Odd".into(), image: r"C:\Tools\odd.exe".into(), dll: None, start: 2 },
            Service { name: "Off".into(), image: r"C:\Users\me\AppData\Local\Temp\x.exe".into(), dll: None, start: 4 },
            Service { name: "HostedBad".into(), image: r"C:\Windows\system32\svchost.exe -k netsvcs".into(), dll: Some(r"C:\Users\Public\x.dll".into()), start: 2 },
            Service { name: "HostedOk".into(), image: r"C:\Windows\system32\svchost.exe -k netsvcs".into(), dll: Some(r"C:\Windows\System32\wuaueng.dll".into()), start: 2 },
            Service { name: "Encoded".into(), image: "powershell -enc AAAA".into(), dll: None, start: 2 },
        ];
        let signed = |p: &str| Some(!p.to_lowercase().contains("odd") && !p.to_lowercase().contains("upd"));
        let found = services(&list, Path::new(r"C:\Windows"), &signed);
        let summary: Vec<(&str, &str, Option<&str>, Severity)> = found.iter().map(|f| (f.title.as_str(), f.kind, f.reason, f.severity)).collect();
        assert_eq!(
            summary,
            [
                ("Updater", "service", Some("user-folder"), Severity::High),
                ("Odd", "service", Some("unsigned"), Severity::Medium),
                ("HostedBad", "service-dll", None, Severity::High),
                ("Encoded", "service", Some("ps-encoded"), Severity::High),
            ]
        );
    }

    #[test]
    fn com_hijacks_need_an_unsigned_override() {
        let dir = std::env::temp_dir().join("delpheye-com-test");
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("hook.dll");
        std::fs::write(&real, b"x").unwrap();
        let real = real.display().to_string();
        let entries = [
            ComEntry { clsid: "{A}".into(), server: real.clone(), overrides: true },
            ComEntry { clsid: "{B}".into(), server: r"C:\nowhere\gone.dll".into(), overrides: true },
            ComEntry { clsid: "{C}".into(), server: r"C:\nowhere\gone.dll".into(), overrides: false },
            ComEntry { clsid: "{D}".into(), server: real.clone(), overrides: false },
        ];
        let unsigned = |_: &str| Some(false);
        let found = com_hijack(&entries, &unsigned);
        let summary: Vec<(&str, Severity)> = found.iter().map(|f| (f.title.as_str(), f.severity)).collect();
        // {D} sits in Temp (user-writable) without overriding anything: still worth a medium look.
        assert_eq!(summary, [("{A}", Severity::High), ("{B}", Severity::Medium), ("{D}", Severity::Medium)]);
        let signed = |_: &str| Some(true);
        assert_eq!(com_hijack(&entries, &signed).len(), 1, "only the missing override is left when files are signed");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn running_commands_flag_encoded_powershell() {
        use super::super::processes::Running;
        let p = |pid, name: &str, cmd: &str| Running { pid, name: name.into(), exe: None, cmd: cmd.into() };
        let list = [p(10, "powershell.exe", "powershell -nop -w hidden -enc SQBFAFgA"), p(11, "code.exe", "code.exe --folder x"), p(12, "powershell.exe", "powershell -nop -w hidden -enc SQBFAFgA")];
        let found = running_commands(&list);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].pid, found[0].reason), (Some(10), Some("ps-encoded")));
    }

    #[test]
    fn winhttp_blob_is_read() {
        let mut direct = vec![0x18, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(winhttp_rule(&direct), None);
        let proxy = b"10.0.0.9:8080";
        let mut set = vec![0x18, 0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, proxy.len() as u8, 0, 0, 0];
        set.extend_from_slice(proxy);
        set.extend_from_slice(&[0, 0, 0, 0]);
        assert_eq!(winhttp_rule(&set).as_deref(), Some("10.0.0.9:8080"));
        direct.truncate(6);
        assert_eq!(winhttp_rule(&direct), None, "a short blob is not an error");
    }

    #[test]
    fn router_dns_keeps_only_unknown_public_servers() {
        let private = |s: &str| s.starts_with("192.168.") || s.starts_with("10.");
        assert!(router_dns_rule("192.168.1.1", &["8.8.8.8"], &private).is_empty());
        assert!(router_dns_rule("8.8.8.8 192.168.1.1", &["8.8.8.8"], &private).is_empty());
        assert_eq!(router_dns_rule("185.12.0.4,192.168.1.1", &["8.8.8.8"], &private), ["185.12.0.4"]);
    }

    #[test]
    fn defender_switched_off_by_policy() {
        assert!(defender_policy_rule(&[("DisableAntiSpyware", 0), ("PUAProtection", 1)]).is_empty());
        assert_eq!(defender_policy_rule(&[("DisableRealtimeMonitoring", 1), ("DisableAntiSpyware", 1)]), ["DisableAntiSpyware", "DisableRealtimeMonitoring"]);
    }

    #[test]
    fn user_writable_folders() {
        assert!(user_writable(r"c:\users\me\appdata\roaming\x\a.exe"));
        assert!(user_writable(r"c:\programdata\x\a.exe"));
        assert!(!user_writable(r"c:\program files\x\a.exe"));
        assert!(!user_writable(r"c:\programdata\microsoft\windows defender\platform\mpdefendercoreservice.exe"));
    }

    #[test]
    fn a_real_deep_look_completes() {
        let windows = crate::system::Dirs::real().unwrap().windows;
        let sig = |p: &str| super::super::processes::signature(p);
        let all: Vec<Finding> = [
            odd_run_lists(),
            boot_execute(),
            verifier_dlls(),
            services(&services_list(), &windows, &sig),
            com_hijack(&com_entries(), &sig),
            accessibility(&windows),
            winhttp_proxy(),
            env_proxy(),
            nrpt(),
            defender_policies(),
            updates_blocked(),
            browser_start_policies(),
        ]
        .concat();
        for f in &all {
            println!("{:?} {} {:?} | {} | {}", f.severity, f.kind, f.reason, f.title, f.detail);
        }
    }
}
