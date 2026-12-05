//! Webcam controls straight over USB (UVC), for the Mac build.
//!
//! Safari's engine, which Tauri uses on macOS, shows the camera picture but
//! offers almost none of the camera settings that Chromium does. Every USB
//! webcam speaks the same UVC control protocol on its first endpoint, so this
//! asks the camera itself: what it can do, the range of each setting, and
//! writes new values. The picture keeps coming from the web view.
//!
//! Settings are named the way the web camera API names them (zoom, pan, tilt,
//! focusDistance, exposureTime, brightness...), so the page can use the
//! results as if the browser had given them.

use rusb::{Context, Device, DeviceHandle, UsbContext};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

#[cfg(feature = "tauri")]
pub mod tauri_plugin;

const TIMEOUT: Duration = Duration::from_millis(400);

// class requests (UVC 1.5, 4.2)
const SET_CUR: u8 = 0x01;
const GET_CUR: u8 = 0x81;
const GET_MIN: u8 = 0x82;
const GET_MAX: u8 = 0x83;
const GET_RES: u8 = 0x84;
const GET_DEF: u8 = 0x87;
const TO_DEVICE: u8 = 0x21; // class, to an interface
const FROM_DEVICE: u8 = 0xA1;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Unit {
    Camera,     // the camera terminal: lens and exposure
    Processing, // the processing unit: picture
}

/// how a value sits in the camera's reply
#[derive(Clone, Copy, Debug)]
enum Kind {
    I16,
    U16,
    U32,
    Pan,  // first half of the pan/tilt pair, signed, arc seconds
    Tilt, // second half
}

/// one setting: the web name, where it lives on the camera, and its automatic switch if it has one
struct Spec {
    key: &'static str,
    unit: Unit,
    selector: u8,
    bit: u32, // which bit of the unit's control map says the camera has it
    kind: Kind,
    auto: Option<Auto>,
}

/// an automatic mode that a slider turns off when moved
#[derive(Clone, Copy)]
struct Auto {
    key: &'static str,
    selector: u8,
    bit: u32,
    on: u8,  // the value that means automatic
    off: u8, // the value that means manual
}

// exposure is automatic in "aperture priority" (8) on webcams, manual is 1
const AE: Auto = Auto { key: "exposureMode", selector: 0x02, bit: 1, on: 8, off: 1 };
const AF: Auto = Auto { key: "focusMode", selector: 0x08, bit: 17, on: 1, off: 0 };
const AWB: Auto = Auto { key: "whiteBalanceMode", selector: 0x0B, bit: 12, on: 1, off: 0 };

const SPECS: &[Spec] = &[
    Spec { key: "zoom", unit: Unit::Camera, selector: 0x0B, bit: 9, kind: Kind::U16, auto: None },
    Spec { key: "pan", unit: Unit::Camera, selector: 0x0D, bit: 11, kind: Kind::Pan, auto: None },
    Spec { key: "tilt", unit: Unit::Camera, selector: 0x0D, bit: 11, kind: Kind::Tilt, auto: None },
    Spec { key: "focusDistance", unit: Unit::Camera, selector: 0x06, bit: 5, kind: Kind::U16, auto: Some(AF) },
    // in 100 µs steps, the same unit the web API uses
    Spec { key: "exposureTime", unit: Unit::Camera, selector: 0x04, bit: 3, kind: Kind::U32, auto: Some(AE) },
    Spec { key: "brightness", unit: Unit::Processing, selector: 0x02, bit: 0, kind: Kind::I16, auto: None },
    Spec { key: "contrast", unit: Unit::Processing, selector: 0x03, bit: 1, kind: Kind::U16, auto: None },
    Spec { key: "saturation", unit: Unit::Processing, selector: 0x07, bit: 3, kind: Kind::U16, auto: None },
    Spec { key: "sharpness", unit: Unit::Processing, selector: 0x08, bit: 4, kind: Kind::U16, auto: None },
    Spec { key: "colorTemperature", unit: Unit::Processing, selector: 0x0A, bit: 6, kind: Kind::U16, auto: Some(AWB) },
    Spec { key: "gain", unit: Unit::Processing, selector: 0x04, bit: 9, kind: Kind::U16, auto: None },
    Spec { key: "backlightCompensation", unit: Unit::Processing, selector: 0x01, bit: 8, kind: Kind::U16, auto: None },
];

#[derive(Debug)]
pub enum Error {
    Usb(rusb::Error),
    NoCamera(String),
    NoSetting(String),
    Unsupported(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Usb(e) => write!(f, "USB: {e}"),
            Error::NoCamera(id) => write!(f, "no camera {id}"),
            Error::NoSetting(k) => write!(f, "unknown setting {k}"),
            Error::Unsupported(k) => write!(f, "this camera has no {k}"),
        }
    }
}
impl std::error::Error for Error {}
impl From<rusb::Error> for Error {
    fn from(e: rusb::Error) -> Self {
        Error::Usb(e)
    }
}
pub type Result<T> = std::result::Result<T, Error>;

/// a camera found on USB
#[derive(Serialize, Clone, Debug)]
pub struct CameraInfo {
    /// stable while it stays plugged in: vendor, product, bus and address
    pub id: String,
    pub name: String,
    pub vendor_id: u16,
    pub product_id: u16,
}

/// one setting as the page sees it
#[derive(Serialize, Clone, Debug)]
pub struct Control {
    pub key: String,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub value: f64,
    /// the camera's own factory value, when it says
    pub default: Option<f64>,
    /// the name of the automatic switch, and whether it is on now
    pub auto_key: Option<String>,
    pub auto: Option<bool>,
}

/// where the controls live on one camera
struct Layout {
    interface: u8, // the video control interface
    camera: Option<(u8, u32)>,     // camera terminal id, its control map
    processing: Option<(u8, u32)>, // processing unit id, its control map
}

struct Open {
    handle: DeviceHandle<Context>,
    layout: Layout,
}

/// the cameras opened so far, kept so each change is one quick request
pub struct Cameras {
    ctx: Context,
    open: Mutex<HashMap<String, Open>>,
}

fn id_of<T: UsbContext>(d: &Device<T>, vid: u16, pid: u16) -> String {
    format!("{vid:04x}:{pid:04x}:{}:{}", d.bus_number(), d.address())
}

/// read the video control interface out of the configuration: the camera terminal
/// and the processing unit, and which settings each says it has
fn layout<T: UsbContext>(d: &Device<T>) -> Option<Layout> {
    let cfg = d.active_config_descriptor().or_else(|_| d.config_descriptor(0)).ok()?;
    for iface in cfg.interfaces() {
        for alt in iface.descriptors() {
            // video class, video control subclass
            if alt.class_code() != 0x0E || alt.sub_class_code() != 0x01 {
                continue;
            }
            let (camera, processing) = units(alt.extra());
            let out = Layout { interface: alt.interface_number(), camera, processing };
            if out.camera.is_some() || out.processing.is_some() {
                return Some(out);
            }
        }
    }
    None
}

/// walk the class-specific descriptors of the video control interface
fn units(extra: &[u8]) -> (Option<(u8, u32)>, Option<(u8, u32)>) {
    let (mut camera, mut processing) = (None, None);
    let mut i = 0;
    while i + 3 <= extra.len() {
        let len = extra[i] as usize;
        if len < 3 || i + len > extra.len() {
            break;
        }
        let d = &extra[i..i + len];
        if d[1] == 0x24 {
            match d[2] {
                // input terminal of type camera (0x0201)
                0x02 if len >= 15 && u16::from_le_bytes([d[4], d[5]]) == 0x0201 => {
                    camera = Some((d[3], bits(&d[15..(15 + d[14] as usize).min(len)])));
                }
                0x05 if len >= 8 => processing = Some((d[3], bits(&d[8..(8 + d[7] as usize).min(len)]))),
                _ => {}
            }
        }
        i += len;
    }
    (camera, processing)
}

fn bits(b: &[u8]) -> u32 {
    b.iter().take(4).enumerate().fold(0, |acc, (i, x)| acc | (*x as u32) << (8 * i))
}

fn size(k: Kind) -> usize {
    match k {
        Kind::I16 | Kind::U16 => 2,
        Kind::U32 => 4,
        Kind::Pan | Kind::Tilt => 8,
    }
}

fn decode(k: Kind, b: &[u8]) -> f64 {
    match k {
        Kind::I16 => i16::from_le_bytes([b[0], b[1]]) as f64,
        Kind::U16 => u16::from_le_bytes([b[0], b[1]]) as f64,
        Kind::U32 => u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
        Kind::Pan => i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
        Kind::Tilt => i32::from_le_bytes([b[4], b[5], b[6], b[7]]) as f64,
    }
}

impl Open {
    fn unit(&self, u: Unit) -> Option<(u8, u32)> {
        match u {
            Unit::Camera => self.layout.camera,
            Unit::Processing => self.layout.processing,
        }
    }

    fn has(&self, u: Unit, bit: u32) -> bool {
        self.unit(u).is_some_and(|(_, map)| map & (1 << bit) != 0)
    }

    fn index(&self, u: Unit) -> u16 {
        let id = self.unit(u).map(|x| x.0).unwrap_or(0);
        (id as u16) << 8 | self.layout.interface as u16
    }

    fn get(&self, u: Unit, req: u8, selector: u8, len: usize) -> Result<Vec<u8>> {
        let mut buf = vec![0u8; len];
        let n = self.handle.read_control(FROM_DEVICE, req, (selector as u16) << 8, self.index(u), &mut buf, TIMEOUT)?;
        buf.truncate(n);
        if n < len {
            return Err(Error::Usb(rusb::Error::Io));
        }
        Ok(buf)
    }

    fn set(&self, u: Unit, selector: u8, data: &[u8]) -> Result<()> {
        self.handle.write_control(TO_DEVICE, SET_CUR, (selector as u16) << 8, self.index(u), data, TIMEOUT)?;
        Ok(())
    }

    fn read(&self, s: &Spec, req: u8) -> Result<f64> {
        Ok(decode(s.kind, &self.get(s.unit, req, s.selector, size(s.kind))?))
    }

    fn auto_on(&self, a: &Auto) -> Option<bool> {
        let unit = if a.key == "whiteBalanceMode" { Unit::Processing } else { Unit::Camera };
        if !self.has(unit, a.bit) {
            return None;
        }
        let v = self.get(unit, GET_CUR, a.selector, 1).ok()?[0];
        // exposure: anything but plain manual counts as automatic
        Some(if a.key == "exposureMode" { v != 1 } else { v == a.on })
    }

    fn set_auto(&self, a: &Auto, on: bool) -> Result<()> {
        let unit = if a.key == "whiteBalanceMode" { Unit::Processing } else { Unit::Camera };
        if !self.has(unit, a.bit) {
            return Err(Error::Unsupported(a.key.into()));
        }
        let mut v = if on { a.on } else { a.off };
        // some cameras only offer full auto (2) for exposure rather than aperture priority
        if a.key == "exposureMode" && on {
            if let Ok(res) = self.get(unit, GET_RES, a.selector, 1) {
                if res[0] & 8 == 0 && res[0] & 2 != 0 {
                    v = 2;
                }
            }
        }
        self.set(unit, a.selector, &[v])
    }

    fn controls(&self) -> Vec<Control> {
        let mut out = vec![];
        for s in SPECS {
            if !self.has(s.unit, s.bit) {
                continue;
            }
            let (Ok(min), Ok(max), Ok(value)) = (self.read(s, GET_MIN), self.read(s, GET_MAX), self.read(s, GET_CUR)) else { continue };
            if max <= min {
                continue;
            }
            let step = self.read(s, GET_RES).ok().filter(|r| *r > 0.0).unwrap_or(1.0);
            let auto = s.auto.and_then(|a| self.auto_on(&a));
            out.push(Control {
                key: s.key.into(),
                min,
                max,
                step,
                value,
                default: self.read(s, GET_DEF).ok(),
                auto_key: auto.and(s.auto.map(|a| a.key.to_string())),
                auto,
            });
        }
        out
    }

    fn write(&self, key: &str, value: f64) -> Result<()> {
        let s = SPECS.iter().find(|s| s.key == key).ok_or_else(|| Error::NoSetting(key.into()))?;
        if !self.has(s.unit, s.bit) {
            return Err(Error::Unsupported(key.into()));
        }
        // moving a slider means manual, like the browser does
        if let Some(a) = s.auto {
            if self.auto_on(&a) == Some(true) {
                self.set_auto(&a, false)?;
            }
        }
        let v = value.round();
        let data: Vec<u8> = match s.kind {
            Kind::I16 => (v as i16).to_le_bytes().to_vec(),
            Kind::U16 => (v as u16).to_le_bytes().to_vec(),
            Kind::U32 => (v as u32).to_le_bytes().to_vec(),
            // pan and tilt are written together: keep the other half as it is
            Kind::Pan | Kind::Tilt => {
                let mut cur = self.get(s.unit, GET_CUR, s.selector, 8)?;
                let at = if matches!(s.kind, Kind::Pan) { 0 } else { 4 };
                cur[at..at + 4].copy_from_slice(&(v as i32).to_le_bytes());
                cur
            }
        };
        self.set(s.unit, s.selector, &data)
    }
}

impl Cameras {
    pub fn new() -> Result<Self> {
        Ok(Cameras { ctx: Context::new()?, open: Mutex::new(HashMap::new()) })
    }

    /// every USB camera with UVC controls
    pub fn list(&self) -> Result<Vec<CameraInfo>> {
        let mut out = vec![];
        for d in self.ctx.devices()?.iter() {
            let Ok(desc) = d.device_descriptor() else { continue };
            if layout(&d).is_none() {
                continue;
            }
            let (vid, pid) = (desc.vendor_id(), desc.product_id());
            let name = d
                .open()
                .ok()
                .and_then(|h| h.read_product_string_ascii(&desc).ok())
                .unwrap_or_else(|| format!("Camera {vid:04x}:{pid:04x}"));
            out.push(CameraInfo { id: id_of(&d, vid, pid), name: name.trim().to_string(), vendor_id: vid, product_id: pid });
        }
        Ok(out)
    }

    fn with<R>(&self, id: &str, f: impl FnOnce(&Open) -> Result<R>) -> Result<R> {
        let mut open = self.open.lock().unwrap();
        if !open.contains_key(id) {
            let dev = self
                .ctx
                .devices()?
                .iter()
                .find(|d| d.device_descriptor().map(|x| id_of(d, x.vendor_id(), x.product_id()) == id).unwrap_or(false))
                .ok_or_else(|| Error::NoCamera(id.into()))?;
            let layout = layout(&dev).ok_or_else(|| Error::NoCamera(id.into()))?;
            // the camera stays with the system's own driver: only setting requests are sent,
            // nothing is claimed, so the picture keeps running
            let handle = dev.open()?;
            open.insert(id.to_string(), Open { handle, layout });
        }
        let r = f(open.get(id).unwrap());
        // unplugged or asleep: forget it, so the next call opens it fresh
        if matches!(r, Err(Error::Usb(rusb::Error::NoDevice))) {
            open.remove(id);
        }
        r
    }

    /// what the camera can do, its ranges and where each setting is now
    pub fn controls(&self, id: &str) -> Result<Vec<Control>> {
        self.with(id, |o| Ok(o.controls()))
    }

    /// move one setting
    pub fn set(&self, id: &str, key: &str, value: f64) -> Result<()> {
        self.with(id, |o| o.write(key, value))
    }

    /// turn an automatic mode (exposureMode, focusMode, whiteBalanceMode) on or off
    pub fn set_auto(&self, id: &str, auto_key: &str, on: bool) -> Result<()> {
        let a = [AE, AF, AWB].into_iter().find(|a| a.key == auto_key).ok_or_else(|| Error::NoSetting(auto_key.into()))?;
        self.with(id, |o| o.set_auto(&a, on))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // a Logitech-style camera: camera terminal 1, processing unit 3
    fn desc() -> Vec<u8> {
        let mut v = vec![];
        v.extend([13, 0x24, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0]); // header
        v.extend([18, 0x24, 0x02, 1, 0x01, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0x2A, 0x0A, 0x02]); // camera, 3 bytes of map
        v.extend([11, 0x24, 0x05, 3, 1, 0, 0, 2, 0x5B, 0x12, 0]); // processing unit, 2 bytes of map
        v
    }

    #[test]
    fn reads_the_layout() {
        let (cam, pu) = units(&desc());
        let (cid, cmap) = cam.unwrap();
        let (pid, pmap) = pu.unwrap();
        assert_eq!((cid, pid), (1, 3));
        // exposure mode (1), exposure (3), focus (5), zoom (9), pan/tilt (11), auto focus (17)
        for b in [1, 3, 5, 9, 11, 17] {
            assert!(cmap & (1 << b) != 0, "camera bit {b}");
        }
        // brightness, contrast, saturation, sharpness, white balance, auto white balance
        for b in [0, 1, 3, 4, 6, 12] {
            assert!(pmap & (1 << b) != 0, "picture bit {b}");
        }
    }

    #[test]
    fn decodes_values() {
        assert_eq!(decode(Kind::I16, &(-64i16).to_le_bytes()), -64.0);
        let pt: Vec<u8> = [(-36000i32).to_le_bytes(), 7200i32.to_le_bytes()].concat();
        assert_eq!(decode(Kind::Pan, &pt), -36000.0);
        assert_eq!(decode(Kind::Tilt, &pt), 7200.0);
        assert_eq!(decode(Kind::U32, &156u32.to_le_bytes()), 156.0);
    }
}
