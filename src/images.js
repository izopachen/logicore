// Product pictures. They ship with the app in img/ and are used untouched;
// the one device the pack does not cover (C920) falls back to Logitech's image server,
// and anything else gets a line drawing of its kind.
(function () {
  const T = window.T

  // names the devices report that do not line up with a file name
  const SPECIAL = [
    [/pro\s*x.*headset|^pro\s*x$/i, 'PRO_Series/PRO_X_Headset.png'],
    [/master\s*3/i, 'MX_Mice/MX_Master_3S_Graphite.png'], // the 3 and the 3S share one body
    [/mx\s*keys(?!\s*mini)/i, 'MX_Keyboards/MX_Keys_S_Graphite.png'],
    [/craft/i, 'MX_Keyboards/Craft_Graphite.png'],
  ]
  const REMOTE = 'https://resource.logitech.com/e_trim/w_1206,c_limit,q_auto,f_auto,dpr_1.0/d_transparent.gif/content/dam/logitech/en/products/'
  const ONLINE = [
    [/c920/i, REMOTE + 'webcams/c920/gallery/c920-gallery-1.png'],
  ]

  const loose = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

  function find(name) {
    const hit = SPECIAL.find((r) => r[0].test(name))
    if (hit) return 'img/' + hit[1]
    const n = loose(name)
    const row = (T.pictures || []).find((r) => n.includes(loose(r[0])))
    if (row) return 'img/' + row[1]
    const web = ONLINE.find((r) => r[0].test(name))
    return web ? web[1] : ''
  }

  T.pictureFile = (name) => find(name).replace(/^img\//, '')

  // Line drawings for devices with no picture, one per kind, on a 120 grid.
  // The stroke keeps one weight whatever size the box is.
  const ART = {
    mouse: '<path d="M60 14c-17 0-27 12-27 29v34c0 18 12 31 27 31s27-13 27-31V43c0-17-10-29-27-29Z"/><path d="M60 14v30M33 47c9 3 18 4 27 4s18-1 27-4" opacity=".55"/><rect x="56.5" y="24" width="7" height="13" rx="3.500"/>',
    keyboard: '<rect x="8" y="38" width="104" height="44" rx="6"/><path d="M19 50h4M31 50h4M43 50h4M55 50h4M67 50h4M79 50h4M91 50h10M19 60h8M35 60h4M47 60h4M59 60h4M71 60h4M83 60h4M95 60h6M19 70h8M35 70h50M93 70h8" opacity=".6"/>',
    headset: '<path d="M26 66V54a34 34 0 0 1 68 0v12"/><rect x="18" y="60" width="16" height="30" rx="7"/><rect x="86" y="60" width="16" height="30" rx="7"/><path d="M26 90c0 10 8 15 20 15h8" opacity=".6"/><circle cx="57" cy="105" r="3"/>',
    camera: '<rect x="18" y="34" width="84" height="34" rx="17"/><circle cx="60" cy="51" r="10"/><circle cx="60" cy="51" r="4" opacity=".6"/><circle cx="88" cy="51" r="1.500" opacity=".6"/><path d="M48 68v6c0 5 5 8 12 8s12-3 12-8v-6M44 96h32M60 82v14" opacity=".6"/>',
    other: '<rect x="30" y="30" width="60" height="60" rx="14"/><circle cx="60" cy="60" r="9" opacity=".6"/>',
  }
  // only when the caller does not know the kind
  const KIND = [
    [/key|craft|tkl|\bpop\b/i, 'keyboard'],
    [/headset|headphone|astro|\bzone\b/i, 'headset'],
    [/cam|brio|\bc\d{3}\b/i, 'camera'],
    [/mouse|master|anywhere|superlight|superstrike|ergo|lift|pro wireless/i, 'mouse'],
  ]

  function kindOf(kind, name) {
    if (ART[kind]) return kind
    const hit = KIND.find((r) => r[0].test(name || ''))
    return hit ? hit[1] : 'other'
  }

  function art(kind, name) {
    const k = kindOf(kind, name)
    const d = document.createElement('div')
    d.className = 'art art-' + k
    d.innerHTML = '<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ART[k] + '</svg>'
    return d
  }

  // a box that holds the picture, or a drawing of the kind of device when there is none
  T.picture = function (name, cls, kind) {
    const box = document.createElement('div')
    box.className = 'pic ' + (cls || '')
    const url = find(name)
    const none = () => {
      if (box.classList.contains('none')) return
      box.classList.add('none')
      box.textContent = ''
      box.append(art(kind, name))
    }
    if (!url) {
      none()
      return box
    }
    const img = document.createElement('img')
    img.alt = ''
    img.draggable = false
    img.onerror = none
    // a missing online file comes back as a 1px gif, which is not a picture
    img.onload = () => img.naturalWidth < 40 && none()
    img.src = url
    box.append(img)
    return box
  }
})()
