//! Who is on the home network: every device Windows can see next to it (its neighbour table, after a
//! light ping of the network's addresses), with a name from wherever the device tells one (the router's
//! DNS, NetBIOS, mDNS), a maker guessed from its address, and a kind guessed from all of that and from
//! which common doors (ports) it answers on. Everything here only asks; nothing is changed anywhere.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// A network this PC is on: its own address there and the router's.
#[derive(Clone, Debug)]
pub struct Net {
    pub own: Ipv4Addr,
    pub gateway: Ipv4Addr,
    pub own_mac: String,
    pub adapter: String,
    pub dns: Vec<String>,
}

/// The real networks (with a router), not VPNs or virtual adapters.
pub fn networks() -> Vec<Net> {
    crate::network::win::adapters()
        .into_iter()
        .filter(|a| a.up && (a.kind == "wifi" || a.kind == "ethernet") && !a.gateways.is_empty())
        .filter_map(|a| {
            let own = a.ipv4.iter().filter_map(|x| x.parse::<Ipv4Addr>().ok()).find(|ip| ip.is_private())?;
            let gateway = a.gateways.iter().filter_map(|x| x.parse::<Ipv4Addr>().ok()).next()?;
            Some(Net { own, gateway, own_mac: norm_mac(&a.mac), adapter: a.name.clone(), dns: a.dns.clone() })
        })
        .collect()
}

/// "AA-BB-cc:dd…" → "AA:BB:CC:DD:EE:FF".
pub fn norm_mac(m: &str) -> String {
    m.replace('-', ":").to_uppercase()
}

/// A device the neighbour table names: its address and hardware address.
#[derive(Clone, Debug, PartialEq)]
pub struct Neighbour {
    pub ip: Ipv4Addr,
    pub mac: String,
    /// Windows confirmed it recently (reachable, delay or probe), not just remembered (stale).
    pub fresh: bool,
}

/// Windows' IPv4 neighbour table (what ARP learned), home addresses only.
pub fn neighbours() -> Vec<Neighbour> {
    use windows::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIpNetTable2, MIB_IPNET_TABLE2};
    use windows::Win32::Networking::WinSock::AF_INET;
    let mut out = Vec::new();
    let mut table: *mut MIB_IPNET_TABLE2 = std::ptr::null_mut();
    // SAFETY: the table Windows allocates is read within its own count and freed with FreeMibTable.
    unsafe {
        if GetIpNetTable2(AF_INET, &mut table).is_err() || table.is_null() {
            return out;
        }
        let rows = std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize);
        for r in rows {
            let ip = Ipv4Addr::from(u32::from_be(r.Address.Ipv4.sin_addr.S_un.S_addr));
            let len = (r.PhysicalAddressLength as usize).min(r.PhysicalAddress.len());
            let mac = &r.PhysicalAddress[..len];
            // 0 unreachable, 1 incomplete, 2 probe, 3 delay, 4 stale, 5 reachable, 6 permanent.
            let state = r.State.0;
            if len != 6 || state <= 1 || mac.iter().all(|b| *b == 0) || mac.iter().all(|b| *b == 0xff) || mac[0] & 1 == 1 {
                continue;
            }
            if !ip.is_private() || ip.octets()[3] == 255 || ip.octets()[3] == 0 {
                continue;
            }
            let mac = mac.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
            out.push(Neighbour { ip, mac, fresh: matches!(state, 2 | 3 | 5) });
        }
        FreeMibTable(table as *const _);
    }
    out
}

/// Pings every address of the network's /24 (at most 254, 64 at a time) so that Windows learns who is
/// there. Returns the addresses that answered.
pub fn sweep(net: &Net) -> Vec<Ipv4Addr> {
    let o = net.own.octets();
    let todo: Arc<Mutex<Vec<Ipv4Addr>>> = Arc::new(Mutex::new((1..=254u8).map(|x| Ipv4Addr::new(o[0], o[1], o[2], x)).filter(|ip| *ip != net.own).collect()));
    let answered: Arc<Mutex<Vec<Ipv4Addr>>> = Arc::new(Mutex::new(Vec::new()));
    let workers: Vec<_> = (0..64)
        .map(|_| {
            let (todo, answered) = (todo.clone(), answered.clone());
            std::thread::spawn(move || {
                loop {
                    let Some(ip) = todo.lock().unwrap().pop() else { break };
                    if crate::network::win::ping(ip, 600).is_some() {
                        answered.lock().unwrap().push(ip);
                    }
                }
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    let v = answered.lock().unwrap().clone();
    v
}

/// The doors worth knocking on to tell what a device is.
pub const PORTS: &[u16] = &[22, 80, 443, 445, 554, 631, 1883, 3389, 5000, 5001, 8008, 8009, 8080, 9100, 47811, 47812, 62078];

/// Which of `PORTS` answer, knocking on all of them at once (300 ms each).
pub fn ports(ip: Ipv4Addr) -> Vec<u16> {
    let found = Arc::new(Mutex::new(Vec::new()));
    let ts: Vec<_> = PORTS
        .iter()
        .map(|&p| {
            let found = found.clone();
            std::thread::spawn(move || {
                if TcpStream::connect_timeout(&SocketAddr::from((ip, p)), Duration::from_millis(300)).is_ok() {
                    found.lock().unwrap().push(p);
                }
            })
        })
        .collect();
    for t in ts {
        let _ = t.join();
    }
    let mut v = found.lock().unwrap().clone();
    v.sort_unstable();
    v
}

/// The computer name a Windows PC, a NAS or a printer tells over NetBIOS (UDP 137), if it does.
pub fn netbios(ip: Ipv4Addr) -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(Duration::from_millis(500))).ok()?;
    // A node status request for the wildcard name "*".
    let mut q = vec![0x13, 0x37, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20, b'C', b'K'];
    q.extend(std::iter::repeat_n(b'A', 30));
    q.extend([0x00, 0x00, 0x21, 0x00, 0x01]);
    sock.send_to(&q, (ip, 137)).ok()?;
    let mut buf = [0u8; 1024];
    let (n, _) = sock.recv_from(&mut buf).ok()?;
    parse_netbios(&buf[..n])
}

/// The first unique workstation name in a node status answer.
pub fn parse_netbios(b: &[u8]) -> Option<String> {
    // Header (12) + the echoed name (34) + type, class, ttl, length (10) = 56, then the name count.
    let count = *b.get(56)? as usize;
    for i in 0..count {
        let at = 57 + i * 18;
        let entry = b.get(at..at + 18)?;
        let (name, suffix, group) = (&entry[..15], entry[15], entry[16] & 0x80 != 0);
        if suffix == 0x00 && !group {
            let s = String::from_utf8_lossy(name).trim().to_string();
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

/// The name a phone, a Mac, a TV or a Linux box gives itself over mDNS ("…local"), asked directly.
pub fn mdns(ip: Ipv4Addr) -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(Duration::from_millis(500))).ok()?;
    let o = ip.octets();
    let name = format!("{}.{}.{}.{}.in-addr.arpa", o[3], o[2], o[1], o[0]);
    sock.send_to(&dns_query(&name, 12), (ip, 5353)).ok()?;
    let mut buf = [0u8; 1500];
    let (n, _) = sock.recv_from(&mut buf).ok()?;
    parse_ptr(&buf[..n]).map(|s| s.trim_end_matches('.').trim_end_matches(".local").to_string()).filter(|s| !s.is_empty())
}

pub fn dns_query(name: &str, qtype: u16) -> Vec<u8> {
    let mut q = vec![0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
    for label in name.split('.') {
        q.push(label.len() as u8);
        q.extend(label.as_bytes());
    }
    q.extend([0x00, (qtype >> 8) as u8, qtype as u8, 0x00, 0x01]);
    q
}

/// Reads a (possibly compressed) DNS name at `at`; returns it and where the record goes on.
fn read_name(b: &[u8], mut at: usize) -> Option<(String, usize)> {
    let mut parts = Vec::new();
    let mut end = None;
    for _ in 0..64 {
        let len = *b.get(at)? as usize;
        if len == 0 {
            return Some((parts.join("."), end.unwrap_or(at + 1)));
        }
        if len & 0xc0 == 0xc0 {
            let ptr = ((len & 0x3f) << 8) | *b.get(at + 1)? as usize;
            end.get_or_insert(at + 2);
            at = ptr;
            continue;
        }
        parts.push(String::from_utf8_lossy(b.get(at + 1..at + 1 + len)?).into_owned());
        at += 1 + len;
    }
    None
}

/// The first PTR answer's target name.
pub fn parse_ptr(b: &[u8]) -> Option<String> {
    let qd = u16::from_be_bytes([*b.get(4)?, *b.get(5)?]) as usize;
    let an = u16::from_be_bytes([*b.get(6)?, *b.get(7)?]) as usize;
    let mut at = 12;
    for _ in 0..qd {
        at = read_name(b, at)?.1 + 4;
    }
    for _ in 0..an {
        let (_, next) = read_name(b, at)?;
        let rtype = u16::from_be_bytes([*b.get(next)?, *b.get(next + 1)?]);
        let len = u16::from_be_bytes([*b.get(next + 8)?, *b.get(next + 9)?]) as usize;
        if rtype == 12 {
            return read_name(b, next + 10).map(|x| x.0);
        }
        at = next + 10 + len;
    }
    None
}

/// The best name a device gives: the router's DNS (its DHCP list), then NetBIOS, then mDNS.
pub fn name_of(ip: Ipv4Addr) -> Option<(String, &'static str)> {
    if let Some(n) = crate::network::win::reverse(IpAddr::V4(ip)) {
        let short = n.split('.').next().unwrap_or(&n).to_string();
        // Some routers answer every address with a made-up name of the address itself.
        if !short.is_empty() && !short.chars().all(|c| c.is_ascii_digit() || c == '-') {
            return Some((short, "dns"));
        }
    }
    if let Some(n) = netbios(ip) {
        return Some((n, "netbios"));
    }
    mdns(ip).map(|n| (n, "mdns"))
}

/// A hardware address the device made up for this network (phones and laptops do it for privacy).
pub fn random_mac(mac: &str) -> bool {
    u8::from_str_radix(&mac[..2.min(mac.len())], 16).is_ok_and(|b| b & 2 != 0)
}

/// Makers known by the first half of their hardware addresses — a hint, not proof.
const MAKERS: &[(&str, &str)] = &[
    ("B8:27:EB", "Raspberry Pi"),
    ("DC:A6:32", "Raspberry Pi"),
    ("E4:5F:01", "Raspberry Pi"),
    ("D8:3A:DD", "Raspberry Pi"),
    ("2C:CF:67", "Raspberry Pi"),
    ("24:0A:C4", "Espressif"),
    ("30:AE:A4", "Espressif"),
    ("84:F3:EB", "Espressif"),
    ("A4:CF:12", "Espressif"),
    ("24:6F:28", "Espressif"),
    ("3C:71:BF", "Espressif"),
    ("5C:CF:7F", "Espressif"),
    ("18:FE:34", "Espressif"),
    ("60:01:94", "Espressif"),
    ("EC:FA:BC", "Espressif"),
    ("CC:50:E3", "Espressif"),
    ("BC:DD:C2", "Espressif"),
    ("00:11:32", "Synology"),
    ("00:17:88", "Philips Hue"),
    ("00:0E:58", "Sonos"),
    ("44:19:B6", "Hikvision"),
    ("98:B6:E9", "Nintendo"),
    ("F4:F5:D8", "Google"),
    ("F4:F5:E8", "Google"),
    ("24:A4:3C", "Ubiquiti"),
    ("44:D9:E7", "Ubiquiti"),
    ("78:8A:20", "Ubiquiti"),
    ("F0:9F:C2", "Ubiquiti"),
    ("FC:EC:DA", "Ubiquiti"),
    ("4C:5E:0C", "MikroTik"),
    ("6C:3B:6B", "MikroTik"),
    ("D4:CA:6D", "MikroTik"),
    ("CC:2D:E0", "MikroTik"),
    ("B8:69:F4", "MikroTik"),
];

pub fn maker(mac: &str) -> Option<&'static str> {
    let head = mac.get(..8)?;
    MAKERS.iter().find(|(p, _)| *p == head).map(|(_, m)| *m).or_else(|| registry(head))
}

/// The IEEE registry of hardware makers (1.1), from Wireshark's copy of it, built into the app: the maker of
/// any device by the first half of its address. Kept as text: the makers' names, then "PREFIX" + index lines.
static REGISTRY: &str = include_str!("makers.txt");

fn registry(head: &str) -> Option<&'static str> {
    use std::collections::HashMap;
    use std::sync::OnceLock;
    static TABLE: OnceLock<(Vec<&'static str>, HashMap<u32, u32>)> = OnceLock::new();
    let (names, table) = TABLE.get_or_init(|| {
        let mut lines = REGISTRY.lines();
        let n: usize = lines.next().and_then(|l| l.trim().parse().ok()).unwrap_or(0);
        let names: Vec<&'static str> = lines.by_ref().take(n).collect();
        let table = lines.filter_map(|l| Some((u32::from_str_radix(l.get(..6)?, 16).ok()?, u32::from_str_radix(l.get(6..)?, 16).ok()?))).collect();
        (names, table)
    });
    let key = u32::from_str_radix(&head.replace([':', '-'], ""), 16).ok()?;
    table.get(&key).and_then(|i| names.get(*i as usize)).copied()
}

/// What a device probably is, from everything known about it.
pub fn kind_of(name: &str, maker: Option<&str>, ports: &[u16], gateway: bool, random: bool) -> &'static str {
    let n = name.to_lowercase();
    let has = |p: u16| ports.contains(&p);
    let says = |words: &[&str]| words.iter().any(|w| n.contains(w));
    // A phone sharing its internet (a hotspot) is the router of that network, but still a phone.
    if gateway && !says(&["android", "iphone", "ipad", "galaxy", "pixel", "redmi", "xiaomi"]) {
        return "router";
    }
    if has(47811) {
        return "delpheye";
    }
    if has(47812) {
        return "agent";
    }
    if says(&["tv", "bravia", "webos", "tizen", "androidtv", "chromecast", "roku", "firetv", "shield"]) || has(8008) || has(8009) {
        return "tv";
    }
    if says(&["printer", "laserjet", "deskjet", "officejet", "epson", "canon", "brother", "pixma"]) || has(9100) || has(631) {
        return "printer";
    }
    if matches!(maker, Some("Hikvision")) || says(&["camera", "cam", "ipc", "doorbell"]) || has(554) {
        return "camera";
    }
    if matches!(maker, Some("Synology")) || says(&["nas", "diskstation", "synology", "qnap", "truenas"]) || (has(5000) && has(5001)) {
        return "nas";
    }
    if matches!(maker, Some("Nintendo")) || maker.is_some_and(|m| m.starts_with("Sony Interactive")) || says(&["xbox", "playstation", "ps4", "ps5", "nintendo", "switch"]) {
        return "console";
    }
    if matches!(maker, Some("Sonos")) || says(&["sonos", "echo", "homepod", "speaker", "alexa"]) {
        return "speaker";
    }
    if matches!(maker, Some("Espressif") | Some("Philips Hue")) || says(&["esp", "tasmota", "shelly", "tuya", "plug", "bulb", "hue", "sensor", "vacuum", "roborock"]) || has(1883) {
        return "iot";
    }
    // Makers that make (almost) only phones and tablets.
    let phone_maker = maker.is_some_and(|m| ["Xiaomi", "OnePlus", "Guangdong Oppo", "OPPO", "vivo", "Realme", "Honor Device", "Huawei Device", "Motorola Mobility", "Samsung Electro", "Fairphone", "Nothing Technology"].iter().any(|p| m.starts_with(p)));
    if has(62078) || phone_maker || says(&["iphone", "ipad", "galaxy", "pixel", "redmi", "xiaomi", "android", "oneplus", "huawei", "honor", "oppo", "realme", "phone"]) {
        return "phone";
    }
    if has(445) || has(3389) || says(&["desktop-", "laptop-", "-pc", "macbook", "imac", "thinkpad", "notebook"]) {
        return "pc";
    }
    if matches!(maker, Some("Raspberry Pi")) || has(22) {
        return "server";
    }
    if random {
        return "phone";
    }
    "unknown"
}

/// One device as the home page and the phone show it (and as it is kept).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Device {
    pub mac: String,
    pub ip: String,
    pub name: String,
    /// Where the name came from: "dns", "netbios", "mdns", "router", "self", "user".
    pub name_from: String,
    pub maker: Option<String>,
    pub kind: String,
    pub ports: Vec<u16>,
    pub first_seen: i64,
    pub last_seen: i64,
    pub online: bool,
    pub trusted: bool,
    pub watched: bool,
    pub random_mac: bool,
    /// This PC itself, or the router.
    pub this_pc: bool,
    pub gateway: bool,
    /// When its name and doors were last asked (0 = never).
    pub looked: i64,
    /// The paired phone with the DelphEye app at this address, if one is (it can get messages).
    pub app: Option<String>,
    /// What the person says it is: "" (not sorted yet), "mine", "family", "guest" or "stranger".
    pub trust: String,
    /// A guest's time runs out at (Unix seconds; 0 = no limit).
    pub guest_until: i64,
    /// This PC's other addresses (a cable and Wi-Fi at once).
    pub also: Vec<String>,
    /// Its model, as it says itself over UPnP ("UE55RU7400 TV") — 1.1.
    pub model: Option<String>,
}

/// Merges what one look found into the known list: new devices, new addresses, who is online now.
/// Returns the hardware addresses that were never seen before.
pub fn merge(known: &mut HashMap<String, Device>, seen: &[Neighbour], answered: &[Ipv4Addr], nets: &[Net], now: i64) -> Vec<String> {
    let mut fresh = Vec::new();
    for d in known.values_mut() {
        d.online = false;
    }
    for n in seen {
        let alive = n.fresh || answered.contains(&n.ip);
        let gateway = nets.iter().any(|x| x.gateway == n.ip);
        let d = known.entry(n.mac.clone()).or_insert_with(|| {
            fresh.push(n.mac.clone());
            Device { mac: n.mac.clone(), first_seen: now, kind: "unknown".into(), random_mac: random_mac(&n.mac), maker: maker(&n.mac).map(str::to_string), ..Default::default() }
        });
        d.ip = n.ip.to_string();
        d.gateway = gateway;
        if alive {
            d.online = true;
            d.last_seen = now;
        }
    }
    for net in nets {
        let d = known.entry(net.own_mac.clone()).or_insert_with(|| Device { mac: net.own_mac.clone(), first_seen: now, ..Default::default() });
        d.ip = net.own.to_string();
        d.this_pc = true;
        d.online = true;
        d.last_seen = now;
        d.kind = "pc".into();
        if d.name.is_empty() {
            d.name = sysinfo::System::host_name().unwrap_or_default();
            d.name_from = "self".into();
        }
    }
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_maker_is_known() {
        assert_eq!(maker("00:17:88:AA:BB:CC"), Some("Philips Hue"));
        // Apple's oldest block and a Samsung one, from the built-in registry.
        assert_eq!(maker("00:03:93:00:00:01"), Some("Apple"));
        assert!(maker("00:00:F0:12:34:56").is_some_and(|m| m.starts_with("Samsung")));
        assert_eq!(maker("FF:FF:FF:00:00:00"), None);
        // A phone maker's device with nothing else known is a phone.
        assert!(maker("58:44:98:00:00:01").is_some_and(|m| m.starts_with("Xiaomi")));
        assert_eq!(kind_of("", maker("58:44:98:00:00:01"), &[], false, false), "phone");
    }

    #[test]
    fn reads_a_netbios_name() {
        let mut b = vec![0u8; 57];
        b[56] = 2;
        let mut e1 = b"WORKGROUP      ".to_vec();
        e1.extend([0x00, 0x84, 0x00]);
        let mut e2 = b"DANYAKAI       ".to_vec();
        e2.extend([0x00, 0x04, 0x00]);
        b.extend(e1);
        b.extend(e2);
        assert_eq!(parse_netbios(&b).as_deref(), Some("DANYAKAI"));
    }

    #[test]
    fn reads_a_compressed_ptr_answer() {
        let q = dns_query("5.1.168.192.in-addr.arpa", 12);
        let mut b = q.clone();
        b[7] = 1; // one answer
        // Answer: name = pointer to the question (12), type PTR, class IN, ttl, then "phone.local".
        b.extend([0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 120]);
        let mut target = vec![5];
        target.extend(b"phone");
        target.push(5);
        target.extend(b"local");
        target.push(0);
        b.extend([0, target.len() as u8]);
        b.extend(target);
        assert_eq!(parse_ptr(&b).as_deref(), Some("phone.local"));
    }

    #[test]
    fn guesses_kinds() {
        assert_eq!(kind_of("", None, &[], true, false), "router");
        assert_eq!(kind_of("DESKTOP-AB12", None, &[445], false, false), "pc");
        assert_eq!(kind_of("", Some("Espressif"), &[80], false, false), "iot");
        assert_eq!(kind_of("Galaxy-S24", None, &[], false, true), "phone");
        assert_eq!(kind_of("", None, &[22], false, false), "server");
        assert_eq!(kind_of("", None, &[8009, 8008], false, false), "tv");
        assert_eq!(kind_of("", None, &[47812, 22], false, false), "agent");
        assert_eq!(maker("B8:27:EB:00:11:22"), Some("Raspberry Pi"));
        assert!(random_mac("DA:11:22:33:44:55"));
        assert!(!random_mac("B8:27:EB:00:11:22"));
    }

    #[test]
    fn merging_marks_new_and_online() {
        let nets = vec![Net { own: Ipv4Addr::new(192, 168, 1, 10), gateway: Ipv4Addr::new(192, 168, 1, 1), own_mac: "AA:AA:AA:AA:AA:AA".into(), adapter: "Wi-Fi".into(), dns: vec![] }];
        let seen = vec![
            Neighbour { ip: Ipv4Addr::new(192, 168, 1, 1), mac: "11:11:11:11:11:11".into(), fresh: true },
            Neighbour { ip: Ipv4Addr::new(192, 168, 1, 20), mac: "22:22:22:22:22:22".into(), fresh: false },
        ];
        let mut known = HashMap::new();
        let fresh = merge(&mut known, &seen, &[], &nets, 100);
        assert_eq!(fresh.len(), 2);
        assert!(known["11:11:11:11:11:11"].gateway && known["11:11:11:11:11:11"].online);
        // Remembered but not confirmed: not online.
        assert!(!known["22:22:22:22:22:22"].online);
        assert!(known["AA:AA:AA:AA:AA:AA"].this_pc);
        let fresh = merge(&mut known, &seen, &[Ipv4Addr::new(192, 168, 1, 20)], &nets, 200);
        assert!(fresh.is_empty());
        assert!(known["22:22:22:22:22:22"].online);
    }
}
