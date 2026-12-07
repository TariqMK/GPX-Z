// GPX-Z entry point. Runs the app, or the build check with `--self-test`.

// Hides the console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|a| a == "--self-test") {
        std::process::exit(gpx_z_lib::self_test());
    }
    gpx_z_lib::run()
}
