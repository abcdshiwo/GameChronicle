"""Universal PC Game Library Scanner.

Auto-discovers installed PC games across ALL major Windows storefronts & launchers:
  - Steam (libraryfolders.vdf + appmanifest_*.acf + local covers)
  - Epic Games Store (ProgramData/Epic/EpicGamesLauncher/Data/Manifests/*.item)
  - GOG Galaxy / Standalone (Registry HKLM\\...\\GOG.com\\Games\\* + Galaxy cache)
  - Xbox App / PC Game Pass (*:\\XboxGames\\*\\Content\\MicrosoftGame.config)
  - Ubisoft Connect (Registry Ubisoft\\Launcher\\Installs\\*)
  - EA App / Origin (Registry EA Games / Origin Games)
  - Battle.net & Major Publishers (Blizzard, Riot, HoYoverse/miHoYo, Kuro, WeGame, Rockstar)
"""
from __future__ import annotations

import json
import os
import re
import shutil
import string
import winreg
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from PIL import Image

from app import config, steam_import
from app.config import COVERS_DIR, is_non_game_or_launcher

KNOWN_GAME_PUBLISHERS = (
    "blizzard",
    "riot games",
    "mihoyo",
    "hoyoverse",
    "cognosphere",
    "kuro game",
    "kuro games",
    "rockstar games",
    "tencent",
    "wegame",
    "ubisoft",
    "electronic arts",
    "square enix",
    "capcom",
    "bandai namco",
    "sega",
    "cd projekt",
    "fromsoftware",
    "larian",
    "wargaming",
    "netmarble",
    "nexon",
    "seasun",
    "hypergryph",
    "鹰角",
    "米哈游",
    "库洛",
    "西山居",
    "网易",
)

SKIP_UNINSTALL_KEYWORDS = (
    "launcher",
    "client",
    "redistributable",
    "vanguard",
    "anti-cheat",
    "anticheat",
    "battle.net",
    "epic games",
    "epic online",
    "steam",
    "gog galaxy",
    "ubisoft connect",
    "ea app",
    "origin",
    "wegame",
    "sdk",
    "driver",
    "runtime",
    "overlay",
    "plugin",
    "wechat",
    "微信",
    "qq音乐",
    "qq浏览器",
    "qq影音",
    "qq输入法",
    "腾讯会议",
    "tencent meeting",
    "腾讯视频",
    "腾讯文档",
    "企业微信",
    "wecom",
    "网易云音乐",
    "netease cloud music",
    "网易有道",
    "网易邮箱",
    "yy语音",
)


def _find_local_art(game_dir: Path) -> str:
    """Look for a cover/logo/icon file near the game root."""
    if not game_dir or not game_dir.exists():
        return ""
    for pat in ("*cover*.jpg", "*cover*.png", "*poster*.jpg", "*header*.jpg", "*logo*.png", "goggame-*.ico"):
        matches = list(game_dir.glob(pat))
        if matches:
            return str(matches[0])
    return ""


def _scan_epic() -> list[dict[str, Any]]:
    manifests_dir = Path(os.environ.get("PROGRAMDATA") or r"C:\ProgramData") / "Epic" / "EpicGamesLauncher" / "Data" / "Manifests"
    if not manifests_dir.exists():
        return []
    out: list[dict[str, Any]] = []
    for item_path in manifests_dir.glob("*.item"):
        try:
            data = json.loads(item_path.read_text(encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        name = (data.get("DisplayName") or "").strip()
        install_loc = (data.get("InstallLocation") or "").strip()
        launch_exe = (data.get("LaunchExecutable") or "").strip()
        app_name = (data.get("AppName") or data.get("CatalogItemId") or "").strip()
        if not name or not install_loc:
            continue
        if data.get("bIsIncompleteInstall"):
            continue
        # Skip UE engines / tooling / Epic DLC manifests (MainGameAppName != AppName)
        cats = [str(c).lower() for c in (data.get("AppCategories") or [])]
        if any(k in c for c in cats for k in ("engines", "plugins", "dlc", "addons")):
            continue
        main_app = str(data.get("MainGameAppName") or "").strip()
        if main_app and app_name and main_app != app_name:
            continue
        if config.split_dlc_title(name):
            continue
        game_dir = Path(install_loc)
        exes: list[str] = []
        if launch_exe:
            exe_name = Path(launch_exe).name.lower()
            if exe_name.endswith(".exe"):
                exes.append(exe_name)
        for cand in steam_import._find_candidate_exes(game_dir):
            if cand not in exes:
                exes.append(cand)
        out.append(
            {
                "platform": "Epic Games",
                "external_id": f"epic:{app_name}",
                "steam_appid": "",
                "name": name,
                "install_dir": str(game_dir),
                "process_names": exes[:4],
                "cover_source": _find_local_art(game_dir),
                "last_played": 0,
            }
        )
    return out


def _scan_gog() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    reg_paths = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\GOG.com\Games"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\GOG.com\Games"),
    ]
    for root, subkey in reg_paths:
        try:
            with winreg.OpenKey(root, subkey) as parent:
                i = 0
                while True:
                    try:
                        gid = winreg.EnumKey(parent, i)
                        i += 1
                    except OSError:
                        break
                    if gid in seen:
                        continue
                    try:
                        with winreg.OpenKey(parent, gid) as gkey:
                            def _q(k: str) -> str:
                                try:
                                    v, _ = winreg.QueryValueEx(gkey, k)
                                    return str(v).strip()
                                except Exception:
                                    return ""
                            name = _q("gameName") or _q("GAMENAME")
                            depends_on = _q("dependsOn") or _q("DEPENDSON")
                            if depends_on or (name and config.split_dlc_title(name)):
                                seen.add(gid)
                                continue
                            gpath = _q("path") or _q("PATH")
                            exe_full = _q("exe") or _q("EXE")
                            exe_file = _q("exeFile") or _q("EXEFILE")
                            if not name:
                                continue
                            seen.add(gid)
                            game_dir = Path(gpath) if gpath else None
                            exes: list[str] = []
                            for e in (exe_file, Path(exe_full).name if exe_full else ""):
                                el = e.strip().lower()
                                if el.endswith(".exe") and el not in exes:
                                    exes.append(el)
                            dir_exists = bool(game_dir and game_dir.exists())
                            if dir_exists and game_dir is not None:
                                for cand in steam_import._find_candidate_exes(game_dir):
                                    if cand not in exes:
                                        exes.append(cand)
                            cover = _find_local_art(game_dir) if (dir_exists and game_dir is not None) else ""
                            out.append(
                                {
                                    "platform": "GOG",
                                    "external_id": f"gog:{gid}",
                                    "steam_appid": "",
                                    "name": name,
                                    "install_dir": str(game_dir) if (dir_exists and game_dir is not None) else "",
                                    "process_names": exes[:4],
                                    "cover_source": cover,
                                    "last_played": 0,
                                }
                            )
                    except Exception:
                        continue
        except Exception:
            continue
    return out


def _scan_xbox_xgp() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    # Check X:\XboxGames on all present drive letters
    for letter in string.ascii_uppercase:
        root = Path(f"{letter}:\\XboxGames")
        if not root.exists() or not root.is_dir():
            continue
        try:
            for gdir in root.iterdir():
                if not gdir.is_dir():
                    continue
                content = gdir / "Content"
                cfg = content / "MicrosoftGame.config"
                if not cfg.exists():
                    cfg = gdir / "MicrosoftGame.config"
                    content = gdir
                if not cfg.exists():
                    continue
                try:
                    tree = ET.parse(cfg)
                    xroot = tree.getroot()
                    # Strip XML namespaces if present
                    def _find_any(tag_end: str) -> ET.Element | None:
                        for el in xroot.iter():
                            if el.tag.endswith(tag_end):
                                return el
                        return None

                    vis = _find_any("ShellVisuals")
                    ident = _find_any("Identity")
                    name = (vis.attrib.get("DefaultDisplayName") if vis is not None else None) or gdir.name
                    if name.startswith("ms-resource:"):
                        name = gdir.name
                    pkg_id = (ident.attrib.get("Name") if ident is not None else gdir.name) or gdir.name
                    if pkg_id in seen:
                        continue
                    seen.add(pkg_id)

                    exes: list[str] = []
                    for el in xroot.iter():
                        if el.tag.endswith("Executable") and el.attrib.get("Name"):
                            en = Path(el.attrib["Name"]).name.lower()
                            if en.endswith(".exe") and en not in exes:
                                exes.append(en)
                    for cand in steam_import._find_candidate_exes(content):
                        if cand not in exes:
                            exes.append(cand)

                    cover = ""
                    if vis is not None:
                        for attr in ("StoreLogo", "Square480x480Logo", "SplashScreenImage", "Square150x150Logo"):
                            rel = vis.attrib.get(attr)
                            if rel:
                                cp = content / rel
                                if cp.exists():
                                    cover = str(cp)
                                    break

                    out.append(
                        {
                            "platform": "Xbox / XGP",
                            "external_id": f"xbox:{pkg_id}",
                            "steam_appid": "",
                            "name": name.strip(),
                            "install_dir": str(content),
                            "process_names": exes[:4],
                            "cover_source": cover,
                            "last_played": 0,
                        }
                    )
                except Exception:
                    continue
        except Exception:
            continue
    return out


def _scan_ubisoft() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs") as parent:
            i = 0
            while True:
                try:
                    uid = winreg.EnumKey(parent, i)
                    i += 1
                except OSError:
                    break
                try:
                    with winreg.OpenKey(parent, uid) as k:
                        inst, _ = winreg.QueryValueEx(k, "InstallDir")
                        p = Path(str(inst).strip())
                        if not p.exists() or _is_steam_library_dir(str(p)):
                            continue
                        exes = steam_import._find_candidate_exes(p)
                        out.append(
                            {
                                "platform": "Ubisoft",
                                "external_id": f"ubi:{uid}",
                                "steam_appid": "",
                                "name": p.name,
                                "install_dir": str(p),
                                "process_names": exes[:4],
                                "cover_source": _find_local_art(p),
                                "last_played": 0,
                            }
                        )
                except Exception:
                    continue
    except Exception:
        pass
    return out


_QUESTION_TITLE_START_RE = re.compile(
    r"^(?:what|who|why|where|when|how|which|is|are|am|was|were|do|does|did|can|could|will|would|should|have|has|had)\b",
    re.IGNORECASE,
)


def _norm_install_dir(p: str) -> str:
    raw = str(p or "").strip().strip('"')
    if not raw:
        return ""
    norm = os.path.normpath(raw).rstrip("\\/").lower()
    if norm in (".", "..") or (len(norm) <= 2 and norm.endswith(":")):
        return ""
    return norm


def _is_steam_library_dir(p: str) -> bool:
    return "\\steamapps\\common\\" in (_norm_install_dir(p) + "\\")


def _clean_registry_display_name(raw: str) -> str:
    """Clean ANSI-corrupted trademark '?' written by EA/Windows installers on CJK locales (e.g. 'Fallen Order?' -> 'Fallen Order')."""
    s = re.sub(r"[\x00-\x1f\ufffd]+", "", str(raw or "")).strip()
    if not s or "?" not in s:
        return s
    # Keep real CJK or interrogative English titles intact (e.g. "What Remains of Edith Finch?")
    if re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", s):
        return s
    # Replace inline corrupted trademark '?' between word and space/digit/punctuation (e.g. "Battlefield? 1", "STAR WARS?: Squadrons")
    s = re.sub(r"(?<=[A-Za-z0-9])\?(?=\s*[:(\[]|\s+[A-Za-z0-9])", "", s)
    # Strip trailing corrupted '?' when title is clearly NOT an English question
    is_english_question = bool(
        _QUESTION_TITLE_START_RE.match(s)
        or re.search(r"\bguess\s+who\b", s, re.I)
        or re.search(r",\s+(?:what|who|where|when|why|how|can|is|are|do|did)\b", s, re.I)
    )
    if s.endswith("?") and not is_english_question:
        s = s.rstrip("?").strip()
    return re.sub(r"\s+", " ", s).strip()


def _scan_ea_and_publishers() -> list[dict[str, Any]]:
    """Scan EA Games registry + Windows Uninstall registry for Blizzard/Riot/HoYoverse/WeGame/etc."""
    out: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    seen_dirs: set[str] = set()

    # 1. EA Games registry
    for sub in (r"SOFTWARE\WOW6432Node\EA Games", r"SOFTWARE\EA Games"):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, sub) as parent:
                i = 0
                while True:
                    try:
                        gname = winreg.EnumKey(parent, i)
                        i += 1
                    except OSError:
                        break
                    try:
                        with winreg.OpenKey(parent, gname) as k:
                            inst, _ = winreg.QueryValueEx(k, "Install Dir")
                            p = Path(str(inst).strip())
                            nd = _norm_install_dir(str(p))
                            clean_nm = _clean_registry_display_name(gname)
                            if (
                                not p.exists()
                                or not clean_nm
                                or _is_steam_library_dir(str(p))
                                or clean_nm.lower() in seen_names
                                or (nd and nd in seen_dirs)
                            ):
                                continue
                            seen_names.add(clean_nm.lower())
                            if nd:
                                seen_dirs.add(nd)
                            out.append(
                                {
                                    "platform": "EA App",
                                    "external_id": f"ea:{gname}",
                                    "steam_appid": "",
                                    "name": clean_nm,
                                    "install_dir": str(p),
                                    "process_names": steam_import._find_candidate_exes(p)[:4],
                                    "cover_source": _find_local_art(p),
                                    "last_played": 0,
                                }
                            )
                    except Exception:
                        continue
        except Exception:
            continue

    # 2. Uninstall registry entries for Battle.net / Riot / HoYoverse / Kuro / WeGame / etc.
    uninst_roots = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for root, subkey in uninst_roots:
        try:
            with winreg.OpenKey(root, subkey) as parent:
                i = 0
                while True:
                    try:
                        kname = winreg.EnumKey(parent, i)
                        i += 1
                    except OSError:
                        break
                    # Skip Steam / GOG / Ubisoft entries handled by dedicated scanners
                    if (
                        kname.startswith("Steam App ")
                        or kname.startswith("Uplay Install ")
                        or (kname.endswith("_is1") and "gog" in kname.lower())
                    ):
                        continue
                    try:
                        with winreg.OpenKey(parent, kname) as k:
                            def _q(v: str) -> str:
                                try:
                                    val, _ = winreg.QueryValueEx(k, v)
                                    return str(val).strip()
                                except Exception:
                                    return ""
                            dname = _clean_registry_display_name(_q("DisplayName"))
                            pub = _q("Publisher")
                            inst = _q("InstallLocation")
                            if not dname or not inst:
                                continue
                            # Skip Steam-owned install directories (e.g. EA/Rockstar sub-installers inside \steamapps\common\)
                            if _is_steam_library_dir(inst):
                                continue
                            dl = dname.lower()
                            pl = pub.lower()
                            if any(bad in dl for bad in SKIP_UNINSTALL_KEYWORDS) or dl in ("qq", "tim", "foxmail"):
                                continue
                            if not any(kp in pl or kp in dl for kp in KNOWN_GAME_PUBLISHERS):
                                continue
                            p = Path(inst)
                            nd = _norm_install_dir(str(p))
                            if not p.exists() or dl in seen_names or (nd and nd in seen_dirs):
                                continue
                            exes = steam_import._find_candidate_exes(p)
                            if not exes:
                                continue
                            seen_names.add(dl)
                            if nd:
                                seen_dirs.add(nd)
                            if "blizzard" in pl:
                                plat = "Battle.net"
                            elif "tencent" in pl or "wegame" in pl:
                                plat = "WeGame"
                            elif "electronic arts" in pl:
                                plat = "EA App"
                            else:
                                plat = "Windows"
                            out.append(
                                {
                                    "platform": plat,
                                    "external_id": f"win:{kname}",
                                    "steam_appid": "",
                                    "name": dname,
                                    "install_dir": str(p),
                                    "process_names": exes[:4],
                                    "cover_source": _find_local_art(p),
                                    "last_played": 0,
                                }
                            )
                    except Exception:
                        continue
        except Exception:
            continue
    return out


def _scan_riot_and_wegame() -> list[dict[str, Any]]:
    """Detect League of Legends (WeGame / Riot) & VALORANT with smart in-game process rules."""
    out: list[dict[str, Any]] = []
    drives = [f"{c}:" for c in string.ascii_uppercase if Path(f"{c}:\\").exists()]

    lol_dirs: list[tuple[Path, str]] = []
    val_dirs: list[tuple[Path, str]] = []
    for d in drives:
        for rel, plat in [
            ("WeGameApps\\英雄联盟", "WeGame"),
            ("腾讯游戏\\英雄联盟", "WeGame"),
            ("Program Files\\WeGameApps\\英雄联盟", "WeGame"),
            ("Riot Games\\League of Legends", "Windows"),
        ]:
            p = Path(f"{d}\\{rel}")
            if p.exists() and p.is_dir():
                lol_dirs.append((p, plat))
        for rel, plat in [
            ("WeGameApps\\无畏契约", "WeGame"),
            ("Riot Games\\VALORANT", "Windows"),
        ]:
            p = Path(f"{d}\\{rel}")
            if p.exists() and p.is_dir():
                val_dirs.append((p, plat))

    if lol_dirs:
        p, plat = lol_dirs[0]
        out.append(
            {
                "platform": plat,
                "external_id": "esports:league_of_legends",
                "steam_appid": "",
                "name": "英雄联盟 (League of Legends)",
                "install_dir": str(p),
                # Match actual in-game executable (avoids recording AFK lobby in LeagueClientUx.exe)
                "process_names": ["league of legends.exe"],
                "cover_source": _find_local_art(p),
                "genres": ["MOBA / 电竞"],
                "capture_interval": 10,
                "last_played": 0,
            }
        )

    if val_dirs:
        p, plat = val_dirs[0]
        out.append(
            {
                "platform": plat,
                "external_id": "esports:valorant",
                "steam_appid": "",
                "name": "无畏契约 (VALORANT)",
                "install_dir": str(p),
                "process_names": ["valorant-win64-shipping.exe"],
                "cover_source": _find_local_art(p),
                "genres": ["刷宝射击", "MOBA / 电竞"],
                "capture_interval": 10,
                "last_played": 0,
            }
        )
    return out


def scan_all_pc_libraries(
    existing_steam_ids: set[str] | None = None,
    existing_ext_ids: set[str] | None = None,
    existing_names: set[str] | None = None,
    existing_install_dirs: set[str] | None = None,
) -> dict[str, Any]:
    """Scan Steam, Epic, GOG, Xbox/XGP, Ubisoft, EA, Battle.net, Riot/WeGame & other installed PC games."""
    ex_steam = existing_steam_ids or set()
    ex_ext = existing_ext_ids or set()
    ex_names = {n.lower() for n in (existing_names or set()) if n}
    ex_dirs = {_norm_install_dir(d) for d in (existing_install_dirs or set()) if _norm_install_dir(d)}

    all_items: list[dict[str, Any]] = []
    counts: dict[str, int] = {}

    # 1. Steam
    st = steam_import.scan_installed_steam_games(existing_appids=ex_steam)
    steam_added = 0
    for g in st.get("games", []):
        if config.split_dlc_title(g.get("name") or ""):
            continue
        nd = _norm_install_dir(g.get("install_dir") or "")
        item = {
            "platform": "Steam",
            "external_id": f"steam:{g['steam_appid']}",
            "steam_appid": g["steam_appid"],
            "name": g["name"],
            "install_dir": g["install_dir"],
            "process_names": g["process_names"],
            "cover_source": g["cover_source"],
            "last_played": g.get("last_played", 0),
            "already_imported": g["already_imported"] or (g["name"].lower() in ex_names) or (bool(nd) and nd in ex_dirs),
        }
        all_items.append(item)
        steam_added += 1
    counts["Steam"] = steam_added

    # 2. Other launchers
    other_scanners = [
        ("Epic Games", _scan_epic),
        ("GOG", _scan_gog),
        ("Xbox / XGP", _scan_xbox_xgp),
        ("Ubisoft", _scan_ubisoft),
        ("Riot / WeGame", _scan_riot_and_wegame),
        ("其他 PC 启动器", _scan_ea_and_publishers),
    ]
    seen_lower_names = {g["name"].lower() for g in all_items}
    seen_norm_dirs = {_norm_install_dir(g.get("install_dir") or "") for g in all_items if _norm_install_dir(g.get("install_dir") or "")}
    for label, fn in other_scanners:
        try:
            found = fn()
        except Exception:
            found = []
        added = 0
        for item in found:
            if is_non_game_or_launcher(
                name=item.get("name", ""),
                process_names=item.get("process_names"),
                steam_appid=item.get("steam_appid", ""),
            ) or config.split_dlc_title(item.get("name") or ""):
                continue
            nl = item["name"].lower()
            nd = _norm_install_dir(item.get("install_dir") or "")
            if nl in seen_lower_names or (nd and nd in seen_norm_dirs):
                continue
            seen_lower_names.add(nl)
            if nd:
                seen_norm_dirs.add(nd)
            item["already_imported"] = (
                (item["external_id"] in ex_ext)
                or (nl in ex_names)
                or (bool(nd) and nd in ex_dirs)
            )
            all_items.append(item)
            added += 1
        if added:
            counts[label] = added

    all_items.sort(key=lambda g: (g["already_imported"], g["platform"] != "Steam", -g.get("last_played", 0), g["name"].lower()))
    return {
        "total": len(all_items),
        "platform_counts": counts,
        "steam_path": st.get("steam_path", ""),
        "games": all_items,
    }


def copy_local_cover(cover_source: str, slug: str) -> str:
    """Copy (or convert .ico to .png) a discovered local cover image into data/covers/."""
    if not cover_source:
        return ""
    src = Path(cover_source)
    if not src.exists():
        return ""
    safe_slug = "".join(c if c.isalnum() or c in "-_" else "_" for c in slug)[:48]
    try:
        if src.suffix.lower() == ".ico":
            with Image.open(src) as im:
                im = im.convert("RGBA")
                dest_name = f"lib_{safe_slug}.png"
                im.save(COVERS_DIR / dest_name, format="PNG")
                return dest_name
        ext = src.suffix.lower() or ".jpg"
        dest_name = f"lib_{safe_slug}{ext}"
        shutil.copy2(src, COVERS_DIR / dest_name)
        return dest_name
    except Exception:
        return ""


_AI_SCAN_SKIP_DIRS = {
    "$recycle.bin",
    "system volume information",
    "windows",
    "programdata",
    "recovery",
    "__pycache__",
    "node_modules",
    ".git",
    ".vscode",
    "redist",
    "_commonredist",
    "directx",
    "vcredist",
    "dotnet",
}


def ai_scan_custom_folder(
    folder_path: str,
    existing_names: set[str] | None = None,
    workers: int = 6,
) -> dict[str, Any]:
    """Scan any user-specified PC folder and use concurrent AI to identify real games, main EXEs & metadata."""
    from app import ai_service

    root = Path(str(folder_path or "").strip().strip('"'))
    if not root.exists() or not root.is_dir():
        raise ValueError(f"目录不存在：{folder_path}")

    ex_names = {n.strip().lower() for n in (existing_names or set()) if n}
    candidates: list[dict[str, Any]] = []

    def _collect_dir(d: Path) -> dict[str, Any] | None:
        if d.name.startswith(".") or d.name.lower() in _AI_SCAN_SKIP_DIRS:
            return None
        exes: list[tuple[int, str]] = []
        total_bytes = 0
        try:
            root_depth = len(d.parts)
            for cur_root, dirs, files in os.walk(d):
                cur_p = Path(cur_root)
                depth = len(cur_p.parts) - root_depth
                # Prune skipped/hidden directories and stop descending beyond depth 2
                if depth >= 2:
                    dirs[:] = []
                else:
                    dirs[:] = [
                        dn for dn in dirs
                        if not dn.startswith(".") and dn.lower() not in _AI_SCAN_SKIP_DIRS
                    ]
                for fn in files:
                    if not fn.lower().endswith(".exe"):
                        continue
                    fp = cur_p / fn
                    try:
                        sz = fp.stat().st_size
                    except OSError:
                        sz = 0
                    exes.append((sz, fn))
                    total_bytes += sz
                    if len(exes) >= 24:
                        break
                if len(exes) >= 24:
                    break
        except OSError:
            return None
        if not exes:
            return None
        exes.sort(key=lambda x: -x[0])
        uniq_exes: list[str] = []
        for _, nm in exes:
            if nm.lower() not in {u.lower() for u in uniq_exes}:
                uniq_exes.append(nm)
        return {
            "idx": len(candidates),
            "folder_name": d.name,
            "path": os.path.normpath(str(d)),
            "exes": uniq_exes[:10],
            "size_mb": round(total_bytes / (1024 * 1024), 1),
            "cover_source": _find_local_art(d),
        }

    # Scan immediate subdirectories (and 1 level deeper for grouping folders with no direct exe)
    try:
        entries = sorted([p for p in root.iterdir() if p.is_dir()], key=lambda x: x.name.lower())
    except OSError as exc:
        raise ValueError(f"无法读取目录：{exc}") from exc

    for sub in entries:
        if len(candidates) >= 180:
            break
        if sub.name.startswith(".") or sub.name.lower() in _AI_SCAN_SKIP_DIRS:
            continue
        item = _collect_dir(sub)
        if item:
            candidates.append(item)
        else:
            # Might be a category subfolder (e.g. F:\Games\RPG\GameA)
            try:
                for child in sorted([p for p in sub.iterdir() if p.is_dir()], key=lambda x: x.name.lower()):
                    if len(candidates) >= 180:
                        break
                    c_item = _collect_dir(child)
                    if c_item:
                        candidates.append(c_item)
            except OSError:
                continue

    if not candidates:
        return {
            "ok": True,
            "folder": str(root),
            "scanned_folders": 0,
            "filtered_non_games": 0,
            "games": [],
        }

    ai_res = ai_service.ai_identify_pc_folders(candidates, workers=workers)
    games: list[dict[str, Any]] = []
    filtered_non_games = 0
    seen_titles: set[str] = set()

    for c in candidates:
        info = ai_res.get(c["idx"])
        if not info or not info.get("is_game"):
            filtered_non_games += 1
            continue
        name = str(info.get("name") or "").strip() or c["folder_name"]
        if is_non_game_or_launcher(name=name, process_names=c["exes"]):
            filtered_non_games += 1
            continue
        nl = name.lower()
        if nl in seen_titles:
            continue
        seen_titles.add(nl)
        en_name = str(info.get("en_name") or "").strip()
        aliases = [str(a).strip() for a in (info.get("aliases") or []) if str(a).strip()][:10]
        main_exe = str(info.get("main_exe") or "").strip()
        procs: list[str] = []
        if main_exe and main_exe.lower().endswith(".exe"):
            procs.append(main_exe.lower())
        for ex in steam_import._find_candidate_exes(Path(c["path"])):
            if ex.lower() not in procs:
                procs.append(ex.lower())
        if not procs and c["exes"]:
            procs.append(c["exes"][0].lower())
        ry = info.get("release_year")
        games.append(
            {
                "platform": "Windows",
                "external_id": f"aiscan:{c['path'].lower()}",
                "steam_appid": "",
                "name": name,
                "en_name": en_name,
                "aliases": aliases,
                "genres": [str(g).strip() for g in (info.get("genres") or []) if str(g).strip()][:3],
                "release_year": int(ry) if isinstance(ry, int) and 1975 <= ry <= 2030 else None,
                "install_dir": c["path"],
                "process_names": procs[:4],
                "cover_source": c["cover_source"],
                "last_played": 0,
                "ai_identified": True,
                "already_imported": (nl in ex_names) or (en_name.lower() in ex_names if en_name else False),
            }
        )

    games.sort(key=lambda g: (g["already_imported"], g["name"].lower()))
    return {
        "ok": True,
        "folder": str(root),
        "scanned_folders": len(candidates),
        "filtered_non_games": filtered_non_games,
        "games": games,
    }
