// Simulated hardware for `npm run demo`. The fakes speak real HID++ bytes, so
// the whole stack above them runs exactly as it does with real devices.
(function () {
  const T = window.T
  const F = T.F

  const hi = (v) => v >> 8
  const lo = (v) => v & 0xff

  const feats = {
    name: (name, type) => {
      const f = [F.NAME, (fn, p) => {
        if (fn === 0) return [name.length]
        if (fn === 1) return Array.from(name.slice(p[0], p[0] + 16)).map((c) => c.charCodeAt(0))
        return [type]
      }]
      f.label = name
      return f
    },
    battery: (pct, status) => [F.BATT_UNIFIED, () => [pct, 8, status || 0, 0]],
    dpi: (st) => [F.DPI, (fn, p) => {
      if (fn === 1) return [0, hi(200), lo(200), 0xe0, 50, hi(8000), lo(8000), 0, 0]
      if (fn === 3) st.dpi = (p[1] << 8) | p[2]
      return [0, hi(st.dpi), lo(st.dpi), hi(1000), lo(1000)]
    }],
    dpiExt: (st) => [F.DPI_EXT, (fn, p) => {
      if (fn === 1) return [0, 0, 0x03]
      if (fn === 2) return [0, p[1], p[2], hi(100), lo(100), 0xe0, 50, hi(32000), lo(32000), 0, 0]
      if (fn === 6) { st.dpi = (p[1] << 8) | p[2]; st.lod = p[5] }
      return [0, hi(st.dpi), lo(st.dpi), hi(800), lo(800), hi(st.dpi), lo(st.dpi), hi(800), lo(800), st.lod]
    }],
    rateExt: (st) => [F.RATE_EXT, (fn, p) => {
      if (fn === 1) return [0x00, 0x7f]
      if (fn === 3) st.rate = p[0]
      return [st.rate]
    }],
    onboard: (st) => [F.ONBOARD, (fn, p) => {
      // a profile memory like a PRO mouse: one profile in ROM, writable sectors 0-2
      const SIZE = 256
      if (!st.mem) {
        const rom = new Uint8Array(SIZE).fill(0xff)
        rom.set([1, 1, 2, 0x20, 0x03, 0x40, 0x06, 0x80, 0x0c, 0x00, 0x19, 0x00, 0x32])
        const mouse = (m) => [0x80, 0x01, m >> 8, m & 0xff]
        ;[1, 2, 4, 8, 0x10, 0x2000].forEach((m, i) => { rom.set(mouse(m), 32 + i * 4); rom.set(mouse(m), 96 + i * 4) })
        st.mem = { 0x0101: rom }
        st.active = 0
      }
      if (fn === 0) return [1, 4, 1, 1, 0, 6, 3, SIZE >> 8, SIZE & 0xff, 2]
      if (fn === 1) st.onboard = p[0]
      if (fn === 3) st.active = (p[0] << 8) | p[1]
      if (fn === 4) return [st.active >> 8, st.active & 0xff]
      if (fn === 5) {
        const sec = st.mem[(p[0] << 8) | p[1]] || new Uint8Array(SIZE).fill(0xff)
        const at = (p[2] << 8) | p[3]
        return Array.from(sec.slice(at, at + 16))
      }
      if (fn === 6) st.writing = { sector: (p[0] << 8) | p[1], data: [] }
      if (fn === 7) st.writing.data.push(...p.slice(0, 16))
      if (fn === 8) st.mem[st.writing.sector] = new Uint8Array(st.writing.data)
      return [st.onboard]
    }],
    smart: (st, feat) => [feat, (fn, p) => {
      const base = feat === F.SMARTSHIFT2 ? 1 : 0
      if (feat === F.SMARTSHIFT2 && fn === 0) return [st.torque ? 1 : 0]
      if (fn === base + 1) {
        if (p[0]) st.mode = p[0]
        if (p[1]) st.thr = p[1]
        if (p[2]) st.torque = p[2]
      }
      return [st.mode, st.thr, st.torque || 0]
    }],
    wheel: (st) => [F.HIRES_WHEEL, (fn, p) => {
      if (fn === 2) st.wheel = p[0]
      return [st.wheel]
    }],
    thumb: (st) => [F.THUMBWHEEL, (fn, p) => {
      if (fn === 2) st.thumb = p[1]
      return [0, st.thumb]
    }],
    hits: (st) => [F.HITS, (fn, p) => {
      if (fn === 0) return [0, 3, 10 << 2, 5 << 2, 5 << 2]
      const b = st.hits[p[0]] || (st.hits[p[0]] = [4 << 2, (2 << 2) | 1, 3 << 2])
      if (fn === 1) b.splice(0, 3, p[1], p[2], p[3])
      return [p[0]].concat(b)
    }],
    haptic: (st) => [F.HAPTIC, (fn, p) => {
      if (fn === 2) { st.hOn = p[0]; st.hLevel = p[1] }
      return [st.hOn, st.hLevel, 0]
    }],
    backlight: (st) => [F.BACKLIGHT, (fn, p) => {
      if (fn === 2) return [8]
      if (fn === 1) { st.blOn = p[0]; st.blOpt = p[1]; if (p[3]) st.blLevel = p[3] }
      return [st.blOn, st.blOpt, 0x28, 0, 0, st.blLevel, 0x0b, 0, 0x0b, 0, 0x3c, 0]
    }],
    fnswap: (st) => [F.FN_SWAP_HOST, (fn, p) => {
      if (fn === 1) st.fn = p[1]
      return [p[0], st.fn]
    }],
    crown: (st) => [F.CROWN, (fn, p) => {
      if (fn === 2) st.crown = p[1]
      return [0, st.crown]
    }],
    // keys: [cid, group, groups it may be remapped into, flags, extra flags]
    buttons: (st, keys) => {
      st.map = st.map || {}
      st.flags = st.flags || {}
      return [F.BUTTONS, (fn, p) => {
        if (fn === 0) return [keys.length]
        if (fn === 1) { const k = keys[p[0]]; return [k[0] >> 8, k[0] & 255, 0, 0, k[3], 0, k[1], k[2], k[4] || 0] }
        const cid = (p[0] << 8) | p[1]
        if (fn === 3) { st.map[cid] = (p[3] << 8) | p[4]; st.flags[cid] = p[2] }
        const to = st.map[cid] || 0
        return [p[0], p[1], 0, to >> 8, to & 255]
      }]
    },
    host: (st) => [F.HOST, () => [3, st.host]],
    eq: (st) => [F.EQ, (fn, p) => {
      if (fn === 0) return [5, 12, 0, 0, 0]
      if (fn === 1) return [0, 0, 80, 0, 240, 2, 238, 9, 196, 0x1d, 0x4c]
      if (fn === 3) st.eq = p.slice(1, 6)
      return st.eq
    }],
    sidetone: (st) => [F.SIDETONE, (fn, p) => {
      if (fn === 1) st.side = p[0]
      return [st.side]
    }],
  }

  function fakeDevice(list) {
    return { table: list, label: list[0].label } // feature index = position + 1
  }

  const MOUSE_KEYS = [[0x50, 1, 0, 0x01], [0x51, 1, 0, 0x01], [0x52, 2, 3, 0x31], [0x53, 2, 3, 0x31], [0x56, 2, 3, 0x31], [0xc3, 3, 7, 0x31, 1], [0xc4, 2, 3, 0x31]]
  // the Craft's own key list, as the real keyboard reports it
  const CRAFT_KEYS = [0xd1, 0xd2, 0xd3, 0xc7, 0xc8, 0xe0, 0xe1, 0x6e, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0x0a, 0xbf, 0xea, 0x6f, 0xec, 0xeb].map((c) => [c, 0, 0, 0x22])
  const BOARD_KEYS = [[0x6e, 0, 0, 0x22], [0x06, 0, 0, 0x22], [0xe5, 0, 0, 0x22], [0x05, 0, 0, 0x22], [0x03, 0, 0, 0x22], [0xe8, 0, 0, 0x22], [0xe9, 0, 0, 0x22], [0x0a, 0, 0, 0x22]]

  class FakeHid extends EventTarget {
    constructor(productName, slots, productId, silent) {
      super()
      this.vendorId = 0x046d
      this.productId = productId || 0xc548
      this.productName = productName
      this.opened = false
      this.slots = slots
      this.silent = !!silent
      this.collections = [{ usagePage: 0xff00, usage: 2, outputReports: [{ reportId: 0x11 }], inputReports: [{ reportId: 0x11 }] }]
    }
    async open() { this.opened = true }
    // what a device sends when diverted buttons go down or up (empty list = all released)
    press(slot, cids) {
      const at = this.slots[slot].table.findIndex((f) => f[0] === F.BUTTONS) + 1
      this.emit([slot, at, 0x00].concat(...cids.map((c) => [c >> 8, c & 255])))
    }
    move(slot, dx, dy) {
      const at = this.slots[slot].table.findIndex((f) => f[0] === F.BUTTONS) + 1
      this.emit([slot, at, 0x10, (dx >> 8) & 255, dx & 255, (dy >> 8) & 255, dy & 255])
    }
    emit(out) {
      const buf = new Uint8Array(19)
      buf.set(out)
      const ev = new Event('inputreport')
      ev.reportId = 0x11
      ev.data = new DataView(buf.buffer)
      this.dispatchEvent(ev)
    }
    async sendReport(id, data) {
      const [slot, feat, fnsw] = data
      const p = Array.from(data.slice(3))
      const fn = fnsw >> 4
      const dev = this.slots[slot]
      if (this.silent) return
      let out
      if (!dev) {
        if (slot !== 0xff && !this.slots[0xff]) out = [slot, 0x8f, feat, fnsw, 0x09]
        else if (slot === 0xff) out = [slot, 0x8f, feat, fnsw, 0x01]
        else return // a direct device stays silent for other slots
      } else if (feat === 0) {
        if (fn === 1) out = [slot, 0, fnsw, 4, 2, p[2]]
        else {
          const want = (p[0] << 8) | p[1]
          const at = dev.table.findIndex((f) => f[0] === want)
          out = [slot, 0, fnsw, at + 1, 0, 0]
        }
      } else {
        const entry = dev.table[feat - 1]
        out = [slot, feat, fnsw].concat(entry[1](fn, p) || [])
      }
      const buf = new Uint8Array(19)
      buf.set(out)
      setTimeout(() => {
        const ev = new Event('inputreport')
        ev.reportId = 0x11
        ev.data = new DataView(buf.buffer)
        this.dispatchEvent(ev)
      }, 2)
    }
  }

  T.demoHids = function () {
    const sl2 = { dpi: 1600, lod: 1, rate: 3, onboard: 2, hits: [] }
    const m3 = { dpi: 1000, mode: 2, thr: 20, wheel: 0x02, thumb: 0, host: 0 }
    const m3s = { dpi: 1250, mode: 2, thr: 14, torque: 60, wheel: 0x02, thumb: 0, host: 0 }
    const m4 = { dpi: 1400, mode: 2, thr: 18, torque: 45, wheel: 0x02, thumb: 0, hOn: 1, hLevel: 75, host: 0 }
    const keys = { blOn: 1, blOpt: 0x18, blLevel: 5, fn: 0, host: 0 }
    const craft = { blOn: 1, blOpt: 0x08, blLevel: 4, fn: 1, crown: 2, host: 1 }

    // ?only=Craft,MX Master 4 keeps just those, for recordings
    const only = (new URLSearchParams(location.search).get('only') || '').split(',').filter(Boolean)
    if (only.length) {
      const all = []
      if (only.includes('MX Master 4')) all.push(new FakeHid('Logi Bolt Receiver', { 2: fakeDevice([feats.name('MX Master 4', 3), feats.battery(100, 3), feats.dpi(m4), feats.smart(m4, F.SMARTSHIFT2), feats.wheel(m4), feats.thumb(m4), feats.buttons(m4, MOUSE_KEYS.concat([[0x1a0, 0, 0, 0x30]])), feats.haptic(m4), feats.host(m4)]) }, 0xc548))
      if (only.includes('Craft')) all.push(new FakeHid('USB Receiver', { 2: fakeDevice([feats.name('Craft Advanced Keyboard', 0), feats.battery(71, 1), feats.backlight(craft), feats.fnswap(craft), feats.crown(craft), feats.buttons(craft, CRAFT_KEYS), feats.host(craft)]) }, 0xc52b))
      if (only.includes('PRO X SUPERLIGHT 2')) all.push(new FakeHid('USB Receiver', { 1: fakeDevice([feats.name('PRO X SUPERLIGHT 2', 3), feats.battery(82), feats.onboard(sl2), feats.dpiExt(sl2), feats.rateExt(sl2)]) }, 0xc54d))
      if (only.includes('G502 X')) { const g = { dpi: 2400, lod: 1, rate: 3, onboard: 2 }; all.push(new FakeHid('USB Receiver', { 1: fakeDevice([feats.name('G502 X', 3), feats.battery(58), feats.onboard(g), feats.dpiExt(g), feats.rateExt(g)]) }, 0xc547)) }
      if (only.includes('G915 X')) { const k = { blOn: 1, blOpt: 0x18, blLevel: 6, fn: 0, host: 0 }; all.push(new FakeHid('USB Receiver', { 1: fakeDevice([feats.name('G915 X', 0), feats.battery(90), feats.backlight(k), feats.fnswap(k)]) }, 0xc541)) }
      // MX Master 3S and MX Keys share one Bolt receiver, as they do on the real desk
      const bolt = {}
      if (only.includes('MX Master 3S')) bolt[1] = fakeDevice([feats.name('MX Master 3S', 3), feats.battery(64), feats.dpi(m3s), feats.smart(m3s, F.SMARTSHIFT2), feats.wheel(m3s), feats.thumb(m3s), feats.buttons(m3s, MOUSE_KEYS.concat([[0xd7, 3, 0, 0x31, 1]])), feats.host(m3s)])
      if (only.includes('MX Keys')) bolt[3] = fakeDevice([feats.name('MX Keys', 0), feats.battery(45), feats.backlight(keys), feats.fnswap(keys), feats.buttons(keys, BOARD_KEYS), feats.host(keys)])
      if (Object.keys(bolt).length) all.push(new FakeHid('Logi Bolt Receiver', bolt, 0xc548))
      if (only.includes('MX Master 3')) all.push(new FakeHid('USB Receiver', { 1: fakeDevice([feats.name('MX Master 3', 3), feats.battery(23), feats.dpi(m3), feats.smart(m3, F.SMARTSHIFT), feats.wheel(m3), feats.thumb(m3), feats.buttons(m3, MOUSE_KEYS), feats.host(m3)]) }, 0xc52b))
      if (only.includes('PRO X Headset')) all.push(new FakeHid('PRO X Gaming Headset', {}, 0x0aaa, true))
      return all
    }

    return [
      new FakeHid('USB Receiver', {
        1: fakeDevice([feats.name('PRO X2 SUPERSTRIKE', 3), feats.battery(82), feats.onboard(sl2), feats.dpiExt(sl2), feats.rateExt(sl2), feats.hits(sl2)]),
      }, 0xc54d),
      new FakeHid('Logi Bolt Receiver', {
        1: fakeDevice([feats.name('MX Master 3S', 3), feats.battery(64), feats.dpi(m3s), feats.smart(m3s, F.SMARTSHIFT2), feats.wheel(m3s), feats.thumb(m3s), feats.buttons(m3s, MOUSE_KEYS.concat([[0xd7, 3, 0, 0x31, 1]])), feats.host(m3s)]),
        2: fakeDevice([feats.name('MX Master 4', 3), feats.battery(100, 3), feats.dpi(m4), feats.smart(m4, F.SMARTSHIFT2), feats.wheel(m4), feats.thumb(m4), feats.buttons(m4, MOUSE_KEYS.concat([[0x1a0, 0, 0, 0x30]])), feats.haptic(m4), feats.host(m4)]),
        3: fakeDevice([feats.name('MX Keys', 0), feats.battery(45), feats.backlight(keys), feats.fnswap(keys), feats.buttons(keys, BOARD_KEYS), feats.host(keys)]),
      }, 0xc548),
      new FakeHid('USB Receiver', {
        1: fakeDevice([feats.name('MX Master 3', 3), feats.battery(23), feats.dpi(m3), feats.smart(m3, F.SMARTSHIFT), feats.wheel(m3), feats.thumb(m3), feats.buttons(m3, MOUSE_KEYS), feats.host(m3)]),
        2: fakeDevice([feats.name('Craft Advanced Keyboard', 0), feats.battery(71, 1), feats.backlight(craft), feats.fnswap(craft), feats.crown(craft), feats.buttons(craft, CRAFT_KEYS), feats.host(craft)]),
      }, 0xc52b),
      // the wired PRO X sound card: takes commands, answers nothing
      new FakeHid('PRO X Gaming Headset', {}, 0x0aaa, true),
    ]
  }
})()
