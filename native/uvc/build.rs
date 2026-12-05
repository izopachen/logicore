// with the Tauri feature, give each command a permission the app can allow ("uvc:default")
fn main() {
    #[cfg(feature = "tauri")]
    tauri_plugin::Builder::new(&["list", "controls", "set", "set_auto"]).build();
}
