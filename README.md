# Logicore

One window for Logitech mice, keyboards, headsets and webcams, with Flow to move them between computers.

Built with Tauri: the interface is the web page in `src/`, the shell around it is Rust in `src-tauri/`. The earlier Electron build lives on the `electron` branch.

## Installers

Releases live on GitHub under **Releases**: the setup `.exe` for Windows and a `.dmg` each for Apple Silicon and Intel Macs. The Mac apps are signed with Developer ID and notarized. Windows is not signed yet, so SmartScreen asks once.

The app updates itself from those releases. A little after it starts, and every few hours after that, it checks for a newer version and shows a notice with **Update** and **Later**. It never installs without asking. **Settings** shows the current version and has a **Check for updates** button.

To cut a release, set the new version in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, commit, then tag and push it (`git tag v0.33.0 && git push origin main v0.33.0`). The **Release** workflow builds all three, signs them, and publishes the release with `latest.json`, which the apps check. The updater signing key is in the `TAURI_SIGNING_PRIVATE_KEY` repo secret, and a copy is at `~/.config/logicore/updater.key` on the release machine. Lose it and installed apps can no longer update.

Every push to `main` also builds all three under **Actions** → **Build** → **Artifacts**, for testing.

To build on your own machine, install Rust and Node, then run `npx @tauri-apps/cli@2 build` on the system you build for. Mac builds are ad-hoc signed unless `APPLE_SIGNING_IDENTITY` is set. To try the update notice in the browser, open `src/index.html?demo&fakeupdate=0.33.0`.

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
