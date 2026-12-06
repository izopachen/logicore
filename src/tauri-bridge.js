// Under Tauri the page keeps talking to the same doors as under Electron:
// window.tether for the shell, and navigator.hid for the devices, both answered by the Rust side.
// Loaded first; does nothing anywhere else.
(function () {
  const tauri = window.__TAURI__
  if (!tauri) return
  const { invoke, Channel } = tauri.core
  const listen = tauri.event.listen
  const mac = /Mac/i.test(navigator.platform)
  const ring = location.pathname.endsWith('ring.html')

  // ---------- the shell ----------

  let lookSoon = null
  const look = () => { clearTimeout(lookSoon); lookSoon = setTimeout(() => window.lookForNew && window.lookForNew(), 150) }
  const flowFns = []
  window.tether = {
    sendKeys: (combo) => invoke('keys', { combo: String(combo) }),
    typeText: (text) => invoke('type_text', { text: String(text) }),
    showRing: (cfg) => invoke('ring', { cfg }),
    pickRing: (slot) => invoke('ring_pick', { slot }),
    report: (text) => invoke('report', { text: String(text) }),
    look,
    flowConfig: (cfg) => invoke('flow_config', { cfg }),
    flowDevices: (list) => invoke('flow_devices', { list }),
    flowAsk: () => invoke('flow_ask'),
    flowShowCode: () => invoke('flow_show_code'),
    flowJoin: (id, code) => invoke('flow_join', { id: String(id), code: String(code) }),
    flowUnpair: (id) => invoke('flow_unpair', { id: String(id) }),
    onFlow: (fn) => flowFns.push(fn),
    // the spare keys PRO mouse buttons send for macros and the like
    proKeys: (list) => invoke('pro_keys', { list }),
    // new versions from GitHub Releases; the page asks first, then this downloads, installs and restarts
    update: {
      version: () => tauri.app.getVersion(),
      check: async () => {
        const u = await tauri.updater.check()
        if (!u) return null
        return {
          version: u.version,
          install: async (onProgress) => {
            let total = 0
            let got = 0
            await u.downloadAndInstall((e) => {
              if (e.event === 'Started') total = e.data.contentLength || 0
              else if (e.event === 'Progress') got += e.data.chunkLength
              onProgress(total ? Math.min(1, got / total) : null)
            })
            await tauri.process.relaunch()
          },
        }
      },
    },
  }
  if (!ring) {
    listen('pro-key', (e) => window.T && window.T.onProKey && window.T.onProKey(e.payload))
    listen('flow', (e) => flowFns.forEach((fn) => fn(e.payload.ch, e.payload.data)))
    // devices that arrive from the other computer are looked for straight away
    listen('flow-arrived', () => [500, 1500, 3500].forEach((ms) => setTimeout(look, ms)))
  }

  // ---------- the devices, shaped as WebHID shapes them ----------

  class Device extends EventTarget {
    constructor(info) {
      super()
      this.id = info.id
      this.vendorId = info.vendorId
      this.productId = info.productId
      this.productName = info.productName
      this.collections = info.collections
      this.opened = false
    }
    async open() {
      if (this.opened) return
      const ch = new Channel()
      ch.onmessage = (bytes) => {
        const all = Uint8Array.from(bytes)
        const ev = new Event('inputreport')
        ev.device = this
        ev.reportId = all[0]
        ev.data = new DataView(all.buffer, 1)
        this.dispatchEvent(ev)
      }
      await invoke('hid_open', { id: this.id, onReport: ch })
      this.opened = true
    }
    async close() {
      this.opened = false
      await invoke('hid_close', { id: this.id })
    }
    async sendReport(reportId, data) {
      const body = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength != null ? data.byteLength : data.length)
      await invoke('hid_write', { id: this.id, data: [reportId, ...body] })
    }
  }

  // the same object for the same interface every time, as the page keeps them in maps
  const known = new Map()
  const hid = new EventTarget()
  hid.getDevices = async () => {
    const list = await invoke('hid_list')
    return list.map((info) => {
      let d = known.get(info.id)
      if (!d) known.set(info.id, (d = new Device(info)))
      else d.collections = info.collections
      return d
    })
  }
  // everything from Logitech is already there; nothing to ask for
  hid.requestDevice = async () => []
  if (!ring) {
    listen('hid-connect', async (e) => {
      const list = await hid.getDevices()
      const ev = new Event('connect'); ev.device = list.find((d) => d.id === e.payload); hid.dispatchEvent(ev)
    })
    listen('hid-disconnect', (e) => {
      const d = known.get(e.payload)
      if (d) d.opened = false
      known.delete(e.payload)
      const ev = new Event('disconnect'); ev.device = d; hid.dispatchEvent(ev)
    })
  }
  Object.defineProperty(navigator, 'hid', { value: hid, configurable: true })

  if (ring) return

  // ---------- settings from the Electron build, once ----------

  try {
    const have = Object.keys(localStorage).some((k) => k.startsWith('tether.') && !k.startsWith('tether.demo.'))
    if (!have && !localStorage.getItem('logicore.imported')) {
      localStorage.setItem('logicore.imported', '1')
      invoke('legacy_settings').then((map) => {
        const keys = Object.keys(map || {})
        if (!keys.length) return
        for (const k of keys) localStorage.setItem(k, map[k])
        location.reload()
      })
    }
  } catch (e) {}

  // ---------- the window ----------

  addEventListener('DOMContentLoaded', () => {
    document.body.classList.add(mac ? 'mac' : 'tauri-win')
    // the header moves the window, as it did under Electron
    for (const el of document.querySelectorAll('.top, .top .brand')) el.setAttribute('data-tauri-drag-region', '')
    if (!mac) {
      // Windows: the page draws the window buttons, where Electron put the system's own
      const win = tauri.window.getCurrentWindow()
      const bar = document.createElement('div')
      bar.className = 'wc'
      const glyph = {
        min: '<svg viewBox="0 0 10 10"><path d="M0 5h10"/></svg>',
        max: '<svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9"/></svg>',
        close: '<svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10"/></svg>',
      }
      for (const [k, fn] of [['min', () => win.minimize()], ['max', () => win.toggleMaximize()], ['close', () => win.close()]]) {
        const b = document.createElement('button')
        b.className = 'wc-' + k
        b.innerHTML = glyph[k]
        b.onclick = fn
        bar.append(b)
      }
      document.body.append(bar)
      const css = document.createElement('style')
      css.textContent = '.wc{position:fixed;top:0;right:0;height:64px;display:flex;z-index:50}' +
        '.wc button{width:46px;height:64px;border:0;background:none;display:grid;place-items:center;color:#fff;cursor:default}' +
        '.wc svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1}' +
        '.wc button:hover{background:rgba(255,255,255,.08)}.wc .wc-close:hover{background:#c42b1c}'
      document.head.append(css)
    }
  })

  addEventListener('load', () => {
    requestAnimationFrame(() => invoke('ready'))
    // the first scan the moment the page is up, then now and then, as the Electron shell did
    setTimeout(() => window.lookForNew && window.lookForNew(), 0)
    setInterval(() => window.lookForNew && window.lookForNew(), 10000)
  })
})()
