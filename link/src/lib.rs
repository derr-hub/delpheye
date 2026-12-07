//! DelphEye's secure link between the PC and the phone, version 1.
//!
//! Every request is one Noise handshake, `Noise_IK_25519_ChaChaPoly_BLAKE2s`, bound to the prologue
//! "DelphEye link v1":
//!
//! - The phone knows the PC's static key in advance (from the PC's QR code, or learned with the 6-digit code
//!   through SPAKE2, below). Its first message already carries the request, encrypted to that key, and its own
//!   static key, so the PC knows which paired phone is asking. Nobody else can read it, and nobody can pose as
//!   the PC: only the holder of the PC's private key can answer.
//! - The PC's answer is the handshake's second message, bound to that one request (fresh ephemeral keys on
//!   both sides: a key stolen later does not open what was recorded before).
//! - A request carries its time and a random nonce; the PC refuses one older than two minutes or seen before,
//!   so a recorded request cannot be played again.
//! - Bodies of any size: each message carries a fresh one-time key inside the Noise payload, and the body
//!   travels beside it sealed with that key (a Noise message stops at 64 KB).
//!
//! On the wire it is JSON over the home network's HTTP: `POST /v1/link {"v":1,"m":"…","c":"…"}`. The version
//! is in the path and in every message; a side that meets a version it does not speak says so plainly
//! (`{"error":"version","speaks":[1]}`) instead of guessing.
//!
//! Pairing with only the 6-digit code (no QR): SPAKE2 turns the code into a shared key without showing it to
//! anyone listening, and the PC's static key travels sealed with it. A wrong code shows only as a seal that
//! does not open; each try costs the PC one of its few attempts for that code.

use std::collections::HashMap;

use base64::Engine;
use blake2::{Blake2s256, Digest};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use rand_core::{OsRng, RngCore};
use serde_json::{Value, json};
use spake2::{Ed25519Group, Identity, Password, Spake2};

pub const VERSION: u64 = 1;
/// Versions this build speaks.
pub const SPEAKS: &[u64] = &[1];
const PATTERN: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
const PROLOGUE: &[u8] = b"DelphEye link v1";
/// How old a request may be, and so how long its nonce is remembered, in ms.
pub const WINDOW_MS: i64 = 120_000;
/// The largest Noise message.
const MAX: usize = 65535;

pub type Result<T> = std::result::Result<T, String>;

pub fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

pub fn unb64(s: &str) -> Result<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).map_err(|_| "bad-encoding".to_string())
}

fn key32(b: &[u8]) -> Result<[u8; 32]> {
    b.try_into().map_err(|_| "bad-key".to_string())
}

/// A static key pair: the PC's (kept for good) or a phone's.
#[derive(Clone)]
pub struct Keys {
    pub private: [u8; 32],
    pub public: [u8; 32],
}

impl Keys {
    pub fn new() -> Keys {
        Keys::from_private(&random::<32>()).expect("32 bytes")
    }

    /// Back from the private half alone (the public half follows from it).
    pub fn from_private(private: &[u8]) -> Result<Keys> {
        let private = key32(private)?;
        let public = x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(private)).to_bytes();
        Ok(Keys { private, public })
    }
}

impl Default for Keys {
    fn default() -> Self {
        Keys::new()
    }
}

fn hash(data: &[u8]) -> [u8; 32] {
    Blake2s256::digest(data).into()
}

/// A short, readable form of a public key, to compare by eye on the PC and the phone ("AB12-CD34-EF56").
pub fn fingerprint(public: &[u8]) -> String {
    let h = hash(public);
    h[..6].chunks(2).map(|c| format!("{:02X}{:02X}", c[0], c[1])).collect::<Vec<_>>().join("-")
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
    // Every key seals exactly one message, so a zero nonce never repeats under it.
    ChaCha20Poly1305::new(Key::from_slice(key)).encrypt(Nonce::from_slice(&[0u8; 12]), plain).expect("seal")
}

fn open(key: &[u8; 32], sealed: &[u8]) -> Result<Vec<u8>> {
    ChaCha20Poly1305::new(Key::from_slice(key)).decrypt(Nonce::from_slice(&[0u8; 12]), sealed).map_err(|_| "bad-seal".to_string())
}

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    OsRng.fill_bytes(&mut b);
    b
}

fn check_version(wire: &Value) -> Result<()> {
    match wire["v"].as_u64() {
        Some(v) if SPEAKS.contains(&v) => Ok(()),
        _ => Err("version".into()),
    }
}

/// The plain answer for a version this side does not speak.
pub fn version_error() -> Value {
    json!({ "error": "version", "speaks": SPEAKS })
}

fn builder() -> snow::Builder<'static> {
    snow::Builder::new(PATTERN.parse().expect("pattern")).prologue(PROLOGUE)
}

// ───────────────────────── the phone's side ─────────────────────────

/// A request on its way: holds the handshake until the PC's answer comes.
pub struct Pending {
    hs: snow::HandshakeState,
}

/// Seals one request for the PC whose public key is `pc`. `now_ms` is the phone's clock.
pub fn request(me: &Keys, pc: &[u8], path: &str, body: &Value, now_ms: i64) -> Result<(Value, Pending)> {
    let pc = key32(pc)?;
    let mut hs = builder().local_private_key(&me.private).remote_public_key(&pc).build_initiator().map_err(|e| e.to_string())?;
    let k: [u8; 32] = random();
    let head = json!({ "p": path, "t": now_ms, "n": b64(&random::<16>()), "k": b64(&k) }).to_string();
    let mut m = vec![0u8; MAX];
    let n = hs.write_message(head.as_bytes(), &mut m).map_err(|e| e.to_string())?;
    let c = seal(&k, body.to_string().as_bytes());
    Ok((json!({ "v": VERSION, "m": b64(&m[..n]), "c": b64(&c) }), Pending { hs }))
}

impl Pending {
    /// Opens the PC's answer: its status and body.
    pub fn answer(mut self, wire: &Value) -> Result<(u16, Value)> {
        if let Some(e) = wire["error"].as_str() {
            return Err(e.to_string());
        }
        check_version(wire)?;
        let m = unb64(wire["m"].as_str().unwrap_or_default())?;
        let mut head = vec![0u8; MAX];
        let n = self.hs.read_message(&m, &mut head).map_err(|_| "not-the-pc".to_string())?;
        let head: Value = serde_json::from_slice(&head[..n]).map_err(|_| "bad-answer".to_string())?;
        let k = key32(&unb64(head["k"].as_str().unwrap_or_default())?)?;
        let body = open(&k, &unb64(wire["c"].as_str().unwrap_or_default())?)?;
        let body: Value = serde_json::from_slice(&body).map_err(|_| "bad-answer".to_string())?;
        Ok((head["s"].as_u64().unwrap_or(200) as u16, body))
    }
}

// ───────────────────────── the PC's side ─────────────────────────

/// Nonces seen lately, so a recorded request cannot be played again.
#[derive(Default)]
pub struct Replay {
    seen: HashMap<String, i64>,
}

impl Replay {
    fn admit(&mut self, nonce: &str, t: i64, now: i64) -> Result<()> {
        if nonce.len() < 16 || (now - t).abs() > WINDOW_MS {
            return Err("stale".into());
        }
        self.seen.retain(|_, at| now - *at <= WINDOW_MS * 2);
        if self.seen.insert(nonce.to_string(), now).is_some() {
            return Err("replayed".into());
        }
        Ok(())
    }
}

/// One request opened by the PC: what is asked, and by which phone's key.
pub struct Incoming {
    pub path: String,
    pub body: Value,
    /// The asking phone's static key: the PC answers only the keys it paired with (and a pairing).
    pub peer: [u8; 32],
    hs: snow::HandshakeState,
}

/// Opens a request sent to this PC. `now_ms` is the PC's clock.
pub fn receive(pc: &Keys, wire: &Value, replay: &mut Replay, now_ms: i64) -> Result<Incoming> {
    check_version(wire)?;
    let mut hs = builder().local_private_key(&pc.private).build_responder().map_err(|e| e.to_string())?;
    let m = unb64(wire["m"].as_str().unwrap_or_default())?;
    let mut head = vec![0u8; MAX];
    let n = hs.read_message(&m, &mut head).map_err(|_| "bad-handshake".to_string())?;
    let head: Value = serde_json::from_slice(&head[..n]).map_err(|_| "bad-request".to_string())?;
    replay.admit(head["n"].as_str().unwrap_or_default(), head["t"].as_i64().unwrap_or(0), now_ms)?;
    let k = key32(&unb64(head["k"].as_str().unwrap_or_default())?)?;
    let body = open(&k, &unb64(wire["c"].as_str().unwrap_or_default())?)?;
    let body: Value = serde_json::from_slice(&body).map_err(|_| "bad-request".to_string())?;
    let peer = key32(hs.get_remote_static().ok_or("bad-handshake")?)?;
    Ok(Incoming { path: head["p"].as_str().unwrap_or_default().to_string(), body, peer, hs })
}

impl Incoming {
    /// Seals the answer to this request.
    pub fn reply(mut self, status: u16, body: &Value) -> Result<Value> {
        let k: [u8; 32] = random();
        let head = json!({ "s": status, "k": b64(&k) }).to_string();
        let mut m = vec![0u8; MAX];
        let n = self.hs.write_message(head.as_bytes(), &mut m).map_err(|e| e.to_string())?;
        Ok(json!({ "v": VERSION, "m": b64(&m[..n]), "c": b64(&seal(&k, body.to_string().as_bytes())) }))
    }
}

// ───────────────────────── pairing with the code alone (SPAKE2) ─────────────────────────

const ID_PHONE: &[u8] = b"delpheye phone";
const ID_PC: &[u8] = b"delpheye pc";

/// The phone's half of a code pairing, waiting for the PC's answer.
pub struct PakeClient {
    state: Spake2<Ed25519Group>,
}

/// Starts learning the PC's key with the 6-digit code.
pub fn pake_start(code: &str) -> (PakeClient, Value) {
    let (state, msg) = Spake2::<Ed25519Group>::start_a(&Password::new(code.as_bytes()), &Identity::new(ID_PHONE), &Identity::new(ID_PC));
    (PakeClient { state }, json!({ "v": VERSION, "a": b64(&msg) }))
}

/// The PC's answer to a code pairing: its half of SPAKE2 and its public key sealed with the shared key.
pub fn pake_answer(code: &str, wire: &Value, pc_public: &[u8]) -> Result<Value> {
    check_version(wire)?;
    let a = unb64(wire["a"].as_str().unwrap_or_default())?;
    let (state, msg) = Spake2::<Ed25519Group>::start_b(&Password::new(code.as_bytes()), &Identity::new(ID_PHONE), &Identity::new(ID_PC));
    let shared = state.finish(&a).map_err(|_| "bad-pake".to_string())?;
    Ok(json!({ "v": VERSION, "b": b64(&msg), "k": b64(&seal(&hash(&shared), pc_public)) }))
}

impl PakeClient {
    /// The PC's public key, if the code was right ("wrong-code" otherwise).
    pub fn finish(self, wire: &Value) -> Result<[u8; 32]> {
        if let Some(e) = wire["error"].as_str() {
            return Err(e.to_string());
        }
        check_version(wire)?;
        let b = unb64(wire["b"].as_str().unwrap_or_default())?;
        let shared = self.state.finish(&b).map_err(|_| "bad-pake".to_string())?;
        key32(&open(&hash(&shared), &unb64(wire["k"].as_str().unwrap_or_default())?).map_err(|_| "wrong-code".to_string())?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    #[test]
    fn a_request_and_its_answer_round_trip_and_only_the_pc_can_read_them() {
        let (pc, phone) = (Keys::new(), Keys::new());
        let big = json!({ "list": vec!["x".repeat(100); 2000] }); // ~200 KB: past Noise's 64 KB
        let (wire, pending) = request(&phone, &pc.public, "/home", &big, NOW).unwrap();
        assert!(!wire.to_string().contains("xxxx"), "the body is sealed");
        let mut replay = Replay::default();
        let inc = receive(&pc, &wire, &mut replay, NOW + 50).unwrap();
        assert_eq!((inc.path.as_str(), inc.peer), ("/home", phone.public));
        assert_eq!(inc.body, big);
        let back = inc.reply(200, &json!({ "ok": true, "big": big })).unwrap();
        let (status, body) = pending.answer(&back).unwrap();
        assert_eq!((status, body["ok"].as_bool()), (200, Some(true)));
        assert_eq!(body["big"], big);

        // Another PC cannot open it; the same request cannot come twice; an old one is refused.
        assert!(receive(&Keys::new(), &wire, &mut Replay::default(), NOW).is_err());
        assert_eq!(receive(&pc, &wire, &mut replay, NOW + 60).err().as_deref(), Some("replayed"));
        let (old, _) = request(&phone, &pc.public, "/status", &json!({}), NOW - WINDOW_MS - 1).unwrap();
        assert_eq!(receive(&pc, &old, &mut replay, NOW).err().as_deref(), Some("stale"));
    }

    #[test]
    fn an_answer_from_anyone_but_the_pc_is_refused() {
        let (pc, phone, mallory) = (Keys::new(), Keys::new(), Keys::new());
        let (wire, pending) = request(&phone, &pc.public, "/status", &json!({}), NOW).unwrap();
        assert!(receive(&mallory, &wire, &mut Replay::default(), NOW).is_err());
        // Mallory answers with a handshake of her own: the phone does not take it.
        let (fake_wire, _) = request(&mallory, &mallory.public, "/x", &json!({}), NOW).unwrap();
        let fake = receive(&mallory, &fake_wire, &mut Replay::default(), NOW).unwrap().reply(200, &json!({ "evil": 1 })).unwrap();
        assert!(pending.answer(&fake).is_err());
    }

    #[test]
    fn versions_are_named_not_guessed() {
        let (pc, phone) = (Keys::new(), Keys::new());
        let (mut wire, _) = request(&phone, &pc.public, "/status", &json!({}), NOW).unwrap();
        wire["v"] = json!(2);
        assert_eq!(receive(&pc, &wire, &mut Replay::default(), NOW).err().as_deref(), Some("version"));
        assert_eq!(version_error()["speaks"], json!([1]));
    }

    #[test]
    fn the_code_alone_carries_the_pc_key_and_a_wrong_code_does_not() {
        let pc = Keys::new();
        let (client, wire) = pake_start("123456");
        let answer = pake_answer("123456", &wire, &pc.public).unwrap();
        assert!(!answer.to_string().contains(&b64(&pc.public)), "the key is sealed");
        assert_eq!(client.finish(&answer).unwrap(), pc.public);
        let (client, wire) = pake_start("654321");
        let answer = pake_answer("123456", &wire, &pc.public).unwrap();
        assert_eq!(client.finish(&answer).err().as_deref(), Some("wrong-code"));
    }

    #[test]
    fn keys_come_back_from_their_private_half() {
        let k = Keys::new();
        assert_eq!(Keys::from_private(&k.private).unwrap().public, k.public);
        assert_eq!(fingerprint(&k.public).len(), 14);
        assert_ne!(fingerprint(&k.public), fingerprint(&Keys::new().public));
    }
}
