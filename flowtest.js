// two-process test of Flow's pairing, encrypted session and messages (not shipped)
const { app, clipboard } = require('electron')
const { EventEmitter } = require('events')
const fs = require('fs')
const role = process.argv.find((a) => a.startsWith('--role=')).slice(7)
app.setPath('userData', '/tmp/ft/' + role)
// this headless display blocks on real clipboard reads; an in-memory one stands in
const mem = { text: '' }
Object.assign(clipboard, { availableFormats: () => (mem.text ? ['text/plain'] : []), readText: () => mem.text, writeText: (t) => { mem.text = t }, readImage: () => null })
const flow = require('./flow')
const ipc = new EventEmitter()
const log = (...a) => fs.appendFileSync('/tmp/ft/log.txt', role + ': ' + a.join(' ') + '\n')
app.whenReady().then(() => {
  let state = null
  flow.start((ch, data) => {
    if (ch === 'flow-state') state = data
    if (ch === 'flow-arrived') log('cursor arrived from the other computer')
    if (ch === 'flow-switch') log('switch devices', JSON.stringify(data))
  }, ipc)
  ipc.emit('flow-config', {}, { on: true, clip: true, side: role === 'a' ? 'right' : 'left' })
  const T = flow._test
  if (role === 'a') {
    ipc.emit('flow-show-code')
    setTimeout(() => { fs.writeFileSync('/tmp/ft/code', state.code); log('showing code', state.code) }, 300)
    const check = setInterval(() => {
      if (Object.keys(T.links).length) { clearInterval(check); log('session open with', state.peers.map((p) => p.name + (p.up ? ' (up)' : '')).join(',')) }
    }, 200)
    setTimeout(() => { log('paired:', Object.keys(T.peers()).length, 'code still showing:', !!state.code, state.pairError || ''); log('clipboard now:', JSON.stringify(mem.text)); app.quit() }, 9000)
  } else {
    setTimeout(() => {
      const code = fs.readFileSync('/tmp/ft/code', 'utf8')
      // seed what discovery would have found
      T.nearby.A = { id: 'A', name: 'computer-a', ip: '127.0.0.1', port: 47901, seen: Date.now() }
      // the real id of A is unknown here; pairing learns it
      log('typing code', code)
      ipc.emit('flow-join', {}, { id: 'A', code: process.argv.includes('--wrong') ? String((+code + 1) % 1000000).padStart(6, '0') : code })
    }, 1200)
    const check = setInterval(() => {
      const ids = Object.keys(T.links)
      if (ids.length) {
        clearInterval(check)
        log('session open; peers', JSON.stringify(T.peers()[ids[0]] && T.peers()[ids[0]].name))
        T.links[ids[0]].send({ t: 'enter', along: .5 })
        // B copies something; its own clipboard watch should carry it over
        mem.text = 'copied on B'
      }
    }, 200)
    setTimeout(() => { log('linked:', Object.keys(T.links).length, 'paired:', Object.keys(T.peers()).length); app.quit() }, 8000)
  }
})
