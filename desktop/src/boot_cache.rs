//! Schema-agnostic first-paint boot snapshot cache (`data/desktop_boot_cache/`).
//!
//! Caches exact JSON responses produced by the Python backend for the 4 core read-only
//! first-paint endpoints (`/api/bootstrap`, `/api/games`, `/api/sessions?limit=1000`,
//! `/api/heatmap?year=YYYY`). During cold start while Python is still booting (~1-3s),
//! Rust serves these snapshots in <1ms so the full dashboard & library render almost
//! instantaneously; once Python is ready, all live requests hit Python directly and refresh
//! the snapshots in the background — zero SQLite schema coupling with upstream `app/db.py`.

use std::fs;
use std::path::{Path, PathBuf};

const MAX_SNAPSHOT_BYTES: usize = 16 * 1024 * 1024;

/// Maps a request target (path + optional query) to a safe snapshot filename if it is one of
/// the first-paint read-only boot endpoints.
pub fn snapshot_key_for_target(path: &str, query: Option<&str>) -> Option<String> {
    match (path, query) {
        ("/api/bootstrap", None | Some("")) => Some("bootstrap.json".to_string()),
        ("/api/games", None | Some("")) => Some("games.json".to_string()),
        ("/api/sessions", Some("limit=1000")) => Some("sessions_1000.json".to_string()),
        ("/api/heatmap", Some(q)) => {
            let year = q.strip_prefix("year=")?;
            if year.len() == 4 && year.bytes().all(|b| b.is_ascii_digit()) {
                Some(format!("heatmap_{year}.json"))
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn cache_dir(app_root: &Path) -> PathBuf {
    app_root.join("data").join("desktop_boot_cache")
}

/// Loads a cached boot JSON snapshot if present and structurally valid JSON.
pub fn read_snapshot(app_root: &Path, key: &str) -> Option<Vec<u8>> {
    let path = cache_dir(app_root).join(key);
    let data = fs::read(&path).ok()?;
    if data.is_empty() || data.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let first = data.iter().copied().find(|b| !b.is_ascii_whitespace())?;
    if first != b'{' && first != b'[' {
        return None;
    }
    Some(data)
}

/// Atomically persists a JSON response body as the latest boot snapshot.
pub fn write_snapshot(app_root: &Path, key: &str, body: &[u8]) {
    if body.is_empty() || body.len() > MAX_SNAPSHOT_BYTES {
        return;
    }
    let Some(first) = body.iter().copied().find(|b| !b.is_ascii_whitespace()) else {
        return;
    };
    if first != b'{' && first != b'[' {
        return;
    }
    let dir = cache_dir(app_root);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let dst = dir.join(key);
    let tmp = dir.join(format!("{key}.tmp"));
    if fs::write(&tmp, body).is_ok() {
        let _ = fs::rename(&tmp, &dst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gc_boot_cache_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn maps_only_safe_first_paint_routes() {
        assert_eq!(
            snapshot_key_for_target("/api/bootstrap", None).as_deref(),
            Some("bootstrap.json")
        );
        assert_eq!(
            snapshot_key_for_target("/api/games", None).as_deref(),
            Some("games.json")
        );
        assert_eq!(
            snapshot_key_for_target("/api/sessions", Some("limit=1000")).as_deref(),
            Some("sessions_1000.json")
        );
        assert_eq!(
            snapshot_key_for_target("/api/heatmap", Some("year=2026")).as_deref(),
            Some("heatmap_2026.json")
        );
        assert_eq!(snapshot_key_for_target("/api/heatmap", Some("year=../x")), None);
        assert_eq!(snapshot_key_for_target("/api/games", Some("search=zelda")), None);
        assert_eq!(snapshot_key_for_target("/api/settings", None), None);
    }

    #[test]
    fn saves_and_reloads_valid_json_snapshots_only() {
        let root = temp_root("rw");
        assert!(read_snapshot(&root, "games.json").is_none());

        // Rejects non-JSON (e.g. gzipped binary or HTML error)
        write_snapshot(&root, "games.json", b"\x1f\x8bnot-json");
        assert!(read_snapshot(&root, "games.json").is_none());

        // Accepts JSON array / object
        write_snapshot(&root, "games.json", br#"[{"id":1,"name":"Zelda"}]"#);
        let got = read_snapshot(&root, "games.json").unwrap();
        assert_eq!(got, br#"[{"id":1,"name":"Zelda"}]"#);

        let _ = fs::remove_dir_all(&root);
    }
}
