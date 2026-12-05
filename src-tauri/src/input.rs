//! Pressing shortcuts, moving the cursor, the screens and the Ctrl key:
//! the parts the Electron build did through a PowerShell helper and AppleScript.

#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub primary: bool,
}

/// all screens as one box
pub fn union(list: &[Rect]) -> (f64, f64, f64, f64) {
    let x0 = list.iter().map(|r| r.x).fold(f64::MAX, f64::min);
    let y0 = list.iter().map(|r| r.y).fold(f64::MAX, f64::min);
    let x1 = list.iter().map(|r| r.x + r.w).fold(f64::MIN, f64::max);
    let y1 = list.iter().map(|r| r.y + r.h).fold(f64::MIN, f64::max);
    (x0, y0, x1, y1)
}

// ---------------------------------------------------------------- Windows
#[cfg(target_os = "windows")]
mod os {
    use super::Rect;
    use windows_sys::Win32::Foundation::{BOOL, LPARAM, POINT, RECT, TRUE};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos, MONITORINFOF_PRIMARY};

    fn vk(part: &str) -> Option<u16> {
        let k = match part {
            "ctrl" | "control" => 17,
            "shift" => 16,
            "alt" => 18,
            "win" | "cmd" | "meta" => 91,
            "left" => 37,
            "up" => 38,
            "right" => 39,
            "down" => 40,
            "tab" => 9,
            "enter" | "return" => 13,
            "esc" | "escape" => 27,
            "space" => 32,
            "backspace" => 8,
            "delete" | "del" => 46,
            "insert" => 45,
            "home" => 36,
            "end" => 35,
            "pageup" => 33,
            "pagedown" => 34,
            "printscreen" => 44,
            "mediaplaypause" => 179,
            "medianext" => 176,
            "mediaprev" => 177,
            "volumeup" => 175,
            "volumedown" => 174,
            "volumemute" => 173,
            "plus" => 187,
            "minus" => 189,
            "comma" => 188,
            "period" => 190,
            p if p.len() == 1 && p.chars().all(|c| c.is_ascii_alphanumeric()) => p.to_ascii_uppercase().as_bytes()[0] as u16,
            p if p.starts_with('f') => match p[1..].parse::<u16>() {
                Ok(n) if (1..=24).contains(&n) => 111 + n,
                _ => return None,
            },
            _ => return None,
        };
        Some(k)
    }

    // keys that sit in the extended block; without the flag some apps read the number pad
    fn extended(k: u16) -> bool {
        matches!(k, 33..=40 | 45 | 46 | 91 | 173..=179)
    }

    fn key(k: u16, up: bool) -> INPUT {
        let mut flags = if up { KEYEVENTF_KEYUP } else { 0 };
        if extended(k) {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: k, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
    }

    pub fn send(combo: &str) -> bool {
        let mut codes = vec![];
        for part in combo.split('+').map(|p| p.trim().to_lowercase()).filter(|p| !p.is_empty()) {
            match vk(&part) {
                Some(k) => codes.push(k),
                None => return false,
            }
        }
        if codes.is_empty() {
            return false;
        }
        let mut list: Vec<INPUT> = codes.iter().map(|k| key(*k, false)).collect();
        list.extend(codes.iter().rev().map(|k| key(*k, true)));
        unsafe { SendInput(list.len() as u32, list.as_ptr(), std::mem::size_of::<INPUT>() as i32) == list.len() as u32 }
    }

    /// type text as itself, whatever the keyboard layout: each character goes as a unicode key press
    pub fn type_text(text: &str) -> bool {
        let mut list: Vec<INPUT> = vec![];
        for ch in text.chars() {
            if ch == '\n' {
                list.push(key(13, false));
                list.push(key(13, true));
                continue;
            }
            if ch == '\r' {
                continue;
            }
            let mut buf = [0u16; 2];
            for unit in ch.encode_utf16(&mut buf) {
                for up in [false, true] {
                    let flags = KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { 0 };
                    list.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0, wScan: *unit, dwFlags: flags, time: 0, dwExtraInfo: 0 } } });
                }
            }
        }
        list.chunks(200).all(|c| unsafe { SendInput(c.len() as u32, c.as_ptr(), std::mem::size_of::<INPUT>() as i32) == c.len() as u32 })
    }

    pub fn cursor() -> Option<(f64, f64)> {
        let mut p = POINT { x: 0, y: 0 };
        (unsafe { GetCursorPos(&mut p) } != 0).then_some((p.x as f64, p.y as f64))
    }

    pub fn warp(x: f64, y: f64) {
        unsafe { SetCursorPos(x.round() as i32, y.round() as i32) };
    }

    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
        let list = &mut *(data as *mut Vec<Rect>);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(m, &mut info) != 0 {
            let r = info.rcMonitor;
            list.push(Rect { x: r.left as f64, y: r.top as f64, w: (r.right - r.left) as f64, h: (r.bottom - r.top) as f64, primary: info.dwFlags & MONITORINFOF_PRIMARY != 0 });
        }
        TRUE
    }

    pub fn screens() -> Vec<Rect> {
        let mut list: Vec<Rect> = vec![];
        unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(each), &mut list as *mut _ as LPARAM) };
        list
    }

    pub fn ctrl_down() -> bool {
        unsafe { (GetAsyncKeyState(17) as u16 & 0x8000) != 0 }
    }

    pub fn allowed(_ask: bool) -> bool {
        true
    }

    /// a battery says laptop
    pub fn kind() -> &'static str {
        let mut s: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
        if unsafe { GetSystemPowerStatus(&mut s) } != 0 && s.BatteryFlag != 128 && s.BatteryFlag != 255 {
            "laptop"
        } else {
            "desktop"
        }
    }
}

// ---------------------------------------------------------------- Mac
#[cfg(target_os = "macos")]
mod os {
    use super::Rect;
    use core_foundation::base::TCFType;
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::{CFString, CFStringRef};
    use core_graphics::display::CGDisplay;
    use core_graphics::geometry::CGPoint;
    use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrustedWithOptions(options: core_foundation::dictionary::CFDictionaryRef) -> bool;
        fn CGEventSourceFlagsState(state: i32) -> u64;
        fn CGAssociateMouseAndMouseCursorPosition(connected: bool) -> i32;
    }

    // the shortcuts are written the Windows way; on a Mac they mean these
    fn same(combo: &str) -> &str {
        match combo {
            "ctrl+y" => "cmd+shift+z",
            "alt+left" => "cmd+[",
            "alt+right" => "cmd+]",
            "win+shift+s" => "cmd+shift+4",
            "win+tab" => "control+up",
            "win+d" => "f11",
            "win+l" => "control+cmd+q",
            c => c,
        }
    }

    fn code(k: &str) -> Option<u16> {
        Some(match k {
            "a" => 0, "s" => 1, "d" => 2, "f" => 3, "h" => 4, "g" => 5, "z" => 6, "x" => 7, "c" => 8, "v" => 9, "b" => 11,
            "q" => 12, "w" => 13, "e" => 14, "r" => 15, "y" => 16, "t" => 17, "1" => 18, "2" => 19, "3" => 20, "4" => 21,
            "6" => 22, "5" => 23, "9" => 25, "7" => 26, "8" => 28, "0" => 29, "]" => 30, "o" => 31, "u" => 32, "[" => 33,
            "i" => 34, "p" => 35, "l" => 37, "j" => 38, "k" => 40, "n" => 45, "m" => 46, "plus" => 24, "minus" => 27,
            "comma" => 43, "period" => 47, "enter" | "return" => 36, "tab" => 48, "space" => 49, "backspace" => 51,
            "esc" | "escape" => 53, "delete" | "del" => 117, "left" => 123, "right" => 124, "down" => 125, "up" => 126,
            "home" => 115, "end" => 119, "pageup" => 116, "pagedown" => 121, "f1" => 122, "f2" => 120, "f3" => 99,
            "f4" => 118, "f5" => 96, "f6" => 97, "f7" => 98, "f8" => 100, "f9" => 101, "f10" => 109, "f11" => 103, "f12" => 111,
            _ => return None,
        })
    }

    fn media(k: &str) -> Option<i32> {
        Some(match k {
            "mediaplaypause" => 16,
            "medianext" => 17,
            "mediaprev" => 18,
            "volumeup" => 0,
            "volumedown" => 1,
            "volumemute" => 7,
            _ => return None,
        })
    }

    pub fn send(combo: &str) -> bool {
        let low: String = combo.to_lowercase().chars().filter(|c| !c.is_whitespace()).collect();
        let low = same(&low).to_string();
        let mut parts: Vec<&str> = low.split('+').filter(|p| !p.is_empty()).collect();
        if parts.len() == 1 {
            if let Some(k) = media(parts[0]) {
                // media keys are system events, simplest sent from a tiny script
                let jxa = format!("ObjC.import('Cocoa'); for (const down of [true, false]) {{ const ev = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14, $.NSZeroPoint, down ? 0xa00 : 0xb00, 0, 0, $(), 8, ({k} << 16) | ((down ? 0xa : 0xb) << 8), -1); $.CGEventPost(0, ev.CGEvent) }}");
                return std::process::Command::new("osascript").args(["-l", "JavaScript", "-e", &jxa]).spawn().is_ok();
            }
        }
        let Some(key) = parts.pop() else { return false };
        let mut flags = CGEventFlags::empty();
        for m in parts {
            flags |= match m {
                // ctrl means cmd on a Mac; the real control key is written 'control'
                "cmd" | "meta" | "win" | "ctrl" => CGEventFlags::CGEventFlagCommand,
                "control" => CGEventFlags::CGEventFlagControl,
                "shift" => CGEventFlags::CGEventFlagShift,
                "alt" | "option" => CGEventFlags::CGEventFlagAlternate,
                _ => return false,
            };
        }
        let Some(k) = code(key) else { return false };
        let Ok(src) = CGEventSource::new(CGEventSourceStateID::HIDSystemState) else { return false };
        for down in [true, false] {
            let Ok(ev) = CGEvent::new_keyboard_event(src.clone(), k, down) else { return false };
            ev.set_flags(flags);
            ev.post(CGEventTapLocation::HID);
        }
        true
    }

    /// type text as itself: the characters ride on key events, a few at a time
    pub fn type_text(text: &str) -> bool {
        let Ok(src) = CGEventSource::new(CGEventSourceStateID::HIDSystemState) else { return false };
        for (i, line) in text.split('\n').enumerate() {
            if i > 0 {
                for down in [true, false] {
                    let Ok(ev) = CGEvent::new_keyboard_event(src.clone(), 36, down) else { return false };
                    ev.post(CGEventTapLocation::HID);
                }
            }
            let units: Vec<u16> = line.trim_end_matches('\r').encode_utf16().collect();
            for chunk in units.chunks(20) {
                for down in [true, false] {
                    let Ok(ev) = CGEvent::new_keyboard_event(src.clone(), 0, down) else { return false };
                    ev.set_string_from_utf16_unchecked(chunk);
                    ev.post(CGEventTapLocation::HID);
                }
                std::thread::sleep(std::time::Duration::from_millis(4));
            }
        }
        true
    }

    pub fn cursor() -> Option<(f64, f64)> {
        let src = CGEventSource::new(CGEventSourceStateID::CombinedSessionState).ok()?;
        let p = CGEvent::new(src).ok()?.location();
        Some((p.x, p.y))
    }

    pub fn warp(x: f64, y: f64) {
        let _ = CGDisplay::warp_mouse_cursor_position(CGPoint::new(x.round(), y.round()));
        unsafe { CGAssociateMouseAndMouseCursorPosition(true) };
    }

    pub fn screens() -> Vec<Rect> {
        let main = CGDisplay::main().id;
        CGDisplay::active_displays()
            .unwrap_or_default()
            .into_iter()
            .map(|id| {
                let b = CGDisplay::new(id).bounds();
                Rect { x: b.origin.x, y: b.origin.y, w: b.size.width, h: b.size.height, primary: id == main }
            })
            .collect()
    }

    pub fn ctrl_down() -> bool {
        // the combined session state, control mask
        unsafe { CGEventSourceFlagsState(0) & 0x40000 != 0 }
    }

    /// a Mac needs Accessibility permission before it lets an app press keys or move the cursor
    pub fn allowed(ask: bool) -> bool {
        unsafe {
            let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
            let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), CFBoolean::from(ask).as_CFType())]);
            AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef())
        }
    }

    pub fn kind() -> &'static str {
        let out = std::process::Command::new("sysctl").args(["-n", "hw.model"]).output().map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase()).unwrap_or_default();
        if out.contains("book") {
            "laptop"
        } else if out.contains("imac") {
            "imac"
        } else {
            "desktop"
        }
    }
}

// ---------------------------------------------------------------- elsewhere: enough to run and test
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod os {
    use super::Rect;
    pub fn send(_: &str) -> bool {
        false
    }
    pub fn type_text(_: &str) -> bool {
        false
    }
    pub fn cursor() -> Option<(f64, f64)> {
        None
    }
    pub fn warp(_: f64, _: f64) {}
    pub fn screens() -> Vec<Rect> {
        vec![Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0, primary: true }]
    }
    pub fn ctrl_down() -> bool {
        false
    }
    pub fn allowed(_: bool) -> bool {
        true
    }
    pub fn kind() -> &'static str {
        if std::fs::read_dir("/sys/class/power_supply").map(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("BAT"))).unwrap_or(false) {
            "laptop"
        } else {
            "desktop"
        }
    }
}

pub use os::{allowed, ctrl_down, cursor, kind, screens, send, type_text, warp};
