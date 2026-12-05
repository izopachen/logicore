# Logicore

One window for Logitech mice, keyboards, headsets and webcams, with Flow to move them between computers.

Built with Tauri: the interface is the web page in `src/`, the shell around it is Rust in `src-tauri/`. The earlier Electron build lives on the `electron` branch.

## Installers

Every push to `main` builds Windows and both kinds of Mac on GitHub. Open **Actions**, pick the latest **Build** run, and download from **Artifacts**:

- **Logicore-Windows**: the setup `.exe`
- **Logicore-Mac-AppleSilicon** and **Logicore-Mac-Intel**: the `.dmg`

To build on your own machine: install Rust and Node, then `npx @tauri-apps/cli@2 build` on the system you build for.

## Where things are

- `src/ui.js`, `src/styles.css` the interface
- `src/hidpp.js` HID++ 2.0 transport and device discovery
- `src/settings.js` what each device feature turns into on screen
- `src/actions.js` what buttons and keys do (remaps, gestures, shortcuts, the Actions Ring)
- `src/camera.js` webcam controls; `src/camera-uvc.js` fills them in on a Mac, where the web view has none
- `src/images.js`, `src/img/` product pictures, used untouched
- `src/icons.js` the line icons
- `src/tauri-bridge.js` gives the page `window.tether` and `navigator.hid`, answered by the Rust side
- `src-tauri/src/hid.rs` devices over hidapi, shaped as WebHID shapes them
- `src-tauri/src/input.rs` shortcuts, cursor, screens and the Ctrl key, through the system itself
- `src-tauri/src/flow.rs` Flow; the same protocol as the Electron build, so the two pair with each other
- `src-tauri/src/legacy.rs` reads settings saved by the Electron build, once, on first start
- `src-tauri/windows/` installer hooks and side picture; `src-tauri/dmg-background.png` the Mac disk image
- `native/uvc` Mac camera settings over USB (see its README)
- `test/protocol.js` runs the protocol code against simulated devices: `node test/protocol.js`

## Development

- `LOGICORE_QUERY=demo=1` opens with simulated devices
- `LOGICORE_EVAL='T.go("flow")'` runs a line in the page after start
- `LOGICORE_FLOW_PORT` and `LOGICORE_FLOW_TEST=show|join` run the two-app Flow test against `flowtest.js` on the `electron` branch
