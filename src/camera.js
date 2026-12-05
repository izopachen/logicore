// Webcam controls through the standard camera constraints (UVC under the hood).
(function () {
  const T = window.T

  // [constraint, label, group, the mode that makes it automatic]
  const SLIDERS = [
    ['zoom', 'Zoom', 'Lens'], ['pan', 'Pan', 'Lens'], ['tilt', 'Tilt', 'Lens'],
    ['focusDistance', 'Focus', 'Lens', 'focusMode'],
    ['exposureTime', 'Exposure', 'Lens', 'exposureMode'],
    ['brightness', 'Brightness', 'Image'], ['contrast', 'Contrast', 'Image'],
    ['saturation', 'Saturation', 'Image'], ['sharpness', 'Sharpness', 'Image'],
    ['exposureCompensation', 'Exposure bias', 'Image'],
    ['colorTemperature', 'White balance', 'Image', 'whiteBalanceMode'],
  ]
  const SIZES = [[1920, 1080], [1280, 720], [960, 540], [640, 360]]
  const RATES = [60, 30, 24, 15]

  let stream = null
  let track = null

  const cam = (T.camera = {})

  const LOGITECH = 0x046d
  // names Logitech webcams go by, for labels that carry no USB ids (WebKit)
  const LOGI_NAME = /logi(tech)?\b|\bbrio\b|streamcam|\bc\d{3}[a-z]?\b|hd pro webcam|conferencecam|\brally\b|meetup/i
  const plain = (s) => (s || '').toLowerCase().replace(/\(.*?\)|[^a-z0-9]+/g, ' ').trim()
  const tauri = window.__TAURI__
  const mac = /Mac/i.test(navigator.platform)

  // the Logitech cameras on USB, from the uvc plugin (Mac app only); null where that is not known
  async function usbLogitech() {
    if (!(tauri && mac)) return null
    try {
      const list = await tauri.core.invoke('plugin:uvc|list')
      return list.filter((c) => c.vendor_id === LOGITECH)
    } catch (e) {
      return null
    }
  }

  // is this web view label a Logitech webcam? Unknown (no label) is no.
  function isLogitech(label) {
    const ids = /\(([0-9a-f]{4}):[0-9a-f]{4}\)\s*$/i.exec(label || '')
    if (ids) return parseInt(ids[1], 16) === LOGITECH
    return !!label && LOGI_NAME.test(label)
  }

  function sameCam(label, usbName) {
    const a = plain(cleanName(label)), b = plain(usbName)
    return !!a && !!b && (a === b || a.includes(b) || b.includes(a))
  }

  let shown = new Map() // id -> what list() found, for start()

  // Logitech webcams only. A camera with no name (no camera permission yet) is
  // only shown when USB says it is a Logitech one, so nobody else gets asked.
  cam.list = async function () {
    if (!navigator.mediaDevices) return []
    const usb = await usbLogitech()
    if (usb && !usb.length) return (shown = new Map()), []
    const vids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
    const out = []
    if (usb) {
      // the Mac app: USB decides, the web view supplies the picture
      const left = vids.filter((d) => d.label)
      for (const u of usb) {
        const i = left.findIndex((d) => sameCam(d.label, u.name))
        const d = i >= 0 ? left.splice(i, 1)[0] : null
        // the USB id stays the same before and after the web view can name it
        out.push({ id: 'usb:' + u.id, deviceId: d ? d.deviceId : '', name: d ? cleanName(d.label) : u.name, usb: u.name })
      }
    } else {
      for (const d of vids) if (isLogitech(d.label)) out.push({ id: d.deviceId, deviceId: d.deviceId, name: cleanName(d.label) })
    }
    shown = new Map(out.map((c) => [c.id, c]))
    return out
  }

  // a camera listed from USB before the web view could name it: ask for the
  // camera once (this is a Logitech camera the user opened), then find it by name
  async function deviceFor(id) {
    const c = shown.get(id)
    if (!c || c.deviceId) return c ? c.deviceId : id
    const s = await navigator.mediaDevices.getUserMedia({ video: true })
    s.getTracks().forEach((t) => t.stop())
    const vids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
    const d = vids.find((v) => sameCam(v.label, c.usb)) || vids.find((v) => isLogitech(v.label))
    if (!d) throw new Error('camera not found')
    c.deviceId = d.deviceId
    return d.deviceId
  }

  // sound devices that look like a Logitech headset, for ones HID cannot reach
  cam.headsets = async function () {
    if (!navigator.mediaDevices) return []
    const all = await navigator.mediaDevices.enumerateDevices()
    const names = all.filter((d) => d.kind === 'audiooutput').map((d) => cleanName(d.label).replace(/^.*\((.+)\)$/, '$1'))
    return [...new Set(names.filter((n) => /pro x|logitech.*(headset|headphone)|g\d{3}.*headset/i.test(n)))]
  }

  // "HD Pro Webcam C920 (046d:082d)" -> "HD Pro Webcam C920"
  function cleanName(label) {
    return (label || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '')
  }

  cam.start = async function (id, video, format) {
    cam.stop()
    const f = format || { w: 1920, h: 1080, fps: 30 }
    const device = await deviceFor(id)
    stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: device }, width: { ideal: f.w }, height: { ideal: f.h }, frameRate: { ideal: f.fps }, pan: true, tilt: true, zoom: true },
    })
    track = stream.getVideoTracks()[0]
    video.srcObject = stream
    return cam.controls()
  }

  cam.stop = function () {
    if (stream) stream.getTracks().forEach((t) => t.stop())
    stream = track = null
  }

  const apply = (obj) => track.applyConstraints({ advanced: [obj] })
  let made = []

  cam.controls = function () {
    const caps = track.getCapabilities ? track.getCapabilities() : {}
    const now = track.getSettings()
    made = []
    for (const [key, label, group, modeKey] of SLIDERS) {
      const c = caps[key]
      if (!c || typeof c.max !== 'number' || c.max === c.min) continue
      const modes = (modeKey && caps[modeKey]) || []
      const hasAuto = modes.includes('continuous') && modes.includes('manual')
      made.push({
        id: key, group, label, type: 'range',
        min: c.min, max: c.max, step: c.step || 1, value: now[key] != null ? now[key] : c.min,
        format: (v) => String(Math.round(v * 100) / 100),
        // moving the slider switches its automatic mode off
        write: (v) => apply(hasAuto ? { [modeKey]: 'manual', [key]: v } : { [key]: v }),
        auto: hasAuto ? { on: now[modeKey] === 'continuous', write: (on) => apply({ [modeKey]: on ? 'continuous' : 'manual' }) } : null,
      })
    }
    return made
  }

  // the camera does not say what its factory values are: automatic where it
  // can be, the middle of the range elsewhere, zoomed all the way out
  cam.defaults = function () {
    const out = {}
    for (const s of made) {
      const mid = s.min + Math.round((s.max - s.min) / 2 / s.step) * s.step
      out[s.id] = { auto: !!s.auto, value: s.id === 'zoom' ? s.min : mid }
    }
    return out
  }

  // what the stream runs at, and what this camera could run at
  cam.formats = function () {
    const caps = track.getCapabilities ? track.getCapabilities() : {}
    const now = track.getSettings()
    const maxW = (caps.width && caps.width.max) || 1920
    const maxH = (caps.height && caps.height.max) || 1080
    const maxFps = (caps.frameRate && caps.frameRate.max) || 30
    return {
      w: now.width, h: now.height, fps: Math.round(now.frameRate || 30),
      sizes: SIZES.filter((x) => x[0] <= maxW && x[1] <= maxH),
      rates: RATES.filter((x) => x <= Math.ceil(maxFps)),
    }
  }

  cam.info = function () {
    if (!track) return ''
    const s = track.getSettings()
    return s.width + ' × ' + s.height + (s.frameRate ? '  ' + Math.round(s.frameRate) + ' fps' : '')
  }
})()
