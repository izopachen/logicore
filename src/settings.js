// Turns the features a device reports into a list of controls for the UI.
// Every control: { id, group, label, type, value, write(v) } plus type extras.
(function () {
  const T = window.T
  const F = T.F
  const u16 = (r, i) => (r[i] << 8) | r[i + 1]

  // DPI lists come as values, or as "from, step, to" triples (top 3 bits set)
  async function dpiList(dev, feat, fn, skip, dir) {
    let bytes = []
    for (let page = 0; page < 32; page++) {
      const r = await dev.call(feat, fn, [0, dir, page])
      bytes = bytes.concat(Array.from(r.slice(skip)))
      const n = bytes.length
      if (bytes[n - 1] === 0 && bytes[n - 2] === 0) break
    }
    const list = []
    for (let i = 0; i + 1 < bytes.length; ) {
      const v = (bytes[i] << 8) | bytes[i + 1]
      if (!v) break
      if (v >> 13 === 7) {
        const step = v & 0x1fff
        const last = (bytes[i + 2] << 8) | bytes[i + 3]
        for (let x = list[list.length - 1] + step; x <= last; x += step) list.push(x)
        i += 4
      } else {
        list.push(v)
        i += 2
      }
    }
    return list
  }

  const builders = []
  const add = (feat, fn) => builders.push([feat, fn])

  add(F.ONBOARD, async (dev) => {
    const mode = (await dev.call(F.ONBOARD, 2))[0]
    return {
      id: 'onboard', group: 'Performance', label: 'Settings source', type: 'choice',
      note: 'Onboard memory keeps button changes and DPI in the mouse itself',
      options: [{ v: 2, label: 'Software' }, { v: 1, label: 'Onboard memory' }],
      value: mode,
      write: (v) => dev.call(F.ONBOARD, 1, [v]),
    }
  })

  add(F.DPI, async (dev) => {
    const values = await dpiList(dev, F.DPI, 1, 1, 0)
    if (!values.length) return null
    const r = await dev.call(F.DPI, 2, [0])
    return {
      id: 'dpi', group: 'Performance', label: 'DPI', type: 'steps', values,
      value: u16(r, 1) || u16(r, 3),
      write: (v) => dev.call(F.DPI, 3, [0, v >> 8, v & 0xff]),
    }
  })

  add(F.DPI_EXT, async (dev) => {
    const caps = await dev.call(F.DPI_EXT, 1, [0])
    const hasY = !!(caps[2] & 1)
    const hasLod = !!(caps[2] & 2)
    const values = await dpiList(dev, F.DPI_EXT, 2, 3, 0)
    if (!values.length) return null
    const r = await dev.call(F.DPI_EXT, 5, [0])
    let lod = r[9]
    let dpi = u16(r, 1) || u16(r, 3)
    const push = () =>
      dev.call(F.DPI_EXT, 6, [0, dpi >> 8, dpi & 0xff, hasY ? dpi >> 8 : 0, hasY ? dpi & 0xff : 0, hasLod ? lod : 0])
    const out = [{
      id: 'dpi', group: 'Performance', label: 'DPI', type: 'steps', values, value: dpi,
      write: async (v) => {
        dpi = v
        await push()
        if (T.onboard) T.onboard.setDpi(dev, v).catch(() => {}) // onboard mode reads its DPI from the profile
      },
    }]
    if (hasLod) out.push({
      id: 'lod', group: 'Performance', label: 'Lift-off distance', type: 'choice',
      options: [{ v: 0, label: 'Low' }, { v: 1, label: 'Medium' }, { v: 2, label: 'High' }],
      value: lod,
      write: (v) => { lod = v; return push() },
    })
    return out
  })

  add(F.RATE, async (dev) => {
    const flags = (await dev.call(F.RATE, 0))[0]
    const options = []
    for (let i = 7; i >= 0; i--) if ((flags >> i) & 1) options.push({ v: i + 1, label: String(Math.round(1000 / (i + 1))) })
    if (!options.length) return null
    return {
      id: 'rate', group: 'Performance', label: 'Report rate, Hz', type: 'choice', options,
      value: (await dev.call(F.RATE, 1))[0],
      write: (v) => dev.call(F.RATE, 2, [v]),
    }
  })

  add(F.RATE_EXT, async (dev) => {
    const flags = u16(await dev.call(F.RATE_EXT, 1), 0)
    const hz = [125, 250, 500, 1000, 2000, 4000, 8000]
    const options = hz.map((h, i) => ({ v: i, label: String(h) })).filter((o) => flags & (1 << o.v))
    if (!options.length) return null
    return {
      id: 'rate', group: 'Performance', label: 'Report rate, Hz', type: 'choice', options,
      value: (await dev.call(F.RATE_EXT, 2))[0],
      write: (v) => dev.call(F.RATE_EXT, 3, [v]),
    }
  })

  add(F.POINTER_SPEED, async (dev) => {
    const r = await dev.call(F.POINTER_SPEED, 0)
    return {
      id: 'speed', group: 'Performance', label: 'Pointer speed', type: 'range', min: 46, max: 511, step: 1,
      value: u16(r, 0), format: (v) => (v / 256).toFixed(2) + '×',
      write: (v) => dev.call(F.POINTER_SPEED, 1, [v >> 8, v & 0xff]),
    }
  })

  // SmartShift: 0x2110 reads on fn 0, the newer 0x2111 on fn 1 and may add torque
  async function smartShift(dev, feat, rd, wr) {
    const r = await dev.call(feat, rd)
    let mode = r[0]
    let locked = r[1] === 0 || r[1] >= 50
    let thr = locked ? 20 : r[1]
    const out = [{
      id: 'wheelmode', group: 'Scroll wheel', label: 'Wheel mode', type: 'choice',
      options: [{ v: 2, label: 'Ratchet' }, { v: 1, label: 'Free spin' }],
      value: mode,
      write: (v) => { mode = v; return dev.call(feat, wr, [v, 0, 0]) },
    }, {
      id: 'smartshift', group: 'Scroll wheel', label: 'SmartShift sensitivity', type: 'range', min: 1, max: 49, step: 1,
      note: 'Higher keeps the ratchet on for longer',
      value: thr, format: (v) => String(v),
      write: (v) => { thr = v; return locked ? null : dev.call(feat, wr, [0, v, 0]) },
    }, {
      id: 'ratchetlock', group: 'Scroll wheel', label: 'Permanent ratchet', type: 'toggle',
      note: 'Never frees the wheel by itself',
      value: locked,
      write: (on) => { locked = on; return dev.call(feat, wr, [0, on ? 255 : thr, 0]) },
    }]
    if (feat === F.SMARTSHIFT2 && (await dev.call(feat, 0))[0] & 1) out.push({
      id: 'torque', group: 'Scroll wheel', label: 'Ratchet force', type: 'range', min: 1, max: 100, step: 1,
      value: r[2] || 50, format: (v) => v + '%',
      write: (v) => dev.call(feat, wr, [mode, 0, v]),
    })
    return out
  }
  add(F.SMARTSHIFT, (dev) => smartShift(dev, F.SMARTSHIFT, 0, 1))
  add(F.SMARTSHIFT2, (dev) => smartShift(dev, F.SMARTSHIFT2, 1, 2))

  add(F.HIRES_WHEEL, async (dev) => {
    let flags = (await dev.call(F.HIRES_WHEEL, 1))[0]
    const bit = (id, label, mask) => ({
      id, group: 'Scroll wheel', label, type: 'toggle', value: !!(flags & mask),
      write: (on) => {
        flags = on ? flags | mask : flags & ~mask
        return dev.call(F.HIRES_WHEEL, 2, [flags & 0x06]) // never leave the wheel diverted
      },
    })
    return [{
      id: 'hires', group: 'Scroll wheel', label: 'Wheel resolution', type: 'choice',
      options: [{ v: false, label: 'Standard' }, { v: true, label: 'High resolution' }],
      value: !!(flags & 0x02),
      write: (on) => {
        flags = on ? flags | 0x02 : flags & ~0x02
        return dev.call(F.HIRES_WHEEL, 2, [flags & 0x06])
      },
    }, bit('invert', 'Reverse direction', 0x04)]
  })

  add(F.THUMBWHEEL, async (dev) => {
    const r = await dev.call(F.THUMBWHEEL, 1)
    return {
      id: 'thumbinvert', group: 'Thumb wheel', label: 'Reverse direction', type: 'toggle', value: !!(r[1] & 1),
      write: (on) => dev.call(F.THUMBWHEEL, 2, [0, on ? 1 : 0]),
    }
  })

  add(F.HAPTIC, async (dev) => {
    const r = await dev.call(F.HAPTIC, 1)
    const coarse = !!(r[2] & 1) // some devices only take 25 / 50 / 75 / 100
    return [{
      id: 'haptic', group: 'Haptics', label: 'Feedback strength', type: 'range', min: 0, max: 100, step: coarse ? 25 : 1,
      value: r[0] & 1 ? r[1] : 0, format: (v) => (v ? v + '%' : 'Off'),
      write: (v) => dev.call(F.HAPTIC, 2, v ? [1, v] : [0, 50]),
    }, {
      id: 'haptictest', group: 'Haptics', label: 'Test pulse', type: 'action', button: 'Play',
      write: () => dev.call(F.HAPTIC, 4, [0x02]),
    }]
  })

  // HITS analog clicks: where each main button actuates, how fast it resets
  // (rapid trigger, 0 is off) and the click it plays back. On the wire each
  // value sits two bits up; bit 0 of rapid trigger belongs to the firmware.
  // The settings carry the values for restore; the HITS tab draws its own panel.
  add(F.HITS, async (dev) => {
    const caps = await dev.call(F.HITS, 0)
    const top = (b, d) => (b >> 2) || d
    const max = { act: top(caps[2], 10), rt: top(caps[3], 5), hap: top(caps[4], 5) }
    const min = { act: 1, rt: 0, hap: 0 }
    const wire = []
    for (const btn of [0, 1]) {
      const r = await dev.call(F.HITS, 2, [btn])
      wire[btn] = [r[1], r[2], r[3]]
    }
    const FIELDS = ['act', 'rt', 'hap']
    const hits = (dev.hits = {
      max, min, buttons: 2,
      get: (btn, f) => wire[btn][FIELDS.indexOf(f)] >> 2,
      async set(btn, f, v) {
        const i = FIELDS.indexOf(f)
        const next = wire[btn].slice()
        next[i] = (Math.max(min[f], Math.min(max[f], v)) << 2) | (f === 'rt' ? next[1] & 1 : 0)
        await dev.call(F.HITS, 1, [btn].concat(next))
        wire[btn] = next
        const s = dev.settings && dev.settings.find((x) => x.id === 'hits' + f + btn)
        if (s) s.value = hits.get(btn, f)
      },
    })
    const out = []
    for (const btn of [0, 1]) for (const f of FIELDS) {
      out.push({
        id: 'hits' + f + btn, group: 'HITS', label: (btn ? 'Right ' : 'Left ') + f, type: 'range', custom: true,
        min: min[f], max: max[f], step: 1, value: hits.get(btn, f),
        write: (v) => hits.set(btn, f, v),
      })
    }
    return out
  })

  add(F.BACKLIGHT, async (dev) => {
    const r = await dev.call(F.BACKLIGHT, 0)
    const st = { on: r[0], options: r[1], level: r[5], tail: Array.from(r.slice(6, 12)) }
    const sup = r[2]
    const levels = (await dev.call(F.BACKLIGHT, 2))[0]
    let mode = (st.options >> 3) & 3
    const push = () => {
      const options = (st.options & 0x07) | (mode << 3)
      return dev.call(F.BACKLIGHT, 1, [st.on, options, 0xff, mode === 3 ? st.level : 0].concat(st.tail))
    }
    const options = [{ v: 0xff, label: 'Off' }]
    if (sup & 0x08) options.push({ v: 1, label: 'Automatic' })
    if (sup & 0x20) options.push({ v: 3, label: 'Manual' })
    if (options.length === 1) options.push({ v: 0, label: 'On' })
    const out = [{
      id: 'backlight', group: 'Backlight', label: 'Mode', type: 'choice', options,
      value: st.on ? mode : 0xff,
      write: (v) => {
        st.on = v === 0xff ? 0 : 1
        if (v !== 0xff) mode = v
        return push()
      },
    }]
    if (levels > 1 && sup & 0x20) out.push({
      id: 'backlightlevel', group: 'Backlight', label: 'Brightness', type: 'range', min: 0, max: levels - 1, step: 1,
      note: 'Applies in Manual mode',
      value: st.level, format: (v) => v + ' / ' + (levels - 1),
      write: (v) => { st.level = v; return push() },
    })
    return out
  })

  function fnSwap(feat) {
    add(feat, async (dev) => {
      let prefix = []
      let skip = 0
      if (feat === F.FN_SWAP_HOST) {
        // this variant is per host: address the current one
        let host = 0xff
        if (dev.has(F.HOSTS_INFO)) host = (await dev.call(F.HOSTS_INFO, 0))[3]
        prefix = [host]
        skip = 1
      }
      const r = await dev.call(feat, 0, prefix)
      return {
        id: 'fnswap', group: 'Keys', label: 'F1 to F12 as standard keys', type: 'toggle', value: !!(r[skip] & 1),
        write: (on) => dev.call(feat, 1, prefix.concat([on ? 1 : 0])),
      }
    })
  }
  fnSwap(F.FN_SWAP_OLD)
  fnSwap(F.FN_SWAP)
  fnSwap(F.FN_SWAP_HOST)

  add(F.CROWN, async (dev) => {
    const r = await dev.call(F.CROWN, 1)
    return {
      id: 'crown', group: 'Crown', label: 'Rotation', type: 'choice',
      options: [{ v: 2, label: 'Ratchet' }, { v: 1, label: 'Smooth' }],
      value: r[1],
      write: (v) => dev.call(F.CROWN, 2, [0, v]),
    }
  })

  // headset equaliser: one level per band, in dB
  add(F.EQ, async (dev) => {
    const info = await dev.call(F.EQ, 0)
    const count = info[0]
    const min = info[3] ? (info[3] << 24) >> 24 : -info[1]
    const max = info[4] ? (info[4] << 24) >> 24 : info[1]
    if (!count || max <= min) return null
    const freqs = []
    for (let g = 0; g * 7 < count; g++) {
      const r = await dev.call(F.EQ, 1, [g * 7])
      for (let b = 0; b < 7 && freqs.length < count; b++) freqs.push((r[2 * b + 1] << 8) | r[2 * b + 2])
    }
    const levels = Array.from((await dev.call(F.EQ, 2, [0])).slice(0, count)).map((v) => (v << 24) >> 24)
    const push = () => dev.call(F.EQ, 3, [0x02].concat(levels.map((v) => v & 0xff)))
    const out = freqs.map((hz, i) => ({
      id: 'eq' + i, group: 'Equaliser', label: hz >= 1000 ? hz / 1000 + ' kHz' : hz + ' Hz', type: 'range', min, max, step: 1,
      value: Math.min(Math.max(levels[i], min), max), format: (v) => (v > 0 ? '+' : '') + v + ' dB',
      write: (v) => { levels[i] = v; return push() },
    }))
    return out
  })

  add(F.SIDETONE, async (dev) => ({
    id: 'sidetone', group: 'Audio', label: 'Sidetone', type: 'range', min: 0, max: 100, step: 1,
    note: 'Your own voice in the headset',
    value: (await dev.call(F.SIDETONE, 0))[0], format: (v) => v + '%',
    write: (v) => dev.call(F.SIDETONE, 1, [v]),
  }))

  add(F.HOST, async (dev) => {
    const r = await dev.call(F.HOST, 0)
    if (r[0] < 2) return null
    const options = []
    for (let i = 0; i < r[0]; i++) options.push({ v: i, label: String(i + 1) })
    return {
      id: 'host', group: 'Easy-Switch', label: 'Channel', type: 'choice', options, value: r[1],
      confirm: 'Switching sends this device to another computer',
      volatile: true, // never replay this one on connect
      write: (v) => dev.call(F.HOST, 1, [v], { noReply: true }),
    }
  })

  T.buildSettings = async function (dev) {
    const all = []
    for (const [feat, fn] of builders) {
      if (!dev.has(feat)) continue
      try {
        const made = await fn(dev)
        if (made) all.push(...[].concat(made))
      } catch (e) {
        console.warn(dev.name, 'feature 0x' + feat.toString(16), e.message)
      }
    }
    // a device should not show two DPI or rate controls if it has both generations
    const seen = new Set()
    return all.filter((s) => !seen.has(s.id) && seen.add(s.id))
  }
})()
