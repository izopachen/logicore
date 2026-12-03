// small things remembered on this machine (localStorage)
(function () {
  const T = (window.T = window.T || {})
  const demo = new URLSearchParams(location.search).has('demo') || !!window.TETHER_DEMO
  const NS = demo ? 'tether.demo.' : 'tether.' // simulated devices never mix with real ones
  T.demo = demo
  T.store = {
    get(k, fallback) {
      try {
        const v = localStorage.getItem(NS + k)
        return v == null ? fallback : JSON.parse(v)
      } catch (e) {
        return fallback
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(NS + k, JSON.stringify(v))
      } catch (e) {}
    },
  }
})()
