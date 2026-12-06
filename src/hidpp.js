// HID++ 2.0 over WebHID. One Channel per HID interface (a receiver or a
// directly connected device), one Device per slot on that channel.
(function () {
  const T = (window.T = window.T || {})

  const SW = 0x0b // our software id, lets us tell our replies from other apps'
  const LONG = 0x11

  class HidppError extends Error {
    constructor(code, old) {
      super('hidpp error 0x' + code.toString(16))
      this.code = code
      this.old = !!old // HID++ 1.0 style error (receiver or old device)
    }
  }

  const channels = new WeakMap()

  class Channel {
    constructor(hid) {
      this.hid = hid
      this.tail = Promise.resolve()
      this.waiting = new Map() // "slot:feature:fn" -> callback
      this.heard = new Set() // interfaces whose reports we already listen to
      this.listen(hid)
    }

    static for(hid) {
      if (!channels.has(hid)) channels.set(hid, new Channel(hid))
      return channels.get(hid)
    }

    // Receivers answer errors on a second, short-report interface. Windows
    // may expose that as its own device, so we listen there too.
    listen(hid) {
      if (this.heard.has(hid)) return
      this.heard.add(hid)
      hid.addEventListener('inputreport', (e) => this.incoming(e))
    }

    async open() {
      if (!this.hid.opened) await this.hid.open()
    }

    incoming(e) {
      if (e.reportId !== 0x10 && e.reportId !== LONG) return
      const d = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength)
      // a receiver telling us a device linked up or dropped off (0x41), or
      // answering one of our register writes: neither is a device event
      if (d[1] === 0x41) return this.linked(d[0], !(d[3] & 0x40), d[5] << 8 | d[4])
      if (d[0] === 0xff && (d[1] === 0x80 || d[1] === 0x81)) return
      const isErr = d[1] === 0xff || d[1] === 0x8f
      const key = isErr ? d[0] + ':' + d[2] + ':' + d[3] : d[0] + ':' + d[1] + ':' + d[2]
      const done = this.waiting.get(key)
      if (!done) {
        // software id 0 marks something the device sent on its own, e.g. a diverted button
        if (!isErr && (d[2] & 0x0f) === 0 && T.onEvent) T.onEvent(this, d)
        return
      }
      if (isErr) done(new HidppError(d[4], d[1] === 0x8f))
      else done(null, d.slice(3))
    }

    linked(slot, up, wpid) {
      this.links = this.links || {}
      this.links[slot] = (up ? 'linked' : 'asleep') + ' ' + wpid.toString(16).padStart(4, '0')
      // a mouse waking up, or switching to this receiver: look for it now
      if (up && !(known.get(this) || new Map()).has(slot) && T.onLink) T.onLink()
    }

    // Receivers stay quiet about devices unless asked. Turn on their link
    // notices, then ask once for a notice per paired device, so a mouse that
    // is asleep during the scan still shows up the moment it moves.
    async wakeNotices() {
      if (this.noticed) return
      this.noticed = true
      const short = (b) => this.hid.sendReport(0x10, new Uint8Array(b)).catch(() => {})
      await short([0xff, 0x80, 0x00, 0x00, 0x09, 0x00])
      await short([0xff, 0x80, 0x02, 0x02, 0x00, 0x00])
    }

    // queued: one request at a time, the normal path
    // one queue per device on the receiver, so several devices load side by side
    request(dev, feat, fn, params, opts) {
      const run = () => this.send(dev, feat, fn, params || [], opts || {})
      const tails = this.tails || (this.tails = new Map())
      const next = (tails.get(dev) || Promise.resolve()).then(run, run)
      tails.set(dev, next.catch(() => {}))
      return next
    }

    // unqueued: used to probe every slot at once
    send(dev, feat, fn, params, opts) {
      const fnsw = ((fn & 0x0f) << 4) | SW
      const body = new Uint8Array(19)
      body[0] = dev
      body[1] = feat
      body[2] = fnsw
      body.set(params.slice(0, 16), 3)
      // some receivers only take the short form for a device that is not linked yet
      const id = opts.short ? 0x10 : LONG
      const out = opts.short ? body.slice(0, 6) : body

      if (opts.noReply) return this.hid.sendReport(id, out).then(() => null)

      const key = dev + ':' + feat + ':' + fnsw
      return new Promise((resolve, reject) => {
        const finish = (err, data) => {
          clearTimeout(timer)
          this.waiting.delete(key)
          err ? reject(err) : resolve(data)
        }
        const timer = setTimeout(() => finish(new Error('timeout')), opts.timeout || 1500)
        this.waiting.set(key, finish)
        this.hid.sendReport(id, out).catch(finish)
      })
    }
  }

  // feature ids we know how to drive
  const F = {
    NAME: 0x0005,
    BATT_LEVEL: 0x1000,
    BATT_VOLT: 0x1001,
    BATT_UNIFIED: 0x1004,
    HOST: 0x1814,
    HOSTS_INFO: 0x1815,
    BACKLIGHT: 0x1982,
    BUTTONS: 0x1b04,
    HAPTIC: 0x19b0,
    HITS: 0x1b0c, // analog buttons: actuation, rapid trigger, haptics (PRO X2 SUPERSTRIKE)
    ADC: 0x1f20,
    SMARTSHIFT: 0x2110,
    SMARTSHIFT2: 0x2111,
    HIRES_WHEEL: 0x2121,
    THUMBWHEEL: 0x2150,
    DPI: 0x2201,
    DPI_EXT: 0x2202,
    POINTER_SPEED: 0x2205,
    FN_SWAP_OLD: 0x40a0,
    FN_SWAP: 0x40a2,
    FN_SWAP_HOST: 0x40a3,
    CROWN: 0x4600,
    RATE: 0x8060,
    RATE_EXT: 0x8061,
    ONBOARD: 0x8100,
    SIDETONE: 0x8300,
    EQ: 0x8310,
  }

  class Device {
    constructor(channel, slot) {
      this.ch = channel
      this.slot = slot
      this.idx = {} // feature id -> index on this device
      this.name = ''
      this.kind = 'other'
      this.battery = null
      this.settings = []
      this.misses = 0
      this.keys = [] // buttons and special keys, when the device lists them
    }

    // 'up' when a HID++ 2.0 device answers, otherwise why not
    async ping(timeout, short) {
      try {
        const r = await this.ch.send(this.slot, 0x00, 1, [0, 0, 0x5a], { timeout, short })
        return r[0] >= 2 ? 'up' : 'old protocol'
      } catch (e) {
        if (e instanceof HidppError) {
          if (!e.old) return 'up'
          // unknown device: try once more in the short form before calling the slot empty
          if (e.code === 8 && !short && this.slot !== 0xff) return this.ping(timeout, true)
          return 'empty (0x' + e.code.toString(16) + ')'
        }
        return e.message
      }
    }

    has(id) {
      return !!this.idx[id]
    }

    call(id, fn, params, opts) {
      const i = this.idx[id]
      if (!i) return Promise.reject(new Error('feature missing'))
      return this.ch.request(this.slot, i, fn, params, opts)
    }

    // first what is needed to list the device (its features, name, battery), quickly;
    // settings and keys follow on their own in `ready`, so a slow link never holds up the list.
    // what the device said last time is kept, so a known device needs two checks instead of forty
    async load() {
      const ck = 'feat:' + (this.ch.hid.productId || 0).toString(16) + ':' + this.slot
      const was = T.store && T.store.get(ck, null)
      let at = 0, count = 0
      try {
        at = (await this.ch.request(this.slot, 0x00, 0, [0x00, 0x01]))[0]
        count = at ? (await this.ch.request(this.slot, at, 0))[0] : 0
      } catch (e) {}
      let same = !!(was && count && was.count === count && was.at === at && was.name)
      if (same && was.idx[F.NAME]) {
        // one more check that it is the same device on this slot: where its name feature sits
        try { same = (await this.ch.request(this.slot, 0x00, 0, [F.NAME >> 8, F.NAME & 0xff]))[0] === was.idx[F.NAME] } catch (e) { same = false }
      }
      if (same) {
        this.idx = Object.assign({}, was.idx)
        this.features = was.features.slice()
        this.name = was.name
        this.kind = was.kind
      } else {
        this.features = []
        if (count) {
          const known = new Set(Object.values(F))
          for (let i = 1; i <= count; i++) {
            const r = await this.ch.request(this.slot, at, 1, [i])
            const id = (r[0] << 8) | r[1]
            this.features.push(id.toString(16).padStart(4, '0'))
            if (known.has(id)) this.idx[id] = i
          }
        } else {
          // no feature list on this one: ask for each known feature by id
          for (const id of Object.values(F)) {
            const r = await this.ch.request(this.slot, 0x00, 0, [id >> 8, id & 0xff])
            if (r[0]) this.idx[id] = r[0]
          }
        }
        await this.readName()
        if (count && T.store) T.store.set(ck, { at, count, idx: this.idx, features: this.features, name: this.name, kind: this.kind })
      }
      await this.readBattery()
      this.loading = true
      this.ready = (async () => {
        try {
          this.settings = await T.buildSettings(this)
          if (T.loadKeys) await T.loadKeys(this)
        } finally {
          this.loading = false
        }
      })()
      this.ready.catch(() => {})
    }

    async readName() {
      if (this.has(F.NAME)) {
        const len = (await this.call(F.NAME, 0))[0]
        let s = ''
        while (s.length < len) {
          const part = await this.call(F.NAME, 1, [s.length])
          for (let i = 0; i < part.length && s.length < len; i++) s += String.fromCharCode(part[i])
        }
        this.name = s.trim()
        const type = (await this.call(F.NAME, 2))[0]
        this.kind = { 0: 'keyboard', 2: 'keyboard', 3: 'mouse', 4: 'mouse', 5: 'mouse', 8: 'headset' }[type] || 'other'
      }
      if (this.kind === 'other') {
        if (this.has(F.SIDETONE)) this.kind = 'headset'
        else if (this.has(F.DPI) || this.has(F.DPI_EXT)) this.kind = 'mouse'
        else if (this.has(F.BACKLIGHT) || this.has(F.FN_SWAP) || this.has(F.FN_SWAP_HOST)) this.kind = 'keyboard'
      }
      if (!this.name) this.name = this.ch.hid.productName || 'Logitech device'
    }

    async readBattery() {
      try {
        if (this.has(F.BATT_UNIFIED)) {
          const r = await this.call(F.BATT_UNIFIED, 1)
          const rough = { 8: 90, 4: 50, 2: 20, 1: 5 }[r[1]] || 0
          this.battery = { pct: r[0] || rough, charging: r[2] === 1 || r[2] === 2 || r[2] === 4, full: r[2] === 3 }
        } else if (this.has(F.BATT_LEVEL)) {
          const r = await this.call(F.BATT_LEVEL, 0)
          this.battery = { pct: r[0], charging: r[2] === 1 || r[2] === 2 || r[2] === 4, full: r[2] === 3 }
        } else if (this.has(F.BATT_VOLT)) {
          const r = await this.call(F.BATT_VOLT, 0)
          this.battery = { pct: voltsToPct((r[0] << 8) | r[1]), charging: !!(r[2] & 0x80), full: false }
        } else if (this.has(F.ADC)) {
          const r = await this.call(F.ADC, 0)
          this.battery = { pct: voltsToPct((r[0] << 8) | r[1]), charging: (r[2] & 0x03) === 0x03, full: false }
        }
      } catch (e) {
        // leave the last known value
      }
    }

    get key() {
      return this.kind + ':' + this.name
    }
  }

  // li-ion discharge curve, mV -> %
  const CURVE = [[4186, 100], [4067, 90], [3989, 80], [3922, 70], [3859, 60], [3811, 50], [3778, 40], [3751, 30], [3717, 20], [3671, 10], [3646, 5], [3579, 2], [3500, 0]]
  function voltsToPct(mv) {
    if (mv >= CURVE[0][0]) return 100
    for (let i = 1; i < CURVE.length; i++) {
      const [v1, p1] = CURVE[i - 1]
      const [v2, p2] = CURVE[i]
      if (mv >= v2) return Math.round(p2 + ((mv - v2) / (v1 - v2)) * (p1 - p2))
    }
    return 0
  }

  // an interface speaks HID++ if it takes the 20-byte report 0x11
  function reports(cols, dir) {
    let ids = []
    for (const c of cols || []) {
      ids = ids.concat((c[dir] || []).map((r) => r.reportId), reports(c.children, dir))
    }
    return ids
  }
  function isHidpp(hid) {
    return hid.vendorId === 0x046d && reports(hid.collections, 'outputReports').includes(LONG)
  }

  // G PRO headsets that take sidetone at a fixed position even when they do
  // not answer discovery (wired PRO X sound card and relatives)
  const HEADSET_PIDS = [0x0aa7, 0x0aaa, 0x0aba, 0x0afb, 0x0afc]

  function quirkHeadset(ch) {
    const dev = new Device(ch, 0xff)
    dev.name = (ch.hid.productName || 'PRO X').replace(/^Logitech\s+/i, '').replace(/\s*Gaming Headset$/i, '') || 'PRO X'
    dev.kind = 'headset'
    dev.settings = [{
      id: 'sidetone', group: 'Audio', label: 'Sidetone', type: 'range', min: 0, max: 100, step: 1,
      note: 'Your own voice in the headset',
      value: 0, unread: true, format: (v) => v + '%',
      write: (v) => ch.request(0xff, 0x05, 1, [v], { noReply: true }),
    }]
    return dev
  }

  const known = new Map() // channel -> Map(slot -> Device)
  // Unifying, Nano, LIGHTSPEED and Bolt receivers
  const RECEIVERS = [0xc52b, 0xc52f, 0xc531, 0xc532, 0xc534, 0xc539, 0xc53a, 0xc53d, 0xc53f, 0xc541, 0xc545, 0xc547, 0xc548, 0xc54d]
  const SLOTS = [0xff, 1, 2, 3, 4, 5, 6]
  const MISSES = 3 // failed checks in a row before a device counts as asleep

  // Finds every device that answers right now. Loaded devices are reused, and
  // one slow answer does not drop a device: it has to miss several checks.
  // strict: a manual scan lists only what answers this very moment
  T.scan = async function (hids, strict) {
    const found = []
    const report = []
    const logi = hids.filter((h) => h.vendorId === 0x046d)

    await Promise.all(
      logi.map(async (hid) => {
        const line = {
          name: hid.productName, pid: hid.productId,
          usages: (hid.collections || []).map((c) => c.usagePage.toString(16) + ':' + c.usage.toString(16)),
          out: reports(hid.collections, 'outputReports'), in: reports(hid.collections, 'inputReports'),
          slots: {},
        }
        report.push(line)
        if (!isHidpp(hid)) return

        const ch = Channel.for(hid)
        try {
          await ch.open()
        } catch (e) {
          line.error = 'could not open: ' + e.message
          return
        }
        // listen on the other interfaces of the same physical device as well
        for (const other of logi) {
          if (other === hid || other.productId !== hid.productId) continue
          if (!reports(other.collections, 'inputReports').some((id) => id === 0x10 || id === LONG)) continue
          try {
            if (!other.opened) await other.open()
            ch.listen(other)
          } catch (e) {}
        }

        if (!known.has(ch)) known.set(ch, new Map())
        const slots = known.get(ch)
        if (RECEIVERS.includes(hid.productId)) await ch.wakeNotices()

        const states = await Promise.all(SLOTS.map((slot) => (slots.get(slot) || new Device(ch, slot)).ping(1000)))
        // a device plugged in directly answers as itself; whatever it says for
        // the other slots is not another device
        const direct = states[0] === 'up'
        // loading is the slow part, so every slot that answered loads at the same time
        await Promise.all(SLOTS.map(async (slot, i) => {
          const state = direct && i > 0 ? 'not a receiver' : states[i]
          line.slots[slot] = state
          let dev = slots.get(slot)

          if (dev && dev.fixed) {
            found.push(dev) // added by product id, there for as long as it is plugged in
            return
          }
          if (state !== 'up') {
            if (!dev) return
            if (++dev.misses >= (strict ? 1 : MISSES)) slots.delete(slot)
            else found.push(dev)
            return
          }
          try {
            if (dev) await dev.readBattery()
            else {
              dev = new Device(ch, slot)
              await dev.load()
              slots.set(slot, dev)
            }
            dev.misses = 0
            found.push(dev)
          } catch (e) {
            line.slots[slot] = 'answered, then failed: ' + e.message
          }
        }))

        if (ch.links) line.links = Object.assign({}, ch.links)
        if (!slots.size && HEADSET_PIDS.includes(hid.productId)) {
          const dev = quirkHeadset(ch)
          dev.fixed = true
          slots.set(0xff, dev)
          found.push(dev)
        }
      })
    )
    T.lastReport = report
    return found
  }

  T.findDevice = (key) => {
    for (const slots of known.values()) for (const d of slots.values()) if (d.key === key) return d
    return null
  }
  T.deviceAt = (ch, slot) => (known.get(ch) || new Map()).get(slot)
  T.F = F
  T.HidppError = HidppError
})()
