// Product pictures. They ship with the app in img/ and are used untouched;
// the one device the pack does not cover (C920) falls back to Logitech's image server.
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

  // a box that holds the picture, or hides itself when there is none
  T.picture = function (name, cls) {
    const box = document.createElement('div')
    box.className = 'pic ' + (cls || '')
    const url = find(name)
    if (!url) {
      box.classList.add('none')
      return box
    }
    const img = document.createElement('img')
    img.alt = ''
    img.draggable = false
    img.onerror = () => box.classList.add('none')
    // a missing online file comes back as a 1px gif, which is not a picture
    img.onload = () => img.naturalWidth < 40 && box.classList.add('none')
    img.src = url
    box.append(img)
    return box
  }
})()
