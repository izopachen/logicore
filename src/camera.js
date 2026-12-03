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

  cam.list = async function () {
    if (!navigator.mediaDevices) return []
    const all = await navigator.mediaDevices.enumerateDevices()
    return all.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, name: cleanName(d.label) || 'Camera ' + (i + 1) }))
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
    stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: id }, width: { ideal: f.w }, height: { ideal: f.h }, frameRate: { ideal: f.fps }, pan: true, tilt: true, zoom: true },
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
