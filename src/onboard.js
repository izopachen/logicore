// Onboard profiles (0x8100): the button layout, G-SHIFT layer and DPI list a
// PRO mouse keeps in its own memory. Those mice have no button-remapping
// feature, so this is how their buttons change. Layout as Solaar reads it.
(function () {
  const T = window.T
  const F = T.F
  const store = T.store

  const BTN = 32 // first button entry in a profile sector, four bytes each
  const GBTN = 96 // the same buttons with G-SHIFT held

  // CRC-16/CCITT, start 0xFFFF, written big-endian in the last two bytes
  function crc16(bytes) {
    let crc = 0xffff
    for (const b of bytes) {
      crc ^= b << 8
      for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
    return crc
  }

  async function readSector(dev, sector, size) {
    const out = new Uint8Array(size)
    for (let o = 0; o < size; o += 16) {
      // the last read may not run past the end, so it starts 16 back and overlaps
      const at = Math.min(o, size - 16)
      const r = await dev.call(F.ONBOARD, 5, [sector >> 8, sector & 0xff, at >> 8, at & 0xff])
      out.set(r.slice(0, 16), at)
    }
    return out
  }

  async function writeSector(dev, sector, bytes) {
    const c = crc16(bytes.slice(0, bytes.length - 2))
    bytes[bytes.length - 2] = c >> 8
    bytes[bytes.length - 1] = c & 0xff
    await dev.call(F.ONBOARD, 6, [sector >> 8, sector & 0xff, 0, 0, bytes.length >> 8, bytes.length & 0xff])
    for (let o = 0; o < bytes.length; o += 16) await dev.call(F.ONBOARD, 7, Array.from(bytes.slice(o, o + 16)))
    await dev.call(F.ONBOARD, 8, [], { timeout: 4000 })
  }

  // ---------- what a button entry means ----------

  const MOUSE = { 0x01: 'Left click', 0x02: 'Right click', 0x04: 'Middle click', 0x08: 'Back', 0x10: 'Forward', 0x2000: 'DPI button' }
  const FUNCS = [
    [0x03, 'DPI up'], [0x04, 'DPI down'], [0x05, 'Cycle DPI'], [0x07, 'DPI shift (hold)'], [0x0b, 'G-SHIFT (hold)'],
    [0x0a, 'Cycle onboard profile'], [0x0c, 'Show battery'], [0x10, 'Scroll down'], [0x11, 'Scroll up'],
  ]
  // USB HID key codes for the names shortcuts are written with here
  const KEY = { Enter: 0x28, Esc: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, '-': 0x2d, '=': 0x2e, Plus: 0x2e, '[': 0x2f, ']': 0x30,
    '\\': 0x31, ';': 0x33, "'": 0x34, '`': 0x35, Comma: 0x36, ',': 0x36, Period: 0x37, '.': 0x37, '/': 0x38, PrintScreen: 0x46, Insert: 0x49,
    Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e, Right: 0x4f, Left: 0x50, Down: 0x51, Up: 0x52 }
  const MODS = { Ctrl: 0x01, Shift: 0x02, Alt: 0x04, Win: 0x08 }
  const CONSUMER = { MediaPlayPause: 0xcd, MediaNext: 0xb5, MediaPrev: 0xb6, VolumeUp: 0xe9, VolumeDown: 0xea, VolumeMute: 0xe2 }

  function keyCode(k) {
    if (/^[A-Z]$/i.test(k)) return 0x04 + k.toUpperCase().charCodeAt(0) - 65
    if (/^[1-9]$/.test(k)) return 0x1e + +k - 1
    if (k === '0') return 0x27
    const f = /^F(\d{1,2})$/i.exec(k)
    if (f && +f[1] >= 1 && +f[1] <= 12) return 0x3a + +f[1] - 1
    if (f && +f[1] >= 13 && +f[1] <= 24) return 0x68 + +f[1] - 13
    return KEY[k] || 0
  }

  // a shortcut such as Ctrl+Shift+P as a button entry; null when it cannot be one
  function comboEntry(combo) {
    if (CONSUMER[combo]) return [0x80, 0x03, 0, CONSUMER[combo]]
    let mods = 0
    let key = 0
    for (const part of combo.split('+').map((s) => s.trim()).filter(Boolean)) {
      if (MODS[part]) mods |= MODS[part]
      else if (!key) key = keyCode(part)
      else return null
    }
    return key || mods ? [0x80, 0x02, mods, key] : null
  }

  // Things only this app can do (macros, the Actions Ring, DPI presets) go on a
  // key nothing else uses: F13 to F20 (the ones a Mac has too), then the same
  // with Ctrl+Shift+Alt. The app listens for those while it runs and does the rest.
  const SLOTS = 16
  const slotCombo = (n) => (n >= 8 ? 'Ctrl+Shift+Alt+' : '') + 'F' + (13 + (n % 8))
  function slotFor(dev, layerCid) {
    const all = store.get('proslots', {})
    const id = dev.key + '|' + layerCid
    if (all[id] == null) {
      const used = new Set(Object.values(all))
      let n = 0
      while (used.has(n) && n < SLOTS) n++
      if (n >= SLOTS) throw new Error('every spare key is in use')
      all[id] = n
      store.set('proslots', all)
      T.onboard.listen()
    }
    return all[id]
  }
  function freeSlot(dev, layerCid) {
    const all = store.get('proslots', {})
    delete all[dev.key + '|' + layerCid]
    store.set('proslots', all)
    T.onboard.listen()
  }

  function entryFor(dev, key, bind) {
    if (!bind || bind.type === 'default') return key.original
    if (bind.type === 'mouse') return [0x80, 0x01, bind.mask >> 8, bind.mask & 0xff]
    if (bind.type === 'func') return [0x90, bind.fn, 0xff, 0]
    if (bind.type === 'none') return [0x80, 0x00, 0xff, 0xff]
    if (bind.type === 'keys') {
      const e = comboEntry(bind.combo || '')
      if (e) return e
    }
    // anything else runs in the app, through a spare key
    return comboEntry(slotCombo(slotFor(dev, key.cid)))
  }

  function describe(e) {
    const b = e[0] >> 4
    if (b === 0x8 && e[1] === 0x01) return MOUSE[(e[2] << 8) | e[3]] || 'Mouse button'
    if (b === 0x8 && e[1] === 0x02) return 'Key'
    if (b === 0x8 && e[1] === 0x03) return 'Media key'
    if (b === 0x8 && e[1] === 0x00) return 'Nothing'
    if (b === 0x9) return (FUNCS.find((f) => f[0] === e[1]) || [0, 'Function'])[1]
    return null
  }

  // ---------- the active profile ----------

  async function info(dev) {
    const r = await dev.call(F.ONBOARD, 0)
    return { memory: r[0], format: r[1], count: r[3], buttons: r[5], sectors: r[6], size: (r[7] << 8) | r[8], shift: r[9] }
  }

  // reads what the mouse runs on right now; kept on the device until it reconnects
  async function load(dev) {
    if (dev.ob) return dev.ob
    const i = await info(dev)
    if (i.memory !== 1 || i.format > 5 || i.size < 256 || i.size > 4096) throw new Error('profile layout ' + i.memory + '/' + i.format + ' not known')
    let sector = (await dev.call(F.ONBOARD, 4))
    sector = (sector[0] << 8) | sector[1]
    if (!sector) {
      // nothing chosen yet: the first profile in the list, or the first one in ROM
      const head = await readSector(dev, 0, 16)
      const blank = (head[0] === 0 && head[1] === 0) || (head[0] === 0xff && head[1] === 0xff)
      sector = blank ? 0x0101 : (head[0] << 8) | head[1]
    }
    const bytes = await readSector(dev, sector, i.size)
    const gbuttons = (i.shift & 3) === 2 ? i.buttons : 0
    dev.ob = { info: i, sector, bytes, buttons: i.buttons, gbuttons }
    return dev.ob
  }

  // a profile that lives in ROM is copied to a writable sector first, and made the one in use
  async function writable(dev) {
    const ob = await load(dev)
    if (ob.sector < ob.info.sectors && ob.sector > 0) return ob
    const target = 1
    await writeSector(dev, target, ob.bytes)
    const head = new Uint8Array(ob.info.size).fill(0xff)
    head.set([0, target, 1, 0, 0xff, 0xff, 0, 0])
    await writeSector(dev, 0, head)
    await dev.call(F.ONBOARD, 3, [0, target])
    ob.sector = target
    return ob
  }

  let pending = null
  // one flash write for a burst of changes
  function save(dev) {
    clearTimeout(pending && pending.timer)
    return new Promise((resolve, reject) => {
      const waiting = pending ? pending.waiting : []
      waiting.push({ resolve, reject })
      pending = {
        waiting,
        timer: setTimeout(async () => {
          const list = waiting.slice()
          pending = null
          try {
            const ob = await writable(dev)
            await writeSector(dev, ob.sector, ob.bytes)
            // the layout only applies in onboard mode
            if ((await dev.call(F.ONBOARD, 2))[0] !== 1) await dev.call(F.ONBOARD, 1, [1])
            const s = dev.settings.find((x) => x.id === 'onboard')
            if (s) s.value = 1
            list.forEach((w) => w.resolve())
          } catch (e) {
            list.forEach((w) => w.reject(e))
          }
        }, 400),
      }
    })
  }

  // ---------- keys for the Buttons tab ----------

  const NAMES = ['Left click', 'Right click', 'Middle click', 'Back button (G4)', 'Forward button (G5)', 'DPI button (G6)']

  T.onboard = {
    crc16, comboEntry, slotCombo, FUNCS, MOUSE,

    async keys(dev) {
      const ob = await load(dev)
      const keys = []
      const layer = (start, shift) => {
        const count = shift ? ob.gbuttons : ob.buttons
        for (let i = 0; i < Math.min(count, 16); i++) {
          const e = Array.from(ob.bytes.slice(start + i * 4, start + i * 4 + 4))
          // left and right click are never changed, losing them locks you out
          if (i < 2) continue
          if (e.every((b) => b === 0xff) && !shift) continue
          const base = keys.find((k) => k.index === i && !k.shift)
          if (shift && !base) continue
          const name = shift ? base.name : describe(e) && i < 6 ? NAMES[i] : 'Button ' + (i + 1)
          keys.push({ cid: (shift ? 0x1100 : 0x1000) + i, index: i, shift, pro: true, name, offset: start + i * 4, original: e, divertable: true })
        }
      }
      layer(BTN, false)
      if (ob.gbuttons) layer(GBTN, true)
      // the entries as they were before this app touched them, for Default
      const kept = store.get('proorig', {})
      const mine = kept[dev.key] || (kept[dev.key] = {})
      for (const k of keys) {
        if (mine[k.cid]) k.original = mine[k.cid]
        else mine[k.cid] = k.original
      }
      store.set('proorig', kept)
      return keys
    },

    async setBind(dev, key, bind) {
      const ob = await load(dev)
      const e = entryFor(dev, key, bind)
      if (!e) throw new Error('cannot put that on this button')
      if (!bind || ['default', 'mouse', 'func', 'none'].includes(bind.type) || (bind.type === 'keys' && comboEntry(bind.combo || ''))) freeSlot(dev, key.cid)
      ob.bytes.set(e, key.offset)
      await save(dev)
    },

    // in onboard mode the DPI list in the profile is what counts, so a change goes there too
    async setDpi(dev, dpi) {
      if (!dev.has(F.ONBOARD)) return
      if ((await dev.call(F.ONBOARD, 2))[0] !== 1) return
      const ob = await load(dev)
      const at = 3 + Math.min(ob.bytes[1], 4) * 2
      ob.bytes[at] = dpi & 0xff
      ob.bytes[at + 1] = dpi >> 8
      await save(dev)
    },

    // which device and button a spare key belongs to
    owner(combo) {
      const all = store.get('proslots', {})
      for (const [id, n] of Object.entries(all)) if (slotCombo(n) === combo) {
        const [devKey, cid] = id.split('|')
        return { devKey, cid: +cid }
      }
      return null
    },

    // tell the desktop shell which spare keys to catch
    listen() {
      const list = Object.values(store.get('proslots', {})).map(slotCombo)
      if (window.tether && window.tether.proKeys) window.tether.proKeys(list)
    },
  }
})()
