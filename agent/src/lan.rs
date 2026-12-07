//! The home network from the server's side (it runs day and night, so it watches when the PCs sleep):
//! who is on it (the kernel's ARP table, after a light nudge of every address), whether someone answers
//! for the router, and whether the router and the internet are there.

use std::net::{Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct Neighbour {
    pub ip: Ipv4Addr,
    pub mac: String,
}

/// /proc/net/arp: complete entries only.
pub fn arp(text: &str) -> Vec<Neighbour> {
    text.lines()
        .skip(1)
        .filter_map(|l| {
            let c: Vec<&str> = l.split_whitespace().collect();
            if c.len() < 6 || c[2] == "0x0" || c[3] == "00:00:00:00:00:00" {
                return None;
            }
            Some(Neighbour { ip: c[0].parse().ok()?, mac: c[3].to_uppercase() })
        })
        .collect()
}

/// The default route's router, from /proc/net/route (addresses in little-endian hex).
pub fn gateway(route: &str) -> Option<Ipv4Addr> {
    route.lines().skip(1).find_map(|l| {
        let c: Vec<&str> = l.split_whitespace().collect();
        if c.len() < 3 || c[1] != "00000000" {
            return None;
        }
        let g = u32::from_str_radix(c[2], 16).ok()?;
        (g != 0).then(|| Ipv4Addr::from(g.swap_bytes()))
    })
}

/// This server's address on the network the router is on (no packet is sent to learn it).
pub fn own_address(gw: Ipv4Addr) -> Option<Ipv4Addr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect((gw, 9)).ok()?;
    match s.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v) => Some(v),
        _ => None,
    }
}

/// One empty datagram to every address of the /24: the kernel asks each by ARP who has it, so the table
/// fills without needing the right to ping.
pub fn nudge(own: Ipv4Addr) {
    let Ok(s) = UdpSocket::bind("0.0.0.0:0") else { return };
    let o = own.octets();
    for x in 1..=254u8 {
        let ip = Ipv4Addr::new(o[0], o[1], o[2], x);
        if ip != own {
            let _ = s.send_to(&[], (ip, 9));
        }
    }
    std::thread::sleep(Duration::from_secs(3));
}

/// Something answers at the address: a refused connection proves it is there as much as an accepted one.
pub fn answers(ip: Ipv4Addr, ports: &[u16]) -> bool {
    ports.iter().any(|p| match TcpStream::connect_timeout(&SocketAddr::from((ip, *p)), Duration::from_millis(800)) {
        Ok(_) => true,
        Err(e) => e.kind() == std::io::ErrorKind::ConnectionRefused,
    })
}

/// The internet behind the router: a connection to two well-known public resolvers (nothing is sent).
pub fn internet() -> bool {
    [Ipv4Addr::new(1, 1, 1, 1), Ipv4Addr::new(8, 8, 8, 8)].iter().any(|ip| TcpStream::connect_timeout(&SocketAddr::from((*ip, 443)), Duration::from_secs(2)).is_ok())
}

#[derive(Debug, PartialEq)]
pub enum Gw {
    Same,
    Learn(String),
    Spoof { now: String, other: Ipv4Addr },
    Changed { now: String },
    Unknown,
}

pub fn judge(learned: Option<&str>, table: &[Neighbour], gw: Ipv4Addr) -> Gw {
    let Some(now) = table.iter().find(|n| n.ip == gw).map(|n| n.mac.clone()) else { return Gw::Unknown };
    let Some(was) = learned else { return Gw::Learn(now) };
    if was == now {
        return Gw::Same;
    }
    match table.iter().find(|n| n.mac == now && n.ip != gw) {
        Some(o) => Gw::Spoof { now, other: o.ip },
        None => Gw::Changed { now },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_kernel_tables() {
        let a = "IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:ff     *        eth0\n192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        assert_eq!(arp(a), vec![Neighbour { ip: Ipv4Addr::new(192, 168, 1, 1), mac: "AA:BB:CC:DD:EE:FF".into() }]);
        let r = "Iface\tDestination\tGateway \tFlags\n eth0\t00000000\t0101A8C0\t0003\n eth0\t0001A8C0\t00000000\t0001\n";
        assert_eq!(gateway(r), Some(Ipv4Addr::new(192, 168, 1, 1)));
        let gw = Ipv4Addr::new(192, 168, 1, 1);
        let spoof = vec![Neighbour { ip: gw, mac: "BB".into() }, Neighbour { ip: Ipv4Addr::new(192, 168, 1, 5), mac: "BB".into() }];
        assert_eq!(judge(Some("AA"), &spoof, gw), Gw::Spoof { now: "BB".into(), other: Ipv4Addr::new(192, 168, 1, 5) });
    }
}
