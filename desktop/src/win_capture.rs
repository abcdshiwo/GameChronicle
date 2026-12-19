//! Native Rust Win32 window enumeration (`GET /api/windows`) and anti-cheat-safe
//! live preview snapshot capture (`GET /api/windows/{hwnd}/preview`).
//!
//! Runs natively without Python GIL overhead, matching `app/capture.py`'s exact JSON schema,
//! ignore lists, anti-cheat passive-capture guarantee, and 840x500 JPEG quality-80 output.

use std::collections::HashSet;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct WindowEntry {
    pub hwnd: isize,
    pub title: String,
    pub exe_name: String,
    pub pid: u32,
    pub width: i32,
    pub height: i32,
    pub is_foreground: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct CropMargins {
    pub top: f32,
    pub bottom: f32,
    pub left: f32,
    pub right: f32,
}

impl CropMargins {
    pub fn from_query(query: Option<&str>) -> Self {
        let mut out = Self::default();
        let Some(q) = query else { return out };
        for pair in q.split('&') {
            let Some((k, v)) = pair.split_once('=') else {
                continue;
            };
            let val = v.parse::<f32>().unwrap_or(0.0).clamp(0.0, 0.45);
            match k {
                "top" => out.top = val,
                "bottom" => out.bottom = val,
                "left" => out.left = val,
                "right" => out.right = val,
                _ => {}
            }
        }
        out
    }
}

const IGNORED_EXES: &[&str] = &[
    "explorer.exe",
    "applicationframehost.exe",
    "shellexperiencehost.exe",
    "searchhost.exe",
    "startmenuexperiencehost.exe",
    "textinputhost.exe",
    "lockapp.exe",
    "systemsettings.exe",
    "taskmgr.exe",
    "nvidia overlay.exe",
    "gamechronicle.exe",
];

const IGNORED_TITLES: &[&str] = &[
    "program manager",
    "windows input experience",
    "default ime",
    "msctfime ui",
    "settings",
    "microsoft text input application",
];

const ANTICHEAT_KEYWORDS: &[&str] = &[
    "valorant",
    "league of legends",
    "英雄联盟",
    "无畏契约",
    "counter-strike",
    "cs2",
    "csgo",
    "apex legends",
    "pubg",
    "overwatch",
    "dota 2",
    "fortnite",
    "naraka",
    "永劫无间",
    "delta force",
    "三角洲",
    "rainbow six",
    "escape from tarkov",
    "call of duty",
    "battlefield",
    "ea sports fc",
    "fifa",
    "genshin",
    "原神",
    "star rail",
    "星穹铁道",
    "zenless",
    "绝区零",
    "wuthering",
    "鸣潮",
    "crossfire",
    "穿越火线",
    "battleye",
    "vanguard",
    "anticheat",
    "easyanticheat",
    "riotclient",
];

const ANTICHEAT_EXES: &[&str] = &[
    "league of legends.exe",
    "valorant-win64-shipping.exe",
    "cs2.exe",
    "r5apex.exe",
    "r5apex_dx12.exe",
    "tslgame.exe",
    "overwatch.exe",
    "dota2.exe",
    "fortniteclient-win64-shipping.exe",
    "narakabladepoint.exe",
    "deltaforceclient-win64-shipping.exe",
    "yuanshen.exe",
    "genshinimpact.exe",
    "starrail.exe",
    "zenlesszonezero.exe",
    "client-win64-shipping.exe",
];

/// Conservative anti-cheat check matching `app/config.py::is_anticheat_protected_game`.
/// Protected games NEVER receive `PrintWindow` (strictly passive desktop DC grab only).
pub fn is_anticheat_protected(title: &str, exe_name: &str) -> bool {
    let tl = title.trim().to_ascii_lowercase();
    let el = exe_name.trim().to_ascii_lowercase();
    if ANTICHEAT_EXES.iter().any(|&x| x == el) {
        return true;
    }
    if ANTICHEAT_KEYWORDS
        .iter()
        .any(|kw| tl.contains(kw) || el.contains(kw))
    {
        return true;
    }
    let stem = el.strip_suffix(".exe").unwrap_or(&el);
    stem.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| matches!(tok, "eac" | "ace" | "be" | "sguard" | "sguard64" | "vanguard"))
}

/// Lists visible top-level windows with exe names (matching `app/capture.py::list_running_windows`).
#[cfg(windows)]
pub fn list_running_windows(include_shell: bool, exclude_pid: Option<u32>) -> Vec<WindowEntry> {
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows_core::BOOL;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible,
    };

    struct CollectCtx {
        include_shell: bool,
        my_pid: u32,
        exclude_pid: Option<u32>,
        fg_hwnd: isize,
        seen: HashSet<(String, String)>,
        results: Vec<WindowEntry>,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut CollectCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if is_window_cloaked(hwnd) {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len as usize) + 2];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize])
            .trim()
            .to_string();
        if title.is_empty() {
            return BOOL(1);
        }
        let title_l = title.to_lowercase();
        if !ctx.include_shell && IGNORED_TITLES.iter().any(|&t| t == title_l) {
            return BOOL(1);
        }

        let Some((left, top, right, bottom)) = get_window_rect(hwnd) else {
            return BOOL(1);
        };
        let w = right - left;
        let h = bottom - top;
        if w < 180 || h < 120 {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.my_pid || ctx.exclude_pid == Some(pid) {
            return BOOL(1);
        }
        let Some(exe) = get_process_exe_name(pid) else {
            return BOOL(1);
        };
        let exe_l = exe.to_lowercase();
        if !ctx.include_shell && IGNORED_EXES.iter().any(|&e| e == exe_l) {
            return BOOL(1);
        }

        let key = (exe_l, title.clone());
        if !ctx.seen.insert(key) {
            return BOOL(1);
        }

        let raw_hwnd = hwnd.0 as isize;
        ctx.results.push(WindowEntry {
            hwnd: raw_hwnd,
            title,
            exe_name: exe,
            pid,
            width: w,
            height: h,
            is_foreground: raw_hwnd == ctx.fg_hwnd,
        });
        BOOL(1)
    }

    unsafe {
        let fg_hwnd = GetForegroundWindow().0 as isize;
        let mut ctx = CollectCtx {
            include_shell,
            my_pid: std::process::id(),
            exclude_pid,
            fg_hwnd,
            seen: HashSet::new(),
            results: Vec::new(),
        };
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut CollectCtx as isize));
        ctx.results.sort_by(|a, b| {
            (!a.is_foreground)
                .cmp(&(!b.is_foreground))
                .then_with(|| a.exe_name.to_lowercase().cmp(&b.exe_name.to_lowercase()))
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        ctx.results
    }
}

#[cfg(not(windows))]
pub fn list_running_windows(_include_shell: bool, _exclude_pid: Option<u32>) -> Vec<WindowEntry> {
    Vec::new()
}

/// Captures a live preview thumbnail (max 840x500, JPEG quality 80) for `raw_hwnd`.
#[cfg(windows)]
pub fn capture_window_preview_jpeg(raw_hwnd: isize, crop: CropMargins) -> Option<Vec<u8>> {
    use image::codecs::jpeg::JpegEncoder;
    use image::imageops::{crop_imm, resize, FilterType};
    use image::RgbImage;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
    };

    let hwnd = HWND(raw_hwnd as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
    }
    let (left, top, right, bottom) = get_window_rect(hwnd)?;
    let w = (right - left).clamp(0, 7680);
    let h = (bottom - top).clamp(0, 4320);
    if w < 16 || h < 16 {
        return None;
    }

    // Determine anti-cheat safety before deciding whether PrintWindow is permitted
    let (title, exe_name) = unsafe {
        let len = GetWindowTextLengthW(hwnd);
        let title = if len > 0 {
            let mut b = vec![0u16; (len as usize) + 2];
            let n = GetWindowTextW(hwnd, &mut b);
            String::from_utf16_lossy(&b[..n.max(0) as usize])
        } else {
            String::new()
        };
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let exe = get_process_exe_name(pid).unwrap_or_default();
        (title, exe)
    };
    let allow_pw = !is_anticheat_protected(&title, &exe_name);

    // Prefer PrintWindow for normal/OBS/emulator windows; fall back to passive desktop DC grab.
    let rgb_pixels = if allow_pw {
        capture_via_printwindow(hwnd, w, h)
            .filter(|buf| !is_mostly_black(buf))
            .or_else(|| capture_via_desktop_dc(left, top, w, h))
    } else {
        capture_via_desktop_dc(left, top, w, h)
    }?;

    let full_img = RgbImage::from_raw(w as u32, h as u32, rgb_pixels)?;

    // Apply optional OBS crop margins
    let (cw, ch) = (full_img.width(), full_img.height());
    let x0 = ((cw as f32) * crop.left).round() as u32;
    let x1 = cw.saturating_sub(((cw as f32) * crop.right).round() as u32);
    let y0 = ((ch as f32) * crop.top).round() as u32;
    let y1 = ch.saturating_sub(((ch as f32) * crop.bottom).round() as u32);

    let cropped = if x1 > x0 + 8 && y1 > y0 + 8 && (x0 > 0 || y0 > 0 || x1 < cw || y1 < ch) {
        crop_imm(&full_img, x0, y0, x1 - x0, y1 - y0).to_image()
    } else {
        full_img
    };

    // Scale to fit within 840x500 preserving aspect ratio (matches app/server.py thumbnail())
    let (tw, th) = fit_within(cropped.width(), cropped.height(), 840, 500);
    let final_img = if tw != cropped.width() || th != cropped.height() {
        resize(&cropped, tw, th, FilterType::Triangle)
    } else {
        cropped
    };

    let mut jpeg_bytes = Vec::with_capacity(48 * 1024);
    let mut enc = JpegEncoder::new_with_quality(&mut jpeg_bytes, 80);
    enc.encode(
        final_img.as_raw(),
        final_img.width(),
        final_img.height(),
        image::ExtendedColorType::Rgb8,
    )
    .ok()?;
    Some(jpeg_bytes)
}

#[cfg(not(windows))]
pub fn capture_window_preview_jpeg(_raw_hwnd: isize, _crop: CropMargins) -> Option<Vec<u8>> {
    None
}

fn fit_within(w: u32, h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    if w <= max_w && h <= max_h {
        return (w.max(1), h.max(1));
    }
    let scale = (max_w as f64 / w as f64).min(max_h as f64 / h as f64);
    (
        ((w as f64 * scale).round() as u32).max(1),
        ((h as f64 * scale).round() as u32).max(1),
    )
}

fn is_mostly_black(rgb: &[u8]) -> bool {
    if rgb.len() < 30 {
        return true;
    }
    let pixels = rgb.len() / 3;
    let step = (pixels / 64).max(1);
    let mut non_black = 0usize;
    let mut i = 0;
    while i < pixels {
        let base = i * 3;
        if rgb[base] > 6 || rgb[base + 1] > 6 || rgb[base + 2] > 6 {
            non_black += 1;
            if non_black >= 3 {
                return false;
            }
        }
        i += step;
    }
    true
}

#[cfg(windows)]
fn is_window_cloaked(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    let mut cloaked: u32 = 0;
    unsafe {
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
        {
            return cloaked != 0;
        }
    }
    false
}

#[cfg(windows)]
fn get_window_rect(hwnd: windows::Win32::Foundation::HWND) -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    unsafe {
        let mut r = RECT::default();
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut r as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
            && (r.right - r.left) > 0
            && (r.bottom - r.top) > 0
        {
            return Some((r.left, r.top, r.right, r.bottom));
        }
        if GetWindowRect(hwnd, &mut r).is_ok() && (r.right - r.left) > 0 && (r.bottom - r.top) > 0 {
            return Some((r.left, r.top, r.right, r.bottom));
        }
    }
    None
}

#[cfg(windows)]
fn get_process_exe_name(pid: u32) -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        std::path::Path::new(&full)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    }
}

#[cfg(windows)]
fn capture_via_printwindow(hwnd: windows::Win32::Foundation::HWND, w: i32, h: i32) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};

    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.is_invalid() {
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(screen_dc, w, h);
        if bmp.is_invalid() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let old = SelectObject(mem_dc, bmp.into());
        // PW_RENDERFULLCONTENT = 0x2
        let ok = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(2)).as_bool()
            || PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(0)).as_bool();
        let rgb = if ok {
            extract_rgb_from_bitmap(mem_dc, bmp, w, h)
        } else {
            None
        };
        let _ = SelectObject(mem_dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        rgb
    }
}

#[cfg(windows)]
fn capture_via_desktop_dc(left: i32, top: i32, w: i32, h: i32) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        ReleaseDC, SelectObject, SRCCOPY,
    };

    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.is_invalid() {
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(screen_dc, w, h);
        if bmp.is_invalid() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let old = SelectObject(mem_dc, bmp.into());
        let ok = BitBlt(mem_dc, 0, 0, w, h, Some(screen_dc), left, top, SRCCOPY).is_ok();
        let rgb = if ok {
            extract_rgb_from_bitmap(mem_dc, bmp, w, h)
        } else {
            None
        };
        let _ = SelectObject(mem_dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        rgb
    }
}

#[cfg(windows)]
unsafe fn extract_rgb_from_bitmap(
    dc: windows::Win32::Graphics::Gdi::HDC,
    bmp: windows::Win32::Graphics::Gdi::HBITMAP,
    w: i32,
    h: i32,
) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        GetDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let pixel_count = (w as usize).checked_mul(h as usize)?;
    let mut bgra = vec![0u8; pixel_count.checked_mul(4)?];
    let lines = GetDIBits(
        dc,
        bmp,
        0,
        h as u32,
        Some(bgra.as_mut_ptr() as *mut _),
        &mut bmi,
        DIB_RGB_COLORS,
    );
    if lines == 0 {
        return None;
    }

    let mut rgb = Vec::with_capacity(pixel_count * 3);
    for chunk in bgra.chunks_exact(4) {
        rgb.push(chunk[2]); // R
        rgb.push(chunk[1]); // G
        rgb.push(chunk[0]); // B
    }
    Some(rgb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_anticheat_protected_games_conservatively() {
        assert!(is_anticheat_protected("League of Legends (TM) Client", "League of Legends.exe"));
        assert!(is_anticheat_protected("VALORANT", "VALORANT-Win64-Shipping.exe"));
        assert!(is_anticheat_protected("Counter-Strike 2", "cs2.exe"));
        assert!(is_anticheat_protected("Some Game", "sguard64.exe"));
        assert!(!is_anticheat_protected("OBS 30.2 - Profile", "obs64.exe"));
        assert!(!is_anticheat_protected("Dolphin 2409 | Zelda", "Dolphin.exe"));
    }

    #[test]
    fn parses_and_clamps_crop_query_margins() {
        let c = CropMargins::from_query(Some("top=0.1&bottom=0.9&left=-0.2&right=0.05"));
        assert!((c.top - 0.1).abs() < 1e-5);
        assert!((c.bottom - 0.45).abs() < 1e-5);
        assert!((c.left - 0.0).abs() < 1e-5);
        assert!((c.right - 0.05).abs() < 1e-5);
    }

    #[test]
    fn fits_thumbnail_preserving_aspect_ratio() {
        assert_eq!(fit_within(1920, 1080, 840, 500), (840, 473));
        assert_eq!(fit_within(640, 480, 840, 500), (640, 480));
        assert_eq!(fit_within(1000, 2000, 840, 500), (250, 500));
    }

    #[test]
    fn enumerates_windows_cleanly_on_windows() {
        // Smoke test: never panics and returns valid entries
        let wins = list_running_windows(false, None);
        for w in &wins {
            assert!(w.width >= 180 && w.height >= 120);
            assert!(!w.title.is_empty());
            assert!(!w.exe_name.is_empty());
        }
    }
}
