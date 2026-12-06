(function () {
  const T = window.T
  const query = new URLSearchParams(location.search)
  const demo = T.demo

  const $view = document.getElementById('view')
  const $dock = document.getElementById('dock')
  const $back = document.getElementById('back')

  let live = [] // devices answering right now
  let cameras = []
  let audioOnly = [] // headsets we can only see as sound devices
  let current = query.get('at') || 'home' // home | devices | profiles | settings | dev:<key> | cam:<id>
  let cameFrom = 'home'
  let busy = false
  let dragging = false
  let demoHids = null
  let shown = ''
  const tabAt = {} // which tab each device page was left on
  let homeAt = +query.get('reel') || 0 // first product in view on the home reel
  let reelFor = ''

  function el(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  // ---------- saved values (light, per machine) ----------

  const store = T.store

  function remember(scope, id, value) {
    const all = store.get('saved', {})
    ;(all[scope] = all[scope] || {})[id] = value
    store.set('saved', all)
  }

  const keeps = (s) => !s.volatile && s.type !== 'action'

  // put back what was last set here, for devices that forget on power-off
  async function restore(dev) {
    await T.applyBinds(dev)
    const mine = store.get('saved', {})[dev.key]
    if (!mine) return
    for (const s of dev.settings) {
      if (!keeps(s) || !(s.id in mine)) continue
      if (s.unread) s.value = mine[s.id] // write-only control: show what we last sent
      if (!store.get('reapply', true) || mine[s.id] === s.value) continue
      try {
        await s.write(mine[s.id])
        s.value = mine[s.id]
      } catch (e) {
        console.warn('restore', dev.name, s.id, e.message)
      }
    }
  }

  // ---------- the list of devices ----------

  function via(dev) {
    if (dev.slot === 0xff) return dev.fixed ? 'USB' : 'Direct'
    return (dev.ch.hid.productName || 'Receiver').replace(/^Logi(tech)?\s+/i, '') + ' / ' + dev.slot
  }

  const ORDER = ['keyboard', 'mouse', 'headset', 'other']

  // only what is connected right now is listed
  function roster() {
    const rows = live.map((d) => ({
      key: d.key, id: 'dev:' + d.key, name: d.name, kind: d.kind, via: via(d),
      pct: d.battery ? d.battery.pct : null, dev: d, awake: true,
    }))
    for (const name of audioOnly) {
      rows.push({ key: 'headset:' + name, id: 'dev:headset:' + name, name, kind: 'headset', via: 'USB audio', pct: null, audio: true, awake: true })
    }
    rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name))
    for (const c of cameras) rows.push({ key: c.id, id: 'cam:' + c.id, name: c.name, kind: 'camera', via: 'USB', pct: null, awake: true, cam: c })
    return rows
  }

  // ---------- scanning ----------

  async function hidList(ask) {
    if (demo) return (demoHids = demoHids || T.demoHids())
    if (!navigator.hid) return []
    if (ask) {
      // main process hands over one Logitech interface per request until none are left
      for (let i = 0; i < 24; i++) {
        try {
          const got = await navigator.hid.requestDevice({ filters: [{ vendorId: 0x046d }] })
          if (!got.length) break
        } catch (e) {
          break
        }
      }
    }
    return navigator.hid.getDevices()
  }

  // ask: request access to interfaces not handed over yet; strict: list only what answers this moment
  let askAfter = false // a look for new devices came in while a scan was running
  async function refresh(ask, strict = ask) {
    if (busy) { if (ask) askAfter = true; return }
    busy = true
    document.body.classList.add('scanning')
    try {
      const had = new Set(live)
      const found = await T.scan(await hidList(ask), strict)
      live = found
      // new devices are on screen straight away; their settings and keys arrive a moment later
      for (const d of found) if (!had.has(d)) finish(d)
      if (!demo) {
        cameras = await T.camera.list()
        const names = await T.camera.headsets()
        audioOnly = names.filter(() => !live.some((d) => d.kind === 'headset'))
      } else if (T.demoCams) cameras = T.demoCams()
    } catch (e) {
      console.warn('scan failed', e)
    } finally {
      busy = false
      writeReport()
      flowTell()
      document.body.classList.remove('scanning')
      draw(false)
      if (askAfter && window.tether && window.tether.look) { askAfter = false; window.tether.look() }
    }
  }

  // the slower half of a new device: settings, keys, what you set before
  async function finish(d) {
    try { await d.ready } catch (e) {}
    await restore(d).catch(() => {})
    for (const k of d.keys) await T.readBind(d, k).catch(() => {})
    if (live.includes(d)) { writeReport(); draw(!current.startsWith('cam:')) }
  }

  // redraw only when what is on screen has actually changed
  function draw(force) {
    const all = roster()
    if (current.includes(':') && !all.some((r) => r.id === current)) current = 'home'
    // a live camera page is only rebuilt when its camera goes away: other
    // devices loading or a scan finishing would restart the picture
    if (current.startsWith('cam:') && !force && all.some((r) => r.id === current)) return updateStatus(all)
    const sig = current + '|' + all.map((r) => r.key + (r.awake ? 1 : 0) + (current.includes(':') ? '' : r.pct)).join(',')
    if (force || sig !== shown) {
      shown = sig
      render(all)
    } else if (!dragging) updateStatus(all)
  }

  // pages fade out, swap, and fade back in
  let arriving = false
  function go(id) {
    if (id === current) return
    if (id.includes(':') && !current.includes(':')) cameFrom = current
    current = id
    closeDrops()
    $view.classList.add('leaving')
    setTimeout(() => {
      arriving = true
      draw(true)
      arriving = false
    }, 150)
  }

  // ---------- chrome: top bar and dock ----------

  $back.append(T.icon('back'))
  $back.onclick = () => go(current.includes(':') ? cameFrom : 'home')
  // An open list is lifted out of the settings column and laid over the whole
  // window, so the column's own scrolling edge can never cut it off. It opens
  // upwards when there is more room above the field than below it.
  let openDrop = null
  function closeDrops() {
    if (!openDrop) return
    const { drop, menu } = openDrop
    openDrop = null
    drop.classList.remove('open')
    menu.classList.remove('open')
    setTimeout(() => {
      if (menu.classList.contains('open')) return
      menu.style.cssText = ''
      if (drop.isConnected) drop.append(menu)
      else menu.remove()
    }, 230)
  }
  function toggleDrop(drop, head, menu) {
    const was = openDrop && openDrop.drop === drop
    closeDrops()
    if (was) return
    const r = head.getBoundingClientRect()
    const gap = 6
    const below = innerHeight - r.bottom - gap - 12
    const above = r.top - gap - 12
    const want = Math.min(menu.scrollHeight + 2, 320)
    const up = below < Math.min(want, 180) && above > below
    menu.style.cssText = 'position:fixed;left:' + r.left + 'px;width:' + r.width + 'px;right:auto;max-height:' + Math.max(120, Math.min(320, up ? above : below)) + 'px;' +
      (up ? 'top:auto;bottom:' + (innerHeight - r.top + gap) + 'px;transform-origin:50% 100%' : 'top:' + (r.bottom + gap) + 'px')
    document.body.append(menu)
    menu.offsetHeight // settle the closed look first so opening still animates
    drop.classList.add('open')
    menu.classList.add('open')
    openDrop = { drop, menu }
    const on = menu.querySelector('.on')
    if (on) menu.scrollTop = Math.max(0, on.offsetTop - menu.clientHeight / 2)
  }
  document.addEventListener('click', closeDrops)
  addEventListener('resize', closeDrops)
  // scrolling the settings underneath would leave the list hanging in the air
  document.addEventListener('scroll', (e) => { if (openDrop && !openDrop.menu.contains(e.target)) closeDrops() }, true)

  const DOCK = [['home', 'Home'], ['devices', 'Devices'], ['profiles', 'Profiles'], ['flow', 'Flow'], ['settings', 'Settings']]

  function drawDock() {
    const inside = current.includes(':')
    const active = inside ? 'devices' : current
    $dock.textContent = ''
    $dock.className = 'dock' + (inside ? ' bare' : '')
    for (const [id, label] of DOCK) {
      const b = el('button', id === active ? 'on' : '')
      b.append(T.icon(id))
      if (!inside) b.append(el('span', null, label))
      b.title = label
      b.onclick = () => go(id)
      $dock.append(b)
    }
    document.body.dataset.view = inside ? 'device' : current
  }

  // ---------- controls ----------

  function fill(input) {
    const pct = ((input.value - input.min) / (input.max - input.min || 1)) * 100
    input.style.setProperty('--fill', pct + '%')
  }

  // a dropdown that is not tied to a device setting
  function makeDrop(options, value, onPick) {
    const drop = el('div', 'drop')
    const head = el('button', 'drop-head')
    head.append(el('span', null, (options.find((o) => o.v === value) || options[0]).label), T.icon('chevron'))
    const menu = el('div', 'drop-menu')
    for (const o of options) {
      const b = el('button', o.v === value ? 'on' : '', o.label)
      b.onclick = () => o.v !== value && onPick(o.v)
      menu.append(b)
    }
    head.onclick = (e) => {
      e.stopPropagation()
      toggleDrop(drop, head, menu)
    }
    drop.append(head, menu)
    return drop
  }

  function plainRow(label, control, cls) {
    const row = el('div', 'row' + (cls ? ' ' + cls : ''))
    const ctl = el('div', 'ctl')
    ctl.append(control)
    row.append(el('div', 'lbl', label), ctl)
    return row
  }

  // a typed shortcut such as Ctrl+Shift+P
  function comboRow(combo, onSave) {
    const box = el('div', 'combo')
    const input = el('input', 'field')
    input.placeholder = 'Ctrl+Shift+P'
    input.value = combo || ''
    const save = el('button', 'btn', 'Set')
    const go = () => input.value.trim() && onSave(input.value.trim())
    save.onclick = go
    input.onkeydown = (e) => e.key === 'Enter' && go()
    box.append(input, save)
    return plainRow('Shortcut', box, 'sub')
  }

  // ---------- macros ----------

  // what a pressed key is called in a shortcut, the way the shortcuts here are written
  const KEYNAME = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', Escape: 'Esc', Delete: 'Delete', Backspace: 'Backspace',
    Enter: 'Enter', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', '+': 'Plus', '-': 'Minus', ',': 'Comma', '.': 'Period' }
  const keyName = (e) => KEYNAME[e.key] || (/^F\d{1,2}$/.test(e.key) ? e.key : e.key.length === 1 ? e.key.toUpperCase() : null)
  let recording = null // the macro being recorded, and where its keys go

  const REPEATS = [[1, 'Once'], [2, 'Twice'], [3, '3 times'], [5, '5 times'], [10, '10 times'], ['toggle', 'Until pressed again']]
  const STEP_KINDS = [{ v: 'keys', label: 'Shortcut' }, { v: 'text', label: 'Type text' }, { v: 'wait', label: 'Wait' }]

  // the rows that edit one macro, under the button or ring slot that runs it
  function macroRows(id, again) {
    const m = T.macros.get(id)
    if (!m) return []
    const keep = (redraw) => {
      T.macros.save(m)
      if (redraw) again()
    }
    const rows = []

    const name = el('input', 'field')
    name.value = m.name
    name.onchange = () => {
      m.name = name.value.trim() || m.name
      keep(true)
    }
    rows.push(plainRow('Macro name', name, 'sub'))

    m.steps.forEach((step, i) => {
      const box = el('div', 'step')
      box.append(makeDrop(STEP_KINDS, step.t, (v) => {
        m.steps[i] = v === 'keys' ? { t: 'keys', combo: '' } : v === 'text' ? { t: 'text', text: '' } : { t: 'wait', ms: 500 }
        keep(true)
      }))
      const input = el('input', 'field')
      if (step.t === 'keys') {
        input.placeholder = 'Ctrl+C'
        input.value = step.combo || ''
        input.onchange = () => { step.combo = input.value.trim(); keep() }
      } else if (step.t === 'text') {
        input.placeholder = 'Text to type'
        input.value = step.text || ''
        input.onchange = () => { step.text = input.value; keep() }
      } else {
        input.inputMode = 'numeric'
        input.classList.add('ms')
        input.value = step.ms
        input.onchange = () => {
          step.ms = Math.max(0, Math.min(60000, Math.round(+input.value.replace(/[^\d]/g, '') || 0)))
          input.value = step.ms
          keep()
        }
        box.append(input, el('span', 'unit', 'ms'))
      }
      if (step.t !== 'wait') box.append(input)
      const x = el('button', 'step-x')
      x.title = 'Remove step'
      x.append(T.icon('close'))
      x.onclick = () => {
        m.steps.splice(i, 1)
        keep(true)
      }
      box.append(x)
      rows.push(plainRow('Step ' + (i + 1), box, 'sub'))
    })

    // adding steps by hand, or by pressing them
    const add = el('div', 'seg')
    for (const [t, label, step] of [['keys', 'Shortcut', { t: 'keys', combo: '' }], ['text', 'Text', { t: 'text', text: '' }], ['wait', 'Wait', { t: 'wait', ms: 500 }]]) {
      const b = el('button', null, label)
      b.onclick = () => {
        m.steps.push(Object.assign({}, step))
        keep(true)
      }
      add.append(b)
    }
    const rec = el('button', recording && recording.id === m.id ? 'on' : '', recording && recording.id === m.id ? 'Stop recording' : 'Record')
    rec.onclick = () => {
      if (recording && recording.id === m.id) recording = null
      else recording = { id: m.id, last: 0 }
      again()
    }
    add.append(rec)
    rows.push(plainRow(recording && recording.id === m.id ? 'Press the keys now' : 'Add a step', add, 'sub'))

    const rep = makeDrop(REPEATS.map(([v, label]) => ({ v: String(v), label })), String(m.repeat || 1), (v) => {
      m.repeat = v === 'toggle' ? 'toggle' : +v
      keep(true)
    })
    rows.push(plainRow('Repeat', rep, 'sub'))

    const end = el('div', 'combo')
    // a few seconds first, to click into the app it should run in
    const tryIt = el('button', 'btn', T.macros.running(m.id) ? 'Stop' : 'Try in 3 seconds')
    tryIt.onclick = () => {
      if (T.macros.running(m.id)) return T.macros.run(m.id)
      tryIt.textContent = 'Starting'
      setTimeout(() => T.macros.run(m.id), 3000)
    }
    const del = el('button', 'btn', 'Delete macro')
    del.onclick = () => {
      T.macros.remove(m.id)
      // whatever ran it goes back to its own default
      const binds = store.get('binds', {})
      for (const dk of Object.keys(binds)) {
        for (const cid of Object.keys(binds[dk])) {
          const b = binds[dk][cid]
          if (b.type === 'macro' && b.id === m.id) delete binds[dk][cid]
          else for (const d of ['up', 'down', 'left', 'right', 'click']) if (b[d] && b[d].type === 'macro' && b[d].id === m.id) delete b[d]
        }
      }
      store.set('binds', binds)
      const r = store.get('ring', {})
      if (r.slots) T.ring.set(r.size || 'medium', r.slots.map((c) => (c === 'macro:' + m.id ? '' : c)))
      again()
    }
    end.append(tryIt, del)
    rows.push(plainRow(m.steps.length ? m.steps.length + (m.steps.length === 1 ? ' step' : ' steps') : 'No steps yet', end, 'sub'))
    return rows
  }

  // recording: keys pressed anywhere in the window become steps; letters typed in a row become one text step
  addEventListener('keydown', (e) => {
    if (!recording) return
    const m = T.macros.get(recording.id)
    if (!m || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const name = keyName(e)
    if (!name) return
    const now = performance.now()
    const gap = recording.last ? now - recording.last : 0
    recording.last = now
    if (gap > 400) m.steps.push({ t: 'wait', ms: Math.min(5000, Math.round(gap / 50) * 50) })
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.metaKey && 'Win', e.shiftKey && 'Shift'].filter(Boolean)
    const plain = e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey
    const last = m.steps[m.steps.length - 1]
    if (plain && last && last.t === 'text' && gap <= 400) last.text += e.key
    else if (plain) m.steps.push({ t: 'text', text: e.key })
    else m.steps.push({ t: 'keys', combo: mods.concat(name).join('+') })
    T.macros.save(m)
    draw(true)
  }, true)
  // the try button follows the macro while it runs
  T.onMacro = () => { if (!current.startsWith('cam:')) draw(true) }

  // the diagnostics file next to the app: devices, buttons as the device reports them, recent activity
  function writeReport() {
    if (!(window.tether && window.tether.report) || demo) return
    const hex = (n) => '0x' + (n || 0).toString(16).padStart(4, '0')
    const keyLine = (k) => '      ' + hex(k.cid) + '  ' + k.name + (k.divertable ? '  divertable' : '') + (k.rawXY ? '  rawXY' : '') + '  group ' + k.group + '  mask ' + k.gmask.toString(2) +
      (k.now ? '  now: flags ' + k.now.flags.toString(2).padStart(8, '0') + ' remap ' + hex(k.now.remap) : '')
    const seen = live.map((d) => d.kind + '  ' + d.name + '  ' + (d.battery ? d.battery.pct + '%' : '-') + '\n    settings: ' + d.settings.map((x) => x.id + '=' + x.value).join(' ') +
      '\n    keys:\n' + d.keys.map(keyLine).join('\n') + '\n    features: ' + (d.features || []).join(' ')).join('\n')
    window.tether.report('DEVICES\n' + (seen || 'none') + '\n\nACTIVITY\n' + (T.log.join('\n') || 'nothing yet') + '\n\nINTERFACES\n' + report())
  }
  let reportSoon = 0
  T.writeReport = () => {
    clearTimeout(reportSoon)
    reportSoon = setTimeout(writeReport, 300)
  }

  // ---------- buttons, keys and the ring ----------

  const GESTURES = [['up', 'Move up'], ['down', 'Move down'], ['left', 'Move left'], ['right', 'Move right'], ['click', 'Press']]

  const proLayer = {} // dev key -> 'shift' while the G-SHIFT layer is shown

  function keyRows(dev, again) {
    const rows = []
    const pro = dev.keys.some((k) => k.pro)
    const hasShift = dev.keys.some((k) => k.shift)
    const shift = hasShift && proLayer[dev.key] === 'shift'
    if (pro) {
      const onboard = dev.settings.find((x) => x.id === 'onboard')
      const text = onboard && onboard.value !== 1
        ? 'These are saved in the mouse and work in Onboard memory mode, which the first change switches on'
        : 'Saved in the mouse, so they work on any computer. Macros and the Actions Ring need this app running'
      rows.push(el('p', 'hint full pro-note', text))
      if (hasShift) {
        const seg = el('div', 'seg')
        for (const [v, label] of [['', 'Default'], ['shift', 'G-SHIFT']]) {
          const b = el('button', (proLayer[dev.key] || '') === v ? 'on' : '', label)
          b.onclick = () => { proLayer[dev.key] = v; again() }
          seg.append(b)
        }
        rows.push(plainRow('Layer', seg))
        if (shift && !dev.keys.some((k) => !k.shift && T.bindFor(dev, k.cid).type === 'func' && T.bindFor(dev, k.cid).fn === 0x0b)) {
          rows.push(el('p', 'hint full pro-note', 'Set one button to G-SHIFT (hold) on the Default layer, then hold it to use these'))
        }
      }
    }
    for (const key of dev.keys) {
      if (pro && !!key.shift !== shift) continue
      const bind = T.bindFor(dev, key.cid)
      const set = async (b) => {
        try {
          await T.setBind(dev, key, b)
        } catch (e) {
          console.warn(key.name, e)
        }
        again()
      }
      const row = plainRow(key.name, makeDrop(T.bindChoices(dev, key), T.bindValue(bind), (v) => set(T.bindFrom(v, bind))))
      row.dataset.cid = key.cid
      row.onmouseenter = () => lightSpot(key.cid, true)
      row.onmouseleave = () => lightSpot(key.cid, false)
      rows.push(row)

      if (T.bindValue(bind) === 'custom') rows.push(comboRow(bind.combo, (combo) => set({ type: 'keys', combo })))
      if (bind.type === 'macro') rows.push(...macroRows(bind.id, again))
      if (bind.type === 'gestures') {
        for (const [dir, label] of GESTURES) {
          const inner = bind[dir]
          const pick = (v) => {
            const next = Object.assign({}, bind)
            if (v === 'default') delete next[dir]
            else next[dir] = T.bindFrom(v, inner)
            set(next)
          }
          const choices = T.bindChoices(dev, key, true)
          choices[0] = { v: 'default', label: 'Nothing' }
          rows.push(plainRow(label, makeDrop(choices, T.bindValue(inner), pick), 'sub'))
          if (T.bindValue(inner) === 'custom') {
            rows.push(comboRow(inner.combo, (combo) => set(Object.assign({}, bind, { [dir]: { type: 'keys', combo } }))))
          }
          if (inner && inner.type === 'macro') rows.push(...macroRows(inner.id, again))
        }
      }
    }
    return rows
  }

  // where the buttons are on each picture, as fractions of its width and height
  const SPOTS = {
    'MX_Mice/MX_Master_3S_Graphite.png': { 0x52: [0.67, 0.2], 0xc4: [0.76, 0.39], 0x56: [0.36, 0.47], 0x53: [0.38, 0.59], 0xc3: [0.12, 0.7] },
    'PRO_Series/PRO_X2_SUPERSTRIKE.png': { 0x1002: [0.5, 0.2], 0x1003: [0.03, 0.45], 0x1004: [0.03, 0.36] },
    'MX_Mice/MX_Master_4_Graphite.png': { 0x52: [0.66, 0.22], 0xc4: [0.76, 0.41], 0x56: [0.37, 0.36], 0x53: [0.34, 0.44], 0x1a0: [0.4, 0.69] },
  }

  // Keyboards: the function row, found by what each key is called. The picture
  // zooms in on that row and follows the key under the pointer.
  const F_KEYS = [/brightness down/i, /brightness up/i, /mission|task view|app switch/i, /launchpad|dashboard|action cent/i, /show desktop/i,
    /backlight down/i, /backlight up/i, /^prev/i, /^play/i, /^next/i, /^mute/i, /volume down/i, /volume up/i]
  const SIDE_KEYS = [/calculator/i, /screen capture|print screen/i, /look up|contextual|menu/i, /lock/i, /easy-switch 1/i, /easy-switch 2/i, /easy-switch 3/i]
  // Front views used on the Keys tab. keys: the outline of every key in the top
  // row, measured from the picture, left to right. f: which of those each entry
  // of F_KEYS sits on (these pictures have one backlight key and one quieter
  // key, so those pairs share one). side: the same for SIDE_KEYS, 0 = not shown.
  const BOARDS = [
    { match: /craft/i, file: 'front_logitech_craft.png', zoom: 2.600, f: [1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 11, 11, 12], side: [17, 0, 19, 18, 14, 15, 16],
      keys: [[0.036, 0.3372, 0.071, 0.0546], [0.1135, 0.3372, 0.0355, 0.0546], [0.1555, 0.3372, 0.035, 0.0546], [0.1975, 0.3372, 0.0345, 0.0546], [0.239, 0.3372, 0.0355, 0.0546], [0.281, 0.3372, 0.0355, 0.0546], [0.3235, 0.3372, 0.035, 0.0546], [0.3655, 0.3372, 0.0355, 0.0546], [0.408, 0.3372, 0.035, 0.0546], [0.45, 0.3372, 0.0355, 0.0546], [0.4925, 0.3372, 0.0345, 0.0546], [0.534, 0.3363, 0.035, 0.0556], [0.576, 0.3372, 0.0355, 0.0546], [0.618, 0.3363, 0.036, 0.0556], [0.67, 0.3363, 0.0365, 0.0556], [0.713, 0.3363, 0.0365, 0.0556], [0.7555, 0.3363, 0.036, 0.0556], [0.807, 0.3363, 0.036, 0.0556], [0.8495, 0.3363, 0.036, 0.0556], [0.8925, 0.3363, 0.077, 0.0556]] },
    { match: /mx\s*keys(?!\s*mini)/i, file: 'front_logitech_mx_keys.png', zoom: 2.600, f: [1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 10, 10, 11], side: [16, 0, 18, 17, 13, 14, 15],
      keys: [[0.0335, 0.2445, 0.071, 0.0611], [0.1115, 0.2445, 0.036, 0.0611], [0.155, 0.2445, 0.036, 0.0611], [0.1985, 0.2445, 0.0365, 0.0611], [0.242, 0.2445, 0.037, 0.0611], [0.286, 0.2445, 0.0375, 0.0611], [0.331, 0.2445, 0.0385, 0.0611], [0.377, 0.2445, 0.039, 0.0611], [0.423, 0.2445, 0.0405, 0.0611], [0.471, 0.2445, 0.0415, 0.0611], [0.519, 0.2445, 0.0405, 0.0611], [0.567, 0.2445, 0.0415, 0.0611], [0.6155, 0.2445, 0.046, 0.0611], [0.676, 0.2445, 0.0385, 0.0611], [0.7215, 0.2445, 0.038, 0.0611], [0.7665, 0.2445, 0.0375, 0.0611], [0.818, 0.2445, 0.036, 0.0611], [0.8615, 0.2445, 0.036, 0.0611], [0.9045, 0.2445, 0.036, 0.0611], [0.9475, 0.2445, 0.0355, 0.0611]] },
  ]

  function boardSpots(dev, board) {
    const out = {}
    for (const key of dev.keys) {
      let at = F_KEYS.findIndex((re) => re.test(key.name))
      let n = at >= 0 ? board.f[at] : 0
      if (!n) {
        at = SIDE_KEYS.findIndex((re) => re.test(key.name))
        n = at >= 0 ? board.side[at] : 0
      }
      if (n) out[key.cid] = board.keys[n]
    }
    return out
  }

  let board = null // { layer, map, zoom, home } while a keyboard is zoomed in

  function focusBoard(at) {
    if (!board) return
    if (at !== undefined) board.at = at // undefined: keep looking where we were
    const spot = board.at || board.home
    const x = spot[0] + (spot[2] || 0) / 2
    const k = board.zoom
    const hero = board.layer.parentNode
    const w = board.layer.offsetWidth
    const h = board.layer.offsetHeight
    // slide sideways to the key, but never past the picture's own edges
    const tx = Math.min(0, Math.max(hero.clientWidth - k * w, hero.clientWidth / 2 - k * x * w))
    // centred top to bottom; the empty margin in the picture takes up the overhang
    const ty = (hero.clientHeight - k * h) / 2
    board.layer.style.transform = 'translate(' + tx + 'px, ' + ty + 'px) scale(' + k + ')'

    followFade()
  }

  // the keyboard thins out just before the settings column and is gone under it.
  // The fade is measured from where the picture really is on each frame, so it
  // stays put on screen while the picture is still sliding and growing.
  let fading = 0
  function followFade() {
    const until = performance.now() + 650
    cancelAnimationFrame(fading)
    const step = () => {
      if (!board || !board.layer.isConnected) return
      const hero = board.layer.parentNode
      const right = document.querySelector('.split > .right, .split > .message')
      if (right) {
        const m = new DOMMatrixReadOnly(getComputedStyle(board.layer).transform)
        const edge = right.getBoundingClientRect().left - hero.getBoundingClientRect().left
        board.layer.style.setProperty('--fade-from', (edge - 150 - m.e) / m.a + 'px')
        board.layer.style.setProperty('--fade-to', (edge + 10 - m.e) / m.a + 'px')
      }
      if (performance.now() < until) fading = requestAnimationFrame(step)
    }
    step()
  }

  function lightSpot(cid, on) {
    const spot = document.querySelector('.spot[data-cid="' + cid + '"]')
    if (spot) spot.classList.toggle('on', on)
    if (board && board.map[cid]) focusBoard(on ? board.map[cid] : null)
  }

  function showSpots(dev, on) {
    const hero = document.querySelector('.prod .hero')
    if (!hero) return
    // the picture and its markers live on one layer, so they zoom together
    let layer = hero.querySelector('.layer')
    if (!layer) {
      layer = el('div', 'layer')
      layer.append(...hero.childNodes)
      hero.append(layer)
    }
    layer.querySelectorAll('.spot').forEach((n) => n.remove())
    layer.style.transform = ''
    layer.style.removeProperty('--fade-from')
    layer.style.removeProperty('--fade-to')
    hero.classList.remove('zoomed')
    board = null

    // keyboards swap to their front view while the keys are being mapped
    const kb = on ? BOARDS.find((x) => x.match.test(dev.name)) : null
    const img = layer.querySelector('img')
    if (img) {
      if (!img.dataset.usual) img.dataset.usual = img.getAttribute('src')
      const want = kb ? 'img/front/' + kb.file : img.dataset.usual
      if (img.getAttribute('src') !== want) img.src = want
    }
    const map = kb ? boardSpots(dev, kb) : Object.assign({}, SPOTS[T.pictureFile(dev.name)])
    if (!on || !map) return

    for (const key of dev.keys) {
      const at = map[key.cid] || (key.shift && map[key.cid - 0x100])
      if (!at || (key.pro && !!key.shift !== (proLayer[dev.key] === 'shift'))) continue
      map[key.cid] = at
      const dot = el('i', kb ? 'spot key' : 'spot')
      dot.dataset.cid = key.cid
      dot.title = key.name
      if (kb) {
        // a key marker is that key cut out of the picture at full brightness
        const pad = 0.003
        const [x, y, w, h] = [map[key.cid][0] - pad, map[key.cid][1] - pad * 2, map[key.cid][2] + pad * 2, map[key.cid][3] + pad * 4]
        dot.style.cssText = 'left:' + x * 100 + '%;top:' + y * 100 + '%;width:' + w * 100 + '%;height:' + h * 100 + '%;' +
          'background-image:url(img/front/' + kb.file + ');background-size:' + 100 / w + '% ' + 100 / h + '%;' +
          'background-position:' + (x / (1 - w)) * 100 + '% ' + (y / (1 - h)) * 100 + '%'
      } else {
        dot.style.left = map[key.cid][0] * 100 + '%'
        dot.style.top = map[key.cid][1] * 100 + '%'
      }
      dot.onmouseenter = () => {
        const row = document.querySelector('.row[data-cid="' + key.cid + '"]')
        if (row) row.classList.add('lit')
      }
      dot.onmouseleave = () => document.querySelectorAll('.row.lit').forEach((r) => r.classList.remove('lit'))
      layer.append(dot)
    }
    if (kb) {
      // rest on the function row, a little left of the middle so the right side stays clear
      board = { layer, map, zoom: kb.zoom, home: [0.34, 0.3] }
      hero.classList.add('zoomed')
      focusBoard(null)
      if (img) img.onload = () => focusBoard() // its height is only known once it has loaded
    }
  }

  // ---------- HITS: analog clicks on PRO mice ----------

  const HITS_FIELDS = {
    act: { tab: 'Actuation point', icon: 'act', low: 'Light', high: 'Deep',
      info: 'How far the button travels before it clicks. Lower clicks sooner with a lighter press' },
    rt: { tab: 'Rapid trigger', icon: 'rt', low: 'Off', high: 'Fast',
      info: 'How little the button has to rise before it can click again. Off resets at the actuation point' },
    hap: { tab: 'Click haptics', icon: 'hap', low: 'Off', high: 'Strong',
      info: 'The click you feel, played by the haptic motor under each button' },
  }
  // starting points, not anyone's settings: tune from here
  const HITS_QUICK = [
    { name: 'Balanced', v: [5, 0, 2] }, { name: 'Speed', v: [2, 4, 1] }, { name: 'Precise', v: [7, 2, 3] },
    { name: 'Spam click', v: [1, 5, 1] }, { name: 'Quiet hands', v: [5, 0, 0] },
  ]
  const hitsAt = {} // dev key -> { tab, which }

  const hitsNow = (dev) => [0, 1].map((b) => ['act', 'rt', 'hap'].map((f) => dev.hits.get(b, f)))
  const hitsCode = (v) => 'HITS-' + v.map((b) => b.map((x) => x.toString(16)).join('')).join('-').toUpperCase()
  function hitsParse(code) {
    const m = /^\s*HITS-([0-9A-F]{3})-([0-9A-F]{3})\s*$/i.exec(code || '')
    return m ? [m[1], m[2]].map((b) => [...b].map((c) => parseInt(c, 16))) : null
  }
  async function hitsApply(dev, v, name) {
    for (const b of [0, 1]) for (const [i, f] of ['act', 'rt', 'hap'].entries()) {
      if (dev.hits.get(b, f) !== v[b][i]) await dev.hits.set(b, f, v[b][i])
    }
    hitsName(dev, name)
    for (const x of dev.settings) if (x.custom) remember(dev.key, x.id, x.value)
  }
  function hitsName(dev, name) {
    const all = store.get('hitsname', {})
    all[dev.key] = name
    store.set('hitsname', all)
  }
  // what the mouse had the first time it was seen here, for the reset buttons
  function hitsFirst(dev) {
    const all = store.get('hitsfirst', {})
    if (!all[dev.key]) { all[dev.key] = hitsNow(dev); store.set('hitsfirst', all) }
    return all[dev.key]
  }

  function hitsRows(dev, again) {
    const st = hitsAt[dev.key] || (hitsAt[dev.key] = { tab: 'act', which: 'both' })
    hitsFirst(dev)
    const box = el('div', 'hits full')
    const changed = () => {
      hitsName(dev, null)
      for (const x of dev.settings) if (x.custom) remember(dev.key, x.id, x.value)
      paintHits(dev)
    }

    const head = el('div', 'hits-head')
    head.append(el('span', 'hits-name', store.get('hitsname', {})[dev.key] || 'Custom'))
    box.append(head)

    const sub = el('div', 'subtabs')
    for (const [id, label] of [['act', 'Actuation point'], ['rt', 'Rapid trigger'], ['hap', 'Click haptics'], ['presets', 'Presets'], ['test', 'Test HITS']]) {
      const b = el('button', st.tab === id ? 'on' : '', label)
      b.onclick = () => { st.tab = id; again() }
      sub.append(b)
    }
    box.append(sub)

    const f = HITS_FIELDS[st.tab]
    if (f) {
      const pick = el('div', 'seg')
      for (const [v, label] of [['both', 'Both (L+R)'], [0, 'Left'], [1, 'Right']]) {
        const b = el('button', st.which === v ? 'on' : '', label)
        b.onclick = () => { st.which = v; again() }
        pick.append(b)
      }
      box.append(plainRow('Button', pick))

      const btns = st.which === 'both' ? [0, 1] : [st.which]
      const vals = btns.map((b) => dev.hits.get(b, st.tab))
      const same = vals.every((v) => v === vals[0])
      const min = dev.hits.min[st.tab]
      const max = dev.hits.max[st.tab]

      const card = el('div', 'hits-card')
      const title = el('div', 'hits-title')
      const info = T.icon('info')
      info.title = f.info
      title.append(T.icon(f.icon), el('span', null, f.tab), info)
      card.append(title)

      const line = el('div', 'hits-line')
      const num = el('input', 'field num')
      num.inputMode = 'numeric'
      num.value = same ? vals[0] : '–'
      const reset = el('button', 'iconbtn')
      reset.title = 'Back to how this mouse came'
      reset.append(T.icon('reset'))
      line.append(num, reset)
      card.append(line)

      const slide = el('div', 'hits-slide')
      const input = el('input')
      input.type = 'range'
      input.min = min
      input.max = max
      input.step = 1
      input.value = same ? vals[0] : Math.round((vals[0] + vals[1]) / 2)
      fill(input)
      const ticks = el('div', 'ticks')
      for (let i = min; i <= max; i++) ticks.append(el('i', +input.value === i ? 'on' : ''))
      const ends = el('div', 'ends')
      ends.append(el('span', null, f.low), el('span', null, f.high))
      slide.append(input, ticks, ends)
      card.append(slide)
      box.append(card)

      const put = async (v) => {
        v = Math.max(min, Math.min(max, Math.round(v)))
        num.value = v
        input.value = v
        fill(input)
        ;[...ticks.children].forEach((t, i) => t.classList.toggle('on', i + min === v))
        card.classList.remove('err')
        try {
          for (const b of btns) await dev.hits.set(b, st.tab, v)
          changed()
        } catch (e) {
          console.warn('hits', e)
          card.classList.add('err')
        }
      }
      let timer = null
      input.oninput = () => {
        dragging = true
        num.value = input.value
        fill(input)
        ;[...ticks.children].forEach((t, i) => t.classList.toggle('on', i + min === +input.value))
        clearTimeout(timer)
        timer = setTimeout(() => put(+input.value), 120)
      }
      input.onchange = () => { dragging = false; clearTimeout(timer); put(+input.value) }
      num.onchange = () => {
        const v = parseInt(num.value.replace(/[^\d]/g, ''), 10)
        if (isNaN(v)) num.value = same ? vals[0] : '–'
        else put(v)
      }
      num.onkeydown = (e) => e.key === 'Enter' && num.blur()
      reset.onclick = async () => {
        const first = hitsFirst(dev)
        const i = ['act', 'rt', 'hap'].indexOf(st.tab)
        card.classList.remove('err')
        try {
          for (const b of btns) await dev.hits.set(b, st.tab, first[b][i])
          changed()
        } catch (e) {
          card.classList.add('err')
        }
        again()
      }
    } else if (st.tab === 'presets') {
      box.append(...hitsPresetRows(dev, again))
    } else {
      box.append(hitsTest())
    }
    return [box]
  }

  function hitsPresetRows(dev, again) {
    const out = []
    const now = hitsNow(dev)
    const summary = (v) => {
      const s = el('span', 'hits-sum')
      const f = (b) => b[0] + ' · ' + (b[1] ? b[1] : 'Off') + ' · ' + (b[2] ? b[2] : 'Off')
      s.textContent = 'L ' + f(v[0]) + '   R ' + f(v[1])
      return s
    }
    const apply = (v, name) => async () => {
      try { await hitsApply(dev, v, name) } catch (e) { console.warn('hits preset', e) }
      again()
    }

    out.push(el('div', 'rows-title full', 'Quick presets'))
    for (const p of HITS_QUICK) {
      const v = [0, 1].map(() => p.v.map((x, i) => Math.min(x, dev.hits.max[['act', 'rt', 'hap'][i]])))
      const go = el('button', 'btn', 'Apply')
      go.onclick = apply(v, p.name)
      const wrap = el('div', 'hits-preset')
      wrap.append(summary(v), go)
      out.push(plainRow(p.name, wrap))
    }

    out.push(el('div', 'rows-title full gap', 'Your presets'))
    const mine = store.get('hitspresets', [])
    const keep = () => store.set('hitspresets', mine)
    for (const p of mine) {
      const name = el('input', 'field small')
      name.value = p.name
      name.onchange = () => { p.name = name.value.trim() || p.name; keep(); again() }
      const go = el('button', 'btn', 'Apply')
      go.onclick = apply(p.v, p.name)
      const del = el('button', 'iconbtn')
      del.title = 'Delete preset'
      del.append(T.icon('close'))
      del.onclick = () => { mine.splice(mine.indexOf(p), 1); keep(); again() }
      const wrap = el('div', 'hits-preset')
      wrap.append(summary(p.v), go, del)
      const row = el('div', 'row')
      const lbl = el('div', 'lbl')
      lbl.append(name)
      const ctl = el('div', 'ctl')
      ctl.append(wrap)
      row.append(lbl, ctl)
      out.push(row)
    }
    const add = el('button', 'btn', 'Save current as preset')
    add.onclick = () => {
      const name = 'New Custom Preset ' + (mine.length + 1)
      mine.push({ id: Date.now().toString(36), name, v: now })
      keep()
      hitsName(dev, name)
      again()
    }
    out.push(plainRow('', add))

    out.push(el('div', 'rows-title full gap', 'HITS code'))
    const code = el('input', 'field code')
    code.readOnly = true
    code.value = hitsCode(now)
    const copy = el('button', 'btn', 'Copy')
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(code.value); copy.textContent = 'Copied' } catch (e) { code.select() }
      setTimeout(() => (copy.textContent = 'Copy'), 1400)
    }
    const mineBox = el('div', 'combo')
    mineBox.append(code, copy)
    out.push(plainRow('This setup', mineBox))

    const paste = el('input', 'field code')
    paste.placeholder = 'HITS-520-520'
    const use = el('button', 'btn', 'Apply')
    const theirs = el('div', 'combo')
    theirs.append(paste, use)
    const row = plainRow('Use a code', theirs)
    use.onclick = async () => {
      const v = hitsParse(paste.value)
      const fits = v && [0, 1].every((b) => ['act', 'rt', 'hap'].every((f, i) => v[b][i] >= dev.hits.min[f] && v[b][i] <= dev.hits.max[f]))
      if (!fits) { row.classList.add('err'); return }
      await apply(v, paste.value.trim().toUpperCase())()
    }
    out.push(row)
    return out
  }

  // press either button inside the pad: how often it clicks and how fast it can click again
  function hitsTest() {
    const box = el('div', 'hits-test')
    const pad = el('div', 'pad')
    pad.append(el('span', 'pad-hint', 'Click here with the left and right buttons'))
    const sides = [0, 2].map((btn) => {
      const col = el('div', 'side')
      const name = el('div', 'side-name', btn ? 'Right' : 'Left')
      const lamp = el('i', 'lamp')
      const count = el('b', null, '0')
      const cps = el('span', null, '0 per second')
      const best = el('span', null, 'Fastest repeat –')
      col.append(name, lamp, count, cps, best)
      return { btn, col, lamp, count, cps, best, n: 0, times: [], last: 0, fastest: Infinity }
    })
    const view = el('div', 'sides')
    view.append(...sides.map((s) => s.col))
    pad.append(view)
    const find = (e) => sides.find((s) => s.btn === e.button)
    pad.oncontextmenu = (e) => e.preventDefault()
    pad.onmousedown = (e) => {
      const s = find(e)
      if (!s) return
      e.preventDefault()
      const t = performance.now()
      if (s.last) s.fastest = Math.min(s.fastest, t - s.last)
      s.last = t
      s.n++
      s.times.push(t)
      s.times = s.times.filter((x) => t - x < 1000)
      s.lamp.classList.add('on')
      s.count.textContent = s.n
      s.cps.textContent = s.times.length + ' per second'
      s.best.textContent = 'Fastest repeat ' + Math.round(s.fastest) + ' ms'
    }
    const up = (e) => { const s = find(e); if (s) s.lamp.classList.remove('on') }
    pad.onmouseup = up
    pad.onmouseleave = () => sides.forEach((s) => s.lamp.classList.remove('on'))
    const clear = el('button', 'btn', 'Clear')
    clear.onclick = () => sides.forEach((s) => {
      Object.assign(s, { n: 0, times: [], last: 0, fastest: Infinity })
      s.count.textContent = '0'
      s.cps.textContent = '0 per second'
      s.best.textContent = 'Fastest repeat –'
    })
    box.append(pad, clear)
    return box
  }

  // the values beside each main button on the picture, while the HITS tab is open
  function showHits(dev, on) {
    const hero = document.querySelector('.prod .hero')
    if (!hero) return
    hero.querySelectorAll('.hits-call').forEach((n) => n.remove())
    if (!on || !dev.hits) return
    const layer = hero.querySelector('.layer') || hero
    for (const [btn, side, x] of [[0, 'l', 0.3], [1, 'r', 0.7]]) {
      const call = el('div', 'hits-call ' + side)
      call.dataset.btn = btn
      call.style.setProperty('--x', x * 100 + '%')
      const vals = el('div', 'vals')
      for (const f of ['act', 'rt', 'hap']) {
        const line = el('div', 'v ' + f)
        line.append(T.icon(f), el('span'))
        vals.append(line)
      }
      call.append(vals, el('i', 'lead'), el('i', 'dot'))
      layer.append(call)
    }
    paintHits(dev)
  }
  function paintHits(dev) {
    for (const call of document.querySelectorAll('.hits-call')) {
      const btn = +call.dataset.btn
      for (const f of ['act', 'rt', 'hap']) {
        const v = dev.hits.get(btn, f)
        const line = call.querySelector('.v.' + f)
        line.classList.toggle('off', !v && f !== 'act')
        line.lastChild.textContent = !v && f !== 'act' ? 'Off' : v
      }
    }
    const name = document.querySelector('.hits-name')
    if (name) name.textContent = store.get('hitsname', {})[dev.key] || 'Custom'
  }

  let ringSlot = 0
  function ringRows(again) {
    const cfg = T.ring.get()
    const combos = cfg.slots.map((x) => (x ? (x.macro ? 'macro:' + x.macro : x.combo) : ''))
    const save = (size, list) => {
      T.ring.set(size, list)
      again()
    }

    const disc = el('div', 'ring preview')
    T.drawRing(disc, cfg.slots, (i) => {
      ringSlot = i
      again()
    }, ringSlot)

    const names = ['Top', 'Top right', 'Right', 'Bottom right', 'Bottom', 'Bottom left', 'Left', 'Top left']
    const now = cfg.slots[ringSlot]
    const known = now && (now.macro || T.SHORTCUTS.some((x) => x.combo === now.combo))
    const options = [{ v: '', label: 'Empty' }].concat(T.SHORTCUTS.map((x) => ({ v: x.combo, label: x.label })), [{ v: 'custom', label: 'Custom shortcut' }],
      T.macros.all().map((m) => ({ v: 'macro:' + m.id, label: 'Macro: ' + m.name })), [{ v: 'macro-new', label: 'New macro' }])
    const put = (combo) => {
      const list = combos.slice()
      list[ringSlot] = combo
      save(cfg.size, list)
    }
    const rows = [
      disc,
      plainRow(names[ringSlot] + ' slot', makeDrop(options, !now ? '' : now.macro ? 'macro:' + now.macro : known ? now.combo : 'custom',
        (v) => put(v === 'custom' ? 'Ctrl+Shift+P' : v === 'macro-new' ? 'macro:' + T.macros.make().id : v))),
    ]
    if (now && !known) rows.push(comboRow(now.combo, put))
    if (now && now.macro) rows.push(...macroRows(now.macro, again))

    const seg = el('div', 'seg')
    for (const size of ['small', 'medium', 'large']) {
      const b = el('button', cfg.size === size ? 'on' : '', size[0].toUpperCase() + size.slice(1))
      b.onclick = () => save(size, combos)
      seg.append(b)
    }
    rows.push(plainRow('Ring size', seg))
    const test = el('button', 'btn', 'Show ring')
    test.onclick = () => T.run(null, { type: 'ring' })
    rows.push(plainRow('Try it at the cursor', test))
    return rows
  }

  // DPI presets sit right under the DPI slider
  function dpiPresetRow(dev, setting, again) {
    const box = el('div', 'chips')
    const all = store.get('dpi', {})
    const list = all[dev.key] || []
    const keep = (next) => {
      all[dev.key] = next
      store.set('dpi', all)
      again()
    }
    for (const v of list) {
      const b = el('button', 'chip' + (v === setting.value ? ' on' : ''), String(v))
      b.title = 'Right-click to remove'
      b.onclick = async () => {
        await setting.write(v)
        setting.value = v
        remember(dev.key, 'dpi', v)
        again()
      }
      b.oncontextmenu = (e) => {
        e.preventDefault()
        keep(list.filter((x) => x !== v))
      }
      box.append(b)
    }
    const add = el('button', 'chip add', 'Add ' + setting.value)
    add.onclick = () => !list.includes(setting.value) && keep(list.concat([setting.value]).sort((a, b) => a - b))
    box.append(add)
    return plainRow('DPI presets', box)
  }

  // one row: label on the left, the control on the right
  function controlRow(s, scope, after) {
    const row = el('div', 'row')
    const left = el('div', 'lbl', s.label)
    if (s.note) left.title = s.note
    const ctl = el('div', 'ctl')
    row.append(left, ctl)

    const commit = async (v) => {
      row.classList.remove('err')
      try {
        await s.write(v)
        s.value = v
        if (keeps(s)) remember(scope, s.id, v)
        if (after) after(s)
        return true
      } catch (e) {
        console.warn(s.id, e)
        row.classList.add('err')
        return false
      }
    }

    if (s.type === 'range' || s.type === 'steps') {
      const steps = s.type === 'steps' ? s.values : null
      const input = el('input')
      input.type = 'range'
      if (steps) {
        input.min = 0
        input.max = steps.length - 1
        input.step = 1
        let at = steps.indexOf(s.value)
        if (at < 0) at = steps.findIndex((x) => x >= s.value)
        input.value = Math.max(at, 0)
      } else {
        input.min = s.min
        input.max = s.max
        input.step = s.step
        input.value = s.value
      }
      const read = () => (steps ? steps[+input.value] : +input.value)
      const out = el('output', null, s.format ? s.format(read()) : String(read()))
      fill(input)

      let timer = null
      input.oninput = () => {
        dragging = true
        out.textContent = s.format ? s.format(read()) : String(read())
        fill(input)
        // live while dragging, but not on every pixel
        clearTimeout(timer)
        timer = setTimeout(() => commit(read()), 90)
      }
      input.onchange = () => {
        dragging = false
        clearTimeout(timer)
        commit(read())
      }
      ctl.append(input, out)
      if (s.auto) {
        // the camera can run this one by itself; touching the slider takes over
        const pill = el('button', 'auto' + (s.auto.on ? ' on' : ''), 'Auto')
        pill.onclick = async () => {
          try {
            await s.auto.write(!s.auto.on)
            s.auto.on = !s.auto.on
            pill.classList.toggle('on', s.auto.on)
          } catch (e) {
            row.classList.add('err')
          }
        }
        input.addEventListener('input', () => {
          s.auto.on = false
          pill.classList.remove('on')
        })
        ctl.append(pill)
      }
      row.sync = (v) => {
        input.value = steps ? steps.indexOf(v) : v
        out.textContent = s.format ? s.format(v) : String(v)
        fill(input)
      }
    } else if (s.type === 'choice' && (s.list || s.options.length > 3) && !s.confirm) {
      // long lists get a dropdown, like Effect in the lighting screen
      const drop = el('div', 'drop')
      const head = el('button', 'drop-head')
      const text = el('span')
      head.append(text, T.icon('chevron'))
      const menu = el('div', 'drop-menu')
      const paint = () => {
        text.textContent = (s.options.find((o) => o.v === s.value) || s.options[0]).label
        ;[...menu.children].forEach((b, i) => b.classList.toggle('on', s.options[i].v === s.value))
      }
      for (const o of s.options) {
        const b = el('button', null, o.label)
        b.onclick = async () => {
          if (o.v !== s.value && (await commit(o.v))) paint()
        }
        menu.append(b)
      }
      head.onclick = (e) => {
        e.stopPropagation()
        toggleDrop(drop, head, menu)
      }
      paint()
      drop.append(head, menu)
      ctl.append(drop)
      row.sync = paint
    } else if (s.type === 'choice') {
      const seg = el('div', 'seg')
      const paint = () => [...seg.children].forEach((b, i) => b.classList.toggle('on', s.options[i].v === s.value))
      const ask = el('div', 'confirm')
      for (const o of s.options) {
        const b = el('button', null, o.label)
        b.onclick = async () => {
          if (o.v === s.value) return
          if (s.confirm) {
            // irreversible from here, so it takes a second click
            ask.textContent = ''
            const yes = el('button', 'btn solid', 'Switch to ' + o.label)
            const no = el('button', 'btn', 'Cancel')
            yes.onclick = async () => {
              await commit(o.v)
              setTimeout(() => refresh(false), 1500)
            }
            no.onclick = () => (ask.textContent = '')
            ask.append(el('span', null, s.confirm), yes, no)
            return
          }
          if (await commit(o.v)) paint()
        }
        seg.append(b)
      }
      paint()
      ctl.append(seg)
      if (s.confirm) {
        row.classList.add('tall')
        row.append(ask)
      }
      row.sync = paint
    } else if (s.type === 'toggle') {
      ctl.classList.add('end')
      const t = el('button', 'tog' + (s.value ? ' on' : ''))
      t.append(el('i'))
      t.setAttribute('role', 'switch')
      t.setAttribute('aria-label', s.label)
      t.onclick = async () => {
        if (await commit(!s.value)) t.classList.toggle('on', s.value)
      }
      ctl.append(t)
      row.sync = (v) => t.classList.toggle('on', !!v)
    } else if (s.type === 'action') {
      const b = el('button', 'btn', s.button)
      b.onclick = () => commit()
      ctl.append(b)
    }
    return row
  }

  // tabs across the top (one per group of settings), rows underneath
  // extras: tabs that are built by hand, [{ group, rows(again) }]
  function tabbed(settings, scope, pageId, after, extras, dev) {
    extras = extras || []
    const box = el('div', 'tabbed')
    const groups = []
    for (const s of settings) if (!groups.includes(s.group)) groups.push(s.group)
    // device-wide things like Easy-Switch stay last
    const tail = groups.includes('Easy-Switch') ? groups.splice(groups.indexOf('Easy-Switch'), 1) : []
    for (const x of extras) if (!groups.includes(x.group)) groups.push(x.group) // same name: one tab, both parts
    groups.push(...tail)

    const tabs = el('div', 'tabs')
    tabs.style.gridTemplateColumns = 'repeat(' + groups.length + ', 1fr)'
    const body = el('div', 'rows')
    const rowsById = {}
    const show = (g, fresh) => {
      tabAt[pageId] = g
      body.classList.remove('fresh')
      if (fresh) {
        void body.offsetWidth
        body.classList.add('fresh')
      }
      ;[...tabs.children].forEach((b, i) => b.classList.toggle('on', groups[i] === g))
      body.textContent = ''
      body.append(el('div', 'rows-title', g))
      const extra = extras.find((x) => x.group === g)
      if (dev) showSpots(dev, !!extra && (g === 'Buttons' || g === 'Keys'))
      if (dev) showHits(dev, g === 'HITS')

      const mine = settings.filter((s) => s.group === g && !s.custom)
      mine.forEach((s, i) => {
        const row = (rowsById[s.id] = controlRow(s, scope, (x) => {
          if (after) after(x)
          if (x.id === 'dpi' && dev && !dragging) show(g) // the preset that matches lights up
        }))
        if (i === 0 && !s.list) row.classList.add('lead')
        body.append(row)
        if (s.id === 'dpi' && dev) body.append(dpiPresetRow(dev, s, () => show(g)))
      })
      if (extra) body.append(...extra.rows(() => show(g)))
    }
    for (const g of groups) {
      const b = el('button')
      b.append(T.icon(g))
      b.title = g
      b.onclick = () => g !== tabAt[pageId] && show(g, true)
      tabs.append(b)
    }
    box.append(tabs, body)
    const want = tabAt[pageId] || query.get('tab') // the query one is a development aid
    show(groups.includes(want) ? want : groups[0], true)
    return { box, rowsById }
  }

  // ---------- screens ----------

  function render(all) {
    T.camera.stop()
    drawDock()
    $view.textContent = ''
    $view.className = 'view'
    if (arriving) {
      void $view.offsetWidth // restart the entrance
      $view.classList.add('arriving')
    }
    $view.scrollTop = 0
    const r = all.find((x) => x.id === current)
    if (r && r.cam) return screenCamera(r)
    if (r) return screenDevice(r)
    if (current === 'devices') return screenDevices(all)
    if (current === 'profiles') return screenProfiles(all)
    if (current === 'flow') return screenFlow(all)
    if (current === 'settings') return screenSettings(all)
    screenHome(all)
  }

  function statusDot(r) {
    const s = el('span', 'status' + (r.awake ? '' : ' off'))
    s.append(el('i'), document.createTextNode(r.awake ? 'Connected' : 'Asleep'))
    return s
  }

  function screenHome(all) {
    const h = new Date().getHours()
    const hello = el('div', 'hello')
    hello.append(el('h1', null, h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'))
    hello.append(el('p', null, 'Configure your Logitech devices'))
    $view.append(hello)

    // three products in view, the neighbours fade out at the sides; a native
    // scroller, so wheel, trackpad and the arrows all glide and snap
    const SHOW = 3
    const more = all.length > SHOW
    const reel = el('div', 'reel')
    const win = el('div', 'reel-window' + (more ? ' fade' : ''))
    const track = el('div', 'reel-track')
    all.forEach((r, i) => {
      const b = el('button', 'unit')
      b.style.animationDelay = Math.min(i, 6) * 45 + 'ms'
      b.append(T.picture(r.name, 'shot', r.kind), el('div', 'unit-name', r.name), statusDot(r))
      b.onclick = () => go(r.id)
      track.append(b)
    })
    win.append(track)
    const prev = el('button', 'reel-arrow off')
    prev.append(T.icon('left'))
    prev.setAttribute('aria-label', 'Previous devices')
    const next = el('button', 'reel-arrow' + (more ? '' : ' off'))
    next.append(T.icon('right'))
    next.setAttribute('aria-label', 'More devices')

    const names = all.map((r) => r.key).join('|')
    if (names !== reelFor) homeAt = 0 // a different set of devices: start from the first
    reelFor = names
    const last = Math.max(all.length - SHOW, 0)
    const unit = () => (track.firstChild ? track.firstChild.offsetWidth : 1)
    const mark = () => {
      if (!all.length) return
      homeAt = Math.min(Math.max(Math.round(win.scrollLeft / unit()), 0), last)
      prev.classList.toggle('off', homeAt === 0)
      next.classList.toggle('off', homeAt === last)
      ;[...track.children].forEach((u, i) => u.classList.toggle('side', i < homeAt || i >= homeAt + SHOW))
    }
    const step = (by) => win.scrollBy({ left: by * unit(), behavior: 'smooth' })
    prev.onclick = () => step(-1)
    next.onclick = () => step(1)
    win.onscroll = mark
    win.onkeydown = (e) => {
      if (e.key === 'ArrowRight') step(1)
      if (e.key === 'ArrowLeft') step(-1)
    }
    let wheelAt = 0
    win.addEventListener('wheel', (e) => {
      // an up-down wheel moves the row sideways, one product per notch
      if (!last || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      if (Date.now() - wheelAt < 180) return
      wheelAt = Date.now()
      step(e.deltaY > 0 ? 1 : -1)
    }, { passive: false })
    reel.append(prev, win, next)
    $view.append(reel)
    win.scrollTo({ left: homeAt * unit(), behavior: 'instant' }) // back where it was left
    mark()

    const scan = el('button', 'scan')
    const label = el('span', null, busy ? 'Scanning' : 'Scan for new devices')
    scan.append(T.icon('plus'), label)
    scan.onclick = () => {
      label.textContent = 'Scanning'
      refresh(true)
    }
    $view.append(scan)
  }

  function pageTitle(title, sub) {
    const head = el('div', 'page-head')
    head.append(el('h2', null, title))
    if (sub) head.append(el('p', null, sub))
    return head
  }

  function screenDevices(all) {
    $view.append(pageTitle('Devices', all.length + ' connected'))
    const list = el('div', 'table')
    for (const r of all) {
      const b = el('button', 'line' + (r.awake ? '' : ' dim'))
      const batt = el('span', 'cell batt')
      if (r.awake && r.pct != null) batt.append(T.icon('battery'), document.createTextNode(r.pct + '%'))
      b.append(T.picture(r.name, 'mini', r.kind), el('span', 'cell name', r.name), el('span', 'cell kind', r.kind), el('span', 'cell', r.awake ? r.via : ''), batt, statusDot(r))
      b.onclick = () => go(r.id)
      list.append(b)
    }
    if (!all.length) list.append(el('p', 'hint', 'Nothing has answered yet. Wake your mouse or keyboard, then press Scan for new devices on the Home screen.'))
    $view.append(list)
  }

  // name across the top, picture on the left with its status underneath, controls on the right
  function split(r, rightSide, extraLeft) {
    const head = el('div', 'dev-head')
    const meta = el('div', 'meta')
    meta.id = 'meta'
    fillMeta(meta, r)
    head.append(el('h1', 'dev-name', r.name))

    const page = el('div', 'split')
    const left = el('div', 'left')
    // the picture sits on the centre line, its status hangs underneath without shifting it
    const prod = el('div', 'prod' + (extraLeft ? ' wide' : ''))
    prod.append(extraLeft || T.picture(r.name, 'hero', r.kind), meta)
    left.append(prod)
    page.append(left, rightSide)
    $view.append(head, page)
  }

  function fillMeta(meta, r) {
    meta.textContent = ''
    meta.append(statusDot(r))
    const b = r.dev && r.dev.battery
    if (b) {
      const batt = el('span', 'batt' + (b.pct <= 15 ? ' low' : ''))
      batt.append(T.icon('battery'), document.createTextNode(b.pct + '%' + (b.charging ? ' charging' : '')))
      meta.append(el('i', 'bar'), batt)
    }
    if (r.awake) meta.append(el('i', 'bar'), el('span', 'via', r.via))
  }

  function updateStatus(all) {
    const r = all.find((x) => x.id === current)
    const meta = document.getElementById('meta')
    if (r && meta) fillMeta(meta, r)
  }

  function message(text, button) {
    const box = el('div', 'message')
    box.append(el('p', null, text))
    if (button) box.append(button)
    return box
  }

  function screenDevice(r) {
    const dev = r.dev
    if (!dev) {
      return split(r, message('Windows sees this headset as a sound device, but it has not answered on the control channel. Open Settings, copy the diagnostics report and send it over so its controls can be added.'))
    }
    if (!dev.settings.length && !dev.keys.length) return split(r, message(dev.loading ? 'Reading its settings' : 'This device is connected, but it does not expose any settings this app can change.'))
    const extras = []
    if (dev.hits) extras.push({ group: 'HITS', rows: (again) => hitsRows(dev, again) })
    if (dev.keys.length) extras.push({ group: dev.kind === 'keyboard' ? 'Keys' : 'Buttons', rows: (again) => keyRows(dev, again) })
    if (dev.keys.some((k) => k.divertable)) extras.push({ group: 'Actions Ring', rows: ringRows })
    const page = el('div', 'right')
    split(r, page) // the picture has to be on the page before markers can go on it
    page.append(tabbed(dev.settings, r.key, r.id, null, extras, dev).box)
  }

  async function screenCamera(r) {
    const cam = r.cam
    const stage = el('div', 'stage')
    const video = el('video')
    video.autoplay = true
    video.muted = true
    video.playsInline = true
    const presets = el('div', 'chips')
    stage.append(video, presets)
    const right = el('div', 'right')
    split(r, right, stage)

    const scope = 'cam:' + cam.name
    let format = store.get('camformat', {})[scope] || null
    let controls

    const open = async () => {
      try {
        controls = await T.camera.start(cam.id, video, format)
      } catch (e) {
        right.textContent = ''
        right.append(message('Another app is using this camera. Close it there, then open this page again.'))
        return false
      }
      if (current !== r.id) {
        T.camera.stop() // user moved on while it opened
        return false
      }
      return true
    }
    if (!(await open())) return

    const streamRows = (again) => {
      const f = T.camera.formats()
      const change = async (next) => {
        format = Object.assign({ w: f.w, h: f.h, fps: f.fps }, next)
        const all = store.get('camformat', {})
        all[scope] = format
        store.set('camformat', all)
        if (await open()) drawControls()
      }
      const size = makeDrop(f.sizes.map((x) => ({ v: x.join('x'), label: x[0] + ' × ' + x[1] })), f.w + 'x' + f.h, (v) => change({ w: +v.split('x')[0], h: +v.split('x')[1] }))
      const rate = makeDrop(f.rates.map((x) => ({ v: x, label: x + ' fps' })), f.fps, (v) => change({ fps: v }))
      return [plainRow('Resolution', size), plainRow('Frame rate', rate)]
    }

    const drawControls = () => {
      right.textContent = ''
      right.append(tabbed(controls, scope, r.id, null, [{ group: 'Stream', rows: streamRows }]).box)
    }
    drawControls()

    // apply a snapshot: automatic modes first, so a manual value is not overridden
    const apply = async (values) => {
      for (const s of controls) {
        const v = values[s.id]
        if (!v) continue
        try {
          if (s.auto && v.auto) {
            await s.auto.write(true)
            s.auto.on = true
          } else {
            await s.write(v.value)
            s.value = v.value
            if (s.auto) s.auto.on = false
          }
        } catch (e) {}
      }
      drawControls()
    }
    const snapshot = () => Object.fromEntries(controls.map((s) => [s.id, { value: s.value, auto: !!(s.auto && s.auto.on) }]))

    // presets: Default puts everything back, the rest are named snapshots
    const drawPresets = () => {
      presets.textContent = ''
      const def = el('button', 'chip', 'Default')
      def.onclick = () => apply(T.camera.defaults())
      presets.append(def)

      const mine = store.get('presets2', {})[scope] || {}
      for (const name of Object.keys(mine)) {
        const b = el('button', 'chip', name)
        b.title = 'Right-click to delete'
        b.onclick = () => apply(mine[name])
        b.oncontextmenu = (e) => {
          e.preventDefault()
          const p = store.get('presets2', {})
          delete p[scope][name]
          store.set('presets2', p)
          drawPresets()
        }
        presets.append(b)
      }
      const name = el('input', 'field small')
      name.placeholder = 'New preset'
      name.maxLength = 18
      const save = () => {
        const n = name.value.trim()
        if (!n) return
        const p = store.get('presets2', {})
        p[scope] = p[scope] || {}
        p[scope][n] = snapshot()
        store.set('presets2', p)
        drawPresets()
      }
      name.onkeydown = (e) => e.key === 'Enter' && save()
      presets.append(name)
    }
    drawPresets()
  }

  // A profile is a snapshot of every setting on every connected device
  function screenProfiles(all) {
    $view.append(pageTitle('Profiles', 'Save the setup of all connected devices and bring it back in one click'))
    const profiles = store.get('profiles', [])
    const list = el('div', 'table')

    const maker = el('div', 'line static')
    const name = el('input', 'field')
    name.placeholder = 'Profile name'
    name.maxLength = 24
    const save = el('button', 'btn solid', 'Save current setup')
    const doSave = () => {
      const n = name.value.trim()
      if (!n) return name.focus()
      const data = {}
      for (const d of live) data[d.key] = Object.fromEntries(d.settings.filter(keeps).map((s) => [s.id, s.value]))
      store.set('profiles', profiles.filter((p) => p.name !== n).concat([{ name: n, data }]))
      draw(true)
    }
    save.onclick = doSave
    name.onkeydown = (e) => e.key === 'Enter' && doSave()
    maker.append(name, save)
    list.append(maker)

    for (const p of profiles) {
      const row = el('div', 'line static')
      const count = Object.keys(p.data).length
      const info = el('span', 'cell', count + (count === 1 ? ' device' : ' devices'))
      const apply = el('button', 'btn', 'Apply')
      apply.onclick = async () => {
        let done = 0
        for (const d of live) {
          const mine = p.data[d.key]
          if (!mine) continue
          for (const s of d.settings) {
            if (!keeps(s) || !(s.id in mine) || mine[s.id] === s.value) continue
            try {
              await s.write(mine[s.id])
              s.value = mine[s.id]
              remember(d.key, s.id, s.value)
            } catch (e) {}
          }
          done++
        }
        info.textContent = 'Applied to ' + done + ' of ' + count
      }
      const del = el('button', 'btn', 'Delete')
      del.onclick = () => {
        store.set('profiles', profiles.filter((x) => x !== p))
        draw(true)
      }
      row.append(el('span', 'cell name', p.name), info, apply, del)
      list.append(row)
    }
    $view.append(list)
  }

  function report() {
    const hex = (n) => '0x' + (n || 0).toString(16).padStart(4, '0')
    const lines = []
    for (const r of T.lastReport || []) {
      lines.push((r.name || 'unnamed') + '  ' + hex(r.pid))
      lines.push('  usages ' + r.usages.join(' ') + '   out ' + (r.out.join(',') || '-') + '   in ' + (r.in.join(',') || '-'))
      if (r.error) lines.push('  ' + r.error)
      for (const slot of Object.keys(r.slots)) lines.push('  slot ' + slot + ': ' + r.slots[slot])
    }
    if (!lines.length) lines.push('No Logitech HID interfaces are visible to the app')
    lines.push('', 'cameras: ' + (cameras.map((c) => c.name).join(', ') || 'none'))
    lines.push('headset sound devices: ' + (audioOnly.join(', ') || 'none'))
    return lines.join('\n')
  }

  // ---------- Flow ----------
  // One mouse and keyboard across computers. The network side lives in the main
  // process; this page arranges, pairs, and switches the devices when told to.

  const flowCfg = () => Object.assign({ on: true, cross: 'edge', clip: true, side: 'right', channels: {} }, store.get('flow', {}))
  let flowState = demo ? {
    me: { name: 'This PC', screens: [{ x: 0, y: 0, w: 3440, h: 1440, primary: true }, { x: 760, y: 1440, w: 1920, h: 550 }] },
    peers: [{ id: 'demo', name: 'MacBook Pro', kind: 'laptop', ip: '192.168.1.24', up: true, screens: [{ x: 0, y: 0, w: 1512, h: 982 }], channels: {} }],
    nearby: [], code: null,
  } : { me: { name: 'This PC', screens: [] }, peers: [], nearby: [], code: null }
  let flowNote = ''
  let flowAdding = false
  // pairing one more: show this computer's code and any unpaired ones nearby
  function startAdding() {
    flowAdding = true; flowNote = ''
    if (demo) flowState.code = '482917'
    else { window.tether.flowAsk(); window.tether.flowShowCode() }
    draw(true)
  }
  if (demo) {
    // other states of the screen, for screenshots: ?flow=nearby | code | offline | imac
    const v = new URLSearchParams(location.search).get('flow')
    const P = flowState.peers[0]
    if (v === 'nearby') { flowState.peers = []; flowState.nearby = [{ id: 'n1', name: 'Studio iMac', kind: 'imac' }] }
    if (v === 'code') { flowState.peers = []; flowState.code = '482917' }
    if (v === 'offline') P.up = false
    if (v === 'three' || v === 'adding') flowState.peers[0].channels = {}
    if (v === 'three') flowState.peers.push({ id: 'demo2', name: 'Studio iMac', kind: 'imac', ip: '192.168.1.31', up: true, screens: [{ x: 0, y: 0, w: 2560, h: 1440 }], channels: {} })
    if (v === 'adding') { flowAdding = true; flowState.code = '482917'; flowState.nearby = [{ id: 'n1', name: 'Studio iMac', kind: 'imac' }] }
    if (v === 'imac') Object.assign(P, { name: 'Studio iMac', kind: 'imac', ip: '192.168.1.31', screens: [{ x: 0, y: 0, w: 2560, h: 1440 }] })
  }

  // devices that can follow: anything with more than one Easy-Switch channel
  const hostOf = (d) => d.settings.find((x) => x.id === 'host')
  function flowDevices() {
    const seen = store.get('flowDevs', {})
    for (const d of live) {
      const h = hostOf(d)
      if (h && h.options.length > 1) seen[d.key] = { name: d.name, here: h.value }
    }
    store.set('flowDevs', seen)
    return Object.entries(seen).map(([key, v]) => ({ key, name: v.name, here: v.here, present: live.some((d) => d.key === key) }))
  }
  function flowTell() {
    if (demo || !window.tether.flowConfig) return
    window.tether.flowConfig(flowCfg())
    window.tether.flowDevices(flowDevices())
  }
  if (!demo && window.tether.onFlow) {
    window.tether.onFlow((ch, data) => {
      if (ch === 'flow-state') {
        if (data.peers.length > flowState.peers.length) flowAdding = false
        flowState = data
        if (data.pairError) flowNote = data.pairError
        if (current === 'flow' && !document.activeElement.matches('input')) draw(true)
      }
      if (ch === 'flow-switch') {
        // off to the other computer: each device goes to that computer's channel
        for (const d of live) {
          const h = hostOf(d)
          if (h && data[d.key] != null && data[d.key] !== h.value) h.write(data[d.key]).catch(() => {})
        }
      }
    })
    window.tether.flowAsk()
  }

  function screenFlow(all) {
    const f = flowCfg()
    const save = () => { store.set('flow', f); flowTell() }
    const st = flowState
    const peer = st.peers[0] || null
    $view.append(pageTitle('Flow', 'One mouse and keyboard across your computers'))
    // nothing paired and nobody around yet: how to get there
    const empty = demo ? new URLSearchParams(location.search).get('flow') === 'empty' : !st.peers.length && !st.nearby.length
    if (empty) return flowSetup(st)
    const wrap = el('div', 'flow')

    // ---- the arranger: each computer drawn as what it is, the other one at the edge you cross ----
    const stage = el('div', 'stage')
    const layer = el('div', 'layer')
    stage.append(layer)
    const SW = 620, SH = 260
    const ratio = (list) => {
      const d = (list || []).find((x) => x.primary) || (list || [])[0]
      return d ? Math.min(Math.max(d.w / d.h, 1.3), 2.6) : 16 / 10
    }
    // a computer as line art, one stroke weight, no fills: monitor on a stand, a laptop, or an all-in-one
    // returns the element and where its screen sits inside it
    const art = (kind, r, label, sub, cls) => {
      const sw = kind === 'laptop' ? 214 : Math.min(290, 165 * r), sh = sw / r
      const base = kind === 'laptop' ? 16 : 40
      const W = kind === 'laptop' ? sw + 36 : sw, H = sh + base
      const sx = (W - sw) / 2, cx = W / 2, chin = kind === 'imac' ? 22 : 8
      const ns = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('viewBox', `-2 -2 ${W + 4} ${H + 4}`); svg.setAttribute('width', W + 4); svg.setAttribute('height', H + 4)
      let parts = `<rect class="out" x="${sx}" y="0" width="${sw}" height="${sh}" rx="${kind === 'laptop' ? 10 : 8}"/>` +
        `<rect class="in" x="${sx + 8}" y="8" width="${sw - 16}" height="${sh - 8 - chin}" rx="3"/>`
      if (kind === 'laptop') {
        parts += `<circle class="in" cx="${cx}" cy="4.2" r="1.1"/>` +
          // the deck, seen from the front: a thin slab a little wider than the lid, with the thumb notch
          `<path class="out" d="M${1} ${sh + 2} H${W - 1} Q${W} ${sh + 2} ${W - 2} ${sh + 6} L${W - 9} ${sh + base - 2} Q${W - 11} ${sh + base} ${W - 14} ${sh + base} H14 Q11 ${sh + base} 9 ${sh + base - 2} L2 ${sh + 6} Q0 ${sh + 2} 1 ${sh + 2} Z"/>` +
          `<path class="in" d="M${cx - 22} ${sh + 2} v2 q0 2.5 2.5 2.5 h39 q2.5 0 2.5 -2.5 v-2"/>`
      } else if (kind === 'imac') {
        parts += `<path class="out" d="M${cx - 16} ${sh} L${cx - 22} ${sh + base - 5} M${cx + 16} ${sh} L${cx + 22} ${sh + base - 5}"/><rect class="out" x="${cx - 36}" y="${sh + base - 5}" width="72" height="4" rx="2"/>`
      } else {
        // neck and foot of the stand
        parts += `<path class="out" d="M${cx - 9} ${sh} V${sh + base - 7} M${cx + 9} ${sh} V${sh + base - 7}"/>` +
          `<rect class="out" x="${cx - sw * .2}" y="${sh + base - 7}" width="${sw * .4}" height="6" rx="3"/>`
      }
      svg.innerHTML = parts
      const box = el('div', 'pc ' + cls)
      box.append(svg)
      const cap = el('div', 'pc-cap')
      cap.append(el('b', null, label), el('span', null, sub))
      box.append(cap)
      box.style.width = W + 4 + 'px'
      return { box, W: W + 4, H: H + 4, screen: { x: sx + 2, y: 2, w: sw, h: sh } }
    }
    const meKind = st.me.kind || 'desktop'
    const res = (list) => { const d = (list || []).find((x) => x.primary) || (list || [])[0]; return d ? d.w + ' × ' + d.h : '' }
    const mine = art(meKind, ratio(st.me.screens), demo ? 'This PC' : st.me.name, 'This computer' + (res(st.me.screens) ? ' · ' + res(st.me.screens) : ''), 'here')
    layer.append(mine.box)

    // which edge leads to each paired computer; the first one keeps the side it had before
    const SIDES = ['right', 'left', 'top', 'bottom']
    f.sides = f.sides || {}
    let fresh = false
    for (const p of st.peers) {
      if (f.sides[p.id]) continue
      const taken = st.peers.map((q) => f.sides[q.id]).filter(Boolean)
      f.sides[p.id] = !taken.includes(f.side) ? f.side : SIDES.find((x) => !taken.includes(x))
      fresh = true
    }
    if (fresh) save()
    const free = () => SIDES.find((x) => !st.peers.some((p) => f.sides[p.id] === x))
    const full = st.peers.length >= 2
    const adding = flowAdding || !st.peers.length

    const theirs = st.peers.map((p) => {
      const a = art(p.kind || 'desktop', ratio(p.screens), p.name, p.up ? 'Connected' : 'Not reachable', 'peer' + (p.up ? '' : ' off'))
      const edge = el('i', 'edge')
      layer.append(a.box, edge)
      return Object.assign(a, { p, edge })
    })
    // an empty place for one more, on a free edge
    let ghost = null
    if (!full && st.peers.length) {
      ghost = art('desktop', 16 / 10, 'Add computer', adding ? 'Waiting for it to pair' : 'Pair one more', 'ghost' + (adding ? ' wait' : ''))
      ghost.box.onclick = () => startAdding()
      layer.append(ghost.box)
    }

    const GAP = 64
    // positions inside the layer, lined up by the middle of their screens
    const spot = (side, t) => {
      const m = mine.screen
      const midY = m.y + m.h / 2 - t.screen.h / 2 - t.screen.y, midX = mine.W / 2 - t.W / 2
      return ({
        right: [mine.W + GAP, midY], left: [-GAP - t.W, midY],
        top: [midX, -GAP - t.H - 26], bottom: [midX, mine.H + 26 + GAP],
      })[side]
    }
    const place = () => {
      mine.box.style.left = '0px'; mine.box.style.top = '0px'
      let x0 = 0, y0 = 0, x1 = mine.W, y1 = mine.H + 34
      const put = (t, side) => {
        const [px, py] = spot(side, t)
        t.box.style.left = px + 'px'; t.box.style.top = py + 'px'
        x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px + t.W); y1 = Math.max(y1, py + t.H + 34)
      }
      const m = mine.screen
      for (const t of theirs) {
        const side = f.sides[t.p.id]
        put(t, side)
        // the edge you cross, drawn on this computer's own screen
        const e = { right: [m.x + m.w - 1.5, m.y + 12, 2.5, m.h - 24], left: [m.x - 1, m.y + 12, 2.5, m.h - 24], top: [m.x + 14, m.y - 1, m.w - 28, 2.5], bottom: [m.x + 14, m.y + m.h - 1.5, m.w - 28, 2.5] }[side]
        t.edge.style.cssText = `left:${e[0]}px;top:${e[1]}px;width:${e[2]}px;height:${e[3]}px;opacity:${f.on && t.p.up ? 1 : .2}`
      }
      if (ghost) put(ghost, free())
      // shrink the whole group to fit when there are three
      const k = Math.min(1, SW / (x1 - x0), SH / (y1 - y0))
      layer.style.transform = `translate(${SW / 2}px, ${SH / 2 + 4}px) scale(${k}) translate(${-(x0 + x1) / 2}px, ${-(y0 + y1) / 2}px)`
      layer.style.setProperty('--up', Math.min(1 / k, 1.45))
    }
    for (const t of theirs) {
      const b = t.box
      // drag it to another side of this computer; one already there swaps with it
      b.onpointerdown = (e) => {
        b.setPointerCapture(e.pointerId)
        const k = b.getBoundingClientRect().width / b.offsetWidth || 1
        const x0 = e.clientX, y0 = e.clientY, l0 = b.offsetLeft, t0 = b.offsetTop
        b.classList.add('lift')
        b.onpointermove = (m) => { b.style.left = l0 + (m.clientX - x0) / k + 'px'; b.style.top = t0 + (m.clientY - y0) / k + 'px' }
        b.onpointerup = () => {
          b.onpointermove = b.onpointerup = null
          b.classList.remove('lift')
          const x = b.offsetLeft + t.W / 2 - mine.W / 2, y = b.offsetTop + t.H / 2 - mine.H / 2
          const side = Math.abs(x) / mine.W > Math.abs(y) / mine.H ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'bottom' : 'top')
          const other = st.peers.find((p) => p.id !== t.p.id && f.sides[p.id] === side)
          if (other) f.sides[other.id] = f.sides[t.p.id]
          f.sides[t.p.id] = side
          if (st.peers[0] && st.peers[0].id === t.p.id) f.side = side
          save(); place()
        }
      }
    }
    place()
    const left = el('div', 'flow-left')
    left.append(stage, el('p', 'stage-hint', st.peers.length ? 'Drag a computer to the edge you cross to reach it' : 'Pair a computer to place it here'))

    // ---- computers ----
    const comp = el('div', 'flow-comp')
    const head = el('div', 'fsub fhead')
    head.append(el('span', null, 'Computers'))
    if (st.peers.length && !full) {
      const add = el('button', 'fadd' + (adding ? ' on' : ''), adding ? 'Cancel' : 'Add computer')
      add.onclick = () => { if (adding) { flowAdding = false; flowNote = ''; draw(true) } else startAdding() }
      head.append(add)
    }
    comp.append(head)
    const crow = (name, hint, ...end) => {
      const r = el('div', 'frow')
      const t = el('div', 'ftext')
      t.append(el('span', 'fname', name), el('span', 'fhint', hint))
      r.append(t, ...end)
      comp.append(r)
      return r
    }
    for (const p of st.peers) {
      const dot = el('span', 'status' + (p.up ? '' : ' off'))
      dot.append(el('i'), document.createTextNode(p.up ? 'Connected' : 'Not reachable'))
      const un = el('button', 'btn', 'Unpair')
      un.onclick = () => {
        delete f.sides[p.id]; if (f.chans) delete f.chans[p.id]; save()
        if (demo) { flowState.peers = flowState.peers.filter((x) => x !== p); draw(true) } else window.tether.flowUnpair(p.id)
      }
      crow(p.name, (p.ip || 'Same network') + ' · ' + { right: 'Right', left: 'Left', top: 'Above', bottom: 'Below' }[f.sides[p.id]], dot, un)
    }
    if (adding && !full) {
      for (const n of st.nearby) {
        // a computer running Logicore that is not paired yet: type the code it shows
        const code = el('input', 'field fcodein')
        code.placeholder = 'Code'
        code.maxLength = 7
        code.inputMode = 'numeric'
        const go = el('button', 'btn solid', 'Pair')
        go.onclick = () => { flowNote = 'Pairing'; window.tether.flowJoin(n.id, code.value); draw(true) }
        code.onkeydown = (e) => { if (e.key === 'Enter') go.click() }
        crow(n.name, 'Type the code shown on ' + n.name, code, go)
      }
      if (st.code) {
        crow('Pair a computer', 'Type this code on the other computer within two minutes', el('span', 'fcode', st.code.slice(0, 3) + ' ' + st.code.slice(3)))
      } else {
        const show = el('button', st.nearby.length ? 'btn' : 'btn solid', 'Show code')
        show.onclick = () => { flowNote = ''; if (demo) { flowState.code = String(Math.floor(100000 + Math.random() * 900000)); draw(true) } else window.tether.flowShowCode() }
        crow('Pair a computer', flowNote || 'Logicore must be open on both, on the same network', show)
      }
    }
    if (full) comp.append(el('p', 'stage-hint', 'Two other computers is the most, one per free Easy-Switch channel'))
    left.append(comp)

    // ---- settings and the devices that follow ----
    const right = el('div', 'flow-right')
    const row = (label, hint, control) => {
      const r = el('div', 'frow')
      const t = el('div', 'ftext')
      t.append(el('span', 'fname', label))
      if (hint) t.append(el('span', 'fhint', hint))
      r.append(t, control)
      right.append(r)
    }
    const tog = (key) => {
      const t = el('button', 'tog' + (f[key] ? ' on' : ''))
      t.append(el('i'))
      t.onclick = () => { f[key] = !f[key]; t.classList.toggle('on', f[key]); save(); place() }
      return t
    }
    const seg = (options, value, onPick) => {
      const box = el('div', 'seg')
      for (const [v, label] of options) {
        const b = el('button', v === value ? 'on' : '', label)
        b.onclick = () => { box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); onPick(v) }
        box.append(b)
      }
      return box
    }
    row('Flow', 'Move to the other computer at the screen edge', tog('on'))
    row('Cross over', null, seg([['edge', 'At the edge'], ['ctrl', 'Holding Ctrl']], f.cross, (v) => { f.cross = v; save() }))
    row('Share clipboard', 'Copy on one, paste on the other', tog('clip'))

    const targets = st.peers.length ? st.peers : [{ id: '', name: 'Other', channels: {} }]
    // a column per computer, named once above the channels
    const dh = el('div', 'fsub fdevhead')
    dh.append(el('span', null, 'Devices that follow'))
    const cols = el('div', 'fcols')
    for (const p of targets) cols.append(el('span', null, p.name.split(' ')[0]))
    dh.append(cols)
    right.append(dh)
    const follow = demo
      ? all.filter((r) => !r.cam && /^(MX|Craft)/.test(r.name)).map((r) => ({ key: r.key, name: r.name, here: 0, present: true }))
      : flowDevices()
    if (!follow.length) right.append(el('p', 'stage-hint', 'Devices with Easy-Switch show up here once connected'))
    f.chans = f.chans || {}
    for (const d of follow) {
      const fr = el('div', 'frow dev' + (d.present ? '' : ' away'))
      fr.append(T.picture(d.name, 'mini', String(d.key).split(':')[0])) // a device key is kind:name
      const t = el('div', 'ftext')
      t.append(el('span', 'fname', d.name), el('span', 'fhint', d.present ? 'Here on channel ' + (d.here + 1) : 'On another computer'))
      fr.append(t)
      // one channel per computer: what it told us, else the free channels in turn
      const spare = [1, 2, 3].filter((c) => c !== d.here + 1)
      targets.forEach((p, i) => {
        const told = p.channels && p.channels[d.key] != null ? p.channels[d.key] + 1 : null
        const ch = (f.chans[p.id] || {})[d.key] || told || (i === 0 && f.channels[d.key]) || spare[i]
        fr.append(seg([[1, '1'], [2, '2'], [3, '3']], ch, (v) => {
          if (!p.id) f.channels[d.key] = v
          else (f.chans[p.id] = f.chans[p.id] || {})[d.key] = v
          save()
        }))
      })
      right.append(fr)
    }

    wrap.append(left, right)
    $view.append(wrap)
  }

  function flowSetup(st) {
    const box = el('div', 'fsetup')
    const head = el('div', 'fs-head')
    const radar = el('span', 'fs-radar')
    radar.append(el('i'), el('i'), el('i'))
    const ht = el('div')
    ht.append(el('h3', null, 'Looking for your other computers'), el('p', null, 'Nothing found on this network yet'))
    head.append(radar, ht)
    const steps = el('div', 'fs-steps')
    for (const [icon, title, text] of [
      ['get', 'Install Logicore on the other computer', 'Mac or Windows, the same version as here'],
      ['mouse', 'Pair your mouse and keyboard to it', 'On a free Easy-Switch channel'],
      ['wifi', 'Join the same network', 'Wi-Fi or cable, as long as both are on one network'],
      ['switchon', 'Open Flow on both computers', 'They find each other here within seconds'],
    ]) {
      const s = el('div', 'fs-step')
      const ring = el('span', 'fs-ic')
      ring.append(T.art(icon))
      s.append(ring, el('b', null, title), el('span', null, text))
      steps.append(s)
    }
    const acts = el('div', 'fs-acts')
    const again = el('button', 'btn solid', 'Look again')
    again.onclick = () => { radar.classList.remove('go'); void radar.offsetWidth; radar.classList.add('go'); if (!demo) window.tether.flowAsk() }
    const code = el('button', 'btn', st.code ? 'Code ' + st.code.slice(0, 3) + ' ' + st.code.slice(3) : 'Show pairing code')
    code.onclick = () => { if (demo) { flowState.code = '482917'; code.textContent = 'Code 482 917' } else window.tether.flowShowCode() }
    acts.append(again, code)
    const help = el('p', 'fs-help', /Mac/.test(navigator.platform)
      ? 'Still nothing? Allow Logicore to find devices on your local network in System Settings, Privacy and Security'
      : 'Still nothing? Allow Logicore through Windows Firewall on private networks')
    box.append(head, steps, acts, help)
    $view.append(box)
  }

  function screenSettings(all) {
    $view.append(pageTitle('Settings'))
    const list = el('div', 'table')
    const line = (label, hint, control) => {
      const row = el('div', 'line static')
      const text = el('span', 'cell name', label)
      row.append(text, el('span', 'cell', hint), control)
      list.append(row)
    }

    const t = el('button', 'tog' + (store.get('reapply', true) ? ' on' : ''))
    t.append(el('i'))
    t.onclick = () => {
      store.set('reapply', !store.get('reapply', true))
      t.classList.toggle('on', store.get('reapply', true))
    }
    line('Restore my settings on connect', 'Puts back what you set here when a device wakes up', t)

    const copy = el('button', 'btn', 'Copy report')
    const text = report()
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text)
        copy.textContent = 'Copied'
      } catch (e) {
        copy.textContent = 'Select and copy'
      }
    }
    line('Diagnostics', 'Everything the app can see, for when a device is missing', copy)

    // the version, and a way to look for a new one now
    const up = T.update
    if (up && up.available()) {
      const btn = el('button', 'btn', 'Check for updates')
      const hint = el('span', 'cell')
      const row = el('div', 'line static')
      row.append(el('span', 'cell name', 'Version ' + (up.version() || '')), hint, btn)
      list.append(row)
      // painted on every change until the page is redrawn and the row is gone
      let stop = null
      const paint = () => {
        if (stop && !row.isConnected) return stop()
        row.firstChild.textContent = 'Version ' + (up.version() || '')
        const f = up.found()
        hint.textContent = up.status() || 'Logicore looks for new versions every few hours'
        btn.textContent = up.installing() ? 'Updating' : f ? 'Update to ' + f.version : up.status() === 'Checking' ? 'Checking' : 'Check for updates'
        btn.classList.toggle('solid', !!f && !up.installing())
        btn.disabled = up.installing() || up.status() === 'Checking'
      }
      btn.onclick = () => (up.found() ? up.install() : up.check())
      paint()
      stop = up.watch(paint)
    }
    $view.append(list, el('pre', 'report', text))
  }

  // ---------- boot ----------

  if (navigator.hid && !demo) {
    // something plugged in or woke up: have the main process look, it can hand over new interfaces
    const plugged = () => (window.tether && window.tether.look ? window.tether.look() : refresh(false))
    navigator.hid.addEventListener('connect', plugged)
    navigator.hid.addEventListener('disconnect', () => refresh(false))
  }
  if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => refresh(false))

  // devices wake up and drop off on their own, so keep looking quietly
  setInterval(() => {
    if (!dragging && !document.hidden) refresh(false)
  }, 15000)

  T.onChanged = (dev) => {
    if (current === 'dev:' + dev.key && !dragging) draw(true)
  }
  // the main process calls this with a click's worth of permission, so new devices
  // turn up on their own instead of waiting for "Scan for new devices"
  window.lookForNew = () => refresh(true, false)
  if (T.onboard) T.onboard.listen() // spare keys from PRO mouse buttons with macros on them
  // a receiver says a device just linked up: scan right away instead of waiting
  let linkWait
  T.onLink = () => { clearTimeout(linkWait); linkWait = setTimeout(() => refresh(false), 300) }
  T.go = go // used by the screenshot helper
  T.all = roster
  draw(true)
  // in the app the main process starts the first scan the moment the page is up
  if (demo || !window.tether || !window.tether.look) refresh(false)
})()
