// Line icons, drawn on a 24px grid with one stroke weight.
(function () {
  const T = (window.T = window.T || {})

  const P = {
    back: '<path d="M20 12H4m0 0 6-6m-6 6 6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    left: '<path d="m14.500 5-7 7 7 7"/>',
    right: '<path d="m9.500 5 7 7-7 7"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    battery: '<rect x="3" y="7" width="16" height="11" rx="2.5"/><path d="M21.5 11v3"/><rect x="6" y="10" width="10" height="5" rx="1" fill="currentColor" stroke="none"/>',

    home: '<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1v-7.5Z"/>',
    devices: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M7.5 14h9"/>',
    profiles: '<path d="m12 4 9 4.5-9 4.5-9-4.5L12 4Z"/><path d="m3 12.5 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
    get: '<path d="M7 13.5h18a2 2 0 0 1 2 2V31a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V15.5a2 2 0 0 1 2-2Z"/><path d="M2.5 37h27" /><path d="M16 4v16m0 0-5-5m5 5 5-5" class="ac"/><rect x="31" y="17" width="14" height="22" rx="2.5"/><path d="M36 35.5h4"/><path d="M8 28.5h16" opacity=".4"/>',
    wifi: '<rect x="2.5" y="26" width="14" height="10" rx="1.6"/><path d="M1 39h17.5"/><rect x="31.5" y="26" width="14" height="10" rx="1.6"/><path d="M29.5 39h17.5"/><path d="M13 15a15.5 15.5 0 0 1 22 0M17 19a9.5 9.5 0 0 1 14 0" class="ac"/><circle cx="24" cy="23.5" r="1.5" class="ac f"/>',
    mouse: '<path d="M24 5c-7 0-11.5 5-11.5 12v13c0 7.5 5 13 11.5 13s11.5-5.5 11.5-13V17C35.5 10 31 5 24 5Z"/><path d="M24 5v12M12.5 17h23" opacity=".45"/><rect x="22.4" y="9" width="3.2" height="6" rx="1.6"/><circle cx="19" cy="28" r="1.3" class="ac f"/><circle cx="24" cy="28" r="1.3" opacity=".5"/><circle cx="29" cy="28" r="1.3" opacity=".5"/><path d="M16.5 32.5h15" class="ac"/>',
    switchon: '<rect x="2.5" y="10" width="19" height="14" rx="2"/><path d="M8 28.5h8M12 24v4.5"/><rect x="26.5" y="10" width="19" height="14" rx="2"/><path d="M32 28.5h8M36 24v4.5"/><path d="M14 17h20m0 0-3.5-3.5M34 17l-3.5 3.5" class="ac"/><path d="M19 34l2.2 8 1.6-3.4 3.4 3.2 1.6-1.6-3.2-3.4 3.4-1.6Z" class="ac"/>',
    flow: '<rect x="2.5" y="5" width="8.5" height="11" rx="1.8"/><rect x="13" y="5" width="8.5" height="11" rx="1.8"/><path d="M8 19.5h8m-2.2-2.2 2.2 2.2-2.2 2.2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5l1.6 2.3 2.8-.4.9 2.7 2.5 1.3-.9 2.6.9 2.6-2.5 1.300-.9 2.700-2.800-.4L12 20.500l-1.600-2.300-2.800.4-.9-2.700-2.500-1.300.9-2.600-.9-2.600 2.500-1.300.9-2.700 2.800.4L12 3.500Z"/>',

    // actions
    copy: '<rect x="9" y="9" width="11" height="11" rx="2.500"/><path d="M5.500 15H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v.500"/>',
    cut: '<circle cx="6.500" cy="6.500" r="2.500"/><circle cx="6.500" cy="17.500" r="2.500"/><path d="M8.500 8.200 20 18M8.500 15.800 20 6"/>',
    paste: '<rect x="5" y="5" width="14" height="16" rx="2.500"/><rect x="9" y="3" width="6" height="4" rx="1.200"/><path d="M9 12h6M9 16h4"/>',
    undo: '<path d="M8 6 4 10l4 4"/><path d="M4 10h10a5 5 0 0 1 0 10h-3"/>',
    redo: '<path d="m16 6 4 4-4 4"/><path d="M20 10H10a5 5 0 0 0 0 10h3"/>',
    play: '<path d="M8 5.500v13l10.500-6.500L8 5.500Z"/>',
    next: '<path d="M6 6v12l9-6-9-6ZM18 6v12"/>',
    prev: '<path d="M18 6v12l-9-6 9-6ZM6 6v12"/>',
    volup: '<path d="M4 10v4h3l4.500 3.500v-11L7 10H4Z"/><path d="M15 9.500a3.500 3.500 0 0 1 0 5M17.500 7a7 7 0 0 1 0 10"/>',
    voldown: '<path d="M4 10v4h3l4.500 3.500v-11L7 10H4Z"/><path d="M15 9.500a3.500 3.500 0 0 1 0 5"/>',
    mute: '<path d="M4 10v4h3l4.500 3.500v-11L7 10H4Z"/><path d="m15.500 9.500 5 5m0-5-5 5"/>',
    shot: '<path d="M4 9V6.500A1.500 1.500 0 0 1 5.500 5H8M16 5h2.500A1.500 1.500 0 0 1 20 6.500V9M20 15v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 19H5.500A1.500 1.500 0 0 1 4 17.500V15"/><circle cx="12" cy="12" r="2.500"/>',
    tasks: '<rect x="3.500" y="6" width="10" height="8" rx="1.500"/><rect x="10.500" y="10" width="10" height="8" rx="1.500"/>',
    desktop: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M9 20.500h6M12 17v3.500"/>',
    lock: '<rect x="5" y="10.500" width="14" height="10" rx="2.500"/><path d="M8 10.500V8a4 4 0 0 1 8 0v2.500"/>',
    save: '<path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
    find: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500"/>',
    update: '<path d="M12 4v11m0 0-4.500-4.500M12 15l4.500-4.500"/><path d="M4.500 15.500v2A2.500 2.500 0 0 0 7 20h10a2.500 2.500 0 0 0 2.500-2.500v-2"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    // a macro: three steps running into one another
    macro: '<path d="M4 7.500h4.500M4 12h8.500M4 16.500h12.500"/><path d="m17.500 9.500 2.500 2.500-2.500 2.500"/>',
    star: '<path d="m12 4 2.400 5.200 5.600.600-4.200 3.800 1.200 5.600L12 16.300 7 19.200l1.200-5.600L4 9.800l5.600-.600L12 4Z"/>',

    // tabs, one per settings group
    Performance: '<path d="M4.500 17a8 8 0 1 1 15 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14.500" r="1.300"/>',
    'Scroll wheel': '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v4"/>',
    'Thumb wheel': '<rect x="3" y="8" width="18" height="8" rx="4"/><path d="M8 12h8m-8 0 2-2m-2 2 2 2m6-2-2-2m2 2-2 2"/>',
    'Actions Ring': '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="5.500" r="1.300" fill="currentColor"/><circle cx="18.500" cy="12" r="1.300" fill="currentColor"/><circle cx="12" cy="18.500" r="1.300" fill="currentColor"/><circle cx="5.500" cy="12" r="1.300" fill="currentColor"/>',
    Lens: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    Stream: '<rect x="3" y="6" width="13" height="12" rx="2.500"/><path d="m16 10.500 5-3v9l-5-3"/>',
    Buttons: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M6 10h12M12 3v7"/>',
    HITS: '<path d="M12 3.500a7 7 0 0 0-7 7V13h7V3.500Z"/><path d="M12 3.500a7 7 0 0 1 7 7V13h-7"/><path d="m8.500 17 3.500 3.500 3.500-3.500"/>',
    act: '<path d="M12 4v9.500m0 0-4-4m4 4 4-4"/><path d="M5 19.500h14"/>',
    rt: '<path d="M12 19.500V10m0 0-4 4m4-4 4 4"/><path d="M5 4.500h14"/>',
    hap: '<path d="M12 4v7.500m0 0-3.500-3.500M12 11.500l3.500-3.500"/><path d="M4 17c1.300-1.600 2.700-1.600 4 0s2.700 1.600 4 0 2.700-1.600 4 0 2.700 1.600 4 0"/>',
    reset: '<path d="M5.500 12a6.500 6.500 0 1 0 2-4.700"/><path d="M5.500 4v4h4"/>',
    info: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8v.01"/>',
    test: '<path d="M12 3.500a6 6 0 0 0-6 6v5a6 6 0 0 0 12 0v-5a6 6 0 0 0-6-6Z"/><path d="M12 3.500V10"/><path d="M3 8.500 1.500 7M3 12H1M21 8.500 22.500 7M21 12h2"/>',
    Triggers: '<path d="M12 3.500a7 7 0 0 0-7 7V13h7V3.500Z"/><path d="M12 3.500a7 7 0 0 1 7 7V13h-7"/><path d="m8.500 17 3.500 3.500 3.500-3.500"/>',
    Haptics: '<rect x="9" y="5" width="6" height="14" rx="3"/><path d="M5.500 9v6M2.500 10.500v3M18.500 9v6M21.500 10.500v3"/>',
    Backlight: '<circle cx="12" cy="12" r="3.500"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M5.600 18.400l1.800-1.800M16.600 7.400l1.800-1.800"/>',
    Keys: '<rect x="3" y="6" width="18" height="12" rx="2.500"/><path d="M7 10h.010M10.500 10h.010M14 10h.010M17.500 10h.010M7.500 14h9"/>',
    Crown: '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.500"/><path d="M12 4.500V7"/>',
    Equaliser: '<path d="M5 20V10M5 7V4M12 20v-5M12 12V4M19 20v-9M19 8V4"/><path d="M3 10h4M10 15h4M17 8h4"/>',
    Audio: '<path d="M5 14v-2a7 7 0 0 1 14 0v2"/><rect x="3.500" y="13" width="4" height="6.500" rx="1.800"/><rect x="16.500" y="13" width="4" height="6.500" rx="1.800"/>',
    'Easy-Switch': '<path d="M4 8h13m0 0-3-3m3 3-3 3M20 16H7m0 0 3-3m-3 3 3 3"/>',
    Framing: '<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/>',
    Focus: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    Exposure: '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500v17"/><path d="M12 3.500a8.500 8.500 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
    Colour: '<path d="M12 3.500s6 6.200 6 10.500a6 6 0 0 1-12 0c0-4.300 6-10.500 6-10.500Z"/>',
    Image: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  }

  T.icon = function (name) {
    const span = document.createElement('span')
    span.className = 'ic'
    span.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round">' +
      (P[name] || P.settings) + '</svg>'
    return span
  }

  // larger drawings for the Flow setup steps, drawn on a 48 grid
  T.art = function (name) {
    const span = document.createElement('span')
    span.className = 'ic art'
    span.innerHTML = '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">' + P[name] + '</svg>'
    return span
  }
})()
