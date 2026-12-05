//! Try the camera controls on the Mac before they go into the app.
//!
//!   cargo run --example uvc                       every camera and its settings
//!   cargo run --example uvc -- set zoom 200       move a setting on the first camera
//!   cargo run --example uvc -- auto focusMode off turn an automatic mode off

use logicore_uvc::Cameras;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cams = Cameras::new()?;
    let list = cams.list()?;
    if list.is_empty() {
        println!("No USB camera with UVC controls found");
        return Ok(());
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let first = &list[0].id;
    match args.first().map(String::as_str) {
        Some("set") => {
            cams.set(first, &args[1], args[2].parse()?)?;
            println!("{} set to {}", args[1], args[2]);
        }
        Some("auto") => {
            cams.set_auto(first, &args[1], args[2] == "on")?;
            println!("{} {}", args[1], args[2]);
        }
        _ => {
            for c in &list {
                println!("\n{}  ({})", c.name, c.id);
                match cams.controls(&c.id) {
                    Ok(ctrls) => {
                        for k in ctrls {
                            let auto = match k.auto {
                                Some(true) => "  auto",
                                Some(false) => "  manual",
                                None => "",
                            };
                            println!("  {:<22} {:>8} .. {:<8} step {:<5} now {}{}", k.key, k.min, k.max, k.step, k.value, auto);
                        }
                    }
                    Err(e) => println!("  could not read its settings: {e}"),
                }
            }
        }
    }
    Ok(())
}
