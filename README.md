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
