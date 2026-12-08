//! Talks to a running DelphEye as a phone would, to check the secure link end to end:
//!
//!     cargo run --example probe -- 192.168.1.10:47811 123456 [qr-key|-] [agent]
//!
//! Learns the PC's key with the code (SPAKE2) and compares it with the QR's, pairs over the link, asks for the
//! status, plays the same request again (must be refused), and asks in the open with no token (refused).
//! A test tool: it pairs a phone named "Link probe" — forget it on the PC afterwards.

use std::io::{Read, Write};
use std::net::TcpStream;

use serde_json::{Value, json};

fn post(at: &str, path: &str, body: &Value) -> (u16, Value) {
    let mut s = TcpStream::connect(at).expect("connect");
    let b = body.to_string();
    write!(s, "POST {path} HTTP/1.1\r\nHost: {at}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", b.len()).unwrap();
    let mut r = String::new();
    s.read_to_string(&mut r).unwrap();
    let status = r.split_whitespace().nth(1).and_then(|x| x.parse().ok()).unwrap_or(0);
    let body = r.split_once("\r\n\r\n").map(|x| x.1).unwrap_or("");
    (status, serde_json::from_str(body).unwrap_or(Value::Null))
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (at, code) = (&args[1], &args[2]);
    let me = link::Keys::new();

    let (client, wire) = link::pake_start(code);
    let (st, answer) = post(at, "/v1/pake", &wire);
    let pc = client.finish(&answer).unwrap_or_else(|e| panic!("pake {st}: {e} {answer}"));
    println!("pake: PC key {} ({})", link::b64(&pc), link::fingerprint(&pc));
    if let Some(qr) = args.get(3).filter(|q| *q != "-") {
        assert_eq!(&link::b64(&pc), qr, "the key from the code must be the QR's");
        println!("pake: same key as the QR code");
    }

    let ask = |path: &str, body: Value| {
        let (wire, pending) = link::request(&me, &pc, path, &body, now()).unwrap();
        let (_, answer) = post(at, "/v1/link", &wire);
        (wire, pending.answer(&answer))
    };
    let (_, paired) = ask("/pair", json!({ "code": code, "device": "Link probe" }));
    println!("pair: {:?}", paired.as_ref().map(|(s, b)| (s, b.to_string())));
    let (wire, status) = ask("/status", json!({}));
    let (s, b) = status.expect("status");
    println!("status over the link: {s}, cpu {} name {}", b["cpu"], b["name"]);
    // 0.11: the home's centre and groups, over the link.
    let (_, role) = ask("/role/set", json!({ "role": "member", "centre": "nas-server" }));
    println!("role/set: {:?}", role.as_ref().map(|(s, b)| (s, b.to_string())));
    let (_, st) = ask("/status", json!({}));
    let st = st.expect("status").1;
    assert_eq!(st["role"]["role"], "member");
    println!("status says: {}", st["role"]);
    // Groups live on a PC; a Linux server (".. agent") has none.
    if args.get(4).map(String::as_str) != Some("agent") {
        let (_, g) = ask("/home/groups", json!({ "groups": [{ "id": "", "name": "  Probe group ", "macs": ["aa:bb:cc:dd:ee:ff"], "quiet": true }] }));
        let g = g.expect("groups").1;
        assert_eq!(g["groups"][0]["name"], "Probe group");
        println!("groups: {}", g["groups"]);
        let (_, q) = ask("/home/group/act", json!({ "id": g["groups"][0]["id"], "action": "quiet", "on": false }));
        assert_eq!(q.expect("act").1["groups"][0]["quiet"], false);
        let _ = ask("/home/groups", json!({ "groups": [] }));
    }
    let _ = ask("/role/set", json!({ "role": "centre", "centre": "" }));
    let (_, again) = post(at, "/v1/link", &wire);
    println!("same request again: {again}");
    assert_eq!(again["error"], "replayed");
    let (st, open) = post(at, "/status", &json!({}));
    println!("in the open, no token: {st} {open}");
    assert_eq!(st, 401);
    let (st, old) = post(at, "/pair", &json!({ "code": code }));
    println!("pairing in the open: {st} {old}");
    let (st, hello) = (0, post(at, "/hello", &json!({})).1);
    let _ = st;
    println!("hello: {hello}");
    println!("ALL GOOD");
}
