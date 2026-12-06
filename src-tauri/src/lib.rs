//! Logicore on Tauri: the page is the same as in the Electron build; this side
//! gives it the devices, presses shortcuts, shows the Actions Ring and runs Flow.

mod flow;
mod hid;
mod input;
mod legacy;

use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

// ---------- button actions: shortcuts and the Actions Ring ----------

#[tauri::command]
fn keys(combo: String) {
    // a Mac asks once for Accessibility permission, the first time it is needed
    if input::allowed(true) {
        input::send(&combo);
    }
}

/// a macro's text, typed as itself
#[tauri::command]
fn type_text(text: String) {
    if input::allowed(true) {
        input::type_text(&text);
    }
}

#[derive(Deserialize, Clone, serde::Serialize)]
struct Slot {
    combo: Option<String>,
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

#[derive(Deserialize)]
struct RingCfg {
    slots: Vec<Option<Slot>>,
    size: Option<String>,
}

#[derive(Default)]
struct Ring {
    slots: Mutex<Vec<Option<Slot>>>,
    shown: AtomicU64, // each showing gets a number, so an old timer never hides a newer ring
}

/// a small see-through window at the cursor; it never takes focus, so the
/// shortcut it sends lands in whatever app was being used
/// (async: a window made inside a plain command would lock up on Windows)
#[tauri::command]
async fn ring(app: AppHandle, ring: tauri::State<'_, Ring>, cfg: RingCfg) -> Result<(), String> {
    let size = match cfg.size.as_deref() {
        Some("small") => 250.0,
        Some("large") => 370.0,
        _ => 310.0,
    };
    *ring.slots.lock().unwrap() = cfg.slots.clone();
    let slots = serde_json::to_string(&cfg.slots).unwrap_or("[]".into());
    let at = app.cursor_position().map_err(|e| e.to_string())?;
    let scale = app.monitor_from_point(at.x, at.y).ok().flatten().map(|m| m.scale_factor()).unwrap_or(1.0);
    let half = size * scale / 2.0;
    let pos = PhysicalPosition::new((at.x - half).round() as i32, (at.y - half).round() as i32);
    let win = match app.get_webview_window("ring") {
        Some(w) => {
            let _ = w.emit("ring-slots", &cfg.slots);
            w
        }
        None => WebviewWindowBuilder::new(&app, "ring", WebviewUrl::App("ring.html".into()))
            .initialization_script(&format!("window.RING_SLOTS = {slots};"))
            .title("Actions Ring")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focused(false)
            .visible(false)
            .inner_size(size, size)
            .build()
            .map_err(|e| e.to_string())?,
    };
    let _ = win.set_size(LogicalSize::new(size, size));
    let _ = win.set_position(pos);
    let _ = win.show();
    let n = ring.shown.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(6));
        let r = app.state::<Ring>();
        if r.shown.load(Ordering::SeqCst) == n {
            if let Some(w) = app.get_webview_window("ring") {
                let _ = w.hide();
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn ring_pick(app: AppHandle, ring: tauri::State<'_, Ring>, slot: i64) {
    ring.shown.fetch_add(1, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("ring") {
        let _ = w.hide();
    }
    let picked = ring.slots.lock().unwrap().get(slot.max(0) as usize).cloned().flatten().filter(|_| slot >= 0);
    // a macro slot: the page runs macros, once the ring is gone
    if let Some(id) = picked.as_ref().and_then(|s| s.rest.get("macro")).and_then(|v| v.as_str()).map(String::from) {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            let _ = app.emit_to("main", "ring-macro", id);
        });
        return;
    }
    if let Some(combo) = picked.and_then(|s| s.combo) {
        // the ring has to be gone first, so the shortcut lands in the app underneath
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            if input::allowed(true) {
                input::send(&combo);
            }
        });
    }
}

// ---------- the rest the page asks for ----------

/// what the app saw on its last scan, kept next to the settings for troubleshooting
#[tauri::command]
fn report(app: AppHandle, text: String) {
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("report.txt"), text);
    }
}

/// the page is drawn: show the window, so it never appears blank
#[tauri::command]
fn ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// PRO mice keep their buttons in their own memory; a button set to a macro or
/// the ring sends a spare key (F13 to F20), caught here while the app runs.
/// One press is one event, however long the button is held.
#[tauri::command]
fn pro_keys(app: AppHandle, list: Vec<String>) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let held = std::sync::Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
    for combo in list {
        let Ok(sc) = combo.replace("Ctrl+", "Control+").parse::<Shortcut>() else { continue };
        let held = held.clone();
        let _ = gs.on_shortcut(sc, move |app, _sc, ev| {
            let mut held = held.lock().unwrap();
            if ev.state() == ShortcutState::Released {
                held.remove(&combo);
            } else if held.insert(combo.clone()) {
                let _ = app.emit_to("main", "pro-key", combo.clone());
            }
        });
    }
}

#[tauri::command]
fn legacy_settings() -> serde_json::Map<String, serde_json::Value> {
    legacy::read()
}

pub fn run() {
    tauri::Builder::default()
        // two copies would both answer the same button press and undo each other
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // updates from GitHub Releases; the page asks before installing
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.handle().plugin(logicore_uvc::tauri_plugin::init())?;
            match hid::Hid::new() {
                Ok(h) => {
                    app.manage(h);
                    hid::watch(app.handle().clone());
                }
                Err(e) => eprintln!("HID unavailable: {e}"),
            }
            app.manage(Ring::default());
            flow::start(app.handle());
            let main = app.get_webview_window("main").expect("main window");
            // Windows and Linux: the page draws its own title bar, as the Electron build did
            #[cfg(not(target_os = "macos"))]
            {
                let _ = main.set_decorations(false);
                let _ = main.set_shadow(true);
            }
            // for development: open the page with a query, e.g. LOGICORE_QUERY=demo=1 for simulated devices
            if let Ok(q) = std::env::var("LOGICORE_QUERY") {
                if let Ok(mut u) = main.url() {
                    u.set_query(Some(&q));
                    let _ = main.navigate(u);
                }
            }
            if let Ok(js) = std::env::var("LOGICORE_EVAL") {
                let w = main.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3));
                    let _ = w.eval(&js);
                });
            }
            // the page normally shows the window itself; this is the fallback
            let w = main.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(4));
                let _ = w.show();
            });
            Ok(())
        })
        .on_window_event(|w, e| {
            // the ring window would otherwise keep the app alive with nothing on screen
            if let tauri::WindowEvent::Destroyed = e {
                if w.label() == "main" {
                    w.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            keys,
            type_text,
            ring,
            ring_pick,
            report,
            ready,
            legacy_settings,
            pro_keys,
            hid::hid_list,
            hid::hid_open,
            hid::hid_write,
            hid::hid_close,
            flow::flow_config,
            flow::flow_devices,
            flow::flow_ask,
            flow::flow_show_code,
            flow::flow_join,
            flow::flow_unpair,
        ])
        .run(tauri::generate_context!())
        .expect("Logicore could not start");
}
