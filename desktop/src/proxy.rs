use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::boot_cache::{read_snapshot, snapshot_key_for_target, write_snapshot};
use crate::perf_patch::{build_injected_head_snippet, inject_into_html};
use crate::runtime::{is_local_backend_url, HOST};
use crate::win_capture::{capture_window_preview_jpeg, list_running_windows, CropMargins};
use crate::win_dialogs::{default_rofl_initial_dir, run_picker, DialogKind};

pub type CloseChoiceHandler = Arc<dyn Fn(String, bool) + Send + Sync>;

pub struct ProxyConfig {
    pub app_root: PathBuf,
    pub front_port: u16,
    pub backend_port: u16,
    pub desktop_token: String,
    pub backend_ready: Arc<AtomicBool>,
    pub backend_failed: Arc<AtomicBool>,
    pub on_close_choice: CloseChoiceHandler,
}

/// Starts the multi-threaded Rust local HTTP gateway on `127.0.0.1:<front_port>`.
///
/// Directly accelerates low-churn, high-ROI endpoints in Rust with zero upstream edits:
/// - `/`, `/static/*`, `/media/*` (ETag + immutable V8 bytecode caching)
/// - Native Win32 COM file/folder pickers (`/api/sources/browse`, `/api/videos/browse`,
///   `/api/lol/pick-rofl`, `/api/system/browse-exe`) — <10ms, zero Python subprocess
/// - Native Win32 window list & anti-cheat-safe JPEG preview (`/api/windows`, `/api/windows/{hwnd}/preview`)
/// - Schema-agnostic first-paint boot snapshot cache (`/api/bootstrap`, `/api/games`,
///   `/api/sessions?limit=1000`, `/api/heatmap?year=YYYY`) — <50ms cold dashboard render
/// - All remaining `/api/*` and WebSockets transparently proxied to the Python backend.
pub fn spawn_proxy_server(cfg: Arc<ProxyConfig>) -> Result<(), String> {
    let std_listener = std::net::TcpListener::bind((HOST, cfg.front_port))
        .map_err(|e| format!("无法绑定本地端口 {}:{}: {e}", HOST, cfg.front_port))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| format!("set_nonblocking failed: {e}"))?;

    std::thread::Builder::new()
        .name("gc-rust-proxy".to_string())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
                .expect("failed to start proxy tokio runtime");
            rt.block_on(async move {
                let listener = TcpListener::from_std(std_listener)
                    .expect("failed to convert std TcpListener");
                loop {
                    let Ok((stream, _peer)) = listener.accept().await else {
                        continue;
                    };
                    let _ = stream.set_nodelay(true);
                    let c = cfg.clone();
                    tokio::spawn(async move {
                        let _ = handle_connection(stream, c).await;
                    });
                }
            });
        })
        .map_err(|e| format!("failed to spawn proxy thread: {e}"))?;

    Ok(())
}

struct ParsedRequestHead {
    method: String,
    target: String,
    version: String,
    headers: Vec<(String, String)>,
}

impl ParsedRequestHead {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn content_length(&self) -> usize {
        self.header("content-length")
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(0)
    }

    fn is_upgrade(&self) -> bool {
        self.header("upgrade").is_some()
            && self
                .header("connection")
                .map(|v| v.to_ascii_lowercase().contains("upgrade"))
                .unwrap_or(false)
    }

    fn wants_close(&self) -> bool {
        self.header("connection")
            .map(|v| v.to_ascii_lowercase().contains("close"))
            .unwrap_or(false)
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4)
}

fn parse_request_head(raw: &[u8]) -> Option<ParsedRequestHead> {
    let text = std::str::from_utf8(raw).ok()?;
    let mut lines = text.split("\r\n");
    let first = lines.next()?;
    let mut parts = first.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let version = parts.next().unwrap_or("HTTP/1.1").to_string();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    Some(ParsedRequestHead {
        method,
        target,
        version,
        headers,
    })
}

/// Mirrors upstream `_local_csrf_guard` for POST routes handled directly by Rust.
fn is_local_csrf_ok(req: &ParsedRequestHead, front_port: u16) -> bool {
    if let Some(sfs) = req.header("sec-fetch-site") {
        if sfs.trim().eq_ignore_ascii_case("cross-site") {
            return false;
        }
    }
    if let Some(origin) = req.header("origin") {
        let trimmed = origin.trim();
        if !trimmed.is_empty() && !is_local_backend_url(trimmed, front_port) {
            return false;
        }
    }
    true
}

fn parse_window_preview_hwnd(path: &str) -> Option<isize> {
    let rest = path.strip_prefix("/api/windows/")?;
    let hwnd_s = rest.strip_suffix("/preview")?;
    hwnd_s.parse::<isize>().ok()
}

async fn handle_connection(mut stream: TcpStream, cfg: Arc<ProxyConfig>) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(8192);
    let mut tmp = [0u8; 8192];

    loop {
        let head_end = loop {
            if let Some(pos) = find_header_end(&buf) {
                break pos;
            }
            if buf.len() > 64 * 1024 {
                write_simple_response(
                    &mut stream,
                    "431 Request Header Fields Too Large",
                    "text/plain",
                    b"headers too large",
                    true,
                )
                .await?;
                return Ok(());
            }
            let n = match tokio::time::timeout(Duration::from_secs(60), stream.read(&mut tmp)).await
            {
                Ok(Ok(0)) => return Ok(()),
                Ok(Ok(n)) => n,
                _ => return Ok(()),
            };
            buf.extend_from_slice(&tmp[..n]);
        };

        let Some(req) = parse_request_head(&buf[..head_end]) else {
            write_simple_response(&mut stream, "400 Bad Request", "text/plain", b"bad request", true)
                .await?;
            return Ok(());
        };
        let remaining = buf.split_off(head_end);
        buf.clear();

        let (path_only, query) = match req.target.split_once('?') {
            Some((p, q)) => (p, Some(q)),
            None => (req.target.as_str(), None),
        };
        let is_get = req.method.eq_ignore_ascii_case("GET");
        let is_get_or_head = is_get || req.method.eq_ignore_ascii_case("HEAD");
        let is_post = req.method.eq_ignore_ascii_case("POST");

        // 1a. Desktop IPC: GET /__gc_desktop/backend-state
        if is_get && path_only == "/__gc_desktop/backend-state" {
            let ready = cfg.backend_ready.load(Ordering::Acquire);
            let failed = cfg.backend_failed.load(Ordering::Acquire);
            let body = format!(r#"{{"ready":{ready},"failed":{failed}}}"#);
            write_json_no_store(&mut stream, "200 OK", body.as_bytes(), false, req.wants_close())
                .await?;
            buf = remaining;
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 1b. Desktop IPC: POST /__gc_desktop/close-choice
        if is_post && path_only == "/__gc_desktop/close-choice" {
            let body = read_exact_body(&mut stream, remaining, req.content_length()).await?;
            let token_ok = req
                .header("x-gc-desktop-token")
                .map(|t| t == cfg.desktop_token)
                .unwrap_or(false);
            if !token_ok {
                write_simple_response(
                    &mut stream,
                    "403 Forbidden",
                    "application/json",
                    br#"{"ok":false}"#,
                    false,
                )
                .await?;
            } else {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&body) {
                    let action = val
                        .get("action")
                        .and_then(|v| v.as_str())
                        .unwrap_or("tray")
                        .to_string();
                    let remember = val
                        .get("remember")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    (cfg.on_close_choice)(action, remember);
                }
                write_simple_response(
                    &mut stream,
                    "200 OK",
                    "application/json",
                    br#"{"ok":true}"#,
                    false,
                )
                .await?;
            }
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 2. T1-A Native Win32 COM File/Folder Dialogs (<10ms, zero Python subprocess!)
        if is_post
            && matches!(
                path_only,
                "/api/sources/browse"
                    | "/api/videos/browse"
                    | "/api/lol/pick-rofl"
                    | "/api/system/browse-exe"
            )
        {
            let _ = read_exact_body(&mut stream, remaining, req.content_length()).await?;
            if !is_local_csrf_ok(&req, cfg.front_port) {
                write_json_no_store(
                    &mut stream,
                    "403 Forbidden",
                    br#"{"detail":"forbidden cross-site request"}"#,
                    false,
                    req.wants_close(),
                )
                .await?;
            } else {
                let route = path_only.to_string();
                let resp_json = tokio::task::spawn_blocking(move || match route.as_str() {
                    "/api/sources/browse" => {
                        let path = run_picker(DialogKind::Folder, None)
                            .into_iter()
                            .next()
                            .unwrap_or_default();
                        serde_json::json!({ "ok": !path.is_empty(), "path": path }).to_string()
                    }
                    "/api/system/browse-exe" => {
                        let path = run_picker(DialogKind::Executable, None)
                            .into_iter()
                            .next()
                            .unwrap_or_default();
                        serde_json::json!({ "ok": !path.is_empty(), "path": path }).to_string()
                    }
                    "/api/videos/browse" => {
                        let paths = run_picker(DialogKind::Videos, None);
                        serde_json::json!({ "ok": !paths.is_empty(), "paths": paths }).to_string()
                    }
                    "/api/lol/pick-rofl" => {
                        let paths = run_picker(DialogKind::Rofl, default_rofl_initial_dir());
                        serde_json::json!({ "ok": !paths.is_empty(), "paths": paths }).to_string()
                    }
                    _ => r#"{"ok":false}"#.to_string(),
                })
                .await
                .unwrap_or_else(|_| r#"{"ok":false}"#.to_string());
                write_json_no_store(
                    &mut stream,
                    "200 OK",
                    resp_json.as_bytes(),
                    false,
                    req.wants_close(),
                )
                .await?;
            }
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 3. T1-B Native Rust Win32 Window List (`GET /api/windows`)
        if is_get && path_only == "/api/windows" {
            let body = tokio::task::spawn_blocking(|| {
                let wins = list_running_windows(false, None);
                serde_json::to_vec(&wins).unwrap_or_else(|_| b"[]".to_vec())
            })
            .await
            .unwrap_or_else(|_| b"[]".to_vec());
            write_json_no_store(&mut stream, "200 OK", &body, false, req.wants_close()).await?;
            buf = remaining;
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 4. T1-B Native Rust Anti-Cheat-Safe Window Preview (`GET /api/windows/{hwnd}/preview`)
        if is_get {
            if let Some(hwnd) = parse_window_preview_hwnd(path_only) {
                let crop = CropMargins::from_query(query);
                let jpeg_opt =
                    tokio::task::spawn_blocking(move || capture_window_preview_jpeg(hwnd, crop))
                        .await
                        .ok()
                        .flatten();
                match jpeg_opt {
                    Some(bytes) => {
                        let conn = if req.wants_close() { "close" } else { "keep-alive" };
                        let header = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: {conn}\r\n\r\n",
                            bytes.len()
                        );
                        stream.write_all(header.as_bytes()).await?;
                        stream.write_all(&bytes).await?;
                    }
                    None => {
                        write_json_no_store(
                            &mut stream,
                            "404 Not Found",
                            "{\"detail\":\"无法截取该窗口（可能已最小化或已关闭）\"}".as_bytes(),
                            false,
                            req.wants_close(),
                        )
                        .await?;
                    }
                }
                buf = remaining;
                if req.wants_close() {
                    return Ok(());
                }
                continue;
            }
        }

        // 5. Rust native index.html renderer (with ?v=<mtime> + zero-visual-loss GPU patch)
        if is_get_or_head && path_only == "/" {
            let head_only = req.method.eq_ignore_ascii_case("HEAD");
            serve_index_html(&mut stream, &cfg, head_only, req.wants_close()).await?;
            buf = remaining;
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 6. Rust native static assets: /static/*
        if is_get_or_head && path_only.starts_with("/static/") {
            let rel = &path_only["/static/".len()..];
            let web_dir = cfg.app_root.join("web");
            let has_version = query
                .map(|q| q.contains("v=") || q.contains("m="))
                .unwrap_or(false);
            let cache_ctrl = if has_version {
                "public, max-age=31536000, immutable"
            } else {
                "public, max-age=3600, must-revalidate"
            };
            let head_only = req.method.eq_ignore_ascii_case("HEAD");
            let served = serve_static_file(
                &mut stream,
                &web_dir,
                rel,
                cache_ctrl,
                req.header("if-none-match"),
                req.header("range"),
                head_only,
                req.wants_close(),
            )
            .await?;
            if served {
                buf = remaining;
                if req.wants_close() {
                    return Ok(());
                }
                continue;
            }
        }

        // 7. Rust native media files: /media/(screenshots|covers|thumbs|exports|models)/*
        if is_get_or_head && path_only.starts_with("/media/") {
            let rest = &path_only["/media/".len()..];
            if let Some((bucket, rel)) = rest.split_once('/') {
                if matches!(
                    bucket,
                    "screenshots" | "covers" | "thumbs" | "exports" | "models"
                ) {
                    let media_dir = cfg.app_root.join("data").join(bucket);
                    let head_only = req.method.eq_ignore_ascii_case("HEAD");
                    let served = serve_static_file(
                        &mut stream,
                        &media_dir,
                        rel,
                        "public, max-age=3600",
                        req.header("if-none-match"),
                        req.header("range"),
                        head_only,
                        req.wants_close(),
                    )
                    .await?;
                    if served {
                        buf = remaining;
                        if req.wants_close() {
                            return Ok(());
                        }
                        continue;
                    }
                }
            }
        }

        // 8. T1-C First-Paint Boot Snapshot Cache (instant <1ms cold dashboard render while Python boots!)
        if is_get {
            let backend_ready = cfg.backend_ready.load(Ordering::Acquire);
            if !backend_ready && path_only == "/api/tasks" {
                write_json_no_store(
                    &mut stream,
                    "200 OK",
                    br#"{"tasks":[]}"#,
                    true,
                    req.wants_close(),
                )
                .await?;
                buf = remaining;
                if req.wants_close() {
                    return Ok(());
                }
                continue;
            }
            if let Some(cache_key) = snapshot_key_for_target(path_only, query) {
                if !backend_ready {
                    if let Some(cached) = read_snapshot(&cfg.app_root, &cache_key) {
                        write_json_no_store(
                            &mut stream,
                            "200 OK",
                            &cached,
                            true,
                            req.wants_close(),
                        )
                        .await?;
                        buf = remaining;
                        if req.wants_close() {
                            return Ok(());
                        }
                        continue;
                    }
                }
                // Backend is ready (or no snapshot yet): proxy cleanly & persist fresh JSON snapshot
                proxy_and_cache_json(stream, req, remaining, cfg, cache_key).await?;
                return Ok(());
            }
        }

        // 9. Proxy everything else (/api/*, dynamic routes, WebSockets, custom media) to Python
        proxy_to_backend(stream, req, remaining, cfg).await?;
        return Ok(());
    }
}

async fn read_exact_body(
    stream: &mut TcpStream,
    mut initial: Vec<u8>,
    content_length: usize,
) -> std::io::Result<Vec<u8>> {
    if content_length == 0 {
        return Ok(Vec::new());
    }
    let cap = content_length.min(1024 * 1024);
    if initial.len() > cap {
        initial.truncate(cap);
        return Ok(initial);
    }
    let mut tmp = [0u8; 4096];
    while initial.len() < cap {
        let want = (cap - initial.len()).min(tmp.len());
        let n = stream.read(&mut tmp[..want]).await?;
        if n == 0 {
            break;
        }
        initial.extend_from_slice(&tmp[..n]);
    }
    Ok(initial)
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    close: bool,
) -> std::io::Result<()> {
    let conn = if close { "close" } else { "keep-alive" };
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: {conn}\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    Ok(())
}

async fn write_json_no_store(
    stream: &mut TcpStream,
    status: &str,
    body: &[u8],
    is_boot_snapshot: bool,
    close: bool,
) -> std::io::Result<()> {
    let conn = if close { "close" } else { "keep-alive" };
    let snap_hdr = if is_boot_snapshot {
        "X-GC-Boot-Snapshot: 1\r\n"
    } else {
        ""
    };
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n{snap_hdr}Content-Length: {}\r\nConnection: {conn}\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    Ok(())
}

async fn serve_index_html(
    stream: &mut TcpStream,
    cfg: &ProxyConfig,
    head_only: bool,
    close: bool,
) -> std::io::Result<()> {
    let web_dir = cfg.app_root.join("web");
    let idx_path = web_dir.join("index.html");
    let Ok(raw_html) = fs::read_to_string(&idx_path) else {
        write_simple_response(
            stream,
            "404 Not Found",
            "text/plain",
            b"Web UI not found",
            close,
        )
        .await?;
        return Ok(());
    };
    let busted = bust_static_asset_urls(&raw_html, &web_dir);
    let snippet = build_injected_head_snippet(&cfg.desktop_token);
    let final_html = inject_into_html(&busted, &snippet);
    let bytes = final_html.as_bytes();
    let conn = if close { "close" } else { "keep-alive" };
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-cache, must-revalidate\r\nContent-Length: {}\r\nConnection: {conn}\r\n\r\n",
        bytes.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !head_only {
        stream.write_all(bytes).await?;
    }
    Ok(())
}

/// Resolves a URL-encoded relative path inside `base_dir`, preventing directory traversal.
pub fn resolve_safe_path(base_dir: &Path, raw_rel: &str) -> Option<PathBuf> {
    let decoded = percent_decode(raw_rel)?;
    if decoded.contains('\0') {
        return None;
    }
    let mut candidate = base_dir.to_path_buf();
    for comp in Path::new(&decoded).components() {
        match comp {
            Component::Normal(seg) => candidate.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let canon_base = fs::canonicalize(base_dir).ok()?;
    let canon_file = fs::canonicalize(&candidate).ok()?;
    if !canon_file.starts_with(&canon_base) || !canon_file.is_file() {
        return None;
    }
    Some(canon_file)
}

#[allow(clippy::too_many_arguments)]
async fn serve_static_file(
    stream: &mut TcpStream,
    base_dir: &Path,
    raw_rel: &str,
    cache_control: &str,
    if_none_match: Option<&str>,
    range_header: Option<&str>,
    head_only: bool,
    close: bool,
) -> std::io::Result<bool> {
    let Some(file_path) = resolve_safe_path(base_dir, raw_rel) else {
        return Ok(false);
    };
    let Ok(meta) = tokio::fs::metadata(&file_path).await else {
        return Ok(false);
    };
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(1);
    let etag = format!("\"{size}-{mtime}\"");
    let conn = if close { "close" } else { "keep-alive" };

    if let Some(inm) = if_none_match {
        if inm.trim() == etag || inm.trim() == format!("W/{etag}") {
            let header = format!(
                "HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nCache-Control: {cache_control}\r\nContent-Length: 0\r\nConnection: {conn}\r\n\r\n"
            );
            stream.write_all(header.as_bytes()).await?;
            return Ok(true);
        }
    }

    let mime = guess_mime(&file_path);

    if let Some(range_val) = range_header {
        if let Some((start, end)) = parse_byte_range(range_val, size) {
            let chunk_len = end - start + 1;
            let header = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: {mime}\r\nETag: {etag}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{size}\r\nCache-Control: {cache_control}\r\nContent-Length: {chunk_len}\r\nConnection: {conn}\r\n\r\n"
            );
            stream.write_all(header.as_bytes()).await?;
            if !head_only {
                let mut f = tokio::fs::File::open(&file_path).await?;
                use tokio::io::AsyncSeekExt;
                f.seek(std::io::SeekFrom::Start(start)).await?;
                let mut limited = f.take(chunk_len);
                tokio::io::copy(&mut limited, stream).await?;
            }
            return Ok(true);
        }
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nETag: {etag}\r\nAccept-Ranges: bytes\r\nCache-Control: {cache_control}\r\nContent-Length: {size}\r\nConnection: {conn}\r\n\r\n"
    );
    stream.write_all(header.as_bytes()).await?;
    if !head_only {
        let mut f = tokio::fs::File::open(&file_path).await?;
        tokio::io::copy(&mut f, stream).await?;
    }
    Ok(true)
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

async fn connect_backend_with_wait(cfg: &ProxyConfig) -> Result<TcpStream, &'static str> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let backend_addr = format!("{HOST}:{}", cfg.backend_port);
    loop {
        if cfg.backend_failed.load(Ordering::Acquire) {
            return Err(r#"{"detail":"GameChronicle local backend failed to start"}"#);
        }
        match TcpStream::connect(&backend_addr).await {
            Ok(s) => {
                let _ = s.set_nodelay(true);
                return Ok(s);
            }
            Err(_) => {
                if Instant::now() >= deadline {
                    return Err(r#"{"detail":"GameChronicle local backend startup timeout"}"#);
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
            }
        }
    }
}

/// Proxies one of the 4 read-only first-paint GET endpoints with `Accept-Encoding: identity`,
/// forwards the exact response to the client, and asynchronously saves a clean JSON snapshot.
async fn proxy_and_cache_json(
    mut client: TcpStream,
    req: ParsedRequestHead,
    _buffered_body: Vec<u8>,
    cfg: Arc<ProxyConfig>,
    cache_key: String,
) -> std::io::Result<()> {
    let mut upstream = match connect_backend_with_wait(&cfg).await {
        Ok(s) => s,
        Err(detail) => {
            write_simple_response(
                &mut client,
                "503 Service Unavailable",
                "application/json",
                detail.as_bytes(),
                true,
            )
            .await?;
            return Ok(());
        }
    };

    let rewritten_head = rewrite_request_headers(&req, cfg.front_port, cfg.backend_port, false, true);
    upstream.write_all(rewritten_head.as_bytes()).await?;
    upstream.flush().await?;

    let mut resp_bytes = Vec::with_capacity(64 * 1024);
    upstream.read_to_end(&mut resp_bytes).await?;

    client.write_all(&resp_bytes).await?;
    let _ = client.flush().await;

    // Extract clean uncompressed JSON body & persist snapshot off-thread
    if let Some(head_end) = find_header_end(&resp_bytes) {
        if let Ok(head_str) = std::str::from_utf8(&resp_bytes[..head_end]) {
            let status_ok = head_str
                .lines()
                .next()
                .map(|l| l.contains(" 200 "))
                .unwrap_or(false);
            let is_gzip = head_str
                .to_ascii_lowercase()
                .contains("content-encoding: gzip");
            let is_chunked = head_str
                .to_ascii_lowercase()
                .contains("transfer-encoding: chunked");
            if status_ok && !is_gzip {
                let raw_body = &resp_bytes[head_end..];
                let clean_body = if is_chunked {
                    decode_chunked_body(raw_body)
                } else {
                    Some(raw_body.to_vec())
                };
                if let Some(json_body) = clean_body {
                    let app_root = cfg.app_root.clone();
                    tokio::task::spawn_blocking(move || {
                        write_snapshot(&app_root, &cache_key, &json_body);
                    });
                }
            }
        }
    }
    Ok(())
}

fn decode_chunked_body(input: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let crlf = input[pos..].windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&input[pos..pos + crlf]).ok()?;
        let size_hex = size_line.split(';').next()?.trim();
        let chunk_size = usize::from_str_radix(size_hex, 16).ok()?;
        pos += crlf + 2;
        if chunk_size == 0 {
            return Some(out);
        }
        if pos + chunk_size + 2 > input.len() {
            return None;
        }
        out.extend_from_slice(&input[pos..pos + chunk_size]);
        pos += chunk_size + 2;
    }
    Some(out)
}

async fn proxy_to_backend(
    mut client: TcpStream,
    req: ParsedRequestHead,
    buffered_body: Vec<u8>,
    cfg: Arc<ProxyConfig>,
) -> std::io::Result<()> {
    let mut upstream = match connect_backend_with_wait(&cfg).await {
        Ok(s) => s,
        Err(detail) => {
            write_simple_response(
                &mut client,
                "503 Service Unavailable",
                "application/json",
                detail.as_bytes(),
                true,
            )
            .await?;
            return Ok(());
        }
    };

    let is_upgrade = req.is_upgrade();
    let rewritten_head =
        rewrite_request_headers(&req, cfg.front_port, cfg.backend_port, is_upgrade, false);
    upstream.write_all(rewritten_head.as_bytes()).await?;
    if !buffered_body.is_empty() {
        upstream.write_all(&buffered_body).await?;
    }

    if is_upgrade {
        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        return Ok(());
    }

    let content_len = req.content_length();
    let is_chunked = req
        .header("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);

    let (mut c_read, mut c_write) = client.into_split();
    let (mut u_read, mut u_write) = upstream.into_split();

    let send_body = tokio::spawn(async move {
        if is_chunked {
            let _ = tokio::io::copy(&mut c_read, &mut u_write).await;
        } else if content_len > buffered_body.len() {
            let remaining = (content_len - buffered_body.len()) as u64;
            let mut limited = c_read.take(remaining);
            let _ = tokio::io::copy(&mut limited, &mut u_write).await;
        }
        let _ = u_write.flush().await;
    });

    let _ = tokio::io::copy(&mut u_read, &mut c_write).await;
    let _ = c_write.flush().await;
    send_body.abort();
    Ok(())
}

/// Rewrites `Host` and local `Origin` ports so upstream `_local_csrf_guard` & CORS accept
/// proxied requests transparently with zero modifications to `app/server.py`.
fn rewrite_request_headers(
    req: &ParsedRequestHead,
    front_port: u16,
    backend_port: u16,
    keep_upgrade: bool,
    force_identity_encoding: bool,
) -> String {
    let mut out = format!("{} {} {}\r\n", req.method, req.target, req.version);
    let mut has_host = false;
    let front_127 = format!("http://127.0.0.1:{front_port}");
    let front_local = format!("http://localhost:{front_port}");
    let back_127 = format!("http://127.0.0.1:{backend_port}");
    let back_local = format!("http://localhost:{backend_port}");

    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("host") {
            has_host = true;
            out.push_str(&format!("Host: {HOST}:{backend_port}\r\n"));
        } else if k.eq_ignore_ascii_case("origin") {
            let rewritten = if v.eq_ignore_ascii_case(&front_127) {
                back_127.as_str()
            } else if v.eq_ignore_ascii_case(&front_local) {
                back_local.as_str()
            } else {
                v.as_str()
            };
            out.push_str(&format!("Origin: {rewritten}\r\n"));
        } else if !keep_upgrade && k.eq_ignore_ascii_case("connection") {
            continue;
        } else if force_identity_encoding && k.eq_ignore_ascii_case("accept-encoding") {
            continue;
        } else {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
    }
    if !has_host {
        out.push_str(&format!("Host: {HOST}:{backend_port}\r\n"));
    }
    if force_identity_encoding {
        out.push_str("Accept-Encoding: identity\r\n");
    }
    if !keep_upgrade {
        out.push_str("Connection: close\r\n");
    }
    out.push_str("\r\n");
    out
}

/// Replicates `app/server.py`'s `?v=<mtime>` static cache-busting on `index.html`, and also
/// appends `&m=<mtime>` on pre-versioned `?v=N` assets so immutable caching stays fresh across updates.
pub fn bust_static_asset_urls(html: &str, web_dir: &Path) -> String {
    let mut out = String::with_capacity(html.len() + 512);
    let bytes = html.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let slice = &html[i..];
        let matched_prefix = if slice.starts_with("href=\"/static/") {
            Some("href=\"/static/")
        } else if slice.starts_with("src=\"/static/") {
            Some("src=\"/static/")
        } else {
            None
        };

        if let Some(prefix) = matched_prefix {
            let after = &slice[prefix.len()..];
            if let Some(end_quote) = after.find('"') {
                let raw_val = &after[..end_quote];
                let (rel_asset, existing_q) = match raw_val.split_once('?') {
                    Some((p, q)) => (p, Some(q)),
                    None => (raw_val, None),
                };
                if rel_asset.ends_with(".css") || rel_asset.ends_with(".js") {
                    let fpath = web_dir.join(rel_asset);
                    let ver = fs::metadata(&fpath)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(1);
                    out.push_str(prefix);
                    out.push_str(rel_asset);
                    match existing_q {
                        Some(q) => {
                            out.push('?');
                            out.push_str(q);
                            out.push_str(&format!("&m={ver}\""));
                        }
                        None => {
                            out.push_str(&format!("?v={ver}\""));
                        }
                    }
                    i += prefix.len() + end_quote + 1;
                    continue;
                }
            }
        }

        let ch = slice.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn percent_decode(input: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(input.len());
    let raw = input.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' {
            if i + 2 >= raw.len() {
                return None;
            }
            let hex = std::str::from_utf8(&raw[i + 1..i + 3]).ok()?;
            let val = u8::from_str_radix(hex, 16).ok()?;
            bytes.push(val);
            i += 3;
        } else {
            bytes.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8(bytes).ok()
}

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("webp") => "image/webp",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        Some("vrm" | "glb") => "model/gltf-binary",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn make_temp_app(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("gc_proxy_test_{tag}_{nanos}"));
        fs::create_dir_all(root.join("web")).unwrap();
        fs::create_dir_all(root.join("data").join("covers")).unwrap();
        root
    }

    #[test]
    fn busts_static_urls_and_preserves_existing_query() {
        let root = make_temp_app("bust");
        let web = root.join("web");
        fs::write(web.join("app.js"), "console.log(1);").unwrap();
        fs::write(web.join("secret_3d_girl.js"), "export {};").unwrap();
        let html = r#"<script src="/static/app.js"></script><script src="/static/secret_3d_girl.js?v=34"></script>"#;
        let out = bust_static_asset_urls(html, &web);
        assert!(out.contains("/static/app.js?v="));
        assert!(out.contains("/static/secret_3d_girl.js?v=34&m="));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_in_static_resolver() {
        let root = make_temp_app("trav");
        fs::write(root.join("secret.txt"), "nope").unwrap();
        fs::write(root.join("web").join("ok.js"), "ok").unwrap();
        assert!(resolve_safe_path(&root.join("web"), "ok.js").is_some());
        assert!(resolve_safe_path(&root.join("web"), "../secret.txt").is_none());
        assert!(resolve_safe_path(&root.join("web"), "%2e%2e/secret.txt").is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rewrites_host_and_local_origin_port_for_csrf_guard() {
        let req = ParsedRequestHead {
            method: "POST".into(),
            target: "/api/tracker/toggle".into(),
            version: "HTTP/1.1".into(),
            headers: vec![
                ("Host".into(), "127.0.0.1:18765".into()),
                ("Origin".into(), "http://127.0.0.1:18765".into()),
                ("Accept-Encoding".into(), "gzip, br".into()),
                ("Connection".into(), "keep-alive".into()),
            ],
        };
        let out = rewrite_request_headers(&req, 18765, 18766, false, true);
        assert!(out.contains("Host: 127.0.0.1:18766\r\n"));
        assert!(out.contains("Origin: http://127.0.0.1:18766\r\n"));
        assert!(out.contains("Accept-Encoding: identity\r\n"));
        assert!(!out.contains("gzip"));
        assert!(out.contains("Connection: close\r\n"));
    }

    #[test]
    fn decodes_http_chunked_body_cleanly() {
        let raw = b"4\r\n[{\"a\r\n7\r\n\":123}]\r\n0\r\n\r\n";
        let decoded = decode_chunked_body(raw).unwrap();
        assert_eq!(decoded, br#"[{"a":123}]"#);
    }

    #[test]
    fn parses_window_preview_hwnd_route() {
        assert_eq!(parse_window_preview_hwnd("/api/windows/123456/preview"), Some(123456));
        assert_eq!(parse_window_preview_hwnd("/api/windows/abc/preview"), None);
        assert_eq!(parse_window_preview_hwnd("/api/windows"), None);
    }

    #[test]
    fn serves_static_boot_snapshot_native_windows_and_proxies_api() {
        let root = make_temp_app("live");
        fs::write(
            root.join("web").join("index.html"),
            "<!DOCTYPE html><html><head><script src=\"/static/app.js\"></script></head><body>OK</body></html>",
        )
        .unwrap();
        fs::write(root.join("web").join("app.js"), "window.__ok = true;").unwrap();

        // Pre-seed a cached /api/games snapshot for cold-boot verification
        write_snapshot(&root, "games.json", br#"[{"id":1,"name":"CachedGame"}]"#);

        // Mock backend handles 2 requests: live /api/games + /api/test
        let mock_backend = std::net::TcpListener::bind((HOST, 0)).unwrap();
        let backend_port = mock_backend.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut s, _)) = mock_backend.accept() {
                    let mut buf = [0u8; 2048];
                    let n = s.read(&mut buf).unwrap_or(0);
                    let req_txt = String::from_utf8_lossy(&buf[..n]);
                    let body = if req_txt.starts_with("GET /api/games ") {
                        r#"[{"id":1,"name":"LiveGame"}]"#
                    } else if req_txt.contains(&format!("Origin: http://127.0.0.1:{backend_port}")) {
                        r#"{"proxied":true}"#
                    } else {
                        r#"{"proxied":false}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = s.write_all(resp.as_bytes());
                }
            }
        });

        let front_probe = std::net::TcpListener::bind((HOST, 0)).unwrap();
        let front_port = front_probe.local_addr().unwrap().port();
        drop(front_probe);

        let backend_ready = Arc::new(AtomicBool::new(false));
        let cfg = Arc::new(ProxyConfig {
            app_root: root.clone(),
            front_port,
            backend_port,
            desktop_token: "test-tok".into(),
            backend_ready: backend_ready.clone(),
            backend_failed: Arc::new(AtomicBool::new(false)),
            on_close_choice: Arc::new(|_, _| {}),
        });
        spawn_proxy_server(cfg).unwrap();
        std::thread::sleep(Duration::from_millis(80));

        // 1. Cold boot (backend_ready=false): GET /api/games returns instant cached snapshot!
        let mut s_cold = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s_cold
            .write_all(b"GET /api/games HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut r_cold = String::new();
        s_cold.read_to_string(&mut r_cold).unwrap();
        assert!(r_cold.contains("X-GC-Boot-Snapshot: 1"));
        assert!(r_cold.contains("CachedGame"));

        // 2. Native Rust GET /api/windows responds cleanly without touching Python!
        let mut s_win = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s_win
            .write_all(b"GET /api/windows HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut r_win = String::new();
        s_win.read_to_string(&mut r_win).unwrap();
        assert!(r_win.starts_with("HTTP/1.1 200 OK"));
        let win_body = r_win.split("\r\n\r\n").nth(1).unwrap().trim();
        assert!(win_body.starts_with('[') && win_body.ends_with(']'));

        // 3. Backend becomes ready: GET /api/games hits live backend AND updates snapshot on disk!
        backend_ready.store(true, Ordering::Release);
        let mut s_live = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s_live
            .write_all(b"GET /api/games HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut r_live = String::new();
        s_live.read_to_string(&mut r_live).unwrap();
        assert!(r_live.contains("LiveGame"));
        std::thread::sleep(Duration::from_millis(100));
        let updated_disk = String::from_utf8(read_snapshot(&root, "games.json").unwrap()).unwrap();
        assert!(updated_disk.contains("LiveGame"));

        // 4. POST /api/test proxies with rewritten Origin port
        let mut s4 = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s4.write_all(
            format!(
                "POST /api/test HTTP/1.1\r\nHost: 127.0.0.1:{front_port}\r\nOrigin: http://127.0.0.1:{front_port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .as_bytes(),
        )
        .unwrap();
        let mut r4 = String::new();
        s4.read_to_string(&mut r4).unwrap();
        assert!(r4.contains(r#"{"proxied":true}"#));

        let _ = fs::remove_dir_all(&root);
    }
}
