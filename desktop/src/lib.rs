pub mod backend;
pub mod job_object;
pub mod runtime;
pub mod tray;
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
use crate::runtime::resolve_app_root;
use crate::tray::{refresh_pause_label, setup_tray};
use crate::window::{
    navigate_main_to_backend, show_or_create_main, show_splash_error, update_splash_status,
};

pub struct AppState {
    pub backend: Arc<BackendManager>,
    pub exiting: AtomicBool,
    pub starting: AtomicBool,
    pub watcher_started: AtomicBool,
    pub pause_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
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
    launch_backend_async(app);
}

fn launch_backend_async(app: AppHandle) {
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
        let status_handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            update_splash_status(&status_handle, "正在启动本地服务与游戏追踪引擎...");
        });

        let res = backend.start_and_wait(Duration::from_secs(35));
        app.state::<AppState>()
            .starting
            .store(false, Ordering::Release);

        match res {
            Ok(()) => {
                refresh_pause_label(&app);
                let nav_handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    navigate_main_to_backend(&nav_handle, "/");
                });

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
                            navigate_main_to_backend(&h, "/");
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
    let backend = Arc::new(BackendManager::new(app_root));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_or_create_main(app, None);
        }))
        .manage(AppState {
            backend,
            exiting: AtomicBool::new(false),
            starting: AtomicBool::new(false),
            watcher_started: AtomicBool::new(false),
            pause_menu_item: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![open_data_dir, retry_startup])
        .setup(|app| {
            let handle = app.handle();
            setup_tray(handle)?;
            show_or_create_main(handle, None);
            if app.state::<AppState>().backend.is_ready() {
                let h = handle.clone();
                std::thread::spawn(move || refresh_pause_label(&h));
            } else {
                launch_backend_async(handle.clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build GameChronicle desktop shell");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let state = app_handle.state::<AppState>();
            if !state.exiting.load(Ordering::Acquire) {
                // Keep running in system tray with 0 WebView2 windows (0 MB VRAM!)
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
