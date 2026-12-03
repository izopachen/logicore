// the only doors between the page and the operating system
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('tether', {
  sendKeys: (combo) => ipcRenderer.send('keys', String(combo)),
  showRing: (ring) => ipcRenderer.send('ring', ring),
  pickRing: (slot) => ipcRenderer.send('ring-pick', slot),
  report: (text) => ipcRenderer.send('report', String(text)),
  look: () => ipcRenderer.send('look'),
  // Flow
  flowConfig: (cfg) => ipcRenderer.send('flow-config', cfg),
  flowDevices: (list) => ipcRenderer.send('flow-devices', list),
  flowAsk: () => ipcRenderer.send('flow-state?'),
  flowShowCode: () => ipcRenderer.send('flow-show-code'),
  flowJoin: (id, code) => ipcRenderer.send('flow-join', { id: String(id), code: String(code) }),
  flowUnpair: (id) => ipcRenderer.send('flow-unpair', String(id)),
  onFlow: (fn) => ['flow-state', 'flow-switch'].forEach((ch) => ipcRenderer.on(ch, (e, data) => fn(ch, data))),
})
