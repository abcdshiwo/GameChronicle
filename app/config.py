"""Configuration & paths for GameChronicle (stored locally under BASE_DIR/data)."""
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
SCREENSHOTS_DIR = DATA_DIR / "screenshots"
COVERS_DIR = DATA_DIR / "covers"
THUMBS_DIR = DATA_DIR / "thumbs"
EXPORTS_DIR = DATA_DIR / "exports"
MODELS_DIR = DATA_DIR / "models"
WEB_DIR = BASE_DIR / "web"
DB_PATH = DATA_DIR / "chronicle.db"

for _d in (DATA_DIR, SCREENSHOTS_DIR, COVERS_DIR, THUMBS_DIR, EXPORTS_DIR, MODELS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

HOST = "127.0.0.1"
PORT = 18765

DEFAULT_SETTINGS = {
    # Profile for Replay Strip
    "user_nickname": "玩家",
    "user_avatar": "",
    # Capture defaults
    "default_capture_interval": 20,          # seconds (user requested 20s default!)
    "dedup_threshold": 6,                    # dHash hamming distance <= 6 considered duplicate (0-64)
    "capture_max_width": 1280,               # resize auto-captures to max width 1280px
    "capture_webp_quality": 78,
    "keep_highlight_lossless": False,        # True=PNG for manual highlights, False=high-quality WebP(92)
    "auto_capture_enabled": True,
    "tracking_mode": "auto",                 # "auto" (automatic detection) | "manual" (manual start/stop fallback)
    "auto_summarize_on_exit": True,
    "hide_demo_games": True,                 # hide Demo / Trial / Beta / 体验版 / 试玩版 across all languages by default
    "min_session_seconds": 60,               # ignore accidental <60s launches
    "idle_pause_seconds": 300,               # pause auto-capture if game not foreground for 5 min
    "highlight_hotkey": "Ctrl+Alt+S",        # Win32 RegisterHotKey
    "anti_cheat_safe_mode": True,            # never send PrintWindow to kernel anti-cheat games (pure passive desktop grab)
    "perf_monitor_enabled": True,            # zero-injection intermittent GPU/VRAM/Temp/CPU + ETW FPS telemetry
    "perf_fps_enabled": True,                # use official signed PresentMon ETW for intermittent FPS/1% Low when permitted
    "perf_sample_interval": 10,              # hardware telemetry interval (seconds)
    "cover_priority": ["local", "online", "screenshot"],  # ordered fallback priority: local > online > screenshot
    "steam_screenshots_dir": "",             # auto-detected if empty
    # Custom storage paths (empty = use default <BASE_DIR>\data\...)
    "custom_screenshots_dir": "",
    "custom_exports_dir": "",
    # AI Settings (Triple-tier: Vision summarizer + Flagship essay writer + Rinne real-time chat)
    "ai_provider_type": "gemini",            # "gemini" or "openai"
    "ai_api_key": "",
    "ai_base_url": "https://generativelanguage.googleapis.com",
    "ai_proxy": "",                          # e.g. http://127.0.0.1:7890
    "ai_vision_model": "gemini-4-hydrogen",
    "ai_vision_thinking_level": "MEDIUM",    # "" (model default) / MINIMAL / LOW / MEDIUM / HIGH / XHIGH
    "ai_writer_provider_type": "",           # empty = inherit ai_provider_type
    "ai_writer_api_key": "",                 # empty = inherit ai_api_key
    "ai_writer_base_url": "",                # empty = inherit ai_base_url
    "ai_writer_model": "gemini-4-neon",
    "ai_writer_thinking_level": "HIGH",      # "" (model default) / MINIMAL / LOW / MEDIUM / HIGH / XHIGH
    "ai_chat_provider_type": "",             # empty = inherit ai_provider_type
    "ai_chat_api_key": "",                   # empty = inherit ai_api_key
    "ai_chat_base_url": "",                  # empty = inherit ai_base_url
    "ai_chat_model": "",                     # empty = inherit ai_vision_model (or selected chat provider default)
    "ai_chat_thinking_level": "LOW",         # "" (model default) / MINIMAL / LOW / MEDIUM / HIGH / XHIGH
    "ai_web_search_enabled": True,           # enable universal live web search across all AI providers & tiers
    "ai_batch_web_search": False,            # cost-saving mode: keep bulk organize/batch ratings off paid web search by default
    "ai_chat_web_search": True,              # quick toggle for live web search in Rinne real-time chat
    "ai_pack_2x2_grid": True,                # pack 4 process frames into 1 2x2 grid image (4x cheaper, sends ALL frames!)
    "ai_max_grid_images": 40,                # up to 40 grids = 160 process frames + all highlights!
    "ai_send_all_frames": True,              # try to include all deduped frames up to max_grid_images*4
    "ai_max_raw_images": 40,                 # when 2x2 grid is OFF, max raw images per call
    "ai_timeout_seconds": 180,
    # Multi-platform Calibration Credentials (all stored locally in SQLite)
    "sync_steam_api_key": "",
    "sync_steam_id": "",
    "sync_psn_npsso": "",
    "sync_xbox_api_key": "",
    "sync_xbox_refresh_token": "",
    "sync_xbox_gamertag": "",
    "sync_epic_refresh_token": "",
    "sync_epic_account_id": "",
    "sync_epic_display_name": "",
    "sync_exophase_username": "",
    "sync_nintendo_session_token": "",
    "sync_nintendo_nickname": "",
    "sync_nintendo_locale": "zh-HK",
    # Emulator & ROM Library Directories
    "emulator_scan_roots": [],
    "emulator_install_dir": "",
    # Custom drag-and-drop card layouts (dashboard & recap)
    "custom_layouts": {},
    # AI Multi-Platform Merge Exclusions (pairs judged as Remake/Different so live auto-grouping keeps them separate)
    "ai_merge_exclusions": [],
    # UI Theme & Custom Anime Wallpaper
    "ui_theme": "aizome-ukiyoe",
    "ui_theme_custom": {
        "mode": "dark",
        "accent": "#dfb867",
        "cyan": "#7cb3e8",
        "bg": "#0a1224",
        "card_alpha": 0.84,
    },
    "ui_theme_bg_image": "",
    "ui_theme_bg_opacity": 0.28,
    "ui_theme_bg_blur": 4,
    # Anime FX, Micro-Interactions, Mascot & Collector Showcase (all toggleable)
    "fx_preset": "light",           # "off" | "light" | "full"
    "fx_particles": True,           # Theme-reactive ambient canvas particles
    "fx_particle_density": "medium",  # "low" | "medium" | "high"
    "fx_card_holo": True,           # 3D tilt + SSR/SR holographic shimmer cards
    "fx_click_sparkle": True,       # Anime click sparkle / petal burst
    "fx_confetti": True,            # Achievement unlock banner + confetti burst
    "fx_countup": True,             # Smooth KPI count-up & entrance animations
    "fx_sound": False,              # Gentle WebAudio UI sound pack (off by default)
    "fx_sound_pack": "switch",      # "switch" | "console" | "anime" | "retro"
    # Rinne (Hidden Winter-Window Companion) Voice, Unlock & Silent Grounded AI Mode
    "rinne_unlocked": False,        # Persisted once hard secret trial is completed
    "rinne_enabled": True,          # Toggleable in Settings once unlocked
    "rinne_voice_enabled": True,
    "rinne_voice_lang": "zh",       # "zh" | "ja"
    "rinne_voice_preset": "rinne_cool_muse_clone",  # Locked-timbre local static voice pack (zero API key needed)
    "rinne_local_model_tier": "auto",               # "auto" | "1.7B" | "0.6B" (hardware-adaptive Qwen3-TTS tier)
    "rinne_voice_mode": "async_only",               # "realtime" (Dual-CUDAGraph live speech + async) | "async_only" (pre-baked only)
    "rinne_idle_bake_enabled": True,                # Quiet idle baking on >= 4 GB NVIDIA GPU
    "rinne_ai_mode": False,         # Optional silent low-frequency grounded AI dialogue
    "rinne_use_voicevox": False,
    "rinne_voicevox_speaker": 23,
    "hall_of_fame_ids": [],         # Up to 9 game IDs for 3x3 Hall of Fame grid
    "guild_title": "",              # User-selected Adventurer Guild Card badge title
    "guild_ai_titles": [],          # AI-generated exclusive titles (strictly deduped vs 200 built-ins)
    "guild_custom_titles": [],      # User custom manual titles
    "gc_unlocked_achievements": {}, # {achievement_id: unlocked_iso}
    "gc_ach_initialized": False,    # Prevents initial popup flood on historical achievements
    "gc_interaction_stats": {},     # {gacha_pulls, gacha_ssr, exports, mascot_pokes, theme_switches, ai_title_gens}
    "lol_live_data_enabled": True,
    "igdb_client_id": "",
    "igdb_client_secret": "",
    "opencritic_rapidapi_key": "",
    # Open-source Auto-Update (GitHub Releases + Git Fast-Forward)
    "update_auto_check": True,
    "update_repo": "ZeldaBreath/GameChronicle",
    "update_channel": "release",    # Strictly official GitHub Releases only
}

GENRE_PRESETS = [
    "角色扮演",
    "动作冒险",
    "开放世界",
    "MOBA / 电竞",
    "模拟经营",
    "策略战棋",
    "复古掌机",
    "竞速体育",
    "刷宝射击",
    "格斗竞技",
    "肉鸽卡牌",
    "独立解谜",
]

ESPORTS_DEFAULT_INTERVAL = 10  # seconds for fast-paced esports / MOBA / competitive games

ESPORTS_NAME_KEYWORDS = (
    "league of legends",
    "英雄联盟",
    "valorant",
    "无畏契约",
    "counter-strike",
    "cs2",
    "cs:go",
    "csgo",
    "dota 2",
    "dota2",
    "apex legends",
    "overwatch",
    "守望先锋",
    "pubg",
    "绝地求生",
    "naraka",
    "永劫无间",
    "rainbow six",
    "彩虹六号",
    "street fighter",
    "街头霸王",
    "tekken",
    "铁拳",
    "king of fighters",
    "拳皇",
    "guilty gear",
    "罪恶装备",
    "rocket league",
    "火箭联盟",
    "fortnite",
    "堡垒之夜",
    "marvel rivals",
    "漫威争锋",
    "deadlock",
    "starcraft",
    "星际争霸",
    "teamfight tactics",
    "云顶之弈",
    "call of duty",
    "使命召唤",
    "delta force",
    "三角洲行动",
)

ESPORTS_EXACT_NAMES = {"lol", "cs2", "csgo", "dota", "dota2", "pubg", "ow", "ow2", "tft"}

ESPORTS_PROCESS_NAMES = {
    "league of legends.exe",
    "leagueclientux.exe",
    "valorant-win64-shipping.exe",
    "cs2.exe",
    "csgo.exe",
    "dota2.exe",
    "r5apex.exe",
    "r5apex_dx12.exe",
    "overwatch.exe",
    "tslgame.exe",
    "tslgame_zk.exe",
    "narakabladepoint.exe",
    "rainbowsix.exe",
    "rainbowsix_vulkan.exe",
    "streetfighter6.exe",
    "polaris-win64-shipping.exe",
    "rocketleague.exe",
    "fortniteclient-win64-shipping.exe",
}

ESPORTS_GENRES = {"moba / 电竞", "moba", "电竞", "竞技", "格斗竞技", "格斗"}


def is_esports_game(
    name: str = "",
    process_names: list[str] | None = None,
    genres: list[str] | None = None,
) -> bool:
    """Detect fast-paced esports / MOBA / competitive games that benefit from 10s capture."""
    nl = (name or "").strip().lower()
    if nl in ESPORTS_EXACT_NAMES:
        return True
    if any(kw in nl for kw in ESPORTS_NAME_KEYWORDS):
        return True
    for p in (process_names or []):
        if str(p).strip().lower() in ESPORTS_PROCESS_NAMES:
            return True
    for g in (genres or []):
        if str(g).strip().lower() in ESPORTS_GENRES:
            return True
    return False


def recommended_capture_interval(
    name: str = "",
    process_names: list[str] | None = None,
    genres: list[str] | None = None,
) -> int | None:
    """Return 10s for esports games, or None to inherit the global default (20s)."""
    if is_esports_game(name=name, process_names=process_names, genres=genres):
        return ESPORTS_DEFAULT_INTERVAL
    return None


def is_lol_game(name: str = "", process_names: list[str] | None = None) -> bool:
    """Detect League of Legends (incl. TFT, which runs in the same game client)."""
    nl = (name or "").strip().lower()
    if nl in ("lol", "tft") or "league of legends" in nl or "英雄联盟" in nl or "云顶之弈" in nl or "teamfight tactics" in nl:
        return True
    return any(str(p).strip().lower() in ("league of legends.exe", "leagueclientux.exe") for p in (process_names or []))


ANTICHEAT_GAME_KEYWORDS = (
    *ESPORTS_NAME_KEYWORDS,
    "elden ring",
    "艾尔登法环",
    "dead by daylight",
    "黎明杀机",
    "escape from tarkov",
    "逃离塔科夫",
    "battlefield",
    "战地",
    "ea sports fc",
    "fifa",
    "genshin",
    "原神",
    "honkai",
    "崩坏",
    "wuthering waves",
    "鸣潮",
    "lost ark",
    "destiny 2",
    "命运2",
    "helldivers",
    "绝地潜兵",
    "rust",
    "dayz",
    "the finals",
)


def is_anticheat_protected_game(
    name: str = "",
    process_names: list[str] | None = None,
    genres: list[str] | None = None,
) -> bool:
    """Identify games commonly protected by kernel anti-cheats (Vanguard/ACE/EAC/BattlEye/VAC)."""
    if is_esports_game(name=name, process_names=process_names, genres=genres):
        return True
    nl = (name or "").strip().lower()
    if any(kw in nl for kw in ANTICHEAT_GAME_KEYWORDS):
        return True
    for p in (process_names or []):
        pl = str(p).strip().lower()
        stem = re.sub(r"\.exe$", "", pl)
        tokens = set(re.split(r"[^a-z0-9]+", stem))
        if (
            any(tag in pl for tag in ("battleye", "vanguard", "anticheat", "easyanticheat", "protected"))
            or bool(tokens & {"eac", "ace", "be", "sguard", "sguard64"})
        ):
            return True
    return False


# Non-game launchers, storefronts, capture apps & system utilities that should never be auto-added as games
NON_GAME_STEAM_APPIDS = {
    "228980",   # Steamworks Common Redistributables
    "250820",   # SteamVR
    "431960",   # Wallpaper Engine
    "993090",   # Lossless Scaling
    "223850",   # 3DMark
    "400040",   # ShareX
    "1118310",  # RetroArch (emulator software, not a game)
    "1070560",  # Steam Linux Runtime
    "1391110",
    "1493710",  # Proton Experimental
    "1628350",
    "1826330",
    "2348590",
    "2805730",
}

_NON_GAME_EXACT = {
    "steam",
    "steam 大屏幕模式",
    "steam big picture",
    "steam big picture mode",
    "steamvr",
    "xbox",
    "xbox app",
    "game bar",
    "pc xbox / game bar 捕获",
    "epic games",
    "epic games launcher",
    "gog galaxy",
    "ubisoft connect",
    "uplay",
    "ea app",
    "origin",
    "battle.net",
    "riot client",
    "wegame",
    "hoyoplay",
    "hoyoverse play",
    "米哈游启动器",
    "rockstar games launcher",
    "playnite",
    "wallpaper engine",
    "lossless scaling",
    "3dmark",
    "obs",
    "obs studio",
    "nvidia app",
    "geforce experience",
    "discord",
    "全能模拟器",
    "小鸡模拟器",
    "雷电模拟器",
    "mumu模拟器",
    "网易mumu",
    "蓝叠模拟器",
    "夜神模拟器",
    "逍遥模拟器",
    "腾讯手游助手",
    "bluestacks",
    "ldplayer",
    "noxplayer",
    "memu",
    "天马g",
    "天马模拟器",
    "pegasus",
    "pegasus frontend",
    "launchbox",
    "bigbox",
    "emulationstation",
    "retroarch",
    "pcsx2",
    "duckstation",
    "epsxe",
    "dolphin",
    "dolphin emulator",
    "rpcs3",
    "cemu",
    "citra",
    "lime3ds",
    "azahar",
    "flycast",
    "redream",
    "xenia",
    "xenia canary",
    "xemu",
    "project64",
    "ares",
    "simple64",
    "medsat",
    "bizhawk",
    "emuhawk",
    "sameboy",
    "bgb",
    "mgba",
    "visualboyadvance",
    "snes9x",
    "bsnes",
    "fceux",
    "mesen",
    "desmume",
    "melonds",
    "ppsspp",
    "vita3k",
    "yuzu",
    "suyu",
    "ryujinx",
    "citron",
    "eden",
    "shadps4",
    "mame",
    "hbmame",
    "fbneo",
    "finalburn neo",
    "teknoparrot",
    "openbor",
}

_NON_GAME_SUBSTRINGS = (
    "启动器",
    "大屏幕模式",
    "wallpaper engine",
    "lossless scaling",
    "3dmark",
    "steamvr",
    "steam linux runtime",
    "dedicated server",
    "redistributable",
    "riot client",
    "epic games launcher",
    "gog galaxy",
    "ubisoft connect",
    "rockstar games launcher",
    "pc xbox / game bar",
    "配置文件_ 未命名",
    "游戏加加",
    "winbin2iso",
    "ssf previewver",
    "internalbackupram",
    "isobuster",
    "chdman",
    "ultraiso",
)

_NON_GAME_REGEXES = (
    re.compile(r"\blauncher\b", re.IGNORECASE),
    re.compile(r"^obs(?:\s+\d|\s+studio|\b)", re.IGNORECASE),
    re.compile(r"\bproton\s+(?:\d|experimental|hotfix)", re.IGNORECASE),
    re.compile(r"\b(?:original\s+)?soundtrack\b", re.IGNORECASE),
    re.compile(r"\b(?:anti-?cheat|vanguard)\b", re.IGNORECASE),
    # Old PCSX2 / emulator live FPS status-bar window titles (no game name present)
    re.compile(r"^slot\s*[:_]\s*\d+\s*[_|]\s*speed\s*[:_]", re.IGNORECASE),
    re.compile(r"speed\s*[:_]\s*\d+%.*(?:opengl|vulkan|d3d|dx11|dx12|interlaced|limiter\s*[:_])", re.IGNORECASE),
    # Bare emulator software titles with optional build/version suffix (e.g. "xemu _ v0.8.118", "Dolphin 5.0", "PCSX2 v1.7")
    re.compile(
        r"^(?:全能模拟器|天马\s*g|pegasus(?:\s+frontend)?|retroarch|pcsx2|duckstation|epsxe|dolphin(?:\s+emulator)?|rpcs3|cemu|citra|lime3ds|azahar|flycast|redream|xenia(?:\s+canary)?|xemu|project64|ares|simple64|medsat|bizhawk|emuhawk|sameboy|bgb|mgba|desmume|melonds|ppsspp|vita3k|yuzu|suyu|ryujinx|citron|eden|shadps4|snes9x|bsnes|fceux|mesen|mame|hbmame|fbneo|teknoparrot|openbor|bluestacks|ldplayer|noxplayer|memu)"
        r"(?:\s*(?:[_|\-]|early\s+access|canary|nightly|qt|x64|win64)?\s*v?[\d.]+[\w.\-]*)*$",
        re.IGNORECASE,
    ),
    # Console / handheld / arcade / Android emulator software names in Chinese (never blocks real "山羊模拟器/割草模拟器" games!)
    re.compile(
        r"^(?:全能|天马|小鸡|雷电|蓝叠|夜神|逍遥|mumu|网易\s*mumu|安卓|手游|街机|掌机|主机|复古|fc|nes|sfc|snes|md|gb|gbc|gba|nds|3ds|n64|ngc|wii\s*u?|ps[1-5]|psx|psp|psv|dc|ss|土星|世嘉|任天堂|switch|ns|xbox(?:\s*360)?)\s*模拟器(?:\s*[\d.v]+)?$",
        re.IGNORECASE,
    ),
    re.compile(r"^\(?仅限模拟器运行\)?$"),
)

_EMULATOR_PREFIX_RE = re.compile(
    r"^(?:yuzu|suyu|ryujinx|citron|eden|citra|lime3ds|azahar|dolphin|pcsx2|rpcs3|cemu|retroarch|mgba|sameboy|melonds|duckstation|ppsspp|xenia|flycast|ares|project64)"
    r"(?:\s+(?:early\s+access|canary|nightly))?(?:\s+v?\d[\w.\-]*)?\s*(?:_|\||-|–|—)\s*",
    re.IGNORECASE,
)
_EMULATOR_SUFFIX_RE = re.compile(
    r"(?:\s*\((?:64-bit|32-bit|x64|vulkan|opengl|dx11|dx12)\)|\s*(?:_|\|)\s*(?:v?\d+\.\d+[\w.]*|nvidia|amd|intel|vulkan|opengl|64-bit))+\s*$",
    re.IGNORECASE,
)


def clean_emulator_game_name(raw_name: str) -> str:
    """Strip emulator wrapper prefixes/suffixes (e.g. 'yuzu Early Access 3614 _ STAR OCEAN ... _ NVIDIA' -> 'STAR OCEAN ...')."""
    s = (raw_name or "").strip()
    if not s:
        return ""
    if _EMULATOR_PREFIX_RE.match(s):
        s = _EMULATOR_PREFIX_RE.sub("", s).strip()
        s = _EMULATOR_SUFFIX_RE.sub("", s).strip(" _-|")
    return s


def is_non_game_or_launcher(
    name: str = "",
    process_names: list[str] | None = None,
    steam_appid: str = "",
) -> bool:
    """Return True if an entry is a game launcher, storefront, capture tool, or system utility rather than an actual game."""
    aid = str(steam_appid or "").strip()
    if aid and aid in NON_GAME_STEAM_APPIDS:
        return True
    nl = (name or "").strip().lower()
    if not nl:
        return False
    if nl in _NON_GAME_EXACT:
        return True
    if any(sub in nl for sub in _NON_GAME_SUBSTRINGS):
        return True
    if any(rx.search(nl) for rx in _NON_GAME_REGEXES):
        return True
    return False

# Multi-language Demo / Trial / Beta / Playtest / Benchmark / Promo-Prologue patterns
# Carefully scoped to avoid false positives (e.g. Demon's Souls, Book of Demons, Trials of Mana, Trials Fusion, Test Drive).
_DEMO_TRIAL_PATTERNS = (
    # English: demo / free trial / trial version / playable teaser / beta / test server / benchmark / promo prologue
    re.compile(r"(?:^|[\s\-_:：(\[【（/·\"'’])demo(?:$|[\s\-_:：)\]】）/·.,!\"'’v\d])", re.I),
    re.compile(r"\b(?:free\s+trial|trial\s+(?:version|edition|ver\.?)|game\s+trial|playable\s+teaser|teaser\s+demo|tech\s+demo|benchmark(?:\s+tool)?)\b", re.I),
    re.compile(r"\b(?:(?:open|closed|public|network|online|server|multiplayer|technical|early)?\s*beta(?:\s+(?:test|version|ver\.?|weekend|demo|build))?|beta\s+test|network\s+test|stress\s+test|playtest|test\s+server|public\s+test(?:\s+server)?|closed\s+alpha|open\s+alpha|alpha\s+test)\b", re.I),
    re.compile(r"[:：\-(\[【（]\s*prologue\s*(?:[\)\]】）]|$)", re.I),
    # Chinese (Simplified & Traditional)
    re.compile(r"(?:试玩版|試玩版|体验版|體驗版|体验会|體驗會|免费试玩|免費試玩|先行体验|先行體驗|测试版|測試版|公测版|内测版|封测版|网络测试|網路測試|测试服|測試服|体验服|體驗服|试玩|試玩|序章试玩|基准测试|跑分工具)"),
    # Japanese
    re.compile(r"(?:体験版|体験会|試遊版|お試し版|おためし版|先行体験|無料体験|ベータ版|ベータテスト|βテスト|ネットワークテスト|テストサーバー|ベンチマーク|プロローグ版|前夜祭|デモ版|デモ$)"),
    # Korean
    re.compile(r"(?:체험판|데모|시연판|무료\s*체험|베타\s*테스트|베타\s*버전|네트워크\s*테스트|테스트\s*서버)"),
    # European languages (French / German / Spanish / Portuguese / Italian / Russian / Polish)
    re.compile(r"\b(?:d[eé]mo|demoversion|testversion|probeversion|demonstra[cç][aã]o)\b", re.I),
    re.compile(r"(?:version\s+d['’]essai|essai\s+gratuit|b[eê]ta\s+(?:ouverte|ferm[eé]e)|versi[oó]n\s+de\s+prueba|vers[aã]o\s+de\s+(?:teste|avalia[cç][aã]o)|prueba\s+gratuita|teste\s+gratuito|versione\s+di\s+prova|prova\s+gratuita|wersja\s+(?:demonstracyjna|pr[oó]bna))", re.I),
    re.compile(r"(?:демо(?:-?версия)?|пробная\s+версия|бета-?тест|тестовый\s+сервер)", re.I),
)


def is_demo_or_trial_game(name: str = "") -> bool:
    """Detect Demo / Trial / Beta / Playtest / 体验版 / 试玩版 / 체험판 titles across major languages."""
    s = (name or "").strip()
    if not s:
        return False
    # CamelCase/Acronym suffixes like "KRDemo", "KillingFloor2Beta"
    if re.search(r"[A-Z0-9]Demo$", s) or re.search(r"[A-Za-z0-9]Beta$", s):
        return True
    return any(p.search(s) for p in _DEMO_TRIAL_PATTERNS)


# Unambiguous DLC / add-on / goodies / soundtrack / upgrade suffixes (never matching standalone games or compilations)
_DLC_SUFFIX_RE = re.compile(
    r"^(?P<base>.+?)\s*(?:[-–—:：]+\s*|\s+)(?P<dlc>(?:"
    r"(?:Digital\s+)?Goodies(?:\s+Collection)?|"
    r"(?:Digital\s+)?Deluxe\s+(?:Upgrade(?:\s+Pack)?|Kit|Pack|DLC)|"
    r"(?:Ultimate|Collector'?s?|Gold)\s+Upgrade(?:\s+Pack)?|"
    r"Upgrade\s+Pack|"
    r"(?:Season|Expansion|Character|Fighter|Battle|Year\s+\d+)\s+Pass(?:\s+\d+)?|"
    r"(?:Original\s+)?(?:Game\s+)?Soundtrack|"
    r"OST|"
    r"(?:Digital\s+)?Art\s*book(?:\s*(?:&|and|\+)\s*(?:Soundtrack|OST))?|"
    r"(?:Explorer'?s?|Starter|Skin|Costume|Outfit|Weapon|Cosmetic|Supporter|Founder'?s?|Pre-?Order|Bonus|DLC|Expansion|Content|Mission|Map|Hero|Voice|Music)\s+(?:Pack|Bonus|Content|Bundle|Set|DLC)(?:\s+(?:Bonus|Content|Set|Pack))?(?:\s*[-–—:：].*)?|"
    r"Add-?On(?:\s*[-–—:：].*)?|"
    r"DLC(?:\s*\d+)?|"
    r"(?:季票|扩展包|资料片|追加内容|原声带|原声集|美术集|设定集|外观包|皮肤包|服装包|武器包|豪华升级(?:包)?|升级包|数字特典|预约特典|特典包)"
    r"))\s*$",
    re.I,
)


def split_dlc_title(name: str = "") -> tuple[str, str] | None:
    """If `name` clearly denotes a DLC/Add-on/Goodies/OST/Upgrade, return (base_title, dlc_label); else None."""
    s = (name or "").strip()
    if not s:
        return None
    m = _DLC_SUFFIX_RE.match(s)
    if not m:
        return None
    base = m.group("base").strip(" -–—:：")
    dlc = m.group("dlc").strip(" -–—:：")
    if len(base) < 3 or not dlc:
        return None
    return base, dlc


def extract_dlc_short_label(dlc_full_name: str, base_name: str) -> str:
    """Turn 'Pillars of Eternity II: Deadfire - The Beast of Winter' into 'The Beast of Winter'."""
    full = (dlc_full_name or "").strip()
    base = (base_name or "").strip()
    if not full:
        return ""
    if base and full.lower().startswith(base.lower()):
        rem = full[len(base):].strip(" -–—:：|/·")
        if rem:
            return rem
    sp = split_dlc_title(full)
    if sp and sp[1]:
        return sp[1]
    return full


PLATFORM_PRESETS = [
    "Steam",
    "Epic Games",
    "GOG",
    "Xbox / XGP",
    "Ubisoft",
    "EA App",
    "Battle.net",
    "WeGame",
    "Windows",
    "模拟器",
    "Switch / NS2",
    "PlayStation",
    "Xbox 主机",
    "掌机实机",
    "其它",
]

EMULATOR_SUBPLATFORMS = [
    "FC",
    "SFC",
    "MD",
    "GB / GBC",
    "GBA",
    "NDS",
    "3DS",
    "N64",
    "NGC",
    "Wii",
    "Wii U",
    "PS1",
    "PS2",
    "PS3",
    "PS4",
    "PSP",
    "PSV",
    "DC",
    "SS",
    "PCE",
    "街机 Arcade",
    "Xbox / 360",
    "Switch 模拟",
    "Atari / 其它",
]

# Known emulator executables -> (display_label, default_sub_platform, default_windowed_top_menu_px)
KNOWN_EMULATOR_EXES: dict[str, tuple[str, str, int]] = {
    "retroarch.exe": ("RetroArch", "", 0),
    "pcsx2.exe": ("PCSX2", "PS2", 24),
    "pcsx2x64.exe": ("PCSX2", "PS2", 24),
    "pcsx2-qtx64.exe": ("PCSX2 Qt", "PS2", 24),
    "pcsx2-qtx64-avx2.exe": ("PCSX2 Qt", "PS2", 24),
    "pcsx2-qt.exe": ("PCSX2 Qt", "PS2", 24),
    "duckstation-qt-x64-releaseltcg.exe": ("DuckStation", "PS1", 24),
    "duckstation-qt-x64-release.exe": ("DuckStation", "PS1", 24),
    "duckstation-nogui-x64-releaseltcg.exe": ("DuckStation", "PS1", 0),
    "dolphin.exe": ("Dolphin", "Wii", 24),
    "rpcs3.exe": ("RPCS3", "PS3", 0),
    "cemu.exe": ("Cemu", "Wii U", 22),
    "citra-qt.exe": ("Citra", "3DS", 24),
    "citra.exe": ("Citra", "3DS", 0),
    "lime3ds.exe": ("Lime3DS", "3DS", 24),
    "azahar.exe": ("Azahar", "3DS", 24),
    "flycast.exe": ("Flycast", "DC", 0),
    "xenia.exe": ("Xenia", "Xbox / 360", 0),
    "xenia_canary.exe": ("Xenia Canary", "Xbox / 360", 0),
    "xemu.exe": ("xemu", "Xbox / 360", 22),
    "ares.exe": ("ares", "N64", 22),
    "project64.exe": ("Project64", "N64", 22),
    "simple64-gui.exe": ("simple64", "N64", 22),
    "medsat.exe": ("MedSat", "SS", 0),
    "emuhawk.exe": ("BizHawk", "SS", 24),
    "sameboy.exe": ("SameBoy", "GB / GBC", 0),
    "bgb.exe": ("BGB", "GB / GBC", 0),
    "bgb64.exe": ("BGB", "GB / GBC", 0),
    "mgba.exe": ("mGBA", "GBA", 22),
    "desmume.exe": ("DeSmuME", "NDS", 22),
    "melonds.exe": ("melonDS", "NDS", 22),
    "ppssppwindows64.exe": ("PPSSPP", "PSP", 22),
    "ppssppwindows.exe": ("PPSSPP", "PSP", 22),
    "yuzu.exe": ("yuzu", "Switch 模拟", 24),
    "ryujinx.exe": ("Ryujinx", "Switch 模拟", 24),
    "suyu.exe": ("suyu", "Switch 模拟", 24),
    "eden.exe": ("Eden", "Switch 模拟", 24),
    "citron.exe": ("Citron", "Switch 模拟", 24),
    "sudachi.exe": ("Sudachi", "Switch 模拟", 24),
    "vita3k.exe": ("Vita3K", "PSV", 24),
    "ymir.exe": ("Ymir", "SS", 22),
    "kronos.exe": ("Kronos", "SS", 22),
    "ssf.exe": ("SSF", "SS", 22),
    "mednafen.exe": ("Mednafen", "SS", 0),
    "rmg.exe": ("RMG", "N64", 22),
    "mupen64plus-gui.exe": ("Mupen64Plus", "N64", 22),
    "rosaliesmupengui.exe": ("RMG", "N64", 22),
    "gopher64.exe": ("Gopher64", "N64", 0),
    "mesen.exe": ("Mesen", "SFC", 22),
    "snes9x.exe": ("Snes9x", "SFC", 22),
    "snes9x-x64.exe": ("Snes9x", "SFC", 22),
    "bsnes.exe": ("bsnes", "SFC", 22),
    "fceux.exe": ("FCEUX", "FC", 22),
    "fceux64.exe": ("FCEUX", "FC", 22),
    "nestopia.exe": ("Nestopia", "FC", 22),
    "punes.exe": ("puNES", "FC", 22),
    "blastem.exe": ("BlastEm", "MD", 0),
    "fusion.exe": ("Kega Fusion", "MD", 22),
    "kegafusion.exe": ("Kega Fusion", "MD", 22),
    "redream.exe": ("Redream", "DC", 0),
    "epsxe.exe": ("ePSXe", "PS1", 22),
    "visualboyadvance-m.exe": ("VBA-M", "GBA", 22),
    "vba-m.exe": ("VBA-M", "GBA", 22),
    "fbneo.exe": ("FBNeo", "街机 Arcade", 22),
    "fbneo64.exe": ("FBNeo", "街机 Arcade", 22),
    "mame.exe": ("MAME", "街机 Arcade", 0),
    "mame64.exe": ("MAME", "街机 Arcade", 0),
    "hbmame.exe": ("HBMAME", "街机 Arcade", 0),
    "hbmame64.exe": ("HBMAME", "街机 Arcade", 0),
    "demul.exe": ("DEmul", "DC", 22),
    "supermodel.exe": ("Supermodel", "街机 Arcade", 0),
    "shadps4.exe": ("shadPS4", "PS4", 0),
    "shadps4-qt.exe": ("shadPS4", "PS4", 24),
    "ryujinx-ava.exe": ("Ryujinx", "Switch 模拟", 24),
    "dolphin-qt.exe": ("Dolphin", "Wii", 24),
    "dolphin-emu.exe": ("Dolphin", "Wii", 24),
    "azahar-qt.exe": ("Azahar", "3DS", 24),
    "lime3ds-qt.exe": ("Lime3DS", "3DS", 24),
    "cemu_wx.exe": ("Cemu", "Wii U", 22),
}

# Prefix fallback rules so renamed nightly/Qt/AVX2/LTCG emulator binaries NEVER bypass idle-lobby detection!
_EMU_EXE_PREFIX_RULES: tuple[tuple[str, tuple[str, str, int]], ...] = (
    ("pcsx2", ("PCSX2", "PS2", 24)),
    ("duckstation", ("DuckStation", "PS1", 24)),
    ("dolphin", ("Dolphin", "Wii", 24)),
    ("ppsspp", ("PPSSPP", "PSP", 22)),
    ("rpcs3", ("RPCS3", "PS3", 0)),
    ("cemu", ("Cemu", "Wii U", 22)),
    ("citra", ("Citra", "3DS", 24)),
    ("lime3ds", ("Lime3DS", "3DS", 24)),
    ("azahar", ("Azahar", "3DS", 24)),
    ("yuzu", ("yuzu", "Switch 模拟", 24)),
    ("ryujinx", ("Ryujinx", "Switch 模拟", 24)),
    ("suyu", ("suyu", "Switch 模拟", 24)),
    ("eden", ("Eden", "Switch 模拟", 24)),
    ("citron", ("Citron", "Switch 模拟", 24)),
    ("sudachi", ("Sudachi", "Switch 模拟", 24)),
    ("flycast", ("Flycast", "DC", 0)),
    ("redream", ("Redream", "DC", 0)),
    ("xenia", ("Xenia", "Xbox / 360", 0)),
    ("xemu", ("xemu", "Xbox / 360", 22)),
    ("mgba", ("mGBA", "GBA", 22)),
    ("melonds", ("melonDS", "NDS", 22)),
    ("desmume", ("DeSmuME", "NDS", 22)),
    ("sameboy", ("SameBoy", "GB / GBC", 0)),
    ("bgb", ("BGB", "GB / GBC", 0)),
    ("snes9x", ("Snes9x", "SFC", 22)),
    ("bsnes", ("bsnes", "SFC", 22)),
    ("mesen", ("Mesen", "SFC", 22)),
    ("fceux", ("FCEUX", "FC", 22)),
    ("nestopia", ("Nestopia", "FC", 22)),
    ("punes", ("puNES", "FC", 22)),
    ("ares", ("ares", "N64", 22)),
    ("project64", ("Project64", "N64", 22)),
    ("simple64", ("simple64", "N64", 22)),
    ("rmg", ("RMG", "N64", 22)),
    ("emuhawk", ("BizHawk", "SS", 24)),
    ("medsat", ("MedSat", "SS", 0)),
    ("kronos", ("Kronos", "SS", 22)),
    ("ymir", ("Ymir", "SS", 22)),
    ("ssf", ("SSF", "SS", 22)),
    ("mednafen", ("Mednafen", "SS", 0)),
    ("vita3k", ("Vita3K", "PSV", 24)),
    ("shadps4", ("shadPS4", "PS4", 24)),
    ("retroarch", ("RetroArch", "", 0)),
    ("fbneo", ("FBNeo", "街机 Arcade", 22)),
    ("hbmame", ("HBMAME", "街机 Arcade", 0)),
    ("mame", ("MAME", "街机 Arcade", 0)),
    ("epsxe", ("ePSXe", "PS1", 22)),
    ("visualboyadvance", ("VBA-M", "GBA", 22)),
    ("vba-m", ("VBA-M", "GBA", 22)),
)


def match_known_emulator_exe(exe_name: str) -> tuple[str, str, int] | None:
    """Match an executable filename against known emulators (exact table + nightly/Qt/AVX2 prefix fallback)."""
    e = (exe_name or "").strip().lower()
    if not e:
        return None
    hit = KNOWN_EMULATOR_EXES.get(e)
    if hit is not None:
        return hit
    if not e.endswith(".exe"):
        return None
    stem = e[:-4]
    for pref, meta in _EMU_EXE_PREFIX_RULES:
        if stem == pref or stem.startswith(pref + "-") or stem.startswith(pref + "_") or stem.startswith(pref + " "):
            return meta
        if pref in ("pcsx2", "ppsspp", "dolphin", "duckstation", "fbneo", "mame", "hbmame", "snes9x", "fceux") and stem.startswith(pref):
            return meta
    return None

STATUS_LABELS = {
    "playing": "在玩",
    "completed": "已通关",
    "perfect": "全成就",
    "paused": "搁置",
    "dropped": "弃坑",
    "wishlist": "计划玩",
}
