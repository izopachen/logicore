// On the Mac build under Tauri, the camera settings come from the camera itself over USB.
// Safari's engine shows the picture but offers almost none of the settings, so the
// picture keeps coming from the web view and the settings are filled in from the
// uvc plugin. camera.js stays as it is: it asks the track as before and gets the camera's answers.
(function () {
  const T = window.T
  const tauri = window.__TAURI__
  if (!T || !T.camera || !tauri || !/Mac/i.test(navigator.platform)) return

  const call = (cmd, args) => tauri.core.invoke('plugin:uvc|' + cmd, args)
  const cam = T.camera
  const start = cam.start
  const plain = (s) => (s || '').toLowerCase().replace(/\(.*?\)|[^a-z0-9]+/g, ' ').trim()

  // the Logitech USB camera behind the web view's track: same name, or the only one there is
  async function find(label) {
    let list = []
    try { list = (await call('list')).filter((c) => c.vendor_id === 0x046d) } catch (e) { return null }
    const want = plain(label)
    return list.find((c) => plain(c.name) === want) ||
      list.find((c) => want && (want.includes(plain(c.name)) || plain(c.name).includes(want))) ||
      (list.length === 1 ? list[0] : null)
  }

  async function wire(track, id) {
    const list = await call('controls', { id })
    if (!list.length) return false
    const caps = {}, now = {}
    for (const c of list) {
      caps[c.key] = { min: c.min, max: c.max, step: c.step }
      now[c.key] = c.value
      if (c.auto_key) { caps[c.auto_key] = ['manual', 'continuous']; now[c.auto_key] = c.auto ? 'continuous' : 'manual' }
    }
    const own = { caps: track.getCapabilities ? track.getCapabilities.bind(track) : () => ({}), now: track.getSettings.bind(track), apply: track.applyConstraints.bind(track) }
    track.getCapabilities = () => Object.assign(own.caps(), caps)
    track.getSettings = () => Object.assign(own.now(), now)
    // changes go one after another, so a fast slider never reorders them
    let queue = Promise.resolve()
    track.applyConstraints = (c) => {
      const want = Object.assign({}, c, ...((c && c.advanced) || []))
      delete want.advanced
      const rest = {}
      const run = async () => {
        for (const [key, v] of Object.entries(want)) {
          if (Array.isArray(caps[key])) {
            await call('set_auto', { id, key, on: v === 'continuous' })
            now[key] = v
          } else if (caps[key]) {
            await call('set', { id, key, value: v })
            now[key] = v
            // a slider moved means its automatic mode went off
            const mode = list.find((x) => x.key === key && x.auto_key)
            if (mode) now[mode.auto_key] = 'manual'
          } else rest[key] = v
        }
        if (Object.keys(rest).length) await own.apply({ advanced: [rest] })
      }
      queue = queue.then(run, run)
      return queue
    }
    return true
  }

  cam.start = async function (id, video, format) {
    const made = await start.call(cam, id, video, format)
    const track = video.srcObject && video.srcObject.getVideoTracks()[0]
    if (!track) return made
    const usb = await find(track.label)
    if (!usb) return made
    try {
      if (await wire(track, usb.id)) return cam.controls()
    } catch (e) {
      console.warn('[uvc] camera settings over USB failed', e)
    }
    return made
  }
})()
