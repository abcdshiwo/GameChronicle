use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::perf_patch::{build_injected_head_snippet, inject_into_html};
use crate::runtime::HOST;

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
/// Serves `/`, `/static/*`, and `/media/*` directly from disk with ETag/immutable V8 bytecode
/// caching while transparently reverse-proxying `/api/*` (and any uncached/custom routes) to the
/// Python FastAPI backend on `127.0.0.1:<backend_port>`.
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

async fn handle_connection(mut stream: TcpStream, cfg: Arc<ProxyConfig>) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(8192);
    let mut tmp = [0u8; 8192];

    loop {
        // Read until full HTTP headers arrive
        let head_end = loop {
            if let Some(pos) = find_header_end(&buf) {
                break pos;
            }
            if buf.len() > 64 * 1024 {
                write_simple_response(&mut stream, "431 Request Header Fields Too Large", "text/plain", b"headers too large", true).await?;
                return Ok(());
            }
            let n = match tokio::time::timeout(Duration::from_secs(60), stream.read(&mut tmp)).await {
                Ok(Ok(0)) => return Ok(()),
                Ok(Ok(n)) => n,
                _ => return Ok(()),
            };
            buf.extend_from_slice(&tmp[..n]);
        };

        let Some(req) = parse_request_head(&buf[..head_end]) else {
            write_simple_response(&mut stream, "400 Bad Request", "text/plain", b"bad request", true).await?;
            return Ok(());
        };
        let remaining = buf.split_off(head_end);
        buf.clear();

        let (path_only, query) = match req.target.split_once('?') {
            Some((p, q)) => (p, Some(q)),
            None => (req.target.as_str(), None),
        };

        // 1. Desktop IPC endpoint: POST /__gc_desktop/close-choice
        if path_only == "/__gc_desktop/close-choice" && req.method.eq_ignore_ascii_case("POST") {
            let body = read_exact_body(&mut stream, remaining, req.content_length()).await?;
            let token_ok = req
                .header("x-gc-desktop-token")
                .map(|t| t == cfg.desktop_token)
                .unwrap_or(false);
            if !token_ok {
                write_simple_response(&mut stream, "403 Forbidden", "application/json", br#"{"ok":false}"#, false).await?;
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
                write_simple_response(&mut stream, "200 OK", "application/json", br#"{"ok":true}"#, false).await?;
            }
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 2. Rust native index.html renderer (with ?v=<mtime> + zero-visual-loss GPU patch)
        let is_get_or_head = req.method.eq_ignore_ascii_case("GET") || req.method.eq_ignore_ascii_case("HEAD");
        if is_get_or_head && path_only == "/" {
            let head_only = req.method.eq_ignore_ascii_case("HEAD");
            serve_index_html(&mut stream, &cfg, head_only, req.wants_close()).await?;
            buf = remaining;
            if req.wants_close() {
                return Ok(());
            }
            continue;
        }

        // 3. Rust native static assets: /static/*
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

        // 4. Rust native media files: /media/(screenshots|covers|thumbs|exports|models)/*
        // Falls back transparently to Python if a custom user directory is configured outside data/.
        if is_get_or_head && path_only.starts_with("/media/") {
            let rest = &path_only["/media/".len()..];
            if let Some((bucket, rel)) = rest.split_once('/') {
                if matches!(bucket, "screenshots" | "covers" | "thumbs" | "exports" | "models") {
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

        // 5. Proxy everything else (/api/*, dynamic routes, WebSockets, custom media) to Python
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

async fn serve_index_html(
    stream: &mut TcpStream,
    cfg: &ProxyConfig,
    head_only: bool,
    close: bool,
) -> std::io::Result<()> {
    let web_dir = cfg.app_root.join("web");
    let idx_path = web_dir.join("index.html");
    let Ok(raw_html) = fs::read_to_string(&idx_path) else {
        write_simple_response(stream, "404 Not Found", "text/plain", b"Web UI not found", close).await?;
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

    // Handle single HTTP Range requests (e.g. MP4/WebM video seeking)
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

async fn proxy_to_backend(
    mut client: TcpStream,
    req: ParsedRequestHead,
    buffered_body: Vec<u8>,
    cfg: Arc<ProxyConfig>,
) -> std::io::Result<()> {
    // Wait gracefully while Python completes parallel startup (~1s with precompiled .pyc)
    let deadline = Instant::now() + Duration::from_secs(30);
    let backend_addr = format!("{HOST}:{}", cfg.backend_port);
    let mut upstream = loop {
        if cfg.backend_failed.load(Ordering::Acquire) {
            write_simple_response(
                &mut client,
                "503 Service Unavailable",
                "application/json",
                br#"{"detail":"GameChronicle local backend failed to start"}"#,
                true,
            )
            .await?;
            return Ok(());
        }
        match TcpStream::connect(&backend_addr).await {
            Ok(s) => {
                let _ = s.set_nodelay(true);
                break s;
            }
            Err(_) => {
                if Instant::now() >= deadline {
                    write_simple_response(
                        &mut client,
                        "503 Service Unavailable",
                        "application/json",
                        br#"{"detail":"GameChronicle local backend startup timeout"}"#,
                        true,
                    )
                    .await?;
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
            }
        }
    };

    let is_upgrade = req.is_upgrade();
    let rewritten_head = rewrite_request_headers(&req, cfg.front_port, cfg.backend_port, is_upgrade);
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
            // Stream chunked request body until client shuts down write side or completes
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
        } else {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
    }
    if !has_host {
        out.push_str(&format!("Host: {HOST}:{backend_port}\r\n"));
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
                ("Connection".into(), "keep-alive".into()),
            ],
        };
        let out = rewrite_request_headers(&req, 18765, 18766, false);
        assert!(out.contains("Host: 127.0.0.1:18766\r\n"));
        assert!(out.contains("Origin: http://127.0.0.1:18766\r\n"));
        assert!(out.contains("Connection: close\r\n"));
    }

    #[test]
    fn serves_static_with_immutable_etag_and_proxies_api() {
        let root = make_temp_app("live");
        fs::write(
            root.join("web").join("index.html"),
            "<!DOCTYPE html><html><head><script src=\"/static/app.js\"></script></head><body>OK</body></html>",
        )
        .unwrap();
        fs::write(root.join("web").join("app.js"), "window.__ok = true;").unwrap();

        // Mock backend TCP listener
        let mock_backend = std::net::TcpListener::bind((HOST, 0)).unwrap();
        let backend_port = mock_backend.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = mock_backend.accept() {
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap_or(0);
                let req_txt = String::from_utf8_lossy(&buf[..n]);
                let ok_origin = req_txt.contains(&format!("Origin: http://127.0.0.1:{backend_port}"));
                let body = if ok_origin { r#"{"proxied":true}"# } else { r#"{"proxied":false}"# };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = s.write_all(resp.as_bytes());
            }
        });

        let front_probe = std::net::TcpListener::bind((HOST, 0)).unwrap();
        let front_port = front_probe.local_addr().unwrap().port();
        drop(front_probe);

        let cfg = Arc::new(ProxyConfig {
            app_root: root.clone(),
            front_port,
            backend_port,
            desktop_token: "test-tok".into(),
            backend_ready: Arc::new(AtomicBool::new(true)),
            backend_failed: Arc::new(AtomicBool::new(false)),
            on_close_choice: Arc::new(|_, _| {}),
        });
        spawn_proxy_server(cfg).unwrap();
        std::thread::sleep(Duration::from_millis(80));

        // 1. GET / returns injected perf patch + cache-busted app.js
        let mut s1 = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s1.write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        let mut r1 = String::new();
        s1.read_to_string(&mut r1).unwrap();
        assert!(r1.starts_with("HTTP/1.1 200 OK"));
        assert!(r1.contains("gc-desktop-perf-css"));
        assert!(r1.contains("/static/app.js?v="));

        // 2. GET /static/app.js?v=1 returns immutable Cache-Control + ETag
        let mut s2 = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s2.write_all(b"GET /static/app.js?v=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        let mut r2 = String::new();
        s2.read_to_string(&mut r2).unwrap();
        assert!(r2.contains("Cache-Control: public, max-age=31536000, immutable"));
        let etag = r2.lines().find(|l| l.starts_with("ETag: ")).unwrap().trim_start_matches("ETag: ");

        // 3. Conditional GET with If-None-Match returns 304
        let mut s3 = std::net::TcpStream::connect((HOST, front_port)).unwrap();
        s3.write_all(format!("GET /static/app.js?v=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nIf-None-Match: {etag}\r\nConnection: close\r\n\r\n").as_bytes()).unwrap();
        let mut r3 = String::new();
        s3.read_to_string(&mut r3).unwrap();
        assert!(r3.starts_with("HTTP/1.1 304 Not Modified"));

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
