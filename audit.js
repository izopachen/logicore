// Development only: walks every screen and tab and lists text that is cut off or runs into its neighbour.
module.exports = function audit(win, app) {
  const js = (code) => win.webContents.executeJavaScript(code)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const check = `(() => {
    const out = []
    const vis = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const txt = (n) => n.textContent.trim().slice(0, 40)
    for (const n of document.querySelectorAll('.lbl, .drop-head, .seg, .chips, .unit, h2, .status, .tabs, .rows-title, .btn, .field, .line, .dock, .val, .note, .name, .sub')) {
      if (!vis(n)) continue
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible') out.push('overflows its box: ' + n.className + ' "' + txt(n) + '" ' + n.scrollWidth + '>' + n.clientWidth)
    }
    for (const row of document.querySelectorAll('.row, .line')) {
      if (!vis(row)) continue
      const kids = [...row.children].filter(vis)
      for (let i = 0; i + 1 < kids.length; i++) {
        const a = kids[i].getBoundingClientRect(), b = kids[i + 1].getBoundingClientRect()
        const range = document.createRange(); range.selectNodeContents(kids[i]); const t = range.getBoundingClientRect()
        if (Math.abs(a.top - b.top) < a.height && t.right > b.left - 6) out.push('runs into next: "' + txt(kids[i]) + '" by ' + Math.round(t.right - b.left + 6))
      }
      const rr = row.getBoundingClientRect()
      for (const k of row.querySelectorAll('*')) { const r = k.getBoundingClientRect(); if (r.width && r.right > rr.right + 2) { out.push('sticks out of row: ' + k.className + ' "' + txt(k) + '"'); break } }
    }
    const rows = document.querySelector('.rows'); if (rows && rows.scrollWidth > rows.clientWidth + 1) out.push('rows scroll sideways ' + rows.scrollWidth + '>' + rows.clientWidth)
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page wider than window')
    return [...new Set(out)]
  })()`
  win.webContents.once('did-finish-load', async () => {
    await wait(2500)
    const say = async (where) => { const r = await js(check); for (const l of r) console.log('AUDIT ' + where + ' :: ' + l) }
    await say('Home')
    const names = await js(`[...document.querySelectorAll('.unit')].map((u) => u.textContent.trim())`)
    for (let i = 0; i < names.length; i++) {
      await js(`document.querySelectorAll('.unit')[${i}].click()`); await wait(900)
      const tabs = await js(`[...document.querySelectorAll('.tabs button')].map((b) => b.title)`)
      for (let t = 0; t < Math.max(tabs.length, 1); t++) {
        if (tabs.length) { await js(`document.querySelectorAll('.tabs button')[${t}].click()`); await wait(700) }
        await say(names[i].split('\n')[0] + ' / ' + (tabs[t] || '-'))
        // open every dropdown once: its list must fit too
        const n = await js(`document.querySelectorAll('.drop-head').length`)
        for (let d = 0; d < Math.min(n, 3); d++) {
          await js(`document.querySelectorAll('.drop-head')[${d}].click()`); await wait(250)
          const r = await js(`(() => { const m = document.querySelector('.drop-menu.open'); if (!m) return []; const out = []; for (const b of m.querySelectorAll('button')) if (b.scrollWidth > b.clientWidth + 1) out.push('menu item cut: ' + b.textContent.trim()); return out })()`)
          for (const l of r) console.log('AUDIT ' + names[i].split('\n')[0] + ' / ' + tabs[t] + ' :: ' + l)
          await js(`document.querySelectorAll('.drop-head')[${d}].click()`); await wait(200)
        }
      }
      await js(`document.querySelector('#back').click()`); await wait(900)
    }
    for (const k of [2, 3, 4]) { await js(`document.querySelector('.dock button:nth-child(${k})').click()`); await wait(900); await say('dock ' + k) }
    console.log('AUDIT done')
    app.quit()
  })
}
