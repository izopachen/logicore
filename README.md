# Logicore

One window for Logitech mice, keyboards, headsets and webcams.

Run `start.bat`. The first run downloads Electron into this folder, after that it opens straight away.
`start.bat --demo` opens it with simulated devices.

- `main.js` window, device permissions and the Actions Ring overlay
- `keys.js` presses shortcuts on Windows for button actions
- `src/actions.js` what buttons and keys do (remaps, gestures, shortcuts)
- `src/hidpp.js` HID++ 2.0 transport and device discovery
- `src/settings.js` what each device feature turns into on screen
- `src/camera.js` webcam controls
- `src/images.js`, `src/img/` product pictures, used untouched
- `src/icons.js` the line icons
- `src/ui.js`, `src/styles.css` the interface
- `test/protocol.js` runs the protocol code against simulated devices (`npm test`)

## Tauri build (branch `tauri`)

The same page in `src/`, with a Rust shell in `src-tauri/` instead of Electron: about a tenth of the size, less memory, faster start.

- `src/tauri-bridge.js` gives the page the same `window.tether` and `navigator.hid` it has under Electron; under Electron it does nothing.
- Devices: `src-tauri/src/hid.rs` (hidapi). Shortcuts, cursor, screens: `input.rs`. Flow: `flow.rs`, wire-compatible with the Electron build, so the two pair and cross with each other.
- Mac camera settings over USB: `native/uvc` (see its README).
- Settings saved by the Electron build are read once on first start. Flow pairs are not: pair again once.

Build: `npx @tauri-apps/cli@2 build` on the system you build for. Every push to `tauri` builds Windows and both Macs on GitHub; the installers are under the run's Artifacts.

Development helpers: `LOGICORE_QUERY=demo=1` opens with simulated devices, `LOGICORE_EVAL='T.go("flow")'` runs a line in the page after start, `LOGICORE_FLOW_PORT` and `LOGICORE_FLOW_TEST=show|join` run the two-app Flow test against `flowtest.js`.
