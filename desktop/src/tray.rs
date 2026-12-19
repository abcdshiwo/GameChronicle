use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::backend::data_dir;
use crate::job_object::open_directory;
use crate::settings::{save_settings, TrayMode};
use crate::window::{
    destroy_main_to_tray_zero_vram, navigate_main_to_front, show_or_create_main, MAIN_WINDOW_LABEL,
};
use crate::{quit_application, AppState};

const ID_OPEN: &str = "open";
const ID_CAPTURE: &str = "capture";
const ID_TOGGLE_PAUSE: &str = "toggle_pause";
const ID_CLOSE_ACTION: &str = "cycle_close_action";
const ID_TRAY_MODE: &str = "toggle_tray_mode";
const ID_OPEN_DATA: &str = "open_data";
const ID_UPDATE: &str = "update";
const ID_RESTART: &str = "restart";
const ID_QUIT: &str = "quit";

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let cfg = app.state::<AppState>().settings.lock().unwrap().clone();

    let open_item = MenuItem::with_id(app, ID_OPEN, "打开 GameChronicle 面板", true, None::<&str>)?;
    let capture_item = MenuItem::with_id(
        app,
        ID_CAPTURE,
        "立即抓拍高光 (Ctrl+Alt+S)",
        true,
        None::<&str>,
    )?;
    let pause_item = MenuItem::with_id(app, ID_TOGGLE_PAUSE, "暂停自动追踪", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let close_action_item = MenuItem::with_id(
        app,
        ID_CLOSE_ACTION,
        cfg.close_action.menu_label(),
        true,
        None::<&str>,
    )?;
    let tray_mode_item = MenuItem::with_id(
        app,
        ID_TRAY_MODE,
        cfg.tray_mode.menu_label(),
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let data_item = MenuItem::with_id(app, ID_OPEN_DATA, "打开数据与导出目录", true, None::<&str>)?;
    let update_item = MenuItem::with_id(app, ID_UPDATE, "检查软件更新", true, None::<&str>)?;
    let restart_item = MenuItem::with_id(app, ID_RESTART, "重启后台服务", true, None::<&str>)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, ID_QUIT, "退出 GameChronicle", true, None::<&str>)?;

    {
        let state = app.state::<AppState>();
        *state.pause_menu_item.lock().unwrap() = Some(pause_item.clone());
        *state.close_action_menu_item.lock().unwrap() = Some(close_action_item.clone());
        *state.tray_mode_menu_item.lock().unwrap() = Some(tray_mode_item.clone());
    }

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &capture_item,
            &pause_item,
            &sep1,
            &close_action_item,
            &tray_mode_item,
            &sep2,
            &data_item,
            &update_item,
            &restart_item,
            &sep3,
            &quit_item,
        ],
    )?;

    let icon = tauri::include_image!("icons/icon.png");

    TrayIconBuilder::with_id("gamechronicle-tray")
        .icon(icon)
        .tooltip("GameChronicle · 游戏历程记录")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_or_create_main(tray.app_handle(), None);
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            ID_OPEN => {
                show_or_create_main(app, None);
            }
            ID_CAPTURE => {
                let backend = app.state::<AppState>().backend.clone();
                std::thread::spawn(move || {
                    let _ = backend.post_api("/api/tracker/capture");
                });
            }
            ID_TOGGLE_PAUSE => {
                let app_handle = app.clone();
                let backend = app.state::<AppState>().backend.clone();
                std::thread::spawn(move || {
                    if backend.post_api("/api/tracker/toggle").is_ok() {
                        refresh_pause_label(&app_handle);
                    }
                });
            }
            ID_CLOSE_ACTION => {
                {
                    let state = app.state::<AppState>();
                    let mut guard = state.settings.lock().unwrap();
                    guard.close_action = guard.close_action.cycle();
                    let _ = save_settings(&state.backend.app_root, &guard);
                }
                refresh_settings_labels(app);
            }
            ID_TRAY_MODE => {
                let new_mode = {
                    let state = app.state::<AppState>();
                    let mut guard = state.settings.lock().unwrap();
                    guard.tray_mode = guard.tray_mode.toggle();
                    let _ = save_settings(&state.backend.app_root, &guard);
                    guard.tray_mode
                };
                refresh_settings_labels(app);
                // If user switched to ZeroVram while the window is currently hidden in tray, free VRAM immediately
                if new_mode == TrayMode::ZeroVram {
                    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        if matches!(win.is_visible(), Ok(false)) {
                            destroy_main_to_tray_zero_vram(app);
                        }
                    }
                }
            }
            ID_OPEN_DATA => {
                let root = app.state::<AppState>().backend.app_root.clone();
                std::thread::spawn(move || {
                    open_directory(&data_dir(&root));
                });
            }
            ID_UPDATE => {
                show_or_create_main(app, Some("/#settings-update"));
            }
            ID_RESTART => {
                let app_handle = app.clone();
                let backend = app.state::<AppState>().backend.clone();
                std::thread::spawn(move || {
                    if backend.restart().is_ok() {
                        let reload_handle = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            navigate_main_to_front(&reload_handle, "/");
                        });
                        refresh_pause_label(&app_handle);
                    }
                });
            }
            ID_QUIT => {
                quit_application(app);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

pub fn refresh_pause_label(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Some(paused) = state.backend.query_paused() else {
        return;
    };
    let label = if paused {
        "恢复自动追踪"
    } else {
        "暂停自动追踪"
    };
    let guard = state.pause_menu_item.lock().unwrap();
    if let Some(item) = guard.as_ref() {
        let _ = item.set_text(label);
    }
}

pub fn refresh_settings_labels(app: &AppHandle) {
    let state = app.state::<AppState>();
    let cfg = state.settings.lock().unwrap().clone();
    {
        let g = state.close_action_menu_item.lock().unwrap();
        if let Some(item) = g.as_ref() {
            let _ = item.set_text(cfg.close_action.menu_label());
        }
    }
    {
        let g = state.tray_mode_menu_item.lock().unwrap();
        if let Some(item) = g.as_ref() {
            let _ = item.set_text(cfg.tray_mode.menu_label());
        }
    }
}
