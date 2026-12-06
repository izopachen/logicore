// node test/protocol.js : runs the HID++ stack against the simulated devices
global.window = global
global.location = { search: '?demo' }
const mem = {}
global.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => (mem[k] = String(v)) }
for (const f of ['store', 'controls', 'hidpp', 'settings', 'onboard', 'actions', 'demo']) require('../src/' + f + '.js')
const T = global.T
const assert = require('assert')
const tick = () => new Promise((r) => setTimeout(r, 30))

;(async () => {
  const hids = T.demoHids()
  const devs = await T.scan(hids)
  await Promise.all(devs.map((d) => d.ready))
  for (const d of devs) {
    console.log(d.kind.padEnd(9), d.name.padEnd(20), (d.battery ? d.battery.pct + '%' : '-').padEnd(5),
      d.settings.map((s) => s.id + '=' + s.value).join(' '), '| keys', d.keys.map((k) => k.name).join(', '))
  }
  assert.strictEqual(devs.length, 7)
  const by = (n) => devs.find((d) => d.name === n)
  const set = (d, id) => d.settings.find((s) => s.id === id)

  const sl = by('PRO X2 SUPERSTRIKE')
  await set(sl, 'hitsact0').write(7)
  await set(sl, 'hitsrt0').write(5)
  await set(sl, 'hitshap1').write(0)
  await set(sl, 'hitsrt1').write(0)
  // PRO buttons live in the onboard profile
  const names = sl.keys.map((k) => k.name + (k.shift ? '*' : ''))
  console.log('pro keys', names.join(', '))
  assert.ok(names.includes('Back button (G4)') && names.includes('Forward button (G5)*'))
  const g4 = sl.keys.find((k) => k.name === 'Back button (G4)' && !k.shift)
  const g5 = sl.keys.find((k) => k.name === 'Forward button (G5)' && !k.shift)
  await Promise.all([T.setBind(sl, g4, { type: 'keys', combo: 'Ctrl+Shift+P' }), T.setBind(sl, g5, { type: 'func', fn: 0x0b })])
  await T.setBind(sl, sl.keys.find((k) => k.name === 'Back button (G4)' && k.shift), { type: 'macro', id: 'm1' })
  const ob = sl.ob
  assert.strictEqual(ob.sector, 1)
  assert.deepStrictEqual(Array.from(ob.bytes.slice(32 + 12, 32 + 16)), [0x80, 0x02, 0x03, 0x13])
  assert.deepStrictEqual(Array.from(ob.bytes.slice(32 + 16, 32 + 20)), [0x90, 0x0b, 0xff, 0x00])
  assert.deepStrictEqual(Array.from(ob.bytes.slice(96 + 12, 96 + 16)), [0x80, 0x02, 0x00, 0x68]) // F13
  const crc = T.onboard.crc16(ob.bytes.slice(0, 254))
  assert.strictEqual((ob.bytes[254] << 8) | ob.bytes[255], crc)
  assert.strictEqual(T.onboard.crc16(new TextEncoder().encode('123456789')), 0x29b1)
  assert.strictEqual(set(sl, 'onboard').value, 1)
  await set(sl, 'dpi').write(3200)
  await new Promise((r) => setTimeout(r, 500))
  assert.strictEqual(ob.bytes[3 + ob.bytes[1] * 2] | (ob.bytes[4 + ob.bytes[1] * 2] << 8), 3200)
  const dpi = set(sl, 'dpi')
  assert.strictEqual(dpi.values[0], 100)
  assert.strictEqual(dpi.values[dpi.values.length - 1], 32000)
  await dpi.write(3200)
  await set(sl, 'rate').write(6)
  await set(sl, 'lod').write(2)

  const m4 = by('MX Master 4')
  await set(m4, 'torque').write(80)
  await set(m4, 'haptic').write(0)
  await set(m4, 'invert').write(true)
  await set(m4, 'ratchetlock').write(true)

  const k = by('MX Keys')
  await set(k, 'backlight').write(0xff)
  await set(k, 'fnswap').write(true)

  // re-read everything from the "hardware" and check the writes landed
  for (const d of devs) if (!d.fixed) d.settings = await T.buildSettings(d)
  const val = (d, id) => set(d, id).value
  assert.strictEqual(val(sl, 'dpi'), 3200)
  assert.strictEqual(val(sl, 'rate'), 6)
  assert.strictEqual(val(sl, 'lod'), 2)
  assert.strictEqual(val(m4, 'torque'), 80)
  assert.strictEqual(val(m4, 'haptic'), 0)
  assert.strictEqual(val(m4, 'invert'), true)
  assert.strictEqual(val(m4, 'hires'), true)
  assert.strictEqual(val(m4, 'ratchetlock'), true)
  assert.strictEqual(val(k, 'backlight'), 0xff)
  assert.strictEqual(val(k, 'fnswap'), true)

  // ----- buttons -----
  const bolt = hids[1] // MX Master 3S in slot 1, MX Master 4 in slot 2, MX Keys in slot 3
  const key = (d, cid) => d.keys.find((x) => x.cid === cid)
  assert.ok(!key(m4, 0x50) && !key(m4, 0x51)) // left and right click are never offered
  assert.ok(key(m4, 0x53) && key(m4, 0x1a0) && key(k, 0xe5))

  // remap inside the mouse: Back acts as Middle click
  const choices = T.bindChoices(m4, key(m4, 0x53)).map((c) => c.v)
  assert.ok(choices.includes('remap:82') && !choices.includes('remap:195') && choices.includes('dpi-cycle'))
  await T.setBind(m4, key(m4, 0x53), T.bindFrom('remap:82'))
  assert.strictEqual(bolt.slots[2].table.find((f) => f[0] === T.F.BUTTONS) && true, true)

  // diverted: the wheel mode button cycles DPI presets
  T.store.set('dpi', { [m4.key]: [800, 1600, 3200] })
  await T.setBind(m4, key(m4, 0xc4), { type: 'dpi-cycle' })
  const sent = []
  let changed = 0
  T.onChanged = () => changed++
  await set(m4, 'dpi').write(800); set(m4, 'dpi').value = 800
  bolt.press(2, [0xc4]); await tick(); bolt.press(2, []); await tick()
  assert.strictEqual(val(m4, 'dpi'), 1600)
  bolt.press(2, [0xc4]); await tick(); bolt.press(2, []); await tick()
  bolt.press(2, [0xc4]); await tick(); bolt.press(2, []); await tick()
  assert.strictEqual(val(m4, 'dpi'), 800) // wrapped around
  assert.strictEqual(changed, 3)

  // gestures: hold the gesture button and move
  const ran = []
  const realRun = T.run
  T.run = async (dev, a) => { if (a) ran.push(a.combo || a.type) }
  await T.setBind(m4, key(m4, 0xc3), { type: 'gestures', left: { type: 'keys', combo: 'Alt+Left' }, up: { type: 'keys', combo: 'Win+Tab' }, click: { type: 'ring' } })
  bolt.press(2, [0xc3]); bolt.move(2, -90, 10); bolt.move(2, -40, 5); bolt.press(2, [])
  bolt.press(2, [0xc3]); bolt.move(2, 4, -120); bolt.press(2, [])
  bolt.press(2, [0xc3]); bolt.move(2, 3, 2); bolt.press(2, [])
  bolt.press(2, [0xc3]); bolt.move(2, 200, 0); bolt.press(2, []) // right has no action
  assert.deepStrictEqual(ran, ['Alt+Left', 'Win+Tab', 'ring'])
  T.run = realRun

  // a keyboard key sends a shortcut; another device's presses do not leak over
  await T.setBind(k, key(k, 0xe5), T.bindFrom('keys:Ctrl+C'))
  assert.strictEqual(T.bindValue(T.bindFor(k, 0xe5)), 'keys:Ctrl+C')
  assert.strictEqual(T.bindValue(T.bindFor(m4, 0xe5)), 'default')
  await T.setBind(k, key(k, 0xe5), { type: 'default' })
  assert.strictEqual(T.bindValue(T.bindFor(k, 0xe5)), 'default')

  // ----- staying listed -----
  const again = await T.scan(hids)
  assert.strictEqual(again.length, 7)
  assert.strictEqual(again.find((d) => d.name === 'MX Keys'), k) // reused, not reloaded

  const pro = by('PRO X')
  assert.ok(pro && pro.kind === 'headset')
  await pro.settings[0].write(40)

  const gone = bolt.slots[3]
  delete bolt.slots[3]
  assert.strictEqual((await T.scan(hids)).length, 7)
  assert.strictEqual((await T.scan(hids)).length, 7)
  assert.strictEqual((await T.scan(hids)).length, 6)
  bolt.slots[3] = gone
  assert.strictEqual((await T.scan(hids)).length, 7)
  delete bolt.slots[3]
  assert.strictEqual((await T.scan(hids, true)).length, 6) // a manual scan is strict
  console.log('ok')
})().catch((e) => { console.error(e); process.exit(1) })
