//! Settings saved by the Electron build live in Chromium's own storage, which the
//! new web view cannot see. This reads them once, so nothing has to be set up again.

use serde_json::{Map, Value};
use std::path::PathBuf;

fn places() -> Vec<PathBuf> {
    let Some(base) = dirs_base() else { return vec![] };
    ["tether", "Logicore"].iter().map(|n| base.join(n).join("Local Storage").join("leveldb")).collect()
}

// %APPDATA% on Windows, Application Support on a Mac, ~/.config elsewhere: where Electron keeps userData
fn dirs_base() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    return std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"));
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    return std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"));
}

/// Chromium writes text either as Latin-1 (first byte 1) or UTF-16 (first byte 0)
fn text(b: &[u8]) -> Option<String> {
    match b.first()? {
        1 => Some(b[1..].iter().map(|&c| c as char).collect()),
        0 => {
            let u: Vec<u16> = b[1..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16(&u).ok()
        }
        _ => None,
    }
}

pub fn read() -> Map<String, Value> {
    let mut out = Map::new();
    for dir in places() {
        if !dir.exists() {
            continue;
        }
        // a copy, so a still-running Electron build never holds the lock
        let tmp = std::env::temp_dir().join(format!("logicore-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        if std::fs::create_dir_all(&tmp).is_err() {
            continue;
        }
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            if e.file_name() != "LOCK" {
                let _ = std::fs::copy(e.path(), tmp.join(e.file_name()));
            }
        }
        let opts = rusty_leveldb::Options { create_if_missing: false, ..Default::default() };
        if let Ok(mut db) = rusty_leveldb::DB::open(&tmp, opts) {
            if let Ok(mut it) = db.new_iter() {
                use rusty_leveldb::LdbIterator;
                while let Some((k, v)) = it.next() {
                    // "_<origin>\0" then the key as text
                    if k.first() != Some(&b'_') {
                        continue;
                    }
                    let Some(cut) = k.iter().position(|&c| c == 0) else { continue };
                    let (Some(key), Some(val)) = (text(&k[cut + 1..]), text(&v)) else { continue };
                    if key.starts_with("tether.") && !key.starts_with("tether.demo.") && !out.contains_key(&key) {
                        out.insert(key, Value::String(val));
                    }
                }
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_both_text_forms() {
        assert_eq!(super::text(&[1, b'h', b'i']).unwrap(), "hi");
        assert_eq!(super::text(&[0, b'h', 0, b'i', 0]).unwrap(), "hi");
    }
}

#[cfg(test)]
mod real {
    // reads whatever an Electron build left on this machine; run with --ignored after making one
    #[test]
    #[ignore]
    fn reads_this_machine() {
        let m = super::read();
        println!("{}", serde_json::to_string(&m).unwrap());
        assert!(m.contains_key("tether.binds"));
        assert!(!m.keys().any(|k| k.starts_with("tether.demo.")));
    }
}
