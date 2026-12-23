//! Serves OpenStreetMap tiles to the map through the `tiles://` protocol.
//! Tiles come from the local cache in the data folder when possible, and are
//! downloaded from tile.openstreetmap.org (and cached) only when needed.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::{Duration, SystemTime};

use tauri::http::{header, Response, StatusCode};

const TILE_URL: &str = "https://tile.openstreetmap.org";
/// Highest zoom level tile.openstreetmap.org serves.
pub const MAX_ZOOM: u32 = 19;
/// Cached tiles older than this are downloaded again when online.
/// Older tiles are still shown when offline.
const REFRESH_AFTER: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const MAX_TILE_BYTES: u64 = 2 * 1024 * 1024;

pub struct TileCache {
    /// `None` when the data folder can't be written to; tiles are then not cached.
    dir: Option<PathBuf>,
    agent: ureq::Agent,
    user_agent: String,
    from_cache: AtomicU64,
    downloaded: AtomicU64,
    failed: AtomicU64,
    /// Failures since the last tile that worked. Only the first of a run is logged.
    failing: AtomicU64,
    unsaved: AtomicU64,
}

/// A tile address taken from a request path such as `/12/2047/1362.png`.
#[derive(Debug, PartialEq)]
pub struct TileId {
    pub z: u32,
    pub x: u32,
    pub y: u32,
}

impl TileId {
    pub fn from_path(path: &str) -> Option<Self> {
        let mut parts = path.trim_start_matches('/').split('/');
        let z: u32 = parts.next()?.parse().ok()?;
        let x: u32 = parts.next()?.parse().ok()?;
        let y: u32 = parts.next()?.strip_suffix(".png")?.parse().ok()?;
        if parts.next().is_some() || z > MAX_ZOOM {
            return None;
        }
        let n = 1u32 << z;
        (x < n && y < n).then_some(Self { z, x, y })
    }

    fn cache_path(&self, dir: &Path) -> PathBuf {
        dir.join(self.z.to_string())
            .join(self.x.to_string())
            .join(format!("{}.png", self.y))
    }
}

impl TileCache {
    pub fn new(dir: Option<PathBuf>, version: &str) -> Self {
        Self {
            dir,
            agent: crate::net::agent(Duration::from_secs(15), true),
            // The OSM tile policy requires an identifying User-Agent.
            user_agent: format!("GPX-Z/{version} (desktop GPX viewer)"),
            from_cache: AtomicU64::new(0),
            downloaded: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            failing: AtomicU64::new(0),
            unsaved: AtomicU64::new(0),
        }
    }

    /// Answers one tile request. Runs on a worker thread; it may block on the network.
    pub fn respond(&self, path: &str) -> Response<Vec<u8>> {
        let Some(tile) = TileId::from_path(path) else {
            return empty(StatusCode::NOT_FOUND);
        };
        let cached = self.dir.as_ref().map(|d| tile.cache_path(d));

        if let Some(p) = &cached {
            if is_fresh(p) {
                if let Ok(bytes) = fs::read(p) {
                    self.from_cache.fetch_add(1, Relaxed);
                    return png(bytes);
                }
            }
        }

        match self.download(&tile) {
            Ok(bytes) => {
                self.downloaded.fetch_add(1, Relaxed);
                let failures = self.failing.swap(0, Relaxed);
                if failures > 0 {
                    log::info!("Map tiles download again after {failures} failures");
                }
                if let Some(p) = &cached {
                    // A failed cache write is not an error for the map.
                    if let Err(e) = write_atomic(p, &bytes) {
                        if self.unsaved.fetch_add(1, Relaxed) == 0 {
                            log::warn!("Couldn't keep a map tile in the cache: {e}");
                        }
                    }
                }
                png(bytes)
            }
            // Offline or the server failed: an old cached copy is better than nothing.
            Err(e) => {
                self.failed.fetch_add(1, Relaxed);
                if self.failing.fetch_add(1, Relaxed) == 0 {
                    log::warn!("tile.openstreetmap.org: map tile not downloaded: {e}");
                }
                match cached.and_then(|p| fs::read(p).ok()) {
                    Some(bytes) => png(bytes),
                    None => empty(StatusCode::SERVICE_UNAVAILABLE),
                }
            }
        }
    }

    /// One line for the whole session, because a line for each tile would flood the log.
    pub fn log_totals(&self) {
        log::info!(
            "Map tiles: {} from the cache, {} downloaded, {} failed, {} not saved",
            self.from_cache.load(Relaxed),
            self.downloaded.load(Relaxed),
            self.failed.load(Relaxed),
            self.unsaved.load(Relaxed)
        );
    }

    fn download(&self, t: &TileId) -> Result<Vec<u8>, ureq::Error> {
        let url = format!("{TILE_URL}/{}/{}/{}.png", t.z, t.x, t.y);
        let mut resp = self
            .agent
            .get(&url)
            .header("User-Agent", &self.user_agent)
            .call()?;
        resp.body_mut()
            .with_config()
            .limit(MAX_TILE_BYTES)
            .read_to_vec()
    }
}

fn is_fresh(p: &Path) -> bool {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age < REFRESH_AFTER)
}

/// Writes to a temporary file first, so a crash never leaves half a tile.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().expect("tile path has a parent");
    fs::create_dir_all(parent)?;
    let tmp = path.with_extension(format!("tmp{}", std::process::id()));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

fn png(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/png")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap()
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_tile_paths() {
        assert_eq!(
            TileId::from_path("/12/2047/1362.png"),
            Some(TileId {
                z: 12,
                x: 2047,
                y: 1362
            })
        );
        assert_eq!(
            TileId::from_path("0/0/0.png"),
            Some(TileId { z: 0, x: 0, y: 0 })
        );
    }

    #[test]
    fn rejects_bad_tile_paths() {
        for p in [
            "/1/2/0.png",     // x out of range for zoom 1
            "/20/0/0.png",    // above max zoom
            "/1/0/0.jpg",     // wrong extension
            "/1/0/0/1.png",   // too many parts
            "/../etc/passwd", // not numbers
            "/a/b/c.png",
            "",
        ] {
            assert_eq!(TileId::from_path(p), None, "{p}");
        }
    }

    #[test]
    fn serves_fresh_cached_tile_without_network() {
        let dir = tempfile::tempdir().unwrap();
        let tile = TileId { z: 3, x: 1, y: 2 };
        write_atomic(&tile.cache_path(dir.path()), b"PNGDATA").unwrap();
        let cache = TileCache::new(Some(dir.path().to_path_buf()), "test");
        let resp = cache.respond("/3/1/2.png");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.body(), b"PNGDATA");
    }

    #[test]
    fn system_checks_certificates() {
        crate::net::assert_system_checks_certificates(&TileCache::new(None, "test").agent);
    }

    #[test]
    fn invalid_path_is_404() {
        let cache = TileCache::new(None, "test");
        assert_eq!(cache.respond("/x").status(), StatusCode::NOT_FOUND);
    }
}
