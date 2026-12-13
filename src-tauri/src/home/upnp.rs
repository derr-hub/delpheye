//! Doors to the internet that devices opened by themselves: through UPnP any program or gadget at home
//! can ask the router to forward a port from the internet to it, without a password. Games and
//! consoles do it legitimately; malware and cheap cameras do it too. This only reads the router's list.

use std::net::{Ipv4Addr, UdpSocket};
use std::time::{Duration, Instant};

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mapping {
    pub protocol: String,
    pub external: u16,
    pub client: String,
    pub internal: u16,
    pub description: String,
    pub enabled: bool,
}

impl Mapping {
    pub fn key(&self) -> String {
        format!("{}:{}:{}:{}", self.protocol, self.external, self.client, self.internal)
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(3))).http_status_as_error(false).build().into()
}

/// The router's UPnP description address, from its answer to a search on the home network.
fn find(gateway: Ipv4Addr) -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(Duration::from_millis(400))).ok()?;
    for st in ["urn:schemas-upnp-org:device:InternetGatewayDevice:1", "urn:schemas-upnp-org:service:WANIPConnection:1"] {
        let msg = format!("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: {st}\r\n\r\n");
        let _ = sock.send_to(msg.as_bytes(), "239.255.255.250:1900");
        let _ = sock.send_to(msg.as_bytes(), (gateway, 1900));
        let until = Instant::now() + Duration::from_millis(1500);
        let mut buf = [0u8; 2048];
        while Instant::now() < until {
            let Ok((n, from)) = sock.recv_from(&mut buf) else { continue };
            if from.ip() != std::net::IpAddr::V4(gateway) {
                continue;
            }
            let text = String::from_utf8_lossy(&buf[..n]);
            if let Some(loc) = header(&text, "location") {
                return Some(loc);
            }
        }
    }
    None
}

/// What a device says about itself over UPnP (1.1): its maker, model, its own name and kind. TVs, consoles,
/// printers, speakers and routers answer a search on the home network with a description address.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Said {
    pub maker: Option<String>,
    pub model: Option<String>,
    pub name: Option<String>,
    /// "tv", "speaker", "printer", "router", "nas", "camera", "console" — from the UPnP device type.
    pub kind: Option<&'static str>,
}

/// Asks the whole home network once (2 s) and reads every description that came back: address → what it said.
pub fn who_is_who() -> std::collections::HashMap<Ipv4Addr, Said> {
    let mut found: std::collections::HashMap<Ipv4Addr, String> = std::collections::HashMap::new();
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        let _ = sock.set_read_timeout(Some(Duration::from_millis(300)));
        let msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n";
        let _ = sock.send_to(msg.as_bytes(), "239.255.255.250:1900");
        let until = Instant::now() + Duration::from_millis(2500);
        let mut buf = [0u8; 2048];
        while Instant::now() < until {
            let Ok((n, from)) = sock.recv_from(&mut buf) else { continue };
            let std::net::IpAddr::V4(ip) = from.ip() else { continue };
            let text = String::from_utf8_lossy(&buf[..n]);
            if let Some(loc) = header(&text, "location").filter(|l| l.starts_with("http://")) {
                found.entry(ip).or_insert(loc);
            }
        }
    }
    let a = agent();
    let mut out = std::collections::HashMap::new();
    for (ip, loc) in found.into_iter().take(40) {
        // Only a description on the device itself: never follow an address elsewhere.
        if !loc.starts_with(&format!("http://{ip}:")) && !loc.starts_with(&format!("http://{ip}/")) {
            continue;
        }
        let Ok(mut r) = a.get(&loc).call() else { continue };
        let Ok(xml) = r.body_mut().with_config().limit(256 * 1024).read_to_string() else { continue };
        out.insert(ip, description(&xml));
    }
    out
}

/// What a UPnP description says.
pub fn description(xml: &str) -> Said {
    let clean = |s: Option<&str>| s.map(|x| x.replace("&amp;", "&").chars().filter(|c| !c.is_control()).take(60).collect::<String>()).filter(|x: &String| !x.is_empty());
    let ty = tag(xml, "deviceType").unwrap_or_default().to_lowercase();
    let model = clean(tag(xml, "modelName"));
    let all = format!("{ty} {} {}", model.clone().unwrap_or_default().to_lowercase(), tag(xml, "modelDescription").unwrap_or_default().to_lowercase());
    let kind = if all.contains("internetgatewaydevice") {
        Some("router")
    } else if all.contains("printer") {
        Some("printer")
    } else if all.contains("mediarenderer") && (all.contains("tv") || all.contains("television") || all.contains("bravia") || all.contains("webos") || all.contains("tizen")) {
        Some("tv")
    } else if all.contains("mediarenderer") || all.contains("speaker") || all.contains("sonos") {
        Some("speaker")
    } else if all.contains("mediaserver") && (all.contains("nas") || all.contains("diskstation") || all.contains("synology") || all.contains("qnap")) {
        Some("nas")
    } else if all.contains("camera") || all.contains("ipcam") || all.contains("nvr") {
        Some("camera")
    } else if all.contains("xbox") || all.contains("playstation") {
        Some("console")
    } else if all.contains("dial") || all.contains("tv") {
        Some("tv")
    } else {
        None
    };
    Said { maker: clean(tag(xml, "manufacturer")), model, name: clean(tag(xml, "friendlyName")), kind }
}

fn header(text: &str, name: &str) -> Option<String> {
    text.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string())
    })
}

fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&format!("</{name}>"))? + start;
    Some(xml[start..end].trim())
}

/// The WAN connection service's control address and type, from the router's description.
pub fn control(desc: &str, base: &str) -> Option<(String, String)> {
    for service in desc.split("<service>").skip(1) {
        let ty = tag(service, "serviceType")?;
        if ty.contains("WANIPConnection") || ty.contains("WANPPPConnection") {
            let url = tag(service, "controlURL")?;
            let full = if url.starts_with("http") {
                url.to_string()
            } else {
                let origin = base.split('/').take(3).collect::<Vec<_>>().join("/");
                format!("{origin}{}{url}", if url.starts_with('/') { "" } else { "/" })
            };
            return Some((full, ty.to_string()));
        }
    }
    None
}

pub fn parse_entry(xml: &str) -> Option<Mapping> {
    Some(Mapping {
        protocol: tag(xml, "NewProtocol")?.to_string(),
        external: tag(xml, "NewExternalPort")?.parse().ok()?,
        client: tag(xml, "NewInternalClient").unwrap_or_default().to_string(),
        internal: tag(xml, "NewInternalPort").and_then(|p| p.parse().ok()).unwrap_or(0),
        description: tag(xml, "NewPortMappingDescription").unwrap_or_default().to_string(),
        enabled: tag(xml, "NewEnabled").is_none_or(|e| e == "1"),
    })
}

/// Every forwarded port the router lists. None when the router has no UPnP (or it is off — good).
pub fn mappings(gateway: Ipv4Addr) -> Option<Vec<Mapping>> {
    let loc = find(gateway)?;
    let a = agent();
    let desc = a.get(&loc).call().ok()?.body_mut().read_to_string().ok()?;
    let (url, ty) = control(&desc, &loc)?;
    let mut out = Vec::new();
    for i in 0..128 {
        let body = format!(
            "<?xml version=\"1.0\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:GetGenericPortMappingEntry xmlns:u=\"{ty}\"><NewPortMappingIndex>{i}</NewPortMappingIndex></u:GetGenericPortMappingEntry></s:Body></s:Envelope>"
        );
        let Ok(mut r) = a.post(&url).header("Content-Type", "text/xml; charset=\"utf-8\"").header("SOAPAction", format!("\"{ty}#GetGenericPortMappingEntry\"")).send(body) else { break };
        if r.status().as_u16() >= 400 {
            break;
        }
        let Ok(text) = r.body_mut().read_to_string() else { break };
        match parse_entry(&text) {
            Some(m) => out.push(m),
            None => break,
        }
    }
    Some(out)
}

/// Ports that should never face the internet: remote desktop, file sharing, shells, VNC, telnet.
pub fn dangerous(port: u16) -> bool {
    matches!(port, 21 | 22 | 23 | 135 | 139 | 445 | 2323 | 3389 | 5900 | 5985 | 5986)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_says_what_it_is() {
        let tv = description("<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[TV] Samsung 7 Series (55)</friendlyName><manufacturer>Samsung Electronics</manufacturer><modelName>UE55RU7400 TV</modelName></device></root>");
        assert_eq!((tv.kind, tv.maker.as_deref(), tv.model.as_deref(), tv.name.as_deref()), (Some("tv"), Some("Samsung Electronics"), Some("UE55RU7400 TV"), Some("[TV] Samsung 7 Series (55)")));
        let p = description("<root><device><deviceType>urn:schemas-upnp-org:device:Printer:1</deviceType><manufacturer>HP</manufacturer><modelName>HP LaserJet M110we</modelName></device></root>");
        assert_eq!(p.kind, Some("printer"));
    }

    #[test]
    fn reads_the_router_description_and_entries() {
        let desc = "<root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3f</controlURL></service><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></root>";
        assert_eq!(control(desc, "http://192.168.1.1:5000/rootDesc.xml"), Some(("http://192.168.1.1:5000/ctl/IPConn".into(), "urn:schemas-upnp-org:service:WANIPConnection:1".into())));
        let entry = "<s:Envelope><s:Body><u:GetGenericPortMappingEntryResponse><NewRemoteHost></NewRemoteHost><NewExternalPort>3389</NewExternalPort><NewProtocol>TCP</NewProtocol><NewInternalPort>3389</NewInternalPort><NewInternalClient>192.168.1.23</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>RDP</NewPortMappingDescription></u:GetGenericPortMappingEntryResponse></s:Body></s:Envelope>";
        let m = parse_entry(entry).unwrap();
        assert_eq!((m.external, m.client.as_str(), m.description.as_str()), (3389, "192.168.1.23", "RDP"));
        assert!(dangerous(m.internal));
        assert_eq!(header("HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.1:5000/rootDesc.xml\r\n", "location").as_deref(), Some("http://192.168.1.1:5000/rootDesc.xml"));
    }
}

#[cfg(test)]
mod live {
    /// The devices of this home that describe themselves: `cargo test --lib home::upnp::live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn on_this_network() {
        for (ip, s) in super::who_is_who() {
            println!("{ip}: {:?}", s);
        }
    }
}
