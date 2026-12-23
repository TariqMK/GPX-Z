//! Checks GitHub for a newer GPX-Z release. Runs only when the user selects the version
//! number. Sends one request to api.github.com with the app name and version as User-Agent.
//! Nothing is downloaded, installed or kept: the UI shows the result and can open the release page.

use std::time::{Duration, Instant};

use serde::Serialize;

use crate::{APP_NAME, VERSION};

/// The GitHub repository, `<Owner>/<Repo>`, written once for the URLs below.
macro_rules! repository {
    () => {
        "TariqMK/GPX-Z"
    };
}
const LATEST_URL: &str = concat!(
    "https://api.github.com/repos/",
    repository!(),
    "/releases/latest"
);
pub const RELEASES_PAGE: &str = concat!("https://github.com/", repository!(), "/releases");
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BYTES: u64 = 1024 * 1024;

/// The result of a check, with the dialog text worked out here so the tests can check it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    /// Always an https:// page on GitHub.
    pub url: String,
    pub notes: String,
    /// "newer", "current", "dev" or "branch".
    pub case: &'static str,
    pub headline: String,
    pub detail: String,
}

/// `vX.Y.Z` or `X.Y.Z` as numbers. Any other text (a development or branch build) gives `None`.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let t = text.trim();
    let t = t.strip_prefix('v').unwrap_or(t);
    let mut parts = t.split('.');
    let mut num = || -> Option<u64> {
        let p = parts.next()?;
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        p.parse().ok()
    };
    let v = (num()?, num()?, num()?);
    if parts.next().is_some() {
        return None;
    }
    Some(v)
}

/// True only when both parse and `latest` is the higher version.
pub fn is_newer(latest: &str, current: &str) -> bool {
    matches!((parse_version(latest), parse_version(current)), (Some(l), Some(c)) if l > c)
}

/// A branch build's version: `vX.Y.Z-label.N`.
fn is_branch_build(v: &str) -> bool {
    let Some((base, rest)) = v.trim().split_once('-') else {
        return false;
    };
    let Some((label, n)) = rest.rsplit_once('.') else {
        return false;
    };
    parse_version(base).is_some()
        && !label.is_empty()
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !n.is_empty()
        && n.bytes().all(|b| b.is_ascii_digit())
}

fn display(v: &str) -> String {
    let v = v.trim();
    if v.starts_with('v') {
        v.to_string()
    } else {
        format!("v{v}")
    }
}

fn cant_read() -> String {
    format!("GitHub sent an answer {APP_NAME} can't read. Try again later.")
}

/// Builds the result from GitHub's `releases/latest` answer.
pub fn parse_release(data: &serde_json::Value, current: &str) -> Result<UpdateInfo, String> {
    let obj = data.as_object().ok_or_else(cant_read)?;
    let tag = obj
        .get("tag_name")
        .and_then(|t| t.as_str())
        .filter(|t| parse_version(t).is_some())
        .ok_or_else(cant_read)?;
    let url = obj
        .get("html_url")
        .and_then(|u| u.as_str())
        .filter(|u| u.starts_with("https://"))
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let notes = obj
        .get("body")
        .and_then(|b| b.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let (cur, latest) = (display(current), display(tag));
    let (case, headline, detail) = if is_branch_build(current) {
        (
            "branch",
            "This is a test build.".to_string(),
            format!("You are running {cur}. The latest release is {latest}."),
        )
    } else if parse_version(current).is_none() {
        (
            "dev",
            "This is a development build.".to_string(),
            format!("You are running {cur}. The latest release is {latest}."),
        )
    } else if is_newer(tag, current) {
        (
            "newer",
            format!("{APP_NAME} {latest} is available."),
            format!("You have {cur}. Open the release page to download the new version."),
        )
    } else {
        (
            "current",
            format!("{APP_NAME} is up to date."),
            format!("{cur} is the latest release."),
        )
    };
    Ok(UpdateInfo {
        current: cur,
        latest,
        url,
        notes,
        case,
        headline,
        detail,
    })
}

/// Turns GitHub's answer into a result or a message for the user.
pub fn read_answer(status: u16, body: &str, current: &str) -> Result<UpdateInfo, String> {
    match status {
        200..=299 => {
            let data: serde_json::Value = serde_json::from_str(body).map_err(|_| cant_read())?;
            parse_release(&data, current)
        }
        404 => Err(format!("No {APP_NAME} releases are published yet.")),
        403 | 429 => Err("GitHub limits how often it can be checked. Try again in an hour.".into()),
        code => Err(format!(
            "GitHub answered with error {code}. Try again later."
        )),
    }
}

fn agent() -> ureq::Agent {
    crate::net::agent(TIMEOUT, false)
}

/// Turns a failed connection into a sentence for the user.
fn explain_failure(e: &ureq::Error) -> String {
    crate::net::certificate_problem(e, "api.github.com")
        .unwrap_or_else(|| format!("Can't reach GitHub: {e}. Check the internet connection."))
}

/// Asks GitHub for the latest release. Blocks for up to 10 s, so call it off the UI thread.
pub fn check() -> Result<UpdateInfo, String> {
    let started = Instant::now();
    let result = ask_github();
    let ms = started.elapsed().as_millis();
    match &result {
        Ok(i) => log::info!(
            "Checked for updates: latest is {} ({}), {ms} ms",
            i.latest,
            i.case
        ),
        Err(e) => log::warn!("Update check failed after {ms} ms: {e}"),
    }
    result
}

fn ask_github() -> Result<UpdateInfo, String> {
    let mut resp = agent()
        .get(LATEST_URL)
        .header("User-Agent", &format!("{APP_NAME}/{VERSION}"))
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| explain_failure(&e))?;
    let status = resp.status().as_u16();
    log::info!("api.github.com: HTTP {status}");
    let body = resp
        .body_mut()
        .with_config()
        .limit(MAX_BYTES)
        .read_to_string()
        .map_err(|_| cant_read())?;
    read_answer(status, &body, VERSION)
}

/// True for the release pages the app may open in the browser.
pub fn is_release_page(url: &str) -> bool {
    url == RELEASES_PAGE || url.starts_with(&format!("{RELEASES_PAGE}/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_versions_as_numbers() {
        assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version(" 0.10.0 "), Some((0, 10, 0)));
        for bad in [
            "0.0.0-dev",
            "v1.0.0-new-sync.1",
            "1.2",
            "1.2.3.4",
            "v1..3",
            "x1.2.3",
            "",
        ] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
    }

    #[test]
    fn compares_numbers_not_text() {
        assert!(is_newer("v0.10.0", "0.9.0"));
        assert!(is_newer("v2.0.0", "v1.9.9"));
        assert!(!is_newer("v1.0.0", "1.0.0"));
        assert!(!is_newer("v0.9.0", "0.10.0"));
        assert!(!is_newer("v9.0.0", "0.0.0-dev"));
        assert!(!is_newer("v9.0.0", "v1.0.0-new-sync.1"));
    }

    fn release(tag: &str) -> serde_json::Value {
        json!({ "tag_name": tag, "html_url": format!("{RELEASES_PAGE}/tag/{tag}"), "body": "  **Release Notes:**\n- One\n " })
    }

    #[test]
    fn newer_release() {
        let i = parse_release(&release("v1.1.0"), "1.0.0").unwrap();
        assert_eq!(i.case, "newer");
        assert_eq!(i.headline, "GPX-Z v1.1.0 is available.");
        assert_eq!(
            i.detail,
            "You have v1.0.0. Open the release page to download the new version."
        );
        assert_eq!(i.url, format!("{RELEASES_PAGE}/tag/v1.1.0"));
        assert_eq!(i.notes, "**Release Notes:**\n- One");
    }

    #[test]
    fn up_to_date() {
        let i = parse_release(&release("v1.0.0"), "1.0.0").unwrap();
        assert_eq!(i.case, "current");
        assert_eq!(i.headline, "GPX-Z is up to date.");
        assert_eq!(i.detail, "v1.0.0 is the latest release.");
    }

    #[test]
    fn development_and_branch_builds() {
        let d = parse_release(&release("v1.0.0"), "0.0.0-dev").unwrap();
        assert_eq!(d.case, "dev");
        assert_eq!(d.headline, "This is a development build.");
        assert_eq!(
            d.detail,
            "You are running v0.0.0-dev. The latest release is v1.0.0."
        );
        let b = parse_release(&release("v1.0.0"), "1.1.0-new-sync.1").unwrap();
        assert_eq!(b.case, "branch");
        assert_eq!(b.headline, "This is a test build.");
        assert_eq!(
            b.detail,
            "You are running v1.1.0-new-sync.1. The latest release is v1.0.0."
        );
    }

    #[test]
    fn missing_or_unsafe_url_falls_back_to_releases_page() {
        let mut r = release("v1.1.0");
        r["html_url"] = json!("http://example.com/x");
        assert_eq!(parse_release(&r, "1.0.0").unwrap().url, RELEASES_PAGE);
        r.as_object_mut().unwrap().remove("html_url");
        r.as_object_mut().unwrap().remove("body");
        let i = parse_release(&r, "1.0.0").unwrap();
        assert_eq!(i.url, RELEASES_PAGE);
        assert_eq!(i.notes, "");
    }

    #[test]
    fn unreadable_answers() {
        let msg = "GitHub sent an answer GPX-Z can't read. Try again later.";
        assert_eq!(parse_release(&json!([]), "1.0.0").unwrap_err(), msg);
        assert_eq!(
            parse_release(&json!({ "tag_name": "nightly" }), "1.0.0").unwrap_err(),
            msg
        );
        assert_eq!(read_answer(200, "not json", "1.0.0").unwrap_err(), msg);
    }

    #[test]
    fn error_messages() {
        assert_eq!(
            read_answer(404, "", "1.0.0").unwrap_err(),
            "No GPX-Z releases are published yet."
        );
        for code in [403, 429] {
            assert_eq!(
                read_answer(code, "", "1.0.0").unwrap_err(),
                "GitHub limits how often it can be checked. Try again in an hour."
            );
        }
        assert_eq!(
            read_answer(500, "", "1.0.0").unwrap_err(),
            "GitHub answered with error 500. Try again later."
        );
        let ok = read_answer(200, &release("v1.0.0").to_string(), "1.0.0").unwrap();
        assert_eq!(ok.case, "current");
    }

    #[test]
    fn system_checks_certificates() {
        crate::net::assert_system_checks_certificates(&agent());
    }

    #[test]
    fn certificate_failure_does_not_blame_the_connection() {
        let refused = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        let msg = explain_failure(&ureq::Error::Rustls(refused));
        assert!(
            msg.contains("security certificate of api.github.com"),
            "{msg}"
        );
        let msg = explain_failure(&ureq::Error::HostNotFound);
        assert!(msg.contains("Check the internet connection"), "{msg}");
    }

    #[test]
    fn only_release_pages_open() {
        assert!(is_release_page(RELEASES_PAGE));
        assert!(is_release_page(&format!("{RELEASES_PAGE}/tag/v1.0.0")));
        assert!(!is_release_page(
            "https://github.com/TariqMK/GPX-Z/releasesX"
        ));
        assert!(!is_release_page("https://example.com/"));
        assert!(!is_release_page("file:///etc/passwd"));
    }
}
