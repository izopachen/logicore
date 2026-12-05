// draws the eight slots; used by the overlay and by the settings preview
(function () {
  const T = window.T

  T.drawRing = function (box, slots, onPick, selected) {
    box.textContent = ''
    slots.forEach((slot, i) => {
      const a = (i / slots.length) * Math.PI * 2 - Math.PI / 2 // slot 0 at the top, then clockwise
      const b = document.createElement('button')
      b.className = (slot ? '' : 'empty') + (i === selected ? ' on' : '')
      b.style.left = 50 + Math.cos(a) * 36 + '%'
      b.style.top = 50 + Math.sin(a) * 36 + '%'
      b.title = slot ? slot.label : 'Empty'
      b.append(T.icon(slot ? slot.icon : 'plus'))
      b.onclick = () => onPick(i)
      box.append(b)
    })
    return box
  }

  // overlay mode: the shell opened the page with the slots in the address (Electron) or handed them over (Tauri)
  const raw = new URLSearchParams(location.search).get('slots')
  const given = raw ? JSON.parse(raw) : window.RING_SLOTS
  if (!given || !window.tether) return
  const show = (slots) => {
    const box = T.drawRing(document.getElementById('ring'), slots, (i) => window.tether.pickRing(i))
    const mid = document.createElement('button')
    mid.className = 'mid'
    mid.append(T.icon('close'))
    mid.onclick = () => window.tether.pickRing(-1)
    box.append(mid)
  }
  show(given)
  // Tauri keeps the ring window and sends new slots each time it shows
  if (window.__TAURI__) window.__TAURI__.event.listen('ring-slots', (e) => show(e.payload))
})()
