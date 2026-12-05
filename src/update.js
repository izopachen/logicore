// New versions: looks on GitHub Releases a little after start and every few hours,
// then asks with a small notice. Nothing installs without a press on Update.
// Needs window.tether.update (the Tauri shell); in the browser it stays out of the way.
(function () {
  const T = window.T
  const shell = window.tether && window.tether.update
  const query = new URLSearchParams(location.search)

  const FIRST = 8000
  const EVERY = 4 * 60 * 60 * 1000

  // for trying the notice in the browser: ?demo&fakeupdate=0.33.0, or T.update.fake('0.33.0')
  let fakeVersion = query.get('fakeupdate')
  const fake = {
    version: async () => 'demo',
    check: async () => {
      await new Promise((r) => setTimeout(r, 600))
      if (!fakeVersion) return null
      return {
        version: fakeVersion,
        install: async (onProgress) => {
          for (let i = 1; i <= 40; i++) {
            await new Promise((r) => setTimeout(r, 70))
            onProgress(i / 40)
          }
          await new Promise((r) => setTimeout(r, 900))
          location.reload()
        },
      }
    },
  }
  const api = () => (fakeVersion ? fake : shell)

  let found = null // { version, install }
  let laterFor = '' // the version the notice was put off for, until the next check
  let installing = false
  let status = '' // what the last check said, for the settings row
  let current = ''
  const watchers = new Set()
  const tell = () => watchers.forEach((fn) => fn())

  function el(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  // ---------- the notice ----------

  let $notice = null
  function noticeBox() {
    if (!$notice) {
      $notice = el('div', 'update')
      $notice.setAttribute('role', 'status')
      document.body.append($notice)
    }
    $notice.textContent = ''
    $notice.classList.remove('busy', 'away')
    return $notice
  }

  function showNotice() {
    if (!found || installing || laterFor === found.version) return
    noticeBox()
    const text = el('div', 'update-text')
    text.append(el('strong', null, 'Logicore ' + found.version + ' is available'), el('span', null, 'It installs in a moment and reopens the app'))
    const later = el('button', 'btn', 'Later')
    later.onclick = () => {
      laterFor = found.version
      hideNotice()
    }
    const go = el('button', 'btn solid', 'Update')
    go.onclick = install
    const acts = el('div', 'update-acts')
    acts.append(later, go)
    $notice.append(T.icon('update'), text, acts)
  }

  function hideNotice() {
    if (!$notice) return
    const n = $notice
    $notice = null
    n.classList.add('away')
    setTimeout(() => n.remove(), 220)
  }

  async function install() {
    if (!found || installing) return
    installing = true
    status = 'Downloading and installing ' + found.version
    tell()
    const n = noticeBox()
    n.classList.add('busy')
    const text = el('div', 'update-text')
    const title = el('strong', null, 'Downloading Logicore ' + found.version)
    const line = el('span', null, 'Starting')
    const bar = el('div', 'update-bar')
    const fill = el('i')
    bar.append(fill)
    text.append(title, line, bar)
    n.append(T.icon('update'), text)
    try {
      await found.install((part) => {
        if (part == null) { line.textContent = 'Downloading'; bar.classList.add('loose'); return }
        fill.style.transform = 'scaleX(' + part + ')'
        line.textContent = part < 1 ? Math.round(part * 100) + '%' : 'Installing, then reopening'
        if (part >= 1) title.textContent = 'Installing Logicore ' + found.version
      })
      title.textContent = 'Reopening Logicore'
    } catch (e) {
      installing = false
      status = 'The update did not install. Try again from Settings'
      title.textContent = 'The update did not install'
      line.textContent = 'Try again later from Settings'
      bar.remove()
      const close = el('button', 'btn', 'Close')
      close.onclick = hideNotice
      const acts = el('div', 'update-acts')
      acts.append(close)
      n.append(acts)
      tell()
    }
  }

  // ---------- checking ----------

  let checking = null
  function check(byHand) {
    const a = api()
    if (!a) return Promise.resolve()
    if (checking) return checking
    if (byHand) { status = 'Checking'; tell() }
    checking = a.check().then((u) => {
      found = u
      laterFor = '' // Later lasts until the next check
      status = u ? 'Logicore ' + u.version + ' is ready to install' : 'You have the latest version'
      showNotice()
    }, (e) => {
      // offline, or nothing published yet: the notice keeps quiet, Settings says what happened
      const why = String((e && e.message) || e || '')
      status = /valid release JSON|404|not found/i.test(why) ? 'No release has been published yet' : 'Could not reach GitHub. Check your connection and try again'
    }).finally(() => {
      checking = null
      tell()
    })
    return checking
  }

  T.update = {
    available: () => !!api(),
    version: () => current,
    found: () => found,
    installing: () => installing,
    status: () => status,
    check: () => check(true),
    install,
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn) },
    fake(v) {
      fakeVersion = v || '0.33.0'
      if (!shell) fake.version().then((x) => { current = x; tell() })
      return check(false)
    },
  }

  if (!api()) return
  api().version().then((v) => { current = v; tell() }, () => {})
  addEventListener('load', () => {
    setTimeout(() => check(false), FIRST)
    // a fresh look every few hours; a notice put off with Later comes back then
    setInterval(() => check(false), EVERY)
  })
})()
