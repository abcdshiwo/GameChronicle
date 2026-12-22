"""Game Cover Search & Downloader with dedicated Retro/Emulator + Modern PC/Console pipelines.

Zero API key required.
- Retro / Emulator games (`platform in ("模拟器", "掌机实机")`):
  1. Local Pegasus Frontend G authentic boxart index (`data/pegasus_catalog.json`, offline & instant!)
  2. Official Libretro Thumbnails CDN (`raw.githubusercontent.com/libretro-thumbnails/.../Named_Boxarts/`)
     covering PS1/PS2/PS3/PSP/PSV/SS/DC/MD/FC/SFC/GB/GBC/GBA/NDS/3DS/N64/NGC/Wii/Wii U/Xbox/Arcade
  3. Bangumi v0 Game DB (`POST api.bgm.tv/v0/search/subjects`, type=4) with strict title validation
  (Never polls unrelated Steam/GOG PC shovelware onto 1990s retro console games!)
- Modern PC / Console games (`Steam`, `Epic`, `GOG`, `Xbox`, `PlayStation`, `Switch / NS2`, `Windows`):
  Steam Store CDN (portrait 600x900) + Bangumi v0 + GOG Catalog with strict relevance scoring.
"""
from __future__ import annotations

import atexit
import contextlib
import html as _html
import io
import ipaddress
import json
import os
import re
import secrets
import socket
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Callable

import httpx
from PIL import Image

from app import db
from app.config import COVERS_DIR, DATA_DIR, is_demo_or_trial_game

_UA = "GameChronicle/1.0 (https://github.com/ZeldaBreath/GameChronicle)"
_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
_PEGASUS_CATALOG_FILE = DATA_DIR / "pegasus_catalog.json"
_LIBRETRO_CACHE_DIR = DATA_DIR / "libretro_cache"
_RETRO_ALIAS_CACHE_FILE = DATA_DIR / "retro_title_alias_cache.json"
_LAUNCHBOX_CACHE_FILE = DATA_DIR / "launchbox_boxart_cache.json"
_THEGAMESDB_CACHE_FILE = DATA_DIR / "thegamesdb_boxart_cache.json"
_GAMETDB_SWITCH_FILE = DATA_DIR / "gametdb_switch.txt"
_SWITCH_TITLEID_CACHE_FILE = DATA_DIR / "switch_titleid_cache.json"
_LIBRETRO_CACHE_TTL_SEC = 30 * 86400
_LAUNCHBOX_CACHE_TTL_SEC = 30 * 86400
_THEGAMESDB_CACHE_TTL_SEC = 30 * 86400
_GAMETDB_CACHE_TTL_SEC = 14 * 86400
_LAUNCHBOX_SEM = threading.Semaphore(2)
_LAUNCHBOX_RATE_LOCK = threading.Lock()
_LAUNCHBOX_LAST_REQ_TS = 0.0
_TGDB_SEM = threading.Semaphore(3)
_LAUNCHBOX_MEM_CACHE: dict[str, Any] | None = None
_THEGAMESDB_MEM_CACHE: dict[str, Any] | None = None
_SWITCH_TITLEID_MEM_CACHE: dict[str, str] | None = None
_RETRO_ALIAS_MEM_CACHE: dict[str, Any] | None = None
_GAMETDB_FETCH_LOCK = threading.Lock()
_DISK_WRITE_LOCK = threading.Lock()
_CACHE_DIRTY_FLAGS: dict[str, bool] = {}
_CACHE_LAST_FLUSH_TS: dict[str, float] = {}
_CACHE_FLUSH_INTERVAL_SEC = 3.0
_GAMETDB_SWITCH_INDEX: tuple[float, list[tuple[str, str, str]]] | None = None  # (mtime, [(code, title, norm_title)])
_GAMETDB_UNREACHABLE_UNTIL = 0.0
_GAMETDB_UNREACHABLE_PROXY = ""
_STEAM_STORE_LOCK = threading.Lock()
_STEAM_STORE_UNREACHABLE_UNTIL = 0.0
_STEAM_STORE_UNREACHABLE_PROXY: str | None = None
_STEAM_STORE_FAIL_STREAK = 0

# All platform/sub_platform spellings that should route to the Nintendo Switch / Switch 2 physical boxart pipeline
_SWITCH_PLATFORM_TOKENS_LOWER: set[str] = {
    "switch / ns2",
    "switch 模拟",
    "nintendo switch",
    "nintendo switch 2",
    "switch",
    "switch 2",
    "ns",
    "ns2",
    "yuzu",
    "ryujinx",
    "citron",
    "eden",
    "sudachi",
    "suyu",
    "torzu",
}


def _is_switch_platform(platform: str = "", sub_platform: str = "") -> bool:
    pl = (platform or "").strip().lower()
    sl = (sub_platform or "").strip().lower()
    return (pl in _SWITCH_PLATFORM_TOKENS_LOWER) or (sl in _SWITCH_PLATFORM_TOKENS_LOWER)


def _normalize_platform_key(platform_key: str) -> str:
    pk = (platform_key or "").strip()
    if pk.lower() in _SWITCH_PLATFORM_TOKENS_LOWER:
        return "Switch / NS2"
    return pk


# Map GameChronicle platform / sub_platform -> TheGamesDB platform_id[] list (first = newest gen)
_THEGAMESDB_PLATFORMS: dict[str, tuple[str, ...]] = {
    "Switch / NS2": ("5021", "4971"),
    "Switch 模拟": ("5021", "4971"),
    "NS2": ("5021", "4971"),
    "Switch": ("4971",),
    # Modern PSN defaults strictly to PS5 + PS4 — NEVER bleed legacy PS3/PS2/PS1/PSP cases onto PS4/PS5 titles!
    "PlayStation": ("4980", "4919"),
    "PS5": ("4980",),
    "PS4": ("4919",),
    "PS3": ("12",),
    "PS2": ("11",),
    "PS1": ("10",),
    "PSP": ("13",),
    "PSV": ("39",),
    # Modern Xbox / XGP defaults strictly to Series X/S + Xbox One + PC — NEVER bleed Xbox 360 / OG Xbox unless calibrated!
    "Xbox / XGP": ("4981", "4920", "1"),
    "Xbox 主机": ("4981", "4920"),
    "XSX": ("4981",),
    "Xbox One": ("4920",),
    "Xbox 360": ("15",),
    "PC XGP": ("1",),
    "Xbox / 360": ("15", "14"),
    "Steam": ("1",),
    "GOG": ("1",),
    "Epic Games": ("1",),
    "Ubisoft": ("1",),
    "EA App": ("1",),
    "Battle.net": ("1",),
    "WeGame": ("1",),
    "Windows": ("1",),
    "其它": ("1",),
    "3DS": ("4912",),
    "NDS": ("8",),
    "Wii U": ("38",),
    "Wii": ("9",),
    "NGC": ("2",),
    "N64": ("3",),
    "GBA": ("5",),
    "GB / GBC": ("41", "4"),
    "SFC": ("6",),
    "FC": ("7",),
    "MD": ("18", "36"),
    "DC": ("16",),
    "SS": ("17",),
    "街机 Arcade": ("23",),
    "Atari / 其它": ("22", "26", "27", "4924"),
}

# Retro platforms whose authentic retail physical cases are square CD jewel cases or square cardboard/3DS boxes
# (never treat genuine 1:1 / ~1.15 physical covers on these systems as non-portrait errors!)
_SQUARE_CASE_SUB_PLATFORMS: set[str] = {
    "PS1",
    "DC",
    "SS",
    "GB / GBC",
    "GBA",
    "NDS",
    "3DS",
    "PCE",
    "Atari / 其它",
}

# Map GameChronicle platform / sub_platform -> exact LaunchBox GamesDB platform strings
_LAUNCHBOX_PLATFORMS: dict[str, tuple[str, ...]] = {
    "Switch / NS2": ("Nintendo Switch 2", "Nintendo Switch"),
    "Switch 模拟": ("Nintendo Switch 2", "Nintendo Switch"),
    "NS2": ("Nintendo Switch 2", "Nintendo Switch"),
    "Switch": ("Nintendo Switch",),
    # Modern PSN defaults strictly to PS5 + PS4 — NEVER bleed PS3/PS2/PS1/PSP boxart onto modern PlayStation libraries!
    "PlayStation": (
        "Sony Playstation 5",
        "Sony Playstation 4",
    ),
    # Modern Xbox / XGP defaults strictly to XSX + Xbox One + PC — NEVER bleed Xbox 360 / OG Xbox unless explicitly calibrated!
    "Xbox / XGP": (
        "Microsoft Xbox Series X/S",
        "Microsoft Xbox One",
        "Windows",
    ),
    "Xbox 主机": (
        "Microsoft Xbox Series X/S",
        "Microsoft Xbox One",
    ),
    "XSX": ("Microsoft Xbox Series X/S",),
    "Xbox One": ("Microsoft Xbox One",),
    "Xbox 360": ("Microsoft Xbox 360",),
    "PC XGP": ("Windows",),
    "PS5": ("Sony Playstation 5",),
    "PS4": ("Sony Playstation 4",),
    "PS3": ("Sony Playstation 3",),
    "PS2": ("Sony Playstation 2",),
    "PS1": ("Sony Playstation",),
    "PSP": ("Sony PSP",),
    "PSV": ("Sony Playstation Vita",),
    "3DS": ("Nintendo 3DS",),
    "NDS": ("Nintendo DS",),
    "GBA": ("Nintendo Game Boy Advance",),
    "GB / GBC": ("Nintendo Game Boy Color", "Nintendo Game Boy"),
    "N64": ("Nintendo 64",),
    "NGC": ("Nintendo GameCube",),
    "Wii": ("Nintendo Wii",),
    "Wii U": ("Nintendo Wii U",),
    "SFC": ("Super Nintendo Entertainment System",),
    "FC": ("Nintendo Entertainment System", "Nintendo Famicom Disk System"),
    "MD": ("Sega Genesis", "Sega Mega Drive", "Sega 32X"),
    "DC": ("Sega Dreamcast",),
    "SS": ("Sega Saturn",),
    "Xbox / 360": ("Microsoft Xbox 360", "Microsoft Xbox"),
    "街机 Arcade": ("Arcade",),
    "Steam": ("Windows",),
    "GOG": ("Windows",),
    "Epic Games": ("Windows",),
    "Ubisoft": ("Windows",),
    "EA App": ("Windows",),
    "Battle.net": ("Windows",),
    "WeGame": ("Windows",),
    "Windows": ("Windows",),
    "其它": ("Windows",),
}

_LAUNCHBOX_SHORT_LABEL: dict[str, str] = {
    "nintendo switch 2": "NS2",
    "nintendo switch": "Switch",
    "sony playstation 5": "PS5",
    "sony playstation 4": "PS4",
    "sony playstation 3": "PS3",
    "sony playstation 2": "PS2",
    "sony playstation": "PS1",
    "sony psp": "PSP",
    "sony playstation portable": "PSP",
    "sony playstation vita": "PSV",
    "microsoft xbox series x/s": "XSX",
    "microsoft xbox series x": "XSX",
    "microsoft xbox one": "Xbox One",
    "microsoft xbox 360": "Xbox 360",
    "microsoft xbox": "Xbox",
    "nintendo 3ds": "3DS",
    "nintendo ds": "NDS",
    "nintendo game boy advance": "GBA",
    "nintendo game boy color": "GBC",
    "nintendo game boy": "GB",
    "nintendo 64": "N64",
    "nintendo gamecube": "NGC",
    "nintendo wii u": "Wii U",
    "nintendo wii": "Wii",
    "super nintendo entertainment system": "SFC",
    "super nintendo (snes)": "SFC",
    "nintendo entertainment system": "FC",
    "nintendo entertainment system (nes)": "FC",
    "nintendo famicom disk system": "FDS",
    "sega genesis": "MD",
    "sega mega drive": "MD",
    "sega 32x": "32X",
    "sega dreamcast": "DC",
    "sega saturn": "SS",
    "arcade": "Arcade",
    "atari 2600": "Atari 2600",
    "atari 5200": "Atari 5200",
    "atari 7800": "Atari 7800",
    "atari lynx": "Atari Lynx",
    "windows": "PC",
    "pc": "PC",
}

# Benign edition/platform fluff tokens that may differ between a base title and a retail boxart title.
# Substantive spin-off / subtitle words ("umbrella", "corps", "strikers", "origins", "tactics", "zero", etc.)
# are NEVER in this set, preventing base titles like "Resident Evil" from hijacking "Resident Evil Umbrella Corps"!
_EDITION_FLUFF_TOKENS: set[str] = {
    "the", "of", "and", "to", "in", "for", "a", "an",
    "hd", "remaster", "remastered", "definitive", "deathinitive", "edition", "complete", "deluxe",
    "ultimate", "ultimatum", "goty", "gold", "special", "standard", "digital", "enhanced", "console",
    "directors", "director", "cut", "anniversary", "plus", "dx", "ver", "version", "legacy",
    "nintendo", "switch", "ps3", "ps4", "ps5", "psv", "vita", "xbox", "one", "series", "xsx", "xone",
    "pc", "windows", "win10", "steam", "game", "year", "eu", "us", "jp", "asia", "chinese", "english",
    "trophies", "trophy",
}
_CJK_FLUFF_RE = re.compile(
    r"(?:高清版|完全版|决定版|加强版|中文版|汉化版|特别版|豪华版|年度版|典藏版|终极版|普通版|标准版|数字版|复刻版|移植版|合集|加强|中文|汉化|重制版|版)$"
)
# Official cross-region franchise equivalences (e.g. "Biohazard: Umbrella Corps" == "Resident Evil Umbrella Corps")
_REGION_FRANCHISE_FOLDS: tuple[tuple[str, str], ...] = (
    ("biohazard", "resident evil"),
    ("rockman", "mega man"),
    ("ryu ga gotoku", "yakuza"),
    ("gyakuten saiban", "ace attorney"),
    ("project zero", "fatal frame"),
    ("pocket monsters", "pokemon"),
    ("xenobladex", "xenoblade chronicles x"),
    ("xenoblade x", "xenoblade chronicles x"),
    ("xenoblade3", "xenoblade chronicles 3"),
    ("xenoblade 3", "xenoblade chronicles 3"),
    ("xenoblade2", "xenoblade chronicles 2"),
    ("xenoblade 2", "xenoblade chronicles 2"),
    ("monster hunter xx", "monster hunter generations ultimate"),
)

# Map GameChronicle canonical sub_platform -> official libretro-thumbnails GitHub repo names
_LIBRETRO_REPOS: dict[str, list[str]] = {
    "PS1": ["Sony_-_PlayStation"],
    "PS2": ["Sony_-_PlayStation_2"],
    "PS3": ["Sony_-_PlayStation_3"],
    "PSP": ["Sony_-_PlayStation_Portable"],
    "PSV": ["Sony_-_PlayStation_Vita"],
    "SS": ["Sega_-_Saturn"],
    "DC": ["Sega_-_Dreamcast"],
    "MD": ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_32X"],
    "FC": ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"],
    "SFC": ["Nintendo_-_Super_Nintendo_Entertainment_System"],
    "GB / GBC": ["Nintendo_-_Game_Boy_Color", "Nintendo_-_Game_Boy"],
    "GBA": ["Nintendo_-_Game_Boy_Advance"],
    "NDS": ["Nintendo_-_Nintendo_DS"],
    "3DS": ["Nintendo_-_Nintendo_3DS"],
    "N64": ["Nintendo_-_Nintendo_64"],
    "NGC": ["Nintendo_-_GameCube"],
    "Wii": ["Nintendo_-_Wii"],
    "Wii U": ["Nintendo_-_Wii_U"],
    "Xbox / 360": ["Microsoft_-_Xbox_360", "Microsoft_-_Xbox"],
    "街机 Arcade": ["FBNeo_-_Arcade_Games", "MAME"],
    "Atari / 其它": ["Atari_-_2600", "Atari_-_5200", "Atari_-_7800", "Atari_-_Lynx"],
}

# Map canonical sub_platform OR modern platform -> Bangumi v0 `meta_tags` query tags & acceptable aliases
_BANGUMI_PLATFORM_TAGS: dict[str, list[str]] = {
    # Retro / Emulator sub-platforms
    "PS1": ["PS", "PS1", "PSX"],
    "PS2": ["PS2"],
    "PS3": ["PS3"],
    "PSP": ["PSP"],
    "PSV": ["PSV", "PSVita"],
    "SS": ["SS", "Saturn"],
    "DC": ["DC", "Dreamcast"],
    "MD": ["MD", "MegaDrive", "Genesis"],
    "FC": ["FC", "NES", "FDS"],
    "SFC": ["SFC", "SNES"],
    "GB / GBC": ["GBC", "GB"],
    "GBA": ["GBA"],
    "NDS": ["NDS", "DS"],
    "3DS": ["3DS"],
    "N64": ["N64"],
    "NGC": ["NGC", "GC", "GameCube"],
    "Wii": ["Wii"],
    "Wii U": ["WiiU", "Wii U"],
    "Xbox / 360": ["Xbox360", "X360", "Xbox", "XBOX"],
    "街机 Arcade": ["街机", "ARC", "Arcade"],
    "Switch 模拟": ["NS", "Switch", "NS2", "Switch 2"],
    # Modern Consoles & PC platforms (strict platform + generation lock — never mix old-gen covers!)
    "Switch / NS2": ["NS", "Switch", "NS2", "Switch 2"],
    "NS2": ["NS2", "Switch 2", "NS", "Switch"],
    "Switch": ["NS", "Switch"],
    "PlayStation": ["PS5", "PS4"],
    "PS5": ["PS5"],
    "PS4": ["PS4"],
    "Xbox / XGP": ["XSX", "Xbox Series X/S", "XboxOne", "Xbox One", "PC"],
    "Xbox 主机": ["XSX", "Xbox Series X/S", "XboxOne", "Xbox One"],
    "XSX": ["XSX", "Xbox Series X/S", "Xbox"],
    "Xbox One": ["XboxOne", "Xbox One", "Xbox"],
    "Xbox 360": ["Xbox360", "X360"],
    "PC XGP": ["PC", "Windows", "XboxOne", "XSX"],
    "Steam": ["PC", "Windows"],
    "GOG": ["PC", "Windows"],
    "Epic Games": ["PC", "Windows"],
    "Ubisoft": ["PC", "Windows"],
    "EA App": ["PC", "Windows"],
    "Battle.net": ["PC", "Windows"],
    "WeGame": ["PC", "Windows"],
    "Windows": ["PC", "Windows"],
    "其它": ["PC", "Windows"],
    "掌机实机": ["3DS", "NDS", "PSP", "PSV", "GBA", "GBC", "GB", "NS"],
}

# Detect Bangumi entries whose cover image is almost certainly an OLDER console's physical boxart
# (e.g. Miitopia 2016 3DS boxart tagged ['3DS', 'NS'], or TWEWY 2007 NDS boxart tagged ['NDS', 'NS'])
_LEGACY_CONSOLE_TAGS_LOWER: set[str] = {
    "3ds", "nds", "ds", "wii", "wiiu", "wii u", "gba", "gb", "gbc", "ngc", "gc", "gamecube",
    "n64", "fc", "nes", "fds", "sfc", "snes", "ps", "ps1", "psx", "ps2", "ps3", "psp", "psv", "psvita",
    "ss", "saturn", "dc", "dreamcast", "md", "megadrive", "genesis", "xbox", "xbox360", "x360",
}
_MODERN_LEGACY_CUTOFF: dict[str, str] = {
    "Switch / NS2": "2017-03-03",
    "NS2": "2025-06-05",
    "Switch": "2017-03-03",
    "Switch 模拟": "2017-03-03",
    "PlayStation": "2013-11-15",
    "PS5": "2020-11-12",
    "PS4": "2013-11-15",
    "Xbox / XGP": "2013-11-22",
    "Xbox 主机": "2013-11-22",
    "XSX": "2020-11-10",
    "Xbox One": "2013-11-22",
    "PC XGP": "2013-01-01",
    "Steam": "2010-01-01",
    "GOG": "2010-01-01",
    "Epic Games": "2018-01-01",
    "Ubisoft": "2010-01-01",
    "EA App": "2010-01-01",
    "Battle.net": "2010-01-01",
    "WeGame": "2010-01-01",
    "Windows": "2010-01-01",
    "其它": "2010-01-01",
}

_XBOX_OR_PC_PLATFORMS_LOWER: set[str] = {
    "xbox / xgp", "xbox 主机", "xsx", "xbox one", "xbox 360", "pc xgp",
    "steam", "gog", "epic games", "ubisoft", "ea app", "battle.net", "wegame", "windows",
}
_RIVAL_CONSOLE_TAGS_LOWER: set[str] = {
    "ps", "ps1", "psx", "ps2", "ps3", "ps4", "ps5", "psp", "psv", "psvita",
    "ns", "switch", "ns2", "3ds", "nds", "ds", "wii", "wiiu", "wii u",
}

# Generic or truncated folder/edition fragments that should NEVER get an unrelated auto-fetched cover in batch mode
_AMBIGUOUS_TITLES_LOWER: set[str] = {
    "其他", "其它", "other", "misc", "unknown", "game", "games", "screenshots",
    "definitive edition", "eternal collection", "deluxe edition", "complete edition",
    "ultimate edition", "goty edition", "gold edition", "special edition",
    "remastered", "hd collection", "hd", "demo", "trial",
}

# Complete vocabulary of Bangumi hardware platform tags used to detect cross-platform conflicts
_ALL_BGM_PLATFORM_TAGS_LOWER: set[str] = {
    "pc", "windows", "mac", "linux", "web", "android", "ios", "mobile", "手游",
    "ns", "switch", "ns2", "switch 2", "ps", "ps1", "psx", "ps2", "ps3", "ps4", "ps5", "psp", "psv", "psvita",
    "ss", "saturn", "dc", "dreamcast", "md", "megadrive", "genesis",
    "fc", "nes", "fds", "sfc", "snes", "gb", "gbc", "gba", "nds", "ds", "3ds",
    "n64", "ngc", "gc", "gamecube", "wii", "wiiu", "wii u",
    "xbox", "xbox360", "x360", "xboxone", "xsx", "街机", "arc", "arcade",
    "pce", "ws", "wsc", "ngp", "3do", "atari",
}

_CACHE_LOCK = threading.RLock()
_LIBRETRO_REPO_LOCKS: dict[str, threading.Lock] = {}
_PEGASUS_INDEX_CACHE: tuple[float, list[dict[str, Any]]] | None = None
_LIBRETRO_MEM_CACHE: dict[str, list[tuple[str, str, str, str, str]]] = {}  # repo -> [(fn, norm_full, norm_head, norm_tail, tags)]
_ROMAN_NUM_MAP = {"ii": "2", "iii": "3", "iv": "4", "vi": "6", "vii": "7", "viii": "8", "ix": "9"}
_CJK_NUM_MAP = {"二": "2", "三": "3", "叁": "3", "四": "4", "五": "5", "六": "6", "七": "7", "八": "8"}
_DISC_SERIAL_RE = re.compile(r"\b([S][CL][A-Z]{2})[_-](\d{3})\.?(\d{2})\b", re.IGNORECASE)
_DISC_SERIAL_BYTES_RE = re.compile(rb"([S][CL][A-Z]{2})[_-](\d{3})\.?(\d{2})")


_T2S_TRANS = str.maketrans(
    "屍體進劍龍惡戰聖無雙曉傳說國紀錄異軌跡寶夢靈響閃紅蓮櫻華樂鐵拳獵滅決極終裝機動實驗試遊戲臺灣風雲電腦網絡銀關門開間時書畫聲愛與為從這個們對於經過後裡還會讓給將點線數據圖標籤頁邊欄彈鍵盤視頻詞譜調節難簡單複雜級長舊壞醜勝負贏輸擊禦備護藥鑰務劇話選項獎盃隊頭競場聯獨復懷續圍陣軍艦師醫學園團黨幫協議條約黃恆虛謊謎陰謀詭計災毀創絕懼氣榮嚴義甦蘇誌冊鑑辭檔軸廢區峽監獄營館馬橋樑礦廠發衛縫轉迴變喚馭獸馴鍛鍊飪釣種採買賣賭賽煉廟鎮島嶼陸爺姊盜賊導藝興啟當戶歷險遺產編況籃運連盡淵軒轅俠譚歸來貓鳥魚蟲樹鋼鑽綠藍蒼輝爍斬殺飛躍尋現衝鎖換組鑲職賦屬幣積羈絆親誠繁貿資糧術襲堅談統稱絲綢訊補證擴慶預購佔離評討論壇優語韓亞歐漢亂奧擋彈處燒凍痺緩療敵隱潛鉤繩騎駕駛準飢餓溫負萬億貴賤問題號碼螢軟硬顯桿帶碟讀暁剣竜戦悪獣実験対伝鉄桜楽駅沢辺図売続独",
    "尸体进剑龙恶战圣无双晓传说国纪录异轨迹宝梦灵响闪红莲樱华乐铁拳猎灭决极终装机动实验试游戏台湾风云电脑网络银关门开间时书画声爱与为从这个们对于经过后里还会让给将点线数据图标签页边栏弹键盘视频词谱调节难简单复杂级长旧坏丑胜负赢输击御备护药钥务剧话选项奖杯队头竞场联独复怀续围阵军舰师医学园团党帮协议条约黄恒虚谎谜阴谋诡计灾毁创绝惧气荣严义苏苏志册鉴辞档轴废区峡监狱营馆马桥梁矿厂发卫缝转回变唤驭兽驯锻炼饪钓种采买卖赌赛炼庙镇岛屿陆爷姐盗贼导艺兴启当户历险遗产编况篮运连尽渊轩辕侠谭归来猫鸟鱼虫树钢钻绿蓝苍辉烁斩杀飞跃寻现冲锁换组镶职赋属币积羁绊亲诚繁贸资粮术袭坚谈统称丝绸讯补证扩庆预购占离评讨论坛优语韩亚欧汉乱奥挡弹处烧冻痹缓疗敌隐潜钩绳骑驾驶准饥饿温负万亿贵贱问题号码荧软硬显杆带碟读晓剑龙战恶兽实验对传铁樱乐站泽边图卖续独",
)


def _t2s(s: str) -> str:
    """Fast zero-dependency Traditional -> Simplified Chinese normalization for game titles."""
    return (s or "").translate(_T2S_TRANS)


def _split_camel_case(s: str) -> str:
    """Split joined CamelCase Latin tokens (e.g. 'KillingFloor2Beta' -> 'Killing Floor 2 Beta', 'UmiharaKawase' -> 'Umihara Kawase')."""
    t = re.sub(r"([a-z])([A-Z])", r"\1 \2", s or "")
    t = re.sub(r"([A-Za-z])(\d)", r"\1 \2", t)
    t = re.sub(r"(\d)([A-Za-z])", r"\1 \2", t)
    return re.sub(r"\s+", " ", t).strip()


def _strip_diacritics(s: str) -> str:
    """Fold Latin diacritics (e.g. 'Pokémon' -> 'Pokemon', 'Café' -> 'Cafe') without touching CJK/Kana."""
    import unicodedata

    out_chars: list[str] = []
    for ch in (s or ""):
        if ord(ch) < 128 or ord(ch) >= 0x2E80:
            out_chars.append(ch)
        else:
            decomp = unicodedata.normalize("NFD", ch)
            out_chars.append("".join(c for c in decomp if unicodedata.category(c) != "Mn"))
    return "".join(out_chars)


# Hardware generation / OS phrases whose digit ("2", "3", "4", "5", "10", "360") is NOT a game sequel number
_HW_EDITION_PHRASE_RE = re.compile(
    r"\b(?:nintendo\s+switch\s+2\s+edition|switch\s+2\s+edition|nintendo\s+switch\s+2|switch\s+2|"
    r"ns\s*2\s+edition|ns\s*2|nintendo\s+switch\s+edition|nintendo\s+switch\s+ver|"
    r"ps\s*4\s*(?:&|and|/)\s*ps\s*5|ps\s*5\s*(?:&|and|/)\s*ps\s*4|playstation\s*[345]|ps\s*[345]|"
    r"for\s+windows\s*10|windows\s*10(?:\s+edition)?|xbox\s+series\s*x(?:/s|\|s)?|xbox\s+360)\b",
    re.IGNORECASE,
)

# Optional creator/publisher brand prefixes that often appear on one store ("Tom Clancy's Splinter Cell: Blacklist")
# but not another ("Splinter Cell Blacklist")
_CREATOR_PREFIX_RE = re.compile(
    r"^(?:tom clancy s|sid meier s|marvel s|clive barker s|american mcgee s|disney s)\s+",
    re.IGNORECASE,
)


def _norm(s: str) -> str:
    s = _strip_diacritics(_t2s((s or "").lower().strip()))
    s = re.sub(r"[™®©:：·\-—–─_.,!?()\[\]【】（）《》/'\"`〜～~+]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _cjk_compact(s: str) -> str:
    """Compact CJK/alnum title ignoring punctuation and helper particles like 的/之."""
    s = _norm(s).replace(" ", "")
    return re.sub(r"[的之]", "", s)


def _extract_sequel_nums(s: str) -> set[str]:
    """Extract significant sequel numbers (>1) from a title, normalizing Roman II/III/IV.

    Strips hardware-edition labels like 'Nintendo Switch 2 Edition' first so the console
    generation digit '2' never triggers a false sequel mismatch against base titles!
    """
    ns = _HW_EDITION_PHRASE_RE.sub(" ", _norm(s))
    ns = re.sub(r"\s+", " ", ns).strip()
    nums: set[str] = set()
    for d in re.findall(r"\d+", ns):
        # Ignore 4-digit years like 1999 / 2006 / 1943
        if len(d) == 4 and (d.startswith(("19", "20"))):
            continue
        if d != "1":
            nums.add(d)
    for tok in ns.split():
        if tok in _ROMAN_NUM_MAP:
            nums.add(_ROMAN_NUM_MAP[tok])
    # Single trailing CJK sequel numeral (e.g. "天诛 叁")
    m_cjk = re.search(r"([二三叁四五六七八])$", ns)
    if m_cjk and m_cjk.group(1) in _CJK_NUM_MAP:
        nums.add(_CJK_NUM_MAP[m_cjk.group(1)])
    return nums


def _normalize_fullwidth(s: str) -> str:
    """Normalize fullwidth Latin/digits/Roman numerals, curly quotes & ®/™ symbols for accurate cross-source matching."""
    import unicodedata

    t = (s or "").replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    # Preserve spacing when ®/™ sits between word and digit (e.g. "Patapon™2" -> "Patapon 2")
    t = re.sub(r"[™®©](?=[A-Za-z0-9])", " ", t)
    t = t.replace("™", "").replace("®", "").replace("©", "")
    t = unicodedata.normalize("NFKC", t)
    # PSN exports often encode ": " as "_ " (e.g. "Dead Nation_ Apocalypse Edition")
    t = re.sub(r"(?<=\w)_\s+", ": ", t)
    return t


def _clean_search_name(name: str) -> str:
    s = _normalize_fullwidth(name).strip()
    s = s.replace("《", " ").replace("》", " ").replace("─", " - ")
    s = re.sub(r"\s*[-–—]\s*(?:Windows|Steam|GOG|Epic|PS5|PS4|PS3|Switch|NS2?|Xbox|UE)\b.*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:Disc|Disk|CD)\s*[A-D1-9]\b.*$", "", s, flags=re.IGNORECASE)
    # Strip trailing platform / OS / PSN trophy tags (e.g. "PS4 & PS5", "for Windows 10", "Trophies")
    s = re.sub(
        r"\s*[\(\[]?\s*(?:PS4\s*(?:&|and|/)\s*PS5|PS5\s*(?:&|and|/)\s*PS4|for\s+PS[345]|PS[345]|PS\s*Vita|"
        r"for\s+Windows(?:\s+10)?|Windows\s+10\s+Edition|Windows\s+Edition|PC\s+Edition|"
        r"Xbox\s+Series\s+X(?:/S|\|S)?|Xbox\s+One|Xbox\s+360)\s*[\)\]]?\s*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(r"\s*\(\s*PC\s*\)\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:Trophies|Trophy\s+Set)\s*$", "", s, flags=re.IGNORECASE)
    # Strip regional language tags like "(TC Ver.)", "(SC Ver.)", "(中英文版)", "(中文版)", "日文版"
    s = re.sub(
        r"\s*\(\s*(?:TC|SC|CN|JP|EN|KR|CHT|CHS|Asia|Asian|Chinese|English(?:/Chinese)?)\s*(?:Ver\.?|Version)?\s*\)\s*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r"\s*\(\s*(?:中英文版|中韩文版|中英韩文版|中文版|日文版|英文版|韩文版|繁中版|简中版|亚版|港版)\s*\)\s*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(
        r"\s*(?:[-–—]\s*)?(?:中英文版|中韩文版|中英韩文版|中文版|日文版|英文版|韩文版|繁中版|简中版|最终版|传承版)\s*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    # Strip build / patch / demo / trial / beta noise (incl. PSN "ver_1_22474487139")
    s = re.sub(r"\s*[-–—]?\s*\b(?:Ver\.?\s*[\d.]+|ver_[\d_]+|v\d+[\d.]*(?:\s*build\s*[\d._]+)?)\b.*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*\(\s*(?:Beta|Alpha|Demo|Trial|Test)\s*\)\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"(?:\s+|(?<=[a-z0-9]))(?:DEMO(?:\s+Version\s*\d*)?|Trial(?:\s+Version)?|Beta)\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*(?:特别体验版|体験版|体验版|試遊版|试玩版|内容|Content)\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+Nintendo\s+Switch\s+Ver\.?\s*$", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*\+\s*$", "", s)
    if " _ " in s:
        s = s.split(" _ ", 1)[0].strip()
    if " / " in s and len(s) > 22:
        s = s.split(" / ", 1)[0].strip()
    s = re.sub(r"\s+", " ", s).strip(" -–—_─")
    return s


def _extract_query_variants(raw_name: str) -> list[str]:
    """Extract clean bilingual, Traditional->Simplified, CamelCase-split & subtitle variants."""
    cleaned = _clean_search_name(raw_name)
    out: list[str] = []
    seen: set[str] = set()

    def _add(v: str) -> None:
        v = re.sub(r"\s+", " ", (v or "").strip(" -–—_─:："))
        if v and len(v) >= 2 and v.lower() not in seen:
            seen.add(v.lower())
            out.append(v)

    m = re.search(r"\(([^()]{2,50})\)\s*$", cleaned)
    if m:
        outer = cleaned[: m.start()].strip(" -–—_")
        inner = m.group(1).strip(" -–—_")
        _add(outer)
        _add(inner)
    _add(cleaned)
    # Traditional -> Simplified Chinese variant (e.g. '俺屍2 - 跨越俺的屍體前進吧' -> '俺尸2 - 跨越俺的尸体前进吧')
    simp = _t2s(cleaned)
    if simp != cleaned:
        _add(simp)
    # CamelCase split variant (e.g. 'KillingFloor2' -> 'Killing Floor 2', 'Sayonara UmiharaKawase' -> 'Sayonara Umihara Kawase')
    spaced = _split_camel_case(cleaned)
    if spaced != cleaned:
        _add(spaced)
    # Subtitle head/tail split for long CJK or dashed titles (e.g. '俺尸2 - 跨越俺的尸体前进吧' -> '俺尸2', '跨越俺的尸体前进吧')
    for src in (simp, cleaned):
        parts = [p.strip() for p in re.split(r"\s*[-—–─:：]\s*", src) if len(p.strip()) >= 2]
        if len(parts) >= 2:
            _add(parts[0])
            if len(parts[1]) >= 3:
                _add(parts[1])
    return out


def _is_ambiguous_title(name: str) -> bool:
    c = _clean_search_name(name).lower()
    if not c or c in _AMBIGUOUS_TITLES_LOWER:
        return True
    if re.match(r"^\d{3,8}$", c):
        return True
    return False


def _extract_disc_serial(editions: list[dict[str, Any]] | None = None) -> str:
    """Extract Sony PlayStation/PS2/PSP official disc serial (e.g. SCPS-55023, SCAJ-30004) from filename or ISO header."""
    for ed in (editions or []):
        rp = str(ed.get("rom_path") or "").strip()
        if not rp:
            continue
        m = _DISC_SERIAL_RE.search(rp)
        if m:
            return f"{m.group(1).upper()}-{m.group(2)}{m.group(3)}"
        p = Path(rp)
        if p.exists() and p.is_file() and p.suffix.lower() in (".iso", ".bin", ".img", ".mdf", ".cue"):
            try:
                with open(p, "rb") as f:
                    head = f.read(2 * 1024 * 1024)
                mb = _DISC_SERIAL_BYTES_RE.search(head)
                if mb:
                    return f"{mb.group(1).decode('ascii').upper()}-{mb.group(2).decode('ascii')}{mb.group(3).decode('ascii')}"
            except Exception:
                continue
    return ""


def _fold_region_franchise(ns: str) -> str:
    """Fold official regional franchise renames (e.g. Biohazard -> Resident Evil) for fair title scoring."""
    out = ns
    for jp_name, west_name in _REGION_FRANCHISE_FOLDS:
        if jp_name in out:
            out = re.sub(rf"\b{re.escape(jp_name)}\b", west_name, out)
    return re.sub(r"\s+", " ", out).strip()


def _match_score(query: str, candidate: str) -> float:
    """Strict, bilingual-aware similarity score in [0.0, 1.0] with sequel-number & subtitle guards."""
    nq_raw = _norm(query)
    nc_raw = _norm(candidate)
    if not nq_raw or not nc_raw:
        return 0.0
    if nq_raw == nc_raw:
        return 1.0

    nq = _fold_region_franchise(nq_raw)
    nc = _fold_region_franchise(nc_raw)
    if nq == nc:
        return 0.99

    # Sequel-number mismatch penalty (prevents "俄罗斯方块4D" matching "俄罗斯方块" or "妖怪ウォッチ4" matching "妖怪ウォッチ1")
    nums_q = _extract_sequel_nums(nq)
    nums_c = _extract_sequel_nums(nc)
    # If one side has a sequel number (>1) and the other explicitly says "1", treat "1" as a conflicting sequel number too!
    if nums_q and not nums_c and re.search(r"(?:^|\D)1(?:\D|$)", nc):
        nums_c = {"1"}
    elif nums_c and not nums_q and re.search(r"(?:^|\D)1(?:\D|$)", nq):
        nums_q = {"1"}
    num_penalty = 1.0
    if nums_q != nums_c:
        if nums_q and nums_c:
            num_penalty = 0.58 if not (nums_q & nums_c) else 0.85
        else:
            num_penalty = 0.66

    # Compact CJK comparison (handles "公主的皇冠" vs "公主皇冠", "恶魔城 月下夜想曲" vs "恶魔城X月下夜想曲")
    cq = _cjk_compact(nq)
    cc = _cjk_compact(nc)
    has_cjk_q = bool(re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", cq))
    has_cjk_c = bool(re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", cc))
    if cq and cc and has_cjk_q and has_cjk_c:
        if cq == cc:
            return round(0.98 * num_penalty, 3)
        if len(cq) >= 3 and len(cc) >= 3 and (cq in cc or cc in cq):
            shorter_s, longer_s = (cq, cc) if len(cq) <= len(cc) else (cc, cq)
            extra_cjk = longer_s.replace(shorter_s, "", 1).strip()
            extra_clean = _CJK_FLUFF_RE.sub("", extra_cjk).strip()
            ratio = len(shorter_s) / float(max(1, len(longer_s)))
            # Only grant high containment boost if the extra CJK suffix is edition fluff OR >= 75% overlap
            if not extra_clean or (ratio >= 0.75 and len(extra_clean) <= 1):
                return round((0.76 + 0.20 * ratio) * num_penalty, 3)
            # Substantive CJK subtitle difference (e.g. "怪物猎人" vs "怪物猎人物语"): cap modestly so exact match wins!
            if ratio >= 0.55 and len(extra_clean) <= 2:
                return round(min(0.68, 0.48 + 0.25 * ratio) * num_penalty, 3)

    # Token sets for Latin/English titles (normalize Roman numerals & strip hardware-gen edition phrases like "Switch 2 Edition")
    def _norm_tok(w: str) -> str:
        return _ROMAN_NUM_MAP.get(w, w)

    nq_no_hw = re.sub(r"\s+", " ", _HW_EDITION_PHRASE_RE.sub(" ", nq)).strip() or nq
    nc_no_hw = re.sub(r"\s+", " ", _HW_EDITION_PHRASE_RE.sub(" ", nc)).strip() or nc
    # Fold optional leading creator/brand possessive ("Tom Clancy's Splinter Cell" == "Splinter Cell")
    nq_nc = _CREATOR_PREFIX_RE.sub("", nq_no_hw).strip() or nq_no_hw
    nc_nc = _CREATOR_PREFIX_RE.sub("", nc_no_hw).strip() or nc_no_hw
    if (nq_nc != nq_no_hw) ^ (nc_nc != nc_no_hw):
        nq_no_hw = nq_nc
        nc_no_hw = nc_nc
        if nq_no_hw == nc_no_hw:
            return round(0.96 * num_penalty, 3)
    tq = {_norm_tok(w) for w in nq_no_hw.split() if (len(w) >= 2 or w.isdigit()) and w not in ("the", "of", "and", "to", "in")}
    tc = {_norm_tok(w) for w in nc_no_hw.split() if (len(w) >= 2 or w.isdigit()) and w not in ("the", "of", "and", "to", "in")}

    # Substring containment boost ONLY when extra tokens on the longer side are benign edition/platform fluff!
    # Prevents "Resident Evil" from hijacking "Resident Evil Umbrella Corps", or "Persona 5" hijacking "Persona 5 Strikers"!
    if len(nq_no_hw) >= 3 and len(nc_no_hw) >= 3 and (nq_no_hw in nc_no_hw or nc_no_hw in nq_no_hw):
        extra_tokens = (tq ^ tc) - _EDITION_FLUFF_TOKENS
        shorter = min(len(nq_no_hw), len(nc_no_hw))
        longer = max(len(nq_no_hw), len(nc_no_hw))
        if not extra_tokens:
            return round((0.78 + 0.20 * (shorter / float(longer))) * num_penalty, 3)
    elif len(nq) >= 2 and has_cjk_q and has_cjk_c and (nq in nc or nc in nq):
        # Short 2-char CJK titles like "上海" matching "上海 王朝": modest score only when sequel numbers match
        shorter = min(len(nq), len(nc))
        longer = max(len(nq), len(nc))
        if shorter / float(max(1, longer)) >= 0.55:
            return round((0.62 + 0.20 * (shorter / float(longer))) * num_penalty, 3)

    # Character-set guard for CJK queries (prevents "公主的皇冠" matching "重生长公主的日常"!)
    seq_ratio = SequenceMatcher(None, cq or nq, cc or nc).ratio()
    if has_cjk_q and has_cjk_c:
        parts_q = [_cjk_compact(p) for p in nq.split() if len(_cjk_compact(p)) >= 4]
        for pq in parts_q:
            if pq in cc and len(pq) / float(max(1, len(cc))) >= 0.65:
                return round(max(seq_ratio, 0.66 + 0.22 * (len(pq) / float(max(len(cc), len(pq))))) * num_penalty, 3)
        return round(seq_ratio * num_penalty, 3)

    if tq and tc:
        # Strip fluff tokens when checking core title identity so "Witcher 3 Complete Edition" == "Witcher 3"
        tq_core = tq - _EDITION_FLUFF_TOKENS or tq
        tc_core = tc - _EDITION_FLUFF_TOKENS or tc
        if tq_core == tc_core:
            return round(0.94 * num_penalty, 3)
        jacc = len(tq_core & tc_core) / float(len(tq_core | tc_core))
        blended = 0.68 * jacc + 0.32 * seq_ratio
        extra_sub = (tq_core ^ tc_core)
        # If substantive subtitle/spin-off words differ on EITHER side ("Umbrella Corps" vs "", "XX" vs "Rise"),
        # NEVER let raw prefix seq_ratio inflate the score above a safe cap!
        if extra_sub:
            if (tq_core - tc_core) and (tc_core - tq_core):
                return round(blended * num_penalty, 3)
            # One side is a strict subset of the other with substantive missing/extra words (e.g. base title vs spin-off)
            cap = 0.58 if len(extra_sub) >= 2 else 0.66
            return round(min(blended, cap) * num_penalty, 3)
        return round(max(seq_ratio, blended) * num_penalty, 3)
    return round(seq_ratio * num_penalty, 3)


def _normalize_proxy_url(raw: Any) -> str | None:
    p = str(raw or "").strip()
    if not p:
        return None
    if "://" not in p:
        p = f"http://{p}"
    return p


def _atomic_write_text(path: Path, text: str) -> None:
    """Crash-safe & concurrency-safe Windows atomic file replacement via unique temp file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_f = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp_f.write_text(text, encoding="utf-8")
        for attempt in range(3):
            try:
                os.replace(tmp_f, path)
                return
            except PermissionError:
                if attempt < 2:
                    time.sleep(0.05 * (attempt + 1))
                else:
                    raise
    finally:
        if tmp_f.exists():
            try:
                tmp_f.unlink()
            except Exception:
                pass


def _flush_json_cache(
    cache_key: str,
    path: Path,
    cache: dict[str, Any],
    *,
    max_entries: int = 0,
    trim_to: int = 0,
    indent: int | None = None,
    force: bool = False,
) -> None:
    """Debounced, lock-safe atomic flush: snapshots under `_CACHE_LOCK`, serializes & writes outside it."""
    now_m = time.monotonic()
    with _CACHE_LOCK:
        _CACHE_DIRTY_FLAGS[cache_key] = True
        if not force and (now_m - _CACHE_LAST_FLUSH_TS.get(cache_key, 0.0)) < _CACHE_FLUSH_INTERVAL_SEC:
            return
        if max_entries > 0 and len(cache) > max_entries:
            keep_n = trim_to if trim_to > 0 else int(max_entries * 0.85)
            keys = sorted(cache.keys(), key=lambda k: int((cache.get(k) or {}).get("ts") or 0))
            for k in keys[: len(cache) - keep_n]:
                cache.pop(k, None)
        snap = dict(cache)
        _CACHE_DIRTY_FLAGS[cache_key] = False
        _CACHE_LAST_FLUSH_TS[cache_key] = now_m
    try:
        payload = json.dumps(snap, ensure_ascii=False, indent=indent)
        with _DISK_WRITE_LOCK:
            _atomic_write_text(path, payload)
    except Exception:
        with _CACHE_LOCK:
            _CACHE_DIRTY_FLAGS[cache_key] = True


def flush_disk_caches(force: bool = True) -> None:
    """Persist any pending debounced JSON cover caches atomically to disk."""
    with _CACHE_LOCK:
        lb_dirty = bool(_CACHE_DIRTY_FLAGS.get("launchbox")) and _LAUNCHBOX_MEM_CACHE is not None
        tg_dirty = bool(_CACHE_DIRTY_FLAGS.get("thegamesdb")) and _THEGAMESDB_MEM_CACHE is not None
        sw_dirty = bool(_CACHE_DIRTY_FLAGS.get("switch_tid")) and _SWITCH_TITLEID_MEM_CACHE is not None
        ra_dirty = bool(_CACHE_DIRTY_FLAGS.get("retro_alias")) and _RETRO_ALIAS_MEM_CACHE is not None
    if lb_dirty and _LAUNCHBOX_MEM_CACHE is not None:
        _flush_json_cache("launchbox", _LAUNCHBOX_CACHE_FILE, _LAUNCHBOX_MEM_CACHE, max_entries=4000, trim_to=3500, force=force)
    if tg_dirty and _THEGAMESDB_MEM_CACHE is not None:
        _flush_json_cache("thegamesdb", _THEGAMESDB_CACHE_FILE, _THEGAMESDB_MEM_CACHE, max_entries=4000, trim_to=3500, force=force)
    if sw_dirty and _SWITCH_TITLEID_MEM_CACHE is not None:
        _flush_json_cache("switch_tid", _SWITCH_TITLEID_CACHE_FILE, _SWITCH_TITLEID_MEM_CACHE, indent=2, force=force)
    if ra_dirty and _RETRO_ALIAS_MEM_CACHE is not None:
        _flush_json_cache("retro_alias", _RETRO_ALIAS_CACHE_FILE, _RETRO_ALIAS_MEM_CACHE, indent=2, force=force)


atexit.register(flush_disk_caches)


def _build_client(timeout: float = 10.0) -> httpx.Client:
    proxy = _normalize_proxy_url(db.get_all_settings().get("ai_proxy"))
    kw: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": True,
        "headers": {"User-Agent": _UA},
    }
    if proxy:
        kw["proxy"] = proxy
    return httpx.Client(**kw)


def _load_pegasus_index() -> list[dict[str, Any]]:
    global _PEGASUS_INDEX_CACHE
    if not _PEGASUS_CATALOG_FILE.exists():
        return []
    try:
        mt = _PEGASUS_CATALOG_FILE.stat().st_mtime
        with _CACHE_LOCK:
            if _PEGASUS_INDEX_CACHE is not None and _PEGASUS_INDEX_CACHE[0] == mt:
                return _PEGASUS_INDEX_CACHE[1]
        data = json.loads(_PEGASUS_CATALOG_FILE.read_text(encoding="utf-8"))
        items = [it for it in (data.get("items") or []) if it.get("cover_local_path")]
        with _CACHE_LOCK:
            _PEGASUS_INDEX_CACHE = (mt, items)
        return items
    except Exception:
        return []


def _search_pegasus_local(
    query: str,
    sub_platform: str = "",
    alt_queries: list[str] | None = None,
    limit: int = 4,
) -> list[dict[str, Any]]:
    """Search authentic local boxart covers from the indexed Pegasus G catalog (instant & offline)."""
    items = _load_pegasus_index()
    if not items:
        return []
    queries = [q for q in [query, *(alt_queries or [])] if q and q.strip()]
    if not queries:
        return []

    scored: list[dict[str, Any]] = []
    for it in items:
        it_sub = str(it.get("sub_platform") or "")
        # Strict platform isolation: never apply another console's boxart onto a retro game
        same_sub = bool(sub_platform and it_sub == sub_platform)
        if sub_platform and not same_sub:
            continue

        cand_names = [it.get("title") or "", it.get("raw_title") or "", it.get("alt_title") or ""]
        best_sc = 0.0
        for q in queries:
            for cn in cand_names:
                if not cn:
                    continue
                s = _match_score(q, cn)
                if s > best_sc:
                    best_sc = s
        if best_sc < 0.72:
            continue
        cov_p = str(it.get("cover_local_path") or "")
        if not cov_p or not Path(cov_p).exists():
            continue
        # Slight bonus for exact sub_platform and non-Hack edition
        bonus = 0.04 if same_sub else 0.0
        if "hack" in (it.get("edition_label") or "").lower() or "hack" in (it.get("raw_title") or "").lower():
            bonus -= 0.03
        scored.append(
            {
                "title": f"{it.get('title') or ''} ({it_sub})" if it_sub else (it.get("title") or ""),
                "source": "天马本地盒绘",
                "url": f"/api/emulators/catalog-cover?path={urllib.parse.quote(cov_p)}",
                "local_path": cov_p,
                "steam_appid": "",
                "score": round(min(1.0, best_sc + bonus), 3),
            }
        )
    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored[:limit]


def _libretro_sanitize(name: str) -> str:
    return re.sub(r'[&*/:`<>?\\|"]', "_", (name or "").strip())


def _clean_english_rom_stem(raw: str) -> str:
    """Turn noisy Chinese-patched ROM stems like `BORDER_DOWN_C_HACK_BY_YZB1` or `SHANGHAI_DYNASTY` into clean English titles."""
    s = re.sub(r"\[[^\]]*\]", " ", raw or "")
    s = re.sub(r"[\u4e00-\u9fff]+.*", "", s).strip(" -_.")
    s = s.replace("_", " ")
    # Strip fan-translation / ripper noise tokens
    s = re.sub(
        r"\b(?:c\s+hack\s+by\s+\w+|hack\s+by\s+\w+|by\s+yzb\w*|yzb\w*|dclt\w*|chs\d*|chn\d*|rip\d*|full|700m|80min|test\d*|track\d+|disc\s*\d+|disk\s*[a-z0-9]+|cd\d+|v\d[\d.]*)\b.*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    s = re.sub(r"\s*\((?:Disc\s*\d+|Disk\s*\w+|Rev\s*\w+|v[\d.]+|\d+[SM]|En[^)]*|Beta|Proto|Unl|700m[^)]*)\)", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+", " ", s).strip(" -_.")
    # Strip dangling single letter like trailing " C" from "GRANDIA2 C" or "SGGG C"
    s = re.sub(r"\s+[cC]$", "", s).strip()
    return s


def _extract_english_rom_candidates(
    query: str,
    editions: list[dict[str, Any]] | None = None,
    extra_titles: list[str] | None = None,
) -> list[str]:
    """Build clean English base title candidates from query, extra titles, and edition ROM paths."""
    raw_names: list[str] = []
    for t in (extra_titles or []):
        if t and re.search(r"[A-Za-z]{3,}", t):
            raw_names.append(t)
    if re.search(r"[A-Za-z]{3,}", query or ""):
        raw_names.append(query)
    for ed in (editions or []):
        rp = str(ed.get("rom_path") or "").strip()
        if rp:
            p = Path(rp)
            if p.parent.name and re.search(r"[A-Za-z]{3,}", p.parent.name) and p.parent.name.lower() not in (
                "roms", "games", "ps1", "ps2", "ps3", "psp", "ss", "dc", "wii", "wiiu", "ngc", "gba", "gb", "gbc", "fc", "sfc", "md", "3ds", "nds",
            ):
                raw_names.append(p.parent.name)
            if p.stem and re.search(r"[A-Za-z]{3,}", p.stem):
                raw_names.append(p.stem)

    bases: list[str] = []
    seen: set[str] = set()
    for rn in raw_names:
        cleaned = _clean_english_rom_stem(rn)
        base = re.sub(r"\([^)]*\)", "", cleaned).strip(" -_.")
        base = re.sub(r"\s+", " ", base)
        if not base or len(base) < 3 or not re.search(r"[A-Za-z]{3,}", base):
            continue
        # Skip generic ripper placeholders like "test0music" or "slps 25234"
        if re.match(r"^(?:test\d*\w*|track\s*\d+|s[lc][pu][ms]\s*\d+|game|image|rom)$", base, re.IGNORECASE):
            continue
        k = base.lower()
        if k not in seen:
            seen.add(k)
            bases.append(base)
        # Also split trailing glued digit like "GRANDIA2" -> "GRANDIA 2" / "LAST BLADE2" -> "LAST BLADE 2"
        spaced = re.sub(r"([A-Za-z])(\d+)$", r"\1 \2", base)
        if spaced != base and spaced.lower() not in seen:
            seen.add(spaced.lower())
            bases.append(spaced)
    return bases[:8]


def _get_libretro_boxart_index(client: httpx.Client, repo: str) -> list[tuple[str, str, str, str, str]]:
    """Load (and disk-cache for 30 days) the exact `Named_Boxarts/*.png` file list for one Libretro repo.

    Uses the 2-step GitHub tree SHA lookup (`master` -> `Named_Boxarts`) so it is tiny and never truncated.
    Returns list of `(filename, norm_full, norm_head, norm_tail, region_tags_lower)`.
    """
    with _CACHE_LOCK:
        if repo in _LIBRETRO_MEM_CACHE:
            return _LIBRETRO_MEM_CACHE[repo]
        repo_lock = _LIBRETRO_REPO_LOCKS.setdefault(repo, threading.Lock())

    with repo_lock:
        with _CACHE_LOCK:
            if repo in _LIBRETRO_MEM_CACHE:
                return _LIBRETRO_MEM_CACHE[repo]

        _LIBRETRO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file = _LIBRETRO_CACHE_DIR / f"{repo}.json"
        filenames: list[str] = []

        if cache_file.exists():
            try:
                age = time.time() - cache_file.stat().st_mtime
                if age < _LIBRETRO_CACHE_TTL_SEC:
                    data = json.loads(cache_file.read_text(encoding="utf-8"))
                    if isinstance(data, list) and data:
                        filenames = [str(x) for x in data]
            except Exception:
                filenames = []

        if not filenames:
            try:
                r1 = client.get(f"https://api.github.com/repos/libretro-thumbnails/{repo}/git/trees/master", timeout=7.0)
                if r1.status_code == 200:
                    sha = next(
                        (x.get("sha") for x in (r1.json().get("tree") or []) if x.get("path") == "Named_Boxarts"),
                        "",
                    )
                    if sha:
                        r2 = client.get(
                            f"https://api.github.com/repos/libretro-thumbnails/{repo}/git/trees/{sha}",
                            timeout=12.0,
                        )
                        if r2.status_code == 200:
                            filenames = [
                                str(x["path"])
                                for x in (r2.json().get("tree") or [])
                                if isinstance(x.get("path"), str) and x["path"].endswith(".png")
                            ]
                            if filenames:
                                _atomic_write_text(cache_file, json.dumps(filenames, ensure_ascii=False))
            except Exception:
                filenames = []

        indexed: list[tuple[str, str, str, str, str]] = []
        for fn in filenames:
            stem = fn[:-4] if fn.endswith(".png") else fn
            m_par = re.search(r"\s*\(", stem)
            base = stem[: m_par.start()].strip() if m_par else stem
            tags = stem[m_par.start() :].lower() if m_par else ""

            def _fix_the(t: str) -> str:
                return ("The " + t[:-5].strip()) if t.lower().endswith(", the") else t

            full_clean = _fix_the(base)
            head_clean = _fix_the(base.split(" - ", 1)[0].strip()) if " - " in base else ""
            tail_clean = _fix_the(base.split(" - ", 1)[1].strip()) if " - " in base else ""
            indexed.append((fn, _norm(full_clean), _norm(head_clean), _norm(tail_clean), tags))
        if indexed:
            with _CACHE_LOCK:
                _LIBRETRO_MEM_CACHE[repo] = indexed
        return indexed


def _libretro_region_bonus(tags_lower: str) -> float:
    if any(k in tags_lower for k in ("demo", "beta", "proto", "taikenban", "sample", "promo", "kiosk", "trial", "unl")):
        return -0.14
    if "(usa)" in tags_lower or "(usa," in tags_lower:
        return 0.03
    if "(japan)" in tags_lower or "(japan," in tags_lower:
        return 0.025
    if "(world)" in tags_lower:
        return 0.02
    if "(europe)" in tags_lower:
        return 0.015
    return 0.0


def _search_libretro(
    client: httpx.Client,
    query: str,
    sub_platform: str = "",
    editions: list[dict[str, Any]] | None = None,
    extra_titles: list[str] | None = None,
    limit: int = 3,
) -> list[dict[str, Any]]:
    """Search official libretro-thumbnails for authentic console-exact boxart using cached repo index."""
    repos = _LIBRETRO_REPOS.get(sub_platform)
    if not repos:
        return []
    cand_bases = _extract_english_rom_candidates(query, editions=editions, extra_titles=extra_titles)
    if not cand_bases:
        return []

    scored: list[dict[str, Any]] = []
    for repo in repos[:2]:
        index = _get_libretro_boxart_index(client, repo)
        if index:
            for base_q in cand_bases:
                nq = _norm(base_q)
                if not nq:
                    continue
                q_words = [w for w in nq.split() if len(w) >= 3 and w not in ("the", "and", "for")]
                multi_word_q = len(nq.split()) >= 2
                for fn, norm_base, norm_head, norm_tail, tags in index:
                    # Fast lexical pre-filter before SequenceMatcher
                    if nq != norm_base and q_words and not any(w in norm_base for w in q_words):
                        continue
                    sc = _match_score(base_q, norm_base)
                    if multi_word_q and norm_head and len(norm_head) >= 6:
                        sc = max(sc, round(_match_score(base_q, norm_head) * 0.94, 3))
                    if multi_word_q and norm_tail and len(norm_tail) >= 8:
                        sc = max(sc, round(_match_score(base_q, norm_tail) * 0.95, 3))
                    if sc < 0.78:
                        continue
                    adj = min(0.99, sc + _libretro_region_bonus(tags))
                    url = f"https://raw.githubusercontent.com/libretro-thumbnails/{repo}/master/Named_Boxarts/{urllib.parse.quote(fn)}"
                    scored.append(
                        {
                            "title": fn[:-4],
                            "source": f"Libretro · {sub_platform}",
                            "url": url,
                            "steam_appid": "",
                            "score": round(adj, 3),
                        }
                    )
        else:
            # Offline/rate-limited fallback: direct HEAD probes for standard No-Intro/Redump filenames
            for base_q in cand_bases[:4]:
                variants = [base_q]
                if base_q.lower().startswith("the "):
                    variants.append(f"{base_q[4:]}, The")
                for b in variants:
                    for reg in ("(USA)", "(Japan)", "(Europe)", "(World)"):
                        stem = _libretro_sanitize(f"{b} {reg}")
                        url = f"https://raw.githubusercontent.com/libretro-thumbnails/{repo}/master/Named_Boxarts/{urllib.parse.quote(stem + '.png')}"
                        try:
                            r = client.head(url, timeout=4.0)
                            if r.status_code == 200 and "image" in (r.headers.get("content-type") or "").lower():
                                scored.append(
                                    {
                                        "title": stem,
                                        "source": f"Libretro · {sub_platform}",
                                        "url": url,
                                        "steam_appid": "",
                                        "score": 0.96,
                                    }
                                )
                                return scored[:limit]
                        except Exception:
                            continue

    scored.sort(key=lambda x: x["score"], reverse=True)
    # Deduplicate by URL
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for it in scored:
        if it["url"] not in seen:
            seen.add(it["url"])
            out.append(it)
            if len(out) >= limit:
                break
    return out


def _steam_cdn_candidates_for_appid(appid: str, tiny_image: str = "") -> tuple[list[str], list[str]]:
    """Return `(portrait_urls, landscape_urls)` for a Steam AppID. NEVER includes blurry 231x87 tiny capsules."""
    portrait: list[str] = [
        f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/library_600x900_2x.jpg",
        f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/library_600x900.jpg",
        f"https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/library_600x900.jpg",
    ]
    landscape: list[str] = [
        f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg",
        f"https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/header.jpg",
    ]
    if tiny_image:
        base = tiny_image.split("?", 1)[0]
        if "capsule_231x87" in base:
            # Handle hashed store_item_assets paths too, preferring 2x Retina (600x900) ahead of 1x (300x450),
            # while strictly excluding blurry capsule_231x87 itself!
            portrait.insert(0, base.replace("capsule_231x87", "library_600x900"))
            portrait.insert(0, base.replace("capsule_231x87", "library_600x900_2x"))
            landscape.insert(0, base.replace("capsule_231x87", "header"))
    return list(dict.fromkeys(portrait)), list(dict.fromkeys(landscape))


def _pick_first_live_url(client: httpx.Client, urls: list[str]) -> str:
    for u in urls:
        try:
            r = client.head(u, timeout=4.5)
            if r.status_code == 200 and "image" in (r.headers.get("content-type") or "").lower():
                return u
        except Exception:
            continue
    return ""


def _search_steam(
    client: httpx.Client,
    query: str,
    steam_appid: str = "",
    strict: bool = False,
    allow_landscape: bool = True,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if steam_appid and steam_appid.isdigit():
        port_urls, land_urls = _steam_cdn_candidates_for_appid(steam_appid)
        live_p = _pick_first_live_url(client, port_urls)
        if live_p:
            out.append(
                {
                    "title": query or f"Steam App {steam_appid}",
                    "source": "Steam",
                    "url": live_p,
                    "steam_appid": steam_appid,
                    "score": 1.0,
                    "is_portrait": True,
                    "is_landscape": False,
                }
            )
            return out
        if allow_landscape:
            live_l = _pick_first_live_url(client, land_urls)
            if live_l:
                # Landscape 460x215 header: kept as graceful fallback ONLY when no vertical PC boxart exists!
                out.append(
                    {
                        "title": query or f"Steam App {steam_appid}",
                        "source": "Steam · 横版头图",
                        "url": live_l,
                        "steam_appid": steam_appid,
                        "score": 0.78,
                        "is_portrait": False,
                        "is_landscape": True,
                    }
                )
        return out

    if not query:
        return out
    global _STEAM_STORE_UNREACHABLE_UNTIL, _STEAM_STORE_UNREACHABLE_PROXY, _STEAM_STORE_FAIL_STREAK
    cur_proxy = _normalize_proxy_url(db.get_all_settings().get("ai_proxy"))
    with _STEAM_STORE_LOCK:
        if cur_proxy != _STEAM_STORE_UNREACHABLE_PROXY:
            _STEAM_STORE_UNREACHABLE_UNTIL = 0.0
            _STEAM_STORE_FAIL_STREAK = 0
            _STEAM_STORE_UNREACHABLE_PROXY = cur_proxy
        elif time.time() < _STEAM_STORE_UNREACHABLE_UNTIL:
            return out
    try:
        search_term = _sanitize_boxart_search_query(query) or query
        q_is_ascii = bool(re.match(r"^[\x00-\x7F]+$", search_term))
        # Query English Steam catalog for ASCII titles so _match_score compares English-to-English accurately
        # (never blindly accept an unrelated Chinese-named Steam item[0]!)
        lang = "english" if q_is_ascii else "schinese"
        r = client.get(
            "https://store.steampowered.com/api/storesearch/",
            params={"term": search_term, "l": lang, "cc": "US"},
            timeout=httpx.Timeout(connect=3.0, read=4.5, write=3.0, pool=3.0),
        )
        with _STEAM_STORE_LOCK:
            _STEAM_STORE_FAIL_STREAK = 0
            _STEAM_STORE_UNREACHABLE_UNTIL = 0.0
            _STEAM_STORE_UNREACHABLE_PROXY = cur_proxy
        if r.status_code != 200:
            return out
        items = (r.json() or {}).get("items") or []
        for it in items[:5]:
            aid = str(it.get("id") or "")
            title = str(it.get("name") or "")
            tiny = str(it.get("tiny_image") or "")
            if not aid:
                continue
            sc = max(_match_score(query, title), _match_score(query, _clean_search_name(title)))
            if strict and sc < 0.72:
                continue
            if not strict and sc < 0.45:
                continue
            port_urls, land_urls = _steam_cdn_candidates_for_appid(aid, tiny)
            live_p = _pick_first_live_url(client, port_urls)
            if live_p:
                out.append(
                    {
                        "title": title,
                        "source": "Steam",
                        "url": live_p,
                        "steam_appid": aid,
                        "score": round(sc, 3),
                        "is_portrait": True,
                        "is_landscape": False,
                    }
                )
            elif allow_landscape:
                # NEVER fall back to blurry 231x87 tiny_image; only accept 460x215 header.jpg with capped score!
                live_l = _pick_first_live_url(client, land_urls)
                if live_l:
                    out.append(
                        {
                            "title": title,
                            "source": "Steam · 横版头图",
                            "url": live_l,
                            "steam_appid": aid,
                            "score": round(min(0.76, sc * 0.80), 3),
                            "is_portrait": False,
                            "is_landscape": True,
                        }
                    )
    except (httpx.TransportError, httpx.TimeoutException):
        # Fast-fail for 3 minutes after 2 consecutive transport/timeout failures on store.steampowered.com
        with _STEAM_STORE_LOCK:
            if cur_proxy == _STEAM_STORE_UNREACHABLE_PROXY:
                _STEAM_STORE_FAIL_STREAK += 1
                if _STEAM_STORE_FAIL_STREAK >= 2:
                    _STEAM_STORE_UNREACHABLE_UNTIL = time.time() + 180.0
            else:
                _STEAM_STORE_UNREACHABLE_PROXY = cur_proxy
                _STEAM_STORE_FAIL_STREAK = 1
                _STEAM_STORE_UNREACHABLE_UNTIL = 0.0
    except Exception:
        pass
    return out


def _extract_bgm_platform_tags(it: dict[str, Any]) -> list[str]:
    """Return ordered list of hardware platform tags declared on a Bangumi v0 subject."""
    found: list[str] = []
    seen: set[str] = set()
    raw_tags: list[str] = []
    for mt in (it.get("meta_tags") or []):
        if isinstance(mt, str) and mt.strip():
            raw_tags.append(mt.strip())
    for tg in (it.get("tags") or [])[:12]:
        nm = tg.get("name") if isinstance(tg, dict) else (tg if isinstance(tg, str) else "")
        if isinstance(nm, str) and nm.strip():
            raw_tags.append(nm.strip())
    for t in raw_tags:
        tl = t.lower()
        if tl in _ALL_BGM_PLATFORM_TAGS_LOWER and tl not in seen:
            seen.add(tl)
            found.append(t)
    return found


def _load_retro_alias_cache() -> dict[str, Any]:
    global _RETRO_ALIAS_MEM_CACHE
    with _CACHE_LOCK:
        if _RETRO_ALIAS_MEM_CACHE is not None:
            return _RETRO_ALIAS_MEM_CACHE
        data: dict[str, Any] = {}
        if _RETRO_ALIAS_CACHE_FILE.exists():
            try:
                loaded = json.loads(_RETRO_ALIAS_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        _RETRO_ALIAS_MEM_CACHE = data
        return data


def _save_retro_alias_cache(cache: dict[str, Any], force: bool = True) -> None:
    global _RETRO_ALIAS_MEM_CACHE
    with _CACHE_LOCK:
        if _RETRO_ALIAS_MEM_CACHE is None:
            _RETRO_ALIAS_MEM_CACHE = dict(cache)
        elif _RETRO_ALIAS_MEM_CACHE is not cache:
            _RETRO_ALIAS_MEM_CACHE.update(cache)
        target_cache = _RETRO_ALIAS_MEM_CACHE
    _flush_json_cache("retro_alias", _RETRO_ALIAS_CACHE_FILE, target_cache, indent=2, force=force)


def _resolve_retro_english_aliases_ai(
    items: list[dict[str, Any]] | list[tuple[str, str]],
) -> dict[tuple[str, str], dict[str, str]]:
    """Resolve official English/Romaji & canonical CN/JP titles for unmatched games across ALL platforms.

    Accepts either `(sub_or_platform, title)` tuples or dicts `{platform, sub_platform, name, serial}`.
    Uses Gemini native Google Search Grounding (when provider is Gemini) + PS1/PS2 disc serials
    (e.g. SCPS-55023 -> Otostaz, SCAJ-30004 -> Waga Ryuu o Miyo: Pride of the Dragon Peace)
    and caches permanently to disk. Zero false-positive risk because resolved titles are still
    strictly verified against platform-locked Libretro / Bangumi / Steam cover indices.
    """
    if not items:
        return {}
    with _CACHE_LOCK:
        raw_cache = dict(_load_retro_alias_cache())
    # Normalize legacy string values to {"en": ..., "cn": ""}
    cache: dict[str, Any] = {}
    for k, v in raw_cache.items():
        if isinstance(v, dict):
            cache[k] = {"en": str(v.get("en") or ""), "cn": str(v.get("cn") or "")}
        else:
            cache[k] = {"en": str(v or ""), "cn": ""}

    norm_items: list[dict[str, str]] = []
    for it in items:
        if isinstance(it, tuple):
            sub_or_plat, title = str(it[0] or ""), str(it[1] or "")
            norm_items.append({"plat_key": sub_or_plat, "name": title, "serial": ""})
        else:
            pk = str(it.get("sub_platform") or it.get("platform") or "").strip()
            norm_items.append(
                {
                    "plat_key": pk,
                    "name": str(it.get("name") or ""),
                    "serial": str(it.get("serial") or "").strip(),
                }
            )

    result: dict[tuple[str, str], dict[str, str]] = {}
    missing: list[dict[str, str]] = []
    seen_m: set[tuple[str, str]] = set()
    for it in norm_items:
        pk = it["plat_key"]
        raw_nm = it["name"]
        t_clean = _clean_search_name(raw_nm)
        if not pk or not t_clean or re.match(r"^\d{3,8}$", t_clean):
            continue
        ck = f"{pk}|{t_clean.lower()}"
        cached_val = cache.get(ck)
        # Re-query if a previous empty cache entry now has a disc serial that wasn't available before
        if cached_val and (cached_val.get("en") or cached_val.get("cn") or not it["serial"]):
            result[(pk, raw_nm)] = cached_val
        elif (pk, t_clean.lower()) not in seen_m:
            seen_m.add((pk, t_clean.lower()))
            missing.append(it)

    if not missing:
        return result

    try:
        from app import ai_service

        settings = db.get_all_settings()
        cfg = ai_service._resolve_provider(settings, tier="vision")
        if cfg.get("requires_key", True) and not cfg.get("api_key"):
            cfg = ai_service._resolve_provider(settings, tier="writer")
        if cfg.get("requires_key", True) and not cfg.get("api_key"):
            return result
        cfg = ai_service.cap_batch_thinking(cfg, "MINIMAL")
        use_search = bool(settings.get("ai_batch_web_search", False) and ai_service.provider_supports_native_search(cfg))

        dirty = False
        for off in range(0, len(missing), 25):
            chunk = missing[off : off + 25]
            lines = [
                "你是资深全平台电子游戏数据库专家（熟悉 Redump / No-Intro / Libretro / PlayStation 亚洲官方编号 / Bangumi / Steam）。",
                "请将以下【平台 + 游戏名（含可选光盘编号 Serial）】解析为该平台上真实存在的：",
                "1. `en`: 官方英文或日文罗马音标题（适配 Redump/No-Intro/Steam，不要加 (USA)/(Japan) 区域后缀）；",
                "2. `cn`: 最常见的简体中文或日文官方主标题（若原名已是繁体中文/缩写如 DQM2/伊蘇IX，请给出标准名）。",
                "规则：如果提供了光盘编号（如 SCPS-55023、SCAJ-30004、SCPS-45268），请优先按光盘编号准确核实；若不确定或不是真实游戏，对应字段返回空字符串 \"\"。",
                "返回严格 JSON：{\"items\": [{\"i\": 0, \"en\": \"Official English or Romaji Title\", \"cn\": \"标准中文或日文标题\"}, ...]}",
                "",
            ]
            for idx, it in enumerate(chunk):
                ser_hint = f" (Disc Serial: {it['serial']})" if it["serial"] else ""
                lines.append(f"{idx}. [{it['plat_key']}] {_clean_search_name(it['name'])}{ser_hint}")

            res = ai_service._call_llm(
                cfg,
                [{"type": "text", "text": "\n".join(lines)}],
                expect_json=True,
                temperature=0.1,
                use_google_search=use_search,
            )
            parsed = ai_service._extract_json(res.get("text") or "") or {}
            items_out = parsed.get("items") if isinstance(parsed, dict) else None
            if not isinstance(items_out, list):
                continue
            by_idx: dict[int, dict[str, str]] = {}
            for row in items_out:
                if isinstance(row, dict) and row.get("i") is not None:
                    try:
                        en_v = str(row.get("en") or "").strip()
                        en_v = re.sub(r"\s*\((?:USA|Japan|Europe|World)[^)]*\)\s*$", "", en_v, flags=re.I).strip()
                        cn_v = str(row.get("cn") or "").strip()
                        by_idx[int(row["i"])] = {"en": en_v, "cn": cn_v}
                    except Exception:
                        continue
            for idx, it in enumerate(chunk):
                t_clean = _clean_search_name(it["name"])
                ck = f"{it['plat_key']}|{t_clean.lower()}"
                rec = by_idx.get(idx, {"en": "", "cn": ""})
                cache[ck] = rec
                result[(it["plat_key"], it["name"])] = rec
                dirty = True
        if dirty:
            _save_retro_alias_cache(cache, force=True)
    except Exception:
        pass
    # Populate results for ALL requested items (including multi-disc siblings sharing the same cleaned title)
    for it in norm_items:
        pk = it["plat_key"]
        raw_nm = it["name"]
        t_clean = _clean_search_name(raw_nm)
        ck = f"{pk}|{t_clean.lower()}"
        if ck in cache and (pk, raw_nm) not in result:
            result[(pk, raw_nm)] = cache[ck]
    return result


def _load_launchbox_cache() -> dict[str, Any]:
    global _LAUNCHBOX_MEM_CACHE
    with _CACHE_LOCK:
        if _LAUNCHBOX_MEM_CACHE is not None:
            return _LAUNCHBOX_MEM_CACHE
        data: dict[str, Any] = {}
        if _LAUNCHBOX_CACHE_FILE.exists():
            try:
                loaded = json.loads(_LAUNCHBOX_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        _LAUNCHBOX_MEM_CACHE = data
        return data


def _save_launchbox_cache(cache: dict[str, Any], force: bool = False) -> None:
    _flush_json_cache("launchbox", _LAUNCHBOX_CACHE_FILE, cache, max_entries=4000, trim_to=3500, force=force)


def _sanitize_boxart_search_query(q: str) -> str:
    """Clean punctuation that search engines treat as negation/operators (e.g. ' - ', '-Final', en-dashes, corrupted '?')."""
    s = _normalize_fullwidth(q or "")
    s = s.replace("\ufffd", " ")
    s = re.sub(r"[–—~〜]+", " ", s)
    # Replace spaced subtitle hyphen ('Jedi - Fallen Order') and glued leading hyphen ('-Final') while keeping 'Half-Life'
    s = re.sub(r"\s+-\s+", " ", s)
    s = re.sub(r"(?:^|\s)-+(?=[A-Za-z0-9])", " ", s)
    # Strip ANSI-corrupted trademark '?' (e.g. 'Fallen Order?', 'Battlefield? 1') & trailing question/exclamation noise
    s = re.sub(r"(?<=[A-Za-z0-9])\?(?=\s|$)", "", s)
    s = re.sub(r"\s+", " ", s).strip(" -_:;+?!")
    return s


def _expand_launchbox_queries(queries: list[str]) -> list[str]:
    """Build clean Latin search queries for LaunchBox / TheGamesDB / GameTDB (incl. bilingual rescue & edition stripping)."""
    out: list[str] = []
    seen: set[str] = set()

    def _add(s: str) -> None:
        s = re.sub(r"\s+", " ", (s or "").strip(" -–—_:"))
        if not s or len(s) < 2:
            return
        # LaunchBox / TGDB index Latin/English/Romaji titles; skip strings containing CJK/Kana
        if re.search(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]", s):
            return
        if not re.search(r"[A-Za-z]{2,}", s):
            return
        k = s.lower()
        if k not in seen:
            seen.add(k)
            out.append(s)

    base_list: list[str] = []
    for raw in queries:
        c = _clean_search_name(raw)
        if not c or not re.search(r"[A-Za-z]{2,}", c):
            continue
        # Rescue clean Latin title from bilingual PSN/Switch titles (e.g. "SHADOW OF THE COLOSSUS 汪達與巨像" or "初音ミク Project DIVA Future Tone")
        if re.search(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]", c):
            latin_only = re.sub(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+", " ", c)
            latin_only = re.sub(r"\s+", " ", latin_only).strip(" -–—_:：/()[]")
            if len(re.findall(r"[A-Za-z]", latin_only)) < 4:
                continue
            # Avoid rescuing bare edition tokens like "REMASTER" from "宵星传奇 REMASTER"
            if _norm(latin_only) in _EDITION_FLUFF_TOKENS:
                continue
            c = latin_only
        sanitized = _sanitize_boxart_search_query(c)
        # Strip Switch 2 Edition suffix first as a high-value base query (LaunchBox returns BOTH NS1 & NS2 cards!)
        no_sw2 = re.sub(
            r"\s*[-–—:：]?\s*(?:Nintendo\s+Switch\s+2\s+Edition|Switch\s+2\s+Edition|Nintendo\s+Switch\s+Edition)\b.*$",
            "",
            sanitized,
            flags=re.IGNORECASE,
        ).strip(" -–—:：")
        if no_sw2 and no_sw2.lower() != sanitized.lower() and len(no_sw2) >= 3:
            _add(no_sw2)
            base_list.append(no_sw2)
        _add(sanitized)
        base_list.append(sanitized)
        # Underscore-joined titles (e.g. PS5 screenshot folder "Call of Duty_ Black Ops Cold War" or "WATCH_DOGS")
        if "_" in sanitized:
            un_colon = re.sub(r"\s*_\s+", ": ", sanitized).strip()
            un_sp = re.sub(r"_+", " ", sanitized).strip()
            for cand_u in (un_colon, un_sp):
                if cand_u and cand_u.lower() != sanitized.lower():
                    _add(cand_u)
                    base_list.append(cand_u)
        # Diacritic-free variant (e.g. "Pokémon" -> "Pokemon", "Ragnarök" -> "Ragnarok")
        no_dia = _strip_diacritics(sanitized)
        if no_dia.lower() != sanitized.lower():
            _add(no_dia)
        # Greek symbol word expansion (e.g. "NINJA GAIDEN Σ" -> "NINJA GAIDEN Sigma")
        if re.search(r"[ΣσΩωΔαβγ]", sanitized):
            greek_map = {"Σ": "Sigma", "σ": "Sigma", "Ω": "Omega", "ω": "Omega", "Δ": "Delta", "α": "Alpha", "β": "Beta", "γ": "Gamma"}
            g_exp = re.sub(r"[ΣσΩωΔαβγ]", lambda m: f" {greek_map[m.group(0)]} ", sanitized)
            g_exp = re.sub(r"\s+", " ", g_exp).strip()
            if g_exp.lower() != sanitized.lower():
                _add(g_exp)
                base_list.append(g_exp)

    # Secondary regional franchise aliases & edition-stripped fallbacks (always AFTER exact title!)
    for q in base_list[:4]:
        ql = q.lower()
        for jp_name, west_name in _REGION_FRANCHISE_FOLDS:
            if re.search(rf"\b{re.escape(jp_name)}\b", ql):
                swapped = re.sub(rf"\b{re.escape(jp_name)}\b", west_name, q, flags=re.IGNORECASE)
                _add(swapped)
            elif re.search(rf"\b{re.escape(west_name)}\b", ql):
                swapped = re.sub(rf"\b{re.escape(west_name)}\b", jp_name, q, flags=re.IGNORECASE)
                _add(swapped)
                tail = re.sub(rf"^{re.escape(west_name)}[\s:：\-–—]+", "", q, flags=re.IGNORECASE).strip()
                if tail != q and len(tail.split()) >= 2:
                    _add(tail)
        # Secondary edition-stripped query (e.g. "Gone Home: Console Edition" -> "Gone Home",
        # "Darksiders II Deathinitive Edition" -> "Darksiders II", "Dead Nation: Apocalypse Edition" -> "Dead Nation")
        stripped_ed = re.sub(
            r"\s*[-–—:：]?\s*\b(?:REMASTER(?:ED)?|HD\s+REMASTER|DEFINITIVE\s+EDITION|DEATHINITIVE\s+EDITION|"
            r"COMPLETE\s+EDITION|ULTIMATE\s+EDITION|DELUXE\s+EDITION|DIGITAL\s+EDITION|STANDARD\s+EDITION|"
            r"CONSOLE\s+EDITION|GAME\s+OF\s+THE\s+YEAR\s+EDITION|GOTY\s+EDITION|LEGACY\s+EDITION|"
            r"SPACER'?S\s+CHOICE\s+EDITION|APOCALYPSE\s+EDITION|DIRECTOR'?S\s+CUT|DX|HD)\b\s*$",
            "",
            q,
            flags=re.IGNORECASE,
        ).strip(" -–—:：")
        if stripped_ed and stripped_ed.lower() != ql and len(stripped_ed) >= 4:
            _add(stripped_ed)
    return out[:7]


def _launchbox_get(
    client: httpx.Client,
    url: str,
    hdrs: dict[str, str],
    timeout: float = 11.0,
) -> tuple[httpx.Response | None, bool]:
    """Rate-limited LaunchBox GET with polite spacing & retry/backoff on 429/5xx/timeouts.

    Returns `(response_or_None, had_network_error)`.
    """
    global _LAUNCHBOX_LAST_REQ_TS
    had_err = False
    for attempt in range(3):
        try:
            with _LAUNCHBOX_SEM:
                with _LAUNCHBOX_RATE_LOCK:
                    now = time.monotonic()
                    wait = 0.16 - (now - _LAUNCHBOX_LAST_REQ_TS)
                    if wait > 0:
                        time.sleep(wait)
                    _LAUNCHBOX_LAST_REQ_TS = time.monotonic()
                r = client.get(url, headers=hdrs, timeout=timeout)
            if r.status_code == 200 and r.text:
                return r, False
            if r.status_code in (429, 500, 502, 503, 504, 520, 522, 524):
                had_err = True
                retry_after = 0.0
                try:
                    retry_after = min(4.0, float(r.headers.get("retry-after") or 0))
                except Exception:
                    retry_after = 0.0
                if attempt < 2:
                    time.sleep(max(retry_after, 0.75 * (attempt + 1)))
                    continue
                return None, True
            # 404 or other hard non-200
            return r, r.status_code != 404
        except Exception:
            had_err = True
            if attempt < 2:
                time.sleep(0.75 * (attempt + 1))
                continue
            return None, True
    return None, had_err


def _detect_switch_pref_plat(queries: list[str], external_id: str = "") -> str:
    """Distinguish true Nintendo Switch 2 releases from Switch 1 games played via BC on Switch 2.

    - Native Switch 2 TitleIDs start with `0400` (`nintendo_bee_0400...`), whereas Switch 1 TitleIDs
      played on Switch 2 show `nintendo_bee_0100...`.
    - Explicit 'Switch 2' / 'NS2' in the game title (e.g. 'Tears of the Kingdom - Nintendo Switch 2 Edition')
      also prefers Nintendo Switch 2 boxart.
    """
    ext_u = (external_id or "").upper()
    q_joined_l = " ".join(queries).lower()
    if "_BEE_04" in ext_u or "switch 2" in q_joined_l or "ns2" in q_joined_l:
        return "nintendo switch 2"
    return "nintendo switch"


def _is_non_retail_card_title(card_title: str, queries: list[str]) -> bool:
    """Reject obvious DLC / Demo / Expansion Pass / Mod cards when the user's title is a retail game."""
    tl = (card_title or "").lower()
    ql = " ".join(queries).lower()
    noise_kws = (
        "expansion pass",
        "season pass",
        "upgrade pack",
        "local multiplayer",
        "superstar mode",
        "demo version",
        "prologue demo",
        "soundtrack",
        "artbook",
        "digital artworks",
    )
    for kw in noise_kws:
        if kw in tl and kw not in ql:
            return True
    if re.search(r"\b(?:demo|trial|dlc)\b", tl) and not re.search(r"\b(?:demo|trial|dlc)\b", ql):
        return True
    return False


def _resolve_exact_boxart_platform(
    norm_pk: str,
    queries: list[str],
    external_id: str = "",
    sub_platform: str = "",
) -> tuple[str, str]:
    """Resolve `(effective_platform_key, pref_key)` locking modern consoles to their calibrated generation."""
    sub = (sub_platform or "").strip()
    sub_u = sub.upper()
    ext_u = (external_id or "").upper()
    q_joined_l = " ".join(queries).lower()

    if norm_pk == "Switch / NS2":
        pref = _detect_switch_pref_plat(queries, external_id=external_id)
        if sub_u == "NS2" and ("_BEE_04" in ext_u or "switch 2" in q_joined_l or "ns2" in q_joined_l):
            return "NS2", "nintendo switch 2"
        if sub_u == "SWITCH" and pref != "nintendo switch 2":
            return "Switch", "nintendo switch"
        return "Switch / NS2", pref

    if norm_pk == "PlayStation":
        if sub_u in ("PS5", "PS4", "PS3", "PSV", "PS2", "PS1", "PSP"):
            pmap = {
                "PS5": "sony playstation 5",
                "PS4": "sony playstation 4",
                "PS3": "sony playstation 3",
                "PSV": "sony playstation vita",
                "PS2": "sony playstation 2",
                "PS1": "sony playstation",
                "PSP": "sony psp",
            }
            return sub_u, pmap[sub_u]
        if "PPSA" in ext_u or re.search(r"\bps5\b", q_joined_l):
            return "PS5", "sony playstation 5"
        if "CUSA" in ext_u or re.search(r"\bps4\b", q_joined_l):
            return "PS4", "sony playstation 4"
        # NEVER treat `NPWR0` as Vita — early PS4 trophy IDs also use NPWR0! Only match explicit Vita/PSV titles.
        if re.search(r"\b(?:ps\s*vita|psv|vita)\b", q_joined_l):
            return "PSV", "sony playstation vita"
        return "PlayStation", "ps_modern"

    if norm_pk in ("Xbox / XGP", "Xbox 主机"):
        if sub in ("XSX", "Xbox One", "Xbox 360", "PC XGP"):
            xmap = {
                "XSX": "microsoft xbox series x/s",
                "Xbox One": "microsoft xbox one",
                "Xbox 360": "microsoft xbox 360",
                "PC XGP": "windows",
            }
            return sub, xmap[sub]
        if ext_u.startswith("XBOXONE_"):
            return "Xbox One", "microsoft xbox one"
        return norm_pk, "xbox_modern"

    return norm_pk, ""


def _detect_boxart_pref_key(norm_pk: str, queries: list[str], external_id: str = "", sub_platform: str = "") -> str:
    """Return canonical preferred-generation cache key for Switch / PlayStation / Xbox."""
    return _resolve_exact_boxart_platform(norm_pk, queries, external_id=external_id, sub_platform=sub_platform)[1]


def _platform_gen_rank(norm_pk: str, plat_lower: str, pref_key: str) -> tuple[int, bool]:
    """Score hardware generation match `(tier_0_to_3, is_secondary_pc_fallback)` across LaunchBox & TheGamesDB."""
    pl = (plat_lower or "").strip().lower()
    if norm_pk in ("Switch / NS2", "NS2", "Switch"):
        return (3 if pref_key and pl == pref_key else 1), False
    if norm_pk in ("PlayStation", "PS5", "PS4", "PS3", "PSV", "PS2", "PS1", "PSP"):
        if pref_key and pl == pref_key:
            return 3, False
        if pref_key == "ps_modern":
            if pl == "sony playstation 5":
                return 3, False
            if pl == "sony playstation 4":
                return 2, False
        return 1, False
    if norm_pk in ("Xbox / XGP", "Xbox 主机", "XSX", "Xbox One", "Xbox 360", "PC XGP"):
        if pl in ("windows", "pc"):
            if pref_key == "windows":
                return 3, False
            return 0, True
        if pref_key and pl == pref_key:
            return 3, False
        if pref_key == "xbox_modern":
            if pl in ("microsoft xbox series x/s", "microsoft xbox series x"):
                return 3, False
            if pl == "microsoft xbox one":
                return 2, False
        return 1, False
    return 1, False


def _search_launchbox_boxart(
    client: httpx.Client,
    queries: list[str],
    platform_key: str,
    limit: int = 3,
    batch_mode: bool = False,
    external_id: str = "",
    sub_platform: str = "",
) -> list[dict[str, Any]]:
    """Fetch authentic per-platform physical retail Box-Front artwork from LaunchBox GamesDB (zero API key)."""
    norm_pk = _normalize_platform_key(platform_key)
    eff_pk, pref_plat = _resolve_exact_boxart_platform(
        norm_pk, queries, external_id=external_id, sub_platform=sub_platform
    )
    target_plats = _LAUNCHBOX_PLATFORMS.get(eff_pk) or _LAUNCHBOX_PLATFORMS.get(norm_pk) or _LAUNCHBOX_PLATFORMS.get(platform_key)
    if not target_plats:
        return []
    target_lower = {p.lower() for p in target_plats}

    lb_queries = _expand_launchbox_queries(queries)
    if not lb_queries:
        return []

    cache = _load_launchbox_cache()
    now_ts = int(time.time())
    hdrs = {"User-Agent": _BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}

    def _region_rank(data_title: str, game_title: str) -> int:
        tl = data_title.lower()
        is_jp_title = any(k in game_title.lower() for k in ("biohazard", "rockman", "ryu ga gotoku"))
        if is_jp_title:
            if "(japan)" in tl or "(asia)" in tl:
                return 6
        if "(north america)" in tl or "(united states)" in tl or "(world)" in tl:
            return 6
        if "(asia)" in tl or "(hong kong)" in tl or "(taiwan)" in tl or "(china)" in tl:
            return 5
        if "(japan)" in tl:
            return 4
        if "(europe)" in tl or "(united kingdom)" in tl or "(australia)" in tl:
            return 3
        return 2

    all_hits: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    cache_dirty = False

    # Try queries in order; stop early once an authentic retail Box-Front hits >= 0.90
    for q in lb_queries[:4]:
        # v4 key isolates strict per-generation results from earlier cross-gen PS3/PS2/360 polluted cache!
        ck = f"v4|{eff_pk}|{pref_plat}|{q.lower()}"
        with _CACHE_LOCK:
            cached = cache.get(ck)
            if not isinstance(cached, dict) and norm_pk not in ("PlayStation", "Xbox / XGP"):
                # Safe to reuse non-empty v3/v2 cache for retro/Switch/PC where generation wasn't cross-polluted
                for legacy_ck in (
                    f"v3|{eff_pk}|{pref_plat}|{q.lower()}",
                    f"v2|{eff_pk}|{pref_plat}|{q.lower()}",
                ):
                    leg = cache.get(legacy_ck)
                    if isinstance(leg, dict) and (leg.get("items") or []):
                        cached = leg
                        break
        if isinstance(cached, dict):
            age = now_ts - int(cached.get("ts") or 0)
            ttl = _LAUNCHBOX_CACHE_TTL_SEC if cached.get("items") else 7 * 86400
            if 0 <= age < ttl:
                for it in (cached.get("items") or []):
                    if batch_mode and it.get("is_fanart"):
                        continue
                    u = it.get("url") or ""
                    if u and u not in seen_urls:
                        seen_urls.add(u)
                        all_hits.append(dict(it))
                if any(x.get("is_physical_boxart") and x.get("score", 0) >= 0.90 for x in all_hits):
                    break
                continue

        q_hits: list[dict[str, Any]] = []
        had_error = False
        try:
            search_q = _sanitize_boxart_search_query(q)
            r, res_err = _launchbox_get(
                client,
                f"https://gamesdb.launchbox-app.com/games/results/{urllib.parse.quote(search_q)}",
                hdrs=hdrs,
                timeout=11.0,
            )
            if res_err or r is None or r.status_code != 200 or not r.text:
                # Transient network / rate-limit failure: NEVER poison cache with empty `[]`!
                continue

            # Parse ALL game cards on the search page so exact titles never get crowded out by ROM hacks!
            matched_games: list[tuple[float, int, bool, str, str, str]] = []
            for gid, _slug, body in re.findall(
                r'<a[^>]+href="/games/details/(\d+)-([^"]+)"[^>]*>(.*?)</a>',
                r.text,
                flags=re.S | re.I,
            ):
                h3 = re.search(r"<h3[^>]*>(.*?)</h3>", body, re.S | re.I)
                if not h3:
                    continue
                ps = re.findall(r"<p[^>]*>(.*?)</p>", body, re.S | re.I)
                title = _html.unescape(re.sub(r"<[^>]+>", "", h3.group(1))).strip()
                plat = _html.unescape(re.sub(r"<[^>]+>", "", ps[0])).strip() if ps else ""
                plat_l = plat.lower()
                if not title or plat_l not in target_lower:
                    continue
                if _is_non_retail_card_title(title, queries):
                    continue
                # Score against ALL original queries + current query so regional aliases ("Biohazard: Umbrella Corps") score 0.99+
                sc = max(
                    _match_score(q, title),
                    _match_score(q, _clean_search_name(title)),
                    *[_match_score(orig_q, title) for orig_q in queries[:4]],
                )
                if sc < 0.72:
                    continue
                gen_rank, is_sec_pc = _platform_gen_rank(norm_pk, plat_l, pref_plat)
                matched_games.append((sc, gen_rank, is_sec_pc, gid, title, plat))

            matched_games.sort(key=lambda x: (x[0] + x[1] * 0.018, x[1]), reverse=True)
            picked_ids: set[str] = set()
            for sc, gen_rank, is_sec_pc, gid, title, plat in matched_games[:3]:
                if gid in picked_ids:
                    continue
                picked_ids.add(gid)
                ri, img_err = _launchbox_get(
                    client,
                    f"https://gamesdb.launchbox-app.com/games/images/{gid}",
                    hdrs=hdrs,
                    timeout=11.0,
                )
                if img_err or ri is None or ri.status_code != 200 or not ri.text:
                    had_error = True
                    continue

                # Extract Box - Front images, strictly prioritizing genuine retail physical boxart over Reconstructed/Fanart
                img_cands: list[tuple[int, int, str, str]] = []
                for m in re.finditer(
                    r'<a\b([^>]*href="(https://images\.launchbox-app\.com/[^"]+)"[^>]*)>',
                    ri.text,
                    re.S | re.I,
                ):
                    attrs, url = m.group(1), m.group(2)
                    dt_m = re.search(r'data-title="([^"]*)"', attrs)
                    dt = _html.unescape(dt_m.group(1)) if dt_m else ""
                    dt_l = dt.lower()
                    if "box - front" not in dt_l:
                        continue
                    if "box - 3d" in dt_l or "box - back" in dt_l or "box - spine" in dt_l:
                        continue
                    is_fanart = "fanart" in dt_l
                    is_recon = "reconstructed" in dt_l
                    tier = 1 if is_fanart else (2 if is_recon else 3)
                    img_cands.append((tier, _region_rank(dt, title), url, dt))

                if not img_cands:
                    continue
                img_cands.sort(key=lambda x: (x[0], x[1]), reverse=True)
                short_plat = _LAUNCHBOX_SHORT_LABEL.get(plat.lower(), plat)
                gen_bonus = 0.02 if gen_rank >= 3 else (0.01 if gen_rank == 2 else 0.0)
                for tier, _rr, url, dt in img_cands[:2]:
                    if tier == 3:
                        adj = round(min(0.88 if is_sec_pc else 0.995, sc + (0.03 if is_sec_pc else 0.09) + gen_bonus), 3)
                        src_lbl = f"LaunchBox 实体盒绘 · {short_plat}"
                    elif tier == 2:
                        adj = round(min(0.86 if is_sec_pc else 0.95, sc + 0.04 + gen_bonus), 3)
                        src_lbl = f"LaunchBox 复原盒绘 · {short_plat}"
                    else:
                        adj = round(min(0.84 if is_sec_pc else 0.86, sc), 3)
                        src_lbl = f"LaunchBox 玩家盒绘 · {short_plat}"
                    q_hits.append(
                        {
                            "title": title,
                            "source": src_lbl,
                            "url": url,
                            "steam_appid": "",
                            "score": adj,
                            "platform_matched": True,
                            "is_physical_boxart": tier >= 2 and not is_sec_pc,
                            "is_fanart": tier == 1,
                        }
                    )
                if any(x.get("is_physical_boxart") and x.get("score", 0) >= 0.90 for x in q_hits):
                    break

            # ONLY persist empty `[]` when every HTTP call genuinely succeeded with HTTP 200!
            if q_hits or not had_error:
                with _CACHE_LOCK:
                    cache[ck] = {"ts": now_ts, "items": q_hits[:4]}
                cache_dirty = True
            for it in q_hits:
                if batch_mode and it.get("is_fanart"):
                    continue
                u = it.get("url") or ""
                if u and u not in seen_urls:
                    seen_urls.add(u)
                    all_hits.append(it)
            if any(x.get("is_physical_boxart") and x.get("score", 0) >= 0.90 for x in all_hits):
                break
        except Exception:
            continue

    if cache_dirty:
        _save_launchbox_cache(cache)

    all_hits.sort(key=lambda x: (1 if x.get("is_physical_boxart") else 0, x.get("score", 0.0)), reverse=True)
    return all_hits[:limit]


def _extract_switch_title_id(external_id: str) -> str:
    """Extract canonical 16-hex Nintendo Switch / Switch 2 TitleID from `external_id` (e.g. 'nintendo_hac_010093801237c000')."""
    m = re.search(r"\b((?:01|04)[0-9a-fA-F]{14})\b", external_id or "")
    if m:
        return m.group(1).upper()
    m2 = re.search(r"_(?:hac|bee)_((?:01|04)[0-9a-fA-F]{14})", external_id or "", re.IGNORECASE)
    return m2.group(1).upper() if m2 else ""


def _load_switch_titleid_cache() -> dict[str, str]:
    global _SWITCH_TITLEID_MEM_CACHE
    with _CACHE_LOCK:
        if _SWITCH_TITLEID_MEM_CACHE is not None:
            return _SWITCH_TITLEID_MEM_CACHE
        data: dict[str, str] = {}
        if _SWITCH_TITLEID_CACHE_FILE.exists():
            try:
                loaded = json.loads(_SWITCH_TITLEID_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = {str(k).upper(): str(v) for k, v in loaded.items() if isinstance(v, str)}
            except Exception:
                data = {}
        _SWITCH_TITLEID_MEM_CACHE = data
        return data


def _save_switch_titleid_cache(cache: dict[str, str], force: bool = False) -> None:
    _flush_json_cache("switch_tid", _SWITCH_TITLEID_CACHE_FILE, cache, indent=2, force=force)


def _resolve_switch_title_id(client: httpx.Client, external_id: str) -> str:
    """Resolve a 16-hex Switch/NS2 TitleID to its canonical US English retail title via tinfoil.media (cached)."""
    tid = _extract_switch_title_id(external_id)
    if not tid:
        return ""
    cache = _load_switch_titleid_cache()
    with _CACHE_LOCK:
        if tid in cache:
            return cache[tid]
    try:
        r = client.get(
            f"https://tinfoil.media/Title/{tid}",
            headers={"User-Agent": _BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"},
            timeout=5.5,
        )
        if r.status_code == 200 and r.text:
            m_h1 = re.search(r"<h1[^>]*>(.*?)</h1>", r.text, re.S | re.I)
            raw_t = _html.unescape(re.sub(r"<[^>]+>", "", m_h1.group(1))).strip() if m_h1 else ""
            if not raw_t:
                m_t = re.search(r"<title>(.*?)</title>", r.text, re.S | re.I)
                raw_t = _html.unescape(m_t.group(1)).strip() if m_t else ""
            clean_t = _clean_search_name(raw_t)
            if clean_t and clean_t.lower() not in ("tinfoil", "title not found", "404", "not found") and tid.lower() not in clean_t.lower():
                with _CACHE_LOCK:
                    cache[tid] = clean_t
                _save_switch_titleid_cache(cache)
                return clean_t
            # Genuine 200 with no title (e.g. brand-new NS2 TitleID not yet indexed)
            with _CACHE_LOCK:
                cache[tid] = ""
            _save_switch_titleid_cache(cache)
    except Exception:
        pass
    return ""


def _load_thegamesdb_cache() -> dict[str, Any]:
    global _THEGAMESDB_MEM_CACHE
    with _CACHE_LOCK:
        if _THEGAMESDB_MEM_CACHE is not None:
            return _THEGAMESDB_MEM_CACHE
        data: dict[str, Any] = {}
        if _THEGAMESDB_CACHE_FILE.exists():
            try:
                loaded = json.loads(_THEGAMESDB_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        _THEGAMESDB_MEM_CACHE = data
        return data


def _save_thegamesdb_cache(cache: dict[str, Any], force: bool = False) -> None:
    _flush_json_cache("thegamesdb", _THEGAMESDB_CACHE_FILE, cache, max_entries=4000, trim_to=3500, force=force)


def _tgdb_get(
    client: httpx.Client,
    url: str,
    params: list[tuple[str, str]],
    hdrs: dict[str, str],
    timeout: float = 10.0,
) -> tuple[httpx.Response | None, bool]:
    """Rate-limited TheGamesDB GET with polite retry/backoff on 429/5xx/timeouts (never poisons cache)."""
    had_err = False
    for attempt in range(3):
        try:
            with _TGDB_SEM:
                r = client.get(url, params=params, headers=hdrs, timeout=timeout)
            if r.status_code == 200 and r.text:
                return r, False
            if r.status_code in (429, 500, 502, 503, 504, 520, 522, 524):
                had_err = True
                if attempt < 2:
                    time.sleep(0.65 * (attempt + 1))
                    continue
                return None, True
            return r, r.status_code != 404
        except Exception:
            had_err = True
            if attempt < 2:
                time.sleep(0.65 * (attempt + 1))
                continue
            return None, True
    return None, had_err


def _search_thegamesdb_boxart(
    client: httpx.Client,
    queries: list[str],
    platform_key: str,
    limit: int = 3,
    external_id: str = "",
    sub_platform: str = "",
) -> list[dict[str, Any]]:
    """Fetch authentic per-platform physical Box-Front artwork from TheGamesDB (Switch, PS, Xbox, PC, Retro)."""
    norm_pk = _normalize_platform_key(platform_key)
    eff_pk, pref_plat = _resolve_exact_boxart_platform(
        norm_pk, queries, external_id=external_id, sub_platform=sub_platform
    )
    plat_ids = _THEGAMESDB_PLATFORMS.get(eff_pk) or _THEGAMESDB_PLATFORMS.get(norm_pk) or _THEGAMESDB_PLATFORMS.get(platform_key)
    if not plat_ids:
        return []
    tg_queries = _expand_launchbox_queries(queries)
    if not tg_queries:
        return []

    cache = _load_thegamesdb_cache()
    now_ts = int(time.time())
    hdrs = {"User-Agent": _BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}

    def _tgdb_region_rank(region_txt: str) -> int:
        rl = (region_txt or "").lower()
        if "ntsc-u" in rl or "united states" in rl or "north america" in rl or "canada" in rl:
            return 6
        if "asia" in rl or "hong kong" in rl or "taiwan" in rl or "china" in rl or "ntsc-c" in rl:
            return 5
        if "ntsc-j" in rl or "japan" in rl:
            return 5
        if "ntsc" in rl:
            return 4
        if any(k in rl for k in ("united kingdom", "australia", "europe")) or rl.strip() == "pal":
            return 3
        if "pal" in rl:
            # Regional PAL variants (e.g. Italy/Spain) sometimes carry placeholder square art on Switch 1
            return 2
        return 2

    all_hits: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    cache_dirty = False

    for q in tg_queries[:3]:
        ck = f"v3|{eff_pk}|{pref_plat}|{q.lower()}"
        with _CACHE_LOCK:
            cached = cache.get(ck)
            if not isinstance(cached, dict) and norm_pk not in ("PlayStation", "Xbox / XGP"):
                for leg_ck in (f"v2|{eff_pk}|{pref_plat}|{q.lower()}", f"v1|{norm_pk}|{pref_plat}|{q.lower()}"):
                    leg = cache.get(leg_ck)
                    if isinstance(leg, dict) and (leg.get("items") or []):
                        cached = leg
                        break
        if isinstance(cached, dict):
            age = now_ts - int(cached.get("ts") or 0)
            ttl = _THEGAMESDB_CACHE_TTL_SEC if cached.get("items") else 7 * 86400
            if 0 <= age < ttl:
                for it in (cached.get("items") or []):
                    u = it.get("url") or ""
                    if u and u not in seen_urls:
                        seen_urls.add(u)
                        all_hits.append(dict(it))
                if any(x.get("is_physical_boxart") and x.get("score", 0) >= 0.90 for x in all_hits):
                    break
                continue

        q_hits: list[dict[str, Any]] = []
        had_error = False
        try:
            search_q = _sanitize_boxart_search_query(q)
            params: list[tuple[str, str]] = [("name", search_q)]
            for pid in plat_ids:
                params.append(("platform_id[]", pid))
            r, res_err = _tgdb_get(client, "https://thegamesdb.net/search.php", params=params, hdrs=hdrs, timeout=10.0)
            if res_err or r is None or r.status_code != 200 or not r.text:
                had_error = True
                continue

            cands: list[tuple[float, int, bool, int, str, str, str]] = []
            for _gid, body in re.findall(r'<a[^>]+href="\./game\.php\?id=(\d+)"[^>]*>(.*?)</a>', r.text, re.S | re.I):
                im_m = re.search(r'(https://cdn\.thegamesdb\.net/images/thumb/boxart/front/[^"\']+)', body)
                if not im_m:
                    continue
                ps = [
                    _html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", x))).strip()
                    for x in re.findall(r"<p[^>]*>(.*?)</p>", body, re.S | re.I)
                ]
                if not ps:
                    continue
                title = ps[0]
                plat = ps[-1] if len(ps) >= 2 else ""
                reg_txt = ps[1] if len(ps) >= 3 else ""
                if not title or _is_non_retail_card_title(title, queries):
                    continue
                # Strip bracketed edition suffixes like "Hades II [Nintendo Switch 2 Edition]" cleanly
                title_clean = re.sub(r"\s*\[[^\]]*\]\s*", " ", title).strip()
                sc = max(
                    _match_score(q, title),
                    _match_score(q, title_clean),
                    _match_score(q, _clean_search_name(title_clean)),
                    *[_match_score(orig_q, title) for orig_q in queries[:4]],
                    *[_match_score(orig_q, title_clean) for orig_q in queries[:4]],
                )
                if sc < 0.74:
                    continue
                gen_rank, is_sec_pc = _platform_gen_rank(norm_pk, plat.lower(), pref_plat)
                rr = _tgdb_region_rank(reg_txt)
                # `/medium/` is ~720x1170 (~170KB) — crisp, fast, matches our 900x1200 WebP target!
                med_url = im_m.group(1).replace("/thumb/", "/medium/")
                cands.append((sc, gen_rank, is_sec_pc, rr, title, plat, med_url))

            cands.sort(key=lambda x: (x[0] + x[1] * 0.02 + x[3] * 0.008, x[1], x[3]), reverse=True)
            for sc, gen_rank, is_sec_pc, rr, title, plat, url in cands[:3]:
                if url in {x["url"] for x in q_hits}:
                    continue
                short_plat = _LAUNCHBOX_SHORT_LABEL.get(plat.lower(), plat or norm_pk)
                gen_bonus = 0.02 if gen_rank >= 3 else (0.01 if gen_rank == 2 else 0.0)
                reg_bonus = 0.01 if rr >= 5 else 0.0
                # Slightly below LaunchBox tier-3 (0.995) when scores tie, still well above digital banners (<=0.86)
                adj = round(
                    min(0.875 if is_sec_pc else 0.985, sc + (0.025 if is_sec_pc else 0.075) + gen_bonus + reg_bonus),
                    3,
                )
                q_hits.append(
                    {
                        "title": title,
                        "source": f"TheGamesDB 实体盒绘 · {short_plat}",
                        "url": url,
                        "steam_appid": "",
                        "score": adj,
                        "platform_matched": True,
                        "is_physical_boxart": not is_sec_pc,
                    }
                )

            if q_hits or not had_error:
                with _CACHE_LOCK:
                    cache[ck] = {"ts": now_ts, "items": q_hits[:4]}
                cache_dirty = True
            for it in q_hits:
                u = it.get("url") or ""
                if u and u not in seen_urls:
                    seen_urls.add(u)
                    all_hits.append(it)
            if any(x.get("is_physical_boxart") and x.get("score", 0) >= 0.90 for x in all_hits):
                break
        except Exception:
            continue

    if cache_dirty:
        _save_thegamesdb_cache(cache)

    all_hits.sort(key=lambda x: (1 if x.get("is_physical_boxart") else 0, x.get("score", 0.0)), reverse=True)
    return all_hits[:limit]


def _load_gametdb_switch_index(client: httpx.Client) -> list[tuple[str, str, str]]:
    """Load (and disk-cache for 14 days) GameTDB `switchtdb.txt` with fast unreachable circuit-breaker.

    If `gametdb.com` is blocked on the current network (no proxy), trips a 10-minute cooldown after one
    4-second probe so subsequent searches add 0ms overhead; automatically retries if `ai_proxy` changes
    or if a local `data/gametdb_switch.txt` file exists.
    """
    global _GAMETDB_SWITCH_INDEX, _GAMETDB_UNREACHABLE_UNTIL, _GAMETDB_UNREACHABLE_PROXY
    if _GAMETDB_SWITCH_FILE.exists():
        try:
            st = _GAMETDB_SWITCH_FILE.stat()
            if st.st_size > 1024 and (time.time() - st.st_mtime) < _GAMETDB_CACHE_TTL_SEC:
                with _CACHE_LOCK:
                    if _GAMETDB_SWITCH_INDEX is not None and _GAMETDB_SWITCH_INDEX[0] == st.st_mtime:
                        return _GAMETDB_SWITCH_INDEX[1]
                rows: list[tuple[str, str, str]] = []
                for line in _GAMETDB_SWITCH_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if "=" not in line or line.startswith("TITLES"):
                        continue
                    code, title = line.split("=", 1)
                    code = code.strip().upper()
                    title = title.strip()
                    if len(code) >= 4 and title:
                        rows.append((code, title, _norm(title)))
                if rows:
                    with _CACHE_LOCK:
                        _GAMETDB_SWITCH_INDEX = (st.st_mtime, rows)
                    return rows
        except Exception:
            pass

    cur_proxy = str(db.get_all_settings().get("ai_proxy") or "").strip()
    now_t = time.time()
    with _CACHE_LOCK:
        if cur_proxy == _GAMETDB_UNREACHABLE_PROXY and now_t < _GAMETDB_UNREACHABLE_UNTIL:
            return []

    # Single-flight download lock so 12 concurrent Switch cover threads never collide on temp file or hammer GameTDB
    with _GAMETDB_FETCH_LOCK:
        if _GAMETDB_SWITCH_FILE.exists():
            try:
                st = _GAMETDB_SWITCH_FILE.stat()
                if st.st_size > 1024 and (time.time() - st.st_mtime) < _GAMETDB_CACHE_TTL_SEC:
                    with _CACHE_LOCK:
                        if _GAMETDB_SWITCH_INDEX is not None and _GAMETDB_SWITCH_INDEX[0] == st.st_mtime:
                            return _GAMETDB_SWITCH_INDEX[1]
                    rows2: list[tuple[str, str, str]] = []
                    for line in _GAMETDB_SWITCH_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
                        if "=" not in line or line.startswith("TITLES"):
                            continue
                        code, title = line.split("=", 1)
                        code = code.strip().upper()
                        title = title.strip()
                        if len(code) >= 4 and title:
                            rows2.append((code, title, _norm(title)))
                    if rows2:
                        with _CACHE_LOCK:
                            _GAMETDB_SWITCH_INDEX = (st.st_mtime, rows2)
                        return rows2
            except Exception:
                pass
        with _CACHE_LOCK:
            if cur_proxy == _GAMETDB_UNREACHABLE_PROXY and time.time() < _GAMETDB_UNREACHABLE_UNTIL:
                return []
        try:
            r = client.get(
                "https://www.gametdb.com/switchtdb.txt",
                headers={"User-Agent": _BROWSER_UA},
                timeout=4.0,
            )
            if r.status_code == 200 and len(r.text) > 2048 and "=" in r.text:
                _atomic_write_text(_GAMETDB_SWITCH_FILE, r.text)
                st = _GAMETDB_SWITCH_FILE.stat()
                rows3: list[tuple[str, str, str]] = []
                for line in r.text.splitlines():
                    if "=" not in line or line.startswith("TITLES"):
                        continue
                    code, title = line.split("=", 1)
                    code = code.strip().upper()
                    title = title.strip()
                    if len(code) >= 4 and title:
                        rows3.append((code, title, _norm(title)))
                if rows3:
                    with _CACHE_LOCK:
                        _GAMETDB_SWITCH_INDEX = (st.st_mtime, rows3)
                    return rows3
        except Exception:
            with _CACHE_LOCK:
                _GAMETDB_UNREACHABLE_UNTIL = time.time() + 600.0
                _GAMETDB_UNREACHABLE_PROXY = cur_proxy
    return []


def _search_gametdb_switch(
    client: httpx.Client,
    queries: list[str],
    limit: int = 2,
) -> list[dict[str, Any]]:
    """Search GameTDB official physical Switch retail boxart (`coverHQ` -> `coverM` -> `cover`, ZH/HK/TW/JA/US/EN/EU)."""
    index = _load_gametdb_switch_index(client)
    if not index:
        return []
    gt_queries = _expand_launchbox_queries(queries)
    # Also allow CJK/JP raw titles since switchtdb.txt includes Japanese/Asian entries
    for q in queries[:3]:
        qc = _clean_search_name(q)
        if qc and qc.lower() not in {x.lower() for x in gt_queries}:
            gt_queries.append(qc)
    if not gt_queries:
        return []

    matched: list[tuple[float, str, str]] = []
    for q in gt_queries[:4]:
        nq = _norm(q)
        if not nq:
            continue
        q_words = [w for w in nq.split() if len(w) >= 3 and w not in ("the", "and", "for")]
        for code, title, norm_t in index:
            if nq != norm_t and q_words and not any(w in norm_t for w in q_words):
                continue
            sc = _match_score(q, title)
            if sc >= 0.78:
                matched.append((sc, code, title))

    if not matched:
        return []
    matched.sort(key=lambda x: x[0], reverse=True)
    out: list[dict[str, Any]] = []
    seen_codes: set[str] = set()
    hdrs = {"User-Agent": _BROWSER_UA}
    # Region priority: Chinese/HK/TW -> JP -> US/EN -> EU
    reg_order = ("ZH", "HK", "TW", "JA", "US", "EN", "EU")
    for sc, code, title in matched[:6]:
        if code in seen_codes:
            continue
        seen_codes.add(code)
        found_url = ""
        found_reg = ""
        for tier_dir in ("coverHQ", "coverM", "cover"):
            for reg in reg_order:
                u = f"https://art.gametdb.com/switch/{tier_dir}/{reg}/{code}.jpg"
                try:
                    rh = client.head(u, headers=hdrs, timeout=3.5)
                    if rh.status_code == 200 and "image" in (rh.headers.get("content-type") or "").lower():
                        found_url = u
                        found_reg = reg
                        break
                except Exception:
                    return out
            if found_url:
                break
        if found_url:
            out.append(
                {
                    "title": title,
                    "source": f"GameTDB 实体盒绘 · {found_reg}",
                    "url": found_url,
                    "steam_appid": "",
                    "score": round(min(0.996, sc + 0.095), 3),
                    "platform_matched": True,
                    "is_physical_boxart": True,
                }
            )
            if len(out) >= limit:
                break
    return out


def _search_nintendo_switch(
    client: httpx.Client,
    queries: list[str],
    limit: int = 4,
) -> list[dict[str, Any]]:
    """Search official Nintendo Switch / Switch 2 eShop APIs (EU + JP) as digital-artwork fallback.

    Strictly hardware-locked to Nintendo Switch / NS2 (`nintendoswitch*` on EU, `1_HAC`/`1_BEE` on JP),
    guaranteeing ZERO 3DS (`2_CTR`) / NDS (`2_NTR`) / Wii U (`1_WUP`) / Mobile boxart contamination.
    Marks results `is_physical_boxart=False` and caps scores below vertical physical retail boxart
    (`LaunchBox` / `TheGamesDB` / `GameTDB`) so 2:1 / 16:9 / 1:1 eShop banners never displace cartridge boxart.
    """
    clean_qs: list[str] = []
    seen_q: set[str] = set()
    for raw_q in queries:
        q = _clean_search_name(raw_q)
        if q and len(q) >= 2 and q.lower() not in seen_q:
            seen_q.add(q.lower())
            clean_qs.append(q)
    if not clean_qs:
        return []

    scored: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    # 1. Nintendo Official eShop EU (handles pure English/Latin titles + Switch & Switch 2!)
    # NEVER send a Chinese title that only has an English suffix like "宵星传奇 REMASTER" to EU Solr!
    latin_qs = [q for q in clean_qs if re.search(r"[A-Za-z]{2,}", q) and not re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", q)]
    for q in latin_qs[:3]:
        # Escape Apache Solr operators (e.g. "-Final" in "-Final Remix" otherwise means NOT Final!)
        solr_q = re.sub(r"[-+!():^\"~*?\\/\[\]{}]+", " ", q)
        solr_q = re.sub(r"\s+", " ", solr_q).strip()
        if not solr_q:
            continue
        try:
            r = client.get(
                "https://search.nintendo-europe.com/en/select",
                params={
                    "q": solr_q,
                    "fq": "type:GAME AND system_type:nintendoswitch*",
                    "rows": 8,
                    "wt": "json",
                },
                timeout=6.5,
            )
            if r.status_code != 200:
                continue
            docs = ((r.json() or {}).get("response") or {}).get("docs") or []
            for d in docs:
                title = _normalize_fullwidth(str(d.get("title") or "")).strip()
                if not title:
                    continue
                tl = title.lower()
                if any(k in tl for k in ("dlc", "expansion pass", "upgrade pack", "demo version")):
                    if not any(k in q.lower() for k in ("dlc", "expansion", "upgrade")):
                        continue
                # Prefer 1:1 square key art (`image_url_sq_s`, 500x500) ahead of 2:1 landscape banner (`image_url_h2x1_s`, 500x250)
                # because 1:1 renders far cleaner inside portrait library cards for digital-only eShop titles.
                sq_url = str(d.get("image_url_sq_s") or d.get("image_url") or "").strip()
                wide_url = str(d.get("image_url_h2x1_s") or "").strip()
                is_sq = bool(sq_url and ("h2x1" not in sq_url.lower()))
                img_url = sq_url or wide_url
                if not img_url or img_url in seen_urls:
                    continue
                if img_url.startswith("//"):
                    img_url = "https:" + img_url
                sc = max(_match_score(q, title), _match_score(q, _clean_search_name(title)))
                if sc < 0.62:
                    continue
                seen_urls.add(img_url)
                sys_types = d.get("system_type") or []
                is_ns2 = any("switch2" in str(st).lower() or "switch_2" in str(st).lower() for st in sys_types)
                cap_sc = 0.86 if is_sq else 0.82
                scored.append(
                    {
                        "title": title,
                        "source": "Nintendo eShop · NS2" if is_ns2 else "Nintendo eShop · Switch",
                        "url": img_url,
                        "steam_appid": "",
                        "score": round(min(cap_sc, sc * cap_sc + 0.04), 3),
                        "platform_matched": True,
                        "is_physical_boxart": False,
                    }
                )
        except Exception:
            continue
        if any(x["score"] >= 0.84 for x in scored):
            break

    # 2. Nintendo Official eShop JP (STRICTLY `hard in ('1_HAC', '1_BEE')`, HARD-REJECTS 3DS `2_CTR`!)
    jp_qs = [q for q in clean_qs if re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", q)]
    if not scored:
        jp_qs = clean_qs[:2]
    for q in jp_qs[:3]:
        try:
            r = client.get(
                "https://search.nintendo.jp/nintendo_soft/search.json",
                params={"q": q, "limit": 8},
                timeout=6.5,
            )
            if r.status_code != 200:
                continue
            items = ((r.json() or {}).get("result") or {}).get("items") or []
            for it in items:
                hard = str(it.get("hard") or "").strip()
                # ONLY Switch (*_HAC) and Switch 2 (*_BEE); reject 3DS (2_CTR), DS (2_NTR), Wii U (1_WUP), etc.
                if not hard.endswith(("_HAC", "_BEE")):
                    continue
                title = _normalize_fullwidth(str(it.get("title") or "")).strip()
                iurl = str(it.get("iurl") or "").strip()
                if not title or not iurl:
                    continue
                if any(k in title for k in ("アップグレード", "エキスパンション", "追加コンテンツ", "体験版", "試遊版", "シーズンパス", "参戦", "ファイターパス")):
                    continue
                if iurl.startswith("http"):
                    img_url = iurl
                elif iurl.startswith("/"):
                    img_url = f"https://www.nintendo.co.jp{iurl}"
                else:
                    img_url = f"https://img-eshop.cdn.nintendo.net/i/{iurl}.jpg"
                if img_url in seen_urls:
                    continue
                sc = max(_match_score(q, title), _match_score(q, _clean_search_name(title)))
                if sc < 0.62:
                    continue
                seen_urls.add(img_url)
                scored.append(
                    {
                        "title": title,
                        "source": "Nintendo eShop JP · NS2" if hard.endswith("_BEE") else "Nintendo eShop JP · Switch",
                        "url": img_url,
                        "steam_appid": "",
                        "score": round(min(0.83, sc * 0.83 + 0.03), 3),
                        "platform_matched": True,
                        "is_physical_boxart": False,
                    }
                )
        except Exception:
            continue
        if any(x["score"] >= 0.81 for x in scored):
            break

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored[:limit]


def _search_playstation_store(
    client: httpx.Client,
    queries: list[str],
    limit: int = 4,
    sub_platform: str = "",
) -> list[dict[str, Any]]:
    """Search official PlayStation Store catalog (HK/zh + US/en + JP/ja), hardware-locked to PS4/PS5 (or calibrated gen)."""
    clean_qs: list[str] = []
    seen_q: set[str] = set()
    for raw_q in queries:
        q = _clean_search_name(raw_q)
        if q and len(q) >= 2 and q.lower() not in seen_q:
            seen_q.add(q.lower())
            clean_qs.append(q)
    if not clean_qs:
        return []

    want_sub = (sub_platform or "").strip().upper()
    scored: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    skip_types = ("地图", "虚拟货币", "头像", "主题", "追加内容", "avatar", "theme", "add-on", "virtual currency", "costume", "level")
    full_types = ("制品版游戏", "完整游戏", "full game", "game bundle", "套装", "bundle", "psn game")

    def _probe_region(region_lang: str, q: str) -> None:
        try:
            r = client.get(
                f"https://store.playstation.com/store/api/chihiro/00_09_000/tumbler/{region_lang}/19/{urllib.parse.quote(q)}",
                params={"size": 6},
                timeout=6.5,
            )
            if r.status_code != 200:
                return
            links = (r.json() or {}).get("links") or []
            for lk in links:
                if not isinstance(lk, dict):
                    continue
                plats = [str(p or "").upper() for p in (lk.get("playable_platform") or [])]
                if want_sub in ("", "PS5", "PS4"):
                    allowed_toks = ("PS5", "PS4")
                elif want_sub == "PS3":
                    allowed_toks = ("PS3",)
                elif want_sub in ("PSV", "PS VITA", "PSVITA"):
                    allowed_toks = ("VITA",)
                elif want_sub == "PSP":
                    allowed_toks = ("PSP",)
                else:
                    allowed_toks = ("PS5", "PS4")
                has_ps_plat = any(any(tok in p for tok in allowed_toks) for p in plats)
                if plats and not has_ps_plat:
                    continue
                ctype = str(lk.get("game_contentType") or lk.get("top_category") or "").strip().lower()
                if any(st in ctype for st in skip_types):
                    continue
                title = _normalize_fullwidth(str(lk.get("name") or "")).strip()
                imgs = lk.get("images") or []
                img_url = str((imgs[0].get("url") if imgs and isinstance(imgs[0], dict) else "") or "").strip()
                if not title or not img_url or img_url in seen_urls:
                    continue
                sc = max(_match_score(q, title), _match_score(q, _clean_search_name(title)))
                if sc < 0.60:
                    continue
                is_full = any(ft in ctype for ft in full_types)
                plat_str = " ".join(plats).lower()
                if "ps5" in plat_str:
                    p_lbl = "PS5"
                elif "ps4" in plat_str:
                    p_lbl = "PS4"
                elif "vita" in plat_str:
                    p_lbl = "PSV"
                elif "ps3" in plat_str:
                    p_lbl = "PS3"
                else:
                    p_lbl = "PS"
                seen_urls.add(img_url)
                # PSN Store returns 1:1 square digital store icons (900x900). Cap score below authentic
                # vertical physical retail boxart (LaunchBox / TheGamesDB) & vertical portraits so 1:1 icons
                # only serve as a clean fallback for digital-only PSN exclusives!
                cap_sc = 0.84 if is_full else 0.80
                gen_adj = 0.0
                if want_sub == "PS5":
                    gen_adj = 0.01 if "ps5" in plat_str else -0.02
                elif want_sub == "PS4":
                    gen_adj = 0.01 if "ps4" in plat_str else -0.02
                scored.append(
                    {
                        "title": title,
                        "source": f"PlayStation Store · {p_lbl}",
                        "url": img_url,
                        "steam_appid": "",
                        "score": round(min(cap_sc, max(0.40, sc * cap_sc + (0.04 if is_full else 0.01) + gen_adj)), 3),
                        "platform_matched": True,
                        "is_physical_boxart": False,
                    }
                )
        except Exception:
            return

    for q in clean_qs[:2]:
        _probe_region("HK/zh", q)
        if any(x["score"] >= 0.82 for x in scored):
            break
        if re.search(r"[\u3040-\u30ff]", q):
            _probe_region("JP/ja", q)
        elif re.search(r"[A-Za-z]{3,}", q):
            _probe_region("US/en", q)
        if any(x["score"] >= 0.82 for x in scored):
            break

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored[:limit]


def _search_bangumi(
    client: httpx.Client,
    query: str,
    sub_platform: str = "",
    batch_mode: bool = False,
    extra_queries: list[str] | None = None,
    platform_key: str = "",
) -> list[dict[str, Any]]:
    """Search Bangumi v0 Game DB (`type=4`) with strict platform isolation across ALL platforms (retro + modern).

    - Pass 1 queries Bangumi directly with `filter.meta_tags = [platform_tag]` (e.g. `NS`, `PS5`, `PS4`, `DC`, `PS2`).
    - Pass 2 (unfiltered fallback) HARD-REJECTS any entry whose declared platform tags belong exclusively
      to another platform (e.g. Android/iOS mobile games on Switch, or 3DS-only on PC/Switch) in `batch_mode`.
    - Legacy-Origin Boxart Guard: for modern platforms (Switch/NS2, PlayStation, PC), if a multi-platform
      Bangumi entry's original release date predates the target console AND carries older-console tags
      (e.g. Miitopia 2016 `['3DS', 'NS']`), it is heavily penalized so official Switch/PS Store covers win,
      while still exposing `orig_title` for cross-store bridging.
    """
    out: list[dict[str, Any]] = []
    if not query:
        return out

    eff_plat = (platform_key or sub_platform or "").strip()

    variants = _extract_query_variants(query)
    no_de = re.sub(r"[的之]", "", variants[0]).strip() if variants else ""
    if no_de and no_de not in variants and len(no_de) >= 3:
        variants.append(no_de)
    # Split long CJK subtitled titles (e.g. "烙印战士 千年帝国之鹰篇-丧失花之章" -> "丧失花之章");
    # NEVER split an English title into a single generic word like "Unite" or "Idea"!
    if re.search(r"[\u4e00-\u9fff]", query):
        parts = [p.strip() for p in re.split(r"[\s\-—–:：]+", query) if len(re.findall(r"[\u4e00-\u9fff]", p)) >= 3]
        if len(parts) >= 2 and parts[-1] not in variants:
            variants.append(parts[-1])
    for eq in (extra_queries or []):
        eqc = _clean_search_name(eq)
        if eqc and eqc not in variants and len(eqc) >= 3:
            variants.append(eqc)

    target_tags = _BANGUMI_PLATFORM_TAGS.get(eff_plat, []) if eff_plat else []
    target_lower = {t.lower() for t in target_tags}
    legacy_cutoff = _MODERN_LEGACY_CUTOFF.get(eff_plat, "")
    # Dreamcast Atomiswave/NAOMI arcade ports (e.g. "三国战纪 七星转生") share exact hardware with Arcade
    arcade_compat = eff_plat == "DC"
    seen_ids: set[int] = set()

    def _consume_items(items: list[dict[str, Any]], qv: str, forced_platform_match: bool) -> None:
        for it in items[:8]:
            sid = int(it.get("id") or 0)
            if sid and sid in seen_ids:
                continue
            imgs = it.get("images") or {}
            img_url = str(imgs.get("large") or imgs.get("common") or "").strip()
            if not img_url:
                continue
            if img_url.startswith("http://"):
                img_url = "https://" + img_url[len("http://") :]
            cn = str(it.get("name_cn") or "").strip()
            orig = str(it.get("name") or "").strip()
            title = cn or orig
            rel_date = str(it.get("date") or "").strip()

            sc = max(
                _match_score(query, cn),
                _match_score(query, orig),
                _match_score(qv, cn),
                _match_score(qv, orig),
            )
            if sc < 0.42:
                continue

            item_plats = _extract_bgm_platform_tags(it)
            item_plat_lower = {p.lower() for p in item_plats}

            plat_matched = forced_platform_match or bool(target_lower and (item_plat_lower & target_lower))
            is_dc_atomiswave = arcade_compat and bool(item_plat_lower & {"街机", "arc", "arcade"}) and not (
                item_plat_lower - {"街机", "arc", "arcade"}
            )
            # Detect legacy-origin console port boxart (e.g. 2016 3DS Miitopia or 2007 NDS TWEWY tagged with NS)
            legacy_tags_present = item_plat_lower & (_LEGACY_CONSOLE_TAGS_LOWER - target_lower)
            is_legacy_boxart = False
            if legacy_cutoff and legacy_tags_present and rel_date and len(rel_date) >= 7:
                if rel_date < legacy_cutoff:
                    is_legacy_boxart = True
                elif eff_plat in ("Switch / NS2", "Switch 模拟") and "3ds" in legacy_tags_present and rel_date < "2017-08-25":
                    # Catches 3DS-first titles like MHXX (2017-03-18 3DS, Switch port 2017-08-25)
                    is_legacy_boxart = True

            # Cross-console Bangumi guard: Bangumi subjects for multi-platform games almost always use
            # PlayStation/Switch Japanese retail boxart, so penalize them when fetching Xbox/PC covers
            # (still exposes orig_title for Steam/LaunchBox/TheGamesDB bridging!).
            is_cross_console_bgm = (
                eff_plat.lower() in _XBOX_OR_PC_PLATFORMS_LOWER
                and bool(item_plat_lower & _RIVAL_CONSOLE_TAGS_LOWER)
            )

            if target_lower:
                if plat_matched:
                    if is_legacy_boxart:
                        adj_sc = max(0.32, sc - 0.30)
                        src_lbl = f"Bangumi · 旧平台盒绘({'/'.join(item_plats[:2])})"
                    elif is_cross_console_bgm:
                        adj_sc = max(0.45, sc - 0.20)
                        src_lbl = f"Bangumi · 跨平台({eff_plat})"
                    else:
                        adj_sc = min(0.96, sc + 0.06)
                        src_lbl = f"Bangumi · {eff_plat}"
                elif is_dc_atomiswave and sc >= 0.80:
                    adj_sc = min(0.92, sc)
                    src_lbl = "Bangumi · 街机移植"
                elif not item_plat_lower:
                    if batch_mode and sc < 0.72:
                        continue
                    adj_sc = max(0.0, sc - 0.06)
                    src_lbl = "Bangumi"
                else:
                    if batch_mode:
                        continue
                    adj_sc = max(0.20, sc - 0.38)
                    src_lbl = f"Bangumi · 仅{'/'.join(item_plats[:2])}"
            else:
                adj_sc = sc
                src_lbl = f"Bangumi · {'/'.join(item_plats[:2])}" if item_plats else "Bangumi"

            if sid:
                seen_ids.add(sid)
            out.append(
                {
                    "title": title,
                    "orig_title": orig,
                    "cn_title": cn,
                    "date": rel_date,
                    "source": src_lbl,
                    "url": img_url,
                    "steam_appid": "",
                    "score": round(adj_sc, 3),
                    "raw_score": round(sc, 3),
                    "platform_matched": plat_matched,
                    "legacy_boxart": is_legacy_boxart,
                }
            )

    # Pass 1: Platform-filtered Bangumi search (capped at 4 fast HTTP calls so UI picker responds in ~1-3s!)
    bgm_calls = 0
    if target_tags:
        filter_tags = target_tags[:2] if eff_plat in ("GB / GBC", "PlayStation") else target_tags[:1]
        for ptag in filter_tags:
            for qv in variants[:2]:
                if bgm_calls >= 4:
                    break
                bgm_calls += 1
                try:
                    r = client.post(
                        "https://api.bgm.tv/v0/search/subjects?limit=8",
                        json={"keyword": qv, "filter": {"type": [4], "meta_tags": [ptag]}},
                        timeout=5.0,
                    )
                    if r.status_code == 200:
                        _consume_items((r.json() or {}).get("data") or [], qv, forced_platform_match=True)
                except Exception:
                    continue
                if any(x["platform_matched"] and not x["legacy_boxart"] and x["score"] >= 0.72 for x in out):
                    break
            if bgm_calls >= 4 or any(x["platform_matched"] and not x["legacy_boxart"] and x["score"] >= 0.72 for x in out):
                break

    # Pass 2: Unfiltered Bangumi search ONLY if Pass 1 didn't already find a strong platform-exact match
    # (catches PS Vita / PSP / PS3 / PS1 Classics & Simplified/English aliases in 1-2 fast calls!)
    if not any(x.get("platform_matched") and x["score"] >= 0.72 for x in out):
        # Prioritize simplified / short / English variants that weren't tried yet
        p2_qs = list(dict.fromkeys([variants[0], *(variants[2:4]), *(variants[1:2])]))[:3]
        for qv in p2_qs:
            try:
                r = client.post(
                    "https://api.bgm.tv/v0/search/subjects?limit=8",
                    json={"keyword": qv, "filter": {"type": [4]}},
                    timeout=5.0,
                )
                if r.status_code == 200:
                    _consume_items((r.json() or {}).get("data") or [], qv, forced_platform_match=False)
            except Exception:
                continue
            if any(x["score"] >= 0.78 for x in out):
                break

    out.sort(key=lambda x: x["score"], reverse=True)
    return out[:6]


def _search_gog(client: httpx.Client, query: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not query or not re.search(r"[A-Za-z0-9]", query):
        return out
    try:
        r = client.get(
            "https://catalog.gog.com/v1/catalog",
            params={"query": f"like:{query}", "limit": 4},
            timeout=6.5,
        )
        if r.status_code != 200:
            return out
        for it in ((r.json() or {}).get("products") or [])[:4]:
            title = str(it.get("title") or "").strip()
            vert_url = str(it.get("coverVertical") or "").strip()
            horiz_url = str(it.get("coverHorizontal") or "").strip()
            img_url = vert_url or horiz_url
            if not img_url:
                continue
            sc = max(_match_score(query, title), _match_score(query, _clean_search_name(title)))
            if sc < 0.40:
                continue
            is_vert = bool(vert_url)
            adj = round(min(0.95, sc + 0.04), 3) if is_vert else round(min(0.76, sc * 0.80), 3)
            out.append(
                {
                    "title": title,
                    "source": "GOG" if is_vert else "GOG · 横版",
                    "url": img_url,
                    "steam_appid": "",
                    "score": adj,
                    "is_portrait": is_vert,
                    "is_landscape": not is_vert,
                }
            )
    except Exception:
        pass
    return out


def resolve_latest_played_platform(g: dict[str, Any]) -> tuple[str, str]:
    """For multi-platform merged games, target the most recently played edition's platform for cover lookup."""
    base_p = str(g.get("platform") or "")
    base_sub = str(g.get("sub_platform") or "")
    eds = [e for e in (g.get("editions") or []) if e.get("platform")]
    if len(eds) <= 1:
        return base_p, base_sub
    best = max(
        eds,
        key=lambda e: (str(e.get("last_played") or ""), int(e.get("playtime_seconds") or 0)),
    )
    if str(best.get("last_played") or "") or int(best.get("playtime_seconds") or 0) > 0:
        return str(best.get("platform") or base_p), str(best.get("sub_platform") or "")
    return base_p, base_sub


def search_online_covers(
    query: str,
    steam_appid: str = "",
    platform: str = "",
    sub_platform: str = "",
    editions: list[dict[str, Any]] | None = None,
    limit: int = 8,
    batch_mode: bool = False,
    client: httpx.Client | None = None,
    extra_aliases: list[str] | None = None,
    external_id: str = "",
) -> list[dict[str, Any]]:
    """Search authentic game covers prioritizing per-platform physical retail boxart across ALL platforms."""
    cleaned = _clean_search_name(query)
    is_switch = _is_switch_platform(platform, sub_platform)
    has_sw_tid = bool(is_switch and _extract_switch_title_id(external_id))
    if not cleaned and not steam_appid and not has_sw_tid:
        return []
    if batch_mode and not steam_appid and not has_sw_tid and _is_ambiguous_title(query):
        return []

    variants = _extract_query_variants(query)
    primary_q = variants[0] if variants else cleaned

    # Clean caller-supplied en_name / aliases (e.g. "迷托邦" -> en_name="Miitopia")
    caller_aliases: list[str] = []
    seen_ca: set[str] = {v.lower() for v in variants}
    for al in (extra_aliases or []):
        ac = _clean_search_name(str(al or ""))
        if ac and len(ac) >= 2 and ac.lower() not in seen_ca:
            seen_ca.add(ac.lower())
            caller_aliases.append(ac)

    is_retro = (platform in ("模拟器", "掌机实机")) and not is_switch
    is_ps = platform == "PlayStation"
    is_xbox = platform in ("Xbox / XGP", "Xbox 主机")
    eff_plat = "Switch / NS2" if is_switch else (sub_platform if is_retro and sub_platform else (platform or "Windows"))

    results: list[dict[str, Any]] = []

    # 1. For retro / emulator games: check authentic LOCAL Pegasus G boxarts FIRST (0ms offline!)
    if is_retro:
        alt_qs = [Path(str(e.get("rom_path") or "")).stem for e in (editions or []) if e.get("rom_path")]
        local_hits = _search_pegasus_local(primary_q, sub_platform=sub_platform, alt_queries=alt_qs + caller_aliases, limit=4)
        results.extend(local_hits)
        if batch_mode and any(x["score"] >= 0.85 for x in local_hits):
            return local_hits[:limit]

    # Check disk-cached AI alias (works for ALL platforms!)
    cached_aliases: list[str] = list(caller_aliases)
    _ra_cache = _load_retro_alias_cache()
    with _CACHE_LOCK:
        cached_raw = _ra_cache.get(f"{eff_plat}|{cleaned.lower()}")
    if isinstance(cached_raw, dict):
        for fld in ("en", "cn"):
            v = str(cached_raw.get(fld) or "").strip()
            if v and v.lower() not in {x.lower() for x in cached_aliases}:
                cached_aliases.append(v)
    elif isinstance(cached_raw, str) and cached_raw.strip():
        v = cached_raw.strip()
        if v.lower() not in {x.lower() for x in cached_aliases}:
            cached_aliases.append(v)

    # Keep caller-supplied en_name / aliases right after primary_q so English titles are NEVER buried
    # behind CJK subtitle splits (e.g. "崩坏：星穹铁道" -> "Honkai: Star Rail" before "崩坏" / "星穹铁道")!
    ordered_queries = list(dict.fromkeys([primary_q] + caller_aliases + variants[1:] + cached_aliases))

    def _has_strong_boxart(items: list[dict[str, Any]], floor: float = 0.90) -> bool:
        return any(x.get("is_physical_boxart") and x.get("score", 0.0) >= floor for x in items)

    def _has_strong_portrait(items: list[dict[str, Any]], floor: float = 0.84) -> bool:
        return any((not x.get("is_landscape")) and x.get("score", 0.0) >= floor for x in items)

    ctx = contextlib.nullcontext(client) if client is not None else _build_client(timeout=8.5)
    with ctx as client:
        if is_retro:
            # 2. Official Libretro Thumbnails (cached exact-console physical boxart index!)
            extra_en = [x for x in cached_aliases if re.search(r"[A-Za-z]{3,}", x)]
            lib_hits = _search_libretro(
                client,
                primary_q,
                sub_platform=sub_platform,
                editions=editions,
                extra_titles=extra_en or None,
            )
            results.extend(lib_hits)
            if batch_mode and any(x["score"] >= 0.85 for x in lib_hits):
                return results[:limit]

            # 3. LaunchBox GamesDB & TheGamesDB exact-console physical Box-Front (fills Libretro gaps!)
            if sub_platform and not any(x["score"] >= 0.90 for x in lib_hits):
                retro_qs = list(dict.fromkeys([primary_q] + extra_en + variants[1:]))
                lb_retro = _search_launchbox_boxart(
                    client,
                    retro_qs,
                    platform_key=sub_platform,
                    limit=3,
                    batch_mode=batch_mode,
                    external_id=external_id,
                )
                results.extend(lb_retro)
                if batch_mode and _has_strong_boxart(lb_retro, 0.90):
                    return results[:limit]
                if not _has_strong_boxart(lb_retro, 0.90):
                    tg_retro = _search_thegamesdb_boxart(
                        client,
                        retro_qs,
                        platform_key=sub_platform,
                        limit=3,
                        external_id=external_id,
                    )
                    results.extend(tg_retro)
                    if batch_mode and _has_strong_boxart(tg_retro, 0.90):
                        return results[:limit]

            # 4. Platform-locked Bangumi v0 Game DB (filters by console meta_tags, rejects cross-console conflicts)
            rom_cn_hints = [
                re.sub(r"(?:汉化版|完全汉化|简中|繁中).*$", "", Path(str(e.get("rom_path") or "")).stem).strip()
                for e in (editions or [])
                if e.get("rom_path") and re.search(r"[\u4e00-\u9fff]{3,}", Path(str(e.get("rom_path") or "")).stem)
            ]
            bgm_hits = _search_bangumi(
                client,
                primary_q,
                platform_key=sub_platform,
                batch_mode=batch_mode,
                extra_queries=rom_cn_hints[:2] + cached_aliases[:2],
            )
            results.extend(bgm_hits)

            # 5. Bangumi -> Libretro & LaunchBox & TheGamesDB bridge: use Bangumi's verified console-matched English title
            bridge_titles = [
                str(b.get("orig_title") or "")
                for b in bgm_hits
                if b.get("platform_matched") and b.get("score", 0) >= 0.65 and re.search(r"[A-Za-z]{3,}", str(b.get("orig_title") or ""))
            ]
            if (
                not batch_mode
                and not extra_en
                and not bridge_titles
                and sub_platform
                and not any(x.get("score", 0) >= 0.78 for x in results)
            ):
                serial = _extract_disc_serial(editions)
                ai_map = _resolve_retro_english_aliases_ai(
                    [{"platform": platform, "sub_platform": sub_platform, "name": cleaned, "serial": serial}]
                )
                ai_rec = ai_map.get((sub_platform, cleaned)) or {}
                ai_en = str(ai_rec.get("en") or "")
                if ai_en:
                    bridge_titles.append(ai_en)

            if bridge_titles and not any(x["score"] >= 0.90 for x in results):
                bridged_lib = _search_libretro(
                    client,
                    "",
                    sub_platform=sub_platform,
                    editions=None,
                    extra_titles=bridge_titles[:2],
                    limit=2,
                )
                results.extend(bridged_lib)
                if sub_platform and not any(x["score"] >= 0.88 for x in bridged_lib):
                    br_lb = _search_launchbox_boxart(
                        client,
                        bridge_titles[:2],
                        platform_key=sub_platform,
                        limit=2,
                        batch_mode=batch_mode,
                        external_id=external_id,
                    )
                    results.extend(br_lb)
                    if not _has_strong_boxart(br_lb, 0.88):
                        results.extend(
                            _search_thegamesdb_boxart(
                                client,
                                bridge_titles[:2],
                                platform_key=sub_platform,
                                limit=2,
                                external_id=external_id,
                            )
                        )

            # 6. In manual picker only, allow strict-match Steam fallback (NEVER pollute batch retro fetch with Steam!)
            if not batch_mode:
                results.extend(_search_steam(client, primary_q, steam_appid="", strict=True))

        elif is_switch:
            sw_queries = list(ordered_queries)
            tid_resolved = False
            tid_title = ""
            # If the stored title is truncated/ambiguous (e.g. "Eternal Collection") or has no Latin query at all,
            # resolve the exact Switch/NS2 16-hex TitleID upfront so physical boxart sources get the canonical US English title!
            if has_sw_tid and (_is_ambiguous_title(query) or not _expand_launchbox_queries(sw_queries)):
                tid_title = _resolve_switch_title_id(client, external_id)
                tid_resolved = True
                if tid_title and tid_title.lower() not in {x.lower() for x in sw_queries}:
                    sw_queries.insert(0, tid_title)
                    if _is_ambiguous_title(primary_q):
                        primary_q = tid_title

            def _has_strong_sw_boxart(items: list[dict[str, Any]], floor: float = 0.90) -> bool:
                return _has_strong_boxart(items, floor=floor)

            lb_sw: list[dict[str, Any]] = []
            tg_sw: list[dict[str, Any]] = []
            gt_sw: list[dict[str, Any]] = []
            ns_hits: list[dict[str, Any]] = []
            bgm_hits: list[dict[str, Any]] = []

            if batch_mode:
                # 1. Authentic Nintendo Switch / NS2 physical cartridge retail Box-Front:
                #    LaunchBox GamesDB -> TheGamesDB (Switch 4971 + NS2 5021) -> GameTDB (when reachable/cached).
                #    NEVER short-circuit on eShop 2:1 / 1:1 digital banners before physical boxart sources run!
                lb_sw = _search_launchbox_boxart(
                    client,
                    sw_queries,
                    platform_key="Switch / NS2",
                    limit=3,
                    batch_mode=True,
                    external_id=external_id,
                    sub_platform=sub_platform,
                )
                results.extend(lb_sw)
                if not _has_strong_sw_boxart(lb_sw, 0.90):
                    tg_sw = _search_thegamesdb_boxart(
                        client,
                        sw_queries,
                        platform_key="Switch / NS2",
                        limit=3,
                        external_id=external_id,
                        sub_platform=sub_platform,
                    )
                    results.extend(tg_sw)
                if not _has_strong_sw_boxart(results, 0.90):
                    gt_sw = _search_gametdb_switch(client, sw_queries, limit=2)
                    results.extend(gt_sw)
                if _has_strong_sw_boxart(results, 0.90):
                    pass
                else:
                    # 2. Switch TitleID + Bangumi -> English Bridge -> Physical Boxart BEFORE falling back to eShop!
                    bridge_latin: list[str] = []
                    seen_bl: set[str] = {x.lower() for x in sw_queries}

                    if has_sw_tid and not tid_resolved:
                        tid_title = _resolve_switch_title_id(client, external_id)
                        tid_resolved = True
                        if tid_title and tid_title.lower() not in seen_bl:
                            seen_bl.add(tid_title.lower())
                            bridge_latin.append(tid_title)

                    bgm_hits = _search_bangumi(
                        client,
                        primary_q,
                        platform_key="Switch / NS2",
                        batch_mode=True,
                        extra_queries=variants[1:] + cached_aliases + ([tid_title] if tid_title else []),
                    )
                    results.extend(bgm_hits)

                    bridge_sw: list[tuple[str, float]] = []
                    seen_br: set[str] = set()
                    q_has_cjk = bool(re.search(r"[\u4e00-\u9fff]", primary_q))
                    q_seq_nums = _extract_sequel_nums(primary_q)
                    bridge_floor = 0.45 if (q_has_cjk and q_seq_nums) else (0.68 if q_has_cjk else 0.80)
                    top_raw = float(bgm_hits[0].get("raw_score") or bgm_hits[0].get("score") or 0) if bgm_hits else 0.0
                    bgm_bridge_pool = bgm_hits[:1] if (bgm_hits and bgm_hits[0].get("platform_matched") and top_raw >= 0.90) else bgm_hits
                    for b in bgm_bridge_pool:
                        raw_sc = float(b.get("raw_score") or b.get("score") or 0)
                        if b.get("platform_matched") and raw_sc >= bridge_floor:
                            ot = str(b.get("orig_title") or "").strip()
                            if not ot:
                                continue
                            if q_seq_nums and _extract_sequel_nums(ot) != q_seq_nums:
                                continue
                            if " " in ot and re.search(r"[\u3040-\u30ff]", ot):
                                head = ot.split(" ", 1)[0].strip()
                                if len(head) >= 4 and head.lower() not in seen_bl and head.lower() not in seen_br:
                                    seen_br.add(head.lower())
                                    bridge_sw.append((head, raw_sc))
                            if ot.lower() not in seen_bl and ot.lower() not in seen_br:
                                seen_br.add(ot.lower())
                                bridge_sw.append((ot, raw_sc))
                            if re.search(r"[A-Za-z]{2,}", ot) and not re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", ot):
                                if ot.lower() not in seen_bl:
                                    seen_bl.add(ot.lower())
                                    bridge_latin.append(ot)

                    if bridge_latin:
                        br_lb = _search_launchbox_boxart(
                            client,
                            bridge_latin[:3],
                            platform_key="Switch / NS2",
                            limit=3,
                            batch_mode=True,
                            external_id=external_id,
                            sub_platform=sub_platform,
                        )
                        results.extend(br_lb)
                        if not _has_strong_sw_boxart(results, 0.88):
                            br_tg = _search_thegamesdb_boxart(
                                client,
                                bridge_latin[:3],
                                platform_key="Switch / NS2",
                                limit=3,
                                external_id=external_id,
                                sub_platform=sub_platform,
                            )
                            results.extend(br_tg)
                        if not _has_strong_sw_boxart(results, 0.88):
                            results.extend(_search_gametdb_switch(client, bridge_latin[:2], limit=2))

                    # 3. Digital-only fallback (ONLY if no genuine physical retail Switch boxart exists!)
                    if not _has_strong_sw_boxart(results, 0.86):
                        ns_qs = list(dict.fromkeys(sw_queries + bridge_latin))
                        ns_hits = _search_nintendo_switch(client, ns_qs, limit=4)
                        results.extend(ns_hits)
                        if bridge_sw and not any(x.get("score", 0.0) >= 0.82 for x in ns_hits):
                            for br_q, br_src_sc in bridge_sw[:2]:
                                bridged_ns = _search_nintendo_switch(client, [br_q], limit=2)
                                for item in bridged_ns:
                                    cap = 0.85 if br_src_sc >= 0.68 else min(0.82, br_src_sc + 0.35)
                                    item["score"] = round(min(item["score"], cap), 3)
                                    results.append(item)

                        # Strict Steam portrait (600x900) supplement for digital-only multi-platform indies
                        # (only if no physical Switch boxart exists; never overrides physical cartridge covers!)
                        if not _has_strong_sw_boxart(results, 0.80):
                            for sq in list(dict.fromkeys(sw_queries + bridge_latin))[:2]:
                                for st_it in _search_steam(client, sq, strict=True, allow_landscape=False):
                                    if "library_600x900" in (st_it.get("url") or "") and st_it.get("score", 0.0) >= 0.84:
                                        st_it["score"] = round(min(0.87, st_it["score"]), 3)
                                        results.append(st_it)
                                if any("library_600x900" in (x.get("url") or "") for x in results):
                                    break
            else:
                # Manual Cover Picker: run LaunchBox + TheGamesDB + Nintendo eShop + Bangumi CONCURRENTLY (~1-2s!)
                def _run_sw_lb() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.5) as c1:
                        return _search_launchbox_boxart(c1, sw_queries, platform_key="Switch / NS2", limit=4, batch_mode=False, external_id=external_id, sub_platform=sub_platform)

                def _run_sw_tg() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.5) as c2:
                        return _search_thegamesdb_boxart(c2, sw_queries, platform_key="Switch / NS2", limit=4, external_id=external_id, sub_platform=sub_platform)

                def _run_sw_ns() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.5) as c3:
                        return _search_nintendo_switch(c3, sw_queries, limit=3)

                def _run_sw_bgm() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.5) as c4:
                        return _search_bangumi(c4, primary_q, platform_key="Switch / NS2", batch_mode=False, extra_queries=variants[1:] + cached_aliases)

                with ThreadPoolExecutor(max_workers=4, thread_name_prefix="gc-sw-cov") as ex:
                    f_lb = ex.submit(_run_sw_lb)
                    f_tg = ex.submit(_run_sw_tg)
                    f_ns = ex.submit(_run_sw_ns)
                    f_bgm = ex.submit(_run_sw_bgm)
                    lb_sw = f_lb.result()
                    tg_sw = f_tg.result()
                    ns_hits = f_ns.result()
                    bgm_hits = f_bgm.result()
                results.extend(lb_sw)
                results.extend(tg_sw)
                results.extend(_search_gametdb_switch(client, sw_queries, limit=2))
                results.extend(ns_hits)
                results.extend(bgm_hits)

                # Bridge via Switch TitleID or Bangumi orig_title if physical boxart wasn't found yet
                if not _has_strong_sw_boxart(results, 0.88):
                    br_latin: list[str] = []
                    seen_bl = {x.lower() for x in sw_queries}
                    if has_sw_tid and not tid_resolved:
                        tid_title = _resolve_switch_title_id(client, external_id)
                        if tid_title and tid_title.lower() not in seen_bl:
                            seen_bl.add(tid_title.lower())
                            br_latin.append(tid_title)
                    for b in bgm_hits[:3]:
                        if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.65:
                            ot = str(b.get("orig_title") or "").strip()
                            if ot and re.search(r"[A-Za-z]{2,}", ot) and not re.search(r"[\u4e00-\u9fff\u3040-\u30ff]", ot):
                                if ot.lower() not in seen_bl:
                                    seen_bl.add(ot.lower())
                                    br_latin.append(ot)
                    if br_latin:
                        results.extend(
                            _search_launchbox_boxart(client, br_latin[:2], platform_key="Switch / NS2", limit=3, batch_mode=False, external_id=external_id, sub_platform=sub_platform)
                        )
                        results.extend(
                            _search_thegamesdb_boxart(client, br_latin[:2], platform_key="Switch / NS2", limit=3, external_id=external_id, sub_platform=sub_platform)
                        )
                        results.extend(_search_gametdb_switch(client, br_latin[:2], limit=2))

                if not any(x.get("platform_matched") and not x.get("legacy_boxart") and x["score"] >= 0.80 for x in results):
                    for sq in sw_queries[:2]:
                        results.extend(_search_steam(client, sq, strict=True, allow_landscape=False))
                        if any(x["score"] >= 0.82 for x in results):
                            break

        elif is_ps:
            ps_queries = list(ordered_queries)
            lb_ps: list[dict[str, Any]] = []
            tg_ps: list[dict[str, Any]] = []
            ps_hits: list[dict[str, Any]] = []
            bgm_hits: list[dict[str, Any]] = []

            if batch_mode:
                # 1. Generation-locked PS5 / PS4 (or calibrated PS3 / PSV) physical retail Box-Front:
                #    LaunchBox GamesDB -> TheGamesDB (never bleeds legacy PS3/PS2/PS1 onto PS4/PS5!)
                lb_ps = _search_launchbox_boxart(
                    client,
                    ps_queries,
                    platform_key="PlayStation",
                    limit=3,
                    batch_mode=True,
                    external_id=external_id,
                    sub_platform=sub_platform,
                )
                results.extend(lb_ps)
                if not _has_strong_boxart(lb_ps, 0.90):
                    tg_ps = _search_thegamesdb_boxart(
                        client,
                        ps_queries,
                        platform_key="PlayStation",
                        limit=3,
                        external_id=external_id,
                        sub_platform=sub_platform,
                    )
                    results.extend(tg_ps)

                # 2. Bangumi -> English/Romaji Bridge -> LaunchBox & TheGamesDB BEFORE falling back to 900x900 PSN icons!
                bridge_ps: list[str] = []
                if not _has_strong_boxart(results, 0.88):
                    bgm_hits = _search_bangumi(
                        client,
                        primary_q,
                        platform_key=sub_platform or "PlayStation",
                        batch_mode=True,
                        extra_queries=caller_aliases + variants[1:] + cached_aliases,
                    )
                    results.extend(bgm_hits)
                    seen_ps_q = {x.lower() for x in ps_queries}
                    for b in bgm_hits:
                        if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.68:
                            ot = str(b.get("orig_title") or "").strip()
                            if ot and ot.lower() not in seen_ps_q:
                                seen_ps_q.add(ot.lower())
                                bridge_ps.append(ot)
                    if bridge_ps:
                        br_lb = _search_launchbox_boxart(
                            client,
                            bridge_ps[:3],
                            platform_key="PlayStation",
                            limit=3,
                            batch_mode=True,
                            external_id=external_id,
                            sub_platform=sub_platform,
                        )
                        results.extend(br_lb)
                        if not _has_strong_boxart(results, 0.88):
                            results.extend(
                                _search_thegamesdb_boxart(
                                    client,
                                    bridge_ps[:3],
                                    platform_key="PlayStation",
                                    limit=3,
                                    external_id=external_id,
                                    sub_platform=sub_platform,
                                )
                            )

                # 3. Digital-only / compilation-split fallback (ONLY if no genuine same-gen retail PS boxart exists):
                #    Strict Steam vertical portrait (600x900, borderless HD!) + PlayStation Store + same-gen LaunchBox fallback
                if not _has_strong_boxart(results, 0.86):
                    for sq in list(dict.fromkeys(_expand_launchbox_queries(ps_queries) + ps_queries + bridge_ps))[:3]:
                        for st_it in _search_steam(client, sq, strict=True, allow_landscape=False):
                            if "library_600x900" in (st_it.get("url") or "") and st_it.get("score", 0.0) >= 0.84:
                                st_it["score"] = round(min(0.89, st_it["score"]), 3)
                                results.append(st_it)
                        if any("library_600x900" in (x.get("url") or "") for x in results):
                            break
                    ps_hits = _search_playstation_store(client, list(dict.fromkeys(ps_queries + bridge_ps)), limit=4, sub_platform=sub_platform)
                    results.extend(ps_hits)
                    # If still no portrait cover at all (e.g. PS4 compilation-split Uncharted 2/3 Remastered),
                    # allow same-generation LaunchBox community PS4/PS5 cover rather than failing or bleeding PS3!
                    if not any((not x.get("is_landscape")) and x.get("score", 0.0) >= 0.84 for x in results):
                        fan_lb = _search_launchbox_boxart(
                            client,
                            list(dict.fromkeys(ps_queries + bridge_ps))[:3],
                            platform_key="PlayStation",
                            limit=2,
                            batch_mode=False,
                            external_id=external_id,
                            sub_platform=sub_platform,
                        )
                        results.extend(fan_lb)
            else:
                # Manual Cover Picker: run LaunchBox + TheGamesDB + PlayStation Store + Bangumi CONCURRENTLY!
                def _run_lb() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c1:
                        return _search_launchbox_boxart(c1, ps_queries, platform_key="PlayStation", limit=4, batch_mode=False, external_id=external_id, sub_platform=sub_platform)

                def _run_tg() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c2:
                        return _search_thegamesdb_boxart(c2, ps_queries, platform_key="PlayStation", limit=4, external_id=external_id, sub_platform=sub_platform)

                def _run_ps() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.0) as c3:
                        return _search_playstation_store(c3, ps_queries[:2], limit=3, sub_platform=sub_platform)

                def _run_bgm() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.0) as c4:
                        return _search_bangumi(c4, primary_q, platform_key=sub_platform or "PlayStation", batch_mode=False, extra_queries=caller_aliases + variants[1:] + cached_aliases)

                with ThreadPoolExecutor(max_workers=4, thread_name_prefix="gc-ps-cov") as ex:
                    f_lb = ex.submit(_run_lb)
                    f_tg = ex.submit(_run_tg)
                    f_ps = ex.submit(_run_ps)
                    f_bgm = ex.submit(_run_bgm)
                    lb_ps = f_lb.result()
                    tg_ps = f_tg.result()
                    ps_hits = f_ps.result()
                    bgm_hits = f_bgm.result()
                results.extend(lb_ps)
                results.extend(tg_ps)
                results.extend(ps_hits)
                results.extend(bgm_hits)

                # Bridge via Bangumi orig_title if physical boxart wasn't found yet
                bridge_ps = []
                seen_ps_q = {x.lower() for x in ps_queries}
                for b in bgm_hits:
                    if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.68:
                        ot = str(b.get("orig_title") or "").strip()
                        if ot and ot.lower() not in seen_ps_q:
                            seen_ps_q.add(ot.lower())
                            bridge_ps.append(ot)
                if bridge_ps and not _has_strong_boxart(results, 0.88):
                    results.extend(
                        _search_launchbox_boxart(client, bridge_ps[:2], platform_key="PlayStation", limit=3, batch_mode=False, external_id=external_id, sub_platform=sub_platform)
                    )
                    results.extend(
                        _search_thegamesdb_boxart(client, bridge_ps[:2], platform_key="PlayStation", limit=3, external_id=external_id, sub_platform=sub_platform)
                    )
                if not _has_strong_boxart(results, 0.80):
                    for sq in list(dict.fromkeys(_expand_launchbox_queries(ps_queries) + ps_queries))[:2]:
                        results.extend(_search_steam(client, sq, strict=True, allow_landscape=False))
                        if any("library_600x900" in (x.get("url") or "") for x in results):
                            break

        elif is_xbox:
            xb_queries = list(ordered_queries)
            latin_xb_qs = _expand_launchbox_queries(xb_queries)
            if batch_mode:
                # 1. Generation-locked Xbox Series X/S, Xbox One, Xbox 360 or PC XGP Box-Front:
                lb_xb = _search_launchbox_boxart(
                    client,
                    xb_queries,
                    platform_key="Xbox / XGP",
                    limit=3,
                    batch_mode=True,
                    external_id=external_id,
                    sub_platform=sub_platform,
                )
                results.extend(lb_xb)
                if not _has_strong_boxart(lb_xb, 0.90):
                    tg_xb = _search_thegamesdb_boxart(
                        client,
                        xb_queries,
                        platform_key="Xbox / XGP",
                        limit=3,
                        external_id=external_id,
                        sub_platform=sub_platform,
                    )
                    results.extend(tg_xb)

                # 2. If no genuine Xbox physical boxart yet, supplement with Steam portrait (600x900), GOG vertical,
                #    and Xbox/PC-locked Bangumi (with Latin bridge back to LaunchBox/TheGamesDB for CJK titles!)
                if not _has_strong_boxart(results, 0.88):
                    if steam_appid:
                        results.extend(_search_steam(client, primary_q, steam_appid=steam_appid))
                    else:
                        for sq in list(dict.fromkeys(latin_xb_qs + xb_queries))[:3]:
                            results.extend(_search_steam(client, sq, strict=True))
                            if any(x.get("is_portrait") and x["score"] >= 0.84 for x in results):
                                break
                    gog_q = latin_xb_qs[0] if latin_xb_qs else primary_q
                    results.extend(_search_gog(client, gog_q))
                    bgm_xb = _search_bangumi(
                        client,
                        primary_q,
                        platform_key=sub_platform or "Xbox / XGP",
                        batch_mode=True,
                        extra_queries=caller_aliases + variants[1:] + cached_aliases,
                    )
                    results.extend(bgm_xb)
                    if not _has_strong_portrait(results, 0.84):
                        br_xb: list[str] = []
                        seen_xb = {x.lower() for x in xb_queries}
                        for b in bgm_xb:
                            if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.68:
                                ot = str(b.get("orig_title") or "").strip()
                                if ot and re.search(r"[A-Za-z]{2,}", ot) and ot.lower() not in seen_xb:
                                    seen_xb.add(ot.lower())
                                    br_xb.append(ot)
                        if br_xb:
                            results.extend(_search_launchbox_boxart(client, br_xb[:2], platform_key="Xbox / XGP", limit=2, batch_mode=True, external_id=external_id, sub_platform=sub_platform))
                            results.extend(_search_thegamesdb_boxart(client, br_xb[:2], platform_key="Xbox / XGP", limit=2, external_id=external_id, sub_platform=sub_platform))
                            for sq in br_xb[:2]:
                                results.extend(_search_steam(client, sq, strict=True, allow_landscape=False))
            else:
                def _run_xb_lb() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c1:
                        return _search_launchbox_boxart(c1, xb_queries, platform_key="Xbox / XGP", limit=4, batch_mode=False, external_id=external_id, sub_platform=sub_platform)

                def _run_xb_tg() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c2:
                        return _search_thegamesdb_boxart(c2, xb_queries, platform_key="Xbox / XGP", limit=4, external_id=external_id, sub_platform=sub_platform)

                def _run_xb_st() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.5) as c3:
                        if steam_appid:
                            return _search_steam(c3, primary_q, steam_appid=steam_appid)
                        hits_s: list[dict[str, Any]] = []
                        for sq in list(dict.fromkeys(latin_xb_qs + xb_queries))[:2]:
                            hits_s.extend(_search_steam(c3, sq, strict=True))
                            if any(x.get("is_portrait") and x["score"] >= 0.84 for x in hits_s):
                                break
                        return hits_s

                def _run_xb_bgm() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.0) as c4:
                        return _search_bangumi(c4, primary_q, platform_key=sub_platform or "Xbox / XGP", batch_mode=False, extra_queries=caller_aliases + variants[1:] + cached_aliases)

                with ThreadPoolExecutor(max_workers=4, thread_name_prefix="gc-xb-cov") as ex:
                    f_lb = ex.submit(_run_xb_lb)
                    f_tg = ex.submit(_run_xb_tg)
                    f_st = ex.submit(_run_xb_st)
                    f_bgm = ex.submit(_run_xb_bgm)
                    results.extend(f_lb.result())
                    results.extend(f_tg.result())
                    results.extend(f_st.result())
                    results.extend(f_bgm.result())
                gog_q = latin_xb_qs[0] if latin_xb_qs else primary_q
                results.extend(_search_gog(client, gog_q))

        else:
            # Modern PC platforms (Steam / GOG / Epic Games / Ubisoft / EA App / Windows / 其它)
            # NEVER route non-Switch PC games to Nintendo eShop banners; ALWAYS prefer vertical portrait boxart
            # (Steam 600x900 / GOG vertical / LaunchBox Windows / TheGamesDB PC / Bangumi) ahead of 460x215 header.jpg!
            pc_queries = list(ordered_queries)
            latin_pc_qs = _expand_launchbox_queries(pc_queries)
            has_cjk = bool(re.search(r"[\u4e00-\u9fff]", primary_q))
            steam_portrait_hit = False

            if steam_appid:
                st_direct = _search_steam(client, primary_q, steam_appid=steam_appid)
                results.extend(st_direct)
                steam_portrait_hit = any(x.get("is_portrait") and x["score"] >= 0.90 for x in st_direct)
                if batch_mode and steam_portrait_hit:
                    return results[:limit]

            if not batch_mode:
                # Manual Cover Picker: run Steam + LaunchBox + TheGamesDB + GOG + Bangumi CONCURRENTLY (~1-3s instead of 15s+!)
                steam_try = list(dict.fromkeys(latin_pc_qs[:2] + ([primary_q] if (has_cjk or not latin_pc_qs) else [])))
                gog_try = latin_pc_qs[0] if latin_pc_qs else primary_q

                def _run_pc_steam() -> list[dict[str, Any]]:
                    if steam_appid:
                        return []
                    out_s: list[dict[str, Any]] = []
                    with _build_client(timeout=6.0) as c_s:
                        for sq in steam_try[:3]:
                            out_s.extend(_search_steam(c_s, sq, strict=False))
                            if any(x.get("is_portrait") and x["score"] >= 0.86 for x in out_s):
                                break
                    return out_s

                def _run_pc_gog() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.0) as c_g:
                        return _search_gog(c_g, gog_try)

                def _run_pc_lb() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c_lb:
                        return _search_launchbox_boxart(c_lb, pc_queries, platform_key="Windows", limit=4, batch_mode=False, external_id=external_id)

                def _run_pc_tg() -> list[dict[str, Any]]:
                    with _build_client(timeout=8.0) as c_tg:
                        return _search_thegamesdb_boxart(c_tg, pc_queries, platform_key="Windows", limit=4, external_id=external_id)

                def _run_pc_bgm() -> list[dict[str, Any]]:
                    with _build_client(timeout=6.5) as c_b:
                        return _search_bangumi(c_b, primary_q, platform_key=eff_plat, batch_mode=False, extra_queries=caller_aliases + variants[1:] + cached_aliases)

                bgm_pc: list[dict[str, Any]] = []
                with ThreadPoolExecutor(max_workers=5, thread_name_prefix="gc-pc-cov") as ex:
                    f_st = ex.submit(_run_pc_steam)
                    f_gog = ex.submit(_run_pc_gog)
                    f_lb = ex.submit(_run_pc_lb)
                    f_tg = ex.submit(_run_pc_tg)
                    f_bgm = ex.submit(_run_pc_bgm)
                    for fut, is_b in ((f_st, False), (f_gog, False), (f_lb, False), (f_tg, False), (f_bgm, True)):
                        try:
                            hits_p = fut.result() or []
                        except Exception:
                            hits_p = []
                        if is_b:
                            bgm_pc = hits_p
                        results.extend(hits_p)

                if has_cjk and not _has_strong_portrait(results, 0.85):
                    br_pc: list[str] = []
                    seen_pc = {x.lower() for x in pc_queries}
                    for b in bgm_pc:
                        if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.68:
                            ot = str(b.get("orig_title") or "").strip()
                            if ot and re.search(r"[A-Za-z]{2,}", ot) and ot.lower() not in seen_pc:
                                seen_pc.add(ot.lower())
                                br_pc.append(ot)
                    if br_pc:
                        if not steam_appid:
                            for sq in br_pc[:2]:
                                results.extend(_search_steam(client, sq, strict=True, allow_landscape=False))
                        results.extend(_search_launchbox_boxart(client, br_pc[:2], platform_key="Windows", limit=2, batch_mode=False, external_id=external_id))
                        results.extend(_search_thegamesdb_boxart(client, br_pc[:2], platform_key="Windows", limit=2, external_id=external_id))

            elif not steam_portrait_hit:
                # 1. Try Steam storesearch & GOG vertical FIRST using English/Latin aliases before CJK splits
                #    (so "霍格沃茨之遗" with en_name="Hogwarts Legacy" or "崩坏：星穹铁道" -> "Honkai: Star Rail" hits immediately!)
                if not steam_appid:
                    steam_try = list(dict.fromkeys(latin_pc_qs[:2] + ([primary_q] if (has_cjk or not latin_pc_qs) else [])))
                    for sq in steam_try[:3]:
                        results.extend(_search_steam(client, sq, strict=batch_mode))
                        if batch_mode and any(x.get("is_portrait") and x["score"] >= 0.88 for x in results):
                            break

                gog_try = latin_pc_qs[0] if latin_pc_qs else primary_q
                if platform == "GOG" or not _has_strong_portrait(results, 0.88):
                    results.extend(_search_gog(client, gog_try))

                # 2. If still no strong vertical PC cover (incl. pre-2019 Steam games with only 460x215 header.jpg,
                #    Epic exclusives like Fortnite, Ubisoft/GOG/其它 games), query LaunchBox (Windows) + TheGamesDB (PC)!
                if not batch_mode or not _has_strong_portrait(results, 0.85):
                    lb_pc = _search_launchbox_boxart(
                        client,
                        pc_queries,
                        platform_key="Windows",
                        limit=3,
                        batch_mode=batch_mode,
                        external_id=external_id,
                    )
                    results.extend(lb_pc)
                    if not batch_mode or not _has_strong_portrait(results, 0.86):
                        tg_pc = _search_thegamesdb_boxart(
                            client,
                            pc_queries,
                            platform_key="Windows",
                            limit=3,
                            external_id=external_id,
                        )
                        results.extend(tg_pc)

                # 3. Bangumi PC-locked lookup (and Latin bridge for CJK titles lacking en_name -> Steam/LaunchBox/TGDB!)
                if not batch_mode or has_cjk or not _has_strong_portrait(results, 0.84):
                    bgm_pc = _search_bangumi(
                        client,
                        primary_q,
                        platform_key=eff_plat,
                        batch_mode=batch_mode,
                        extra_queries=caller_aliases + variants[1:] + cached_aliases,
                    )
                    results.extend(bgm_pc)
                    if has_cjk and not _has_strong_portrait(results, 0.85):
                        br_pc: list[str] = []
                        seen_pc = {x.lower() for x in pc_queries}
                        for b in bgm_pc:
                            if b.get("platform_matched") and float(b.get("raw_score") or b.get("score") or 0) >= 0.68:
                                ot = str(b.get("orig_title") or "").strip()
                                if ot and re.search(r"[A-Za-z]{2,}", ot) and ot.lower() not in seen_pc:
                                    seen_pc.add(ot.lower())
                                    br_pc.append(ot)
                        if br_pc:
                            if not steam_appid:
                                for sq in br_pc[:2]:
                                    results.extend(_search_steam(client, sq, strict=True, allow_landscape=False))
                            results.extend(_search_launchbox_boxart(client, br_pc[:2], platform_key="Windows", limit=2, batch_mode=batch_mode, external_id=external_id))
                            results.extend(_search_thegamesdb_boxart(client, br_pc[:2], platform_key="Windows", limit=2, external_id=external_id))

    seen_urls: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for item in results:
        u = item.get("url") or ""
        if not u or u in seen_urls:
            continue
        seen_urls.add(u)
        deduped.append(item)

    if is_switch or is_ps or is_xbox:
        deduped.sort(
            key=lambda x: (
                1 if (x.get("is_physical_boxart") and x.get("score", 0.0) >= 0.78) else 0,
                1 if (not x.get("is_landscape") and x.get("score", 0.0) >= 0.72) else 0,
                x.get("score", 0.0),
            ),
            reverse=True,
        )
    elif is_retro:
        deduped.sort(
            key=lambda x: (
                1 if (x.get("is_physical_boxart") and x.get("score", 0.0) >= 0.78) else 0,
                x.get("score", 0.0),
            ),
            reverse=True,
        )
    else:
        # PC platforms: valid vertical portrait covers (score >= 0.72) ALWAYS outrank 460x215 horizontal header.jpg,
        # while exact-match landscape header.jpg still outranks low-score unrelated matches (< 0.72)!
        deduped.sort(
            key=lambda x: (
                1 if (not x.get("is_landscape") and x.get("score", 0.0) >= 0.72) else 0,
                x.get("score", 0.0),
            ),
            reverse=True,
        )
    return deduped[: max(1, int(limit))]


def _save_cover_from_local_file(game_id: int, src_path: Path, as_manual: bool = False) -> dict[str, Any]:
    if not src_path.exists() or not src_path.is_file():
        raise FileNotFoundError(f"本地封面不存在：{src_path}")
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    with Image.open(src_path) as im:
        if im.mode in ("P", "LA", "RGBA"):
            im = im.convert("RGBA").convert("RGB")
        else:
            im = im.convert("RGB")
        im.thumbnail((900, 1200), Image.Resampling.LANCZOS)
        prefix = "manual" if as_manual else "emu"
        fname = f"{prefix}_{game_id}_{secrets.token_hex(3)}.webp"
        im.save(COVERS_DIR / fname, format="WEBP", quality=88)
    patch = {"cover_path": fname, "cover_source": "manual" if as_manual else "local"}
    updated = db.update_game(game_id, patch)
    return {"ok": True, "filename": fname, "game": updated}


_MAX_COVER_DOWNLOAD_BYTES = 25 * 1024 * 1024
_CATALOG_COVER_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return bool(
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def _validate_public_cover_url(url: str, *, has_proxy: bool = False) -> urllib.parse.ParseResult:
    """Reject non-HTTP(S) schemes and loopback/private/link-local targets (SSRF guard)."""
    parsed = urllib.parse.urlparse((url or "").strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("无效的封面图片链接")
    host = parsed.hostname.strip().lower().rstrip(".")
    if host in ("localhost", "ip6-localhost", "ip6-loopback") or host.endswith((".localhost", ".local", ".internal")):
        raise ValueError("出于安全限制，不允许从本机或内网地址下载封面")
    try:
        ip_lit = ipaddress.ip_address(host)
        if _is_disallowed_ip(ip_lit):
            raise ValueError("出于安全限制，不允许从本机或内网 IP 下载封面")
        return parsed
    except ValueError as exc:
        if "不允许" in str(exc):
            raise
    if not has_proxy:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        except OSError:
            infos = []
        for info in infos:
            addr = info[4][0]
            try:
                ip_obj = ipaddress.ip_address(addr.split("%", 1)[0])
                if _is_disallowed_ip(ip_obj):
                    raise ValueError("出于安全限制，目标域名解析到内网或本机地址，已拒绝下载")
            except ValueError as exc:
                if "已拒绝" in str(exc):
                    raise
    return parsed


def _validate_catalog_cover_path(raw_path: str) -> Path:
    """Ensure local catalog-cover paths stay strictly inside configured emulator roots (blocks traversal & UNC)."""
    s = str(raw_path or "").strip()
    if not s or s.startswith(("\\\\", "//")):
        raise ValueError("非法的本地封面路径")
    p = Path(s).resolve()
    if p.suffix.lower() not in _CATALOG_COVER_EXTS or not p.is_file():
        raise ValueError("本地封面文件不存在或格式不受支持")
    from app import emulator_scanner

    roots = emulator_scanner.get_configured_emulator_roots()
    allowed_roots: list[Path] = []
    for r in roots:
        try:
            rp = Path(r).resolve()
            if rp.exists():
                allowed_roots.append(rp)
        except OSError:
            continue
    if not any(p.is_relative_to(ar) for ar in allowed_roots):
        raise ValueError("不允许读取已配置模拟器目录之外的本地文件")
    return p


def _download_cover_image_bytes(
    image_url: str,
    client: httpx.Client | None = None,
) -> bytes:
    """Download raw image bytes for a cover URL (SSRF-safe, 25MB streaming cap, Libretro symlinks & TGDB fallback)."""
    url = str(image_url or "").strip()
    proxy_url = _get_proxy()
    has_proxy = bool(proxy_url)
    _validate_public_cover_url(url, has_proxy=has_proxy)

    raw = b""
    last_err: Exception | None = None
    cur_url = url
    ctx_dl = contextlib.nullcontext(client) if client is not None else _build_client(timeout=16.0)
    with ctx_dl as cli:
        for attempt in range(3):
            try:
                hop_url = cur_url
                status_code = 0
                ct = ""
                body = b""
                for _hop in range(6):
                    parsed_hop = _validate_public_cover_url(hop_url, has_proxy=has_proxy)
                    need_browser_ua = any(
                        host in (parsed_hop.hostname or "") for host in ("launchbox-app.com", "thegamesdb.net", "gametdb.com")
                    )
                    req_hdrs = {"User-Agent": _BROWSER_UA} if need_browser_ua else None
                    with cli.stream("GET", hop_url, headers=req_hdrs, follow_redirects=False) as resp:
                        status_code = resp.status_code
                        if status_code in (301, 302, 303, 307, 308):
                            loc = (resp.headers.get("location") or "").strip()
                            if not loc:
                                break
                            hop_url = urllib.parse.urljoin(hop_url, loc)
                            continue
                        ct = (resp.headers.get("content-type") or "").lower()
                        clen = resp.headers.get("content-length")
                        if clen and clen.isdigit() and int(clen) > _MAX_COVER_DOWNLOAD_BYTES:
                            raise RuntimeError("封面图片体积超过 25MB 上限")
                        if status_code == 200:
                            chunks: list[bytes] = []
                            total_b = 0
                            for ch in resp.iter_bytes(65536):
                                total_b += len(ch)
                                if total_b > _MAX_COVER_DOWNLOAD_BYTES:
                                    raise RuntimeError("封面图片体积超过 25MB 上限")
                                chunks.append(ch)
                            body = b"".join(chunks)
                        break

                if status_code == 200 and body:
                    # Follow GitHub raw Git-symlink pointers used by libretro-thumbnails ONLY on raw.githubusercontent.com
                    parsed_final = urllib.parse.urlparse(hop_url)
                    if (
                        (parsed_final.hostname or "").lower() == "raw.githubusercontent.com"
                        and "text" in ct
                        and len(body) < 320
                    ):
                        target_rel = body.decode("utf-8", errors="ignore").strip().splitlines()[0].strip()
                        rel_parts = [seg for seg in target_rel.replace("\\", "/").split("/") if seg]
                        if (
                            target_rel
                            and not target_rel.startswith(("/", "\\"))
                            and ".." not in rel_parts
                            and "://" not in target_rel
                            and target_rel.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))
                        ):
                            base_dir = hop_url.rsplit("/", 1)[0]
                            cur_url = f"{base_dir}/{urllib.parse.quote('/'.join(rel_parts), safe='/')}"
                            continue
                    raw = body
                    break
                # Fallback from TheGamesDB /medium/ -> /original/ if a newly uploaded boxart lacks medium cache
                if status_code == 404 and "cdn.thegamesdb.net/images/medium/" in hop_url:
                    cur_url = hop_url.replace("/images/medium/", "/images/original/", 1)
                    continue
                last_err = RuntimeError(f"下载封面失败 (HTTP {status_code})")
            except ValueError:
                raise
            except Exception as exc:
                last_err = exc
            if attempt < 2:
                time.sleep(0.4)
    if not raw:
        raise last_err or RuntimeError("下载封面失败")
    return raw


def _is_lowres_local_icon(g: dict[str, Any]) -> bool:
    """Detect tiny auto-scraped launcher icons (e.g. 100x100 Xbox UWP tile, 256x256 GOG .ico) eligible for HD upgrade.

    NEVER returns True for user-uploaded/picked manual covers (`cover_source == 'manual'`) or retro Pegasus boxart (`emu_*`).
    """
    if (g.get("cover_source") or "") == "manual":
        return False
    cp = str(g.get("cover_path") or "").strip()
    if not cp or cp.startswith(("manual_", "shotcov_", "emu_")):
        return False
    p = COVERS_DIR / cp
    if not p.exists() or not p.is_file():
        return True
    try:
        with Image.open(p) as im:
            w, h = im.size
        aspect = w / float(max(1, h))
        is_sq_icon = max(w, h) <= 256 and 0.85 <= aspect <= 1.15
        is_tiny = max(w, h) <= 200
        return is_sq_icon or is_tiny
    except Exception:
        return False


def _portrait_aspect_bounds(platform: str, sub_platform: str) -> tuple[float, float] | None:
    """Return acceptable vertical boxart `(min_w_over_h, max_w_over_h)` or `None` for genuine square-case retro consoles.

    - Square/CD-jewel-case consoles (`PS1`, `DC`, `SS`, `GB / GBC`, `GBA`, `NDS`, `3DS`, `PCE`): `None` (preserve authentic 1:1 / ~1.15 cases!)
    - Switch / NS2 cartridge cases (`105x170mm = 0.62`): `(0.48, 0.82)`
    - PlayStation / Xbox / PC / vertical retro DVD/cartridge cases (PS3/PS4/PS5 Blu-ray inserts up to `0.87`): `(0.48, 0.89)`
    """
    sp = (sub_platform or "").strip()
    pl = (platform or "").strip()
    if sp in _SQUARE_CASE_SUB_PLATFORMS:
        return None
    if _is_switch_platform(pl, sp):
        return (0.48, 0.82)
    if pl in ("PlayStation", "Xbox / XGP", "Xbox 主机", "Steam", "GOG", "Epic Games", "Ubisoft", "EA App", "Battle.net", "WeGame", "Windows", "其它", ""):
        return (0.48, 0.89)
    if sp in ("PS5", "PS4", "PS3", "PS2", "PSP", "PSV", "XSX", "Xbox One", "Xbox 360", "PC XGP", "Xbox / 360", "Wii", "Wii U", "NGC", "MD", "FC", "SFC"):
        return (0.48, 0.89)
    return None


def _save_cover_bytes(
    game_id: int,
    g: dict[str, Any],
    raw: bytes,
    as_manual: bool = False,
    steam_appid: str = "",
) -> dict[str, Any]:
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    saved_w, saved_h = 0, 0
    with Image.open(io.BytesIO(raw)) as im:
        if im.mode in ("P", "LA", "RGBA"):
            im = im.convert("RGBA").convert("RGB")
        else:
            im = im.convert("RGB")
        if im.width < 80 or im.height < 60:
            raise RuntimeError("下载的图片尺寸过小，不是有效游戏封面")
        im.thumbnail((900, 1200), Image.Resampling.LANCZOS)
        saved_w, saved_h = im.size
        prefix = "manual" if as_manual else "online"
        fname = f"{prefix}_{game_id}_{secrets.token_hex(3)}.webp"
        im.save(COVERS_DIR / fname, format="WEBP", quality=90)

    old_online = str(g.get("online_cover_path") or "").strip()
    patch: dict[str, Any] = {}
    if as_manual:
        patch["cover_path"] = fname
        patch["cover_source"] = "manual"
    else:
        patch["online_cover_path"] = fname
        # If the game only had a tiny auto-scraped launcher icon (e.g. 100x100 Xbox UWP / 256x256 GOG .ico),
        # promote the new HD online boxart so the UI doesn't keep shadowing it with the blurry local icon!
        if max(saved_w, saved_h) > 300 and _is_lowres_local_icon(g):
            patch["cover_path"] = ""
            patch["cover_source"] = "online"
    # Never stamp Steam AppID onto console / Xbox / PlayStation / Switch / Epic / GOG / emulator games!
    if steam_appid and not g.get("steam_appid") and (g.get("platform") or "") in ("Steam", "Windows", ""):
        patch["steam_appid"] = str(steam_appid)

    updated = db.update_game(game_id, patch)
    if not as_manual and old_online and old_online != fname and old_online.startswith("online_"):
        try:
            old_p = COVERS_DIR / old_online
            if old_p.exists() and old_p.is_file():
                old_p.unlink()
        except Exception:
            pass
    return {"ok": True, "filename": fname, "game": updated}


def download_and_save_cover(
    game_id: int,
    image_url: str,
    as_manual: bool = False,
    steam_appid: str = "",
    client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Download an online cover URL (or copy a local Pegasus catalog cover) into data/covers/ as WebP."""
    g = db.get_game(game_id)
    if not g:
        raise ValueError("未找到该游戏")
    url = str(image_url or "").strip()

    # Handle local Pegasus catalog cover selected in Cover Picker modal (strict emulator-root containment!)
    if url.startswith("/api/emulators/catalog-cover?"):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        lp = (qs.get("path") or [""])[0]
        safe_p = _validate_catalog_cover_path(lp)
        return _save_cover_from_local_file(game_id, safe_p, as_manual=as_manual)

    raw = _download_cover_image_bytes(url, client=client)
    return _save_cover_bytes(game_id, g, raw, as_manual=as_manual, steam_appid=steam_appid)


def set_cover_from_screenshot(game_id: int, shot_id: int) -> dict[str, Any]:
    """Promote one of the game's screenshots as its explicit manual cover."""
    g = db.get_game(game_id)
    if not g:
        raise ValueError("未找到该游戏")
    sh = db.get_screenshot(shot_id)
    if not sh:
        raise ValueError("未找到该截图")
    src_path = db.resolve_screenshot_path(sh)
    if not src_path.exists():
        raise ValueError("原图文件不存在")

    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    with Image.open(src_path) as im:
        im = im.convert("RGB")
        im.thumbnail((1000, 1000), Image.Resampling.LANCZOS)
        fname = f"shotcov_{game_id}_{secrets.token_hex(3)}.webp"
        im.save(COVERS_DIR / fname, format="WEBP", quality=90)

    updated = db.update_game(game_id, {"cover_path": fname, "cover_source": "manual"})
    return {"ok": True, "filename": fname, "game": updated}


def _save_edition_cover_bytes(game_id: int, edition_id: int, raw: bytes, old_cover: str = "") -> str:
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    with Image.open(io.BytesIO(raw)) as im:
        if im.mode in ("P", "LA", "RGBA"):
            im = im.convert("RGBA").convert("RGB")
        else:
            im = im.convert("RGB")
        if im.width < 80 or im.height < 60:
            raise RuntimeError("下载的图片尺寸过小，不是有效游戏封面")
        im.thumbnail((900, 1200), Image.Resampling.LANCZOS)
        fname = f"ed_{game_id}_{edition_id}_{secrets.token_hex(3)}.webp"
        im.save(COVERS_DIR / fname, format="WEBP", quality=90)
    db.update_game_edition(edition_id, {"cover_path": fname})
    if old_cover and old_cover != fname and old_cover.startswith("ed_"):
        try:
            old_p = COVERS_DIR / old_cover
            if old_p.exists() and old_p.is_file():
                old_p.unlink()
        except Exception:
            pass
    return fname


def fetch_edition_cover(
    g: dict[str, Any],
    ed: dict[str, Any],
    *,
    client: httpx.Client | None = None,
    force: bool = False,
) -> str:
    """Fetch and persist a platform-authentic boxart for a specific merged game edition."""
    ed_id = int(ed.get("id") or 0)
    if not ed_id:
        return ""
    cur_cov = str(ed.get("cover_path") or "").strip()
    if cur_cov and not force and (COVERS_DIR / cur_cov).is_file():
        return cur_cov
    ed_plat = str(ed.get("platform") or g.get("platform") or "").strip()
    ed_sub = str(ed.get("sub_platform") or "").strip()
    if not ed_plat:
        return ""
    own_cli = client is None
    cli = client or _build_client(timeout=10.0)
    try:
        aliases: list[str] = []
        en = str(g.get("en_name") or "").strip()
        if en:
            aliases.append(en)
        raw_al = g.get("aliases")
        if isinstance(raw_al, list):
            for x in raw_al[:4]:
                sx = str(x or "").strip()
                if sx and len(sx) >= 3 and sx not in aliases:
                    aliases.append(sx)
        cands = search_online_covers(
            query=str(g.get("name") or ""),
            steam_appid=str(g.get("steam_appid") or "") if ed_plat in ("Steam", "Windows", "") else "",
            platform=ed_plat,
            sub_platform=ed_sub,
            editions=[ed],
            limit=6,
            batch_mode=True,
            client=cli,
            extra_aliases=aliases,
        )
        min_score = 0.72
        valid = [c for c in cands if c.get("score", 0) >= min_score and not c.get("legacy_boxart")]
        bounds = _portrait_aspect_bounds(ed_plat, ed_sub)
        fb_raw: bytes | None = None
        for cand in valid[:6]:
            try:
                if cand.get("local_path"):
                    raw = Path(cand["local_path"]).read_bytes()
                else:
                    raw = _download_cover_image_bytes(cand["url"], client=cli)
                with Image.open(io.BytesIO(raw)) as im_chk:
                    w_chk, h_chk = im_chk.size
                if w_chk < 80 or h_chk < 60 or (w_chk <= 240 and h_chk <= 120):
                    continue
                aspect = w_chk / float(h_chk)
                if bounds is None or (bounds[0] <= aspect <= bounds[1] and max(w_chk, h_chk) >= 320):
                    return _save_edition_cover_bytes(int(g["id"]), ed_id, raw, old_cover=cur_cov)
                if fb_raw is None:
                    fb_raw = raw
            except Exception:
                continue
        if fb_raw is not None:
            return _save_edition_cover_bytes(int(g["id"]), ed_id, fb_raw, old_cover=cur_cov)
        return ""
    finally:
        if own_cli:
            cli.close()


def batch_fetch_missing_covers(
    overwrite_online: bool = False,
    progress_cb: Callable[[int, str], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
    max_workers: int = 8,
    game_ids: list[int] | None = None,
) -> dict[str, Any]:
    """8-way concurrent authentic cover fetcher with persistent per-thread HTTP clients & instant cancellation."""
    settings = db.get_all_settings()
    hide_demos = bool(settings.get("hide_demo_games", True))
    games = db.list_games()
    wanted_ids = {int(x) for x in game_ids} if game_ids else None
    targets: list[dict[str, Any]] = []
    for g in games:
        if wanted_ids is not None and int(g["id"]) not in wanted_ids:
            continue
        is_manual = (g.get("cover_source") or "") == "manual" and bool(g.get("cover_path"))
        lowres_local = _is_lowres_local_icon(g)
        csrc = g.get("cover_source") or ""
        # Respect explicit manual covers ALWAYS; respect genuine local boxart (`cover_source == "local"`) unless low-res;
        # Legacy auto-downloaded covers with empty `cover_source == ""` MUST be refreshable when `overwrite_online=True`!
        has_good_local = bool(g.get("cover_path")) and (
            csrc in ("local", "manual") or (csrc == "" and not overwrite_online)
        ) and not lowres_local
        has_online = bool(g.get("online_cover_path"))
        if is_manual or has_good_local:
            continue
        if has_online and not overwrite_online and not lowres_local:
            continue
        # When refreshing covers in bulk (overwrite_online=True), skip pure Steam games whose latest played
        # platform is still Steam, have no uncovered secondary editions, and ALREADY have a crisp vertical cover.
        eff_p0, _eff_s0 = resolve_latest_played_platform(g)
        has_uncovered_ed = any(
            (e.get("platform") or "") not in ("", eff_p0) and not str(e.get("cover_path") or "").strip()
            for e in (g.get("editions") or [])
        )
        if (
            has_online
            and overwrite_online
            and not wanted_ids
            and not lowres_local
            and not has_uncovered_ed
            and eff_p0 == "Steam"
            and g.get("platform") == "Steam"
            and str(g.get("steam_appid") or "").isdigit()
        ):
            p_old = COVERS_DIR / str(g.get("online_cover_path") or "")
            if p_old.exists() and p_old.stat().st_size > 2048:
                try:
                    with Image.open(p_old) as im_old:
                        ow, oh = im_old.size
                    if max(ow, oh) >= 300 and (ow / float(max(1, oh))) <= 0.89:
                        continue
                except Exception:
                    pass
        nm = (g.get("name") or "").strip()
        has_sw_tid_g = bool(_is_switch_platform(str(g.get("platform") or ""), str(g.get("sub_platform") or "")) and _extract_switch_title_id(str(g.get("external_id") or "")))
        if not nm or nm.startswith("Steam App ") or nm in ("历史截图集", "录像游玩记录") or (_is_ambiguous_title(nm) and not has_sw_tid_g):
            continue
        if hide_demos and not wanted_ids and is_demo_or_trial_game(nm):
            continue
        targets.append(g)

    # Prioritize played & recently active games first so top of library lights up with covers immediately
    targets.sort(
        key=lambda g: (
            -(int(g.get("total_seconds") or 0) + int(g.get("session_count") or 0) * 600),
            -(int(g.get("screenshot_count") or 0)),
            str(g.get("last_played_at") or ""),
        )
    )

    total = len(targets)
    if total == 0:
        if progress_cb:
            progress_cb(100, "所有游戏均已有现成封面或网络封面，无需补充")
        return {
            "ok": True,
            "total": 0,
            "fetched": 0,
            "skipped": 0,
            "summary_text": "所有游戏均已有封面，无需补全",
        }

    # Pre-warm shared local caches once before fanning out threads
    _load_pegasus_index()
    _load_retro_alias_cache()

    workers = max(1, min(int(max_workers or 12), total, 16))
    tl_state = threading.local()
    clients_lock = threading.Lock()
    all_clients: list[httpx.Client] = []

    def _thread_client() -> httpx.Client:
        cli = getattr(tl_state, "client", None)
        if cli is None:
            cli = _build_client(timeout=10.0)
            tl_state.client = cli
            with clients_lock:
                all_clients.append(cli)
        return cli

    fetched = 0
    failed = 0
    local_hits = 0
    done_cnt = 0
    unmatched_for_ai: list[dict[str, Any]] = []
    stat_lock = threading.Lock()

    if progress_cb:
        progress_cb(1, f"启动 {workers} 路并发补全 {total} 款游戏封面...")

    def _game_aliases_list(g: dict[str, Any]) -> list[str]:
        out_al: list[str] = []
        en = str(g.get("en_name") or "").strip()
        if en and len(en) >= 2:
            out_al.append(en)
        raw_al = g.get("aliases")
        if isinstance(raw_al, str) and raw_al.strip():
            try:
                raw_al = json.loads(raw_al)
            except Exception:
                raw_al = [x.strip() for x in re.split(r"[,，|;/]+", raw_al) if x.strip()]
        if isinstance(raw_al, list):
            for x in raw_al[:4]:
                sx = str(x or "").strip()
                if sx and len(sx) >= 3 and sx not in out_al:
                    out_al.append(sx)
        return out_al

    def _download_best_candidate(
        cli: httpx.Client,
        g: dict[str, Any],
        valid_cands: list[dict[str, Any]],
        eff_plat_t: str,
        eff_sub_t: str,
    ) -> tuple[bool, bool]:
        """Download and save the highest-quality valid candidate respecting platform portrait/square case geometry."""
        bounds = _portrait_aspect_bounds(eff_plat_t, eff_sub_t)
        fallback_pick: tuple[int, int, bytes, str] | None = None  # (rank, max_dim, raw_bytes, steam_appid)
        for cand in valid_cands[:6]:
            if cancel_check and cancel_check():
                return False, False
            try:
                if cand.get("local_path"):
                    if cancel_check and cancel_check():
                        return False, False
                    _save_cover_from_local_file(g["id"], Path(cand["local_path"]), as_manual=False)
                    return True, True
                raw = _download_cover_image_bytes(cand["url"], client=cli)
                with Image.open(io.BytesIO(raw)) as im_chk:
                    w_chk, h_chk = im_chk.size
                if w_chk < 80 or h_chk < 60:
                    continue
                # Hard-reject tiny blurry store strips like Steam 231x87 capsules
                if w_chk <= 240 and h_chk <= 120:
                    continue
                aspect = w_chk / float(h_chk)
                max_dim = max(w_chk, h_chk)
                if bounds is None or (bounds[0] <= aspect <= bounds[1]):
                    if bounds is None or max_dim >= 350:
                        if cancel_check and cancel_check():
                            return False, False
                        _save_cover_bytes(g["id"], g, raw, as_manual=False, steam_appid=cand.get("steam_appid") or "")
                        return True, False
                    # Low-res portrait (<350px): keep as high-priority fallback (rank 4) while checking if an HD portrait follows
                    if fallback_pick is None or (4, max_dim) > (fallback_pick[0], fallback_pick[1]):
                        fallback_pick = (4, max_dim, raw, cand.get("steam_appid") or "")
                    continue
                # Non-portrait fallback (prefer crisp 1:1 square >=300px over wide landscape banner)
                if aspect <= 1.15:
                    fb_rank = 3 if max_dim >= 300 else 2
                else:
                    fb_rank = 2 if max_dim >= 400 else 1
                if fallback_pick is None or (fb_rank, max_dim) > (fallback_pick[0], fallback_pick[1]):
                    fallback_pick = (fb_rank, max_dim, raw, cand.get("steam_appid") or "")
            except Exception:
                continue
        if fallback_pick is not None:
            if cancel_check and cancel_check():
                return False, False
            _save_cover_bytes(g["id"], g, fallback_pick[2], as_manual=False, steam_appid=fallback_pick[3])
            return True, False
        return False, False

    def _work_pass1(g: dict[str, Any]) -> tuple[str, dict[str, Any], bool]:
        if cancel_check and cancel_check():
            return "cancelled", g, False
        cli = _thread_client()
        try:
            eff_plat_t, eff_sub_t = resolve_latest_played_platform(g)
            scoped_ext_id = str(g.get("external_id") or "") if eff_plat_t == (g.get("platform") or "") else ""
            cands = search_online_covers(
                query=g["name"],
                steam_appid=str(g.get("steam_appid") or "") if eff_plat_t in ("Steam", "Windows", "") else "",
                platform=eff_plat_t,
                sub_platform=eff_sub_t,
                editions=g.get("editions") or [],
                limit=6,
                batch_mode=True,
                client=cli,
                extra_aliases=_game_aliases_list(g),
                external_id=scoped_ext_id,
            )
            min_score = 0.74 if (_is_switch_platform(eff_plat_t, eff_sub_t) or eff_plat_t in ("模拟器", "PlayStation", "Xbox / XGP", "Xbox 主机") or eff_sub_t) else 0.72
            valid_cands = [c for c in cands if c.get("score", 0) >= min_score and not c.get("legacy_boxart")]
            if not valid_cands:
                if not _is_ambiguous_title(g["name"]):
                    return "unmatched", g, False
                return "failed", g, False

            if cancel_check and cancel_check():
                return "cancelled", g, False

            ok_dl, was_loc = _download_best_candidate(cli, g, valid_cands, eff_plat_t, eff_sub_t)
            if ok_dl:
                # For merged multi-platform games, also fetch platform-authentic covers for secondary editions
                # on different platforms so filtering by Xbox/Ubisoft/EA never displays a PS4/PS5/Switch boxart!
                eds = g.get("editions") or []
                if len(eds) > 1 and not (cancel_check and cancel_check()):
                    for ed in eds:
                        if cancel_check and cancel_check():
                            break
                        ep = str(ed.get("platform") or "").strip()
                        esub = str(ed.get("sub_platform") or "").strip()
                        if not ep or (ep == eff_plat_t and esub == eff_sub_t):
                            continue
                        if str(ed.get("cover_path") or "").strip() and not overwrite_online:
                            continue
                        try:
                            fetch_edition_cover(g, ed, client=cli, force=overwrite_online)
                        except Exception:
                            pass
                return "fetched", g, was_loc
            return "failed", g, False
        except Exception:
            return "failed", g, False

    cancelled_early = False
    try:
        pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="gc-cover")
        futs = [pool.submit(_work_pass1, g) for g in targets]
        p1_aborted = False
        try:
            for fut in as_completed(futs):
                if cancel_check and cancel_check():
                    p1_aborted = True
                    cancelled_early = True
                    for f in futs:
                        f.cancel()
                    raise RuntimeError("封面补全已撤销")
                outcome, g, was_local = fut.result()
                with stat_lock:
                    done_cnt += 1
                    if outcome == "fetched":
                        fetched += 1
                        if was_local:
                            local_hits += 1
                    elif outcome == "unmatched":
                        unmatched_for_ai.append(g)
                    elif outcome == "failed":
                        failed += 1
                    cur_done = done_cnt
                    cur_fetched = fetched
                pct = max(1, int(cur_done * 85 / max(1, total)))
                if progress_cb:
                    progress_cb(
                        pct,
                        f"[{cur_done}/{total} · 成功 {cur_fetched}] {workers}路并发：《{g['name'][:22]}》",
                    )
        except BaseException:
            p1_aborted = True
            cancelled_early = True
            for f in futs:
                f.cancel()
            raise
        finally:
            pool.shutdown(wait=not p1_aborted, cancel_futures=p1_aborted)

        # Pass 2: Batched AI + Search alias resolution (with PS1/PS2 ISO disc serial peek!), also concurrent!
        if unmatched_for_ai and not (cancel_check and cancel_check()):
            if progress_cb:
                progress_cb(87, f"正在解析 {len(unmatched_for_ai)} 款剩余游戏的官方原名并并发补全...")
            ai_req_items = []
            for g in unmatched_for_ai:
                eff_p2, eff_sub2 = resolve_latest_played_platform(g)
                ser = _extract_disc_serial(g.get("editions") or [])
                ai_req_items.append(
                    {
                        "platform": eff_p2,
                        "sub_platform": eff_sub2,
                        "name": g["name"],
                        "serial": ser,
                    }
                )
            ai_aliases = _resolve_retro_english_aliases_ai(ai_req_items)

            pass2_jobs: list[tuple[dict[str, Any], str, str]] = []
            for g in unmatched_for_ai:
                plat, sub_p = resolve_latest_played_platform(g)
                pk = sub_p or plat
                rec = ai_aliases.get((pk, g["name"])) or {}
                en_name = str(rec.get("en") or "").strip()
                cn_name = str(rec.get("cn") or "").strip()
                if not en_name and not cn_name:
                    failed += 1
                else:
                    pass2_jobs.append((g, en_name, cn_name))

            def _work_pass2(job: tuple[dict[str, Any], str, str]) -> tuple[bool, dict[str, Any], str]:
                g, en_name, cn_name = job
                if cancel_check and cancel_check():
                    return False, g, en_name or cn_name
                cli = _thread_client()
                plat, sub_p = resolve_latest_played_platform(g)
                try:
                    cands_pool: list[dict[str, Any]] = []
                    if _is_switch_platform(plat, sub_p):
                        for q_alt in [x for x in (en_name, cn_name) if x]:
                            cands2 = search_online_covers(
                                query=q_alt,
                                platform="Switch / NS2",
                                sub_platform=sub_p,
                                limit=5,
                                batch_mode=True,
                                client=cli,
                                external_id=str(g.get("external_id") or ""),
                            )
                            cands_pool = [c for c in cands2 if c.get("score", 0) >= 0.74 and not c.get("legacy_boxart")]
                            if cands_pool:
                                break
                    elif plat in ("模拟器", "掌机实机"):
                        if en_name:
                            lib_hits = _search_libretro(cli, "", sub_platform=sub_p, extra_titles=[en_name], limit=2)
                            cands_pool = [c for c in lib_hits if c.get("score", 0) >= 0.78]
                            if not cands_pool and sub_p:
                                lb_hits = _search_launchbox_boxart(
                                    cli,
                                    [en_name],
                                    platform_key=sub_p,
                                    limit=2,
                                    batch_mode=True,
                                    external_id=str(g.get("external_id") or ""),
                                )
                                cands_pool = [c for c in lb_hits if c.get("score", 0) >= 0.76]
                            if not cands_pool and sub_p:
                                tg_hits = _search_thegamesdb_boxart(
                                    cli,
                                    [en_name],
                                    platform_key=sub_p,
                                    limit=2,
                                    external_id=str(g.get("external_id") or ""),
                                )
                                cands_pool = [c for c in tg_hits if c.get("score", 0) >= 0.76]
                        if not cands_pool:
                            for q_alt in [x for x in (cn_name, en_name) if x]:
                                bgm_hits = _search_bangumi(cli, q_alt, sub_platform=sub_p, batch_mode=True)
                                cands_pool = [c for c in bgm_hits if c.get("score", 0) >= 0.74 and not c.get("legacy_boxart")]
                                if cands_pool:
                                    break
                    else:
                        for q_alt in [x for x in (en_name, cn_name) if x]:
                            cands2 = search_online_covers(
                                query=q_alt,
                                platform=plat,
                                sub_platform=sub_p,
                                limit=5,
                                batch_mode=True,
                                client=cli,
                                external_id=str(g.get("external_id") or ""),
                            )
                            cands_pool = [c for c in cands2 if c.get("score", 0) >= 0.74 and not c.get("legacy_boxart")]
                            if cands_pool:
                                break
                    if cands_pool:
                        ok_dl, _ = _download_best_candidate(cli, g, cands_pool, plat, sub_p)
                        if ok_dl:
                            return True, g, en_name or cn_name
                except Exception:
                    pass
                return False, g, en_name or cn_name

            if pass2_jobs:
                pool2 = ThreadPoolExecutor(max_workers=min(workers, len(pass2_jobs)), thread_name_prefix="gc-cover-p2")
                futs2 = [pool2.submit(_work_pass2, jb) for jb in pass2_jobs]
                p2_done = 0
                p2_aborted = False
                try:
                    for fut2 in as_completed(futs2):
                        if cancel_check and cancel_check():
                            p2_aborted = True
                            cancelled_early = True
                            for f in futs2:
                                f.cancel()
                            raise RuntimeError("封面补全已撤销")
                        ok2, g2, lbl2 = fut2.result()
                        p2_done += 1
                        if ok2:
                            fetched += 1
                        else:
                            failed += 1
                        if progress_cb:
                            pct2 = 88 + int(p2_done * 11 / max(1, len(pass2_jobs)))
                            progress_cb(pct2, f"[原名补全 {p2_done}/{len(pass2_jobs)}] 《{g2['name'][:16]}》→ {lbl2[:22]}")
                except BaseException:
                    p2_aborted = True
                    cancelled_early = True
                    for f in futs2:
                        f.cancel()
                    raise
                finally:
                    pool2.shutdown(wait=not p2_aborted, cancel_futures=p2_aborted)
    finally:
        flush_disk_caches(force=True)
        with clients_lock:
            for c in all_clients:
                try:
                    c.close()
                except Exception:
                    pass

    extra = f"（含 {local_hits} 款本地原版盒绘）" if local_hits else ""
    summary = f"封面补全完成：成功匹配 {fetched}/{total} 款{extra}，宁缺毋滥跳过 {failed} 款"
    if progress_cb:
        progress_cb(100, summary)
    return {
        "ok": True,
        "total": total,
        "fetched": fetched,
        "local_hits": local_hits,
        "failed": failed,
        "summary_text": summary,
    }
