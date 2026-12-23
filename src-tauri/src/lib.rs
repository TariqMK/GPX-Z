//! GPX-Z app setup: the portable data folder, the commands the UI calls,
//! the `tiles://` map protocol and the `--self-test` used by release builds.

mod app_log;
mod feedback;
mod gpx;
mod net;
mod routing;
mod tiles;
mod update;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const APP_NAME: &str = "GPX-Z";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const DATA_DIR_NAME: &str = "GPX-Z-data";
/// Log areas for work done in this file.
const FILES: &str = "gpx_z_lib::files";
const EXPORT: &str = "gpx_z_lib::export";

#[derive(Clone, Serialize)]
struct AppInfo {
    version: String,
    data_dir: String,
    log_file: String,
    /// Set when the data folder can't be written to. The map then works without a cache.
    data_dir_error: Option<String>,
}

/// The folder beside the app that holds all user data, so the app stays portable.
/// From source it is the project root; on macOS it is beside the `.app`.
pub fn data_dir() -> PathBuf {
    if cfg!(debug_assertions) {
        return Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(DATA_DIR_NAME);
    }
    // An AppImage runs from a read-only mount; APPIMAGE is the real file.
    if let Some(appimage) = std::env::var_os("APPIMAGE") {
        if let Some(dir) = Path::new(&appimage).parent() {
            return dir.join(DATA_DIR_NAME);
        }
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let base = exe
        .ancestors()
        .find(|p| p.extension().is_some_and(|e| e == "app"))
        .and_then(Path::parent)
        .or_else(|| exe.parent())
        .unwrap_or(Path::new("."));
    base.join(DATA_DIR_NAME)
}

/// Creates the folder and proves it can be written to.
fn ensure_writable(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let probe = dir.join(".write-test");
    fs::write(&probe, b"ok").map_err(|e| e.to_string())?;
    let _ = fs::remove_file(probe);
    Ok(())
}

#[tauri::command]
fn app_info(info: tauri::State<AppInfo>) -> AppInfo {
    info.inner().clone()
}

/// Reads and parses one GPX file. Never changes the file.
#[tauri::command]
async fn load_gpx(path: String) -> Result<gpx::GpxFile, String> {
    tauri::async_runtime::spawn_blocking(move || read_gpx(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Public so `examples/gpx_json.rs` (used by assets/make_screenshots.mjs) reads files exactly as the app does.
pub fn read_gpx(path: &Path) -> Result<gpx::GpxFile, String> {
    let started = Instant::now();
    let result = fs::read(path)
        .map_err(|e| format!("Couldn't read the file: {e}"))
        .and_then(|bytes| {
            let text = String::from_utf8_lossy(&bytes);
            if matches!(text, std::borrow::Cow::Owned(_)) {
                log::warn!(target: FILES, "Not valid UTF-8, unreadable characters replaced: {}", path.display());
            }
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Untitled".into());
            Ok((gpx::parse(&text, &name)?, bytes.len()))
        });
    match result {
        Ok((f, size)) => {
            log::info!(
                target: FILES,
                "Opened {}: {} KB, {} tracks, {} routes, {} waypoints, {} points, {} with height, in {} ms",
                path.display(),
                size.div_ceil(1024),
                f.tracks.len(),
                f.routes.len(),
                f.waypoints.len(),
                f.stats.points,
                f.profile.len(),
                started.elapsed().as_millis()
            );
            Ok(f)
        }
        Err(e) => {
            log::warn!(target: FILES, "Couldn't open {}: {e}", path.display());
            Err(e)
        }
    }
}

/// Works out the figures of a route being planned, exactly as they will read once saved.
#[tauri::command]
fn preview_plan(name: String, points: Vec<gpx::PlanPoint>) -> Result<gpx::GpxFile, String> {
    gpx::check_plan(&points)?;
    gpx::parse(&gpx::write(&name, &points, gpx::Kind::Track), &name)
}

/// Saves a planned route to the file the user chose in the Save dialog.
#[tauri::command]
async fn save_gpx(
    path: String,
    name: String,
    points: Vec<gpx::PlanPoint>,
    kind: gpx::Kind,
    replace: bool,
) -> Result<gpx::GpxFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        log::info!(
            target: EXPORT,
            "Exporting {} points as {kind:?} to {} (may replace a file: {replace})",
            points.len(),
            path.display()
        );
        // The Save dialog asks before replacing a file. When the UI had to add ".gpx"
        // to the chosen name, nobody was asked about that file, so never replace it.
        if !replace && path.exists() {
            log::warn!(target: EXPORT, "Not exported: a file with that name exists");
            return Err(format!(
                "A file named \"{}\" already exists. Export again and choose another name.",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let result = save_plan(path, &name, &points, kind);
        match &result {
            Ok(_) => log::info!(target: EXPORT, "Export finished"),
            Err(e) => log::error!(target: EXPORT, "Export failed: {e}"),
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes the file through a temporary file beside it, so a failed save never
/// leaves a half-written file. Returns the saved file as the app reads it.
pub fn save_plan(
    path: &Path,
    name: &str,
    points: &[gpx::PlanPoint],
    kind: gpx::Kind,
) -> Result<gpx::GpxFile, String> {
    gpx::check_plan(points)?;
    let text = gpx::write(name, points, kind);
    let file_name = path.file_name().ok_or("The file name is missing.")?;
    let tmp = path.with_file_name(format!(
        ".{}.gpxz-{}.tmp",
        file_name.to_string_lossy(),
        std::process::id()
    ));
    let result = fs::write(&tmp, text.as_bytes()).and_then(|_| fs::rename(&tmp, path));
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Couldn't save the file: {e}"));
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Untitled".into());
    gpx::parse(&text, &stem)
}

/// Asks GitHub for the latest release. Runs only when the user selects the version number.
#[tauri::command]
async fn check_for_updates() -> Result<update::UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(update::check)
        .await
        .map_err(|e| e.to_string())?
}

/// Opens a GPX-Z release page in the default browser. Any other address is refused.
#[tauri::command]
async fn open_release_page(url: String) -> Result<(), String> {
    if !update::is_release_page(&url) {
        return Err("Only GPX-Z release pages can be opened.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        feedback::open_page(&url).map_err(|e| format!("{e} The release page is {url}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the bug form on GitHub in the browser.
#[tauri::command]
async fn report_problem() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(feedback::report_problem)
        .await
        .map_err(|e| e.to_string())?
}

/// Shows the log file in the file manager.
#[tauri::command]
async fn view_logs() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| feedback::view_logs(&data_dir()))
        .await
        .map_err(|e| e.to_string())?
}

/// Finds a path along roads and trails between two points (`[lat, lon]`) with BRouter.
#[tauri::command]
async fn route_section(
    router: tauri::State<'_, Arc<routing::Router>>,
    from: [f64; 2],
    to: [f64; 2],
    activity: String,
) -> Result<Vec<gpx::PlanPoint>, String> {
    let router = router.inner().clone();
    tauri::async_runtime::spawn_blocking(move || router.route(from, to, &activity))
        .await
        .map_err(|e| e.to_string())?
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

/// Files the OS asked the app to open (command line, Open With, double-click).
/// Held until the UI is ready, then sent to it with the `open-paths` event.
#[derive(Default)]
struct OpenRequests(Mutex<OpenState>);

#[derive(Default)]
struct OpenState {
    ui_ready: bool,
    pending: Vec<String>,
}

/// Called once by the UI at start-up. Returns files waiting to be opened.
#[tauri::command]
fn take_open_requests(state: tauri::State<OpenRequests>) -> Vec<String> {
    let mut s = state.0.lock().unwrap();
    s.ui_ready = true;
    std::mem::take(&mut s.pending)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn request_open(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<OpenRequests>();
    let mut s = state.0.lock().unwrap();
    if s.ui_ready {
        let _ = app.emit("open-paths", paths);
    } else {
        s.pending.extend(paths);
    }
}

/// File arguments from the command line, skipping flags.
fn path_args() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .collect()
}

pub fn run() {
    let started = Instant::now();
    let dir = data_dir();
    let dir_error = ensure_writable(&dir).err();
    app_log::start(&dir);
    if let Some(e) = &dir_error {
        log::error!("The data folder can't be written to, so map tiles aren't kept: {e}");
    }
    let from_os = path_args();
    if !from_os.is_empty() {
        log::info!("Files to open at the start: {}", from_os.len());
    }
    let writable = dir_error.is_none();
    let info = AppInfo {
        version: VERSION.into(),
        data_dir: dir.display().to_string(),
        log_file: app_log::path_in(&dir).display().to_string(),
        data_dir_error: dir_error,
    };
    let cache = Arc::new(tiles::TileCache::new(
        writable.then(|| dir.join("tiles")),
        VERSION,
    ));
    let tiles_used = cache.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(info)
        .manage(Arc::new(routing::Router::new(VERSION)))
        .manage(OpenRequests(Mutex::new(OpenState {
            ui_ready: false,
            pending: from_os,
        })))
        .register_asynchronous_uri_scheme_protocol("tiles", move |_ctx, request, responder| {
            let cache = cache.clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn_blocking(move || responder.respond(cache.respond(&path)));
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            load_gpx,
            preview_plan,
            save_gpx,
            route_section,
            check_for_updates,
            open_release_page,
            report_problem,
            view_logs,
            app_log::log_event,
            take_open_requests
        ])
        .setup(move |app| {
            // Built hidden, then sized to fit the screen before it is shown.
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title(APP_NAME)
                .inner_size(WINDOW_SIZE.0, WINDOW_SIZE.1)
                .min_inner_size(MIN_WINDOW_SIZE.0, MIN_WINDOW_SIZE.1)
                .visible(false);
            // Keep the webview's own files in the data folder too (Windows and Linux;
            // macOS ignores this setting).
            if writable {
                window = window.data_directory(dir.join("webview"));
            }
            let window = window.build()?;
            fit_to_screen(&window);
            window.show()?;
            #[cfg(target_os = "macos")]
            install_macos_menu(app)?;
            log_screens(&window);
            log::info!(
                "Window shown {} ms after the start",
                started.elapsed().as_millis()
            );
            Ok(())
        })
        .build(context())
        .expect("error while starting GPX-Z")
        .run(move |app, event| {
            if let tauri::RunEvent::Exit = event {
                tiles_used.log_totals();
                app_log::end();
            }
            // macOS sends Open With and double-clicked files as an event, not arguments.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.display().to_string())
                    .collect();
                log::info!("Files macOS asked to open: {}", paths.len());
                request_open(app, paths);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

/// Preferred and smallest window content sizes, in logical pixels.
const WINDOW_SIZE: (f64, f64) = (1280.0, 820.0);
const MIN_WINDOW_SIZE: (f64, f64) = (820.0, 520.0);
/// Room kept for the title bar and window frame, which sit outside the content size. It also
/// covers Ubuntu's dock and GNOME's top bar, because Wayland reports the whole screen as the work area.
const FRAME: (f64, f64) = (80.0, 80.0);

/// Content size and minimum size for a screen work area (logical pixels), so the whole
/// window fits on small screens. Large screens get the preferred size.
fn fitted_sizes(area_w: f64, area_h: f64) -> ((f64, f64), (f64, f64)) {
    let w = WINDOW_SIZE.0.min(area_w - FRAME.0).max(1.0);
    let h = WINDOW_SIZE.1.min(area_h - FRAME.1).max(1.0);
    ((w, h), (MIN_WINDOW_SIZE.0.min(w), MIN_WINDOW_SIZE.1.min(h)))
}

/// Shrinks the window to the work area of its screen (the screen without the taskbar,
/// Dock or menu bar) when the preferred size doesn't fit, then centres it.
fn fit_to_screen(window: &tauri::WebviewWindow) {
    // Wayland reports no current or primary monitor for a window that isn't shown yet,
    // so fall back to the smallest screen: the window then fits wherever it opens.
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| {
            let all = window.available_monitors().ok()?;
            all.into_iter().min_by_key(|m| {
                let a = m.work_area().size.to_logical::<f64>(m.scale_factor());
                (a.width * a.height) as u64
            })
        });
    let Some(monitor) = monitor else { return };
    let area = monitor
        .work_area()
        .size
        .to_logical::<f64>(monitor.scale_factor());
    let ((w, h), (min_w, min_h)) = fitted_sizes(area.width, area.height);
    if (w, h) != WINDOW_SIZE {
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        let _ = window.set_size(tauri::LogicalSize::new(w, h));
    }
    let _ = window.center();
}

fn log_screens(window: &tauri::WebviewWindow) {
    let screens: Vec<String> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            format!(
                "{} x {} at {}x",
                m.size().width,
                m.size().height,
                m.scale_factor()
            )
        })
        .collect();
    log::info!("Screens: {} ({})", screens.len(), screens.join(", "));
}

/// The standard macOS menu bar, with File › Open… (⌘O) sending `menu-open` and
/// File › Plan Route (⌘N) sending `menu-plan` to the UI. Help holds Report a Problem and
/// View Logs, which work without the UI; it only hears about failures.
/// Windows and Linux keep no menu bar; the window handles Ctrl+O and Ctrl+N there.
#[cfg(target_os = "macos")]
fn install_macos_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu};

    let h = app.handle();
    let open = MenuItem::with_id(h, "open", "Open…", true, Some("CmdOrCtrl+O"))?;
    let plan = MenuItem::with_id(h, "plan", "Plan Route", true, Some("CmdOrCtrl+N"))?;
    let app_menu = Submenu::with_items(
        h,
        APP_NAME,
        true,
        &[
            &P::about(h, None, None)?,
            &P::separator(h)?,
            &P::services(h, None)?,
            &P::separator(h)?,
            &P::hide(h, None)?,
            &P::hide_others(h, None)?,
            &P::show_all(h, None)?,
            &P::separator(h)?,
            &P::quit(h, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        h,
        "File",
        true,
        &[&plan, &open, &P::separator(h)?, &P::close_window(h, None)?],
    )?;
    let edit = Submenu::with_items(
        h,
        "Edit",
        true,
        &[
            &P::undo(h, None)?,
            &P::redo(h, None)?,
            &P::separator(h)?,
            &P::cut(h, None)?,
            &P::copy(h, None)?,
            &P::paste(h, None)?,
            &P::select_all(h, None)?,
        ],
    )?;
    let view = Submenu::with_items(h, "View", true, &[&P::fullscreen(h, None)?])?;
    let window = Submenu::with_items(
        h,
        "Window",
        true,
        &[&P::minimize(h, None)?, &P::maximize(h, None)?],
    )?;
    let report = MenuItem::with_id(h, "report", "Report a Problem…", true, None::<&str>)?;
    let logs = MenuItem::with_id(h, "logs", "View Logs", true, None::<&str>)?;
    let help = Submenu::with_items(h, "Help", true, &[&report, &logs])?;
    app.set_menu(Menu::with_items(
        h,
        &[&app_menu, &file, &edit, &view, &window, &help],
    )?)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "open" => {
            let _ = app.emit("menu-open", ());
        }
        "plan" => {
            let _ = app.emit("menu-plan", ());
        }
        "report" => run_help(app, "report-failed", feedback::report_problem),
        "logs" => run_help(app, "logs-failed", || feedback::view_logs(&data_dir())),
        _ => {}
    });
    Ok(())
}

/// Runs a Help menu item off the UI thread. A failure goes to the UI as `failed_event`.
#[cfg(target_os = "macos")]
fn run_help(
    app: &tauri::AppHandle,
    failed_event: &'static str,
    action: fn() -> Result<(), String>,
) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = action() {
            let _ = app.emit(failed_event, e);
        }
    });
}

/// Checks a finished build has everything it needs, without showing a window
/// or going online. Prints `GPX-Z vX.Y.Z` last and returns the exit code.
pub fn self_test() -> i32 {
    let mut out = std::io::stdout();
    let mut problems = Vec::new();

    let ctx = context();
    // Dev builds load the UI from the dev server, so only real builds embed it.
    if !cfg!(dev) {
        if ctx.assets().get(&"index.html".into()).is_none() {
            problems.push("bundled web file missing: index.html".into());
        }
        for ext in [".js", ".css"] {
            if !ctx.assets().iter().any(|(k, _)| k.ends_with(ext)) {
                problems.push(format!("bundled {ext} file missing"));
            }
        }
    }
    if ctx.default_window_icon().is_none() {
        problems.push("window icon missing".into());
    }

    let sample = r#"<gpx version="1.1"><trk><trkseg>
        <trkpt lat="0" lon="0"><ele>10</ele></trkpt>
        <trkpt lat="0.001" lon="0"><ele>20</ele></trkpt></trkseg></trk></gpx>"#;
    match gpx::parse(sample, "sample") {
        Ok(f) if f.stats.points == 2 => {}
        Ok(_) => problems.push("GPX parser returned the wrong point count".into()),
        Err(e) => problems.push(format!("GPX parser failed: {e}")),
    }

    // Use a temporary folder, never the folder beside the build.
    let tmp = std::env::temp_dir().join(format!("gpx-z-self-test-{}", std::process::id()));
    if let Err(e) = ensure_writable(&tmp) {
        problems.push(format!("can't write a temporary data folder: {e}"));
    } else {
        // Export a planned route twice to the same file: the second save must replace the first.
        let plan = tmp.join("Planned route.gpx");
        let first = [(0.0, 0.0, Some(10.0)), (0.001, 0.0, Some(20.0))];
        let second = [(0.0, 0.0, None), (0.001, 0.0, None), (0.002, 0.0, None)];
        let saved = save_plan(&plan, "Plan", &first, gpx::Kind::Track)
            .and_then(|_| save_plan(&plan, "Plan", &second, gpx::Kind::Route))
            .and_then(|_| read_gpx(&plan));
        match saved {
            Ok(f) if f.routes.first().is_some_and(|r| r.points.len() == 3) => {}
            Ok(_) => problems.push("route export didn't replace the earlier file".into()),
            Err(e) => problems.push(format!("route export failed: {e}")),
        }
    }
    let _ = fs::remove_dir_all(&tmp);

    for p in &problems {
        let _ = writeln!(out, "FAIL: {p}");
    }
    let _ = writeln!(out, "{APP_NAME} v{VERSION}");
    if problems.is_empty() {
        0
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_test_passes_from_source() {
        assert_eq!(self_test(), 0);
    }

    #[test]
    fn read_gpx_uses_file_name_when_no_name_inside() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("Morning ride.gpx");
        fs::write(&p, r#"<gpx><wpt lat="1" lon="2"/></gpx>"#).unwrap();
        let before = fs::read(&p).unwrap();
        assert_eq!(read_gpx(&p).unwrap().name, "Morning ride");
        assert_eq!(fs::read(&p).unwrap(), before, "file must not change");
    }

    #[test]
    fn window_keeps_preferred_size_on_large_screens() {
        assert_eq!(fitted_sizes(1920.0, 1080.0), (WINDOW_SIZE, MIN_WINDOW_SIZE));
    }

    #[test]
    fn window_fits_small_screens() {
        // The Windows test VM: 1024 x 768 with the taskbar removed.
        let ((w, h), (min_w, min_h)) = fitted_sizes(1024.0, 720.0);
        assert!(w + FRAME.0 <= 1024.0 && h + FRAME.1 <= 720.0);
        assert_eq!((min_w, min_h), MIN_WINDOW_SIZE);
        // Smaller than the usual minimum: the minimum shrinks so the window still fits.
        let ((w, h), (min_w, min_h)) = fitted_sizes(640.0, 450.0);
        assert!(w + FRAME.0 <= 640.0 && h + FRAME.1 <= 450.0);
        assert!(min_w <= w && min_h <= h);
    }

    #[test]
    fn save_plan_writes_file_and_leaves_no_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("Ridge walk.gpx");
        let pts = [(46.5, 7.9, Some(800.0)), (46.51, 7.91, Some(850.0))];
        let saved = save_plan(&p, "Ridge walk", &pts, gpx::Kind::Track).unwrap();
        assert_eq!(saved.stats.points, 2);
        assert_eq!(read_gpx(&p).unwrap().stats.points, 2);
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("Ridge walk.gpx")]);
    }

    #[test]
    fn save_plan_failure_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("missing folder").join("x.gpx");
        let err = save_plan(&p, "x", &[(1.0, 1.0, None)], gpx::Kind::Route).unwrap_err();
        assert!(err.starts_with("Couldn't save the file"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        assert!(save_plan(&dir.path().join("e.gpx"), "e", &[], gpx::Kind::Track).is_err());
    }

    #[test]
    fn read_gpx_reports_missing_file() {
        let err = read_gpx(Path::new("/no/such/file.gpx")).unwrap_err();
        assert!(err.starts_with("Couldn't read the file"));
    }
}
