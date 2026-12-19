use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CloseAction {
    Ask,
    Tray,
    Exit,
}

impl Default for CloseAction {
    fn default() -> Self {
        Self::Ask
    }
}

impl CloseAction {
    pub fn cycle(self) -> Self {
        match self {
            Self::Ask => Self::Tray,
            Self::Tray => Self::Exit,
            Self::Exit => Self::Ask,
        }
    }

    pub fn menu_label(self) -> &'static str {
        match self {
            Self::Ask => "关闭窗口时：每次询问",
            Self::Tray => "关闭窗口时：缩小到托盘",
            Self::Exit => "关闭窗口时：直接退出",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TrayMode {
    ZeroVram,
    Instant,
}

impl Default for TrayMode {
    fn default() -> Self {
        Self::ZeroVram
    }
}

impl TrayMode {
    pub fn toggle(self) -> Self {
        match self {
            Self::ZeroVram => Self::Instant,
            Self::Instant => Self::ZeroVram,
        }
    }

    pub fn menu_label(self) -> &'static str {
        match self {
            Self::ZeroVram => "托盘模式：零显存（推荐玩游戏）",
            Self::Instant => "托盘模式：极速瞬开（隐藏窗口）",
        }
    }

    pub fn short_desc(self) -> &'static str {
        match self {
            Self::ZeroVram => "零显存模式：后台追踪游戏并彻底释放显存",
            Self::Instant => "极速瞬开模式：隐藏窗口且 0% GPU，点托盘瞬开",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopSettings {
    #[serde(default)]
    pub close_action: CloseAction,
    #[serde(default)]
    pub tray_mode: TrayMode,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            close_action: CloseAction::Ask,
            tray_mode: TrayMode::ZeroVram,
        }
    }
}

pub fn settings_path(app_root: &Path) -> PathBuf {
    app_root.join("data").join("desktop_settings.json")
}

pub fn load_settings(app_root: &Path) -> DesktopSettings {
    let path = settings_path(app_root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return DesktopSettings::default();
    };
    serde_json::from_str::<DesktopSettings>(&raw).unwrap_or_default()
}

pub fn save_settings(app_root: &Path, settings: &DesktopSettings) -> std::io::Result<()> {
    let path = settings_path(app_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(settings)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    fs::write(&tmp, body)?;
    fs::rename(&tmp, &path)?;
    Ok(())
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
        let dir = std::env::temp_dir().join(format!("gc_settings_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn defaults_when_missing_or_corrupt() {
        let root = temp_root("corrupt");
        assert_eq!(load_settings(&root), DesktopSettings::default());
        fs::create_dir_all(root.join("data")).unwrap();
        fs::write(settings_path(&root), "{not-valid-json").unwrap();
        assert_eq!(load_settings(&root), DesktopSettings::default());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_and_reloads_settings_atomically() {
        let root = temp_root("roundtrip");
        let custom = DesktopSettings {
            close_action: CloseAction::Tray,
            tray_mode: TrayMode::Instant,
        };
        save_settings(&root, &custom).unwrap();
        assert_eq!(load_settings(&root), custom);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cycles_close_action_and_toggles_tray_mode() {
        assert_eq!(CloseAction::Ask.cycle(), CloseAction::Tray);
        assert_eq!(CloseAction::Tray.cycle(), CloseAction::Exit);
        assert_eq!(CloseAction::Exit.cycle(), CloseAction::Ask);
        assert_eq!(TrayMode::ZeroVram.toggle(), TrayMode::Instant);
        assert_eq!(TrayMode::Instant.toggle(), TrayMode::ZeroVram);
    }
}
