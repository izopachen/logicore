//! Logitech HID interfaces for the page, shaped the way WebHID shapes them,
//! so hidpp.js keeps working unchanged: a list with collections and report ids,
//! open, send a report, and input reports streamed back.

use hidapi::{DeviceInfo, HidApi, HidDevice};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

const LOGITECH: u16 = 0x046d;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    report_id: u8,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    usage_page: u16,
    usage: u16,
    input_reports: Vec<Report>,
    output_reports: Vec<Report>,
    feature_reports: Vec<Report>,
    children: Vec<Collection>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    id: String,
    vendor_id: u16,
    product_id: u16,
    product_name: String,
    collections: Vec<Collection>,
}

struct Open {
    write: Arc<Mutex<HidDevice>>,
    stop: Arc<AtomicBool>,
}

pub struct Hid {
    api: Mutex<HidApi>,
    open: Mutex<HashMap<String, Open>>,
    // report layouts read from the devices, by path; reading them means opening the device
    layouts: Mutex<HashMap<String, Vec<Collection>>>,
}

impl Hid {
    pub fn new() -> Result<Self, String> {
        Ok(Hid { api: Mutex::new(HidApi::new().map_err(|e| e.to_string())?), open: Mutex::new(HashMap::new()), layouts: Mutex::new(HashMap::new()) })
    }

    fn infos(&self) -> Vec<DeviceInfo> {
        let mut api = self.api.lock().unwrap();
        let _ = api.refresh_devices();
        api.device_list().filter(|d| d.vendor_id() == LOGITECH).cloned().collect()
    }

    /// every Logitech interface, one entry per path with all of its collections
    pub fn list(&self) -> Vec<Info> {
        let mut by_path: Vec<(String, Vec<DeviceInfo>)> = vec![];
        for d in self.infos() {
            let id = d.path().to_string_lossy().into_owned();
            match by_path.iter_mut().find(|(p, _)| *p == id) {
                Some((_, list)) => list.push(d),
                None => by_path.push((id, vec![d])),
            }
        }
        by_path
            .into_iter()
            .map(|(id, list)| {
                let d = &list[0];
                let collections = self.layout(&id, &list);
                Info {
                    id,
                    vendor_id: d.vendor_id(),
                    product_id: d.product_id(),
                    product_name: d.product_string().unwrap_or("").trim().to_string(),
                    collections,
                }
            })
            .collect()
    }

    fn layout(&self, id: &str, list: &[DeviceInfo]) -> Vec<Collection> {
        if let Some(c) = self.layouts.lock().unwrap().get(id) {
            return c.clone();
        }
        let read = {
            let api = self.api.lock().unwrap();
            list[0].open_device(&api).ok().and_then(|dev| {
                let mut buf = [0u8; 4096];
                dev.get_report_descriptor(&mut buf).ok().map(|n| parse(&buf[..n]))
            })
        };
        let cols = match read {
            Some(c) if !c.is_empty() => c,
            // no descriptor to read: what a Logitech interface usually carries for its usage
            _ => list.iter().map(|d| guess(d.usage_page(), d.usage())).collect(),
        };
        self.layouts.lock().unwrap().insert(id.to_string(), cols.clone());
        cols
    }

    pub fn ids(&self) -> HashSet<String> {
        self.infos().into_iter().map(|d| d.path().to_string_lossy().into_owned()).collect()
    }
}

/// what an interface carries when its report descriptor cannot be read
fn guess(page: u16, usage: u16) -> Collection {
    let ids: Vec<u8> = match (page, usage) {
        (0xff00, 0x0001) => vec![0x10],
        (0xff00, 0x0002) => vec![0x11],
        (0xff00, _) | (0xff43, _) => vec![0x10, 0x11],
        _ => vec![],
    };
    let r: Vec<Report> = ids.into_iter().map(|report_id| Report { report_id }).collect();
    Collection { usage_page: page, usage, input_reports: r.clone(), output_reports: r, ..Default::default() }
}

/// top-level collections of a HID report descriptor, with the report ids used in each
pub fn parse(desc: &[u8]) -> Vec<Collection> {
    let mut out: Vec<Collection> = vec![];
    let (mut page, mut usage, mut report, mut depth) = (0u16, 0u32, 0u8, 0i32);
    let add = |list: &mut Vec<Report>, id: u8| {
        if !list.iter().any(|r| r.report_id == id) {
            list.push(Report { report_id: id })
        }
    };
    let mut i = 0;
    while i < desc.len() {
        let p = desc[i];
        if p == 0xfe {
            // long item: skip it whole
            let n = *desc.get(i + 1).unwrap_or(&0) as usize;
            i += 3 + n;
            continue;
        }
        let size = match p & 3 { 3 => 4, s => s as usize };
        let kind = (p >> 2) & 3;
        let tag = p >> 4;
        let mut v: u32 = 0;
        for k in 0..size {
            v |= (*desc.get(i + 1 + k).unwrap_or(&0) as u32) << (8 * k);
        }
        match (kind, tag) {
            (1, 0x0) => page = v as u16,
            (1, 0x8) => report = v as u8,
            (2, 0x0) if usage == 0 => usage = v,
            (0, 0xA) => {
                if depth == 0 {
                    let (p2, u2) = if size == 4 && usage > 0xffff { ((usage >> 16) as u16, usage as u16) } else { (page, usage as u16) };
                    out.push(Collection { usage_page: p2, usage: u2, ..Default::default() });
                }
                depth += 1;
            }
            (0, 0xC) => depth -= 1,
            (0, 0x8) | (0, 0x9) | (0, 0xB) => {
                if let Some(c) = out.last_mut() {
                    match tag {
                        0x8 => add(&mut c.input_reports, report),
                        0x9 => add(&mut c.output_reports, report),
                        _ => add(&mut c.feature_reports, report),
                    }
                }
            }
            _ => {}
        }
        // a main item ends the local state
        if kind == 0 {
            usage = 0;
        }
        i += 1 + size;
    }
    out
}

#[tauri::command]
pub fn hid_list(hid: State<'_, Hid>) -> Vec<Info> {
    hid.list()
}

/// open an interface; its input reports come back on the channel, report id first
#[tauri::command]
pub fn hid_open(hid: State<'_, Hid>, id: String, on_report: Channel<Vec<u8>>) -> Result<(), String> {
    let mut open = hid.open.lock().unwrap();
    if open.contains_key(&id) {
        return Ok(());
    }
    let path = std::ffi::CString::new(id.clone()).map_err(|e| e.to_string())?;
    let (reader, writer) = {
        let api = hid.api.lock().unwrap();
        let reader = api.open_path(&path).map_err(|e| e.to_string())?;
        // a second handle for writing, so a waiting read never holds up a request
        let writer = api.open_path(&path).ok();
        (reader, writer)
    };
    let stop = Arc::new(AtomicBool::new(false));
    let shared = writer.map(|w| Arc::new(Mutex::new(w)));
    let reader = Arc::new(Mutex::new(reader));
    let write = shared.clone().unwrap_or_else(|| reader.clone());
    let quit = stop.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 256];
        while !quit.load(Ordering::Relaxed) {
            // short waits, so a shared handle lets writes through between them
            let n = match reader.lock().unwrap().read_timeout(&mut buf, if shared.is_some() { 250 } else { 15 }) {
                Ok(n) => n,
                Err(_) => break,
            };
            if n > 0 && on_report.send(buf[..n].to_vec()).is_err() {
                break;
            }
            if n == 0 && shared.is_none() {
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    });
    open.insert(id, Open { write, stop });
    Ok(())
}

/// send an output report: report id first, then the body
#[tauri::command]
pub fn hid_write(hid: State<'_, Hid>, id: String, data: Vec<u8>) -> Result<(), String> {
    let dev = hid.open.lock().unwrap().get(&id).map(|o| o.write.clone()).ok_or("not open")?;
    let r = dev.lock().unwrap().write(&data).map(|_| ()).map_err(|e| e.to_string());
    r
}

#[tauri::command]
pub fn hid_close(hid: State<'_, Hid>, id: String) {
    if let Some(o) = hid.open.lock().unwrap().remove(&id) {
        o.stop.store(true, Ordering::Relaxed);
    }
}

/// tells the page when an interface comes or goes, as WebHID's connect and disconnect do
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut known: HashSet<String> = HashSet::new();
        let mut first = true;
        loop {
            let hid: State<'_, Hid> = tauri::Manager::state(&app);
            let now = hid.ids();
            if !first {
                for id in now.difference(&known) {
                    let _ = app.emit("hid-connect", id);
                }
                for id in known.difference(&now) {
                    if let Some(o) = hid.open.lock().unwrap().remove(id) {
                        o.stop.store(true, Ordering::Relaxed);
                    }
                    hid.layouts.lock().unwrap().remove(id);
                    let _ = app.emit("hid-disconnect", id);
                }
            }
            first = false;
            known = now;
            std::thread::sleep(Duration::from_millis(1200));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn reads_a_receiver_descriptor() {
        // a Unifying-style vendor interface: short report 0x10 and long report 0x11 in two collections
        let d: &[u8] = &[
            0x06, 0x00, 0xff, 0x09, 0x01, 0xa1, 0x01, 0x85, 0x10, 0x75, 0x08, 0x95, 0x06, 0x15, 0x00, 0x26, 0xff, 0x00, 0x09, 0x01, 0x81, 0x00, 0x09, 0x01, 0x91, 0x00, 0xc0,
            0x06, 0x00, 0xff, 0x09, 0x02, 0xa1, 0x01, 0x85, 0x11, 0x75, 0x08, 0x95, 0x13, 0x15, 0x00, 0x26, 0xff, 0x00, 0x09, 0x02, 0x81, 0x00, 0x09, 0x02, 0x91, 0x00, 0xc0,
        ];
        let c = parse(d);
        assert_eq!(c.len(), 2);
        assert_eq!((c[0].usage_page, c[0].usage), (0xff00, 1));
        assert_eq!(c[0].output_reports[0].report_id, 0x10);
        assert_eq!((c[1].usage_page, c[1].usage), (0xff00, 2));
        assert_eq!(c[1].input_reports[0].report_id, 0x11);
        assert_eq!(c[1].output_reports[0].report_id, 0x11);
    }
}
