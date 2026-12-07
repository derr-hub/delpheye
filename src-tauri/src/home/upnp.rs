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
