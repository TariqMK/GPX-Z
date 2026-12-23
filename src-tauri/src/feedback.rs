//! Help for users with a problem: Report a Problem opens the bug form on GitHub with the
//! version and operating system filled in, and View Logs shows the log file in the file
//! manager. The app sends nothing itself. Also starts the system programs that open a web
//! page or show a file.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

const BUG_FORM: &str = "https://github.com/TariqMK/GPX-Z/issues/new?template=bug.yml";
/// How long to watch a system program for a failure. Some keep running until their window closes.
const WATCH: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, PartialEq)]
enum Os {
    Mac,
    Windows,
    Linux,
}

const THIS_OS: Os = if cfg!(target_os = "macos") {
    Os::Mac
} else if cfg!(windows) {
    Os::Windows
} else {
    Os::Linux
};

/// The operating system as a user would write it, such as "macOS 26.1" or "Windows 11 Pro (10.0.26100)".
pub fn os_name() -> String {
    let info = os_info::get();
    let version = info.version().to_string();
    match (THIS_OS, info.edition()) {
        (Os::Mac, _) => format!("macOS {version}"),
        (Os::Windows, Some(edition)) => format!("{edition} ({version})"),
        _ => format!("{} {version}", info.os_type()),
    }
}

/// The bug form with only the version and operating system filled in.
pub fn report_url(version: &str, os: &str) -> String {
    format!("{BUG_FORM}&version={}&os={}", encode(version), encode(os))
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The program and arguments that open a web page in the default browser.
fn browser_command(os: Os, url: &str) -> (&'static str, Vec<String>) {
    match os {
        Os::Mac => ("open", vec![url.into()]),
        Os::Windows => (
            "rundll32",
            vec!["url.dll,FileProtocolHandler".into(), url.into()],
        ),
        Os::Linux => ("xdg-open", vec![url.into()]),
    }
}

/// The program and arguments that show a file in the file manager. Linux file managers
/// can't all be told which file to select, so there it opens the folder.
fn show_file_command(os: Os, file: &Path) -> (&'static str, Vec<String>) {
    let path = file.display().to_string();
    match os {
        Os::Mac => ("open", vec!["-R".into(), path]),
        Os::Windows => ("explorer", vec![format!("/select,\"{path}\"")]),
        Os::Linux => {
            let folder = file.parent().unwrap_or(file);
            ("xdg-open", vec![folder.display().to_string()])
        }
    }
}

/// Starts a system program without a shell and watches it briefly for a failure.
/// Call it off the UI thread.
fn run((program, args): (&'static str, Vec<String>)) -> Result<(), String> {
    let started = Instant::now();
    let mut cmd = Command::new(program);
    // Explorer reads its command line in its own way, so the quotes must arrive unchanged.
    #[cfg(windows)]
    for a in &args {
        std::os::windows::process::CommandExt::raw_arg(&mut cmd, a);
    }
    #[cfg(not(windows))]
    cmd.args(&args);
    let mut child = cmd.spawn().map_err(|e| {
        log::warn!("{program} couldn't be started: {e}");
        format!("Couldn't start {program}: {e}")
    })?;
    while started.elapsed() < WATCH {
        match child.try_wait() {
            Ok(Some(status)) => {
                log::info!(
                    "{program}: {status} after {} ms",
                    started.elapsed().as_millis()
                );
                // Explorer returns 1 even when it worked.
                return if status.success() || program == "explorer" {
                    Ok(())
                } else {
                    Err(format!("{program} failed ({status})."))
                };
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    log::info!("{program} is still running after {} s", WATCH.as_secs());
    Ok(())
}

pub fn open_page(url: &str) -> Result<(), String> {
    run(browser_command(THIS_OS, url))
}

/// Opens the bug form in the browser. Nothing is sent until the user submits it there.
pub fn report_problem() -> Result<(), String> {
    log::info!("Report a Problem selected");
    let url = report_url(crate::VERSION, &os_name());
    open_page(&url).map_err(|e| format!("{e} The form is at {url}"))
}

pub fn view_logs(data_dir: &Path) -> Result<(), String> {
    log::info!("View Logs selected");
    let file = crate::app_log::prepare_to_show(data_dir)?;
    run(show_file_command(THIS_OS, &file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_url_holds_only_version_and_os() {
        assert_eq!(
            report_url("0.0.0-dev", "Windows 11 Pro (10.0.26100)"),
            "https://github.com/TariqMK/GPX-Z/issues/new?template=bug.yml\
             &version=0.0.0-dev&os=Windows%2011%20Pro%20%2810.0.26100%29"
        );
        assert!(report_url("1.4.0", "a&b=é").ends_with("&version=1.4.0&os=a%26b%3D%C3%A9"));
    }

    #[test]
    fn os_name_has_a_version() {
        let name = os_name();
        assert!(name.chars().any(|c| c.is_ascii_digit()), "{name}");
    }

    #[test]
    fn shows_the_file_on_each_system() {
        let f = Path::new("/apps/My data/GPX-Z.log");
        let (p, a) = show_file_command(Os::Mac, f);
        assert_eq!(
            (p, a.join("|")),
            ("open", "-R|/apps/My data/GPX-Z.log".into())
        );
        let (p, a) = show_file_command(Os::Windows, f);
        assert_eq!(p, "explorer");
        assert_eq!(a, [r#"/select,"/apps/My data/GPX-Z.log""#]);
        let (p, a) = show_file_command(Os::Linux, f);
        assert_eq!((p, a.join("|")), ("xdg-open", "/apps/My data".into()));
    }

    #[test]
    fn opens_pages_on_each_system() {
        let url = "https://example.com/?a=1&b=2";
        for os in [Os::Mac, Os::Windows, Os::Linux] {
            let (_, args) = browser_command(os, url);
            assert_eq!(args.last().map(String::as_str), Some(url));
        }
    }

    #[test]
    fn a_program_that_is_missing_is_an_error() {
        let err = run(("gpx-z-no-such-program", vec![])).unwrap_err();
        assert!(err.starts_with("Couldn't start"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_fails_is_an_error() {
        assert!(run(("false", vec![])).is_err());
        assert!(run(("true", vec![])).is_ok());
    }
}
