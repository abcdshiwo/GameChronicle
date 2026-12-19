pub mod backend;
pub mod boot_cache;
pub mod job_object;
pub mod perf_patch;
pub mod proxy;
pub mod runtime;
pub mod settings;
pub mod tray;
pub mod win_capture;
pub mod win_dialogs;
pub mod window;

use std::env;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::menu::MenuItem;
use tauri::{AppHandle, Manager, RunEvent};

use crate::backend::{data_dir, spawn_restart_watcher, BackendManager};
use crate::job_object::open_directory;
use crate::proxy::{spawn_proxy_server, ProxyConfig};
use crate::runtime::{generate_desktop_token, resolve_app_root};
use crate::settings::{load_settings, DesktopSettings};
use crate::tray::{refresh_pause_label, setup_tray};
use crate::window::{
    handle_close_choice, navigate_main_to_front, show_or_create_main, show_splash_error,
};

pub struct AppState {
    pub backend: Arc<BackendManager>,
    pub settings: Mutex<DesktopSettings>,
    pub exiting: AtomicBool,
    pub allow_next_close: AtomicBool,
    pub starting: AtomicBool,
    pub watcher_started: AtomicBool,
    pub pause_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub close_action_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_mode_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

pub fn quit_application(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.exiting.swap(true, Ordering::AcqRel) {
        return;
    }
    let app_handle = app.clone();
    let backend = state.backend.clone();
    std::thread::spawn(move || {
        backend.shutdown();
        app_handle.exit(0);
    });
}

#[tauri::command]
fn open_data_dir(app: AppHandle) {
    let root = app.state::<AppState>().backend.app_root.clone();
    std::thread::spawn(move || {
        open_directory(&data_dir(&root));
    });
}

#[tauri::command]
fn retry_startup(app: AppHandle) {
    launch_backend_async(app, true);
}

fn launch_backend_async(app: AppHandle, navigate_on_ready: bool) {
    let state = app.state::<AppState>();
    if state
        .starting
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let backend = state.backend.clone();
    std::thread::spawn(move || {
        let res = backend.start_and_wait(Duration::from_secs(35));
        app.state::<AppState>()
            .starting
            .store(false, Ordering::Release);

        match res {
            Ok(()) => {
                refresh_pause_label(&app);
                if navigate_on_ready {
                    let nav_handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        navigate_main_to_front(&nav_handle, "/");
                    });
                }

                let state = app.state::<AppState>();
                if state
                    .watcher_started
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok()
                {
                    let watch_app = app.clone();
                    spawn_restart_watcher(backend, move || {
                        refresh_pause_label(&watch_app);
                        let h = watch_app.clone();
                        let _ = watch_app.run_on_main_thread(move || {
                            navigate_main_to_front(&h, "/");
                        });
                    });
                }
            }
            Err(err_msg) => {
                let err_handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    show_splash_error(&err_handle, "无法启动 GameChronicle 本地服务", &err_msg);
                });
            }
        }
    });
}

fn determine_app_root() -> PathBuf {
    let exe = env::current_exe().ok();
    let cwd = env::current_dir().ok();
    if let Some(found) = resolve_app_root(exe.as_deref(), cwd.as_deref()) {
        return found;
    }
    exe.and_then(|p| p.parent().map(PathBuf::from))
        .or(cwd)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn run() {
    let app_root = determine_app_root();
    let initial_settings = load_settings(&app_root);
    let backend = Arc::new(BackendManager::new(app_root.clone()));
    let desktop_token = generate_desktop_token();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_or_create_main(app, None);
        }))
        .manage(AppState {
            backend: backend.clone(),
            settings: Mutex::new(initial_settings),
            exiting: AtomicBool::new(false),
            allow_next_close: AtomicBool::new(false),
            starting: AtomicBool::new(false),
            watcher_started: AtomicBool::new(false),
            pause_menu_item: Mutex::new(None),
            close_action_menu_item: Mutex::new(None),
            tray_mode_menu_item: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![open_data_dir, retry_startup])
        .setup(move |app| {
            let handle = app.handle();

            // 1. Start the Rust static asset server + reverse proxy (<5ms) so WebView2 can
            //    parse HTML/CSS/JS IN PARALLEL while Python boots in the background!
            let choice_handle = handle.clone();
            let proxy_cfg = Arc::new(ProxyConfig {
                app_root: backend.app_root.clone(),
                front_port: backend.front_port,
                backend_port: backend.backend_port,
                desktop_token,
                backend_ready: backend.ready_flag.clone(),
                backend_failed: backend.failed_flag.clone(),
                on_close_choice: Arc::new(move |action, remember| {
                    let h = choice_handle.clone();
                    let _ = choice_handle.run_on_main_thread(move || {
                        handle_close_choice(&h, &action, remember);
                    });
                }),
            });
            if let Err(err_msg) = spawn_proxy_server(proxy_cfg) {
                backend.failed_flag.store(true, Ordering::Release);
                setup_tray(handle)?;
                show_or_create_main(handle, None);
                show_splash_error(handle, "本地网关端口初始化失败", &err_msg);
                return Ok(());
            }

            // 2. Kick off Python backend startup immediately in background
            if backend.is_ready() {
                let h = handle.clone();
                std::thread::spawn(move || refresh_pause_label(&h));
            } else {
                launch_backend_async(handle.clone(), false);
            }

            // 3. Setup tray & open main WebView window directly to http://127.0.0.1:<front_port>/
            setup_tray(handle)?;
            show_or_create_main(handle, None);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build GameChronicle desktop shell");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let state = app_handle.state::<AppState>();
            if !state.exiting.load(Ordering::Acquire) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            let state = app_handle.state::<AppState>();
            if !state.backend.is_shutting_down() {
                state.backend.shutdown();
            }
        }
        _ => {}
    });
}
