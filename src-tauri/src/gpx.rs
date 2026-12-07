//! Reads GPX 1.0 / 1.1 text into tracks, routes and waypoints, and works out
//! the stats and elevation profile the UI shows. Tolerant of missing fields.

use chrono::{DateTime, NaiveDateTime};
use serde::Serialize;

/// Mean Earth radius in metres (IUGG), used for haversine distances.
const EARTH_RADIUS_M: f64 = 6_371_008.8;
/// Slower than this (1.8 km/h) between two points counts as stopped.
const MOVING_SPEED_MPS: f64 = 0.5;
/// Elevation must change by this much before it counts as gain or loss.
/// Filters out GPS elevation noise, which otherwise inflates the totals.
const ELEVATION_THRESHOLD_M: f64 = 5.0;

#[derive(Debug, Clone, Copy)]
struct Point {
    lat: f64,
    lon: f64,
    ele: Option<f64>,
    time: Option<i64>, // Unix time in milliseconds
}

#[derive(Debug, Serialize)]
pub struct Track {
    pub name: Option<String>,
    /// Each segment is a list of `[lat, lon]`.
    pub segments: Vec<Vec<[f64; 2]>>,
}

#[derive(Debug, Serialize)]
pub struct Route {
    pub name: Option<String>,
    pub points: Vec<[f64; 2]>,
}

#[derive(Debug, Serialize)]
pub struct Waypoint {
    pub lat: f64,
    pub lon: f64,
    pub ele: Option<f64>,
    pub name: Option<String>,
    pub desc: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct Stats {
    pub distance_m: f64,
    pub duration_s: Option<f64>,
    pub moving_s: Option<f64>,
    pub gain_m: Option<f64>,
    pub loss_m: Option<f64>,
    pub min_ele_m: Option<f64>,
    pub max_ele_m: Option<f64>,
    pub start_time_ms: Option<i64>,
    pub points: usize,
}

#[derive(Debug, Serialize)]
pub struct GpxFile {
    pub name: String,
    pub tracks: Vec<Track>,
    pub routes: Vec<Route>,
    pub waypoints: Vec<Waypoint>,
    pub stats: Stats,
    /// `[distance_m, elevation_m, lat, lon]` for every point with an elevation.
    pub profile: Vec<[f64; 4]>,
}

/// Parses GPX text. `name` is the fallback name (usually the file name).
pub fn parse(text: &str, name: &str) -> Result<GpxFile, String> {
    // Some exporters put a BOM or blank lines before the XML declaration.
    let text = text.trim_start_matches('\u{feff}').trim_start();
    let doc = roxmltree::Document::parse(text).map_err(|e| format!("Not valid XML: {e}"))?;
    let root = doc.root_element();
    if root.tag_name().name() != "gpx" {
        return Err("Not a GPX file (the root element isn't <gpx>).".into());
    }

    let meta_name = root
        .children()
        .find(|n| n.has_tag_name("metadata"))
        .and_then(|m| child_text(m, "name"))
        .or_else(|| child_text(root, "name")); // GPX 1.0 keeps it at the top

    let mut tracks = Vec::new();
    let mut routes = Vec::new();
    let mut waypoints = Vec::new();
    // Point lists that feed the stats, one per segment or route.
    let mut track_lines: Vec<Vec<Point>> = Vec::new();
    let mut route_lines: Vec<Vec<Point>> = Vec::new();

    for node in root.children().filter(|n| n.is_element()) {
        match node.tag_name().name() {
            "trk" => {
                let mut segments = Vec::new();
                for seg in node.children().filter(|n| n.has_tag_name("trkseg")) {
                    let pts: Vec<Point> = seg
                        .children()
                        .filter(|n| n.has_tag_name("trkpt"))
                        .filter_map(read_point)
                        .collect();
                    if !pts.is_empty() {
                        segments.push(pts.iter().map(|p| [p.lat, p.lon]).collect());
                        track_lines.push(pts);
                    }
                }
                tracks.push(Track {
                    name: child_text(node, "name"),
                    segments,
                });
            }
            "rte" => {
                let pts: Vec<Point> = node
                    .children()
                    .filter(|n| n.has_tag_name("rtept"))
                    .filter_map(read_point)
                    .collect();
                routes.push(Route {
                    name: child_text(node, "name"),
                    points: pts.iter().map(|p| [p.lat, p.lon]).collect(),
                });
                if !pts.is_empty() {
                    route_lines.push(pts);
                }
            }
            "wpt" => {
                if let Some(p) = read_point(node) {
                    waypoints.push(Waypoint {
                        lat: p.lat,
                        lon: p.lon,
                        ele: p.ele,
                        name: child_text(node, "name"),
                        desc: child_text(node, "desc"),
                    });
                }
            }
            _ => {}
        }
    }

    if track_lines.is_empty() && route_lines.is_empty() && waypoints.is_empty() {
        return Err("The file has no tracks, routes or waypoints.".into());
    }

    // Stats describe the tracks. A file with only routes uses those instead.
    let lines = if track_lines.is_empty() {
        &route_lines
    } else {
        &track_lines
    };
    let (stats, profile) = compute(lines);

    Ok(GpxFile {
        name: meta_name.unwrap_or_else(|| name.to_string()),
        tracks,
        routes,
        waypoints,
        stats,
        profile,
    })
}

fn child_text(node: roxmltree::Node, tag: &str) -> Option<String> {
    node.children()
        .find(|n| n.has_tag_name(tag))
        .and_then(|n| n.text())
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

fn read_point(node: roxmltree::Node) -> Option<Point> {
    let lat: f64 = node.attribute("lat")?.trim().parse().ok()?;
    let lon: f64 = node.attribute("lon")?.trim().parse().ok()?;
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return None;
    }
    let ele = child_text(node, "ele")
        .and_then(|t| t.parse::<f64>().ok())
        .filter(|e| e.is_finite());
    let time = child_text(node, "time").and_then(|t| parse_time(&t));
    Some(Point {
        lat,
        lon,
        ele,
        time,
    })
}

/// Parses an ISO 8601 time. Times without a zone are read as UTC.
fn parse_time(s: &str) -> Option<i64> {
    if let Ok(t) = DateTime::parse_from_rfc3339(s) {
        return Some(t.timestamp_millis());
    }
    NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
        .ok()
        .map(|t| t.and_utc().timestamp_millis())
}

/// Great-circle distance in metres.
pub fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = p2 - p1;
    let dl = (lon2 - lon1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_M * a.sqrt().asin()
}

fn compute(lines: &[Vec<Point>]) -> (Stats, Vec<[f64; 4]>) {
    let mut stats = Stats::default();
    let mut profile = Vec::new();
    let mut moving_ms: i64 = 0;
    let mut have_times = false;
    let (mut first_time, mut last_time) = (None::<i64>, None::<i64>);
    let (mut gain, mut loss) = (0.0, 0.0);
    let mut have_ele = false;

    for line in lines {
        // The reference elevation for the threshold restarts in each segment,
        // so a gap between segments never counts as climbing.
        let mut ele_ref: Option<f64> = None;
        for (i, p) in line.iter().enumerate() {
            stats.points += 1;
            if i > 0 {
                let prev = line[i - 1];
                let d = haversine_m(prev.lat, prev.lon, p.lat, p.lon);
                stats.distance_m += d;
                if let (Some(t0), Some(t1)) = (prev.time, p.time) {
                    let dt = t1 - t0;
                    if dt > 0 && d / (dt as f64 / 1000.0) >= MOVING_SPEED_MPS {
                        moving_ms += dt;
                    }
                }
            }
            if let Some(t) = p.time {
                have_times = true;
                first_time = Some(first_time.map_or(t, |f: i64| f.min(t)));
                last_time = Some(last_time.map_or(t, |l: i64| l.max(t)));
            }
            if let Some(e) = p.ele {
                have_ele = true;
                stats.min_ele_m = Some(stats.min_ele_m.map_or(e, |m: f64| m.min(e)));
                stats.max_ele_m = Some(stats.max_ele_m.map_or(e, |m: f64| m.max(e)));
                match ele_ref {
                    None => ele_ref = Some(e),
                    Some(r) if e - r >= ELEVATION_THRESHOLD_M => {
                        gain += e - r;
                        ele_ref = Some(e);
                    }
                    Some(r) if r - e >= ELEVATION_THRESHOLD_M => {
                        loss += r - e;
                        ele_ref = Some(e);
                    }
                    _ => {}
                }
                profile.push([stats.distance_m, e, p.lat, p.lon]);
            }
        }
    }

    if have_times {
        stats.start_time_ms = first_time;
        stats.duration_s = Some((last_time.unwrap() - first_time.unwrap()) as f64 / 1000.0);
        stats.moving_s = Some(moving_ms as f64 / 1000.0);
    }
    if have_ele {
        stats.gain_m = Some(gain);
        stats.loss_m = Some(loss);
    }
    (stats, profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gpx(body: &str) -> String {
        format!(
            r#"<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">{body}</gpx>"#
        )
    }

    #[test]
    fn one_degree_of_latitude_is_about_111_km() {
        let d = haversine_m(0.0, 0.0, 1.0, 0.0);
        assert!((d - 111_195.0).abs() < 5.0, "got {d}");
    }

    #[test]
    fn reads_track_distance_time_and_moving_time() {
        // Three points 0.001° of latitude apart (~111 m), then a 10-minute stop.
        let text = gpx(r#"<trk><name>Walk</name><trkseg>
            <trkpt lat="0" lon="0"><time>2026-01-01T10:00:00Z</time></trkpt>
            <trkpt lat="0.001" lon="0"><time>2026-01-01T10:01:00Z</time></trkpt>
            <trkpt lat="0.002" lon="0"><time>2026-01-01T10:02:00Z</time></trkpt>
            <trkpt lat="0.002" lon="0"><time>2026-01-01T10:12:00Z</time></trkpt>
        </trkseg></trk>"#);
        let f = parse(&text, "walk.gpx").unwrap();
        assert_eq!(f.tracks.len(), 1);
        assert_eq!(f.tracks[0].name.as_deref(), Some("Walk"));
        assert_eq!(f.stats.points, 4);
        assert!((f.stats.distance_m - 222.4).abs() < 1.0);
        assert_eq!(f.stats.duration_s, Some(720.0));
        assert_eq!(f.stats.moving_s, Some(120.0));
        assert!(f.stats.gain_m.is_none(), "no elevation data, so no gain");
    }

    #[test]
    fn elevation_threshold_ignores_small_noise() {
        // Noise of ±2 m around 100 m, then a real 20 m climb and 10 m drop.
        let eles = [100.0, 102.0, 99.0, 101.0, 110.0, 120.0, 115.0, 110.0];
        let pts: String = eles
            .iter()
            .enumerate()
            .map(|(i, e)| {
                format!(
                    r#"<trkpt lat="{}" lon="0"><ele>{e}</ele></trkpt>"#,
                    i as f64 * 0.001
                )
            })
            .collect();
        let f = parse(&gpx(&format!("<trk><trkseg>{pts}</trkseg></trk>")), "x").unwrap();
        assert_eq!(f.stats.gain_m, Some(20.0));
        assert_eq!(f.stats.loss_m, Some(10.0));
        assert_eq!(f.stats.min_ele_m, Some(99.0));
        assert_eq!(f.stats.max_ele_m, Some(120.0));
        assert_eq!(f.profile.len(), eles.len());
    }

    #[test]
    fn gap_between_segments_adds_no_distance() {
        let text = gpx(r#"<trk>
            <trkseg><trkpt lat="0" lon="0"/><trkpt lat="0.001" lon="0"/></trkseg>
            <trkseg><trkpt lat="10" lon="10"/><trkpt lat="10.001" lon="10"/></trkseg>
        </trk>"#);
        let f = parse(&text, "x").unwrap();
        assert_eq!(f.tracks[0].segments.len(), 2);
        assert!((f.stats.distance_m - 222.4).abs() < 1.0);
    }

    #[test]
    fn route_only_file_uses_route_for_stats() {
        let text = gpx(
            r#"<rte><name>Plan</name><rtept lat="0" lon="0"/><rtept lat="0.001" lon="0"/></rte>"#,
        );
        let f = parse(&text, "x").unwrap();
        assert_eq!(f.routes.len(), 1);
        assert!(f.stats.distance_m > 100.0);
    }

    #[test]
    fn reads_waypoints_and_metadata_name() {
        let text = gpx(r#"<metadata><name>Trip</name></metadata>
            <wpt lat="51.5" lon="-0.1"><name>Start</name><desc>Car park</desc></wpt>"#);
        let f = parse(&text, "fallback.gpx").unwrap();
        assert_eq!(f.name, "Trip");
        assert_eq!(f.waypoints[0].name.as_deref(), Some("Start"));
        assert_eq!(f.waypoints[0].desc.as_deref(), Some("Car park"));
    }

    #[test]
    fn gpx_1_0_without_namespace_and_with_bom() {
        let text = "\u{feff}\n<gpx version=\"1.0\"><name>Old</name><trk><trkseg>\
            <trkpt lat=\"1\" lon=\"1\"><time>2026-01-01T10:00:00</time></trkpt>\
            <trkpt lat=\"1.001\" lon=\"1\"><time>2026-01-01T10:01:00.500</time></trkpt>\
            </trkseg></trk></gpx>";
        let f = parse(text, "x").unwrap();
        assert_eq!(f.name, "Old");
        assert_eq!(f.stats.duration_s, Some(60.5));
    }

    #[test]
    fn skips_points_with_bad_coordinates() {
        let text = gpx(
            r#"<trk><trkseg><trkpt lat="abc" lon="0"/><trkpt lat="95" lon="0"/><trkpt lat="1" lon="1"/></trkseg></trk>"#,
        );
        let f = parse(&text, "x").unwrap();
        assert_eq!(f.stats.points, 1);
    }

    #[test]
    fn rejects_non_gpx_and_empty_files() {
        assert!(parse("not xml", "x").unwrap_err().contains("Not valid XML"));
        assert!(parse("<kml/>", "x").unwrap_err().contains("Not a GPX"));
        assert!(parse(&gpx(""), "x").unwrap_err().contains("no tracks"));
    }
}
