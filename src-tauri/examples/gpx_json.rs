//! Prints the app's parsed result for each GPX file as one JSON object keyed by path.
//! Used by assets/make_screenshots.mjs so screenshots show the real parser's output.
//! Usage: cargo run --example gpx_json -- <file.gpx>...

use std::collections::BTreeMap;
use std::path::Path;

fn main() {
    let mut out = BTreeMap::new();
    for arg in std::env::args().skip(1) {
        match gpx_z_lib::read_gpx(Path::new(&arg)) {
            Ok(file) => {
                out.insert(
                    arg,
                    serde_json::to_value(file).expect("GPX data is serialisable"),
                );
            }
            Err(e) => {
                eprintln!("{arg}: {e}");
                std::process::exit(1);
            }
        }
    }
    println!("{}", serde_json::to_string(&out).expect("JSON output"));
}
