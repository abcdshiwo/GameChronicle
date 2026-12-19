use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::job_object::shell_open;
use crate::runtime::{is_local_backend_url, should_open_externally};
use crate::AppState;

pub const MAIN_WINDOW_LABEL: &str = "main";

/// Creates or focuses the main GameChronicle window.
///
/// - If the window already exists, unminimizes/focuses it (and optionally navigates to `route_suffix`).
/// - If the window was previously destroyed on close-to-tray (Zero-VRAM mode), recreates it cleanly
///   pointing directly at the live backend URL (or the embedded splash screen if still starting).
pub fn show_or_create_main(app: &AppHandle, route_suffix: Option<&str>) {
    let state = app.state::<AppState>();
    let port = state.backend.port;
    let is_ready = state.backend.is_ready();

    if let Some(existing) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let (true, Some(suffix)) = (is_ready, route_suffix) {
            let target = format!("{}{}", state.backend.base_url(), suffix);
            if let Ok(parsed) = Url::parse(&target) {
                let _ = existing.navigate(parsed);
            }
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    let url = if is_ready {
        let target = match route_suffix {
            Some(suffix) => format!("{}{}", state.backend.base_url(), suffix),
            None => format!("{}/", state.backend.base_url()),
        };
        match Url::parse(&target) {
            Ok(parsed) => WebviewUrl::External(parsed),
            Err(_) => WebviewUrl::App("index.html".into()),
        }
    } else {
        WebviewUrl::App("index.html".into())
    };

    let webview_data_dir = state.backend.app_root.join("data").join("webview2");
    let _ = std::fs::create_dir_all(&webview_data_dir);

    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, url)
        .title("GameChronicle · 游戏历程记录与 AI 评测")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1024.0, 680.0)
        .center()
        .resizable(true)
        .data_directory(webview_data_dir)
        .on_navigation(move |nav_url| {
            let s = nav_url.as_str();
            if should_open_externally(s, port) {
                shell_open(s);
                return false;
            }
            true
        });

    let Ok(window) = builder.build() else {
        return;
    };

    configure_windows_webview(&window, port);
    // Note: intentionally do NOT intercept CloseRequested with prevent_close().
    // Letting Tauri natively destroy the window drops InnerWebView and calls
    // ICoreWebView2Controller::Close(), terminating all msedgewebview2.exe processes
    // (0 MB GPU VRAM while gaming), while lib.rs's ExitRequested handler keeps the
    // lightweight Rust tray and Python tracker alive.
    let _ = window.show();
    let _ = window.set_focus();
}

/// Navigates the currently open main window to the live backend URL (used after startup or restart).
pub fn navigate_main_to_backend(app: &AppHandle, route_suffix: &str) {
    let state = app.state::<AppState>();
    let target = format!("{}{}", state.backend.base_url(), route_suffix);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let Ok(parsed) = Url::parse(&target) {
            let _ = window.navigate(parsed);
        }
    }
}

/// Updates the splash window status message while the Python backend boots.
pub fn update_splash_status(app: &AppHandle, status: &str) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let Ok(encoded) = serde_json::to_string(status) {
            let script = format!("window.__gcSetStatus && window.__gcSetStatus({encoded});");
            let _ = window.eval(&script);
        }
    }
}

/// Displays an actionable startup error inside the splash window.
pub fn show_splash_error(app: &AppHandle, title: &str, detail: &str) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let (Ok(t), Ok(d)) = (serde_json::to_string(title), serde_json::to_string(detail)) {
            let script = format!("window.__gcSetError && window.__gcSetError({t}, {d});");
            let _ = window.eval(&script);
        }
    }
}

#[cfg(windows)]
fn configure_windows_webview(window: &WebviewWindow, port: u16) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{
        take_pwstr, NewWindowRequestedEventHandler, PermissionRequestedEventHandler,
    };
    use windows_core::PWSTR;

    let _ = window.with_webview(move |platform_webview| unsafe {
        let controller = platform_webview.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };

        // 1. Intercept target="_blank" / window.open for external URLs (OAuth, GitHub, API keys)
        let mut new_win_token = 0i64;
        let new_win_handler = NewWindowRequestedEventHandler::create(Box::new(
            move |_sender, args| {
                if let Some(args) = args {
                    let mut raw_uri = PWSTR::null();
                    if args.Uri(&mut raw_uri).is_ok() && !raw_uri.is_null() {
                        let uri = take_pwstr(raw_uri);
                        if should_open_externally(&uri, port) {
                            let _ = args.SetHandled(true);
                            shell_open(&uri);
                        }
                    }
                }
                Ok(())
            },
        ));
        let _ = core.add_NewWindowRequested(&new_win_handler, &mut new_win_token);

        // 2. Auto-allow microphone & clipboard-read for our local backend (Rinne voice chat)
        let mut perm_token = 0i64;
        let perm_handler = PermissionRequestedEventHandler::create(Box::new(
            move |_sender, args| {
                if let Some(args) = args {
                    let mut raw_uri = PWSTR::null();
                    let mut kind = std::mem::zeroed();
                    if args.Uri(&mut raw_uri).is_ok()
                        && !raw_uri.is_null()
                        && args.PermissionKind(&mut kind).is_ok()
                    {
                        let uri = take_pwstr(raw_uri);
                        if is_local_backend_url(&uri, port)
                            && (kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                                || kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ)
                        {
                            let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                        }
                    }
                }
                Ok(())
            },
        ));
        let _ = core.add_PermissionRequested(&perm_handler, &mut perm_token);
    });
}

#[cfg(not(windows))]
fn configure_windows_webview(_window: &WebviewWindow, _port: u16) {}
