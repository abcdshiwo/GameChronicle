//! Native Windows 11 Explorer-style Folder & File Pickers via COM `IFileOpenDialog`.
//!
//! Runs directly in a dedicated STA thread inside `GameChronicle.exe` (<10ms launch),
//! replacing both the 300-600ms Python subprocess (`python -m app.win_dialogs`) and
//! legacy `tkinter.filedialog` without modifying any upstream file.

use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DialogKind {
    Folder,
    Videos,
    Rofl,
    Executable,
}

/// Discovers standard League of Legends Replay directories for the `.rofl` picker.
pub fn default_rofl_initial_dir() -> Option<PathBuf> {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let docs = PathBuf::from(&profile)
            .join("Documents")
            .join("League of Legends")
            .join("Replays");
        if docs.is_dir() {
            return Some(docs);
        }
        let one_drive = PathBuf::from(&profile)
            .join("OneDrive")
            .join("Documents")
            .join("League of Legends")
            .join("Replays");
        if one_drive.is_dir() {
            return Some(one_drive);
        }
    }
    None
}

/// Runs the native Windows `IFileOpenDialog` on a clean STA thread and returns selected paths.
pub fn run_picker(kind: DialogKind, initial_dir: Option<PathBuf>) -> Vec<String> {
    let handle = std::thread::Builder::new()
        .name("gc-win-dialog".to_string())
        .spawn(move || run_dialog_sta(kind, initial_dir.as_deref(), false).unwrap_or_default());
    match handle {
        Ok(h) => h.join().unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
pub fn run_dialog_sta(
    kind: DialogKind,
    initial_dir: Option<&std::path::Path>,
    dry_run: bool,
) -> Result<Vec<String>, String> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST,
        FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    unsafe {
        let hr_init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let should_uninit = hr_init.is_ok();

        struct ComGuard(bool);
        impl Drop for ComGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }
        let _guard = ComGuard(should_uninit);

        let dlg: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("CoCreateInstance(FileOpenDialog) failed: {e}"))?;

        let existing_opts = dlg
            .GetOptions()
            .map_err(|e| format!("GetOptions failed: {e}"))?;

        let (new_opts, title_str, ok_label, filters): (
            _,
            &str,
            Option<&str>,
            Vec<(&str, &str)>,
        ) = match kind {
            DialogKind::Folder => (
                existing_opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
                "选择游戏历史截图 / 录像目录",
                Some("选择此文件夹"),
                vec![],
            ),
            DialogKind::Videos => (
                existing_opts | FOS_ALLOWMULTISELECT | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST,
                "选择已保存的游戏录像（支持多选）",
                None,
                vec![
                    (
                        "游戏录像文件 (*.mp4;*.mkv;*.mov;*.webm;*.avi;*.flv;*.ts)",
                        "*.mp4;*.mkv;*.mov;*.webm;*.avi;*.flv;*.ts;*.m4v",
                    ),
                    ("所有文件 (*.*)", "*.*"),
                ],
            ),
            DialogKind::Rofl => (
                existing_opts | FOS_ALLOWMULTISELECT | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST,
                "选择《英雄联盟》本地回放文件 (.rofl，支持多选)",
                None,
                vec![
                    ("英雄联盟回放文件 (*.rofl)", "*.rofl"),
                    ("所有文件 (*.*)", "*.*"),
                ],
            ),
            DialogKind::Executable => (
                existing_opts | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST,
                "选择游戏或平台启动器程序",
                None,
                vec![
                    (
                        "可执行程序 / 快捷方式 (*.exe;*.lnk;*.bat;*.cmd;*.url)",
                        "*.exe;*.lnk;*.bat;*.cmd;*.url",
                    ),
                    ("所有文件 (*.*)", "*.*"),
                ],
            ),
        };

        dlg.SetOptions(new_opts)
            .map_err(|e| format!("SetOptions failed: {e}"))?;

        let title_w = to_wide_null(title_str);
        let _ = dlg.SetTitle(PCWSTR(title_w.as_ptr()));

        if let Some(ok_str) = ok_label {
            let ok_w = to_wide_null(ok_str);
            let _ = dlg.SetOkButtonLabel(PCWSTR(ok_w.as_ptr()));
        }

        // Keep wide filter strings alive across SetFileTypes call
        let wide_filters: Vec<(Vec<u16>, Vec<u16>)> = filters
            .iter()
            .map(|(name, spec)| (to_wide_null(name), to_wide_null(spec)))
            .collect();
        if !wide_filters.is_empty() {
            let specs: Vec<COMDLG_FILTERSPEC> = wide_filters
                .iter()
                .map(|(n, s)| COMDLG_FILTERSPEC {
                    pszName: PCWSTR(n.as_ptr()),
                    pszSpec: PCWSTR(s.as_ptr()),
                })
                .collect();
            let _ = dlg.SetFileTypes(&specs);
        }

        if let Some(dir) = initial_dir {
            if dir.is_dir() {
                let dir_w = to_wide_null(&dir.to_string_lossy());
                if let Ok(item) =
                    SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(dir_w.as_ptr()), None)
                {
                    let _ = dlg.SetFolder(&item);
                }
            }
        }

        if dry_run {
            return Ok(vec!["DRY_RUN_OK".to_string()]);
        }

        let owner = GetForegroundWindow();
        if dlg.Show(Some(owner)).is_err() {
            // Cancelled by user (HRESULT_CANCELLED)
            return Ok(Vec::new());
        }

        let extract_item_path = |item: &IShellItem| -> Option<String> {
            let psz: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            if psz.is_null() {
                return None;
            }
            let s = psz.to_string().ok();
            CoTaskMemFree(Some(psz.0 as *const _));
            s.filter(|v| !v.is_empty())
        };

        let mut paths = Vec::new();
        match kind {
            DialogKind::Folder | DialogKind::Executable => {
                if let Ok(item) = dlg.GetResult() {
                    if let Some(p) = extract_item_path(&item) {
                        paths.push(p);
                    }
                }
            }
            DialogKind::Videos | DialogKind::Rofl => {
                if let Ok(items) = dlg.GetResults() {
                    if let Ok(count) = items.GetCount() {
                        for idx in 0..count {
                            if let Ok(item) = items.GetItemAt(idx) {
                                if let Some(p) = extract_item_path(&item) {
                                    paths.push(p);
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(paths)
    }
}

#[cfg(not(windows))]
pub fn run_dialog_sta(
    _kind: DialogKind,
    _initial_dir: Option<&std::path::Path>,
    dry_run: bool,
) -> Result<Vec<String>, String> {
    if dry_run {
        Ok(vec!["DRY_RUN_OK".to_string()])
    } else {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn com_file_open_dialog_initializes_cleanly_for_all_kinds() {
        for kind in [
            DialogKind::Folder,
            DialogKind::Videos,
            DialogKind::Rofl,
            DialogKind::Executable,
        ] {
            let res = std::thread::spawn(move || run_dialog_sta(kind, None, true))
                .join()
                .unwrap()
                .expect("COM dialog dry-run should succeed");
            assert_eq!(res, vec!["DRY_RUN_OK".to_string()]);
        }
    }
}
