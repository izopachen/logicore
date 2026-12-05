//! Flow: one mouse and keyboard across computers on the same network.
//!
//! The same protocol as the Electron build, byte for byte, so a computer on either
//! build pairs and crosses with the other. Computers find each other with a small
//! broadcast, pair once with a 6-digit code, then talk over an encrypted connection.
//! When the cursor reaches the edge that faces the other computer, this one tells the
//! other where the cursor comes in and asks the page to switch the devices that
//! follow to the other's Easy-Switch channel. The clipboard rides along.
//!
//! Pairing: both sides make an X25519 key, swap the public halves, and prove they
//! typed the same code with an HMAC over everything said so far. The pair key is
//! kept on disk, sealed by the system (DPAPI on Windows, the keychain on a Mac).

use crate::input;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::{Rng, RngCore};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::Sha256;
use std::collections::{BTreeMap, HashMap};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc;

pub const PORT: u16 = 47825;
const FIND: u16 = 47826; // discovery broadcast
const MAGIC: &str = "logicore-flow-1";
const MAX: usize = 2; // other computers: three Easy-Switch channels, one of them is this computer's
// what an X25519 public key looks like as SubjectPublicKeyInfo, which is how Node sends it
const SPKI: [u8; 12] = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00];

type HmacSha = Hmac<Sha256>;

/// with LOGICORE_FLOW_TEST set, what happens is written to /tmp/ft/log.txt for the two-app test
fn tlog(line: &str) {
    if std::env::var("LOGICORE_FLOW_TEST").is_ok() {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open("/tmp/ft/log.txt") {
            let _ = writeln!(f, "rust: {line}");
        }
    }
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct Cfg {
    on: bool,
    cross: String,
    clip: bool,
    side: String,
    sides: HashMap<String, String>,
    // chosen channel per computer per device, counted from 1
    chans: HashMap<String, HashMap<String, u32>>,
}

#[derive(Deserialize, Clone)]
pub struct Dev {
    key: String,
    #[allow(dead_code)]
    name: Option<String>,
    here: Option<u32>,
    #[serde(default)]
    present: bool,
}

#[derive(serde::Serialize, Deserialize, Clone, Default)]
struct Peer {
    id: String,
    name: String,
    key: String, // hex
    #[serde(default)]
    ip: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    screens: Option<Value>,
    #[serde(default)]
    channels: Option<Map<String, Value>>,
}

struct Near {
    name: String,
    ip: String,
    port: u16,
    seen: Instant,
}

struct Link {
    tx: mpsc::UnboundedSender<Value>,
    conn: u64,
}

#[derive(Default)]
struct State {
    id: String,
    name: String,
    kind: String,
    cfg: Cfg,
    devices: Vec<Dev>,
    peers: BTreeMap<String, Peer>,
    links: HashMap<String, Link>,
    nearby: HashMap<String, Near>,
    pairing: Option<(String, Instant)>,
    away: bool,
    quiet: Option<Instant>,
    screens: Vec<input::Rect>,
    last_clip: String,
}

pub struct Flow {
    app: AppHandle,
    s: Mutex<State>,
    file: PathBuf,
    clip_out: Mutex<Option<std::sync::mpsc::Sender<Value>>>,
    next_conn: Mutex<u64>,
}

impl Flow {
    fn side_of(s: &State, id: &str) -> String {
        s.cfg.sides.get(id).cloned().unwrap_or_else(|| s.cfg.side.clone())
    }

    // ---------- keeping pairs ----------

    fn load(&self) {
        let mut s = self.s.lock().unwrap();
        if let Some(text) = std::fs::read(&self.file).ok().and_then(|raw| seal::open(&raw)) {
            if let Ok(v) = serde_json::from_slice::<Value>(&text) {
                s.id = v["id"].as_str().unwrap_or("").to_string();
                if let Ok(p) = serde_json::from_value(v["peers"].clone()) {
                    s.peers = p;
                }
            }
        }
        if s.id.is_empty() {
            let mut b = [0u8; 8];
            rand::thread_rng().fill_bytes(&mut b);
            s.id = hex::encode(b);
        }
    }

    fn keep(&self, s: &State) {
        let text = json!({ "id": s.id, "peers": s.peers }).to_string();
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&self.file, seal::close(text.as_bytes()));
    }

    // ---------- the page ----------

    fn screens_json(list: &[input::Rect]) -> Value {
        Value::Array(list.iter().map(|r| json!({ "x": r.x, "y": r.y, "w": r.w, "h": r.h, "scale": 1, "primary": r.primary })).collect())
    }

    fn report_with(&self, extra: Option<Value>) {
        let s = self.s.lock().unwrap();
        let mut v = json!({
            "me": { "name": s.name, "kind": s.kind, "screens": Self::screens_json(&s.screens) },
            "peers": s.peers.values().map(|p| json!({
                "id": p.id, "name": p.name, "ip": p.ip.clone().unwrap_or_default().trim_start_matches("::ffff:"),
                "up": s.links.contains_key(&p.id), "kind": p.kind.clone().unwrap_or_else(|| "desktop".into()),
                "screens": p.screens.clone().unwrap_or(Value::Null), "channels": p.channels.clone().unwrap_or_default(),
            })).collect::<Vec<_>>(),
            "nearby": s.nearby.iter().filter(|(id, _)| !s.peers.contains_key(*id)).map(|(id, n)| json!({ "id": id, "name": n.name, "ip": n.ip })).collect::<Vec<_>>(),
            "code": s.pairing.as_ref().filter(|(_, until)| Instant::now() < *until).map(|(c, _)| c.clone()),
            "away": s.away,
        });
        if let (Some(Value::Object(extra)), Value::Object(base)) = (extra, &mut v) {
            base.extend(extra);
        }
        drop(s);
        let _ = self.app.emit("flow", json!({ "ch": "flow-state", "data": v }));
    }

    fn report(&self) {
        self.report_with(None)
    }

    fn info(s: &State) -> Value {
        let mut channels = Map::new();
        for d in &s.devices {
            if let Some(h) = d.here {
                channels.insert(d.key.clone(), json!(h));
            }
        }
        json!({ "t": "info", "name": s.name, "kind": s.kind, "screens": Self::screens_json(&s.screens), "channels": channels })
    }

    fn tell_all(&self) {
        let s = self.s.lock().unwrap();
        let msg = Self::info(&s);
        for l in s.links.values() {
            let _ = l.tx.send(msg.clone());
        }
    }

    // ---------- crossing ----------

    fn watch(&self) {
        let mut s = self.s.lock().unwrap();
        if !s.cfg.on || s.links.is_empty() || s.quiet.is_some_and(|q| Instant::now() < q) {
            return;
        }
        // only cross while the devices that follow are actually here
        if !s.devices.iter().any(|d| d.present) {
            return;
        }
        let Some((x, y)) = input::cursor() else { return };
        if s.screens.is_empty() {
            return;
        }
        let (x0, y0, x1, y1) = input::union(&s.screens);
        let at = |side: &str| match side {
            "right" => x >= x1 - 1.0,
            "left" => x <= x0,
            "top" => y <= y0,
            "bottom" => y >= y1 - 1.0,
            _ => false,
        };
        // the computer that sits past the edge the cursor is on
        let Some(id) = s.links.keys().find(|k| at(&Self::side_of(&s, k))).cloned() else { return };
        if s.cfg.cross == "ctrl" && !input::ctrl_down() {
            return;
        }
        let side = Self::side_of(&s, &id);
        let along = if side == "left" || side == "right" { (y - y0) / (y1 - y0) } else { (x - x0) / (x1 - x0) };
        s.quiet = Some(Instant::now() + Duration::from_millis(1500));
        s.away = true;
        let _ = s.links[&id].tx.send(json!({ "t": "enter", "along": along }));
        // the other computer's own channel for each device, as it reported; a chosen one wins
        let mut target = Map::new();
        let mine = s.cfg.chans.get(&id).cloned().unwrap_or_default();
        let theirs = s.peers.get(&id).and_then(|p| p.channels.clone()).unwrap_or_default();
        for d in &s.devices {
            let c = mine.get(&d.key).copied().or_else(|| theirs.get(&d.key).and_then(|v| v.as_u64()).map(|v| v as u32 + 1));
            if let Some(c) = c {
                target.insert(d.key.clone(), json!(c - 1));
            }
        }
        drop(s);
        let _ = self.app.emit("flow", json!({ "ch": "flow-switch", "data": target }));
    }

    // the cursor comes in at our edge that faces the computer it came from
    fn arrive(&self, m: &Value, from: &str) {
        let mut s = self.s.lock().unwrap();
        s.away = false;
        s.quiet = Some(Instant::now() + Duration::from_millis(1500));
        if s.screens.is_empty() {
            return;
        }
        let (x0, y0, x1, y1) = input::union(&s.screens);
        let side = Self::side_of(&s, from);
        let a = m["along"].as_f64().unwrap_or(0.5).clamp(0.0, 1.0);
        let inset = 24.0;
        let x = match side.as_str() { "right" => x1 - inset, "left" => x0 + inset, _ => x0 + a * (x1 - x0) };
        let y = match side.as_str() { "top" => y0 + inset, "bottom" => y1 - inset, _ => y0 + a * (y1 - y0) };
        drop(s);
        if input::allowed(false) {
            input::warp(x, y);
        }
        tlog(&format!("cursor arrived from the other computer, along {a:.2}"));
        // the devices land a moment later; the page looks for them
        let _ = self.app.emit("flow-arrived", ());
    }

    fn adopt(&self, id: &str, name: &str, key: [u8; 32], ip: String) {
        let mut s = self.s.lock().unwrap();
        let port = s.nearby.get(id).map(|n| n.port);
        s.peers.insert(id.to_string(), Peer { id: id.into(), name: name.into(), key: hex::encode(key), ip: Some(ip), port, ..Default::default() });
        self.keep(&s);
    }

    fn on_sealed(&self, id: &str, m: Value, ip: &str) {
        let clip = {
            let mut s = self.s.lock().unwrap();
            let Some(p) = s.peers.get_mut(id) else { return };
            p.ip = Some(ip.to_string());
            match m["t"].as_str() {
                Some("info") => {
                    p.name = m["name"].as_str().unwrap_or(&p.name).to_string();
                    p.kind = Some(m["kind"].as_str().unwrap_or("desktop").to_string());
                    p.screens = Some(m["screens"].clone());
                    p.channels = Some(m["channels"].as_object().cloned().unwrap_or_default());
                    self.keep(&s);
                    None
                }
                Some("clip") if s.cfg.clip => Some(m.clone()),
                _ => None,
            }
        };
        match m["t"].as_str() {
            Some("info") => self.report(),
            Some("enter") => self.arrive(&m, id),
            Some("clip") => {
                if let (Some(c), Some(tx)) = (clip, self.clip_out.lock().unwrap().as_ref()) {
                    let _ = tx.send(c);
                }
            }
            _ => {}
        }
    }
}

// ---------- hashing and keys, as the Electron build makes them ----------

fn hmac(key: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let mut h = <HmacSha as Mac>::new_from_slice(key).unwrap();
    for p in parts {
        h.update(p);
    }
    h.finalize().into_bytes().to_vec()
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn kdf(secret: &[u8], salt: &[u8], info: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    hkdf::Hkdf::<Sha256>::new(Some(salt), secret).expand(info.as_bytes(), &mut out).unwrap();
    out
}

fn spki(pk: &x25519_dalek::PublicKey) -> String {
    let mut der = SPKI.to_vec();
    der.extend_from_slice(pk.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(der)
}

fn from_spki(b64: &str) -> Option<x25519_dalek::PublicKey> {
    let der = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    if der.len() != 44 || der[..12] != SPKI {
        return None;
    }
    let mut k = [0u8; 32];
    k.copy_from_slice(&der[12..]);
    Some(x25519_dalek::PublicKey::from(k))
}

/// separate counters for each direction; the sides use different nonce prefixes
struct Sealer {
    aes: Aes256Gcm,
    side: u8,
    out: u64,
}

impl Sealer {
    fn new(key: &[u8; 32], side: u8) -> Self {
        Sealer { aes: Aes256Gcm::new_from_slice(key).unwrap(), side, out: 0 }
    }
    fn seal(&mut self, v: &Value) -> Vec<u8> {
        let mut nonce = [0u8; 12];
        nonce[0] = self.side;
        nonce[4..].copy_from_slice(&self.out.to_be_bytes());
        self.out += 1;
        let ct = self.aes.encrypt(Nonce::from_slice(&nonce), v.to_string().as_bytes()).unwrap();
        [nonce.to_vec(), ct].concat()
    }
    fn open(&self, buf: &[u8]) -> Option<Value> {
        if buf.len() < 28 {
            return None;
        }
        let pt = self.aes.decrypt(Nonce::from_slice(&buf[..12]), &buf[12..]).ok()?;
        serde_json::from_slice(&pt).ok()
    }
}

// ---------- framing: every message is a 4-byte length, then the body ----------

async fn read_frame(r: &mut tokio::net::tcp::OwnedReadHalf) -> Option<Vec<u8>> {
    let n = r.read_u32().await.ok()? as usize;
    if n > 64 * 1024 * 1024 {
        return None; // nothing we send is that big
    }
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf).await.ok()?;
    Some(buf)
}

async fn write_frame(w: &mut tokio::net::tcp::OwnedWriteHalf, body: &[u8]) -> Option<()> {
    w.write_u32(body.len() as u32).await.ok()?;
    w.write_all(body).await.ok()
}

async fn read_plain(r: &mut tokio::net::tcp::OwnedReadHalf) -> Option<Value> {
    let v: Value = serde_json::from_slice(&read_frame(r).await?).ok()?;
    (v["app"] == MAGIC).then_some(v)
}

async fn send_plain(w: &mut tokio::net::tcp::OwnedWriteHalf, v: &Value) -> Option<()> {
    write_frame(w, v.to_string().as_bytes()).await
}

fn bytes_hex(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap_or("")).unwrap_or_default()
}

// ---------- the connection ----------

/// how a connection starts: we pair with a code, we say hello as a known pair, or we answer
enum Role {
    Join(String),
    Hello,
    Answer,
}

async fn attach(flow: Arc<Flow>, sock: TcpStream, role: Role) {
    let _ = sock.set_nodelay(true);
    let ip = sock.peer_addr().map(|a| a.ip().to_string()).unwrap_or_default();
    let (mut r, mut w) = sock.into_split();
    let (me_id, me_name) = {
        let s = flow.s.lock().unwrap();
        (s.id.clone(), s.name.clone())
    };
    // a handshake that stalls is dropped
    let shake = tokio::time::timeout(Duration::from_secs(20), async {
        let n_own: [u8; 16] = rand::random();
        match role {
            Role::Join(code) => {
                let eph = x25519_dalek::StaticSecret::random_from_rng(rand::thread_rng());
                let hello = json!({ "t": "pair", "app": MAGIC, "id": me_id, "name": me_name, "pub": spki(&x25519_dalek::PublicKey::from(&eph)) });
                let mut transcript = vec![hello.to_string()];
                send_plain(&mut w, &hello).await?;
                let m = read_plain(&mut r).await?;
                if m["t"] != "pair-pub" {
                    return None;
                }
                transcript.push(m.to_string());
                let peer = m["id"].as_str()?.to_string();
                let peer_name = m["name"].as_str().unwrap_or("Computer").to_string();
                let secret = eph.diffie_hellman(&from_spki(m["pub"].as_str()?)?);
                let mac = hmac(code.as_bytes(), &[b"joiner", transcript.join("|").as_bytes()]);
                send_plain(&mut w, &json!({ "t": "proof", "app": MAGIC, "mac": hex::encode(mac) })).await?;
                let m = read_plain(&mut r).await?;
                if m["t"] != "proof" || !same(&bytes_hex(&m, "mac"), &hmac(code.as_bytes(), &[b"shower", transcript.join("|").as_bytes()])) {
                    return None;
                }
                flow.adopt(&peer, &peer_name, kdf(secret.as_bytes(), code.as_bytes(), "logicore-pair"), ip.clone());
                Some(Err(peer))
            }
            Role::Hello => {
                send_plain(&mut w, &json!({ "t": "hello", "app": MAGIC, "id": me_id, "name": me_name, "n": hex::encode(n_own) })).await?;
                let m = read_plain(&mut r).await?;
                if m["t"] != "hello-back" {
                    return None;
                }
                let peer = m["id"].as_str()?.to_string();
                let key = hex::decode(flow.s.lock().unwrap().peers.get(&peer)?.key.clone()).ok()?;
                let theirs = bytes_hex(&m, "n");
                if !same(&bytes_hex(&m, "mac"), &hmac(&key, &[&n_own, &theirs, b"server"])) {
                    return None;
                }
                send_plain(&mut w, &json!({ "t": "mac", "app": MAGIC, "mac": hex::encode(hmac(&key, &[&n_own, &theirs, b"client"])) })).await?;
                // the session key mixes both sides' fresh numbers: the caller's first
                Some(Ok((peer, kdf(&key, &[n_own.as_slice(), &theirs].concat(), "logicore-session"), 1u8)))
            }
            Role::Answer => {
                let m = read_plain(&mut r).await?;
                if m["t"] == "pair" {
                    // the other computer typed our code; answer with our half
                    let code = {
                        let s = flow.s.lock().unwrap();
                        s.pairing.clone().filter(|(_, until)| Instant::now() < *until).map(|(c, _)| c)
                    }?;
                    let peer = m["id"].as_str()?.to_string();
                    let name = m["name"].as_str().unwrap_or("Computer").to_string();
                    let mut transcript = vec![m.to_string()];
                    let eph = x25519_dalek::StaticSecret::random_from_rng(rand::thread_rng());
                    let reply = json!({ "t": "pair-pub", "app": MAGIC, "id": me_id, "name": me_name, "pub": spki(&x25519_dalek::PublicKey::from(&eph)) });
                    transcript.push(reply.to_string());
                    send_plain(&mut w, &reply).await?;
                    let secret = eph.diffie_hellman(&from_spki(m["pub"].as_str()?)?);
                    let m = read_plain(&mut r).await?;
                    if m["t"] != "proof" || !same(&bytes_hex(&m, "mac"), &hmac(code.as_bytes(), &[b"joiner", transcript.join("|").as_bytes()])) {
                        // a wrong code ends this pairing; a new code has to be shown
                        flow.s.lock().unwrap().pairing = None;
                        flow.report_with(Some(json!({ "pairError": "The code did not match" })));
                        return None;
                    }
                    let mac = hmac(code.as_bytes(), &[b"shower", transcript.join("|").as_bytes()]);
                    send_plain(&mut w, &json!({ "t": "proof", "app": MAGIC, "mac": hex::encode(mac) })).await?;
                    flow.adopt(&peer, &name, kdf(secret.as_bytes(), code.as_bytes(), "logicore-pair"), ip.clone());
                    flow.s.lock().unwrap().pairing = None;
                    return Some(Err(peer));
                }
                if m["t"] != "hello" {
                    return None;
                }
                let peer = m["id"].as_str()?.to_string();
                let key = hex::decode(flow.s.lock().unwrap().peers.get(&peer)?.key.clone()).ok()?;
                let theirs = bytes_hex(&m, "n");
                let mac = hmac(&key, &[&theirs, &n_own, b"server"]);
                send_plain(&mut w, &json!({ "t": "hello-back", "app": MAGIC, "id": me_id, "n": hex::encode(n_own), "mac": hex::encode(mac) })).await?;
                let m = read_plain(&mut r).await?;
                if m["t"] != "mac" || !same(&bytes_hex(&m, "mac"), &hmac(&key, &[&theirs, &n_own, b"client"])) {
                    return None;
                }
                Some(Ok((peer, kdf(&key, &[theirs.as_slice(), &n_own].concat(), "logicore-session"), 2u8)))
            }
        }
    })
    .await;

    let (peer, session, side) = match shake {
        Ok(Some(Ok(x))) => x,
        Ok(Some(Err(peer))) => {
            // just paired: this connection ends, and a fresh one opens the session; one side calls
            flow.report();
            tokio::time::sleep(Duration::from_millis(200)).await;
            drop(w);
            tokio::time::sleep(Duration::from_millis(400)).await;
            if me_id < peer {
                dial(flow.clone(), &peer, None);
            }
            return;
        }
        _ => return,
    };

    // ---------- the open session ----------
    let conn = {
        let mut n = flow.next_conn.lock().unwrap();
        *n += 1;
        *n
    };
    let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
    let mut out = Sealer::new(&session, side);
    let inn = Sealer::new(&session, side);
    {
        let mut s = flow.s.lock().unwrap();
        // a newer connection to the same computer replaces the old one
        s.links.insert(peer.clone(), Link { tx: tx.clone(), conn });
        let _ = tx.send(Flow::info(&s));
        tlog(&format!("session open with {}", s.peers.get(&peer).map(|p| p.name.as_str()).unwrap_or("?")));
    }
    flow.report();
    let writer = tokio::spawn(async move {
        while let Some(v) = rx.recv().await {
            if write_frame(&mut w, &out.seal(&v)).await.is_none() {
                break;
            }
        }
    });
    while let Some(body) = read_frame(&mut r).await {
        // the old connection's sender is gone once replaced: stop reading too
        if flow.s.lock().unwrap().links.get(&peer).map(|l| l.conn) != Some(conn) {
            break;
        }
        match inn.open(&body) {
            Some(m) => flow.on_sealed(&peer, m, &ip),
            None => break,
        }
    }
    writer.abort();
    {
        let mut s = flow.s.lock().unwrap();
        if s.links.get(&peer).map(|l| l.conn) == Some(conn) {
            s.links.remove(&peer);
        }
    }
    flow.report();
}

fn dial(flow: Arc<Flow>, id: &str, code: Option<String>) {
    let addr = {
        let s = flow.s.lock().unwrap();
        let p = s.peers.get(id).and_then(|p| p.ip.clone().map(|ip| (ip, p.port)));
        let n = s.nearby.get(id).map(|n| (n.ip.clone(), Some(n.port)));
        match code.is_some() {
            true => n.or(p),
            false => p.or(n),
        }
    };
    let Some((ip, port)) = addr else { return };
    let ip = ip.trim_start_matches("::ffff:").to_string();
    tauri::async_runtime::spawn(async move {
        let Ok(addr) = format!("{ip}:{}", port.unwrap_or(PORT)).parse::<SocketAddr>() else { return };
        if let Ok(Ok(sock)) = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr)).await {
            attach(flow, sock, code.map(Role::Join).unwrap_or(Role::Hello)).await;
        }
    });
}

// ---------- finding each other ----------

fn broadcasts() -> Vec<Ipv4Addr> {
    let mut out = vec![Ipv4Addr::BROADCAST];
    for i in if_addrs::get_if_addrs().unwrap_or_default() {
        if let if_addrs::IfAddr::V4(v4) = i.addr {
            if v4.ip.is_loopback() {
                continue;
            }
            let b = v4.broadcast.unwrap_or_else(|| {
                let (ip, mask) = (u32::from(v4.ip), u32::from(v4.netmask));
                Ipv4Addr::from(ip | !mask)
            });
            if !out.contains(&b) {
                out.push(b);
            }
        }
    }
    if std::env::var("LOGICORE_FLOW_PORT").is_ok() {
        out.push(Ipv4Addr::LOCALHOST); // two copies on one machine, for testing
    }
    out
}

fn udp_socket() -> std::io::Result<UdpSocket> {
    let s = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, Some(socket2::Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(unix)]
    s.set_reuse_port(true)?;
    s.set_broadcast(true)?;
    s.set_nonblocking(true)?;
    s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, FIND)).into())?;
    UdpSocket::from_std(s.into())
}

async fn announce(flow: &Flow, udp: &UdpSocket, port: u16) {
    let msg = {
        let mut s = flow.s.lock().unwrap();
        s.nearby.retain(|_, n| n.seen.elapsed() < Duration::from_secs(12));
        json!({ "app": MAGIC, "id": s.id, "name": s.name, "port": port }).to_string()
    };
    for addr in broadcasts() {
        let _ = udp.send_to(msg.as_bytes(), (addr, FIND)).await;
    }
}

// ---------- clipboard, on a thread of its own: the system clipboard is not for every thread ----------

fn clip_thread(flow: Arc<Flow>) -> std::sync::mpsc::Sender<Value> {
    use sha1::Digest;
    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let Ok(mut board) = arboard::Clipboard::new() else { return };
        let hash = |text: &str, png: &[u8]| hex::encode(sha1::Sha1::new().chain_update(text.as_bytes()).chain_update(png).finalize());
        loop {
            // from the other computer: written here, remembered so it is not sent straight back
            while let Ok(m) = rx.try_recv() {
                if let Some(t) = m["text"].as_str() {
                    tlog(&format!("clipboard from the other computer: {t:?}"));
                    let _ = board.set_text(t.to_string());
                    flow.s.lock().unwrap().last_clip = hash(t, &[]);
                } else if let Some(p) = m["png"].as_str() {
                    let Ok(png) = base64::engine::general_purpose::STANDARD.decode(p) else { continue };
                    if let Some(img) = decode_png(&png) {
                        let _ = board.set_image(img);
                        // what the system hands back may differ from what was written
                        let back = board.get_image().ok().and_then(|i| encode_png(&i)).unwrap_or(png);
                        flow.s.lock().unwrap().last_clip = hash("", &back);
                    }
                }
            }
            let go = {
                let s = flow.s.lock().unwrap();
                s.cfg.on && s.cfg.clip && !s.links.is_empty()
            };
            if go {
                let text = board.get_text().unwrap_or_default();
                let png = if text.is_empty() { board.get_image().ok().and_then(|i| encode_png(&i)) } else { None };
                let h = hash(&text, png.as_deref().unwrap_or(&[]));
                let mut s = flow.s.lock().unwrap();
                if h != s.last_clip {
                    s.last_clip = h;
                    let msg = if !text.is_empty() {
                        Some(json!({ "t": "clip", "text": text }))
                    } else {
                        png.filter(|p| p.len() < 24 * 1024 * 1024).map(|p| json!({ "t": "clip", "png": base64::engine::general_purpose::STANDARD.encode(p) }))
                    };
                    if let Some(msg) = msg {
                        for l in s.links.values() {
                            let _ = l.tx.send(msg.clone());
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(700));
        }
    });
    tx
}

fn encode_png(img: &arboard::ImageData) -> Option<Vec<u8>> {
    let mut out = vec![];
    {
        let mut enc = png::Encoder::new(&mut out, img.width as u32, img.height as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().ok()?.write_image_data(&img.bytes).ok()?;
    }
    Some(out)
}

fn decode_png(data: &[u8]) -> Option<arboard::ImageData<'static>> {
    let mut dec = png::Decoder::new(data);
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    buf.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => buf.chunks(3).flat_map(|c| [c[0], c[1], c[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => buf.chunks(2).flat_map(|c| [c[0], c[0], c[0], c[1]]).collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|g| [*g, *g, *g, 255]).collect(),
        _ => return None,
    };
    Some(arboard::ImageData { width: info.width as usize, height: info.height as usize, bytes: rgba.into() })
}

// ---------- start, and what the page can ask ----------

pub fn start(app: &AppHandle) {
    let file = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir()).join("flow.json");
    let port = std::env::var("LOGICORE_FLOW_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(PORT);
    let flow = Arc::new(Flow {
        app: app.clone(),
        s: Mutex::new(State {
            name: gethostname::gethostname().to_string_lossy().into_owned(),
            kind: input::kind().into(),
            cfg: Cfg { cross: "edge".into(), clip: true, side: "right".into(), ..Default::default() },
            screens: input::screens(),
            ..Default::default()
        }),
        file,
        clip_out: Mutex::new(None),
        next_conn: Mutex::new(0),
    });
    flow.load();
    *flow.clip_out.lock().unwrap() = Some(clip_thread(flow.clone()));
    app.manage(flow.clone());

    // calls from the other computers
    let f = flow.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await else { return };
        while let Ok((sock, _)) = listener.accept().await {
            tauri::async_runtime::spawn(attach(f.clone(), sock, Role::Answer));
        }
    });

    // finding each other
    let f = flow.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(udp) = udp_socket() else { return };
        let udp = Arc::new(udp);
        let (u2, f2) = (udp.clone(), f.clone());
        tauri::async_runtime::spawn(async move {
            loop {
                announce(&f2, &u2, port).await;
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        });
        let mut buf = [0u8; 2048];
        while let Ok((n, from)) = udp.recv_from(&mut buf).await {
            let Ok(m) = serde_json::from_slice::<Value>(&buf[..n]) else { continue };
            let id = m["id"].as_str().unwrap_or("").to_string();
            let call = {
                let mut s = f.s.lock().unwrap();
                if m["app"] != MAGIC || id.is_empty() || id == s.id {
                    continue;
                }
                let ip = from.ip().to_string();
                let port = m["port"].as_u64().unwrap_or(PORT as u64) as u16;
                s.nearby.insert(id.clone(), Near { name: m["name"].as_str().unwrap_or("Computer").into(), ip: ip.clone(), port, seen: Instant::now() });
                let me = s.id.clone();
                let linked = s.links.contains_key(&id);
                match s.peers.get_mut(&id) {
                    Some(p) => {
                        p.ip = Some(ip);
                        p.port = Some(port);
                        // the side with the smaller id makes the call, so two calls do not cross
                        !linked && me < id
                    }
                    None => false,
                }
            };
            if call {
                dial(f.clone(), &id, None);
            }
            f.report();
        }
    });

    // the cursor at the edges, and the screens now and then
    let f = flow.clone();
    std::thread::spawn(move || {
        let mut n = 0u32;
        loop {
            if n % 60 == 0 {
                let list = input::screens();
                let changed = {
                    let mut s = f.s.lock().unwrap();
                    let changed = s.screens.len() != list.len() || s.screens.iter().zip(&list).any(|(a, b)| a.x != b.x || a.y != b.y || a.w != b.w || a.h != b.h);
                    s.screens = list;
                    changed
                };
                if changed {
                    f.tell_all();
                }
            }
            f.watch();
            n = n.wrapping_add(1);
            std::thread::sleep(Duration::from_millis(16));
        }
    });

    if let Ok(mode) = std::env::var("LOGICORE_FLOW_TEST") {
        test_drive(flow.clone(), mode);
    }

    // known computers that dropped off are called again
    let f = flow.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let ids: Vec<String> = {
                let s = f.s.lock().unwrap();
                s.peers.keys().filter(|id| !s.links.contains_key(*id) && s.nearby.contains_key(*id) && s.id < **id).cloned().collect()
            };
            for id in ids {
                dial(f.clone(), &id, None);
            }
        }
    });
}

type F<'a> = tauri::State<'a, Arc<Flow>>;

#[tauri::command]
pub fn flow_config(flow: F<'_>, cfg: Value) {
    {
        let mut s = flow.s.lock().unwrap();
        // the page sends what changed; keep the rest
        let mut cur = serde_json::to_value(CfgOut::from(&s.cfg)).unwrap_or(json!({}));
        if let (Value::Object(cur), Value::Object(new)) = (&mut cur, cfg) {
            cur.extend(new);
        }
        if let Ok(c) = serde_json::from_value::<Cfg>(cur) {
            s.cfg = c;
        }
    }
    flow.report();
}

#[derive(serde::Serialize)]
struct CfgOut<'a> {
    on: bool,
    cross: &'a str,
    clip: bool,
    side: &'a str,
    sides: &'a HashMap<String, String>,
    chans: &'a HashMap<String, HashMap<String, u32>>,
}
impl<'a> From<&'a Cfg> for CfgOut<'a> {
    fn from(c: &'a Cfg) -> Self {
        CfgOut { on: c.on, cross: &c.cross, clip: c.clip, side: &c.side, sides: &c.sides, chans: &c.chans }
    }
}

#[tauri::command]
pub fn flow_devices(flow: F<'_>, list: Vec<Dev>) {
    flow.s.lock().unwrap().devices = list;
    flow.tell_all();
}

#[tauri::command]
pub async fn flow_ask(flow: F<'_>) -> Result<(), ()> {
    flow.report();
    Ok(())
}

#[tauri::command]
pub fn flow_show_code(flow: F<'_>) {
    {
        let mut s = flow.s.lock().unwrap();
        if s.peers.len() >= MAX {
            drop(s);
            return flow.report_with(Some(json!({ "pairError": "Two computers are paired already, unpair one first" })));
        }
        s.pairing = Some((rand::thread_rng().gen_range(100000..1000000).to_string(), Instant::now() + Duration::from_secs(120)));
    }
    flow.report();
}

#[tauri::command]
pub fn flow_join(flow: F<'_>, id: String, code: String) {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if flow.s.lock().unwrap().peers.len() >= MAX {
        return flow.report_with(Some(json!({ "pairError": "Two computers are paired already, unpair one first" })));
    }
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return flow.report_with(Some(json!({ "pairError": "The code has six digits" })));
    }
    dial(flow.inner().clone(), &id, Some(code));
}

#[tauri::command]
pub fn flow_unpair(flow: F<'_>, id: String) {
    {
        let mut s = flow.s.lock().unwrap();
        // dropping the link's sender ends its connection
        s.links.remove(&id);
        s.peers.remove(&id);
        flow.keep(&s);
    }
    flow.report();
}

// ---------- pairs sealed by the system ----------

mod seal {
    #[cfg(target_os = "windows")]
    pub fn close(data: &[u8]) -> Vec<u8> {
        use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
            let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
            if CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out) == 0 {
                return data.to_vec();
            }
            let sealed = std::slice::from_raw_parts(out.pbData, out.cbData as usize);
            let v = [b"DPAPI1".as_slice(), sealed].concat();
            windows_sys::Win32::Foundation::LocalFree(out.pbData as _);
            v
        }
    }

    #[cfg(target_os = "windows")]
    pub fn open(raw: &[u8]) -> Option<Vec<u8>> {
        use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
        if raw.first() == Some(&b'{') {
            return Some(raw.to_vec());
        }
        let body = raw.strip_prefix(b"DPAPI1")?;
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: body.len() as u32, pbData: body.as_ptr() as *mut u8 };
            let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
            if CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out) == 0 {
                return None;
            }
            let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            windows_sys::Win32::Foundation::LocalFree(out.pbData as _);
            Some(v)
        }
    }

    // on a Mac the pairs live in the keychain and the file only says so
    #[cfg(target_os = "macos")]
    pub fn close(data: &[u8]) -> Vec<u8> {
        match security_framework::passwords::set_generic_password("com.ascentcarbon.logicore", "flow", data) {
            Ok(()) => b"KEYCHAIN".to_vec(),
            Err(_) => data.to_vec(),
        }
    }

    #[cfg(target_os = "macos")]
    pub fn open(raw: &[u8]) -> Option<Vec<u8>> {
        if raw.first() == Some(&b'{') {
            return Some(raw.to_vec());
        }
        if raw == b"KEYCHAIN" {
            return security_framework::passwords::get_generic_password("com.ascentcarbon.logicore", "flow").ok();
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    pub fn close(data: &[u8]) -> Vec<u8> {
        data.to_vec()
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    pub fn open(raw: &[u8]) -> Option<Vec<u8>> {
        (raw.first() == Some(&b'{')).then(|| raw.to_vec())
    }
}

/// the two-app test: "show" shows a code and writes it out, "join" reads it and pairs with 127.0.0.1:47901
fn test_drive(flow: Arc<Flow>, mode: String) {
    {
        let mut s = flow.s.lock().unwrap();
        s.cfg.on = true;
        s.cfg.clip = true;
        s.cfg.side = if mode == "show" { "right".into() } else { "left".into() };
        s.devices = vec![Dev { key: "mouse".into(), name: None, here: Some(0), present: true }];
    }
    tauri::async_runtime::spawn(async move {
        if mode == "show" {
            let code = rand::thread_rng().gen_range(100000..1000000).to_string();
            flow.s.lock().unwrap().pairing = Some((code.clone(), Instant::now() + Duration::from_secs(120)));
            let _ = std::fs::write("/tmp/ft/code", &code);
            tlog(&format!("showing code {code}"));
            tokio::time::sleep(Duration::from_secs(9)).await;
            let s = flow.s.lock().unwrap();
            tlog(&format!("paired: {} linked: {}", s.peers.len(), s.links.len()));
        } else {
            tokio::time::sleep(Duration::from_millis(1200)).await;
            let code = std::fs::read_to_string("/tmp/ft/code").unwrap_or_default();
            flow.s.lock().unwrap().nearby.insert("A".into(), Near { name: "computer-a".into(), ip: "127.0.0.1".into(), port: 47901, seen: Instant::now() + Duration::from_secs(600) });
            tlog(&format!("typing code {code}"));
            dial(flow.clone(), "A", Some(code));
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let first = flow.s.lock().unwrap().links.iter().next().map(|(k, l)| (k.clone(), l.tx.clone()));
                if let Some((id, tx)) = first {
                    tlog(&format!("sending the cursor over to {id}"));
                    let _ = tx.send(json!({ "t": "enter", "along": 0.5 }));
                    let _ = tx.send(json!({ "t": "clip", "text": "copied on the Rust side" }));
                    break;
                }
            }
            tokio::time::sleep(Duration::from_secs(4)).await;
            let s = flow.s.lock().unwrap();
            tlog(&format!("paired: {} linked: {}", s.peers.len(), s.links.len()));
        }
    });
}
