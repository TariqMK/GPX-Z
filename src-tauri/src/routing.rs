//! Finds a path along roads and trails for one section of a planned route, using
//! BRouter's public server (brouter.de). It is only used when the user sets a section
//! to Follow paths. Only the section's two end points and the activity are sent.

use std::time::{Duration, Instant};

use crate::gpx::PlanPoint;

const BROUTER_URL: &str = "https://brouter.de/brouter";
/// Largest answer accepted. A long section is a few hundred kilobytes.
const MAX_BYTES: u64 = 16 * 1024 * 1024;

/// BRouter profiles the app offers, by the name the UI sends.
fn profile_for(activity: &str) -> Option<&'static str> {
    match activity {
        "hiking" => Some("hiking-mountain"),
        "walking" => Some("shortest"),
        "cycling" => Some("trekking"),
        _ => None,
    }
}

pub struct Router {
    agent: ureq::Agent,
    user_agent: String,
}

impl Router {
    pub fn new(version: &str) -> Self {
        Self {
            // Read the body of error answers: BRouter explains the problem there.
            agent: crate::net::agent(Duration::from_secs(30), false),
            user_agent: format!("GPX-Z/{version} (desktop GPX viewer)"),
        }
    }

    /// Returns the path from `from` to `to` (`[lat, lon]`), with heights where known.
    pub fn route(
        &self,
        from: [f64; 2],
        to: [f64; 2],
        activity: &str,
    ) -> Result<Vec<PlanPoint>, String> {
        let url = request_url(from, to, activity)?;
        // The log never holds map positions, only the length of the section.
        let km = crate::gpx::haversine_m(from[0], from[1], to[0], to[1]) / 1000.0;
        let started = Instant::now();
        let took = || {
            format!(
                "{activity}, {km:.1} km apart, {} ms",
                started.elapsed().as_millis()
            )
        };
        let mut resp = self
            .agent
            .get(&url)
            .header("User-Agent", &self.user_agent)
            .call()
            .map_err(|e| {
                log::warn!("brouter.de: no answer: {e} ({})", took());
                explain_failure(&e)
            })?;
        let status = resp.status().as_u16();
        let ok = resp.status().is_success();
        let body = resp
            .body_mut()
            .with_config()
            .limit(MAX_BYTES)
            .read_to_string()
            .map_err(|e| {
                log::warn!(
                    "brouter.de: HTTP {status}, answer cut off: {e} ({})",
                    took()
                );
                format!("BRouter's answer couldn't be read: {e}")
            })?;
        let result = if ok {
            parse_geojson(&body)
        } else {
            Err(explain_error(&body))
        };
        match &result {
            Ok(path) => log::info!(
                "brouter.de: HTTP {status}, path of {} points ({})",
                path.len(),
                took()
            ),
            // After ": " comes BRouter's own text, which doesn't belong in the log.
            Err(e) => log::warn!(
                "brouter.de: HTTP {status}, {} ({})",
                e.split(": ").next().unwrap_or_default(),
                took()
            ),
        }
        result
    }
}

fn request_url(from: [f64; 2], to: [f64; 2], activity: &str) -> Result<String, String> {
    let profile = profile_for(activity).ok_or_else(|| format!("Unknown activity: {activity}"))?;
    // BRouter takes longitude first.
    Ok(format!(
        "{BROUTER_URL}?lonlats={:.6},{:.6}|{:.6},{:.6}&profile={profile}&alternativeidx=0&format=geojson",
        from[1], from[0], to[1], to[0]
    ))
}

/// Reads the line out of BRouter's GeoJSON answer. Coordinates are `[lon, lat, ele]`.
pub fn parse_geojson(text: &str) -> Result<Vec<PlanPoint>, String> {
    let bad = || "BRouter sent an answer GPX-Z doesn't understand.".to_string();
    let doc: serde_json::Value = serde_json::from_str(text).map_err(|_| bad())?;
    let coords = doc
        .pointer("/features/0/geometry/coordinates")
        .and_then(|c| c.as_array())
        .ok_or_else(bad)?;
    let mut out = Vec::with_capacity(coords.len());
    for c in coords {
        let c = c.as_array().ok_or_else(bad)?;
        let lon = c.first().and_then(|v| v.as_f64()).ok_or_else(bad)?;
        let lat = c.get(1).and_then(|v| v.as_f64()).ok_or_else(bad)?;
        let ele = c.get(2).and_then(|v| v.as_f64());
        out.push((lat, lon, ele));
    }
    if out.len() < 2 {
        return Err(bad());
    }
    Ok(out)
}

/// Turns a failed connection into a sentence for the user.
fn explain_failure(e: &ureq::Error) -> String {
    crate::net::certificate_problem(e, "brouter.de").unwrap_or_else(|| {
        "Couldn't reach BRouter (brouter.de). Check the internet connection.".into()
    })
}

/// Turns BRouter's error text into a sentence for the user.
fn explain_error(body: &str) -> String {
    let text = body.trim();
    if text.contains("datafile") && text.contains("not found") {
        "BRouter has no map data for this area.".into()
    } else if text.contains("not mapped") || text.contains("no track found") {
        "No path found. Move the point closer to a path or road.".into()
    } else if text.contains("killed") || text.contains("timeout") {
        "The section is too long to find a path. Add a point in between.".into()
    } else if text.is_empty() {
        "BRouter couldn't find a path (no reason given).".into()
    } else {
        let first: String = text
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(160)
            .collect();
        format!("BRouter couldn't find a path: {first}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_sends_only_the_two_points_and_profile() {
        let url = request_url([46.5967, 7.9077], [46.605, 7.92], "hiking").unwrap();
        assert_eq!(
            url,
            "https://brouter.de/brouter?lonlats=7.907700,46.596700|7.920000,46.605000\
             &profile=hiking-mountain&alternativeidx=0&format=geojson"
        );
        assert!(request_url([0.0, 0.0], [0.0, 0.0], "car").is_err());
    }

    #[test]
    fn reads_geojson_line_with_and_without_heights() {
        let text = r#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},
            "geometry":{"type":"LineString","coordinates":[[7.9,46.5,806.25],[7.91,46.51]]}}]}"#;
        let pts = parse_geojson(text).unwrap();
        assert_eq!(pts, vec![(46.5, 7.9, Some(806.25)), (46.51, 7.91, None)]);
    }

    #[test]
    fn rejects_answers_without_a_line() {
        assert!(parse_geojson("not json").is_err());
        assert!(parse_geojson(r#"{"features":[]}"#).is_err());
        let one = r#"{"features":[{"geometry":{"coordinates":[[7.9,46.5]]}}]}"#;
        assert!(parse_geojson(one).is_err());
    }

    /// Goes online. Run with `cargo test -- --ignored` to check BRouter still answers as expected.
    #[test]
    #[ignore]
    fn finds_a_real_path_online() {
        let r = Router::new("test");
        let pts = r
            .route([46.5967, 7.9077], [46.605, 7.92], "hiking")
            .unwrap();
        assert!(pts.len() > 10);
        assert!(pts.iter().all(|p| p.2.is_some()), "BRouter gives heights");
        let err = r.route([0.0, 0.0], [0.0, 0.01], "hiking").unwrap_err();
        assert!(err.contains("no map data"), "{err}");
    }

    #[test]
    fn system_checks_certificates() {
        crate::net::assert_system_checks_certificates(&Router::new("test").agent);
    }

    #[test]
    fn certificate_failure_does_not_blame_the_connection() {
        let refused = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        let msg = explain_failure(&ureq::Error::Rustls(refused));
        assert!(msg.contains("security certificate of brouter.de"), "{msg}");
        let msg = explain_failure(&ureq::Error::HostNotFound);
        assert!(msg.contains("Check the internet connection"), "{msg}");
    }

    #[test]
    fn explains_brouter_errors() {
        assert!(explain_error("datafile E0_N0.rd5 not found").contains("no map data"));
        assert!(
            explain_error("operation killed by thread-priority-watchdog after 6 seconds")
                .contains("too long")
        );
        assert!(
            explain_error("from-position not mapped in existing datafile")
                .contains("No path found")
        );
        assert!(explain_error("").contains("no reason"));
    }
}
