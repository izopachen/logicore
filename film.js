// Development only: records a scripted walk through the app with simulated devices.
// electron . --demo --q-only="Craft,MX Master 4" --film=<folder>
const fs = require('fs')
const path = require('path')

module.exports = function film(win, dir, app) {
  fs.mkdirSync(dir, { recursive: true })
  const js = (code) => win.webContents.executeJavaScript(code)
  // everything runs this many times slower while filming, so no frame is missed
  const SLOW = +(process.argv.find((a) => a.startsWith('--slow=')) || '--slow=1').slice(7)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  let running = true
  const PNG = process.argv.includes('--png')
  // a wider capture with the page pushed right, so whatever sits left of the window (the zoomed keyboard) is kept
  const EXTRA = 600
  const widen = async () => {
    if (process.argv.includes('--narrow')) return // the app exactly as it looks, at its own size
    win.setContentSize(1340 + EXTRA, 756); await wait(500)
    await js(`(() => { const st = document.createElement('style'); st.textContent = 'body { width: 1340px !important; transform: translateX(${EXTRA}px); } .view, .split, .left, .prod, .hero, main { overflow: visible !important; } .sky { display: none !important; } html, body { background: #08090b !important; }'; document.head.append(st) })()`)
    await wait(500)
  }
  let sampling = false
  const frames = []

  async function capture() {
    const t0 = Date.now()
    while (running) {
      const img = await win.webContents.capturePage()
      const name = 'f' + String(frames.length).padStart(5, '0') + (PNG ? '.png' : '.jpg')
      fs.writeFileSync(path.join(dir, name), PNG ? img.toPNG() : img.toJPEG(process.argv.includes('--fine') ? 98 : 95))
      frames.push([name, (Date.now() - t0) / SLOW, sampling ? await js(`(() => { const o = {}; document.querySelectorAll('.row').forEach((r) => { const i = r.querySelector('input[type=range]'), l = r.querySelector('.lbl'); if (i && l) o[l.textContent.trim()] = +i.value }); return JSON.stringify(o) })()`) : null])
    }
    let list = ''
    for (let i = 0; i < frames.length; i++) {
      const next = i + 1 < frames.length ? frames[i + 1][1] : frames[i][1] + 100
      list += "file '" + frames[i][0] + "'\nduration " + ((next - frames[i][1]) / 1000).toFixed(3) + '\n'
    }
    fs.writeFileSync(path.join(dir, 'frames.txt'), list)
    fs.writeFileSync(path.join(dir, 'marks.json'), JSON.stringify({ marks, times: frames.map((f) => f[1]), cam: frames.map((f) => f[2] && JSON.parse(f[2])) }))
    app.quit()
  }

  // a stand-in webcam: a drawn picture that answers the same controls a C920 offers
  const fakeCam = `
    (() => {
      const S = ${SLOW}
      if (S !== 1) {
        const st = window.setTimeout; window.setTimeout = (f, ms, ...a) => st(f, (ms || 0) * S, ...a)
        const pn = performance.now.bind(performance); performance.now = () => pn() / S
        const slow = () => { document.getAnimations().forEach((a) => { if (a.playbackRate !== 1 / S) a.playbackRate = 1 / S }); requestAnimationFrame(slow) }
        slow()
      }
      const T = window.T
      const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720
      const g = cv.getContext('2d')
      const v = window.CAMV = { zoom: 100, pan: 0, tilt: 0, focusDistance: 0, exposureTime: 250, brightness: 128, contrast: 128, saturation: 128, sharpness: 128, colorTemperature: 4000 }
      // the room is painted once; the controls only move, scale and tone that picture
      const room = document.createElement('canvas'); room.width = 1680; room.height = 1120
      const q = room.getContext('2d')
      q.translate(200, 200)
      const wall = q.createLinearGradient(0, 0, 1280, 720); wall.addColorStop(0, '#2c3038'); wall.addColorStop(1, '#15171b')
      q.fillStyle = wall; q.fillRect(-200, -200, 1680, 1120)
      q.filter = 'blur(26px)'
      q.fillStyle = '#c9d6e6'; q.fillRect(90, 110, 250, 330)
      q.fillStyle = '#20232a'; q.fillRect(208, 90, 14, 370); q.fillRect(70, 268, 290, 12)
      const lamp = q.createRadialGradient(1010, 300, 10, 1010, 300, 260)
      lamp.addColorStop(0, 'rgba(255,196,128,.95)'); lamp.addColorStop(1, 'rgba(255,196,128,0)')
      q.fillStyle = lamp; q.fillRect(700, 0, 620, 620)
      q.fillStyle = '#0b0c0e'; q.fillRect(-200, 590, 1680, 400)
      q.fillStyle = '#3a3f49'; q.fillRect(470, 210, 330, 16)
      q.fillStyle = '#566070'; q.fillRect(500, 150, 38, 60); q.fillRect(548, 128, 30, 82); q.fillRect(590, 160, 54, 50)
      const draw = () => {
        g.setTransform(1, 0, 0, 1, 0, 0); g.filter = 'none'
        g.fillStyle = '#0d0e11'; g.fillRect(0, 0, 1280, 720)
        const z = v.zoom / 100
        g.translate(640 + v.pan / 400, 360 + v.tilt / 400); g.scale(z, z); g.translate(-640, -360)
        g.filter = 'brightness(' + (0.45 + v.brightness / 232) + ') contrast(' + (0.5 + v.contrast / 256) + ') saturate(' + v.saturation / 128 + ')'
        g.drawImage(room, -200, -200)
      }
      draw()
      const stream = cv.captureStream(30)
      const R = (id, group, label, min, max, step, auto) => ({
        id, group, label, type: 'range', min, max, step, value: v[id], format: (x) => String(Math.round(x)),
        write: async (x) => { v[id] = x; draw() },
        auto: auto ? { on: true, write: async () => {} } : null,
      })
      let made = []
      let fmt = { w: 1920, h: 1080, fps: 30 }
      Object.assign(T.camera, {
        list: async () => T.demoCams(),
        start: async (id, video, format) => { if (format) fmt = format; video.srcObject = stream; return T.camera.controls() },
        stop() {},
        controls() {
          return (made = [
            R('zoom', 'Lens', 'Zoom', 100, 500, 1), R('pan', 'Lens', 'Pan', -36000, 36000, 3600), R('tilt', 'Lens', 'Tilt', -36000, 36000, 3600),
            R('focusDistance', 'Lens', 'Focus', 0, 250, 5, true), R('exposureTime', 'Lens', 'Exposure', 3, 2047, 1, true),
            R('brightness', 'Image', 'Brightness', 0, 255, 1), R('contrast', 'Image', 'Contrast', 0, 255, 1),
            R('saturation', 'Image', 'Saturation', 0, 255, 1), R('sharpness', 'Image', 'Sharpness', 0, 255, 1),
            R('colorTemperature', 'Image', 'White balance', 2000, 6500, 1, true),
          ])
        },
        defaults: () => Object.fromEntries(made.map((s) => [s.id, { auto: !!s.auto, value: s.id === 'zoom' ? s.min : Math.round((s.min + s.max) / 2) }])),
        formats: () => ({ w: fmt.w, h: fmt.h, fps: fmt.fps, sizes: [[1920, 1080], [1280, 720], [960, 540], [640, 360]], rates: [30, 24, 15] }),
        info: () => fmt.w + ' × ' + fmt.h + '  ' + fmt.fps + ' fps',
      })
      T.demoCams = () => [{ id: 'c920', name: 'HD Pro Webcam C920' }]
      const pic = T.picture
      T.picture = (name, cls) => {
        if (!/c920/i.test(name)) return pic(name, cls)
        const box = document.createElement('div'); box.className = 'pic ' + (cls || '')
        const img = document.createElement('img'); img.alt = ''; img.draggable = false; img.src = 'img/_film_c920.webp'
        box.append(img); return box
      }
    })()`

  const setup = `
    (() => {
      const st = document.createElement('style')
      st.textContent = \`
        #cur { position: fixed; left: 0; top: 0; z-index: 99; width: 22px; height: 22px; pointer-events: none; transition: transform .6s cubic-bezier(.3,.7,.2,1); transform: translate(660px, 470px); }
        #cur.down svg { transform: scale(.82); }
        #cur svg { transition: transform .12s; transform-origin: 0 0; filter: drop-shadow(0 2px 4px rgba(0,0,0,.6)); }
        #cap { position: fixed; left: 44px; bottom: 26px; z-index: 98; pointer-events: none; transition: opacity .3s, transform .3s; }
        #cap.off { opacity: 0; transform: translateY(8px); }
        #cap b { display: block; font: 600 26px Outfit, sans-serif; letter-spacing: -.01em; color: #fff; }
        #cap span { display: block; margin-top: 4px; font: 400 14px Outfit, sans-serif; color: #b3b6bd; }
      \`
      document.head.append(st)
      const cur = document.createElement('div'); cur.id = 'cur'
      cur.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M2 1.500 2 17.500 6.400 13.600 9.300 20 12 18.800 9.200 12.600 15 12.300Z" fill="#fff" stroke="#000" stroke-width="1"/></svg>'
      const cap = document.createElement('div'); cap.id = 'cap'; cap.className = 'off'
      cap.innerHTML = '<b></b><span></span>'
      document.body.append(cur, cap)
      const F = (window.F = {})
      const find = (sel, text) => [...document.querySelectorAll(sel)].find((n) => !text || n.textContent.trim().startsWith(text))
      F.find = find
      F.at = (el, dx) => { const r = el.getBoundingClientRect(); return [r.left + (dx == null ? r.width / 2 : dx), r.top + r.height / 2] }
      F.to = (x, y, ms) => { cur.style.transitionDuration = (ms || 600) + 'ms'; cur.style.transform = 'translate(' + x + 'px,' + y + 'px)' }
      F.goto = (sel, text, ms) => { const el = find(sel, text); if (!el) return false; const [x, y] = F.at(el); F.to(x, y, ms); return true }
      F.unhover = () => { document.querySelectorAll('.row').forEach((r) => r.dispatchEvent(new MouseEvent('mouseleave'))); document.querySelectorAll('.lit').forEach((r) => r.classList.remove('lit')) }
      F.hover = (sel, text) => {
        F.unhover(); const el = find(sel, text); if (!el) return
        el.dispatchEvent(new MouseEvent('mouseenter')); el.classList.add('lit')
        const box = el.closest('.rows'); if (!F.follow || !box) return
        const r = el.getBoundingClientRect(), b = box.getBoundingClientRect()
        const want = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + (r.top - b.top) - b.height * .42))
        const from = box.scrollTop, t0 = performance.now()
        const go = () => { const k = Math.min((performance.now() - t0) / 420, 1); box.scrollTop = from + (want - from) * (1 - Math.pow(1 - k, 3)); if (k < 1) requestAnimationFrame(go) }
        go()
      }
      F.click = (sel, text) => { const el = find(sel, text); if (!el) return false; cur.classList.add('down'); setTimeout(() => cur.classList.remove('down'), 160); el.click(); return true }
      F.cap = (title, sub) => { cap.classList.add('off'); setTimeout(() => { cap.querySelector('b').textContent = title; cap.querySelector('span').textContent = sub || ''; cap.classList.remove('off') }, 300) }
      F.slide = (rowText, to, ms) => new Promise((done) => {
        const row = find('.row', rowText); const input = row.querySelector('input[type=range]')
        const from = (input.value - input.min) / (input.max - input.min); const r = input.getBoundingClientRect(); const t0 = performance.now()
        const tick = () => {
          const now = performance.now()
          const k = Math.min((now - t0) / ms, 1); const e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
          const f = from + (to - from) * e
          input.value = Math.round((+input.min + f * (input.max - input.min)) / (input.step || 1)) * (input.step || 1)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          cur.style.transitionDuration = '0ms'; cur.style.transform = 'translate(' + (r.left + 9 + f * (r.width - 18)) + 'px,' + (r.top + r.height / 2) + 'px)'
          if (k < 1) requestAnimationFrame(tick); else { input.dispatchEvent(new Event('change', { bubbles: true })); done() }
        }
        const [x, y] = [r.left + 9 + from * (r.width - 18), r.top + r.height / 2]; F.to(x, y, 500); setTimeout(() => requestAnimationFrame(tick), 550)
      })
      F.tab = (title) => find('.tabs button[title="' + title + '"]')
      F.gotab = (title) => { const [x, y] = F.at(F.tab(title)); F.to(x, y) }
      F.drop = (rowText) => { const h = find('.row', rowText).querySelector('.drop-head'); const [x, y] = F.at(h); F.to(x, y); window.H = h }
    })()`

  // [what to run in the page, how long to hold afterwards]
  const steps = [
    [`F.cap('One app for your Logitech devices', 'Keyboard, mouse and webcam in one place')`, 1600],

    [`F.cap('Craft keyboard', 'Every function key, shown on the keyboard')`, 100],
    [`F.goto('.unit', 'CRAFT') || F.goto('.unit', 'Craft')`, 650], [`F.click('.unit', 'CRAFT') || F.click('.unit', 'Craft')`, 1200],
    [`F.gotab('Keys')`, 650], [`F.tab('Keys').click()`, 1100],
    [`F.goto('.row .lbl', 'Show Desktop'); F.hover('.row', 'Show Desktop')`, 750],
    [`F.goto('.row .lbl', 'Play'); F.hover('.row', 'Play')`, 750],
    [`F.drop('Play')`, 600], [`H.click()`, 800], [`F.goto('.drop-menu.open button', 'Copy')`, 500], [`F.click('.drop-menu.open button', 'Copy')`, 900], [`F.unhover()`, 100],
    [`F.cap('Backlight and crown', 'Brightness, and what the dial does')`, 100],
    [`F.gotab('Backlight')`, 600], [`F.tab('Backlight').click()`, 800],
    [`F.goto('.seg button', 'Manual')`, 500], [`F.click('.seg button', 'Manual')`, 400], [`F.slide('Brightness', .85, 800)`, 300],
    [`F.gotab('Crown')`, 600], [`F.tab('Crown').click()`, 1000],

    [`F.goto('#back')`, 600], [`F.click('#back')`, 800],
    [`F.cap('MX Master 4', 'DPI presets, button mapping and gestures')`, 100],
    [`F.goto('.unit', 'MX MASTER 4') || F.goto('.unit', 'MX Master 4')`, 650], [`F.click('.unit', 'MX MASTER 4') || F.click('.unit', 'MX Master 4')`, 1200],
    [`F.slide('DPI', .42, 1000)`, 200], [`F.goto('.chip.add')`, 500], [`F.click('.chip.add')`, 700],
    [`F.gotab('Buttons')`, 650], [`F.tab('Buttons').click()`, 900],
    [`F.goto('.row .lbl', 'Forward'); F.hover('.row', 'Forward')`, 700],
    [`F.goto('.row .lbl', 'Gesture button'); F.hover('.row', 'Gesture button')`, 700],
    [`F.drop('Gesture button')`, 600], [`H.click()`, 800], [`F.goto('.drop-menu.open button', 'Gestures')`, 500], [`F.click('.drop-menu.open button', 'Gestures')`, 1200], [`F.unhover()`, 100],
    [`F.cap('Actions Ring', 'Eight shortcuts around the cursor')`, 100],
    [`F.gotab('Actions Ring')`, 650], [`F.tab('Actions Ring').click()`, 900],
    [`F.goto('.btn', 'Show ring')`, 600], [`F.click('.btn', 'Show ring')`, 800], [`F.goto('.ring-veil .ring button:nth-child(3)')`, 800],
    [`F.click('.ring-veil .ring button:nth-child(3)')`, 250], [`(() => { const v = document.querySelector('.ring-veil'); if (v) v.remove() })()`, 300],

    [`F.goto('#back')`, 600], [`F.click('#back')`, 800],
    [`F.cap('C920 webcam', 'Zoom, focus, picture and stream settings')`, 100],
    [`F.goto('.unit', 'HD PRO') || F.goto('.unit', 'HD Pro')`, 650], [`F.click('.unit', 'HD PRO') || F.click('.unit', 'HD Pro')`, 1500],
    [`F.slide('Zoom', .1, 1000)`, 300],
    [`F.gotab('Image')`, 600], [`F.tab('Image').click()`, 800],
    [`F.slide('Brightness', .68, 800)`, 300],
    [`F.gotab('Stream')`, 600], [`F.tab('Stream').click()`, 800],
    [`F.drop('Resolution')`, 600], [`H.click()`, 900], [`F.goto('.drop-menu.open button', '1280')`, 500], [`F.click('.drop-menu.open button', '1280')`, 1100],

    [`F.cap('Logicore', 'Only what is connected')`, 100],
    [`F.goto('#back')`, 600], [`F.click('#back')`, 1900],
  ]

  // short loops of the app itself in motion, without the pointer, to play inside the showcase
  const marks = {}
  async function seqs() {
    await widen()
    await js(setup)
    await js(`document.getElementById('cur').style.display = 'none'; document.getElementById('cap').style.display = 'none'`)
    capture()
    const mark = (name, i) => { (marks[name] = marks[name] || [])[i] = frames.length }
    const run = async (code, hold) => { await js(code); await wait(hold * SLOW) }
    const unit = (t) => `[...document.querySelectorAll('.unit')].find((u) => u.textContent.toLowerCase().includes('${t}')).click()`
    const cycle = async (name, rows, hold) => {
      await run(`F.hover('.row', '${rows[0]}')`, hold + 300)
      mark(name, 0)
      for (const r of rows.slice(1).concat(rows[0])) await run(`F.hover('.row', '${r}')`, hold)
      mark(name, 1)
      await run(`F.unhover()`, 200)
    }
    // --part=buttons|keys|camera records just that one, so a large recording fits in one go
    const PART = (process.argv.find((a) => a.startsWith('--part=')) || '').slice(7)
    const want = (p) => !PART || PART === p
    if (want('buttons')) {
      await run(unit('master 4'), 1300)
      await run(`F.tab('Buttons').click()`, 1100)
      // every tab in turn, from Buttons round to Buttons again
      const titles = JSON.parse(await js(`JSON.stringify([...document.querySelectorAll('.tabs button')].map((b) => b.title))`))
      const b0 = titles.indexOf('Buttons'), order = titles.slice(b0 + 1).concat(titles.slice(0, b0 + 1))
      await wait(400 * SLOW)
      mark('buttons', 0)
      for (const g of order) await run(`F.tab('${g}').click()`, 800)
      mark('buttons', 1)
      await run(`F.click('#back')`, 1000)
    }
    if (want('keys')) {
      await run(unit('craft'), 1300)
      // the zoomed keyboard a little brighter than in the app, for the showcase
      if (process.argv.includes('--bright')) await js(`(() => { const st = document.createElement('style'); st.textContent = '.left .hero.zoomed img { opacity: .62 !important; }'; document.head.append(st) })()`)
      await run(`F.tab('Keys').click()`, 1400)
      // along the function row only, the list following each key into view
      // the first key leaves the list where it is, as the screen was built
      await run(`F.follow = false; setTimeout(() => { F.follow = true }, 900)`, 0)
      await run(`F.hover('.row', 'Brightness Down')`, 1250)
      mark('keys', 0)
      await run(`F.hover('.row', 'Brightness Up')`, 950)
      await run(`F.hover('.row', 'Task View')`, 950)
      await run(`F.hover('.row', 'Action Center')`, 1000)
      mark('keys', 1)
      await run(`F.unhover()`, 200)
      await run(`F.click('#back')`, 1000)
    }
    if (want('camera')) {
      await run(unit('c920'), 1600)
      sampling = true
      mark('camera', 0)
      await run(`F.slide('Zoom', .15, 900)`, 300)
      await run(`F.tab('Image').click()`, 800)
      await run(`F.slide('Saturation', .05, 1500)`, 1100)
      mark('camera', 1)
    }
    running = false
  }

  // plain screenshots of chosen screens, plus where the interesting parts sit on each
  async function stills() {
    const rects = {}
    const snap = async (name, sels) => {
      await wait(900)
      rects[name] = await js(`(() => { const o = {}; for (const [k, sel, text] of ${JSON.stringify(sels || [])}) { const n = [...document.querySelectorAll(sel)].find((x) => !text || x.textContent.trim().startsWith(text)); if (n) { const r = n.getBoundingClientRect(); o[k] = [r.left / innerWidth, r.top / innerHeight, r.width / innerWidth, r.height / innerHeight] } } return o })()`)
      fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG())
    }
    const unit = (t) => js(`[...document.querySelectorAll('.unit')].find((u) => u.textContent.toLowerCase().includes('${t}')).click()`)
    const tab = (t) => js(`document.querySelector('.tabs button[title="${t}"]').click()`)
    const hover = (t) => js(`(() => { const r = [...document.querySelectorAll('.row')].find((x) => x.textContent.trim().startsWith('${t}')); r.dispatchEvent(new MouseEvent('mouseenter')); r.classList.add('lit') })()`)
    const back = async () => { await js(`document.querySelector('#back').click()`); await wait(900) }
    const brand = (process.argv.find((x) => x.startsWith('--brand=')) || '').slice(8)
    if (brand) await js(`document.querySelectorAll('.brand').forEach((b) => { b.textContent = '${brand}' })`)
    await snap('home', [['reel', '.reel'], ['scan', '.scan']])
    await unit('master 4'); await wait(900)
    await snap('dpi', [['row', '.row', 'DPI'], ['hero', '.hero']])
    await tab('Buttons'); await wait(600); await hover('Gesture button')
    await snap('buttons', [['row', '.row', 'Gesture button'], ['hero', '.hero'], ['rows', '.rows']])
    await tab('Actions Ring')
    await snap('ring', [['ring', '.ring.preview'], ['rows', '.rows']])
    await tab('Scroll wheel')
    await snap('wheel', [['rows', '.rows']])
    await back(); await unit('craft'); await wait(900)
    await tab('Keys'); await wait(700); await hover('Show Desktop')
    await snap('keys', [['row', '.row', 'Show Desktop'], ['hero', '.hero'], ['rows', '.rows']])
    await tab('Backlight')
    await snap('backlight', [['rows', '.rows']])
    await tab('Crown')
    await snap('crown', [['rows', '.rows']])
    await back(); await unit('c920'); await wait(1200)
    await snap('camera', [['stage', '.stage'], ['video', '.stage video'], ['rows', '.rows']])
    for (const [name, key] of [['superlight', 'superlight'], ['g502', 'g502'], ['g915', 'g915'], ['headset', 'headset'], ['mxkeys', 'mx keys'], ['m3s', 'master 3s'], ['m3', 'master 3']]) {
      await back()
      const hit = key === 'headset' ? `(u) => /^pro x(?! super)/i.test(u.textContent.trim())` : key === 'master 3' ? `(u) => /master 3(?!s)/i.test(u.textContent)` : `(u) => u.textContent.toLowerCase().includes('${key}')`
      if (!(await js(`[...document.querySelectorAll('.unit')].some(${hit})`))) continue
      await js(`[...document.querySelectorAll('.unit')].find(${hit}).click()`); await wait(1100)
      await snap(name, [])
    }
    fs.writeFileSync(path.join(dir, 'rects.json'), JSON.stringify(rects, null, 1))
    app.quit()
  }

  win.webContents.once('did-finish-load', async () => {
    await wait(1400)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 715 })
    await js(fakeCam)
    await js(`document.querySelector('.scan').click()`)
    await wait(1800 * SLOW)
    if (process.argv.includes('--stills')) return stills()
    const shots = (process.argv.find((x) => x.startsWith('--shots=')) || '').slice(8)
    if (shots) {
      // one plain screenshot per device: name:text-to-find on its card
      for (const pair of shots.split(';')) {
        const [name, key] = pair.split(':')
        const hit = key === 'master 3' ? `(u) => /master 3(?!s)/i.test(u.textContent)` : `(u) => u.textContent.toLowerCase().includes('${key}')`
        for (let i = 0; i < 40 && !(await js(`[...document.querySelectorAll('.unit')].some(${hit})`)); i++) await wait(250)
        await js(`[...document.querySelectorAll('.unit')].find(${hit}).click()`); await wait(1400)
        fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG())
        await js(`document.querySelector('#back').click()`); await wait(1000)
      }
      return app.quit()
    }
    if (process.argv.includes('--blank')) {
      await widen()
      // the app's bare surface, to tell the interface apart from what it sits on
      await js(`document.querySelectorAll('header, main, nav').forEach((n) => { n.style.visibility = 'hidden' })`)
      await wait(400)
      fs.writeFileSync(path.join(dir, 'blank.png'), (await win.webContents.capturePage()).toPNG())
      return app.quit()
    }
    if (process.argv.includes('--dom')) {
      await widen()
      // where each real part of a screen sits, so the showcase can bring them in one by one
      const grab = `(() => {
        const out = [], W = innerWidth, H = innerHeight
        const box = document.querySelector('.rows'), clip = box ? box.getBoundingClientRect() : null
        const add = (kind, n, clipTo, rr) => {
          if (!n) return
          let r = rr || n.getBoundingClientRect(); let x = Math.max(0, r.left), y = Math.max(0, r.top), x2 = Math.min(W, r.right), y2 = Math.min(H, r.bottom)
          if (clipTo) { y = Math.max(y, clipTo.top); y2 = Math.min(y2, clipTo.bottom) }
          if (x2 - x < 4 || y2 - y < 4) return
          out.push([kind, x / W, y / H, (x2 - x) / W, (y2 - y) / H])
        }
        add('head', document.querySelector('#back')); add('head', document.querySelector('.brand')); add('head', document.querySelector('.dev-name')); add('head', document.querySelector('.hello'))
        document.querySelectorAll('.unit').forEach((u) => add('device', u))
        const left = document.querySelector('.split > .left'), layer = document.querySelector('.hero .layer')
        if (left) { const a = left.getBoundingClientRect(), q = [...left.querySelectorAll('*')].map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height).reduce((m, r) => ({ left: Math.min(m.left, r.left), top: Math.min(m.top, r.top), bottom: Math.max(m.bottom, r.bottom) }), { left: a.left, top: a.top, bottom: a.bottom }); add('device', left, null, { left: Math.min(a.left, q.left), top: Math.min(a.top, q.top), right: a.right, bottom: Math.max(a.bottom, q.bottom) }) }
        add('part', document.querySelector('.tabs'))
        add('part', document.querySelector('.rows-title'), clip)
        document.querySelectorAll('.rows > *:not(.rows-title)').forEach((r) => add('part', r, clip))
        add('part', document.querySelector('.scan')); add('foot', document.querySelector('.dock'))
        return out
      })()`
      const comps = {}
      const unit = (t) => js(`[...document.querySelectorAll('.unit')].find((u) => u.textContent.toLowerCase().includes('${t}')).click()`)
      await unit('master 4'); await wait(1200)
      await js(`document.querySelector('.tabs button[title="Buttons"]').click()`); await wait(1000)
      comps.buttons = await js(grab)
      await js(`document.querySelector('#back').click()`); await wait(900)
      await unit('craft'); await wait(1200)
      await js(`document.querySelector('.tabs button[title="Keys"]').click()`); await wait(1300)
      comps.keys = await js(grab)
      await js(`document.querySelector('#back').click()`); await wait(900)
      await unit('c920'); await wait(1500)
      comps.camera = await js(grab)
      fs.writeFileSync(path.join(dir, 'comps.json'), JSON.stringify(comps))
      return app.quit()
    }
    if (process.argv.includes('--seq')) return seqs()
    await js(setup)
    capture()
    await wait(300)
    for (const [code, hold] of steps) {
      try {
        console.log('FILM step ' + code.slice(0, 60))
        const out = await Promise.race([js(code), wait(4000 * SLOW).then(() => 'FILM-TIMEOUT')])
        if (out === 'FILM-TIMEOUT') console.log('FILM timeout: ' + code.slice(0, 60))
        if (out === false) console.log('FILM miss: ' + code)
      } catch (e) {
        console.log('FILM error: ' + code + ' :: ' + e.message)
      }
      await wait(hold * SLOW)
    }
    running = false
  })
}
