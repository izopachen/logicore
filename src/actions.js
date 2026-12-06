// What buttons and keys do. A button is either left alone, remapped inside the
// device, or diverted to this app, which then runs an action when it is pressed.
(function () {
  const T = window.T
  const F = T.F
  const store = T.store

  // talks to the desktop shell; in a plain browser these simply do nothing
  const shell = window.tether || {
    sendKeys() {},
    typeText() {},
    // no desktop shell: show the ring inside the page so it can at least be seen
    showRing(cfg) {
      const veil = document.createElement('div')
      veil.className = 'ring-veil'
      const disc = document.createElement('div')
      disc.className = 'ring ' + cfg.size
      T.drawRing(disc, cfg.slots, () => veil.remove())
      veil.append(disc)
      veil.onclick = () => veil.remove()
      document.body.append(veil)
    },
  }

  T.SHORTCUTS = [
    ['Copy', 'Ctrl+C', 'copy'], ['Cut', 'Ctrl+X', 'cut'], ['Paste', 'Ctrl+V', 'paste'],
    ['Undo', 'Ctrl+Z', 'undo'], ['Redo', 'Ctrl+Y', 'redo'],
    ['Browser back', 'Alt+Left', 'left'], ['Browser forward', 'Alt+Right', 'right'],
    ['Play / pause', 'MediaPlayPause', 'play'], ['Next track', 'MediaNext', 'next'], ['Previous track', 'MediaPrev', 'prev'],
    ['Volume up', 'VolumeUp', 'volup'], ['Volume down', 'VolumeDown', 'voldown'], ['Mute', 'VolumeMute', 'mute'],
    ['Screenshot', 'Win+Shift+S', 'shot'], ['Task view', 'Win+Tab', 'tasks'], ['Show desktop', 'Win+D', 'desktop'],
    ['Lock PC', 'Win+L', 'lock'], ['Save', 'Ctrl+S', 'save'], ['Find', 'Ctrl+F', 'find'],
    ['New tab', 'Ctrl+T', 'plus'], ['Close tab', 'Ctrl+W', 'close'],
  ].map(([label, combo, icon]) => ({ label, combo, icon }))

  const DEFAULT_RING = ['Ctrl+X', 'Ctrl+C', 'Ctrl+V', 'Alt+Right', 'MediaPlayPause', 'Alt+Left', 'Ctrl+Z', 'Ctrl+Y']
  T.ring = {
    get() {
      const r = store.get('ring', {})
      const slots = (r.slots || DEFAULT_RING).map((combo) => {
        // a slot can hold a macro, written macro:<id>
        if (combo && combo.startsWith('macro:')) {
          const m = T.macros.get(combo.slice(6))
          return m ? { macro: m.id, label: m.name, icon: 'macro' } : null
        }
        const known = T.SHORTCUTS.find((s) => s.combo === combo)
        return combo ? { combo, label: known ? known.label : combo, icon: known ? known.icon : 'star' } : null
      })
      return { size: r.size || 'medium', slots }
    },
    set(size, combos) {
      store.set('ring', { size, slots: combos })
    },
  }

  // Logitech's own word for the 1 / 2 / 3 keys that move the keyboard between computers
  // Logitech names many keys for every system at once; here they go by what they do on Windows
  const SHORT = {
    0xe0: 'Task View', 0xe1: 'Action Center', 0xbf: 'Print Screen', 0xea: 'Context menu', 0xe7: 'Mute',
    0xd5: 'Task View', 0xd6: 'Menu', 0xfe: 'Show Desktop', 0xff: 'Switch app', 0x109: 'Switch app',
  }
  T.controlName = (cid) =>
    SHORT[cid] || ((T.controls || {})[cid] || 'Control ' + cid.toString(16).toUpperCase()).replace(/^Host Switch Channel (\d)/, 'Easy-Switch $1')

  const u16 = (r, i) => (r[i] << 8) | r[i + 1]
  const s16 = (r, i) => (u16(r, i) << 16) >> 16

  T.loadKeys = async function (dev) {
    dev.keys = []
    if (!dev.has(F.BUTTONS)) {
      // PRO mice keep their buttons in the onboard profile instead
      if (dev.has(F.ONBOARD) && T.onboard) {
        try {
          dev.keys = await T.onboard.keys(dev)
        } catch (e) {
          dev.keysNote = 'Buttons: ' + e.message
        }
      }
      return
    }
    const count = (await dev.call(F.BUTTONS, 0))[0]
    for (let i = 0; i < count; i++) {
      const r = await dev.call(F.BUTTONS, 1, [i])
      const cid = u16(r, 0)
      // the two main buttons stay as they are, losing left click locks you out
      if (cid === 0x50 || cid === 0x51) continue
      dev.keys.push({
        cid, name: T.controlName(cid), group: r[6], gmask: r[7],
        divertable: !!(r[4] & 0x20), rawXY: !!(r[8] & 0x01), mouse: !!(r[4] & 0x01),
      })
    }
    // only what can actually be changed is worth listing
    dev.keys = dev.keys.filter((k) => k.divertable || T.remapTargets(dev, k).length)
  }

  // a short trail of what was sent and what came back, for the diagnostics report
  T.log = []
  const note = (line) => {
    T.log.push(new Date().toTimeString().slice(0, 8) + '  ' + line)
    if (T.log.length > 60) T.log.shift()
    if (T.writeReport) T.writeReport()
  }
  const hex = (n) => '0x' + n.toString(16).padStart(4, '0')

  // what the device itself says a button is doing right now
  T.readBind = async function (dev, key) {
    if (key.pro) return null
    const r = await dev.call(F.BUTTONS, 2, [key.cid >> 8, key.cid & 0xff])
    key.now = { flags: r[2], remap: u16(r, 3) }
    return key.now
  }

  T.remapTargets = (dev, key) =>
    key.gmask ? dev.keys.filter((t) => t.cid !== key.cid && t.group && key.gmask & (1 << (t.group - 1))) : []

  // ---------- bindings ----------

  const binds = (dev) => (store.get('binds', {})[dev.key] || {})
  T.bindFor = (dev, cid) => binds(dev)[cid] || { type: 'default' }

  function write(dev, key, bind) {
    const c = [key.cid >> 8, key.cid & 0xff]
    // flag byte: divert 01 (valid 02), raw movement 10 (valid 20)
    if (bind.type === 'default') return dev.call(F.BUTTONS, 3, c.concat([0x22], c))
    if (bind.type === 'remap') return dev.call(F.BUTTONS, 3, c.concat([0x22, bind.to >> 8, bind.to & 0xff]))
    return dev.call(F.BUTTONS, 3, c.concat([bind.type === 'gestures' ? 0x33 : 0x23], c))
  }

  T.setBind = async function (dev, key, bind) {
    if (key.pro) {
      await T.onboard.setBind(dev, key, bind)
      note(dev.name + ': ' + key.name + (key.shift ? ' (G-SHIFT)' : '') + ' written to onboard profile as ' + JSON.stringify(bind))
    } else await write(dev, key, bind)
    if (!key.pro) try {
      const now = await T.readBind(dev, key)
      note(dev.name + ': ' + key.name + ' set to ' + JSON.stringify(bind) + ', device reports flags ' + now.flags.toString(2).padStart(8, '0') + ' remap ' + hex(now.remap))
    } catch (e) {
      note(dev.name + ': ' + key.name + ' set, read back failed: ' + e.message)
    }
    const all = store.get('binds', {})
    all[dev.key] = all[dev.key] || {}
    if (bind.type === 'default') delete all[dev.key][key.cid]
    else all[dev.key][key.cid] = bind
    store.set('binds', all)
  }

  // diversions do not survive a power cycle, so they go back on every connect
  T.applyBinds = async function (dev) {
    const mine = binds(dev)
    for (const key of dev.keys) {
      if (!mine[key.cid] || key.pro) continue // the mouse keeps those itself
      try {
        await write(dev, key, mine[key.cid])
      } catch (e) {
        console.warn('bind', dev.name, key.name, e.message)
      }
    }
  }

  // dropdown choices for one key, and the way back from a choice to a binding
  T.bindChoices = function (dev, key, inner) {
    const out = [{ v: 'default', label: dev.kind === 'keyboard' ? 'Native function' : 'Default' }]
    if (key.pro && !inner) {
      // what the mouse can do by itself, with this app closed
      for (const [mask, label] of Object.entries(T.onboard.MOUSE)) if (+mask > 2) out.push({ v: 'mouse:' + mask, label })
      for (const [fn, label] of T.onboard.FUNCS) if (fn !== 0x0b || !key.shift) out.push({ v: 'func:' + fn, label })
      out.push({ v: 'none', label: 'Nothing' })
    }
    if (!inner) for (const t of T.remapTargets(dev, key)) out.push({ v: 'remap:' + t.cid, label: t.name })
    if (key.divertable || inner) {
      if (dev.settings.some((s) => s.id === 'dpi')) out.push({ v: 'dpi-cycle', label: 'Cycle DPI presets' })
      if (dev.settings.some((s) => s.id === 'wheelmode')) out.push({ v: 'wheel-mode', label: 'Switch wheel mode' })
      out.push({ v: 'ring', label: 'Actions Ring' })
      if (!inner && key.rawXY && !key.pro) out.push({ v: 'gestures', label: 'Gestures' })
      for (const s of T.SHORTCUTS) out.push({ v: 'keys:' + s.combo, label: s.label })
      out.push({ v: 'custom', label: 'Custom shortcut' })
      for (const m of T.macros.all()) out.push({ v: 'macro:' + m.id, label: 'Macro: ' + m.name })
      out.push({ v: 'macro-new', label: 'New macro' })
    }
    return out
  }
  T.bindValue = (b) =>
    !b || b.type === 'default' ? 'default' : b.type === 'mouse' ? 'mouse:' + b.mask : b.type === 'func' ? 'func:' + b.fn : b.type === 'remap' ? 'remap:' + b.to : b.type === 'macro' ? 'macro:' + b.id : b.type === 'keys' ? (T.SHORTCUTS.some((s) => s.combo === b.combo) ? 'keys:' + b.combo : 'custom') : b.type
  T.bindFrom = (v, old) => {
    if (v.startsWith('remap:')) return { type: 'remap', to: +v.slice(6) }
    if (v.startsWith('mouse:')) return { type: 'mouse', mask: +v.slice(6) }
    if (v.startsWith('func:')) return { type: 'func', fn: +v.slice(5) }
    if (v.startsWith('keys:')) return { type: 'keys', combo: v.slice(5) }
    if (v.startsWith('macro:')) return { type: 'macro', id: v.slice(6) }
    if (v === 'macro-new') return { type: 'macro', id: T.macros.make().id }
    if (v === 'custom') return { type: 'keys', combo: (old && old.type === 'keys' && old.combo) || '' }
    if (v === 'gestures') return old && old.type === 'gestures' ? old : { type: 'gestures' }
    return { type: v }
  }

  // ---------- macros ----------
  // A macro is a list of steps: a shortcut, text typed as itself, or a pause. It lives in one
  // library, so the same macro can sit on several buttons, a gesture and a ring slot.

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const running = new Map() // id -> { stop }
  T.macros = {
    all: () => store.get('macros', []),
    get: (id) => T.macros.all().find((m) => m.id === id),
    save(m) {
      const list = T.macros.all().filter((x) => x.id !== m.id)
      const at = T.macros.all().findIndex((x) => x.id === m.id)
      list.splice(at < 0 ? list.length : at, 0, m)
      store.set('macros', list)
    },
    remove(id) {
      store.set('macros', T.macros.all().filter((m) => m.id !== id))
    },
    make() {
      const n = T.macros.all().length + 1
      const m = { id: 'm' + Date.now().toString(36), name: 'Macro ' + n, steps: [], repeat: 1 }
      T.macros.save(m)
      return m
    },
    running: (id) => running.has(id),
    // pressing the button again while it runs stops it, which is how 'until pressed again' ends
    async run(id) {
      const m = T.macros.get(id)
      if (!m || !m.steps.length) return
      if (running.has(id)) {
        running.get(id).stop = true
        return
      }
      const st = { stop: false }
      running.set(id, st)
      if (T.onMacro) T.onMacro()
      try {
        const times = m.repeat === 'toggle' ? Infinity : Math.max(1, +m.repeat || 1)
        for (let n = 0; n < times && !st.stop; n++) {
          for (const step of m.steps) {
            if (st.stop) break
            if (step.t === 'keys' && step.combo) await shell.sendKeys(step.combo)
            else if (step.t === 'text' && step.text) await shell.typeText(step.text)
            else if (step.t === 'wait') {
              // long pauses in short slices, so a stop lands quickly
              let left = Math.min(60000, Math.max(0, +step.ms || 0))
              while (left > 0 && !st.stop) {
                await sleep(Math.min(left, 100))
                left -= 100
              }
            }
            // a little room between steps, so the app on the other end keeps up
            await sleep(30)
          }
        }
      } finally {
        running.delete(id)
        if (T.onMacro) T.onMacro()
      }
    },
  }
  // a macro picked from the Actions Ring comes back here to run
  if (window.__TAURI__) window.__TAURI__.event.listen('ring-macro', (e) => T.macros.run(e.payload))

  // ---------- running actions ----------

  T.dpiPresets = (dev) => store.get('dpi', {})[dev.key] || []

  async function nudge(dev, id, pick) {
    const s = dev.settings.find((x) => x.id === id)
    if (!s) return
    const v = pick(s)
    if (v == null || v === s.value) return
    await s.write(v)
    s.value = v
    if (T.onChanged) T.onChanged(dev)
  }

  T.run = async function (dev, a) {
    if (!a) return
    if (a.type === 'keys' && a.combo) shell.sendKeys(a.combo)
    else if (a.type === 'macro') await T.macros.run(a.id)
    else if (a.type === 'ring') shell.showRing(T.ring.get())
    else if (a.type === 'dpi-cycle') {
      await nudge(dev, 'dpi', (s) => {
        const list = T.dpiPresets(dev)
        return list.length ? list[(list.indexOf(s.value) + 1) % list.length] : null
      })
    } else if (a.type === 'wheel-mode') await nudge(dev, 'wheelmode', (s) => (s.value === 2 ? 1 : 2))
  }

  // a PRO mouse button pressed one of the spare keys: run what is set on it
  T.onProKey = function (combo) {
    const who = T.onboard && T.onboard.owner(combo)
    if (!who) return
    const dev = T.findDevice && T.findDevice(who.devKey)
    if (dev) T.run(dev, T.bindFor(dev, who.cid)).catch(() => {})
  }

  // ---------- what the device tells us ----------

  const MOVE = 60 // how far the mouse has to travel for a gesture to count as a direction

  T.onEvent = function (ch, d) {
    const dev = T.deviceAt(ch, d[0])
    if (!dev || !dev.idx[F.BUTTONS] || d[1] !== dev.idx[F.BUTTONS]) return
    const event = d[2] >> 4
    if (event === 0) note(dev.name + ': diverted buttons held ' + ([3, 5, 7, 9].map((i) => u16(d, i)).filter(Boolean).map(hex).join(' ') || 'none'))

    if (event === 0) {
      // the full list of diverted buttons held right now
      const now = new Set()
      for (let i = 3; i < 11; i += 2) if (u16(d, i)) now.add(u16(d, i))
      const before = dev.held || new Set()
      dev.held = now
      for (const cid of now) {
        if (before.has(cid)) continue
        const b = T.bindFor(dev, cid)
        if (b.type === 'gestures') dev.gesture = { cid, x: 0, y: 0 }
        else T.run(dev, b).catch(() => {})
      }
      const g = dev.gesture
      if (g && !now.has(g.cid)) {
        dev.gesture = null
        const ax = Math.abs(g.x)
        const ay = Math.abs(g.y)
        const dir = Math.max(ax, ay) < MOVE ? 'click' : ax > ay ? (g.x > 0 ? 'right' : 'left') : g.y > 0 ? 'down' : 'up'
        T.run(dev, T.bindFor(dev, g.cid)[dir]).catch(() => {})
      }
    } else if (event === 1 && dev.gesture) {
      dev.gesture.x += s16(d, 3)
      dev.gesture.y += s16(d, 5)
    }
  }
})()
