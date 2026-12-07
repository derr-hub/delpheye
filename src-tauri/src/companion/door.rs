//! The door the phone comes through: one QR code that opens a small page served by DelphEye itself (download
//! the app, then pair with the code shown there), a check that the phone really reaches this PC, and help when
//! it does not — Windows' firewall, a network marked "Public", a VPN, a guest Wi-Fi that keeps devices apart.

use std::io::Write;
use std::net::TcpStream;
use std::os::windows::process::CommandExt;

use serde::Serialize;
use serde_json::Value;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
pub const RULE: &str = "DelphEye phone link";

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Sends a small HTML page.
pub fn html(stream: &mut TcpStream, body: &str) {
    let page = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>DelphEye</title><style>\
        body{{margin:0;font-family:system-ui,sans-serif;background:#101318;color:#e8edf3;padding:28px 20px;line-height:1.5}}\
        .logo{{font-size:30px;color:#64B9F5}}h1{{font-size:21px;margin:8px 0 4px}}p{{color:#a7b2bf;margin:8px 0}}\
        .btn{{display:block;text-align:center;background:#64B9F5;color:#0b1015;text-decoration:none;font-weight:600;padding:14px;border-radius:12px;margin:18px 0}}\
        .step{{background:#171C23;border:1px solid #263040;border-radius:12px;padding:12px 14px;margin:10px 0}}\
        .code{{font-size:32px;letter-spacing:6px;font-weight:700;color:#fff;text-align:center;margin:6px 0}}.ok{{color:#4BC7B0;font-size:44px}}\
        small{{color:#7d8896}}</style></head><body>{body}</body></html>"
    );
    let head = ["HTTP/1.1 200 OK".to_string(), "Content-Type: text/html; charset=utf-8".to_string(), format!("Content-Length: {}", page.len()), "Cache-Control: no-store".to_string(), "Connection: close".to_string(), String::new(), String::new()].join("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(page.as_bytes());
}

/// The page behind the QR code: download, install, pair. The pairing code is shown only when the address
/// already carries it (from the QR on the PC's screen), never to someone who just guesses the address.
pub fn get_page(uk: bool, apk: &str, has_apk: bool, code: Option<&str>, pc: &str) -> String {
    let t = |a: &'static str, b: &'static str| if uk { a } else { b };
    let mut s = format!("<div class=\"logo\">◉</div><h1>{}</h1><p>{} <b>{}</b></p>", t("DelphEye на телефоні", "DelphEye on your phone"), t("Комп'ютер:", "Computer:"), esc(pc));
    if has_apk {
        s += &format!("<a class=\"btn\" href=\"/{apk}\">{}</a>", t("1. Завантажити застосунок", "1. Download the app"));
        s += &format!("<div class=\"step\">{}</div>", t("2. Відкрий завантажений файл і встанови. Android попросить дозволити встановлення з браузера — це нормально: застосунок не з Google Play, а з твого комп'ютера.", "2. Open the downloaded file and install it. Android asks to allow installing from the browser — that is expected: the app comes from your computer, not Google Play."));
    } else {
        s += &format!("<div class=\"step\">{}</div>", t("Файл застосунку не знайдено поруч із DelphEye. Перевстанови DelphEye або візьми застосунок зі сторінки релізу.", "The app file is not next to DelphEye. Reinstall DelphEye or take the app from the release page."));
    }
    match code {
        Some(c) => s += &format!("<div class=\"step\">{}<div class=\"code\">{}</div><small>{}</small></div>", t("3. Відкрий застосунок: він сам знайде цей комп'ютер і під'єднається протягом 15 хвилин. Якщо попросить код:", "3. Open the app: it finds this computer and pairs by itself within 15 minutes. If it asks for a code:"), esc(c), t("Або відскануй застосунком той самий QR-код з екрана комп'ютера.", "Or scan the same QR code on the computer's screen with the app.")),
        None => s += &format!("<div class=\"step\">{}</div>", t("3. Відкрий застосунок і під'єднай його: на комп'ютері DelphEye → Wi-Fi → Телефон → «Під'єднати телефон».", "3. Open the app and pair it: on the computer, DelphEye → Wi-Fi → Phone → “Pair a phone”.")),
    }
    s
}

/// "%D0%A2+x" → "Т x" (a form's text in an address).
pub fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'+' {
            out.push(b' ');
        } else if b[i] == b'%' && i + 2 < b.len() {
            match std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                Some(v) => {
                    out.push(v);
                    i += 2;
                }
                None => out.push(b'%'),
            }
        } else {
            out.push(b[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The page a device without the app opens to say whose it is.
pub fn me_page(uk: bool, pc: &str, named: Option<&str>) -> String {
    let t = |a: &'static str, b: &'static str| if uk { a } else { b };
    match named {
        Some(n) => format!(r#"<div class="ok">✓</div><h1>{}</h1><p>{} <b>{}</b>.</p>"#, t("Дякую!", "Thank you!"), t("Тепер у DelphEye цей пристрій зветься", "In DelphEye this device is now called"), esc(n)),
        None => format!(
            r#"<div class="logo">◉</div><h1>{}</h1><p>{} <b>{}</b>. {}</p><form method="get" action="/me"><input name="name" maxlength="40" placeholder="{}" autofocus style="width:100%;padding:12px;border-radius:10px;border:1px solid #2a313b;background:#1f242c;color:#e6e9ee;font:inherit;margin:8px 0"><button class="btn" type="submit">{}</button></form>"#,
            t("Чий це пристрій?", "Whose device is this?"),
            t("Це DelphEye на комп'ютері", "This is DelphEye on the computer"),
            esc(pc),
            t("Напиши, як назвати цей телефон чи планшет у домашній мережі, — наприклад, «Телефон мами».", "Type what to call this phone or tablet on the home network, e.g. Mum's phone."),
            t("Назва", "Name"),
            t("Назвати", "Name it")
        ),
    }
}

pub fn check_page(uk: bool) -> String {
    if uk {
        "<div class=\"ok\">✓</div><h1>Телефон бачить комп'ютер</h1><p>Зв'язок працює. Можна повертатися до DelphEye на комп'ютері.</p>".into()
    } else {
        "<div class=\"ok\">✓</div><h1>Your phone reaches the computer</h1><p>The link works. You can go back to DelphEye on the computer.</p>".into()
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Firewall {
    /// The network's kind: "Private", "Public", "DomainAuthenticated" or "" when unknown.
    pub profile: String,
    /// Windows' firewall is on for that kind of network.
    pub on: Option<bool>,
    /// An inbound rule lets DelphEye (or its port) in on this kind of network.
    pub allowed: Option<bool>,
    /// A rule blocks DelphEye on this kind of network (Windows makes one when "Cancel" is pressed in its question).
    pub blocked: bool,
}

/// Whether a rule's profiles ("Private", "Domain, Private", "Any") cover the network's kind.
pub fn covers(rule: &str, profile: &str) -> bool {
    let p = if profile.starts_with("Domain") { "Domain" } else { profile };
    rule.contains("Any") || rule.split(',').any(|x| x.trim().eq_ignore_ascii_case(p))
}

/// Reads the firewall from PowerShell's NetSecurity cmdlets (a second or two; on request only).
pub fn firewall() -> Firewall {
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default().replace('\'', "''");
    let script = format!(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='SilentlyContinue';\
         $p=[string](Get-NetConnectionProfile|Where-Object {{$_.IPv4Connectivity -ne 'Disconnected'}}|Select-Object -First 1 -ExpandProperty NetworkCategory);\
         $n=if($p -like 'Domain*'){{'Domain'}}else{{$p}};$on=$null;if($n){{$on=[bool](Get-NetFirewallProfile -Name $n).Enabled}};\
         $r=@(Get-NetFirewallApplicationFilter -Program '{exe}'|Get-NetFirewallRule|Where-Object {{$_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True'}}|ForEach-Object {{@{{a=[string]$_.Action;p=[string]$_.Profile}}}});\
         $r+=@(Get-NetFirewallRule -DisplayName '{RULE}'|Where-Object {{$_.Enabled -eq 'True'}}|ForEach-Object {{@{{a=[string]$_.Action;p=[string]$_.Profile}}}});\
         @{{profile=$p;on=$on;rules=$r}}|ConvertTo-Json -Depth 4 -Compress"
    );
    let out = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]).creation_flags(CREATE_NO_WINDOW).output();
    let Ok(out) = out else { return Firewall::default() };
    let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    judge(&v)
}

pub fn judge(v: &Value) -> Firewall {
    let profile = v["profile"].as_str().unwrap_or_default().to_string();
    let rules: Vec<(String, String)> = match &v["rules"] {
        Value::Array(a) => a.iter().map(|r| (r["a"].as_str().unwrap_or_default().to_string(), r["p"].as_str().unwrap_or_default().to_string())).collect(),
        Value::Object(_) => vec![(v["rules"]["a"].as_str().unwrap_or_default().to_string(), v["rules"]["p"].as_str().unwrap_or_default().to_string())],
        _ => Vec::new(),
    };
    let here: Vec<&(String, String)> = rules.iter().filter(|(_, p)| !profile.is_empty() && covers(p, &profile)).collect();
    let blocked = here.iter().any(|(a, _)| a == "Block");
    let allowed = if profile.is_empty() { None } else { Some(!blocked && here.iter().any(|(a, _)| a == "Allow")) };
    Firewall { profile, on: v["on"].as_bool(), allowed, blocked }
}

/// Adds the firewall rule (home and work networks only, this program and its ports only) through Windows' own
/// administrator prompt. Err("declined") when the person says no.
pub fn allow() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.display().to_string();
    if exe.contains('"') {
        return Err("path".into());
    }
    let windows = crate::system::Dirs::real().ok_or("environment")?.windows;
    let cmd = windows.join("System32").join("cmd.exe");
    let netsh = "netsh advfirewall firewall";
    let args = format!(
        "/c {netsh} delete rule name=\"{RULE}\" >nul 2>&1 & {netsh} add rule name=\"{RULE}\" dir=in action=allow protocol=TCP localport={},{} profile=private,domain program=\"{exe}\" enable=yes",
        super::PORT(),
        // The home guard's doors no one uses: a knock on them from the home network is a scan.
        crate::home::guard::CANARY.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(",")
    );
    let h = crate::updates::start_elevated(&cmd, &args)?;
    // SAFETY: the process handle from the prompt; waited on and closed here.
    unsafe {
        use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
        let _ = WaitForSingleObject(h, 30_000);
        let mut code = 1u32;
        let _ = GetExitCodeProcess(h, &mut code);
        let _ = windows::Win32::Foundation::CloseHandle(h);
        if code == 0 { Ok(()) } else { Err(format!("netsh {code}")) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_covered() {
        assert!(covers("Private", "Private"));
        assert!(covers("Domain, Private", "DomainAuthenticated"));
        assert!(covers("Any", "Public"));
        assert!(!covers("Private", "Public"));
    }

    #[test]
    fn firewall_verdicts() {
        let v: Value = serde_json::from_str(r#"{"profile":"Private","on":true,"rules":[{"a":"Allow","p":"Private"},{"a":"Block","p":"Public"}]}"#).unwrap();
        let f = judge(&v);
        assert_eq!(f.allowed, Some(true));
        assert!(!f.blocked);
        let v: Value = serde_json::from_str(r#"{"profile":"Public","on":true,"rules":[{"a":"Allow","p":"Private"},{"a":"Block","p":"Public"}]}"#).unwrap();
        let f = judge(&v);
        assert_eq!(f.allowed, Some(false));
        assert!(f.blocked);
        // A single rule comes as an object, not a list.
        let v: Value = serde_json::from_str(r#"{"profile":"Private","on":true,"rules":{"a":"Allow","p":"Any"}}"#).unwrap();
        assert_eq!(judge(&v).allowed, Some(true));
    }

    #[test]
    fn the_code_is_shown_only_with_it() {
        let with = get_page(true, "x.apk", true, Some("123456"), "PC");
        assert!(with.contains("123456"));
        let without = get_page(true, "x.apk", true, None, "PC");
        assert!(!without.contains("123456"));
    }
}
