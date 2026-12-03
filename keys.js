// Presses keyboard shortcuts for button actions, without a native module.
// Windows: one PowerShell process stays open and taps keys through user32.
// Mac: each press goes through System Events (media keys through a tiny JXA script);
// macOS asks once for Accessibility permission.
const { spawn } = require('child_process')

const VK = {
  ctrl: 17, control: 17, shift: 16, alt: 18, win: 91, cmd: 91, meta: 91,
  left: 37, up: 38, right: 39, down: 40, tab: 9, enter: 13, return: 13, esc: 27, escape: 27, space: 32,
  backspace: 8, delete: 46, del: 46, insert: 45, home: 36, end: 35, pageup: 33, pagedown: 34, printscreen: 44,
  mediaplaypause: 179, medianext: 176, mediaprev: 177, volumeup: 175, volumedown: 174, volumemute: 173,
  plus: 187, minus: 189, comma: 188, period: 190,
}

// "Ctrl+Shift+P" -> [17, 16, 80]; null when a part is not a key we know
function parse(combo) {
  const out = []
  for (const part of combo.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    let code = VK[part]
    if (!code && /^[a-z0-9]$/.test(part)) code = part.toUpperCase().charCodeAt(0)
    if (!code && /^f([1-9]|1[0-9]|2[0-4])$/.test(part)) code = 111 + +part.slice(1)
    if (!code) return null
    out.push(code)
  }
  return out.length ? out : null
}

// one line per job: key codes "17,67", a cursor move "m,x,y", or "q" to ask whether Ctrl is down
const SCRIPT = [
  '$sig = \'[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\'',
  '$k = Add-Type -MemberDefinition $sig -Name Tap -Namespace Tether -PassThru',
  '[void]$k::SetProcessDPIAware()',
  'while (($line = [Console]::In.ReadLine()) -ne $null) {',
  '  if ($line -eq "q") { [Console]::Out.WriteLine([int](($k::GetAsyncKeyState(17) -band 0x8000) -ne 0)); [Console]::Out.Flush(); continue }',
  '  if ($line.StartsWith("m,")) { $p = $line.Split(","); [void]$k::SetCursorPos([int]$p[1], [int]$p[2]); continue }',
  '  $codes = @($line.Split(",") | ForEach-Object { [byte]$_ })',
  '  foreach ($c in $codes) { $k::keybd_event($c, 0, 0, [System.UIntPtr]::Zero) }',
  '  [array]::Reverse($codes)',
  '  foreach ($c in $codes) { $k::keybd_event($c, 0, 2, [System.UIntPtr]::Zero) }',
  '}',
].join('\n')

let ps = null

// the shortcuts are written the Windows way; on a Mac they mean these
const MAC_SAME = {
  'ctrl+y': 'cmd+shift+z', 'alt+left': 'cmd+[', 'alt+right': 'cmd+]', 'win+shift+s': 'cmd+shift+4',
  'win+tab': 'control+up', 'win+d': 'f11', 'win+l': 'control+cmd+q',
}
const MAC_KEY = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, 9: 25, 7: 26, 8: 28, 0: 29, ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35,
  l: 37, j: 38, k: 40, n: 45, m: 46, plus: 24, minus: 27, comma: 43, period: 47,
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, esc: 53, escape: 53, delete: 117, del: 117,
  left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
}
const MAC_MOD = { cmd: 'command down', meta: 'command down', win: 'command down', ctrl: 'command down', control: 'control down', shift: 'shift down', alt: 'option down', option: 'option down' }
const MAC_MEDIA = { mediaplaypause: 16, medianext: 17, mediaprev: 18, volumeup: 0, volumedown: 1, volumemute: 7 }

function sendMac(combo) {
  let low = combo.toLowerCase().replace(/\s+/g, '')
  low = MAC_SAME[low] || low
  const parts = low.split('+').filter(Boolean)
  if (parts.length === 1 && MAC_MEDIA[parts[0]] != null) {
    const k = MAC_MEDIA[parts[0]]
    const jxa = `ObjC.import('Cocoa'); for (const down of [true, false]) { const ev = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14, $.NSZeroPoint, down ? 0xa00 : 0xb00, 0, 0, $(), 8, (${k} << 16) | ((down ? 0xa : 0xb) << 8), -1); $.CGEventPost(0, ev.CGEvent) }`
    spawn('osascript', ['-l', 'JavaScript', '-e', jxa], { stdio: 'ignore' }).on('error', () => {})
    return true
  }
  const key = parts.pop(), mods = []
  for (const m of parts) {
    // ctrl means cmd on a Mac; the real control key is written 'control'
    const name = MAC_MOD[m]
    if (!name) return false
    if (!mods.includes(name)) mods.push(name)
  }
  const code = MAC_KEY[key]
  if (code == null) return false
  const script = `tell application "System Events" to key code ${code}` + (mods.length ? ` using {${mods.join(', ')}}` : '')
  spawn('osascript', ['-e', script], { stdio: 'ignore' }).on('error', () => {})
  return true
}

let answers = [] // waiting for the helper's reply to "q"
function helper() {
  if (!ps || ps.killed || ps.exitCode != null) {
    ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    ps.on('error', () => (ps = null))
    let buf = ''
    ps.stdout.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
        const next = answers.shift()
        if (next) next(line === '1')
      }
    })
  }
  return ps
}

function send(combo) {
  if (process.platform === 'darwin') return sendMac(String(combo))
  const codes = parse(combo)
  if (!codes || process.platform !== 'win32') return false
  helper().stdin.write(codes.join(',') + '\n')
  return true
}

// puts the cursor at a point in screen pixels (Flow, arriving from the other computer)
function moveTo(x, y) {
  if (process.platform === 'win32') return helper().stdin.write('m,' + Math.round(x) + ',' + Math.round(y) + '\n')
  if (process.platform === 'darwin') {
    const jxa = `ObjC.import('CoreGraphics'); $.CGWarpMouseCursorPosition({ x: ${Math.round(x)}, y: ${Math.round(y)} }); $.CGAssociateMouseAndMouseCursorPosition(true)`
    spawn('osascript', ['-l', 'JavaScript', '-e', jxa], { stdio: 'ignore' }).on('error', () => {})
  }
}

// whether Ctrl (Control on a Mac) is held right now
function ctrlDown() {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      answers.push(resolve)
      helper().stdin.write('q\n')
      setTimeout(() => { const i = answers.indexOf(resolve); if (i >= 0) { answers.splice(i, 1); resolve(false) } }, 400)
    })
  }
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      const p = spawn('osascript', ['-l', 'JavaScript', '-e', "ObjC.import('Cocoa'); ($.NSEvent.modifierFlags & (1 << 18)) ? '1' : '0'"])
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.on('close', () => resolve(out.trim() === '1'))
      p.on('error', () => resolve(false))
    })
  }
  return Promise.resolve(false)
}

function stop() {
  if (ps) ps.kill()
}

module.exports = { send, stop, parse, moveTo, ctrlDown }
