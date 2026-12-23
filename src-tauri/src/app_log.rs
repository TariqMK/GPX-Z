//! The app's log file, `GPX-Z.log` in the data folder. It is always on, drops its oldest
//! lines when it passes 1 MB, and never leaves the computer unless the user sends it.
//! Write to it with the `log` macros. The home folder is shown as `~`. Never log file
//! contents, typed text, map positions or network answers. A failure to log is ignored.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use log::{Level, LevelFilter, Log, Metadata, Record};

const MAX_BYTES: u64 = 1_000_000;
const KEEP_BYTES: usize = 500_000;
const REMOVED: &str = "--- older entries removed ---\n";
const STARTED: &str = "Session started";
const ENDED: &str = "Session ended";
/// Records from this crate use its module path as their target.
const CRATE: &str = "gpx_z_lib";
/// Longest message accepted from the UI, in characters.
const MAX_UI_MESSAGE: usize = 4000;

static LOGGER: OnceLock<Logger> = OnceLock::new();

/// One open log file that trims itself.
struct LogFile {
    path: PathBuf,
    file: File,
    max: u64,
    keep: usize,
}

impl LogFile {
    fn open(path: PathBuf, max: u64, keep: usize) -> std::io::Result<Self> {
        let file = open_append(&path)?;
        let mut log = Self {
            path,
            file,
            max,
            keep,
        };
        log.trim_if_needed();
        Ok(log)
    }

    fn write(&mut self, text: &str) {
        if self.file.write_all(text.as_bytes()).is_ok() {
            self.trim_if_needed();
        }
    }

    fn trim_if_needed(&mut self) {
        // The size on disk, because a second GPX-Z window can write to the same file.
        if self.file.metadata().is_ok_and(|m| m.len() > self.max) {
            let _ = self.trim();
        }
    }

    /// Keeps the newest whole lines. The open append handle carries on at the new end.
    fn trim(&mut self) -> std::io::Result<()> {
        let bytes = fs::read(&self.path)?;
        let tail = &bytes[bytes.len().saturating_sub(self.keep)..];
        let start = tail.iter().position(|b| *b == b'\n').map_or(0, |i| i + 1);
        let mut kept = REMOVED.as_bytes().to_vec();
        kept.extend_from_slice(&tail[start..]);
        fs::write(&self.path, kept)
    }
}

fn open_append(path: &Path) -> std::io::Result<File> {
    OpenOptions::new().create(true).append(true).open(path)
}

struct Logger {
    file: Mutex<LogFile>,
    home: Option<String>,
}

impl Logger {
    fn lock(&self) -> MutexGuard<'_, LogFile> {
        self.file.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Log for Logger {
    fn enabled(&self, m: &Metadata) -> bool {
        // Libraries only report problems here. ureq is left out: its messages can hold addresses.
        let own = m.target().starts_with(CRATE);
        own || (m.level() <= Level::Warn && !m.target().starts_with("ureq"))
    }

    fn log(&self, r: &Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        let message = r.args().to_string();
        let text = format_entry(r.level(), area(r.target()), &message);
        let text = match &self.home {
            Some(home) => hide_home(&text, home, cfg!(windows)),
            None => text,
        };
        self.lock().write(&text);
    }

    fn flush(&self) {
        let _ = self.lock().file.sync_all();
    }
}

fn format_entry(level: Level, area: &str, message: &str) -> String {
    let time = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f %:z");
    let level = match level {
        Level::Error => "ERROR",
        Level::Warn => "WARNING",
        _ => "INFO",
    };
    format!("{time} {level:<7} [{area}] {message}\n")
}

/// The part of the app a record comes from: the last name in its target.
fn area(target: &str) -> &str {
    if target == CRATE {
        return "app";
    }
    target.rsplit("::").next().unwrap_or(target)
}

fn home_dir() -> Option<String> {
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok()?;
    let home = home.trim_end_matches(['/', '\\']).to_string();
    (home.len() > 1).then_some(home)
}

/// Replaces the home folder with `~`. On Windows, `\` and `/` match each other and case is ignored.
fn hide_home(text: &str, home: &str, windows: bool) -> String {
    let same = |a: char, b: char| {
        a == b
            || (windows
                && ((matches!(a, '/' | '\\') && matches!(b, '/' | '\\'))
                    || a.to_lowercase().eq(b.to_lowercase())))
    };
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let mut after = rest.chars();
        let found = home
            .chars()
            .all(|h| after.next().is_some_and(|t| same(t, h)));
        // "/Users/sam" must not match the start of "/Users/samantha".
        let ends = |t: char| !(t.is_alphanumeric() || t == '-' || t == '_');
        if found && after.clone().next().is_none_or(ends) {
            out.push('~');
            rest = after.as_str();
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

/// True when the last session in the log has no `Session ended`.
fn left_open(log: &str) -> bool {
    log.rfind(STARTED)
        .is_some_and(|at| !log[at..].contains(ENDED))
}

pub fn path_in(data_dir: &Path) -> PathBuf {
    data_dir.join(format!("{}.log", crate::APP_NAME))
}

/// Starts logging and writes the session header. Without a writable folder nothing is logged.
pub fn start(data_dir: &Path) {
    let path = path_in(data_dir);
    let previous = fs::read(&path).unwrap_or_default();
    let not_closed = left_open(&String::from_utf8_lossy(&previous));
    let Ok(mut file) = LogFile::open(path, MAX_BYTES, KEEP_BYTES) else {
        return;
    };
    file.write(&format!("{}\n", "=".repeat(80)));
    let logger = LOGGER.get_or_init(|| Logger {
        file: Mutex::new(file),
        home: home_dir(),
    });
    if log::set_logger(logger).is_err() {
        return;
    }
    log::set_max_level(LevelFilter::Info);
    log_panics();

    log::info!(
        target: CRATE,
        "{STARTED}: {} {} ({}), process {}",
        crate::APP_NAME,
        crate::VERSION,
        build_kind(crate::VERSION, cfg!(debug_assertions)),
        std::process::id()
    );
    log::info!(
        target: CRATE,
        "{}, {}, Tauri {}, web view {}",
        crate::feedback::os_name(),
        std::env::consts::ARCH,
        tauri::VERSION,
        tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})"))
    );
    log::info!(target: CRATE, "Data folder: {}", data_dir.display());
    if not_closed {
        log::warn!(
            target: CRATE,
            "The previous session did not close normally, or another {} window is still open",
            crate::APP_NAME
        );
    }
}

fn build_kind(version: &str, from_source: bool) -> String {
    let kind = if version.ends_with("-dev") {
        "development"
    } else if version.contains('-') {
        "branch build"
    } else {
        "release"
    };
    let how = if from_source {
        "from source"
    } else {
        "built app"
    };
    format!("{kind}, {how}")
}

/// Every panic, on any thread, reaches the log with its stack before the app stops.
fn log_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let stack = std::backtrace::Backtrace::force_capture();
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("unnamed").to_string();
        log::error!(target: CRATE, "Crash on thread {name}: {info}\n{stack}");
        default(info);
    }));
}

/// Writes the last line of a session that closes normally.
pub fn end() {
    log::info!(target: CRATE, "{ENDED}");
    log::logger().flush();
}

/// Gets the file ready to show: written to disk, and made again if it was deleted.
pub fn prepare_to_show(data_dir: &Path) -> Result<PathBuf, String> {
    let path = path_in(data_dir);
    let logger = LOGGER
        .get()
        .ok_or("The log file couldn't be written, because the data folder can't be written to.")?;
    if !path.exists() {
        logger.lock().file = open_append(&path).map_err(|e| e.to_string())?;
        log::warn!(target: CRATE, "The log file was missing, so a new one was started");
    }
    logger.flush();
    Ok(path)
}

/// One line from the web UI. `level` is "error", "warning" or "info".
#[tauri::command]
pub fn log_event(level: String, message: String) {
    let level = match level.as_str() {
        "error" => Level::Error,
        "warning" => Level::Warn,
        _ => Level::Info,
    };
    let message: String = message.chars().take(MAX_UI_MESSAGE).collect();
    log::log!(target: "gpx_z_lib::ui", level, "{message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_to_newest_whole_lines_and_keeps_working() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.log");
        let mut log = LogFile::open(p.clone(), 1000, 500).unwrap();
        for i in 0..200 {
            log.write(&format!("line number {i} é\n"));
            assert!(fs::metadata(&p).unwrap().len() <= 1000);
        }
        let text = fs::read_to_string(&p).unwrap();
        let mut lines = text.lines();
        assert_eq!(lines.next(), Some("--- older entries removed ---"));
        assert!(lines.all(|l| l.starts_with("line number ") && l.ends_with('é')));
        assert!(text.ends_with("line number 199 é\n"));
    }

    #[test]
    fn trims_a_large_file_at_startup() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.log");
        fs::write(&p, "old line\n".repeat(500)).unwrap();
        LogFile::open(p.clone(), 1000, 500).unwrap();
        let text = fs::read_to_string(&p).unwrap();
        assert!(text.len() < 600 && text.starts_with("--- older entries removed ---\nold line\n"));
    }

    #[test]
    fn home_folder_becomes_a_tilde() {
        let hide = |t: &str| hide_home(t, "/Users/sam", false);
        assert_eq!(hide("Opened /Users/sam/a.gpx"), "Opened ~/a.gpx");
        assert_eq!(
            hide("trace\n  at /Users/sam/x.rs:1"),
            "trace\n  at ~/x.rs:1"
        );
        assert_eq!(hide("Folder: /Users/sam"), "Folder: ~");
        assert_eq!(hide("/Users/samantha/a.gpx"), "/Users/samantha/a.gpx");
        assert_eq!(hide("Café at /Users/sam/é.gpx"), "Café at ~/é.gpx");
    }

    #[test]
    fn home_folder_on_windows_ignores_case_and_slash_direction() {
        let hide = |t: &str| hide_home(t, r"C:\Users\Zoë", true);
        assert_eq!(hide(r"C:\Users\Zoë\a.gpx"), r"~\a.gpx");
        assert_eq!(hide("c:/users/ZOË/a.gpx"), "~/a.gpx");
        assert_eq!(hide(r"C:\Users\Zoëy\a.gpx"), r"C:\Users\Zoëy\a.gpx");
    }

    #[test]
    fn a_session_without_an_end_is_noticed() {
        assert!(!left_open(""));
        assert!(!left_open("Session started\nSession ended\n"));
        assert!(left_open(
            "Session started\nSession ended\nSession started\nx\n"
        ));
    }

    #[test]
    fn build_kinds() {
        assert_eq!(build_kind("0.0.0-dev", true), "development, from source");
        assert_eq!(build_kind("1.2.0", false), "release, built app");
        assert_eq!(build_kind("1.2.0-sync.1", false), "branch build, built app");
    }

    #[test]
    fn entries_have_time_level_and_area() {
        let e = format_entry(Level::Warn, area("gpx_z_lib::routing"), "No answer");
        assert!(e.ends_with(" WARNING [routing] No answer\n"), "{e}");
        assert_eq!(area(CRATE), "app");
        assert_eq!(
            e.find(" WARNING"),
            Some("2026-11-18 14:03:22.481 +00:00".len())
        );
    }

    /// The whole logger. It is global, so everything that needs it running is in this one test.
    #[test]
    fn session_ui_errors_and_crashes_reach_the_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(path_in(dir.path()), "[app] Session started: older\n").unwrap();
        start(dir.path());
        log_event(
            "error".into(),
            "Error: broken button\n    at main.js:1".into(),
        );
        log::warn!(target: "ureq::x", "https://example.com/private");
        let _ = std::thread::Builder::new()
            .name("worker-1".into())
            .spawn(|| panic!("made-up crash"))
            .unwrap()
            .join();
        if let Some(home) = home_dir() {
            log::info!("Opened {home}/a.gpx");
        }
        end();

        let read = || fs::read_to_string(path_in(dir.path())).unwrap();
        let text = read();
        for part in [
            "[app] Session started: GPX-Z 0.0.0-dev (development, from source)",
            &crate::feedback::os_name(),
            "WARNING [app] The previous session did not close normally",
            "ERROR   [ui] Error: broken button\n    at main.js:1",
            "ERROR   [app] Crash on thread worker-1:",
            "made-up crash",
            "[tests] Opened ~/a.gpx",
            "Session ended",
        ] {
            assert!(text.contains(part), "missing {part:?} in:\n{text}");
        }
        assert!(!text.contains("example.com"), "ureq must not be logged");
        if let Some(home) = home_dir() {
            assert!(
                !text.contains(&format!("{home}/")),
                "home folder in:\n{text}"
            );
        }

        // A log deleted while the app runs is started again.
        let shown = prepare_to_show(dir.path()).unwrap();
        fs::remove_file(&shown).unwrap();
        prepare_to_show(dir.path()).unwrap();
        assert!(read().contains("a new one was started"));
    }
}
