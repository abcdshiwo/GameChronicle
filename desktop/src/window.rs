use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use url::Url;

use crate::job_object::shell_open;
use crate::runtime::{is_local_backend_url, should_open_externally};
use crate::settings::{save_settings, CloseAction, TrayMode};
use crate::tray::refresh_settings_labels;
use crate::{quit_application, AppState};

pub const MAIN_WINDOW_LABEL: &str = "main";

/// Creates, unhides, or focuses the main GameChronicle window.
///
/// - If the window already exists (including hidden in `TrayMode::Instant`), unhides & focuses it
///   in <30ms and resumes desktop idle animations.
/// - If the window was destroyed in `TrayMode::ZeroVram`, recreates it directly against the local
///   Rust static/proxy gateway (`http://127.0.0.1:<front_port>/`) with V8 bytecode caching.
pub fn show_or_create_main(app: &AppHandle, route_suffix: Option<&str>) {
    let state = app.state::<AppState>();
    let front_port = state.backend.front_port;
    let has_web_ui = state.backend.app_root.join("web").join("index.html").is_file()
        && state.backend.app_root.join("main.py").is_file()
        && !state.backend.has_failed();

    if let Some(existing) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = existing.eval("window.__gcDesktopSetHidden && window.__gcDesktopSetHidden(false);");
        if let (true, Some(suffix)) = (has_web_ui, route_suffix) {
            let target = format!("{}{}", state.backend.front_url(), suffix);
            if let Ok(parsed) = Url::parse(&target) {
                let _ = existing.navigate(parsed);
            }
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    let url = if has_web_ui {
        let target = match route_suffix {
            Some(suffix) => format!("{}{}", state.backend.front_url(), suffix),
            None => format!("{}/", state.backend.front_url()),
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
            if should_open_externally(s, front_port) {
                shell_open(s);
                return false;
            }
            true
        });

    let Ok(window) = builder.build() else {
        return;
    };

    configure_windows_webview(&window, front_port);
    attach_close_handler(&window, app.clone());
    let _ = window.show();
    let _ = window.set_focus();
}

/// Navigates the currently open main window to the live front proxy URL.
pub fn navigate_main_to_front(app: &AppHandle, route_suffix: &str) {
    let state = app.state::<AppState>();
    let target = format!("{}{}", state.backend.front_url(), route_suffix);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let Ok(parsed) = Url::parse(&target) {
            let _ = window.navigate(parsed);
        }
    }
}

/// Displays an actionable startup error inside the built-in splash screen.
pub fn show_splash_error(app: &AppHandle, title: &str, detail: &str) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        // Ensure we are on the embedded splash page (which has __gcSetError & Tauri IPC commands)
        let on_splash = window
            .url()
            .map(|u| u.host_str() == Some("tauri.localhost") || u.scheme() == "tauri")
            .unwrap_or(false);
        if !on_splash {
            if let Ok(splash_url) = Url::parse("http://tauri.localhost/index.html") {
                let _ = window.navigate(splash_url);
            }
            let app_clone = app.clone();
            let t = title.to_string();
            let d = detail.to_string();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(350));
                let inner = app_clone.clone();
                let _ = app_clone.run_on_main_thread(move || {
                    eval_splash_error(&inner, &t, &d);
                });
            });
            return;
        }
        eval_splash_error(app, title, detail);
    }
}

fn eval_splash_error(app: &AppHandle, title: &str, detail: &str) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if let (Ok(t), Ok(d)) = (serde_json::to_string(title), serde_json::to_string(detail)) {
            let script = format!("window.__gcSetError && window.__gcSetError({t}, {d});");
            let _ = window.eval(&script);
        }
    }
}

/// Hides the window cleanly in `TrayMode::Instant` and pauses animations -> 0% GPU, <30ms reopen.
pub fn hide_main_to_tray_instant(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.eval("window.__gcDesktopSetHidden && window.__gcDesktopSetHidden(true);");
        let _ = window.hide();
    }
}

/// Closes & destroys the WebView2 window in `TrayMode::ZeroVram` (0 WebView2 processes, 0 MB VRAM).
pub fn destroy_main_to_tray_zero_vram(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        state.allow_next_close.store(true, Ordering::Release);
        let _ = window.close();
    }
}

/// Applies the user's choice from the close confirmation modal (`tray` or `exit`).
pub fn handle_close_choice(app: &AppHandle, action: &str, remember: bool) {
    let state = app.state::<AppState>();
    let tray_mode = {
        let mut guard = state.settings.lock().unwrap();
        if remember {
            guard.close_action = if action == "exit" {
                CloseAction::Exit
            } else {
                CloseAction::Tray
            };
            let _ = save_settings(&state.backend.app_root, &guard);
        }
        guard.tray_mode
    };
    if remember {
        refresh_settings_labels(app);
    }

    if action == "exit" {
        quit_application(app);
        return;
    }

    match tray_mode {
        TrayMode::ZeroVram => destroy_main_to_tray_zero_vram(app),
        TrayMode::Instant => hide_main_to_tray_instant(app),
    }
}

/// Attaches the configurable close handler WITHOUT capturing `WebviewWindow` (zero reference cycle,
/// guaranteeing Tauri drops `InnerWebView` and closes WebView2 cleanly in `TrayMode::ZeroVram`).
fn attach_close_handler(window: &WebviewWindow, app: AppHandle) {
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let state = app.state::<AppState>();
            if state.exiting.load(Ordering::Acquire)
                || state.allow_next_close.swap(false, Ordering::AcqRel)
            {
                return;
            }
            // If showing the startup error splash screen, closing quits cleanly instead of trapping the user
            if state.backend.has_failed() {
                api.prevent_close();
                quit_application(&app);
                return;
            }
            let cfg = state.settings.lock().unwrap().clone();
            match cfg.close_action {
                CloseAction::Exit => {
                    api.prevent_close();
                    quit_application(&app);
                }
                CloseAction::Tray => match cfg.tray_mode {
                    TrayMode::ZeroVram => {
                        // Do NOT prevent_close: Tauri natively destroys the window & WebView2 (0 VRAM),
                        // while lib.rs ExitRequested keeps the tray & Python tracker alive.
                    }
                    TrayMode::Instant => {
                        api.prevent_close();
                        hide_main_to_tray_instant(&app);
                    }
                },
                CloseAction::Ask => {
                    api.prevent_close();
                    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        if let Ok(desc_json) = serde_json::to_string(cfg.tray_mode.short_desc()) {
                            let js = format!(
                                "if(window.__gcShowCloseDialog){{window.__gcShowCloseDialog({desc_json});}}"
                            );
                            let _ = win.eval(&js);
                        }
                    }
                }
            }
        }
    });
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

use std::time::Duration;
