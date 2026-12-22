"""Local Steam installation scanner: auto-discover games, executables, covers & screenshots."""
from __future__ import annotations

import os
import re
import shutil
import winreg
from pathlib import Path
from typing import Any

from app.config import COVERS_DIR, NON_GAME_STEAM_APPIDS, is_non_game_or_launcher

IGNORED_APPIDS = set(NON_GAME_STEAM_APPIDS)

IGNORED_EXE_SUBSTRINGS = (
    "unins",
    "crash",
    "redist",
    "dxsetup",
    "prereq",
    "easyanticheat",
    "battleye",
    "beservice",
    "vcredist",
    "dotnet",
    "unitycrashhandler",
    "cefprocess",
    "qtwebengine",
    "helper",
    "updater",
    "setup",
    "report",
    "bugsplat",
    "bssndrpt",
    "senddmp",
    "werfault",
    "ffmpeg",
)


def find_steam_path() -> Path | None:
    """Locate Steam installation directory via registry or common drives."""
    registry_checks = [
        (winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
    ]
    for root, subkey, val_name in registry_checks:
        try:
            with winreg.OpenKey(root, subkey) as key:
                val, _ = winreg.QueryValueEx(key, val_name)
                p = Path(val)
                if p.exists() and (p / "steamapps").exists():
                    return p
        except Exception:
            continue

    pf86 = os.environ.get("ProgramFiles(x86)") or r"C:\Program Files (x86)"
    pf = os.environ.get("ProgramFiles") or r"C:\Program Files"
    for candidate in (
        Path(pf86) / "Steam",
        Path(pf) / "Steam",
        Path(r"D:\Steam"),
        Path(r"E:\Steam"),
        Path(r"F:\Steam"),
        Path(r"G:\Steam"),
    ):
        if candidate.exists() and (candidate / "steamapps").exists():
            return candidate
    return None


def get_steam_library_folders(steam_path: Path) -> list[Path]:
    folders: list[Path] = [steam_path]
    vdf = steam_path / "steamapps" / "libraryfolders.vdf"
    if vdf.exists():
        try:
            text = vdf.read_text(encoding="utf-8", errors="ignore")
            for m in re.finditer(r'"path"\s+"([^"]+)"', text):
                raw = m.group(1).replace("\\\\", "\\")
                p = Path(raw)
                if p.exists() and p not in folders:
                    folders.append(p)
        except Exception:
            pass
    return folders


def _parse_acf_kv(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in re.finditer(r'"([^"]+)"\s+"([^"]*)"', text):
        k = m.group(1)
        if k not in out:
            out[k] = m.group(2)
    return out


IGNORED_WALK_DIRS = {
    "_commonredist",
    "redist",
    "support",
    "directx",
    "crashpad",
    "logs",
    "locales",
    "content",
    "assets",
    "data",
    "textures",
    "audio",
    "sound",
    "sounds",
    "movies",
    "video",
    "videos",
    "localization",
    "mods",
    "maps",
    "levels",
    "meshes",
    "shaders",
    "streamingassets",
    "resources",
    "paks",
    "saves",
    "docs",
    "manual",
    "soundtrack",
    "artbook",
    "thirdparty",
    "plugins",
    "intermediate",
}


def _scan_dir_exes(folder: Path, candidates: list[tuple[int, int, str]]) -> None:
    try:
        with os.scandir(folder) as it:
            for entry in it:
                if not entry.is_file(follow_symlinks=False):
                    continue
                fl = entry.name.lower()
                if not fl.endswith(".exe"):
                    continue
                if any(bad in fl for bad in IGNORED_EXE_SUBSTRINGS):
                    continue
                try:
                    size = entry.stat(follow_symlinks=False).st_size
                except Exception:
                    size = 0
                is_launcher = 1 if ("launcher" in fl or "config" in fl) else 0
                candidates.append((is_launcher, -size, fl))
    except Exception:
        pass


_BIN_CONTAINER_DIRS = {
    "bin",
    "bin32",
    "bin64",
    "binaries",
    "win64",
    "win32",
    "x64",
    "x86",
    "game",
    "client",
    "engine",
    "retail",
    "release",
    "shipping",
    "pc",
    "windows",
    "build",
}


def _find_candidate_exes(game_dir: Path) -> list[str]:
    """Fast targeted executable discovery (<5ms per game even on 100GB AAA titles)."""
    if not game_dir.exists():
        return []
    candidates: list[tuple[int, int, str]] = []
    depth1_dirs: list[tuple[str, Path]] = []

    # 1. Root folder
    _scan_dir_exes(game_dir, candidates)

    # 2. Common binary paths + depth-1 non-asset folders (Unreal */Binaries/Win64, CryEngine Bin/Win64Master*, etc.)
    try:
        with os.scandir(game_dir) as it:
            for entry in it:
                if not entry.is_dir(follow_symlinks=False):
                    continue
                dl = entry.name.lower()
                if dl in IGNORED_WALK_DIRS:
                    continue
                sub = Path(entry.path)
                depth1_dirs.append((dl, sub))
                _scan_dir_exes(sub, candidates)
                # Direct check for Unreal / Unity / multi-arch binary folders
                for nested in (
                    sub / "Binaries" / "Win64",
                    sub / "Binaries" / "Win32",
                    sub / "Win64",
                    sub / "x64",
                    sub / "bin",
                    sub / "bin" / "x64",
                ):
                    if nested.is_dir():
                        _scan_dir_exes(nested, candidates)
                # Scan all depth-2 children inside binary/runtime containers (e.g. CryEngine Bin\Win64MasterMasterSteamPGO)
                if dl in _BIN_CONTAINER_DIRS:
                    try:
                        with os.scandir(sub) as it2:
                            for e2 in it2:
                                if not e2.is_dir(follow_symlinks=False):
                                    continue
                                if e2.name.lower() in IGNORED_WALK_DIRS:
                                    continue
                                _scan_dir_exes(Path(e2.path), candidates)
                    except Exception:
                        pass
    except Exception:
        pass

    # 3. Safety net: if targeted scan still found 0 executables, inspect remaining depth-2 non-asset folders
    if not candidates and depth1_dirs:
        for dl, sub in depth1_dirs:
            if dl in _BIN_CONTAINER_DIRS:
                continue
            try:
                with os.scandir(sub) as it2:
                    for e2 in it2:
                        if not e2.is_dir(follow_symlinks=False):
                            continue
                        if e2.name.lower() in IGNORED_WALK_DIRS:
                            continue
                        _scan_dir_exes(Path(e2.path), candidates)
            except Exception:
                pass

    candidates.sort()
    seen: list[str] = []
    for _, _, name in candidates:
        if name not in seen:
            seen.append(name)
        if len(seen) >= 4:
            break
    return seen


def _find_local_cover(steam_path: Path, appid: str) -> Path | None:
    cache = steam_path / "appcache" / "librarycache"
    if not cache.exists():
        return None
    # Modern Steam stores per-appid subfolders; older Steam stores flat files
    direct_candidates = [
        cache / f"{appid}_library_600x900.jpg",
        cache / f"{appid}_library_capsule.jpg",
        cache / f"{appid}_header.jpg",
        cache / appid / "library_600x900.jpg",
        cache / appid / "library_capsule.jpg",
        cache / appid / "header.jpg",
    ]
    for p in direct_candidates:
        if p.exists():
            return p
    sub = cache / appid
    if sub.exists() and sub.is_dir():
        # Search nested hash folders (Steam 2024+ layout)
        for pattern in ("*library_600x900*.jpg", "*library_capsule*.jpg", "*header*.jpg", "*.jpg"):
            matches = list(sub.rglob(pattern))
            if matches:
                return matches[0]
    return None


def scan_installed_steam_games(existing_appids: set[str] | None = None) -> dict[str, Any]:
    """Scan local Steam libraries for installed games, executables, and covers."""
    steam_path = find_steam_path()
    if not steam_path:
        return {"found": False, "steam_path": "", "games": []}

    existing = existing_appids or set()
    libraries = get_steam_library_folders(steam_path)
    discovered: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    for lib in libraries:
        steamapps = lib / "steamapps"
        if not steamapps.exists():
            continue
        for acf in steamapps.glob("appmanifest_*.acf"):
            try:
                kv = _parse_acf_kv(acf.read_text(encoding="utf-8", errors="ignore"))
            except Exception:
                continue
            appid = kv.get("appid", "").strip()
            name = kv.get("name", "").strip()
            installdir = kv.get("installdir", "").strip()
            if not appid or not name or appid in IGNORED_APPIDS or appid in seen_ids:
                continue
            if is_non_game_or_launcher(name=name, steam_appid=appid):
                continue
            if any(skip in name.lower() for skip in ("proton ", "steam linux runtime", "soundtrack", "dedicated server", "sdk")):
                continue
            seen_ids.add(appid)

            game_dir = steamapps / "common" / installdir if installdir else Path()
            exes = _find_candidate_exes(game_dir) if installdir else []
            cover = _find_local_cover(steam_path, appid)
            last_played = int(kv.get("LastPlayed", "0") or 0)

            discovered.append(
                {
                    "steam_appid": appid,
                    "name": name,
                    "install_dir": str(game_dir) if game_dir.exists() else "",
                    "process_names": exes,
                    "cover_source": str(cover) if cover else "",
                    "last_played": last_played,
                    "already_imported": appid in existing,
                }
            )

    discovered.sort(key=lambda g: (g["already_imported"], -g["last_played"], g["name"].lower()))
    return {
        "found": True,
        "steam_path": str(steam_path),
        "library_count": len(libraries),
        "games": discovered,
    }


def copy_steam_cover(cover_source: str, steam_appid: str) -> str:
    """Copy a local Steam cache cover into data/covers/ and return its filename."""
    if not cover_source:
        return ""
    src = Path(cover_source)
    if not src.exists():
        return ""
    ext = src.suffix.lower() or ".jpg"
    dest_name = f"steam_{steam_appid}{ext}"
    dest = COVERS_DIR / dest_name
    try:
        shutil.copy2(src, dest)
        return dest_name
    except Exception:
        return ""


def find_steam_screenshot_dirs(steam_appid: str = "") -> list[Path]:
    """Find Steam's F12 screenshot folders (all or for a specific appid)."""
    steam_path = find_steam_path()
    if not steam_path:
        return []
    userdata = steam_path / "userdata"
    if not userdata.exists():
        return []
    dirs: list[Path] = []
    for user_dir in userdata.iterdir():
        if not user_dir.is_dir():
            continue
        remote = user_dir / "760" / "remote"
        if not remote.exists():
            continue
        if steam_appid:
            cand = remote / str(steam_appid) / "screenshots"
            if cand.exists():
                dirs.append(cand)
        else:
            for app_dir in remote.iterdir():
                sc = app_dir / "screenshots"
                if sc.exists():
                    dirs.append(sc)
    return dirs
