# logicore-uvc

Camera settings straight over USB, for the Mac build under Tauri. Safari's engine shows the camera picture but offers almost none of its settings. Every USB webcam answers the same UVC control requests, so this asks the camera directly.

Settings it reads and writes, named as the web camera API names them:

| Setting | Automatic switch |
|---|---|
| zoom, pan, tilt | |
| focusDistance | focusMode |
| exposureTime (100 µs steps) | exposureMode |
| brightness, contrast, saturation, sharpness, gain, backlightCompensation | |
| colorTemperature | whiteBalanceMode |

Only the settings the camera itself lists are offered, with the camera's own ranges and steps.

## Try it on the Mac first

```
cd native/uvc
cargo run --example uvc                        # every camera and its settings
cargo run --example uvc -- set zoom 200        # move one
cargo run --example uvc -- auto focusMode on   # automatic focus back on
```

Run it with the camera's picture open in another app (Photo Booth or FaceTime) to check the picture keeps running while settings change.

## In the Tauri app

`src-tauri/Cargo.toml`:

```toml
[target.'cfg(target_os = "macos")'.dependencies]
logicore-uvc = { path = "../native/uvc", features = ["tauri"] }
```

`src-tauri/src/lib.rs`:

```rust
let builder = tauri::Builder::default();
#[cfg(target_os = "macos")]
let builder = builder.plugin(logicore_uvc::tauri_plugin::init());
```

`src-tauri/capabilities/default.json`: add `"uvc:default"` to `permissions`.

`tauri.conf.json`: `"app": { "withGlobalTauri": true }`, and the camera usage line in the bundle's Info.plist (`NSCameraUsageDescription`), which the picture needs anyway.

The page needs nothing else: `src/camera-uvc.js` loads after `camera.js`, and only switches on under Tauri on a Mac. It finds the USB camera with the same name as the picture's camera, and gives `camera.js` the camera's own settings in place of the web view's.

## What to check on real cameras

- macOS keeps the camera with its own driver. Setting requests go to the camera without taking it over, which is how dedicated Mac webcam apps work, but it has to be confirmed on your camera and macOS version.
- Exposure on some cameras only offers full auto rather than aperture priority; the code picks whichever the camera has.
- Built-in FaceTime cameras are not USB UVC devices, so they show only what Safari's engine offers.
