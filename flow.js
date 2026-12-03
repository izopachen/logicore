// Flow: one mouse and keyboard across computers on the same network.
//
// Computers find each other with a small broadcast, pair once with a 6-digit code,
// then talk over an encrypted connection. When the cursor reaches the edge that
// faces the other computer, this one tells the other where the cursor comes in
// and asks the page to switch the devices that follow to the other's Easy-Switch
// channel. The clipboard rides along.
//
// Pairing: both sides make an X25519 key, swap the public halves, and prove they
// typed the same code with an HMAC over everything said so far. Someone in the
// middle gets one guess at the code per attempt. The pair key is kept on disk,
// sealed with the system keychain when there is one.

const { app, screen, clipboard, nativeImage, safeStorage } = require('electron')
const crypto = require('crypto')
const dgram = require('dgram')
const net = require('net')
const os = require('os')
const fs = require('fs')
const path = require('path')
const keys = require('./keys')

const PORT = +(process.argv.find((a) => a.startsWith('--flow-port=')) || '--flow-port=47825').split('=')[1]
const FIND = 47826 // discovery broadcast
const MAGIC = 'logicore-flow-1'

let send = () => {} // to the page
let cfg = { on: false, cross: 'edge', clip: true, side: 'right', sides: {}, chans: {} }
const MAX = 2 // other computers: three Easy-Switch channels, one of them is this computer's
// which edge of this computer leads to each paired one
const sideOf = (id) => (cfg.sides && cfg.sides[id]) || cfg.side
let devices = [] // devices that follow, as the page sees them: { key, name, here, present }

const me = { id: null, name: os.hostname(), kind: 'desktop' }

// laptop or desktop, so the other side can draw it as one
function findKind() {
  const { execFile } = require('child_process')
  const set = (k) => { if (k !== me.kind) { me.kind = k; tellAll(); report() } }
  if (process.platform === 'darwin') {
    execFile('sysctl', ['-n', 'hw.model'], (e, out) => set(/book/i.test(out || '') ? 'laptop' : /imac/i.test(out || '') ? 'imac' : 'desktop'))
  } else if (process.platform === 'win32') {
    // chassis types for portables: laptop, notebook, sub-notebook, convertible, detachable and so on
    execFile('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_SystemEnclosure).ChassisTypes -join ","'], { windowsHide: true }, (e, out) => {
      const types = String(out || '').split(',').map(Number)
      set(types.some((t) => [8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32].includes(t)) ? 'laptop' : 'desktop')
    })
  } else {
    try { set(fs.readdirSync('/sys/class/power_supply').some((n) => n.startsWith('BAT')) ? 'laptop' : 'desktop') } catch (e) {}
  }
}
let peers = {} // id -> { id, name, key, side?, ip, port }
const links = {} // id -> live encrypted connection
const nearby = {} // id -> { id, name, ip, port, seen }
let pairing = null // { code, until } while this computer shows a code
let away = false // the cursor is on the other computer
let quiet = 0 // no crossing until this time, so the cursor does not bounce straight back

// ---------- keeping pairs ----------

const file = () => path.join(app.getPath('userData'), 'flow.json')
function load() {
  try {
    const raw = fs.readFileSync(file())
    const text = raw[0] === 0x7b ? raw.toString() : safeStorage.decryptString(raw)
    const saved = JSON.parse(text)
    me.id = saved.id
    peers = saved.peers || {}
  } catch (e) {}
  if (!me.id) me.id = crypto.randomBytes(8).toString('hex')
}
function keep() {
  const text = JSON.stringify({ id: me.id, peers })
  try {
    fs.writeFileSync(file(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text)
  } catch (e) {}
}

// ---------- framing and sealing ----------

// every message: 4-byte length, then the body; once sealed the body is nonce + ciphertext + tag
function framer(sock, onMessage) {
  let buf = Buffer.alloc(0)
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0)
      if (n > 64 * 1024 * 1024) return sock.destroy() // nothing we send is that big
      if (buf.length < 4 + n) break
      const body = buf.subarray(4, 4 + n)
      buf = buf.subarray(4 + n)
      onMessage(body)
    }
  })
}
const frame = (body) => { const h = Buffer.alloc(4); h.writeUInt32BE(body.length); return Buffer.concat([h, body]) }

function sealer(key, sendSide) {
  // separate counters for each direction; the sides use different nonce prefixes
  let out = 0n
  const prefix = Buffer.from([sendSide])
  return {
    seal(obj) {
      const nonce = Buffer.alloc(12); prefix.copy(nonce); nonce.writeBigUInt64BE(out++, 4)
      const c = crypto.createCipheriv('aes-256-gcm', key, nonce)
      const body = Buffer.concat([c.update(JSON.stringify(obj)), c.final()])
      return Buffer.concat([nonce, body, c.getAuthTag()])
    },
    open(buf) {
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
      d.setAuthTag(buf.subarray(buf.length - 16))
      return JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString())
    },
  }
}

const hmac = (key, ...parts) => { const h = crypto.createHmac('sha256', key); for (const p of parts) h.update(p); return h.digest() }
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b)
const kdf = (secret, salt, info) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, 32))

// ---------- the connection ----------

// After a hello both sides know who the other is; for a known pair they prove they hold
// the pair key and derive a key for this session only.
function attach(sock, outgoing, wantPair) {
  sock.setNoDelay(true)
  let stage = 'hello', peerId = null, box = null, transcript = []
  let eph = null, pairKey = null, n1 = null
  const raw = (obj) => sock.write(frame(Buffer.from(JSON.stringify(obj))))
  const fail = () => sock.destroy()
  sock.on('error', () => {})
  sock.setTimeout(20000, fail)

  const start = () => {
    n1 = crypto.randomBytes(16)
    if (wantPair) {
      eph = crypto.generateKeyPairSync('x25519')
      const pub = eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
      const hello = { t: 'pair', app: MAGIC, id: me.id, name: me.name, pub }
      transcript.push(JSON.stringify(hello))
      raw(hello)
    } else raw({ t: 'hello', app: MAGIC, id: me.id, name: me.name, n: n1.toString('hex') })
  }
  if (outgoing) start()

  framer(sock, (body) => {
    try {
      if (box) return onSealed(box.open(body))
      onPlain(JSON.parse(body.toString()))
    } catch (e) {
      fail()
    }
  })

  function finish(key, n2) {
    // the session key mixes both sides' fresh numbers, so old traffic cannot be replayed
    const session = kdf(key, Buffer.concat(outgoing ? [n1, n2] : [n2, n1]), 'logicore-session')
    box = sealer(session, outgoing ? 1 : 2)
    stage = 'open'
    sock.setTimeout(0)
    if (links[peerId]) links[peerId].sock.destroy()
    links[peerId] = { sock, send: (obj) => sock.write(frame(box.seal(obj))) }
    sock.on('close', () => { if (links[peerId] && links[peerId].sock === sock) { delete links[peerId]; report() } })
    links[peerId].send(info())
    report()
  }

  function onPlain(m) {
    if (m.app !== MAGIC) return fail()
    if (m.t === 'pair' && !outgoing) {
      // the other computer typed our code; answer with our half
      if (!pairing || Date.now() > pairing.until) return fail()
      peerId = m.id
      transcript.push(JSON.stringify(m))
      eph = crypto.generateKeyPairSync('x25519')
      const pub = eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
      const reply = { t: 'pair-pub', app: MAGIC, id: me.id, name: me.name, pub }
      transcript.push(JSON.stringify(reply))
      raw(reply)
      pairKey = { name: m.name, secret: crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.from(m.pub, 'base64'), format: 'der', type: 'spki' }) }) }
      stage = 'pair-proof'
      return
    }
    if (m.t === 'pair-pub' && outgoing && wantPair) {
      peerId = m.id
      transcript.push(JSON.stringify(m))
      const secret = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.from(m.pub, 'base64'), format: 'der', type: 'spki' }) })
      pairKey = { name: m.name, secret }
      raw({ t: 'proof', app: MAGIC, mac: hmac(wantPair.code, 'joiner', transcript.join('|')).toString('hex') })
      stage = 'pair-proof'
      return
    }
    if (m.t === 'proof' && stage === 'pair-proof') {
      const mac = Buffer.from(m.mac, 'hex')
      if (!outgoing) {
        const code = pairing && pairing.code
        if (!code || !same(mac, hmac(code, 'joiner', transcript.join('|')))) {
          // a wrong code ends this pairing; a new code has to be shown
          pairing = null; report({ pairError: 'The code did not match' }); return fail()
        }
        raw({ t: 'proof', app: MAGIC, mac: hmac(code, 'shower', transcript.join('|')).toString('hex') })
        adopt(peerId, pairKey.name, kdf(pairKey.secret, Buffer.from(code), 'logicore-pair'), sock.remoteAddress)
        pairing = null
      } else {
        if (!same(mac, hmac(wantPair.code, 'shower', transcript.join('|')))) return fail()
        adopt(peerId, pairKey.name, kdf(pairKey.secret, Buffer.from(wantPair.code), 'logicore-pair'), sock.remoteAddress)
      }
      // a fresh connection now opens the session the normal way; one side calls
      setTimeout(() => sock.destroy(), 200)
      setTimeout(() => { if (me.id < peerId) dial(peerId) }, 600)
      return
    }
    if (m.t === 'hello' && !outgoing) {
      const p = peers[m.id]
      if (!p) return fail()
      peerId = m.id
      const n2 = crypto.randomBytes(16)
      const theirs = Buffer.from(m.n, 'hex')
      raw({ t: 'hello-back', app: MAGIC, id: me.id, n: n2.toString('hex'), mac: hmac(Buffer.from(p.key, 'hex'), theirs, n2, 'server').toString('hex') })
      n1 = n2
      stage = 'await-mac'
      sock._theirs = theirs
      return
    }
    if (m.t === 'hello-back' && outgoing && !wantPair) {
      const p = peers[m.id]
      if (!p) return fail()
      peerId = m.id
      const n2 = Buffer.from(m.n, 'hex'), key = Buffer.from(p.key, 'hex')
      if (!same(Buffer.from(m.mac, 'hex'), hmac(key, n1, n2, 'server'))) return fail()
      raw({ t: 'mac', app: MAGIC, mac: hmac(key, n1, n2, 'client').toString('hex') })
      return finish(key, n2)
    }
    if (m.t === 'mac' && stage === 'await-mac') {
      const key = Buffer.from(peers[peerId].key, 'hex')
      if (!same(Buffer.from(m.mac, 'hex'), hmac(key, sock._theirs, n1, 'client'))) return fail()
      return finish(key, sock._theirs)
    }
    fail()
  }

  function onSealed(m) {
    const p = peers[peerId]
    if (!p) return
    p.ip = sock.remoteAddress
    if (m.t === 'info') {
      p.name = m.name
      p.kind = m.kind || 'desktop'
      p.screens = m.screens
      p.channels = m.channels || {}
      keep(); report()
    } else if (m.t === 'enter') {
      arrive(m, peerId)
    } else if (m.t === 'clip' && cfg.clip) {
      writeClip(m)
    }
  }
}

function adopt(id, name, key, ip) {
  peers[id] = { id, name, key: key.toString('hex'), ip, port: nearby[id] ? nearby[id].port : undefined }
  keep()
  report()
}

const server = net.createServer((sock) => attach(sock, false, null))

function dial(id, code) {
  const p = peers[id] || nearby[id]
  if (!p || !p.ip) return
  const sock = net.connect({ host: p.ip.replace(/^::ffff:/, ''), port: p.port || PORT }, () => attach(sock, true, code ? { code: Buffer.from(code) } : null))
  sock.on('error', () => {})
}

// ---------- finding each other ----------

let udp = null
function listen() {
  udp = dgram.createSocket({ type: 'udp4', reuseAddr: true })
  udp.on('error', () => {})
  udp.on('message', (buf, from) => {
    let m
    try { m = JSON.parse(buf.toString()) } catch (e) { return }
    if (m.app !== MAGIC || m.id === me.id) return
    nearby[m.id] = { id: m.id, name: m.name, ip: from.address, port: m.port, seen: Date.now() }
    if (peers[m.id]) {
      peers[m.id].ip = from.address
      peers[m.id].port = m.port
      // the side with the smaller id makes the call, so two calls do not cross
      if (!links[m.id] && me.id < m.id) dial(m.id)
    }
    report()
  })
  udp.bind(FIND, () => { try { udp.setBroadcast(true) } catch (e) {} })
}
function announce() {
  if (!udp) return
  const msg = Buffer.from(JSON.stringify({ app: MAGIC, id: me.id, name: me.name, port: PORT }))
  for (const addr of broadcasts()) udp.send(msg, FIND, addr, () => {})
  for (const id in nearby) if (Date.now() - nearby[id].seen > 12000) delete nearby[id]
}
function broadcasts() {
  const out = new Set(['255.255.255.255'])
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue
      const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number)
      out.add(ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.'))
    }
  }
  if (process.argv.some((a) => a.startsWith('--flow-port='))) out.add('127.0.0.1') // two copies on one machine, for testing
  return [...out]
}

// ---------- what we tell the other side ----------

function screensHere() {
  return screen.getAllDisplays().map((d) => ({ x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height, scale: d.scaleFactor, primary: d.id === screen.getPrimaryDisplay().id }))
}
function info() {
  const channels = {}
  for (const d of devices) if (d.here != null) channels[d.key] = d.here
  return { t: 'info', name: me.name, kind: me.kind, screens: screensHere(), channels }
}
function tellAll() {
  for (const id in links) links[id].send(info())
}

// ---------- crossing ----------

function union() {
  const all = screen.getAllDisplays().map((d) => d.bounds)
  return {
    x0: Math.min(...all.map((b) => b.x)), y0: Math.min(...all.map((b) => b.y)),
    x1: Math.max(...all.map((b) => b.x + b.width)), y1: Math.max(...all.map((b) => b.y + b.height)),
  }
}
const OPPOSITE = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }

async function watch() {
  if (!cfg.on || Date.now() < quiet) return
  if (!Object.keys(links).length) return
  // only cross while the devices that follow are actually here
  if (!devices.some((d) => d.present)) return
  const p = screen.getCursorScreenPoint(), u = union()
  const at = { right: p.x >= u.x1 - 1, left: p.x <= u.x0, top: p.y <= u.y0, bottom: p.y >= u.y1 - 1 }
  // the computer that sits past the edge the cursor is on
  const id = Object.keys(links).find((k) => at[sideOf(k)])
  if (!id) return
  const side = sideOf(id)
  if (cfg.cross === 'ctrl' && !(await keys.ctrlDown())) return
  const along = side === 'left' || side === 'right' ? (p.y - u.y0) / (u.y1 - u.y0) : (p.x - u.x0) / (u.x1 - u.x0)
  quiet = Date.now() + 1500
  away = true
  links[id].send({ t: 'enter', along })
  // the other computer's own channel for each device, as it reported; a chosen one wins
  const peer = peers[id], target = {}, mine = (cfg.chans && cfg.chans[id]) || {}
  for (const d of devices) {
    const c = mine[d.key] || (peer.channels && peer.channels[d.key] != null ? peer.channels[d.key] + 1 : null)
    if (c) target[d.key] = c - 1
  }
  send('flow-switch', target)
}

// the cursor comes in at our edge that faces the computer it came from
function arrive(m, from) {
  away = false
  quiet = Date.now() + 1500
  const u = union(), side = sideOf(from), a = Math.min(Math.max(m.along, 0), 1), inset = 24
  const x = side === 'right' ? u.x1 - inset : side === 'left' ? u.x0 + inset : u.x0 + a * (u.x1 - u.x0)
  const y = side === 'top' ? u.y0 + inset : side === 'bottom' ? u.y1 - inset : u.y0 + a * (u.y1 - u.y0)
  const point = process.platform === 'win32' ? screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) }) : { x: Math.round(x), y: Math.round(y) }
  keys.moveTo(point.x, point.y)
  // the devices land a moment later; ask the page to look for them
  send('flow-arrived', {})
}

// ---------- clipboard ----------

let lastClip = ''
function clipHash() {
  // ask what is there first: reading a picture is slow, and pointless when there is none
  const formats = clipboard.availableFormats()
  const text = formats.some((f) => f.startsWith('text/')) ? clipboard.readText() : ''
  const img = !text && formats.some((f) => f.startsWith('image/')) ? clipboard.readImage() : null
  const png = img && !img.isEmpty() ? img.toPNG() : null
  const h = crypto.createHash('sha1').update(text || '').update(png || Buffer.alloc(0)).digest('hex')
  return { h, text, png }
}
function watchClip() {
  if (!cfg.on || !cfg.clip || !Object.keys(links).length) return
  const c = clipHash()
  if (c.h === lastClip) return
  lastClip = c.h
  if (!c.text && !c.png) return
  if (c.png && c.png.length > 24 * 1024 * 1024) return
  const msg = c.text ? { t: 'clip', text: c.text } : { t: 'clip', png: c.png.toString('base64') }
  for (const id in links) links[id].send(msg)
}
function writeClip(m) {
  if (m.text != null) clipboard.writeText(m.text)
  else if (m.png) clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(m.png, 'base64')))
  lastClip = clipHash().h // so it is not sent straight back
}

// ---------- the page ----------

function report(extra) {
  send('flow-state', Object.assign({
    me: { name: me.name, kind: me.kind, screens: screensHere() },
    peers: Object.values(peers).map((p) => ({ id: p.id, name: p.name, ip: (p.ip || '').replace(/^::ffff:/, ''), up: !!links[p.id], kind: p.kind || 'desktop', screens: p.screens || null, channels: p.channels || {} })),
    nearby: Object.values(nearby).filter((n) => !peers[n.id]).map((n) => ({ id: n.id, name: n.name, ip: n.ip })),
    code: pairing && Date.now() < pairing.until ? pairing.code : null,
    away,
  }, extra || {}))
}

function start(sendToPage, ipcMain) {
  send = sendToPage
  load()
  findKind()
  server.on('error', () => {})
  server.listen(PORT)
  listen()
  setInterval(announce, 3000)
  announce()
  setInterval(watch, 16)
  setInterval(watchClip, 700)
  setInterval(() => { for (const id in peers) if (!links[id] && nearby[id] && me.id < id) dial(id) }, 5000)

  ipcMain.on('flow-config', (e, c) => { cfg = Object.assign(cfg, c); report() })
  ipcMain.on('flow-devices', (e, list) => {
    devices = list
    tellAll()
  })
  ipcMain.on('flow-state?', () => { announce(); report() })
  ipcMain.on('flow-show-code', () => {
    if (Object.keys(peers).length >= MAX) return report({ pairError: 'Two computers are paired already, unpair one first' })
    pairing = { code: String(crypto.randomInt(100000, 1000000)), until: Date.now() + 120000 }
    report()
  })
  ipcMain.on('flow-join', (e, { id, code }) => {
    if (Object.keys(peers).length >= MAX) return report({ pairError: 'Two computers are paired already, unpair one first' })
    if (!/^\d{6}$/.test(String(code).replace(/\s/g, ''))) return report({ pairError: 'The code has six digits' })
    dial(id, String(code).replace(/\s/g, ''))
  })
  ipcMain.on('flow-unpair', (e, id) => {
    if (links[id]) links[id].sock.destroy()
    delete peers[id]
    keep()
    report()
  })
}

module.exports = { start, _test: { me, peers: () => peers, links, nearby, dial, cfg: () => cfg } }
