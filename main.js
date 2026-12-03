const { app, BrowserWindow, session, ipcMain, screen, systemPreferences } = require('electron')
const path = require('path')
const fs = require('fs')
// logs sit next to the app when run from its folder, and in the settings folder once installed
const logs = () => (app.isPackaged ? app.getPath('userData') : __dirname)
// what happened at startup, so a window that never shows can be explained
const note = (line) => { try { fs.appendFileSync(path.join(logs(), 'startup.txt'), new Date().toISOString() + '  ' + line + '\n') } catch (e) {} }
process.on('uncaughtException', (e) => { note('error: ' + (e && e.stack || e)); app.quit() })
const keys = require('./keys')
const flow = require('./flow')

app.setName('Logicore')
// settings saved while the app was still called Tether stay where they were
const before = path.join(app.getPath('appData'), 'tether')
if (fs.existsSync(before)) app.setPath('userData', before)

const LOGITECH = 0x046d
const demo = process.argv.includes('--demo')
const shot = (process.argv.find((a) => a.startsWith('--shot=')) || '').slice(7)

let main = null
let flowStarted = false

function open() {
  const ses = session.defaultSession

  // the window only ever loads our own local files, so it may use HID and the camera
  ses.setPermissionCheckHandler(() => true)
  ses.setPermissionRequestHandler((wc, permission, done) => done(true))

  // Logitech interfaces are granted up front, nothing else is
  ses.setDevicePermissionHandler((d) => d.deviceType === 'hid' && d.device.vendorId === LOGITECH)

  // "Scan for devices" asks repeatedly, each time we hand over one more interface
  const handed = new Set()
  ses.on('select-hid-device', (event, details, done) => {
    event.preventDefault()
    const next = details.deviceList.find((d) => d.vendorId === LOGITECH && !handed.has(d.deviceId))
    if (next) handed.add(next.deviceId)
    done(next ? next.deviceId : undefined)
  })

  const win = new BrowserWindow({
    width: +(process.argv.find((a) => a.startsWith('--w=')) || '--w=1340').slice(4),
    height: +(process.argv.find((a) => a.startsWith('--h=')) || '--h=756').slice(4),
    minWidth: 1120,
    minHeight: 680,
    backgroundColor: '#141517',
    // Windows takes the .ico for the taskbar, with its small sizes drawn for small pixels
    icon: path.join(__dirname, 'src', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: 64 },
    trafficLightPosition: { x: 22, y: 25 }, // Mac: the window buttons, level with the header
    webPreferences: { backgroundThrottling: false, preload: process.argv.some((a) => a.startsWith('--film=')) ? undefined : path.join(__dirname, 'preload.js') },
  })
  win.removeMenu()
  main = win
  // asking the system for devices counts as a click only when it comes from here
  const look = () => { if (!win.isDestroyed()) win.webContents.executeJavaScript('window.lookForNew && window.lookForNew()', true).catch(() => {}) }
  win.webContents.once('did-finish-load', () => { look(); setInterval(look, 10000) })
  // the page asks when something was plugged in
  let lookSoon = null
  ipcMain.removeAllListeners('look')
  ipcMain.on('look', () => { clearTimeout(lookSoon); lookSoon = setTimeout(look, 150) })
  // Flow runs here; devices that arrive from the other computer are looked for straight away
  if (!demo && !flowStarted) {
    flowStarted = true
    flow.start((ch, data) => {
      if (!main || main.isDestroyed()) return
      if (ch === 'flow-arrived') { setTimeout(look, 500); setTimeout(look, 1500); setTimeout(look, 3500); return }
      main.webContents.send(ch, data)
    }, ipcMain)
  }
  win.webContents.once('did-finish-load', () => { note('window open'); if (process.platform === 'darwin') win.webContents.executeJavaScript("document.body.classList.add('mac')") })
  win.webContents.on('render-process-gone', (e, d) => note('window crashed: ' + d.reason))
  // the hidden ring window would otherwise keep the app alive with nothing on screen
  win.on('closed', () => { main = null; app.quit() })
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') fs.appendFile(path.join(logs(), 'errors.txt'), e.message + '\n', () => {})
  })
  win.loadFile(path.join(__dirname, 'src', 'index.html'), demo ? { query: Object.assign({ demo: '1' }, Object.fromEntries(process.argv.filter((a) => a.startsWith('--q-')).map((a) => a.slice(4).split('=')))) } : undefined)

  const filmTo = (process.argv.find((a) => a.startsWith('--film=')) || '').slice(7)
  if (filmTo) require('./film.js')(win, filmTo, app)
  if (process.argv.includes('--audit')) require('./audit.js')(win, app)

  if (shot) {
    // used while developing: save a picture of the window and quit
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const pick = (process.argv.find((a) => a.startsWith('--pick=')) || '').slice(7)
        if (pick) await win.webContents.executeJavaScript(`T.go(${JSON.stringify(pick)})`)
        const byName = (process.argv.find((a) => a.startsWith('--pickname=')) || '').slice(11)
        if (byName) await win.webContents.executeJavaScript(`[...document.querySelectorAll('.unit')].find((u) => u.textContent.toLowerCase().includes(${JSON.stringify(byName.toLowerCase())})).click()`)
        const hover = (process.argv.find((a) => a.startsWith('--hover=')) || '').slice(8)
        if (hover) await new Promise((r) => setTimeout(r, 500)) // the page swap has to finish first
        if (hover) await win.webContents.executeJavaScript(`document.querySelector('.row[data-cid="${hover}"]').dispatchEvent(new MouseEvent('mouseenter'))`)
        const dropAt = process.argv.find((a) => a.startsWith('--opendrop'))
        if (dropAt) {
          await new Promise((r) => setTimeout(r, 700))
          await win.webContents.executeJavaScript(`[...document.querySelectorAll('.drop-head')].at(${+dropAt.split('=')[1] || 1}).click()`)
        }
        if (process.argv.includes('--ring')) await win.webContents.executeJavaScript(`T.run(null, { type: 'ring' })`)
        setTimeout(async () => {
          if (ring) fs.writeFileSync(shot.replace('.png', '-ring.png'), (await ring.webContents.capturePage()).toPNG())
          fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG())
          app.quit()
        }, 600)
      }, 1800)
    })
  }
}

// ---------- button actions: shortcuts and the Actions Ring ----------

// a Mac needs Accessibility permission before it lets an app press keys; asked the first time it is needed
const allowed = () => process.platform !== 'darwin' || systemPreferences.isTrustedAccessibilityClient(true)
ipcMain.on('keys', (e, combo) => { if (allowed()) keys.send(combo) })

// what the app saw on its last scan, kept next to the app for troubleshooting
ipcMain.on('report', (e, text) => {
  fs.writeFile(path.join(logs(), 'report.txt'), text, () => {})
})

const RING = { small: 250, medium: 310, large: 370 }
let ring = null
let ringSlots = []
let ringTimer = null

function hideRing() {
  clearTimeout(ringTimer)
  if (ring && !ring.isDestroyed()) ring.hide()
}

// a small see-through window at the cursor; it never takes focus, so the
// shortcut it sends lands in whatever app was being used
ipcMain.on('ring', (e, cfg) => {
  ringSlots = cfg.slots || []
  const size = RING[cfg.size] || RING.medium
  const at = screen.getCursorScreenPoint()
  if (!ring || ring.isDestroyed()) {
    ring = new BrowserWindow({
      width: size, height: size, show: false, frame: false, transparent: true, resizable: false,
      skipTaskbar: true, focusable: false, hasShadow: false,
      webPreferences: { preload: process.argv.some((a) => a.startsWith('--film=')) ? undefined : path.join(__dirname, 'preload.js') },
    })
    ring.setAlwaysOnTop(true, 'screen-saver')
  }
  ring.setBounds({ x: Math.round(at.x - size / 2), y: Math.round(at.y - size / 2), width: size, height: size })
  ring.loadFile(path.join(__dirname, 'src', 'ring.html'), { query: { slots: JSON.stringify(ringSlots) } }).then(() => ring.showInactive())
  clearTimeout(ringTimer)
  ringTimer = setTimeout(hideRing, 6000)
})

ipcMain.on('ring-pick', (e, i) => {
  hideRing()
  const slot = ringSlots[i]
  if (slot && slot.combo && allowed()) setTimeout(() => keys.send(slot.combo), 80)
})

app.on('will-quit', () => keys.stop())
// two copies would both answer the same button press and undo each other
const only = demo || app.requestSingleInstanceLock()
note('start ' + app.getVersion() + ', settings in ' + app.getPath('userData') + (only ? '' : ', another copy is already running, so this one closes'))
if (!only) app.quit()
else {
  app.on('second-instance', () => {
    if (!main) return open()
    if (main.isMinimized()) main.restore()
    main.show(); main.focus()
  })
  app.whenReady().then(open)
}
app.on('window-all-closed', () => app.quit())
