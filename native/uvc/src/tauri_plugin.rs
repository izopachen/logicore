//! The Tauri side: four commands the page calls, and the plugin that holds the cameras.
//!
//! In the app's `lib.rs`:
//!     .plugin(logicore_uvc::tauri_plugin::init())
//! and in the page: `window.__TAURI__.core.invoke('plugin:uvc|controls', { id })`

use crate::{CameraInfo, Cameras, Control};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

type R<T> = std::result::Result<T, String>;

#[tauri::command]
fn list(cams: State<'_, Cameras>) -> R<Vec<CameraInfo>> {
    cams.list().map_err(|e| e.to_string())
}

#[tauri::command]
fn controls(cams: State<'_, Cameras>, id: String) -> R<Vec<Control>> {
    cams.controls(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn set(cams: State<'_, Cameras>, id: String, key: String, value: f64) -> R<()> {
    cams.set(&id, &key, value).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_auto(cams: State<'_, Cameras>, id: String, key: String, on: bool) -> R<()> {
    cams.set_auto(&id, &key, on).map_err(|e| e.to_string())
}

pub fn init<Rt: Runtime>() -> TauriPlugin<Rt> {
    Builder::new("uvc")
        .invoke_handler(tauri::generate_handler![list, controls, set, set_auto])
        .setup(|app, _| {
            app.manage(Cameras::new().map_err(|e| e.to_string())?);
            Ok(())
        })
        .build()
}
