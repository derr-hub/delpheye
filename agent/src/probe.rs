//! What the server is like right now, read the way Linux tells it: /proc, /sys and a few standard tools
//! (df, ps, ss, systemctl, journalctl). Every reading is optional: what a system does not have is left out.
//! The parsers take text, so they are tested on sample output.

use std::process::Command;

pub fn read(path: &str) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

pub fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(cmd).args(args).env("LC_ALL", "C").output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The busy and total jiffies of all CPUs, from the first line of /proc/stat.
pub fn cpu_times(stat: &str) -> Option<(u64, u64)> {
    let line = stat.lines().find(|l| l.starts_with("cpu "))?;
    let v: Vec<u64> = line.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
    if v.len() < 4 {
        return None;
    }
    let idle = v[3] + v.get(4).copied().unwrap_or(0);
    let total: u64 = v.iter().take(8).sum();
    Some((total - idle, total))
}

/// Memory in use, percent, from /proc/meminfo (MemAvailable counts caches as free, as people expect).
pub fn memory(meminfo: &str) -> Option<(f64, u64)> {
    let get = |k: &str| meminfo.lines().find(|l| l.starts_with(k)).and_then(|l| l.split_whitespace().nth(1)).and_then(|x| x.parse::<u64>().ok());
    let total = get("MemTotal:")?;
    let avail = get("MemAvailable:")?;
    Some(((total - avail) as f64 * 100.0 / total.max(1) as f64, total * 1024))
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Disk {
    pub mount: String,
    pub used: u64,
    pub total: u64,
}

/// Real file systems from `df -P -B1` (no tmpfs, overlays or snap images).
pub fn disks(df: &str) -> Vec<Disk> {
    df.lines()
        .skip(1)
        .filter_map(|l| {
            let c: Vec<&str> = l.split_whitespace().collect();
            if c.len() < 6 {
                return None;
            }
            let (fs, mount) = (c[0], c[5..].join(" "));
            if !fs.starts_with("/dev/") || fs.starts_with("/dev/loop") || mount.starts_with("/snap") || mount.starts_with("/boot/efi") {
                return None;
            }
            Some(Disk { mount, used: c[2].parse().ok()?, total: c[1].parse().ok()? })
        })
        .collect()
}

/// The hottest thermal zone, °C (the kernel gives millidegrees).
pub fn hottest(zones: &[String]) -> Option<f64> {
    zones.iter().filter_map(|z| z.trim().parse::<f64>().ok()).map(|m| m / 1000.0).filter(|t| *t > 0.0 && *t < 130.0).max_by(f64::total_cmp)
}

pub fn temperature() -> Option<f64> {
    let zones: Vec<String> = std::fs::read_dir("/sys/class/thermal").ok()?.filter_map(|e| e.ok()).filter_map(|e| read(&format!("{}/temp", e.path().display()))).collect();
    hottest(&zones)
}

/// Units systemd says failed.
pub fn failed_units(out: &str) -> Vec<String> {
    out.lines().filter_map(|l| l.split_whitespace().find(|w| w.contains('.')).map(str::to_string)).filter(|u| !u.starts_with('●')).collect()
}

/// TCP ports something listens on for the network (not only for this machine), from /proc/net/tcp(6).
pub fn listening(tcp: &str) -> Vec<u16> {
    let mut v: Vec<u16> = tcp
        .lines()
        .skip(1)
        .filter_map(|l| {
            let c: Vec<&str> = l.split_whitespace().collect();
            if c.len() < 4 || c[3] != "0A" {
                return None;
            }
            let (addr, port) = c[1].rsplit_once(':')?;
            // Bound to loopback only (127.0.0.1 or ::1): not reachable from the network.
            if addr == "0100007F" || addr == "00000000000000000000000001000000" {
                return None;
            }
            u16::from_str_radix(port, 16).ok()
        })
        .collect();
    v.sort_unstable();
    v.dedup();
    v
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub memory: u64,
}

/// `ps -eo pid=,comm=,pcpu=,rss= --sort=-pcpu`.
pub fn procs(ps: &str) -> Vec<Proc> {
    ps.lines()
        .filter_map(|l| {
            let c: Vec<&str> = l.split_whitespace().collect();
            if c.len() < 4 {
                return None;
            }
            let n = c.len();
            Some(Proc { pid: c[0].parse().ok()?, name: c[1..n - 2].join(" "), cpu: c[n - 2].parse().ok()?, memory: c[n - 1].parse::<u64>().ok()? * 1024 })
        })
        .collect()
}

/// SSH sign-ins from the journal (or auth.log): failed ones by address, and accepted ones.
#[derive(Debug, Default, PartialEq)]
pub struct Ssh {
    pub failed: Vec<(String, u32)>,
    pub accepted: Vec<(String, String)>,
}

pub fn ssh(log: &str) -> Ssh {
    let mut s = Ssh::default();
    for l in log.lines() {
        let from = l.split(" from ").nth(1).and_then(|r| r.split_whitespace().next()).map(str::to_string);
        if l.contains("Failed password") || l.contains("Invalid user") || l.contains("authentication failure") {
            if let Some(ip) = from {
                match s.failed.iter_mut().find(|x| x.0 == ip) {
                    Some(x) => x.1 += 1,
                    None => s.failed.push((ip, 1)),
                }
            }
        } else if l.contains("Accepted ") {
            let user = l.split(" for ").nth(1).and_then(|r| r.split_whitespace().next()).unwrap_or("?").to_string();
            if let Some(ip) = from {
                s.accepted.push((user, ip));
            }
        }
    }
    s.failed.sort_by(|a, b| b.1.cmp(&a.1));
    s
}

/// Recent SSH log lines: the journal if it can be read, else auth.log's tail.
pub fn ssh_log(minutes: u32) -> String {
    let since = format!("-{minutes}min");
    run("journalctl", &["-u", "ssh", "-u", "sshd", "--since", &since, "--no-pager", "-o", "cat"])
        .filter(|s| !s.trim().is_empty() && !s.contains("No entries"))
        .or_else(|| read("/var/log/auth.log").map(|a| a.lines().rev().take(400).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n")))
        .unwrap_or_default()
}

/// "Ubuntu 24.04.1 LTS" from /etc/os-release.
pub fn os_name(release: &str) -> Option<String> {
    release.lines().find_map(|l| l.strip_prefix("PRETTY_NAME=")).map(|v| v.trim_matches('"').to_string())
}

/// Bytes received and sent on all real interfaces, from /proc/net/dev.
pub fn net_bytes(dev: &str) -> (u64, u64) {
    dev.lines()
        .skip(2)
        .filter_map(|l| {
            let (name, rest) = l.split_once(':')?;
            let name = name.trim();
            if name == "lo" || name.starts_with("docker") || name.starts_with("veth") || name.starts_with("br-") {
                return None;
            }
            let c: Vec<u64> = rest.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            Some((*c.first()?, *c.get(8)?))
        })
        .fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cpu_memory_and_disks() {
        assert_eq!(cpu_times("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4"), Some((200, 1000)));
        let (pct, total) = memory("MemTotal:       8000000 kB\nMemFree:  100 kB\nMemAvailable:   2000000 kB\n").unwrap();
        assert_eq!((pct.round(), total), (75.0, 8_192_000_000));
        let df = "Filesystem 1-blocks Used Available Capacity Mounted on\n/dev/sda2 100000 90000 10000 90% /\ntmpfs 100 0 100 0% /run\n/dev/loop3 10 10 0 100% /snap/core/1\n/dev/sdb1 500 100 400 20% /mnt/data disk\n";
        assert_eq!(disks(df), vec![Disk { mount: "/".into(), used: 90000, total: 100000 }, Disk { mount: "/mnt/data disk".into(), used: 100, total: 500 }]);
        assert_eq!(hottest(&["45000\n".into(), "61500".into(), "x".into()]), Some(61.5));
    }

    #[test]
    fn reads_ports_units_and_processes() {
        let tcp = "  sl  local_address rem_address   st\n   0: 0100007F:0CEA 00000000:0000 0A 0\n   1: 00000000:0016 00000000:0000 0A 0\n   2: 00000000:1F90 0102A8C0:C350 01 0\n";
        assert_eq!(listening(tcp), vec![22]);
        assert_eq!(failed_units("nginx.service loaded failed failed A high performance web server\n"), vec!["nginx.service"]);
        assert_eq!(procs("  812 node 23.5 204800\n 1 systemd 0.0 12000\n")[0], Proc { pid: 812, name: "node".into(), cpu: 23.5, memory: 209_715_200 });
    }

    #[test]
    fn reads_ssh_attempts() {
        let log = "Failed password for root from 192.168.1.66 port 50122 ssh2\nInvalid user admin from 192.168.1.66 port 50124\nAccepted publickey for danii from 192.168.1.10 port 40000 ssh2: ED25519\n";
        let s = ssh(log);
        assert_eq!(s.failed, vec![("192.168.1.66".into(), 2)]);
        assert_eq!(s.accepted, vec![("danii".into(), "192.168.1.10".into())]);
        assert_eq!(os_name("NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n").as_deref(), Some("Ubuntu 24.04.1 LTS"));
        assert_eq!(net_bytes("Inter-|\n face |bytes\n    lo: 5 0 0 0 0 0 0 0 5 0\n  eth0: 100 1 0 0 0 0 0 0 40 1\n"), (100, 40));
    }
}
