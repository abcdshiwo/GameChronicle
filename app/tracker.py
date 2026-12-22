"""Background game tracker, per-game interval auto-capture, and Win32 global highlight hotkey."""
from __future__ import annotations

import ctypes
import ctypes.wintypes
import os
import re
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

import psutil
import win32process

from app import capture, config, db, perf_monitor
from app.config import SCREENSHOTS_DIR

WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000
HOTKEY_ID = 0x4743  # 'GC'


def _parse_hotkey(spec: str) -> tuple[int, int] | None:
    """Parse strings like 'Ctrl+Alt+S' or 'Ctrl+Shift+F12' to (modifiers, vk)."""
    if not spec:
        return None
    parts = [p.strip().upper() for p in spec.replace("-", "+").split("+") if p.strip()]
    if not parts:
        return None
    mods = MOD_NOREPEAT
    vk = 0
    for p in parts:
        if p in ("CTRL", "CONTROL"):
            mods |= MOD_CONTROL
        elif p == "ALT":
            mods |= MOD_ALT
        elif p == "SHIFT":
            mods |= MOD_SHIFT
        elif p in ("WIN", "SUPER"):
            mods |= MOD_WIN
        elif len(p) == 1 and ("A" <= p <= "Z" or "0" <= p <= "9"):
            vk = ord(p)
        elif p.startswith("F") and p[1:].isdigit():
            n = int(p[1:])
            if 1 <= n <= 24:
                vk = 0x6F + n  # VK_F1 = 0x70
        elif p == "PRINTSCREEN":
            vk = 0x2C
        elif p == "INSERT":
            vk = 0x2D
    return (mods, vk) if vk else None


_ERROR_OR_BLOCKER_TITLE_RE = re.compile(
    r"(?:^|\b)(?:error|fatal\s*error|crash(?:\s*reporter)?|bugsplat|exception|warning|failed|missing\s*bios|"
    r"cannot\s+open|does\s+not\s+exist|updater|patching|first[\s-]time\s+setup|directx|vcredist|"
    r"easy\s*anti-?cheat|battleye\s*launcher|riot\s*vanguard|crashpad)(?:\b|$)|"
    r"(?:错误|报错|崩溃|异常|警告|无法启动|启动失败|未响应|更新程序|检查更新|正在安装|依赖安装)",
    re.I,
)

_CRASH_HELPER_EXES = {
    "crashreportclient.exe",
    "crashreporter.exe",
    "unitycrashhandler64.exe",
    "unitycrashhandler32.exe",
    "bssndrpt.exe",
    "bssndrpt64.exe",
    "bugsplathd.exe",
    "bugsplathd64.exe",
    "werfault.exe",
}

_NON_GAME_FALLBACK_EXES = {
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "vivaldi.exe",
    "explorer.exe",
    "code.exe",
    "antigravity ide.exe",
    "cursor.exe",
    "devenv.exe",
    "pycharm64.exe",
    "steam.exe",
    "steamwebhelper.exe",
    "epicgameslauncher.exe",
    "galaxyclient.exe",
    "eadesktop.exe",
    "upc.exe",
    "battle.net.exe",
    "wegame.exe",
    "riotclientux.exe",
    "discord.exe",
    "wechat.exe",
    "weixin.exe",
    "qq.exe",
    "telegram.exe",
    "obs64.exe",
    "obs32.exe",
    "python.exe",
    "pythonw.exe",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "windowsterminal.exe",
    "notepad.exe",
    "notepad++.exe",
    "taskmgr.exe",
    "applicationframehost.exe",
}

_PURE_CONSOLE_PLATFORMS = frozenset({"Switch / NS2", "PlayStation", "掌机实机"})


def _canon_title_for_track(s: str) -> str:
    cleaned = (s or "").replace("™", "").replace("®", "").replace("©", "")
    return re.sub(r"[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+", "", cleaned.lower())

_EMU_TELEMETRY_RE = re.compile(
    r"(?:\bfps\s*[:=]|\bvps\s*[:=]|\bee\s*[:=]|\bgs\s*[:=]|\bspeed\s*[:=]|\bjit(?:64|arm)\b|"
    r"\b(?:vulkan|d3d1[12]|direct3d|opengl|hle|lle)\b.*\|"
    r"|\[(?:SLUS|SLPS|SLES|SCUS|SCPS|SCES|SLPM|ULUS|ULES|ULJM|NPJB|NPUH|BLUS|BLES|BCUS|BCES|0100)[A-Z0-9\-]*\]|"
    r"\([A-Z]{2,4}[A-Z0-9]{2,}\))",
    re.I,
)

# Settings / Config / Controller / Debugger / Open-ROM / Shader-Cache dialogs owned by an emulator PID (NEVER capture these as gameplay!)
_EMU_DIALOG_TITLE_RE = re.compile(
    r"(?:^|\b)(?:settings?|config(?:uration)?|preferences?|options?|properties|controllers?|gamepad|input\s+config|"
    r"graphics(?:\s+config|\s+settings)?|audio(?:\s+config|\s+settings)?|hotkeys?|cheats?|memory\s*cards?|"
    r"debugger|disassembler|register|log(?:\s+viewer|\s+window)?|console\s+log|about\s+|select\s+(?:a\s+)?(?:rom|iso|file|folder|game)|"
    r"open\s+(?:file|rom|iso|image)|bios\s+selection|firmware|install\s+(?:firmware|pkg|dlc)|"
    r"compiling\s+shaders?|shader\s+cache|building\s+pipelines?|no\s+game\s+running)(?:\b|$)|"
    r"(?:图形设置|图形配置|显示设置|音频设置|控制器|手柄设置|按键设置|快捷键|首选项|系统设置|常规设置|高级设置|"
    r"属性|金手指|作弊码|记忆卡|内存卡|调试器|日志|打开文件|打开\s*ROM|选择文件|选择目录|安装固件|关于\s*|"
    r"正在编译着色器|着色器缓存|没有正在运行的游戏|无运行中游戏|游戏列表)",
    re.I,
)

_EMU_SHELL_NOISE_RE = re.compile(
    r"\b(?:pcsx2(?:\s*qt)?|duckstation|dolphin(?:\s*emulator)?|ppsspp|rpcs3|citra|lime3ds|azahar|"
    r"ryujinx|yuzu|suyu|eden|citron|sudachi|cemu|flycast|xenia|canary|xemu|mgba|desmume|melonds|retroarch|"
    r"snes9x|bsnes|mesen|fceux|nestopia|punes|project64|ares|simple64|rmg|gopher64|bizhawk|emuhawk|sameboy|bgb|"
    r"medsat|kronos|ymir|ssf|mednafen|redream|vita3k|shadps4|fbneo|mame|hbmame|epsxe|vba-?m|blastem|fusion|"
    r"emulator|emu|"
    r"nightly|stable|beta|alpha|dev|debug|release|ltcg|qt6?|sdl2?|gtk|avx2|avx|sse4|sse2|x64|x86|arm64|"
    r"64-?bit|win64|win32|msvc|windows|official|master|main|head|git|build|rev|pr-\d+|r\d+|"
    r"v?\d+(?:[._-]\d+)*[a-z]?|g?[0-9a-f]{7,12}(?=\b)|no\s+games|game\s+list)\b",
    re.I,
)


def _is_error_or_blocker_title(title: str) -> bool:
    t = (title or "").strip()
    if not t:
        return False
    return bool(_ERROR_OR_BLOCKER_TITLE_RE.search(t))


def _find_pid_error_dialog(pid: int, windows: list[dict[str, Any]]) -> str:
    """Return title of any visible Error/Crash/Blocker modal dialog belonging to `pid` (empty if healthy)."""
    if not pid:
        return ""
    for w in windows:
        if int(w.get("pid") or 0) == int(pid) and _is_error_or_blocker_title(w.get("title") or ""):
            return str(w.get("title") or "Error")
    # Also inspect small MessageBox/Qt dialogs omitted by list_running_windows's 180x120 filter
    for d in capture.list_visible_dialogs_for_pid(int(pid)):
        if _is_error_or_blocker_title(d.get("title") or ""):
            return str(d.get("title") or "Error")
    return ""


def _is_emulator_idle_shell(exe_l: str, title: str, hwnd: int = 0) -> bool:
    """Return True if an emulator window is idle on its ROM browser OR is a config/settings/log dialog (no gameplay!)."""
    if config.match_known_emulator_exe(exe_l) is None:
        return False
    t = (title or "").strip()
    if not t:
        return True
    if _is_error_or_blocker_title(t) or _EMU_DIALOG_TITLE_RE.search(t):
        return True
    if hwnd and capture.is_window_fullscreen(hwnd):
        return False
    if _EMU_TELEMETRY_RE.search(t):
        return False
    # Strip emulator brand, version/YYMM-patch numbers (e.g. "Dolphin 2606-13"), build flags & separators.
    # Require >= 2 non-digit meaningful characters (actual game title) so bare version/date titles ALWAYS count as idle!
    stripped = _EMU_SHELL_NOISE_RE.sub(" ", t)
    stripped = re.sub(r"[\s\-–—|:;/\\()\[\]{},._+~0-9]+", "", stripped)
    return len(stripped) < 2


def _pick_best_emulator_render_window(
    pid: int,
    windows: list[dict[str, Any]],
    fallback_win: dict[str, Any],
) -> dict[str, Any]:
    """When a multi-window emulator (Dolphin, RPCS3, PCSX2, Vita3K, BizHawk) owns BOTH a GUI/settings window
    AND a live game render viewport under the same PID, ALWAYS pick the actual Game Render Viewport!"""
    if not pid or not windows:
        return fallback_win
    cands: list[tuple[int, dict[str, Any]]] = []
    for w in windows:
        if int(w.get("pid") or 0) != int(pid):
            continue
        if not _is_valid_main_game_window(w):
            continue
        ex = (w.get("exe_name") or "").lower()
        ttl = str(w.get("title") or "")
        hw = int(w.get("hwnd") or 0)
        if _is_emulator_idle_shell(ex, ttl, hw):
            continue
        score = 0
        if _EMU_TELEMETRY_RE.search(ttl):
            score += 120
        if hw and capture.is_window_fullscreen(hw):
            score += 90
        if w.get("is_foreground"):
            score += 20
        area = int(w.get("width") or 0) * int(w.get("height") or 0)
        score += min(60, area // 40000)
        cands.append((score, w))
    if not cands:
        return fallback_win
    cands.sort(key=lambda pair: pair[0], reverse=True)
    return cands[0][1]


def _is_valid_main_game_window(w: dict[str, Any]) -> bool:
    """Reject tiny splash screens / crash handlers / modal error popups as main game windows."""
    exe_l = (w.get("exe_name") or "").lower()
    if exe_l in _CRASH_HELPER_EXES:
        return False
    title = (w.get("title") or "").strip()
    if _is_error_or_blocker_title(title):
        return False
    width = int(w.get("width") or 0)
    height = int(w.get("height") or 0)
    if width > 0 and height > 0 and (width < 420 or height < 260):
        return False
    return True


def _is_valid_emulator_keyword(kw: str) -> bool:
    """Reject pure-numeric short ROM stems ('1', '22', '001', '192') and 1-2 char ASCII strings that
    falsely match shared emulator window titles like 'RetroArch Beetle Saturn 1.29.0'."""
    s = str(kw or "").strip()
    if not s:
        return False
    compact = re.sub(r"[\s_\-]+", "", s)
    if not compact:
        return False
    if compact.isdigit() and len(compact) <= 3:
        return False
    if re.search(r"[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]", compact):
        return len(compact) >= 2
    return len(compact) >= 3


def _match_window_to_game(game: dict[str, Any], exe_name: str, title: str) -> bool:
    """Match a window/process against a game's process_names and window_keywords.

    - If BOTH process_names and window_keywords are configured (e.g. an emulator + ROM title),
      BOTH must match so one emulator can cleanly separate multiple games!
    - For shared emulator executables, short/pure-numeric keywords ('1', '001', '22') are ignored
      so version numbers in RetroArch/Dolphin titles never hijack unrelated games.
    - If only process_names is set, match exe_name (case-insensitive) — never for shared emulators without keywords.
    - If only window_keywords is set, match title substring (case-insensitive).
    """
    procs = [p.lower() for p in game.get("process_names") or [] if p]
    raw_kws = [str(k).strip() for k in game.get("window_keywords") or [] if str(k).strip()]
    if not procs and not raw_kws:
        return False

    exe_l = (exe_name or "").lower()
    title_l = (title or "").lower()
    is_shared_emu = config.match_known_emulator_exe(exe_l) is not None
    kws = [k.lower() for k in raw_kws if (not is_shared_emu or _is_valid_emulator_keyword(k))]
    if is_shared_emu and not kws:
        return False

    proc_ok = (exe_l in procs) if procs else True
    kw_ok = any(k in title_l for k in kws) if kws else True
    return proc_ok and kw_ok


class GameTracker:
    """Singleton background tracker that records sessions and auto-captures frames."""

    GRACE_MISSING_SECONDS = 12
    GRACE_EMU_LOBBY_SECONDS = 4
    POLL_SECONDS = 2.0
    WARMUP_SECONDS = 8.0

    def __init__(self, on_session_ended: Callable[[int], None] | None = None) -> None:
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._paused = False
        self._thread: threading.Thread | None = None
        self._hotkey_thread: threading.Thread | None = None
        self._hotkey_tid: int = 0
        self._hotkey_registered: str = ""
        self._on_session_ended = on_session_ended
        self._dir_exe_cache: dict[str, tuple[float, set[str]]] = {}

        # Active session runtime state
        self._active_game: dict[str, Any] | None = None
        self._active_session_id: int | None = None
        self._active_edition_id: int | None = None
        self._active_edition_label: str = ""
        self._active_pegasus_root: str = ""
        self._active_pegasus_rom: str = ""
        self._active_session_start_wall: int = 0
        self._unmatched_emulator: dict[str, Any] | None = None
        # Pending launch confirmation state (prevents recording failed launches / error popups / idle emulators)
        self._pending_game: dict[str, Any] | None = None
        self._pending_edition_id: int | None = None
        self._pending_edition_label: str = ""
        self._pending_pegasus_root: str = ""
        self._pending_pegasus_rom: str = ""
        self._pending_hwnd: int = 0
        self._pending_pid: int = 0
        self._pending_since_mono: float = 0.0
        self._pending_missed_ticks: int = 0
        # Authoritative hints registered by game_launcher.launch_game() (PID / ROM path / Pegasus root)
        self._launch_hints: list[dict[str, Any]] = []
        self._session_start_mono: float = 0.0
        self._last_flush_mono: float = 0.0
        self._last_capture_mono: float = 0.0
        self._last_dhash: str = ""
        self._missing_since_mono: float | None = None
        self._unfocused_since_mono: float | None = None
        self._manual_session: bool = False
        self._manual_bound_hwnd: int = 0
        self._manual_bound_title: str = ""

        # Live telemetry counters
        self._session_captures: int = 0
        self._session_highlights: int = 0
        self._session_dedup_skipped: int = 0
        self._last_capture_at: str = ""
        self._last_event: str = "等待游戏启动..."
        self._last_ended_session: dict[str, Any] | None = None
        self._last_matched_hwnd: int = 0
        self._last_matched_pid: int = 0
        self._perf_collector: perf_monitor.SessionPerfCollector | None = None
        self._lol_collector: Any = None
        # Lightweight 20s-TTL game list snapshot cache (avoids running 5MB db.list_games() every 2s!)
        self._games_cache: list[dict[str, Any]] = []
        self._games_cache_ts: float = 0.0
        self._last_window_exes: set[str] = set()
        self._cmdline_cache: dict[int, tuple[float, list[str]]] = {}

    def is_game_running(self) -> bool:
        """Fast lock-only check (0 DB queries) used by RinneIdleBaker to pause GPU baking while gaming."""
        with self._lock:
            return self._active_session_id is not None or self._pending_game is not None

    def invalidate_games_cache(self) -> None:
        with self._lock:
            self._games_cache_ts = 0.0

    def register_launched_game(
        self,
        game_id: int,
        pid: int = 0,
        exe_name: str = "",
        rom_path: str = "",
        edition_id: int | None = None,
        pegasus_root: str = "",
    ) -> None:
        """Register an authoritative game launch initiated from GameChronicle so shared emulators
        (e.g. RetroArch running numeric Pegasus ROMs like 192.chd) bind to the exact launched game
        and sync completed session playtime back to Pegasus G stats.db."""
        rom_norm = os.path.normcase(os.path.normpath(str(rom_path).strip('"'))) if rom_path else ""
        hint = {
            "game_id": int(game_id),
            "pid": int(pid or 0),
            "exe_name": str(exe_name or "").strip().lower(),
            "rom_path": str(rom_path or "").strip(),
            "rom_norm": rom_norm,
            "edition_id": int(edition_id) if edition_id is not None else None,
            "pegasus_root": str(pegasus_root or "").strip(),
            "ts": time.monotonic(),
        }
        with self._lock:
            self._prune_launch_hints_locked()
            self._launch_hints.append(hint)
            if len(self._launch_hints) > 16:
                self._launch_hints = self._launch_hints[-16:]

    def _prune_launch_hints_locked(self) -> None:
        now_m = time.monotonic()
        kept: list[dict[str, Any]] = []
        for h in self._launch_hints:
            age = now_m - float(h.get("ts") or 0.0)
            hp = int(h.get("pid") or 0)
            if hp > 0:
                if psutil.pid_exists(hp):
                    kept.append(h)
                elif age < 15.0:
                    kept.append(h)
            elif age < 90.0:
                kept.append(h)
        self._launch_hints = kept

    def _find_launch_hint(
        self,
        pid: int,
        exe_l: str,
        cmd_rom_norms: set[str],
    ) -> dict[str, Any] | None:
        with self._lock:
            self._prune_launch_hints_locked()
            hints = list(reversed(self._launch_hints))
        if not hints:
            return None
        # 1. Exact spawned PID match (100% authoritative for the entire process lifetime)
        if pid > 0:
            for h in hints:
                if h["pid"] == pid:
                    return h
        # 2. Exact ROM path match in cmdline (covers child processes spawned by wrapper launchers)
        if cmd_rom_norms:
            for h in hints:
                if h["rom_norm"] and h["rom_norm"] in cmd_rom_norms:
                    return h
        # 3. Very fresh (< 25s) same-exe launch when PID wasn't returned (e.g. UAC ShellExecute)
        now_m = time.monotonic()
        for h in hints:
            if h["pid"] == 0 and h["exe_name"] and h["exe_name"] == exe_l and (now_m - float(h["ts"])) < 25.0:
                return h
        return None

    def _get_cached_games(self, windows: list[dict[str, Any]], now_m: float) -> list[dict[str, Any]]:
        cur_exes = {(w.get("exe_name") or "").lower() for w in windows if w.get("exe_name")}
        need_refresh = (
            not self._games_cache
            or (now_m - self._games_cache_ts) >= 20.0
            or bool(cur_exes - self._last_window_exes)
        )
        self._last_window_exes = cur_exes
        if need_refresh:
            self._games_cache = db.list_games()
            self._games_cache_ts = now_m
        return self._games_cache

    def _get_process_cmdline_cached(self, pid: int) -> list[str]:
        try:
            proc = psutil.Process(pid)
            ctime = float(proc.create_time())
            cached = self._cmdline_cache.get(pid)
            if cached is not None and cached[0] == ctime:
                return cached[1]
            cmd = proc.cmdline()
            if len(self._cmdline_cache) >= 64:
                self._cmdline_cache.clear()
            self._cmdline_cache[pid] = (ctime, cmd)
            return cmd
        except Exception:
            self._cmdline_cache.pop(pid, None)
            return []

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop_event.clear()
            capture.ensure_dpi_awareness()
            self._thread = threading.Thread(target=self._poll_loop, name="GameTracker", daemon=True)
            self._thread.start()
            self._start_hotkey_thread()

    def stop(self) -> None:
        self._stop_event.set()
        self._stop_hotkey_thread()
        th = self._thread
        if th and th.is_alive() and th is not threading.current_thread():
            th.join(timeout=2.5)
        with self._lock:
            if self._active_session_id is not None:
                self._finalize_active_session_locked(trigger_ai=False)

    def _start_hotkey_thread(self) -> None:
        self._stop_hotkey_thread()
        settings = db.get_all_settings()
        spec = str(settings.get("highlight_hotkey") or "Ctrl+Alt+S").strip()
        if not spec:
            return
        self._hotkey_thread = threading.Thread(
            target=self._hotkey_loop, args=(spec,), name="HighlightHotkey", daemon=True
        )
        self._hotkey_thread.start()

    def _stop_hotkey_thread(self) -> None:
        tid = self._hotkey_tid
        th = self._hotkey_thread
        if tid:
            try:
                ctypes.windll.user32.PostThreadMessageW(tid, WM_QUIT, 0, 0)
            except Exception:
                pass
        if th and th.is_alive() and th is not threading.current_thread():
            th.join(timeout=0.6)
        self._hotkey_tid = 0
        self._hotkey_thread = None
        self._hotkey_registered = ""

    def reload_hotkey(self) -> None:
        self._start_hotkey_thread()

    def _hotkey_loop(self, spec: str) -> None:
        parsed = _parse_hotkey(spec)
        if not parsed:
            return
        mods, vk = parsed
        my_tid = ctypes.windll.kernel32.GetCurrentThreadId()
        self._hotkey_tid = my_tid
        user32 = ctypes.windll.user32
        ok = user32.RegisterHotKey(None, HOTKEY_ID, mods, vk)
        if not ok:
            self._hotkey_registered = ""
            if self._hotkey_tid == my_tid:
                self._hotkey_tid = 0
            return
        self._hotkey_registered = spec
        msg = ctypes.wintypes.MSG()
        try:
            while not self._stop_event.is_set():
                ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if ret <= 0:
                    break
                if msg.message == WM_HOTKEY and msg.wParam == HOTKEY_ID:
                    self.trigger_manual_capture(is_highlight=True)
        finally:
            try:
                user32.UnregisterHotKey(None, HOTKEY_ID)
            except Exception:
                pass
            if self._hotkey_tid == my_tid:
                self._hotkey_tid = 0

    def set_paused(self, paused: bool) -> dict[str, Any]:
        with self._lock:
            self._paused = bool(paused)
            self._last_event = "已暂停自动追踪" if self._paused else "已恢复自动追踪"
        return self.get_status()

    def toggle_pause(self) -> dict[str, Any]:
        with self._lock:
            return self.set_paused(not self._paused)

    def _get_tracking_mode(self, settings: dict[str, Any] | None = None) -> str:
        s = settings if settings is not None else db.get_all_settings()
        m = str(s.get("tracking_mode") or "auto").strip().lower()
        return "manual" if m == "manual" else "auto"

    def set_tracking_mode(self, mode: str) -> dict[str, Any]:
        m = "manual" if str(mode or "").strip().lower() == "manual" else "auto"
        db.set_setting("tracking_mode", m)
        with self._lock:
            if m == "manual":
                self._clear_pending_locked()
                self._unmatched_emulator = None
                self._paused = False
                if self._active_session_id is not None and not self._manual_session:
                    self._manual_session = True
                    self._last_event = "已切为手动追踪模式（当前会话已转为手动控制，请玩完后手动点击结束）"
                else:
                    self._last_event = "已切换为手动追踪模式：不会自动启停，按需点击「手动记录」即可"
            else:
                self._paused = False
                self._last_event = "已切换为自动追踪模式：自动识别已登记游戏启动与退出"
        return self.get_status()

    def convert_to_manual(self) -> dict[str, Any]:
        with self._lock:
            if self._active_session_id is None or not self._active_game:
                raise ValueError("当前没有进行中的游玩会话")
            self._manual_session = True
            self._missing_since_mono = None
            self._last_event = f"《{self._active_game['name']}》已转为手动接管（结束请点「结束本次」）"
        return self.get_status()

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            settings = db.get_all_settings()
            active_game = None
            elapsed = 0
            effective_interval = int(settings.get("default_capture_interval", 20))
            if self._active_game and self._active_session_id is not None:
                # Refresh game metadata in case user edited capture_interval live
                fresh = db.get_game(self._active_game["id"])
                if fresh:
                    self._active_game = fresh
                active_game = {
                    "id": self._active_game["id"],
                    "name": self._active_game["name"],
                    "platform": self._active_game["platform"],
                    "cover_path": self._active_game["cover_path"],
                    "capture_interval": self._active_game["capture_interval"],
                    "auto_capture": self._active_game["auto_capture"],
                }
                effective_interval = max(
                    3,
                    int(
                        self._active_game.get("capture_interval")
                        or config.recommended_capture_interval(
                            name=self._active_game.get("name", ""),
                            process_names=self._active_game.get("process_names"),
                            genres=self._active_game.get("genres"),
                        )
                        or settings.get("default_capture_interval", 20)
                    ),
                )
                elapsed = max(0, int(time.monotonic() - self._session_start_mono))
            pending_game = None
            if active_game is None and self._pending_game is not None and self._pending_since_mono > 0:
                p_elapsed = max(0, int(time.monotonic() - self._pending_since_mono))
                pending_game = {
                    "id": self._pending_game["id"],
                    "name": self._pending_game["name"],
                    "edition_label": self._pending_edition_label,
                    "elapsed": min(int(self.WARMUP_SECONDS), p_elapsed),
                    "warmup_total": int(self.WARMUP_SECONDS),
                }
            t_mode = self._get_tracking_mode(settings)
            return {
                "running": bool(self._thread and self._thread.is_alive()),
                "paused": self._paused,
                "tracking_mode": t_mode,
                "active_game": active_game,
                "pending_game": pending_game,
                "active_session_id": self._active_session_id,
                "active_edition_id": self._active_edition_id,
                "active_edition_label": self._active_edition_label,
                "unmatched_emulator": self._unmatched_emulator if (active_game is None and t_mode == "auto") else None,
                "elapsed_seconds": elapsed,
                "effective_interval": effective_interval,
                "manual_session": self._manual_session,
                "bound_window_title": self._manual_bound_title if self._manual_session else "",
                "session_captures": self._session_captures,
                "session_highlights": self._session_highlights,
                "session_dedup_skipped": self._session_dedup_skipped,
                "last_capture_at": self._last_capture_at,
                "last_event": self._last_event,
                "last_ended_session": self._last_ended_session,
                "hotkey_registered": self._hotkey_registered,
                "perf_stats": self._perf_collector.summary() if self._perf_collector else {},
            }

    def force_start_session(
        self,
        game_id: int,
        hwnd: int | None = None,
        edition_id: int | None = None,
    ) -> dict[str, Any]:
        """Manually start tracking a game (ideal for manual fallback / OBS / capture cards / windowed emulators / Switch / PS5)."""
        game = db.get_game(game_id)
        if not game:
            raise ValueError("Game not found")
        with self._lock:
            self._paused = False
            if self._active_session_id is not None:
                self._finalize_active_session_locked(trigger_ai=True)
            self._unmatched_emulator = None
            self._start_session_locked(game, manual=True, edition_id=edition_id)
            if hwnd:
                self._manual_bound_hwnd = int(hwnd)
                self._last_matched_hwnd = int(hwnd)
                try:
                    for w in capture.list_running_windows(include_shell=False):
                        if int(w.get("hwnd") or 0) == int(hwnd):
                            self._manual_bound_title = str(w.get("title") or w.get("exe_name") or "")[:64]
                            break
                except Exception:
                    self._manual_bound_title = ""
                try:
                    _, pid_val = win32process.GetWindowThreadProcessId(int(hwnd))
                    if pid_val:
                        self._last_matched_pid = int(pid_val)
                except Exception:
                    pass
        return self.get_status()

    def start_manual_session(
        self,
        game_id: int,
        hwnd: int | None = None,
        edition_id: int | None = None,
    ) -> dict[str, Any]:
        """Alias for `force_start_session` used by `/api/games/{id}/launch` auto-track attachment."""
        return self.force_start_session(game_id, hwnd=hwnd, edition_id=edition_id)

    def force_stop_session(self, trigger_ai: bool = True, discard: bool = False) -> dict[str, Any]:
        with self._lock:
            if self._active_session_id is not None:
                self._finalize_active_session_locked(trigger_ai=trigger_ai, force_discard=discard)
        return self.get_status()

    def _clear_pending_locked(self) -> None:
        self._pending_game = None
        self._pending_edition_id = None
        self._pending_edition_label = ""
        self._pending_pegasus_root = ""
        self._pending_pegasus_rom = ""
        self._pending_hwnd = 0
        self._pending_pid = 0
        self._pending_since_mono = 0.0
        self._pending_missed_ticks = 0

    def _start_session_locked(
        self,
        game: dict[str, Any],
        manual: bool = False,
        edition_id: int | None = None,
        backdate_seconds: int = 0,
    ) -> None:
        peg_root_val = str(self._pending_pegasus_root or "") if not manual else ""
        peg_rom_val = str(self._pending_pegasus_rom or "") if not manual else ""
        self._clear_pending_locked()
        ed_label = ""
        if edition_id is not None:
            ed = db.get_game_edition(int(edition_id))
            if ed and int(ed["game_id"]) == int(game["id"]):
                ed_label = ed.get("edition_label") or ed.get("sub_platform") or ""
            else:
                edition_id = None
        bd = max(0, min(60, int(backdate_seconds or 0)))
        started_at_iso = (datetime.now() - timedelta(seconds=bd)).strftime("%Y-%m-%d %H:%M:%S") if bd > 0 else None
        sess = db.create_session(
            game["id"],
            started_at=started_at_iso,
            source="manual_track" if manual else "auto",
            edition_id=edition_id,
        )
        now_m = time.monotonic()
        self._active_game = game
        self._active_session_id = sess["id"]
        self._active_edition_id = edition_id
        self._active_edition_label = ed_label
        self._active_pegasus_root = peg_root_val
        self._active_pegasus_rom = peg_rom_val
        self._active_session_start_wall = int(time.time()) - bd
        self._unmatched_emulator = None
        self._session_start_mono = now_m - float(bd)
        self._last_flush_mono = now_m
        # Trigger first capture ~5s after launch to avoid initial black splash screen
        settings = db.get_all_settings()
        eff_iv = max(
            3,
            int(
                game.get("capture_interval")
                or config.recommended_capture_interval(
                    name=game.get("name", ""),
                    process_names=game.get("process_names"),
                    genres=game.get("genres"),
                )
                or settings.get("default_capture_interval", 20)
            ),
        )
        self._last_capture_mono = now_m - max(0.0, float(eff_iv) - 5.0)
        self._last_dhash = ""
        self._missing_since_mono = None
        self._unfocused_since_mono = None
        self._manual_session = manual
        self._manual_bound_hwnd = 0
        self._manual_bound_title = ""
        self._session_captures = 0
        self._session_highlights = 0
        self._session_dedup_skipped = 0
        self._last_event = f"正在记录《{game['name']}》"

        # Start zero-injection intermittent performance telemetry for native PC games (skip console/OBS platforms)
        if self._perf_collector:
            self._perf_collector.stop()
            self._perf_collector = None
        plat = str(game.get("platform") or "Windows")
        if settings.get("perf_monitor_enabled", True) and plat not in perf_monitor.CONSOLE_PLATFORMS:
            self._perf_collector = perf_monitor.SessionPerfCollector(
                get_target_pid=lambda: self._last_matched_pid,
                sample_interval=int(settings.get("perf_sample_interval", 10) or 10),
                enable_etw_fps=bool(settings.get("perf_fps_enabled", True)),
            )
            self._perf_collector.start()

        # League of Legends: capture per-match scoreboard & events via Riot's official read-only Live Client Data API
        if self._lol_collector:
            try:
                self._lol_collector.stop()
            except Exception:
                pass
            self._lol_collector = None
        if settings.get("lol_live_data_enabled", True) and config.is_lol_game(game.get("name", ""), game.get("process_names")):
            try:
                from app.lol_live import LolLiveCollector

                self._lol_collector = LolLiveCollector(interval=15.0)
                self._lol_collector.start()
            except Exception:
                self._lol_collector = None

        # Yield GPU VRAM immediately to the running game (pauses idle voice baker & unloads local TTS)
        try:
            from app import rinne_voice_baker
            rinne_voice_baker.baker.notify_game_started()
        except Exception:
            pass

    def _finalize_active_session_locked(self, trigger_ai: bool = True, force_discard: bool = False) -> None:
        sid = self._active_session_id
        game = self._active_game
        if sid is None or not game:
            return

        duration = max(1, int(time.monotonic() - self._session_start_mono))
        settings = db.get_all_settings()
        min_sec = int(settings.get("min_session_seconds", 60))
        was_manual = self._manual_session
        highlights = self._session_highlights
        ed_id = self._active_edition_id
        peg_root = self._active_pegasus_root
        peg_rom = self._active_pegasus_rom
        start_wall = self._active_session_start_wall or (int(time.time()) - duration)

        perf_summary: dict[str, Any] = {}
        if self._perf_collector:
            self._perf_collector.stop()
            perf_summary = self._perf_collector.summary()
            self._perf_collector = None

        lol_matches: list[dict[str, Any]] = []
        if self._lol_collector:
            try:
                self._lol_collector.stop()
                lol_matches = self._lol_collector.matches()
            except Exception:
                lol_matches = []
            self._lol_collector = None

        # Reset runtime pointers first
        self._active_game = None
        self._active_session_id = None
        self._active_edition_id = None
        self._active_edition_label = ""
        self._active_pegasus_root = ""
        self._active_pegasus_rom = ""
        self._active_session_start_wall = 0
        self._missing_since_mono = None
        self._unfocused_since_mono = None
        self._manual_session = False
        self._manual_bound_hwnd = 0
        self._manual_bound_title = ""
        self._last_matched_hwnd = 0
        self._last_matched_pid = 0

        try:
            from app import rinne_voice_baker
            rinne_voice_baker.baker.notify_game_ended()
        except Exception:
            pass

        sess_now = db.get_session(sid)
        actual_shots = len((sess_now or {}).get("screenshots") or [])

        # Discard explicitly requested sessions, empty 0-screenshot auto sessions, or accidental <min_sec auto launches.
        # Note: explicit manual sessions with >=15s playtime are preserved even if 0 screenshots (e.g. console/timer-only tracking!).
        if force_discard or (not was_manual and (actual_shots == 0 or (duration < min_sec and highlights == 0))) or (was_manual and actual_shots == 0 and duration < 15):
            if sess_now:
                for sh in sess_now.get("screenshots", []):
                    if not sh.get("external_path") and sh.get("file_path"):
                        p = db.resolve_screenshot_path(sh)
                        if p.exists() and p.is_file():
                            try:
                                p.unlink()
                            except Exception:
                                pass
            db.delete_session(sid)
            if force_discard:
                self._last_event = f"已丢弃《{game['name']}》本次误录/临时会话"
            elif actual_shots == 0:
                self._last_event = f"《{game['name']}》本次未产生任何游戏截图，已自动忽略空历程"
            else:
                self._last_event = f"《{game['name']}》运行不足 {min_sec} 秒，已自动忽略"
            return

        ended_iso = db.now_iso()
        patch: dict[str, Any] = {
            "ended_at": ended_iso,
            "duration_seconds": duration,
        }
        if perf_summary:
            patch["perf_stats"] = perf_summary
        if lol_matches:
            patch["match_data"] = lol_matches
        db.update_session(sid, patch)
        if ed_id is not None:
            try:
                db.add_edition_session_time(ed_id, duration, last_played=ended_iso)
            except Exception:
                pass
        peg_synced = False
        if peg_root and peg_rom and duration >= 1:
            try:
                from app import emulator_scanner
                peg_synced = emulator_scanner.record_pegasus_playtime(peg_root, peg_rom, start_wall, duration)
            except Exception:
                peg_synced = False
        sync_tag = " · 已同步时长回天马 G" if peg_synced else ""
        self._last_event = f"《{game['name']}》本次游玩已结束 ({duration // 60} 分钟){sync_tag}"
        self._last_ended_session = {
            "session_id": int(sid),
            "game_id": int(game["id"]),
            "game_name": str(game.get("name") or ""),
            "duration_seconds": int(duration),
            "ended_at": ended_iso,
            "pegasus_synced": bool(peg_synced),
        }

        has_ai_ready = bool(settings.get("ai_api_key"))
        if not has_ai_ready:
            try:
                from app import ai_service
                vcfg = ai_service._resolve_provider(settings, tier="vision")
                has_ai_ready = (not vcfg.get("requires_key", True)) or bool(vcfg.get("api_key"))
            except Exception:
                has_ai_ready = False
        if trigger_ai and settings.get("auto_summarize_on_exit", True) and has_ai_ready:
            cb = self._on_session_ended
            if cb:
                threading.Thread(target=cb, args=(sid,), name=f"AISum-{sid}", daemon=True).start()

    def trigger_manual_capture(self, is_highlight: bool = True, game_id: int | None = None) -> dict[str, Any]:
        """Capture an immediate highlight frame (bypasses dedup)."""
        with self._lock:
            settings = db.get_all_settings()
            target_game = self._active_game
            target_sid = self._active_session_id
            hwnd = self._last_matched_hwnd

            if not target_game:
                if self._paused and game_id is None:
                    return {"ok": False, "error": "追踪已暂停"}
                fg = capture.get_foreground_window_info()
                games = db.list_games(slim=True)
                if game_id is not None:
                    target_game = db.get_game(game_id)
                elif fg:
                    for g in games:
                        if _match_window_to_game(g, fg["exe_name"], fg["title"]):
                            target_game = g
                            hwnd = fg["hwnd"]
                            break
                if target_game:
                    is_man = (game_id is not None) or (self._get_tracking_mode(settings) == "manual")
                    self._start_session_locked(target_game, manual=is_man, bound_hwnd=hwnd if is_man else 0)
                    self._last_matched_hwnd = hwnd
                    target_sid = self._active_session_id
                else:
                    self._last_event = "未检测到正在游玩的已登记游戏，无法抓拍高光"
                    return {"ok": False, "error": "No active tracked game"}

            img = None
            crop = target_game.get("capture_crop")
            allow_pw = not (
                settings.get("anti_cheat_safe_mode", True)
                and config.is_anticheat_protected_game(
                    name=target_game.get("name", ""),
                    process_names=target_game.get("process_names"),
                    genres=target_game.get("genres"),
                )
            )
            if hwnd:
                c_only, t_trim = self._window_capture_options(hwnd)
                img = capture.capture_window_image(
                    hwnd, crop=crop, allow_printwindow=allow_pw, client_area_only=c_only, top_trim_px=t_trim
                )
            if img is None:
                fg = capture.get_foreground_window_info()
                if fg and fg.get("hwnd"):
                    c_only, t_trim = self._window_capture_options(fg["hwnd"])
                    img = capture.capture_window_image(
                        fg["hwnd"], crop=crop, allow_printwindow=allow_pw, client_area_only=c_only, top_trim_px=t_trim
                    )
            if img is None:
                img = capture.capture_primary_screen()
            if img is None:
                return {"ok": False, "error": "Screen capture failed"}

            meta = capture.save_screenshot_image(
                img=img,
                game_id=target_game["id"],
                session_id=target_sid,
                is_highlight=is_highlight,
                settings=settings,
            )
            shot = db.add_screenshot(
                game_id=target_game["id"],
                session_id=target_sid,
                file_path=meta["file_path"],
                capture_type="highlight" if is_highlight else "auto",
                is_highlight=is_highlight,
                dhash=meta["dhash"],
                width=meta["width"],
                height=meta["height"],
                file_size=meta["file_size"],
            )
            self._last_dhash = meta["dhash"]
            self._last_capture_mono = time.monotonic()
            self._last_capture_at = shot["captured_at"]
            self._session_captures += 1
            if is_highlight:
                self._session_highlights += 1
            self._last_event = f"已抓拍《{target_game['name']}》高光瞬间！"
            return {"ok": True, "screenshot": shot}

    def _window_capture_options(self, hwnd: int) -> tuple[bool, int]:
        """Return (client_area_only, top_trim_px) for windowed / non-fullscreen & emulator captures."""
        if not hwnd:
            return False, 0
        exe_l = ""
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            if pid:
                exe_l = capture._get_exe_name(pid).lower()
        except Exception:
            pass
        emu_meta = config.match_known_emulator_exe(exe_l)
        if emu_meta is not None:
            return True, int(emu_meta[2])
        if not capture.is_window_fullscreen(hwnd):
            return True, 0
        return False, 0

    def _match_emulator_by_cmdline_or_edition(
        self,
        games: list[dict[str, Any]],
        win: dict[str, Any],
        windows: list[dict[str, Any]] | None = None,
    ) -> tuple[dict[str, Any] | None, int | None, str, str]:
        """3-tier authoritative emulator recognition:
        Tier 0: Exact PID / ROM path registered by GameChronicle's own launch_game() (100% authoritative).
        Tier 1: Safe read-only process cmdline exact ROM path -> game_editions / Pegasus G catalog / non-numeric stem.
        Tier 2: Window title fallback (strictly filtering pure-numeric / short keywords so version strings never hijack).
        Returns `(matched_game, edition_id, pegasus_root, pegasus_rom_path)`.
        """
        exe_l = (win.get("exe_name") or "").lower()
        emu_meta = config.match_known_emulator_exe(exe_l)
        if emu_meta is None:
            return None, None, "", ""
        title = win.get("title") or ""
        hwnd = int(win.get("hwnd") or 0)
        pid = int(win.get("pid") or 0)

        # NEVER match an emulator sitting idle on its ROM browser (e.g. "Dolphin 2606-13"), a Settings/Config dialog, or showing an Error dialog!
        if _is_emulator_idle_shell(exe_l, title, hwnd):
            return None, None, "", ""
        if pid and _find_pid_error_dialog(pid, windows or []):
            return None, None, "", ""

        title_clean = config.clean_emulator_game_name(title).lower()
        title_l = title.lower()
        emu_sub = emu_meta[1]

        # Collect cmdline ROM candidates once (used by BOTH Tier 0 and Tier 1)
        cmd_rom_resolved: list[str] = []
        cmd_rom_norms: set[str] = set()
        if pid:
            try:
                from app import game_launcher

                cmd_args = self._get_process_cmdline_cached(pid)
                for a in cmd_args[1:]:
                    if not a or a.startswith("-"):
                        continue
                    al = a.strip('"').lower()
                    if al.endswith((".dll", ".so", ".exe", ".cfg", ".ini", ".log")):
                        continue
                    if os.sep in a or "/" in a or "." in a:
                        resolved = game_launcher.resolve_ascii_rom_alias(a).strip('"')
                        if resolved:
                            cmd_rom_resolved.append(resolved)
                            cmd_rom_norms.add(os.path.normcase(os.path.normpath(resolved)))
            except Exception:
                pass

        # Tier 0: Authoritative GameChronicle launch hint (exact PID or launched ROM path!)
        hint = self._find_launch_hint(pid, exe_l, cmd_rom_norms)
        if hint is not None:
            h_gid = int(hint["game_id"])
            g_hit = next((g for g in games if int(g["id"]) == h_gid), None)
            if g_hit is not None:
                return g_hit, hint.get("edition_id"), str(hint.get("pegasus_root") or ""), str(hint.get("rom_path") or "")
            # Launch hint explicitly names a DIFFERENT game than the single game being probed (e.g. _is_game_process_alive)
            return None, None, "", ""

        # Tier 1: Exact process cmdline ROM path -> game_editions / Pegasus G catalog / safe stem
        if cmd_rom_resolved:
            try:
                from app import emulator_scanner, game_launcher

                # 1a. Exact normalized ROM path match against game_editions
                for arg_norm in cmd_rom_norms:
                    for g in games:
                        for ed in g.get("editions") or []:
                            erp = str(ed.get("rom_path") or "").strip()
                            if erp and os.path.normcase(os.path.normpath(erp)) == arg_norm:
                                return g, int(ed["id"]), "", ""

                # 1b. Pegasus G metadata catalog lookup (handles numeric ROMs like `Roms/SS plus/192.chd` -> `Astal`!)
                for resolved in cmd_rom_resolved:
                    peg_rec = game_launcher._lookup_pegasus_recipe_for_rom(resolved)
                    if peg_rec and (peg_rec.get("title") or peg_rec.get("raw_title")):
                        peg_keys = {
                            emulator_scanner._canon_key(str(t))
                            for t in (peg_rec.get("title"), peg_rec.get("raw_title"))
                            if t
                        }
                        peg_keys.discard("")
                        peg_sub = str(peg_rec.get("sub_platform") or "").lower()
                        best_g = None
                        best_ed = None
                        best_rank = 99
                        for g in games:
                            g_cands = [g.get("name"), g.get("en_name"), *(g.get("aliases") or [])]
                            g_keys = {emulator_scanner._canon_key(str(x)) for x in g_cands if x}
                            if not (peg_keys & g_keys):
                                continue
                            g_sub = str(g.get("sub_platform") or "").lower()
                            ed_match = next(
                                (e for e in (g.get("editions") or []) if peg_sub and str(e.get("sub_platform") or "").lower() == peg_sub),
                                None,
                            )
                            rank = 0 if (peg_sub and (g_sub == peg_sub or ed_match)) else 1
                            if rank < best_rank:
                                best_rank = rank
                                best_g = g
                                best_ed = int(ed_match["id"]) if ed_match else None
                        if best_g is not None:
                            return best_g, best_ed, "", ""
                        # Cmdline explicitly resolved to a known Pegasus ROM that does NOT match `games` -> don't hijack!
                        return None, None, "", ""

                # 1c. Safe non-numeric ROM stem match (len >= 4, never pure digits like '001'/'192'!)
                for resolved in cmd_rom_resolved:
                    stem_l = Path(resolved).stem.lower()
                    if not stem_l or len(stem_l) < 4 or stem_l.isdigit():
                        continue
                    for g in games:
                        for ed in g.get("editions") or []:
                            erp = str(ed.get("rom_path") or "").strip()
                            if erp and Path(erp).stem.lower() == stem_l:
                                return g, int(ed["id"]), "", ""
                        gn_l = str(g.get("name") or "").lower()
                        if len(gn_l) >= 3 and (gn_l in stem_l or stem_l in gn_l):
                            return g, None, "", ""
            except Exception:
                pass

        # Tier 2: Window title fallback (only when cmdline had no authoritative ROM match)
        if title_clean and not config.is_non_game_or_launcher(name=title_clean):
            for g in games:
                for ed in g.get("editions") or []:
                    rp = ed.get("rom_path") or ""
                    stem = Path(rp).stem.lower() if rp else ""
                    if stem and _is_valid_emulator_keyword(stem) and (stem in title_l or stem in title_clean):
                        return g, int(ed["id"]), "", ""
                if _match_window_to_game(g, exe_l, title):
                    ed_id = None
                    for ed in g.get("editions") or []:
                        if emu_sub and ed.get("sub_platform") == emu_sub:
                            ed_id = int(ed["id"])
                            break
                    return g, ed_id, "", ""
                # Match internal English/Japanese disc header titles (e.g. "Calling (SJCE18)" -> "鬼来电") via en_name & aliases!
                g_plat = str(g.get("platform") or "")
                g_sub = str(g.get("sub_platform") or "")
                g_procs = [p.lower() for p in (g.get("process_names") or []) if p]
                emu_compatible = (
                    exe_l in g_procs
                    or (emu_sub and (g_sub == emu_sub or any(e.get("sub_platform") == emu_sub for e in (g.get("editions") or []))))
                    or g_plat == "模拟器"
                )
                if emu_compatible:
                    cand_names = [str(g.get("en_name") or "").strip(), *(str(a).strip() for a in (g.get("aliases") or []))]
                    for cn in cand_names:
                        cn_l = cn.lower()
                        if len(cn_l) >= 4 and _is_valid_emulator_keyword(cn_l) and (cn_l in title_l or cn_l in title_clean):
                            ed_id = None
                            for ed in g.get("editions") or []:
                                if emu_sub and ed.get("sub_platform") == emu_sub:
                                    ed_id = int(ed["id"])
                                    break
                            return g, ed_id, "", ""
        return None, None, "", ""

    def _get_install_dir_exes(self, install_dir: str) -> set[str]:
        """Pure filesystem exe discovery for games whose process_names is empty (cached 10min, zero OS process touch)."""
        key = os.path.normpath(str(install_dir or "").strip()).lower()
        if not key:
            return set()
        now_m = time.monotonic()
        cached = self._dir_exe_cache.get(key)
        if cached and (now_m - cached[0]) < 600.0:
            return cached[1]
        found: set[str] = set()
        try:
            p = Path(install_dir)
            if p.is_dir():
                from app import steam_import
                found = {e.lower() for e in steam_import._find_candidate_exes(p) if e}
        except Exception:
            found = set()
        self._dir_exe_cache[key] = (now_m, found)
        return found

    def _match_empty_rule_pc_game(
        self,
        game: dict[str, Any],
        w: dict[str, Any],
        allow_heal: bool = False,
    ) -> tuple[bool, dict[str, Any]]:
        """Anti-cheat-safe fallback for PC games with empty process_names/window_keywords:
        1) Pure filesystem match against game.install_dir executables (auto-heals process_names once matched);
        2) Strict exact canonical window-title match on genuine main game windows (>=640x360, non-browser/IDE/launcher).
        """
        if (game.get("process_names") or []) or (game.get("window_keywords") or []):
            return False, game
        exe_raw = str(w.get("exe_name") or "").strip()
        exe_l = exe_raw.lower()
        if not exe_l or exe_l in _NON_GAME_FALLBACK_EXES or exe_l in _CRASH_HELPER_EXES:
            return False, game
        if config.match_known_emulator_exe(exe_l) is not None:
            return False, game

        inst_dir = str(game.get("install_dir") or "").strip()
        if inst_dir:
            dir_exes = self._get_install_dir_exes(inst_dir)
            if exe_l in dir_exes:
                if allow_heal:
                    try:
                        db.update_game(int(game["id"]), {"process_names": [exe_raw]})
                        game = {**game, "process_names": [exe_raw]}
                    except Exception:
                        pass
                return True, game

        # Skip pure console entries (Switch / PS / handhelds) without local PC install_dir
        if str(game.get("platform") or "") in _PURE_CONSOLE_PLATFORMS and not inst_dir:
            return False, game

        width = int(w.get("width") or 0)
        height = int(w.get("height") or 0)
        if width < 640 or height < 360:
            return False, game
        w_canon = _canon_title_for_track(str(w.get("title") or ""))
        if len(w_canon) < 6:
            return False, game
        for cand_name in (game.get("name"), game.get("en_name")):
            g_canon = _canon_title_for_track(str(cand_name or ""))
            if len(g_canon) >= 6 and w_canon == g_canon:
                return True, game
        return False, game

    def _find_running_game_window(
        self,
        games: list[dict[str, Any]],
        fg: dict[str, Any] | None,
        windows: list[dict[str, Any]],
    ) -> tuple[dict[str, Any] | None, int, bool, int | None, dict[str, Any] | None, str, str, str]:
        """Return (matched_game, hwnd, is_foreground, edition_id, unmatched_emulator_info, blocked_reason, pegasus_root, pegasus_rom)."""
        ordered = ([fg] if fg else []) + [w for w in windows if not fg or w["hwnd"] != fg["hwnd"]]
        unmatched_emu: dict[str, Any] | None = None
        blocked_reason = ""

        for w in ordered:
            if not _is_valid_main_game_window(w):
                continue
            exe_l = (w.get("exe_name") or "").lower()
            pid = int(w.get("pid") or 0)
            hwnd = int(w.get("hwnd") or 0)
            is_fg = bool(fg and hwnd == fg.get("hwnd"))
            emu_meta = config.match_known_emulator_exe(exe_l)
            if emu_meta is not None:
                err_dlg = _find_pid_error_dialog(pid, windows) if pid else ""
                if err_dlg:
                    blocked_reason = f"检测到模拟器弹出报错窗口（{err_dlg}），暂不记录历程"
                    continue
                if _is_emulator_idle_shell(exe_l, w.get("title") or "", hwnd):
                    continue
                # For multi-window emulators (Dolphin/RPCS3/PCSX2/BizHawk), always target the live game render viewport!
                render_w = _pick_best_emulator_render_window(pid, windows, w)
                r_hwnd = int(render_w.get("hwnd") or hwnd)
                r_fg = bool(fg and r_hwnd == fg.get("hwnd"))
                mg, med, peg_root, peg_rom = self._match_emulator_by_cmdline_or_edition(games, render_w, windows)
                if mg:
                    return mg, r_hwnd, r_fg, med, None, "", peg_root, peg_rom
                if unmatched_emu is None and render_w.get("width", 0) >= 200 and render_w.get("height", 0) >= 160:
                    emu_lbl, emu_sub, _ = emu_meta
                    unmatched_emu = {
                        "hwnd": r_hwnd,
                        "pid": pid,
                        "exe_name": render_w["exe_name"],
                        "title": render_w.get("title") or emu_lbl,
                        "emulator_label": emu_lbl,
                        "sub_platform": emu_sub,
                    }
                continue
            for g in games:
                if _match_window_to_game(g, w["exe_name"], w["title"]):
                    err_dlg = _find_pid_error_dialog(pid, windows) if pid else ""
                    if err_dlg:
                        blocked_reason = f"检测到《{g['name']}》弹出报错/提示窗口（{err_dlg}），暂不记录历程"
                        break
                    return g, hwnd, is_fg, None, None, "", "", ""
            # Fallback for installed PC games whose process_names/window_keywords weren't populated (e.g. CryEngine nested Bin/)
            for g in games:
                ok_fb, g_healed = self._match_empty_rule_pc_game(g, w, allow_heal=True)
                if ok_fb:
                    err_dlg = _find_pid_error_dialog(pid, windows) if pid else ""
                    if err_dlg:
                        blocked_reason = f"检测到《{g_healed['name']}》弹出报错/提示窗口（{err_dlg}），暂不记录历程"
                        break
                    return g_healed, hwnd, is_fg, None, None, "", "", ""
        return None, 0, False, None, unmatched_emu, blocked_reason, "", ""

    def _is_game_process_alive(self, game: dict[str, Any], windows: list[dict[str, Any]]) -> tuple[bool, int, bool]:
        """Check whether an active game is still open and genuinely running (not returned to an idle emulator shell)."""
        for w in windows:
            exe_l = (w.get("exe_name") or "").lower()
            if config.match_known_emulator_exe(exe_l) is not None:
                if _is_emulator_idle_shell(exe_l, w.get("title") or "", int(w.get("hwnd") or 0)):
                    continue
                render_w = _pick_best_emulator_render_window(int(w.get("pid") or 0), windows, w)
                mg, _, _, _ = self._match_emulator_by_cmdline_or_edition([game], render_w, windows)
                if mg and int(mg["id"]) == int(game["id"]):
                    return True, int(render_w["hwnd"]), bool(render_w.get("is_foreground"))
                continue
            if _match_window_to_game(game, w["exe_name"], w["title"]) and _is_valid_main_game_window(w):
                return True, int(w["hwnd"]), bool(w.get("is_foreground"))
            if _is_valid_main_game_window(w):
                ok_fb, _ = self._match_empty_rule_pc_game(game, w, allow_heal=False)
                if ok_fb:
                    return True, int(w["hwnd"]), bool(w.get("is_foreground"))
        procs = [p.lower() for p in game.get("process_names") or [] if p]
        kws = [k.lower() for k in game.get("window_keywords") or [] if k]
        procs_set = set(procs)
        # Never keep an emulator game alive solely by bare emulator exe name when it returned to idle shell!
        if procs_set and not kws and not any(config.match_known_emulator_exe(p) is not None for p in procs_set):
            # Pure zero-OpenProcess Toolhelp32 snapshot (strictly anti-cheat-safe)
            try:
                pid_map = capture._snapshot_pid_names()
                for nm in pid_map.values():
                    if nm and nm.lower() in procs_set:
                        return True, 0, False
            except Exception:
                pass
        return False, 0, False

    def _poll_loop(self) -> None:
        while not self._stop_event.wait(self.POLL_SECONDS):
            try:
                self._tick()
            except Exception as exc:
                with self._lock:
                    self._last_event = f"追踪器警告: {exc}"

    def _has_idle_emulator_shell(self, game: dict[str, Any], windows: list[dict[str, Any]]) -> bool:
        """Return True if an emulator associated with `game` is currently sitting on its idle ROM-list window."""
        procs = {p.lower() for p in (game.get("process_names") or []) if p}
        is_emu_game = (game.get("platform") == "模拟器") or any(config.match_known_emulator_exe(p) is not None for p in procs)
        if not is_emu_game:
            return False
        for w in windows:
            exe_l = (w.get("exe_name") or "").lower()
            if config.match_known_emulator_exe(exe_l) is not None and (not procs or exe_l in procs):
                if _is_emulator_idle_shell(exe_l, w.get("title") or "", int(w.get("hwnd") or 0)):
                    return True
        return False

    def _tick(self) -> None:
        with self._lock:
            if self._paused or self._stop_event.is_set():
                return
            has_active = bool(self._active_game and self._active_session_id is not None)

        settings = db.get_all_settings()
        t_mode = self._get_tracking_mode(settings)
        # In Manual Mode with no active session, skip ALL SQLite & Win32 window polling!
        if not has_active and t_mode == "manual":
            with self._lock:
                if self._active_session_id is None:
                    self._clear_pending_locked()
                    self._unmatched_emulator = None
            return

        fg = capture.get_foreground_window_info()
        windows = capture.list_running_windows(include_shell=False)
        now_m = time.monotonic()
        # Only load the full game list when scanning for a new auto-tracked game (20s TTL cache + instant refresh on new exe!)
        games: list[dict[str, Any]] = [] if has_active else self._get_cached_games(windows, now_m)

        with self._lock:
            if self._stop_event.is_set():
                return
            # Case 1: Active session exists
            if self._active_game and self._active_session_id is not None:
                fresh = db.get_game(self._active_game["id"])
                if not fresh:
                    self._finalize_active_session_locked(trigger_ai=False)
                    return
                self._active_game = fresh

                if self._manual_session:
                    # Manual sessions stay alive until user explicitly stops them!
                    # Strictly capture ONLY explicit user-bound HWND or matched game HWND (never hijack Chrome/WeChat/desktop apps!)
                    hwnd = 0
                    is_fg = False
                    bound_alive_minimized = False
                    if self._manual_bound_hwnd:
                        if capture.get_window_rect(self._manual_bound_hwnd):
                            hwnd = self._manual_bound_hwnd
                            is_fg = bool(fg and fg.get("hwnd") == hwnd)
                        elif capture.is_window_alive(self._manual_bound_hwnd):
                            # Bound window is merely minimized: pause capture instead of hijacking Discord/Browser!
                            bound_alive_minimized = True
                        else:
                            self._manual_bound_hwnd = 0
                    if not hwnd and not bound_alive_minimized:
                        alive, m_hwnd, m_fg = self._is_game_process_alive(fresh, windows)
                        if alive and m_hwnd:
                            hwnd, is_fg = m_hwnd, m_fg
                        elif self._last_matched_hwnd and capture.get_window_rect(self._last_matched_hwnd):
                            # Verify cached HWND still belongs to the tracked game and isn't an idle emulator lobby
                            cached_w = next((w for w in windows if int(w.get("hwnd") or 0) == self._last_matched_hwnd), None)
                            if (
                                cached_w
                                and _match_window_to_game(fresh, cached_w.get("exe_name") or "", cached_w.get("title") or "")
                                and not _is_emulator_idle_shell((cached_w.get("exe_name") or "").lower(), cached_w.get("title") or "", self._last_matched_hwnd)
                            ):
                                hwnd = self._last_matched_hwnd
                                is_fg = bool(fg and fg.get("hwnd") == hwnd)
                    self._last_matched_hwnd = hwnd
                else:
                    alive, hwnd, is_fg = self._is_game_process_alive(fresh, windows)
                    if alive:
                        self._missing_since_mono = None
                        self._last_matched_hwnd = hwnd
                    else:
                        # If an emulator explicitly returned to its idle game-list window (e.g. "Dolphin 2606-13"),
                        # end quickly after 4s grace and stop capturing immediately!
                        grace = self.GRACE_EMU_LOBBY_SECONDS if self._has_idle_emulator_shell(fresh, windows) else self.GRACE_MISSING_SECONDS
                        if self._missing_since_mono is None:
                            self._missing_since_mono = now_m
                        elif now_m - self._missing_since_mono >= grace:
                            self._finalize_active_session_locked(trigger_ai=True)
                        return

                if hwnd:
                    try:
                        _, pid_val = win32process.GetWindowThreadProcessId(hwnd)
                        if pid_val:
                            self._last_matched_pid = int(pid_val)
                    except Exception:
                        pass

                # Periodically flush duration & live performance telemetry to SQLite (every 15s)
                if now_m - self._last_flush_mono >= 15.0:
                    dur = max(1, int(now_m - self._session_start_mono))
                    fl_patch: dict[str, Any] = {"duration_seconds": dur}
                    if self._perf_collector:
                        ps = self._perf_collector.summary()
                        if ps:
                            fl_patch["perf_stats"] = ps
                    db.update_session(self._active_session_id, fl_patch)
                    self._last_flush_mono = now_m

                # Track unfocused idle state
                if is_fg:
                    self._unfocused_since_mono = None
                elif self._unfocused_since_mono is None:
                    self._unfocused_since_mono = now_m

                # Auto screenshot check (uses per-game capture_interval or global default 20s!)
                # For OBS / capture cards, `capture_in_background=True` keeps capturing even while user Alt-Tabs to chat/guides!
                auto_ok = bool(settings.get("auto_capture_enabled", True)) and bool(fresh.get("auto_capture", True))
                bg_ok = bool(fresh.get("capture_in_background", False)) or self._manual_session
                interval = max(
                    3,
                    int(
                        fresh.get("capture_interval")
                        or config.recommended_capture_interval(
                            name=fresh.get("name", ""),
                            process_names=fresh.get("process_names"),
                            genres=fresh.get("genres"),
                        )
                        or settings.get("default_capture_interval", 20)
                    ),
                )
                idle_limit = int(settings.get("idle_pause_seconds", 300))

                # Pause auto-screenshot whenever a modal Error/Crash dialog is covering the game window
                has_err_overlay = bool(self._last_matched_pid and _find_pid_error_dialog(self._last_matched_pid, windows))
                should_capture = (
                    auto_ok
                    and not has_err_overlay
                    and hwnd != 0
                    and (is_fg or bg_ok)
                    and (bg_ok or self._unfocused_since_mono is None or (now_m - self._unfocused_since_mono) < idle_limit)
                    and (now_m - self._last_capture_mono >= interval)
                )

                if should_capture:
                    self._last_capture_mono = now_m
                    # Anti-cheat safe mode: never call PrintWindow on protected competitive games!
                    ac_safe = bool(settings.get("anti_cheat_safe_mode", True))
                    is_protected = config.is_anticheat_protected_game(
                        name=fresh.get("name", ""),
                        process_names=fresh.get("process_names"),
                        genres=fresh.get("genres"),
                    )
                    allow_pw = not (ac_safe and is_protected)
                    c_only, t_trim = self._window_capture_options(hwnd)
                    img = capture.capture_window_image(
                        hwnd,
                        crop=fresh.get("capture_crop"),
                        is_foreground=is_fg,
                        allow_printwindow=allow_pw,
                        client_area_only=c_only,
                        top_trim_px=t_trim,
                    )
                    if img is not None:
                        dh = capture.compute_dhash(img)
                        thresh = int(settings.get("dedup_threshold", 6))
                        if self._last_dhash and capture.hamming_distance(dh, self._last_dhash) <= thresh:
                            self._session_dedup_skipped += 1
                        else:
                            meta = capture.save_screenshot_image(
                                img=img,
                                game_id=fresh["id"],
                                session_id=self._active_session_id,
                                is_highlight=False,
                                settings=settings,
                                dhash=dh,
                            )
                            shot = db.add_screenshot(
                                game_id=fresh["id"],
                                session_id=self._active_session_id,
                                file_path=meta["file_path"],
                                capture_type="auto",
                                is_highlight=False,
                                dhash=meta["dhash"],
                                width=meta["width"],
                                height=meta["height"],
                                file_size=meta["file_size"],
                            )
                            self._last_dhash = meta["dhash"]
                            self._last_capture_at = shot["captured_at"]
                            self._session_captures += 1
                return

            # Case 2: No active session — in Manual Mode, NEVER auto-start or show false emulator popups!
            if t_mode == "manual":
                self._clear_pending_locked()
                self._unmatched_emulator = None
                return

            # Auto Mode: Smart Warmup Gate before creating any DB session
            matched, hwnd, _is_fg, ed_id, unmatched_emu, blocked_reason, peg_root, peg_rom = self._find_running_game_window(games, fg, windows)
            if matched:
                self._unmatched_emulator = None
                pid_val = 0
                if hwnd:
                    try:
                        _, pid_val = win32process.GetWindowThreadProcessId(hwnd)
                    except Exception:
                        pid_val = 0
                if self._pending_game and int(self._pending_game["id"]) == int(matched["id"]):
                    self._pending_hwnd = hwnd
                    self._pending_pid = int(pid_val or self._pending_pid)
                    self._pending_missed_ticks = 0
                    if ed_id is not None:
                        self._pending_edition_id = ed_id
                    if peg_root and peg_rom:
                        self._pending_pegasus_root = peg_root
                        self._pending_pegasus_rom = peg_rom
                    warmed = now_m - self._pending_since_mono
                    if warmed >= self.WARMUP_SECONDS:
                        self._last_matched_hwnd = hwnd
                        self._last_matched_pid = int(pid_val or 0)
                        fresh_matched = db.get_game(int(matched["id"])) or matched
                        self._start_session_locked(
                            fresh_matched,
                            manual=False,
                            edition_id=self._pending_edition_id,
                            backdate_seconds=int(warmed),
                        )
                    else:
                        self._last_event = f"检测到《{matched['name']}》正在启动，确认进入游戏后再开始记录 ({int(warmed)}/{int(self.WARMUP_SECONDS)}s)..."
                else:
                    ed_lbl = ""
                    if ed_id is not None:
                        ed_obj = db.get_game_edition(int(ed_id))
                        if ed_obj:
                            ed_lbl = ed_obj.get("edition_label") or ed_obj.get("sub_platform") or ""
                    self._pending_game = matched
                    self._pending_edition_id = ed_id
                    self._pending_edition_label = ed_lbl
                    self._pending_pegasus_root = peg_root
                    self._pending_pegasus_rom = peg_rom
                    self._pending_hwnd = hwnd
                    self._pending_pid = int(pid_val or 0)
                    self._pending_since_mono = now_m
                    self._pending_missed_ticks = 0
                    self._last_event = f"检测到《{matched['name']}》正在启动，确认进入游戏后再开始记录..."
            else:
                if self._pending_game is not None:
                    self._pending_missed_ticks += 1
                    # Cancel immediately if blocked by error popup, or after 1 missed tick (e.g. crashed/exited during launch)
                    if blocked_reason or self._pending_missed_ticks >= 2:
                        pname = self._pending_game.get("name") or "游戏"
                        self._clear_pending_locked()
                        self._last_event = blocked_reason or f"《{pname}》未成功进入游戏画面，已自动跳过记录"
                elif blocked_reason:
                    self._last_event = blocked_reason
                self._unmatched_emulator = unmatched_emu
