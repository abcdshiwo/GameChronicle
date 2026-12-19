use std::env;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;

pub const DEFAULT_PORT: u16 = 18765;
pub const HOST: &str = "127.0.0.1";

/// Locates the GameChronicle application root directory containing `main.py`.
///
/// Search order:
/// 1. Same directory as the running executable (portable distribution layout)
/// 2. Up to 4 ancestor directories (supports `cargo run` from `desktop/target/release`)
/// 3. Current working directory and its parent
pub fn resolve_app_root(exe_path: Option<&Path>, cwd: Option<&Path>) -> Option<PathBuf> {
    if let Some(exe) = exe_path {
        if let Some(dir) = exe.parent() {
            for ancestor in dir.ancestors().take(5) {
                if ancestor.join("main.py").is_file() {
                    return Some(ancestor.to_path_buf());
                }
            }
        }
    }
    if let Some(cur) = cwd {
        for ancestor in cur.ancestors().take(3) {
            if ancestor.join("main.py").is_file() {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    None
}

/// Resolves the Python executable to launch `main.py`.
///
/// Priority:
/// 1. `<app_root>/runtime/python/python.exe` (bundled portable CPython 3.12)
/// 2. `<app_root>/.venv/Scripts/python.exe` (local dev virtualenv)
/// 3. System `python.exe` on `PATH`
pub fn resolve_python_exe(app_root: &Path) -> Option<PathBuf> {
    let bundled = app_root.join("runtime").join("python").join("python.exe");
    if bundled.is_file() {
        return Some(bundled);
    }
    let venv_py = app_root.join(".venv").join("Scripts").join("python.exe");
    if venv_py.is_file() {
        return Some(venv_py);
    }
    find_on_path("python.exe")
}

fn find_on_path(binary: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let cand = dir.join(binary);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

/// Environment variables removed before spawning bundled Python so host installations
/// never pollute imports or stdlib resolution.
pub const STRIPPED_PYTHON_ENV_KEYS: &[&str] = &[
    "PYTHONHOME",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "PYTHONUSERBASE",
    "VIRTUAL_ENV",
];

/// Builds a sanitized environment map for launching the bundled Python backend.
pub fn build_python_env(
    base_env: impl IntoIterator<Item = (String, String)>,
    port: u16,
    python_exe: &Path,
) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = base_env
        .into_iter()
        .filter(|(k, _)| {
            !STRIPPED_PYTHON_ENV_KEYS
                .iter()
                .any(|bad| bad.eq_ignore_ascii_case(k))
        })
        .collect();

    // Ensure bundled python directory & Scripts are prepended to PATH so DLLs/ffmpeg/subprocesses resolve cleanly
    if let Some(py_dir) = python_exe.parent() {
        let scripts_dir = py_dir.join("Scripts");
        let prefix = if scripts_dir.is_dir() {
            format!("{};{}", py_dir.display(), scripts_dir.display())
        } else {
            py_dir.display().to_string()
        };
        if let Some((_, existing_path)) = pairs
            .iter_mut()
            .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        {
            *existing_path = format!("{prefix};{existing_path}");
        } else {
            pairs.push(("PATH".to_string(), prefix));
        }
    }

    upsert_env(&mut pairs, "PYTHONUTF8", "1");
    upsert_env(&mut pairs, "PYTHONIOENCODING", "utf-8");
    upsert_env(&mut pairs, "GC_PORT", &port.to_string());
    pairs
}

fn upsert_env(pairs: &mut Vec<(String, String)>, key: &str, value: &str) {
    if let Some((_, v)) = pairs.iter_mut().find(|(k, _)| k.eq_ignore_ascii_case(key)) {
        *v = value.to_string();
    } else {
        pairs.push((key.to_string(), value.to_string()));
    }
}

/// Result of allocating the front-facing Rust proxy port and internal Python backend port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PortAllocation {
    pub front_port: u16,
    pub backend_port: u16,
    pub attach_existing: bool,
}

fn pick_free_port(preferred: u16, avoid: Option<u16>) -> u16 {
    if Some(preferred) != avoid && TcpListener::bind((HOST, preferred)).is_ok() {
        return preferred;
    }
    for _ in 0..8 {
        if let Ok(listener) = TcpListener::bind((HOST, 0)) {
            if let Ok(addr) = listener.local_addr() {
                if Some(addr.port()) != avoid {
                    return addr.port();
                }
            }
        }
    }
    preferred
}

/// Allocates a clean `(front_port, backend_port)` pair for the Rust proxy + Python backend.
pub fn allocate_port_pair(preferred_front: u16) -> PortAllocation {
    if TcpListener::bind((HOST, preferred_front)).is_ok() {
        let backend_port = pick_free_port(preferred_front.saturating_add(1), Some(preferred_front));
        return PortAllocation {
            front_port: preferred_front,
            backend_port,
            attach_existing: false,
        };
    }
    if probe_gamechronicle_status(preferred_front, Duration::from_millis(450)).is_some() {
        let front_port = pick_free_port(preferred_front.saturating_add(1), Some(preferred_front));
        return PortAllocation {
            front_port,
            backend_port: preferred_front,
            attach_existing: true,
        };
    }
    let front_port = pick_free_port(preferred_front.saturating_add(1), None);
    let backend_port = pick_free_port(front_port.saturating_add(1), Some(front_port));
    PortAllocation {
        front_port,
        backend_port,
        attach_existing: false,
    }
}

/// Generates a per-session secret token used to authenticate `/__gc_desktop/*` requests.
pub fn generate_desktop_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let s1 = RandomState::new();
    let mut h1 = s1.build_hasher();
    h1.write_u128(now);
    h1.write_u32(pid);
    let s2 = RandomState::new();
    let mut h2 = s2.build_hasher();
    h2.write_u64(h1.finish());
    h2.write_u32(pid ^ 0xA5A5_5A5A);
    format!("{:016x}{:016x}", h1.finish(), h2.finish())
}

/// Result of checking which port the backend should bind or attach to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortPlan {
    /// Start our own backend on this free local port.
    StartOn(u16),
    /// An existing GameChronicle backend is already responding on this port.
    AttachExisting(u16),
}

/// Checks whether a local HTTP server responds with HTTP 200 on `/api/status`
/// and looks like GameChronicle JSON.
pub fn probe_gamechronicle_status(port: u16, timeout: Duration) -> Option<serde_json::Value> {
    let addr: SocketAddr = format!("{HOST}:{port}").parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req = format!(
        "GET /api/status HTTP/1.1\r\nHost: {HOST}:{port}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(2048);
    let _ = stream.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    let first_line = text.lines().next()?;
    if !first_line.contains(" 200 ") {
        return None;
    }
    let body = text.split("\r\n\r\n").nth(1)?;
    serde_json::from_str::<serde_json::Value>(body.trim()).ok()
}

/// Chooses the best local port:
/// 1. If `preferred` is free -> `StartOn(preferred)`
/// 2. If `preferred` is already serving GameChronicle `/api/status` -> `AttachExisting(preferred)`
/// 3. Otherwise allocate an available ephemeral port on `127.0.0.1` -> `StartOn(ephemeral)`
pub fn select_backend_port(preferred: u16) -> PortPlan {
    if TcpListener::bind((HOST, preferred)).is_ok() {
        return PortPlan::StartOn(preferred);
    }
    if probe_gamechronicle_status(preferred, Duration::from_millis(450)).is_some() {
        return PortPlan::AttachExisting(preferred);
    }
    if let Ok(listener) = TcpListener::bind((HOST, 0)) {
        if let Ok(addr) = listener.local_addr() {
            return PortPlan::StartOn(addr.port());
        }
    }
    PortPlan::StartOn(preferred)
}

/// Returns true if `url_str` belongs to our local GameChronicle backend origin
/// (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
pub fn is_local_backend_url(url_str: &str, port: u16) -> bool {
    let Ok(parsed) = Url::parse(url_str) else {
        return false;
    };
    if parsed.scheme() != "http" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host_ok = host.eq_ignore_ascii_case("127.0.0.1") || host.eq_ignore_ascii_case("localhost");
    host_ok && parsed.port_or_known_default() == Some(port)
}

/// Returns true if a URL should be handed off to the system default browser
/// (external HTTP/HTTPS links such as Steam/PSN/Xbox/Nintendo OAuth or GitHub).
pub fn should_open_externally(url_str: &str, port: u16) -> bool {
    let Ok(parsed) = Url::parse(url_str) else {
        return false;
    };
    match parsed.scheme() {
        "http" | "https" => {
            if parsed
                .host_str()
                .map(|h| h.eq_ignore_ascii_case("tauri.localhost"))
                .unwrap_or(false)
            {
                return false;
            }
            !is_local_backend_url(url_str, port)
        }
        "mailto" => true,
        _ => false,
    }
}

/// Returns the last `max_lines` lines of `<app_root>/data/gamechronicle.log` for error display.
pub fn read_log_tail(app_root: &Path, max_lines: usize) -> String {
    let log_path = app_root.join("data").join("gamechronicle.log");
    let Ok(content) = std::fs::read_to_string(&log_path) else {
        return String::new();
    };
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("gc_desktop_test_{name}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_portable_root_from_exe_dir() {
        let root = make_temp_dir("portable");
        fs::write(root.join("main.py"), "# stub").unwrap();
        let exe = root.join("GameChronicle.exe");
        let found = resolve_app_root(Some(&exe), None);
        assert_eq!(found.as_deref(), Some(root.as_path()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_dev_root_from_target_release_exe() {
        let root = make_temp_dir("dev");
        fs::write(root.join("main.py"), "# stub").unwrap();
        let exe = root
            .join("desktop")
            .join("target")
            .join("release")
            .join("GameChronicle.exe");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        let found = resolve_app_root(Some(&exe), None);
        assert_eq!(found.as_deref(), Some(root.as_path()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prefers_bundled_runtime_python_over_venv() {
        let root = make_temp_dir("pyprio");
        let bundled = root.join("runtime").join("python").join("python.exe");
        let venv = root.join(".venv").join("Scripts").join("python.exe");
        fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        fs::create_dir_all(venv.parent().unwrap()).unwrap();
        fs::write(&bundled, b"").unwrap();
        fs::write(&venv, b"").unwrap();

        assert_eq!(resolve_python_exe(&root), Some(bundled));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitizes_python_env_and_sets_port() {
        let env_in = vec![
            ("PYTHONHOME".to_string(), "C:\\BadPython".to_string()),
            ("PYTHONPATH".to_string(), "C:\\Other".to_string()),
            ("VIRTUAL_ENV".to_string(), "C:\\OldVenv".to_string()),
            ("PATH".to_string(), "C:\\Windows\\System32".to_string()),
        ];
        let py = Path::new("D:\\GameChronicle\\runtime\\python\\python.exe");
        let out = build_python_env(env_in, 19999, py);
        assert!(!out.iter().any(|(k, _)| k.eq_ignore_ascii_case("PYTHONHOME")));
        assert!(!out.iter().any(|(k, _)| k.eq_ignore_ascii_case("PYTHONPATH")));
        assert!(!out.iter().any(|(k, _)| k.eq_ignore_ascii_case("VIRTUAL_ENV")));
        assert!(out
            .iter()
            .any(|(k, v)| k == "GC_PORT" && v == "19999"));
        assert!(out
            .iter()
            .any(|(k, v)| k == "PYTHONUTF8" && v == "1"));
        let path_val = &out.iter().find(|(k, _)| k == "PATH").unwrap().1;
        assert!(path_val.starts_with("D:\\GameChronicle\\runtime\\python;"));
    }

    #[test]
    fn classifies_local_and_external_urls_correctly() {
        assert!(is_local_backend_url("http://127.0.0.1:18765/", 18765));
        assert!(is_local_backend_url(
            "http://127.0.0.1:18765/api/media/export/42",
            18765
        ));
        assert!(is_local_backend_url("http://localhost:18765/#settings-update", 18765));
        assert!(!is_local_backend_url("http://127.0.0.1:9999/", 18765));
        assert!(!is_local_backend_url("https://github.com/ZeldaBreath/GameChronicle", 18765));

        assert!(!should_open_externally("http://127.0.0.1:18765/", 18765));
        assert!(!should_open_externally("http://tauri.localhost/index.html", 18765));
        assert!(!should_open_externally("tauri://localhost/index.html", 18765));
        assert!(!should_open_externally("about:blank", 18765));
        assert!(!should_open_externally("blob:http://127.0.0.1:18765/123", 18765));
        assert!(should_open_externally("https://steamcommunity.com/dev/apikey", 18765));
        assert!(should_open_externally("https://store.playstation.com/", 18765));
        assert!(should_open_externally("http://127.0.0.1:8080/other-app", 18765));
    }

    #[test]
    fn selects_fallback_port_when_preferred_is_non_gc_listener() {
        let busy = TcpListener::bind((HOST, 0)).unwrap();
        let busy_port = busy.local_addr().unwrap().port();
        match select_backend_port(busy_port) {
            PortPlan::StartOn(p) => assert_ne!(p, busy_port),
            PortPlan::AttachExisting(_) => panic!("non-GC listener should not attach"),
        }
    }
}
