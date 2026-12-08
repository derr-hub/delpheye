//! Checks the home's centre end to end, as a phone would: a PC as the centre, a Linux agent as a member.
//!
//!     cargo run --example hubprobe -- PC_IP:PORT PC_CODE AGENT_IP:PORT AGENT_CODE
//!
//! Pairs with both (SPAKE2 + the link), makes the PC the centre and introduces them, then reads the member
//! through the centre (`/members`), waits for events, and sends a request to the member *through* the centre
//! (`/relay`) — sealed to the member, so the centre only carries it. A test tool: forget "Hub probe" on both
//! afterwards (on the PC: companion_forget_phone; on the agent: its state is a test copy).

use std::io::{Read, Write};
use std::net::TcpStream;

use serde_json::{Value, json};

fn post(at: &str, path: &str, body: &Value) -> Value {
    let mut s = TcpStream::connect(at).expect("connect");
    let b = body.to_string();
    write!(s, "POST {path} HTTP/1.1\r\nHost: {at}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", b.len()).unwrap();
    let mut r = String::new();
    s.read_to_string(&mut r).unwrap();
    serde_json::from_str(r.split_once("\r\n\r\n").map(|x| x.1).unwrap_or("")).unwrap_or(Value::Null)
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn ask(me: &link::Keys, at: &str, key: &[u8], path: &str, body: Value) -> Value {
    let (wire, pending) = link::request(me, key, path, &body, now()).unwrap();
    let (st, b) = pending.answer(&post(at, "/v1/link", &wire)).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(st < 400, "{path}: {st} {b}");
    b
}

fn pair(me: &link::Keys, at: &str, code: &str) -> [u8; 32] {
    let (c, wire) = link::pake_start(code);
    let key = c.finish(&post(at, "/v1/pake", &wire)).expect("pake");
    ask(me, at, &key, "/pair", json!({ "code": code, "device": "Hub probe" }));
    key
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (pc_at, pc_code, ag_at, ag_code) = (&a[1], &a[2], &a[3], &a[4]);
    let me = link::Keys::new();
    let pc = pair(&me, pc_at, pc_code);
    let ag = pair(&me, ag_at, ag_code);
    println!("paired with both");
    let host = |at: &str| at.split(':').next().unwrap().to_string();
    let port = |at: &str| at.split(':').nth(1).unwrap().parse::<u16>().unwrap();
    let peers = json!([
        { "name": "PC", "key": link::b64(&pc), "hosts": [host(pc_at)], "port": port(pc_at), "kind": "pc", "role": "centre" },
        { "name": "Server", "key": link::b64(&ag), "hosts": [host(ag_at)], "port": port(ag_at), "kind": "linux", "role": "member" },
    ]);
    ask(&me, pc_at, &pc, "/role/set", json!({ "role": "centre", "centre": "PC", "peers": peers }));
    ask(&me, ag_at, &ag, "/role/set", json!({ "role": "member", "centre": "PC", "peers": peers }));
    println!("roles set and devices introduced; waiting for the centre's turn over its members…");
    let mut seen = Value::Null;
    for _ in 0..12 {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let m = ask(&me, pc_at, &pc, "/members", json!({}));
        if m["members"][0]["power"] == "active" {
            seen = m;
            break;
        }
    }
    println!("members via the centre: power {} cpu {}", seen["members"][0]["power"], seen["members"][0]["status"]["cpu"]);
    assert_eq!(seen["members"][0]["power"], "active", "the centre reads its member");
    let ev = ask(&me, pc_at, &pc, "/events", json!({ "after": 0, "wait": 0 }));
    println!("events: seq {} members {}", ev["seq"], ev["members"].as_array().map(|x| x.len()).unwrap_or(0));
    // A request to the server, carried by the centre: sealed to the server, so the centre cannot read it.
    let (inner, pending) = link::request(&me, &ag, "/status", &json!({}), now()).unwrap();
    let carried = ask(&me, pc_at, &pc, "/relay", json!({ "to": link::b64(&ag), "wire": inner }));
    let (st, body) = pending.answer(&carried["answer"]).expect("the member's own answer");
    println!("relay through the centre: {st}, server name {}", body["name"]);
    assert_eq!(st, 200);
    // Put things back: no roles, no introductions.
    ask(&me, pc_at, &pc, "/role/set", json!({ "role": "centre", "centre": "", "peers": [] }));
    println!("ALL GOOD");
}
