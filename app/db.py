"""SQLite database layer for GameChronicle."""
import atexit
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

from app.config import (
    DB_PATH,
    DEFAULT_SETTINGS,
    EXPORTS_DIR,
    SCREENSHOTS_DIR,
    is_esports_game,
    recommended_capture_interval,
)

_LOCK = threading.RLock()
_CONN: sqlite3.Connection | None = None
_CONN_PATH: str | None = None
_TX_DEPTH: int = 0
_SETTINGS_CACHE: dict[str, Any] | None = None
_PATH_EXISTS_CACHE: dict[str, tuple[float, bool]] = {}
_PATH_CACHE_TTL_SEC = 20.0
_URL_SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+\-.]{1,20}://")


def _path_exists_cached(path_str: str) -> bool:
    p = (path_str or "").strip().strip('"').strip("'")
    if not p or _URL_SCHEME_RE.match(p):
        return False
    now = time.monotonic()
    hit = _PATH_EXISTS_CACHE.get(p)
    if hit is not None and (now - hit[0]) < _PATH_CACHE_TTL_SEC:
        return hit[1]
    try:
        ok = os.path.exists(p)
    except Exception:
        ok = False
    if len(_PATH_EXISTS_CACHE) > 4000:
        _PATH_EXISTS_CACHE.clear()
    _PATH_EXISTS_CACHE[p] = (now, ok)
    return ok


def _launch_cmd_exists_locally(launch_cmd: str) -> bool:
    cmd = (launch_cmd or "").strip()
    if not cmd or _URL_SCHEME_RE.match(cmd):
        return False
    if cmd.startswith('"'):
        end_q = cmd.find('"', 1)
        exe = cmd[1:end_q] if end_q > 1 else cmd.strip('"')
        return _path_exists_cached(exe)
    exe = cmd.split()[0]
    if _path_exists_cached(exe):
        return True
    return _path_exists_cached(cmd)


def _compute_installed_flags(
    install_dir: str,
    launch_cmd: str,
    editions: list[dict[str, Any]],
) -> tuple[bool, bool, bool]:
    """Return `(installed_local, installed_pc, installed_rom)` verified against disk (cached 20s)."""
    inst_pc = _path_exists_cached(install_dir) or _launch_cmd_exists_locally(launch_cmd)
    inst_rom = any(_path_exists_cached(str(e.get("rom_path") or "")) for e in editions)
    return (inst_pc or inst_rom, inst_pc, inst_rom)


def invalidate_installed_cache() -> None:
    _PATH_EXISTS_CACHE.clear()


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=30000;")
    conn.execute("PRAGMA cache_size=-16384;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    return conn


def _ensure_connection() -> sqlite3.Connection:
    """Return the persistent thread-safe SQLite connection (must be called under _LOCK)."""
    global _CONN, _CONN_PATH, _TX_DEPTH
    target_path = str(DB_PATH)
    if _CONN is not None and _CONN_PATH != target_path:
        try:
            _CONN.close()
        except Exception:
            pass
        _CONN = None
        _CONN_PATH = None
        _TX_DEPTH = 0
    if _CONN is None:
        _CONN = _connect()
        _CONN_PATH = target_path
    return _CONN


def close_connection() -> None:
    """Checkpoint WAL passively and close the persistent connection (safe before backup restore or exit)."""
    global _CONN, _CONN_PATH, _TX_DEPTH
    with _LOCK:
        if _CONN is not None:
            try:
                _CONN.execute("PRAGMA wal_checkpoint(PASSIVE);")
            except Exception:
                pass
            try:
                _CONN.close()
            except Exception:
                pass
            _CONN = None
            _CONN_PATH = None
            _TX_DEPTH = 0
        invalidate_settings_cache()


@contextmanager
def suspended_connection():
    """Hold DB lock and close the persistent connection for exclusive external DB operations (e.g. restore)."""
    with _LOCK:
        close_connection()
        try:
            yield
        finally:
            invalidate_settings_cache()


@contextmanager
def get_db():
    global _CONN, _CONN_PATH, _TX_DEPTH
    with _LOCK:
        conn = _ensure_connection()
        is_outer = _TX_DEPTH == 0
        _TX_DEPTH += 1
        try:
            yield conn
            if is_outer:
                conn.commit()
        except BaseException:
            if is_outer:
                try:
                    conn.rollback()
                except Exception:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    _CONN = None
                    _CONN_PATH = None
            raise
        finally:
            _TX_DEPTH = max(0, _TX_DEPTH - 1)


atexit.register(close_connection)


def init_db() -> None:
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS games (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                process_names TEXT NOT NULL DEFAULT '[]',     -- JSON list of exe names e.g. ["eldenring.exe"]
                window_keywords TEXT NOT NULL DEFAULT '[]',   -- JSON list of window title substrings (great for emulators/capture cards!)
                platform TEXT NOT NULL DEFAULT 'Windows',     -- Windows / Steam / 模拟器 / Switch / NS2 / PlayStation / 掌机实机
                genres TEXT NOT NULL DEFAULT '[]',            -- JSON list of genre tags for 6-axis radar
                release_year INTEGER,                         -- e.g. 2026 / 2023 / 1999 for release era donut
                status TEXT NOT NULL DEFAULT 'playing',       -- playing / completed / perfect / paused / dropped / wishlist
                rating REAL,                                  -- 0.0 - 10.0
                capture_interval INTEGER,                     -- NULL = use global default (20s), else per-game seconds
                auto_capture INTEGER NOT NULL DEFAULT 1,      -- 1=enabled, 0=disabled
                cover_path TEXT NOT NULL DEFAULT '',          -- relative path under data/covers/ or http url
                steam_appid TEXT NOT NULL DEFAULT '',
                achievements_unlocked INTEGER NOT NULL DEFAULT 0,
                achievements_total INTEGER NOT NULL DEFAULT 0,
                rare_achievements INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                duration_seconds INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'auto',          -- auto / manual / import
                user_note TEXT NOT NULL DEFAULT '',
                ai_title TEXT NOT NULL DEFAULT '',
                ai_summary TEXT NOT NULL DEFAULT '',
                ai_events TEXT NOT NULL DEFAULT '[]',         -- JSON list of key moments
                ai_status TEXT NOT NULL DEFAULT 'pending',    -- pending / running / done / skipped / error
                ai_error TEXT NOT NULL DEFAULT '',
                ai_model TEXT NOT NULL DEFAULT '',
                ai_tokens_in INTEGER NOT NULL DEFAULT 0,
                ai_tokens_out INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS screenshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
                file_path TEXT NOT NULL,                      -- relative path under data/screenshots/
                captured_at TEXT NOT NULL,
                capture_type TEXT NOT NULL DEFAULT 'auto',    -- auto / highlight / steam / import
                is_highlight INTEGER NOT NULL DEFAULT 0,
                is_ai_picked INTEGER NOT NULL DEFAULT 0,
                dhash TEXT NOT NULL DEFAULT '',
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                file_size INTEGER NOT NULL DEFAULT 0,
                caption TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                style TEXT NOT NULL DEFAULT 'deep',           -- deep / short / sharp / memoir
                title TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                rating_suggested REAL,
                highlight_ids TEXT NOT NULL DEFAULT '[]',     -- JSON list of screenshot IDs
                model_used TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS recaps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                period_type TEXT NOT NULL,                    -- week / month / quarter / year / custom
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                label TEXT NOT NULL,
                ai_quote TEXT NOT NULL DEFAULT '',
                ai_summary TEXT NOT NULL DEFAULT '',
                stats_json TEXT NOT NULL DEFAULT '{}',
                poster_path TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS screenshot_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                folder_path TEXT NOT NULL,
                game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
                platform TEXT NOT NULL DEFAULT 'Windows',
                recursive INTEGER NOT NULL DEFAULT 1,
                enabled INTEGER NOT NULL DEFAULT 1,
                is_builtin INTEGER NOT NULL DEFAULT 0,
                last_scanned_at TEXT NOT NULL DEFAULT '',
                file_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS recap_ai_cache (
                cache_key TEXT PRIMARY KEY,
                period_type TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                source_key TEXT NOT NULL DEFAULT '',
                ai_quote TEXT NOT NULL DEFAULT '',
                ai_summary TEXT NOT NULL DEFAULT '',
                model_used TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS game_visual_digests (
                cache_key TEXT PRIMARY KEY,
                game_id INTEGER,
                shot_count INTEGER NOT NULL DEFAULT 0,
                digest_text TEXT NOT NULL DEFAULT '',
                batches_json TEXT NOT NULL DEFAULT '[]',
                model_used TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS game_editions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                edition_label TEXT NOT NULL DEFAULT '',
                platform TEXT NOT NULL DEFAULT '模拟器',
                sub_platform TEXT NOT NULL DEFAULT '',
                emulator_name TEXT NOT NULL DEFAULT '',
                rom_path TEXT NOT NULL DEFAULT '',
                file_hash TEXT NOT NULL DEFAULT '',
                region_tag TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'playing',
                playtime_seconds INTEGER NOT NULL DEFAULT 0,
                play_count INTEGER NOT NULL DEFAULT 0,
                last_played TEXT NOT NULL DEFAULT '',
                save_path TEXT NOT NULL DEFAULT '',
                save_updated_at TEXT NOT NULL DEFAULT '',
                progress_note TEXT NOT NULL DEFAULT '',
                source_label TEXT NOT NULL DEFAULT '',
                cover_path TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS platform_daily_plays (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                platform TEXT NOT NULL DEFAULT '',
                play_date TEXT NOT NULL,
                seconds INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                UNIQUE(game_id, platform, play_date, source)
            );

            CREATE TABLE IF NOT EXISTS playtime_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                platform TEXT NOT NULL DEFAULT '',
                cumulative_seconds INTEGER NOT NULL DEFAULT 0,
                recorded_at TEXT NOT NULL,
                UNIQUE(game_id, platform)
            );

            CREATE INDEX IF NOT EXISTS idx_sessions_game_start ON sessions(game_id, started_at);
            CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
            CREATE INDEX IF NOT EXISTS idx_screenshots_session ON screenshots(session_id, captured_at);
            CREATE INDEX IF NOT EXISTS idx_screenshots_game ON screenshots(game_id, captured_at);
            CREATE INDEX IF NOT EXISTS idx_editions_game ON game_editions(game_id);
            CREATE INDEX IF NOT EXISTS idx_editions_rom ON game_editions(rom_path);
            CREATE INDEX IF NOT EXISTS idx_pdp_date ON platform_daily_plays(play_date, game_id);

            CREATE TABLE IF NOT EXISTS game_achievements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                platform TEXT NOT NULL DEFAULT 'Steam',
                api_name TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                icon_url TEXT NOT NULL DEFAULT '',
                icon_gray_url TEXT NOT NULL DEFAULT '',
                rarity_pct REAL,
                trophy_type TEXT NOT NULL DEFAULT '',
                gamerscore INTEGER NOT NULL DEFAULT 0,
                unlocked INTEGER NOT NULL DEFAULT 0,
                unlocked_at TEXT NOT NULL DEFAULT '',
                hidden INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                UNIQUE(game_id, platform, api_name)
            );
            CREATE INDEX IF NOT EXISTS idx_gach_game ON game_achievements(game_id, unlocked);

            CREATE TABLE IF NOT EXISTS game_mods (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                version TEXT NOT NULL DEFAULT '',
                author TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'local',
                mod_path TEXT NOT NULL,
                disabled_path TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                description TEXT NOT NULL DEFAULT '',
                installed_at TEXT NOT NULL,
                UNIQUE(game_id, mod_path)
            );
            CREATE INDEX IF NOT EXISTS idx_gmods_game ON game_mods(game_id);

            CREATE TABLE IF NOT EXISTS collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT '🏷️',
                color TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'dynamic',
                rules_json TEXT NOT NULL DEFAULT '{}',
                game_ids_json TEXT NOT NULL DEFAULT '[]',
                is_builtin INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 100,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS game_ratings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                source TEXT NOT NULL,
                score100 REAL,
                raw TEXT NOT NULL DEFAULT '',
                count INTEGER NOT NULL DEFAULT 0,
                label TEXT NOT NULL DEFAULT '',
                url TEXT NOT NULL DEFAULT '',
                method TEXT NOT NULL DEFAULT 'api',
                is_manual INTEGER NOT NULL DEFAULT 0,
                extra_json TEXT NOT NULL DEFAULT '{}',
                fetched_at TEXT NOT NULL,
                UNIQUE(game_id, source)
            );
            CREATE INDEX IF NOT EXISTS idx_gratings_game ON game_ratings(game_id);
            CREATE TABLE IF NOT EXISTS arcade_tracks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                artist TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'audio_pure',
                is_instrumental INTEGER NOT NULL DEFAULT 1,
                lead_instrument TEXT NOT NULL DEFAULT 'auto',
                bpm INTEGER NOT NULL DEFAULT 120,
                musical_key TEXT NOT NULL DEFAULT '',
                duration REAL NOT NULL DEFAULT 60.0,
                producer_style TEXT NOT NULL DEFAULT 'mitchie_m',
                voice_id TEXT NOT NULL DEFAULT '',
                notes_count INTEGER NOT NULL DEFAULT 0,
                score_json TEXT NOT NULL,
                play_count INTEGER NOT NULL DEFAULT 0,
                best_score INTEGER NOT NULL DEFAULT 0,
                favorite INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_arcade_tracks_created ON arcade_tracks(created_at DESC);
            """
        )
        # Safe additive schema migrations for existing DBs
        _migrations = [
            ("games", "capture_in_background", "INTEGER NOT NULL DEFAULT 0"),
            ("games", "capture_crop", "TEXT NOT NULL DEFAULT '{}'"),
            ("games", "external_id", "TEXT NOT NULL DEFAULT ''"),
            ("games", "sub_platform", "TEXT NOT NULL DEFAULT ''"),
            ("sessions", "source_id", "INTEGER REFERENCES screenshot_sources(id) ON DELETE CASCADE"),
            ("sessions", "edition_id", "INTEGER REFERENCES game_editions(id) ON DELETE SET NULL"),
            ("screenshots", "source_id", "INTEGER REFERENCES screenshot_sources(id) ON DELETE CASCADE"),
            ("screenshots", "external_path", "TEXT NOT NULL DEFAULT ''"),
            ("screenshot_sources", "include_videos", "INTEGER NOT NULL DEFAULT 1"),
            ("screenshot_sources", "time_mode", "TEXT NOT NULL DEFAULT 'auto'"),
            ("sessions", "video_path", "TEXT NOT NULL DEFAULT ''"),
            ("sessions", "perf_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("sessions", "videos_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("screenshots", "video_path", "TEXT NOT NULL DEFAULT ''"),
            ("screenshots", "video_offset", "REAL NOT NULL DEFAULT 0"),
            ("games", "cover_source", "TEXT NOT NULL DEFAULT ''"),
            ("games", "online_cover_path", "TEXT NOT NULL DEFAULT ''"),
            ("games", "platform_playtime_seconds", "INTEGER NOT NULL DEFAULT 0"),
            ("games", "playtime_source", "TEXT NOT NULL DEFAULT ''"),
            ("games", "playtime_synced_at", "TEXT NOT NULL DEFAULT ''"),
            ("games", "use_platform_playtime", "INTEGER NOT NULL DEFAULT 1"),
            ("games", "platform_last_played", "TEXT NOT NULL DEFAULT ''"),
            ("games", "platform_first_played", "TEXT NOT NULL DEFAULT ''"),
            ("game_editions", "first_played", "TEXT NOT NULL DEFAULT ''"),
            ("game_editions", "cover_path", "TEXT NOT NULL DEFAULT ''"),
            ("recap_ai_cache", "keywords_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("recap_ai_cache", "persona_title", "TEXT NOT NULL DEFAULT ''"),
            ("recap_ai_cache", "tone", "TEXT NOT NULL DEFAULT 'warm'"),
            ("recap_ai_cache", "film_lines_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("games", "install_dir", "TEXT NOT NULL DEFAULT ''"),
            ("games", "launch_cmd", "TEXT NOT NULL DEFAULT ''"),
            ("games", "custom_tags", "TEXT NOT NULL DEFAULT '[]'"),
            ("sessions", "match_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("sessions", "ai_review", "TEXT NOT NULL DEFAULT ''"),
            ("sessions", "ai_review_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("sessions", "ai_review_status", "TEXT NOT NULL DEFAULT ''"),
            ("sessions", "ai_review_model", "TEXT NOT NULL DEFAULT ''"),
            ("sessions", "ai_review_at", "TEXT NOT NULL DEFAULT ''"),
            ("games", "en_name", "TEXT NOT NULL DEFAULT ''"),
            ("games", "gc_score", "REAL"),
            ("games", "gc_rarity", "TEXT NOT NULL DEFAULT ''"),
            ("games", "gc_confidence", "TEXT NOT NULL DEFAULT ''"),
            ("games", "gc_score_note", "TEXT NOT NULL DEFAULT ''"),
            ("games", "gc_ai_adjust", "REAL NOT NULL DEFAULT 0"),
            ("games", "rating_updated_at", "TEXT NOT NULL DEFAULT ''"),
            ("games", "auto_tags", "TEXT NOT NULL DEFAULT '[]'"),
            ("games", "tag_source", "TEXT NOT NULL DEFAULT ''"),
            ("games", "aliases", "TEXT NOT NULL DEFAULT '[]'"),
            ("games", "launch_profiles", "TEXT NOT NULL DEFAULT '[]'"),
            ("games", "default_launch_id", "TEXT NOT NULL DEFAULT ''"),
            ("games", "description", "TEXT NOT NULL DEFAULT ''"),
            ("games", "official_intro", "TEXT NOT NULL DEFAULT ''"),
            ("games", "official_intro_source", "TEXT NOT NULL DEFAULT ''"),
            ("games", "dlcs", "TEXT NOT NULL DEFAULT '[]'"),
        ]
        table_cols: dict[str, set[str]] = {}
        for tbl, col, ddl in _migrations:
            cols = table_cols.get(tbl)
            if cols is None:
                cols = {r[1] for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()}
                table_cols[tbl] = cols
            if col not in cols:
                conn.execute(f"ALTER TABLE {tbl} ADD COLUMN {col} {ddl}")
                cols.add(col)

        # Idempotent covering & lookup indexes (created after additive migrations so migrated columns exist)
        for idx_ddl in (
            "CREATE INDEX IF NOT EXISTS idx_reviews_game_created ON reviews(game_id, created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_source_id ON sessions(source_id)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_game_started_dur ON sessions(game_id, started_at, duration_seconds)",
            "CREATE INDEX IF NOT EXISTS idx_screenshots_external_path ON screenshots(external_path)",
            "CREATE INDEX IF NOT EXISTS idx_screenshots_game_hl ON screenshots(game_id, is_highlight, is_ai_picked, id)",
            "CREATE INDEX IF NOT EXISTS idx_games_steam_appid ON games(steam_appid)",
            "CREATE INDEX IF NOT EXISTS idx_games_external_id ON games(external_id)",
            "CREATE INDEX IF NOT EXISTS idx_game_editions_game_pt ON game_editions(game_id, playtime_seconds DESC, id ASC)",
            "CREATE INDEX IF NOT EXISTS idx_screenshots_source_id ON screenshots(source_id)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_edition_id ON sessions(edition_id)",
            "CREATE INDEX IF NOT EXISTS idx_ss_sources_game_id ON screenshot_sources(game_id)",
            "CREATE INDEX IF NOT EXISTS idx_reviews_created ON reviews(created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_gvd_game_id ON game_visual_digests(game_id)",
        ):
            conn.execute(idx_ddl)
        conn.execute("UPDATE games SET cover_source = 'local' WHERE cover_path != '' AND cover_source = ''")

        # Seed builtin screenshot source (GameChronicle's own capture folder)
        builtin = conn.execute("SELECT id FROM screenshot_sources WHERE is_builtin = 1 LIMIT 1").fetchone()
        if not builtin:
            conn.execute(
                """
                INSERT INTO screenshot_sources (
                    label, folder_path, game_id, platform, recursive, enabled, is_builtin, created_at
                ) VALUES (?, ?, NULL, 'Windows', 1, 1, 1, ?)
                """,
                ("GameChronicle 自动截屏目录（内置）", str(SCREENSHOTS_DIR), now_iso()),
            )

        # Seed missing settings
        for k, v in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                (k, json.dumps(v, ensure_ascii=False)),
            )

        # Seed default Steam-style dynamic collections once (when table is empty)
        col_cnt = conn.execute("SELECT COUNT(*) FROM collections").fetchone()[0]
        if col_cnt == 0:
            ts_seed = now_iso()
            presets = [
                ("百小时殿堂", "🔥", "#f59e0b", "dynamic", {"min_hours": 100}, 10),
                ("吃灰待开坑", "📦", "#8b5cf6", "dynamic", {"max_hours": 0.2}, 20),
                ("复古黄金时代", "🕹️", "#06b6d4", "dynamic", {"retro_or_year_max": 2005}, 30),
                ("完美白金殿堂", "🏆", "#eab308", "dynamic", {"status": ["perfect", "completed"]}, 40),
                ("待补评测佳作", "✍️", "#ec4899", "dynamic", {"min_hours": 10, "no_review": True}, 50),
                ("多平台真爱", "🌐", "#10b981", "dynamic", {"only_multiplatform": True}, 60),
            ]
            for nm, ico, col, knd, rls, so in presets:
                conn.execute(
                    """
                    INSERT INTO collections (name, icon, color, kind, rules_json, game_ids_json, is_builtin, sort_order, created_at)
                    VALUES (?, ?, ?, ?, ?, '[]', 1, ?, ?)
                    """,
                    (nm, ico, col, knd, json.dumps(rls, ensure_ascii=False), so, ts_seed),
                )
    invalidate_settings_cache()


def _clone_json_value(v: Any) -> Any:
    """Fast deep clone for JSON-compatible setting values so callers can never mutate the cache."""
    t = type(v)
    if t is dict:
        return {k: _clone_json_value(val) for k, val in v.items()}
    if t is list:
        return [_clone_json_value(x) for x in v]
    return v


def invalidate_settings_cache() -> None:
    global _SETTINGS_CACHE
    with _LOCK:
        _SETTINGS_CACHE = None


def get_all_settings() -> dict[str, Any]:
    global _SETTINGS_CACHE
    with _LOCK:
        if _SETTINGS_CACHE is None:
            res = dict(DEFAULT_SETTINGS)
            with get_db() as conn:
                for row in conn.execute("SELECT key, value FROM settings").fetchall():
                    try:
                        res[row["key"]] = json.loads(row["value"])
                    except Exception:
                        res[row["key"]] = row["value"]
            _SETTINGS_CACHE = res
        return _clone_json_value(_SETTINGS_CACHE)


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        if patch:
            with get_db() as conn:
                for k, v in patch.items():
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (k, json.dumps(v, ensure_ascii=False)),
                    )
            invalidate_settings_cache()
        return get_all_settings()


def delete_setting(key: str) -> bool:
    with _LOCK:
        with get_db() as conn:
            cur = conn.execute("DELETE FROM settings WHERE key = ?", (key,))
            removed = cur.rowcount > 0
        if removed:
            invalidate_settings_cache()
        return removed


def set_setting(key: str, value: Any) -> dict[str, Any]:
    return update_settings({key: value})


_JSON_LIST_GAME_FIELDS = (
    "process_names",
    "window_keywords",
    "genres",
    "custom_tags",
    "auto_tags",
    "aliases",
    "launch_profiles",
    "dlcs",
)

# Columns fetched for slim list views (GET /api/games); omits 12 heavy/detail-only DB columns
# proven unused in frontend list views (detail & edit modals fetch canonical GET /api/games/{id}).
_SLIM_GAME_COLS = (
    "id, name, process_names, window_keywords, platform, genres, release_year, "
    "status, rating, capture_interval, auto_capture, cover_path, steam_appid, "
    "achievements_unlocked, achievements_total, rare_achievements, notes, "
    "created_at, updated_at, capture_in_background, capture_crop, cover_source, "
    "online_cover_path, platform_playtime_seconds, playtime_source, "
    "playtime_synced_at, use_platform_playtime, platform_last_played, platform_first_played, "
    "sub_platform, install_dir, launch_cmd, custom_tags, en_name, gc_score, "
    "gc_rarity, gc_confidence, gc_score_note, tag_source, aliases"
)


def _hydrate_game(row: sqlite3.Row, stats: dict | None = None, slim: bool = False) -> dict[str, Any]:
    d = dict(row)
    for field in _JSON_LIST_GAME_FIELDS:
        if field not in d:
            continue
        raw_v = d[field]
        if isinstance(raw_v, str):
            if not raw_v or raw_v == "[]":
                d[field] = []
            else:
                try:
                    d[field] = json.loads(raw_v)
                except Exception:
                    d[field] = []
        elif not raw_v:
            d[field] = []
    d["install_dir"] = str(d.get("install_dir") or "")
    d["launch_cmd"] = str(d.get("launch_cmd") or "")
    d["platform_first_played"] = str(d.get("platform_first_played") or "")
    d["gc_score_note"] = str(d.get("gc_score_note") or "")
    if not slim:
        d["description"] = str(d.get("description") or "")
        d["default_launch_id"] = str(d.get("default_launch_id") or "")
        d["official_intro"] = str(d.get("official_intro") or "")
        d["official_intro_source"] = str(d.get("official_intro_source") or "")
    # Deduplicate only accidentally repeated auto-import lines while preserving user multiline notes & prose verbatim
    raw_notes = str(d.get("notes") or "").strip()
    if raw_notes:
        if "由模拟器目录扫描导入" in raw_notes:
            raw_notes = re.sub(r"(由模拟器目录扫描导入（[^）]*）)(?:\s+\1)+", r"\1", raw_notes)
        lines_n = raw_notes.splitlines()
        if len(lines_n) > 1:
            dedup_lines: list[str] = []
            seen_auto: set[str] = set()
            for ln in lines_n:
                s_ln = ln.strip()
                if s_ln.startswith(("由模拟器目录扫描导入", "同步自 ", "来自 ")):
                    if s_ln in seen_auto:
                        continue
                    seen_auto.add(s_ln)
                dedup_lines.append(ln)
            d["notes"] = "\n".join(dedup_lines)
        else:
            d["notes"] = raw_notes
    d["auto_capture"] = bool(d["auto_capture"])
    d["capture_in_background"] = bool(d.get("capture_in_background", 0))
    d["use_platform_playtime"] = bool(d.get("use_platform_playtime", 1))
    d["platform_playtime_seconds"] = int(d.get("platform_playtime_seconds") or 0)
    d["playtime_source"] = str(d.get("playtime_source") or "")
    d["playtime_synced_at"] = str(d.get("playtime_synced_at") or "")
    d["platform_last_played"] = str(d.get("platform_last_played") or "")
    d["sub_platform"] = str(d.get("sub_platform") or "")
    crop = d.get("capture_crop")
    if isinstance(crop, str):
        if not crop or crop == "{}":
            d["capture_crop"] = {}
        else:
            try:
                d["capture_crop"] = json.loads(crop)
            except Exception:
                d["capture_crop"] = {}
    elif not crop:
        d["capture_crop"] = {}
    if stats:
        d.update(stats)
    d.setdefault("editions", [])
    d.setdefault("edition_count", len(d["editions"]))
    d.setdefault("sub_platforms", [d["sub_platform"]] if d["sub_platform"] else [])
    d.setdefault("all_platforms", [d["platform"]] if d.get("platform") else [])
    d.setdefault("platform_breakdown", [])
    return d


_PC_HOST_PLATFORMS = {
    "Steam", "GOG", "Epic Games", "Ubisoft", "EA App",
    "Battle.net", "WeGame", "模拟器", "Windows", "其它",
}


def _is_generic_pc_capture_source(label: str, folder_path: str) -> bool:
    lbl = (label or "").lower()
    fp = (folder_path or "").replace("/", "\\").lower()
    return ("game bar" in lbl) or ("\\videos\\captures" in fp)


def _compute_platform_breakdown(
    main_platform: str,
    editions: list[dict[str, Any]],
    rec_sec: int,
    plat_sec: int,
    playtime_source: str,
    use_plat: bool,
    src_plat_secs: dict[str, int] | None = None,
    main_sub_platform: str = "",
) -> tuple[list[dict[str, Any]], list[str], int]:
    """Compute per-platform (and emulator sub-platform) independent playtime breakdown + combined total.

    Ensures:
    - Each platform / sub-platform tracks its own independent hours (never blending Switch into Xbox!).
    - Multi-platform games (including Emulator & Handheld editions) expose every platform in `all_platforms`
      and `platform_breakdown`.
    - Total combined playtime sums distinct platforms cleanly without double counting.
    """
    main_p = (main_platform or "Windows").strip() or "Windows"
    main_sub = (main_sub_platform or "").strip()
    src_map = {str(k).strip(): max(0, int(v or 0)) for k, v in (src_plat_secs or {}).items() if str(k).strip()}

    by_key: dict[tuple[str, str], dict[str, Any]] = {}

    def _ensure(p: str, sub: str = "", src_lbl: str = "", cov: str = "") -> dict[str, Any]:
        k = (p, sub)
        if k not in by_key:
            by_key[k] = {"platform": p, "sub_platform": sub, "seconds": 0, "source": src_lbl or "", "cover_path": cov or ""}
        else:
            if src_lbl and not by_key[k]["source"]:
                by_key[k]["source"] = src_lbl
            if cov and not by_key[k].get("cover_path"):
                by_key[k]["cover_path"] = cov
        return by_key[k]

    if editions:
        for e in editions:
            ep = (e.get("platform") or main_p).strip() or main_p
            esub = (e.get("sub_platform") or "").strip()
            if not esub and ep == main_p and main_sub and ep not in ("模拟器", "掌机实机"):
                esub = main_sub
            entry = _ensure(ep, esub, e.get("source_label") or e.get("edition_label") or "", str(e.get("cover_path") or ""))
            entry["seconds"] += max(0, int(e.get("playtime_seconds") or 0))
        for sp, ssec in src_map.items():
            # Match existing platform entry (preferring empty sub_platform or first matching platform)
            matched = [v for (kp, _), v in by_key.items() if kp == sp]
            if matched:
                if ssec > matched[0]["seconds"]:
                    matched[0]["seconds"] = ssec
            else:
                _ensure(sp, "", "历史目录实录")["seconds"] = ssec
        # Preserve official main-platform playtime when an emulator/secondary edition was attached without seeding a main edition
        main_key = (main_p, main_sub)
        has_main_plat = any(kp == main_p for kp, _ in by_key)
        if use_plat and plat_sec > 0 and playtime_source != "多平台合计":
            if not has_main_plat:
                _ensure(main_p, main_sub, playtime_source or main_p)["seconds"] = plat_sec
            elif len(by_key) == 1 and main_key in by_key and plat_sec > by_key[main_key]["seconds"]:
                by_key[main_key]["seconds"] = plat_sec
                if playtime_source:
                    by_key[main_key]["source"] = playtime_source
        sum_sec = sum(x["seconds"] for x in by_key.values())
        if rec_sec > sum_sec:
            # Attribute excess local recorded sessions onto the main platform so breakdown sums match total_seconds
            _ensure(main_p, main_sub, "本机实录")["seconds"] += rec_sec - sum_sec
            sum_sec = rec_sec
        eff_sec = sum_sec
        breakdown = list(by_key.values())
        breakdown.sort(key=lambda x: (-x["seconds"], 0 if (x["platform"] == main_p and x["sub_platform"] == main_sub) else 1, x["platform"], x["sub_platform"]))
        all_plats: list[str] = []
        for x in breakdown:
            if x["platform"] not in all_plats:
                all_plats.append(x["platform"])
        if main_p not in all_plats:
            all_plats.insert(0, main_p)
        return breakdown, all_plats, eff_sec

    # No explicit editions: check if historical screenshot folders span multiple distinct platforms
    if len(src_map) > 1 or (src_map and any(k != main_p for k in src_map)):
        main_rec = src_map.get(main_p, 0)
        unattributed_rec = max(0, rec_sec - sum(src_map.values()))
        main_eff = max(main_rec + unattributed_rec, plat_sec if use_plat else 0)
        _ensure(main_p, main_sub, playtime_source if (use_plat and plat_sec > main_rec) else "本机/目录实录")["seconds"] = main_eff
        for sp, ssec in src_map.items():
            if sp == main_p:
                continue
            _ensure(sp, "", "历史目录实录")["seconds"] = ssec
        breakdown = list(by_key.values())
        breakdown.sort(key=lambda x: (-x["seconds"], 0 if x["platform"] == main_p else 1, x["platform"]))
        all_plats = []
        for x in breakdown:
            if x["platform"] not in all_plats:
                all_plats.append(x["platform"])
        eff_sec = sum(x["seconds"] for x in breakdown)
        return breakdown, all_plats, eff_sec

    eff_sec = max(rec_sec, plat_sec) if use_plat else rec_sec
    src_lbl = playtime_source if (use_plat and plat_sec > rec_sec and playtime_source) else ("本机实录" if rec_sec > 0 else playtime_source)
    return [{"platform": main_p, "sub_platform": main_sub, "seconds": eff_sec, "source": src_lbl}], [main_p], eff_sec


def _hydrate_edition(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["playtime_seconds"] = int(d.get("playtime_seconds") or 0)
    d["play_count"] = int(d.get("play_count") or 0)
    d["sub_platform"] = str(d.get("sub_platform") or "")
    d["platform"] = str(d.get("platform") or "模拟器")
    d["edition_label"] = str(d.get("edition_label") or "")
    d["emulator_name"] = str(d.get("emulator_name") or "")
    d["rom_path"] = str(d.get("rom_path") or "")
    d["region_tag"] = str(d.get("region_tag") or "")
    d["status"] = str(d.get("status") or "playing")
    d["last_played"] = str(d.get("last_played") or "")
    d["first_played"] = str(d.get("first_played") or "")
    d["save_path"] = str(d.get("save_path") or "")
    d["save_updated_at"] = str(d.get("save_updated_at") or "")
    d["progress_note"] = str(d.get("progress_note") or "")
    d["source_label"] = str(d.get("source_label") or "")
    d["cover_path"] = str(d.get("cover_path") or "")
    return d


def count_games_by_platform(platform: str) -> int:
    with get_db() as conn:
        row = conn.execute("SELECT COUNT(*) FROM games WHERE platform = ?", (platform,)).fetchone()
    return int(row[0] or 0) if row else 0


def get_all_game_ids() -> set[int]:
    with get_db() as conn:
        rows = conn.execute("SELECT id FROM games").fetchall()
    return {int(r[0]) for r in rows}


def get_steam_appid_names() -> dict[str, str]:
    with get_db() as conn:
        rows = conn.execute("SELECT steam_appid, name FROM games WHERE steam_appid != ''").fetchall()
    return {str(r["steam_appid"]).strip(): str(r["name"] or "") for r in rows if str(r["steam_appid"] or "").strip()}


def list_game_identities() -> list[dict[str, Any]]:
    """Lightweight projection of game identity columns for fast library scan deduplication."""
    with get_db() as conn:
        rows = conn.execute("SELECT id, name, en_name, aliases, install_dir, steam_appid, external_id FROM games").fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        try:
            als = json.loads(d.get("aliases") or "[]")
            d["aliases"] = als if isinstance(als, list) else []
        except Exception:
            d["aliases"] = []
        out.append(d)
    return out


def find_game_id_by_name(name: str) -> int | None:
    target = (name or "").strip().lower()
    if not target:
        return None
    with get_db() as conn:
        row = conn.execute("SELECT id FROM games WHERE LOWER(TRIM(name)) = ? LIMIT 1", (target,)).fetchone()
    return int(row["id"]) if row else None


def get_smart_organize_stats() -> dict[str, Any]:
    """Compute library organization statistics & per-option missing counts in a single fast SQL scan."""
    from datetime import datetime
    import time as _time
    from app.config import is_demo_or_trial_game
    from app import game_launcher, ratings as _rt

    settings = get_all_settings()
    hide_demos = bool(settings.get("hide_demo_games", True))
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, name, en_name, platform, sub_platform, release_year,
                   tag_source, custom_tags, gc_rarity, gc_score_note, rating_updated_at,
                   aliases, description, steam_appid, launch_cmd, launch_profiles, install_dir
            FROM games
            """
        ).fetchall()
        r_by_gid: dict[int, list[dict[str, Any]]] = {}
        for rr in conn.execute("SELECT game_id, source, score100, method, is_manual FROM game_ratings WHERE score100 IS NOT NULL").fetchall():
            d = dict(rr)
            d["is_manual"] = bool(d.get("is_manual"))
            r_by_gid.setdefault(int(d["game_id"]), []).append(d)
        rom_gids: set[int] = {
            int(er[0])
            for er in conn.execute("SELECT DISTINCT game_id FROM game_editions WHERE rom_path IS NOT NULL AND TRIM(rom_path) != ''").fetchall()
        }

    cutoff = _time.time() - 30 * 86400
    by_src: dict[str, int] = {}
    total = 0
    rated = 0
    aliased = 0
    described = 0
    miss_ratings_unrated = 0
    miss_ratings_enrich = 0
    miss_ratings_stale = 0
    miss_tags = 0
    miss_aliases = 0
    miss_descriptions = 0
    miss_launch = 0
    launchable_total = 0

    for r in rows:
        name = str(r["name"] or "")
        if hide_demos and is_demo_or_trial_game(name):
            continue
        gid = int(r["id"])
        total += 1
        src = str(r["tag_source"] or "")
        ct_raw = str(r["custom_tags"] or "").strip()
        if not src and ct_raw and ct_raw != "[]":
            src = "ai"
        by_src[src or "none"] = by_src.get(src or "none", 0) + 1
        if src not in ("ai", "manual"):
            miss_tags += 1

        if r["gc_rarity"]:
            rated += 1
        else:
            miss_ratings_unrated += 1

        al_raw = str(r["aliases"] or "").strip()
        try:
            al_list = json.loads(al_raw) if al_raw and al_raw.startswith("[") else []
        except Exception:
            al_list = []
        if al_list:
            aliased += 1
        else:
            miss_aliases += 1

        if str(r["description"] or "").strip():
            described += 1
        else:
            miss_descriptions += 1

        # Exact match with ratings._needs_ai_enrichment + 30d freshness check
        g_lite = {
            "id": gid,
            "name": name,
            "en_name": r["en_name"] or "",
            "aliases": al_list,
            "platform": r["platform"] or "",
            "sub_platform": r["sub_platform"] or "",
            "release_year": r["release_year"],
            "gc_score_note": r["gc_score_note"] or "",
        }
        needs_ai, _ = _rt._needs_ai_enrichment(g_lite, ratings_list=r_by_gid.get(gid, []))
        if needs_ai:
            miss_ratings_enrich += 1

        ts = str(r["rating_updated_at"] or "")
        is_fresh = False
        if ts:
            try:
                is_fresh = datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S").timestamp() > cutoff
            except Exception:
                is_fresh = False
        if not is_fresh:
            miss_ratings_stale += 1

        if game_launcher.is_platform_launchable(g_lite):
            launchable_total += 1
            lp_raw = str(r["launch_profiles"] or "").strip()
            has_launch = bool(
                str(r["launch_cmd"] or "").strip()
                or (lp_raw and lp_raw != "[]")
                or str(r["install_dir"] or "").strip()
                or str(r["steam_appid"] or "").strip()
                or (gid in rom_gids)
            )
            if not has_launch:
                miss_launch += 1

    return {
        "total": total,
        "tags": by_src,
        "rated": rated,
        "aliased": aliased,
        "described": described,
        "launchable_total": launchable_total,
        "missing": {
            "ratings_unrated": miss_ratings_unrated,
            "ratings_enrich": miss_ratings_enrich,
            "ratings_stale": miss_ratings_stale,
            "tags": miss_tags,
            "aliases": miss_aliases,
            "descriptions": miss_descriptions,
            "launch": miss_launch,
        },
    }


def list_games(slim: bool = False) -> list[dict[str, Any]]:
    sel_cols = _SLIM_GAME_COLS if slim else "*"
    with get_db() as conn:
        rows = conn.execute(f"SELECT {sel_cols} FROM games").fetchall()
        stat_rows = conn.execute(
            """
            SELECT game_id,
                   COUNT(*) AS session_count,
                   COALESCE(SUM(duration_seconds), 0) AS total_seconds,
                   MAX(started_at) AS last_played_at,
                   MIN(started_at) AS first_played_at
            FROM sessions
            GROUP BY game_id
            """
        ).fetchall()
        shot_rows = conn.execute(
            """
            SELECT game_id,
                   COUNT(*) AS screenshot_count,
                   SUM(CASE WHEN is_highlight = 1 THEN 1 ELSE 0 END) AS highlight_count,
                   COALESCE(
                       MAX(CASE WHEN is_highlight = 1 THEN id END),
                       MAX(CASE WHEN is_ai_picked = 1 THEN id END),
                       MAX(id)
                   ) AS fallback_shot_id
            FROM screenshots
            GROUP BY game_id
            """
        ).fetchall()
        rev_rows = conn.execute(
            "SELECT game_id, COUNT(*) AS review_count FROM reviews GROUP BY game_id"
        ).fetchall()
        ed_rows = conn.execute(
            "SELECT * FROM game_editions ORDER BY playtime_seconds DESC, id ASC"
        ).fetchall()
        src_plat_rows = conn.execute(
            """
            SELECT s.game_id, ss.platform, ss.label, ss.folder_path, COALESCE(SUM(s.duration_seconds), 0) AS sec
            FROM sessions s
            JOIN screenshot_sources ss ON s.source_id = ss.id
            WHERE ss.is_builtin = 0 AND ss.platform IS NOT NULL AND ss.platform != ''
            GROUP BY s.game_id, ss.id
            """
        ).fetchall()

    # Perform hydration and filesystem installed-flag checks OUTSIDE the global SQLite lock!
    s_map = {
        r["game_id"]: (
            r["session_count"],
            int(r["total_seconds"] or 0),
            r["last_played_at"] or "",
            r["first_played_at"] or "",
        )
        for r in stat_rows
    }
    sh_map = {r["game_id"]: (r["screenshot_count"], r["highlight_count"] or 0, r["fallback_shot_id"]) for r in shot_rows}
    r_map = {r["game_id"]: r["review_count"] for r in rev_rows}
    ed_map: dict[int, list[dict[str, Any]]] = {}
    for er in ed_rows:
        ed_map.setdefault(int(er["game_id"]), []).append(_hydrate_edition(er))
    sp_raw: dict[int, list[tuple[str, str, str, int]]] = {}
    for spr in src_plat_rows:
        sp_raw.setdefault(int(spr["game_id"]), []).append(
            (str(spr["platform"]), str(spr["label"] or ""), str(spr["folder_path"] or ""), int(spr["sec"] or 0))
        )

    result = []
    for row in rows:
        gid = row["id"]
        main_plat = str(row["platform"] or "Windows")
        sp_list = sp_raw.get(gid)
        sp_dict: dict[str, int] = {}
        if sp_list:
            for splat, slbl, sfp, ssec in sp_list:
                eff_p = main_plat if (_is_generic_pc_capture_source(slbl, sfp) and main_plat in _PC_HOST_PLATFORMS) else splat
                sp_dict[eff_p] = sp_dict.get(eff_p, 0) + ssec
        editions = ed_map.get(gid, [])
        s_info = s_map.get(gid)
        if s_info is not None:
            sess_cnt, rec_sec, local_lp, local_fp = s_info
        else:
            sess_cnt, rec_sec, local_lp, local_fp = 0, 0, "", ""
        sh_info = sh_map.get(gid)
        if sh_info is not None:
            sh_cnt, hl_cnt, fb_shot = sh_info
        else:
            sh_cnt, hl_cnt, fb_shot = 0, 0, None
        plat_sec = int(row["platform_playtime_seconds"] or 0)
        ed_sec = sum(int(e["playtime_seconds"] or 0) for e in editions) if editions else 0
        use_plat = bool(row["use_platform_playtime"]) if row["use_platform_playtime"] is not None else True
        row_sub = str(row["sub_platform"] or "")
        breakdown, all_plats, eff_sec = _compute_platform_breakdown(
            main_platform=main_plat,
            editions=editions,
            rec_sec=rec_sec,
            plat_sec=plat_sec,
            playtime_source=str(row["playtime_source"] or ""),
            use_plat=use_plat,
            src_plat_secs=sp_dict,
            main_sub_platform=row_sub,
        )
        plat_lp = str(row["platform_last_played"] or "")
        ed_lp = max((e["last_played"] for e in editions if e.get("last_played")), default="") if editions else ""
        best_lp = max((x for x in (local_lp, plat_lp, ed_lp) if x), default="")
        plat_fp = str(row["platform_first_played"] or "")
        ed_fp = min((e["first_played"] for e in editions if e.get("first_played")), default="") if editions else ""
        best_fp = min((x for x in (local_fp, plat_fp, ed_fp) if x), default="")

        sub_plats: list[str] = []
        if row_sub:
            sub_plats.append(row_sub)
        for e in editions:
            sp = e.get("sub_platform") or ""
            if sp and sp not in sub_plats:
                sub_plats.append(sp)

        inst_local, inst_pc, inst_rom = _compute_installed_flags(
            str(row["install_dir"] or ""),
            str(row["launch_cmd"] or ""),
            editions,
        )
        st: dict[str, Any] = {
            "session_count": sess_cnt,
            "recorded_seconds": rec_sec,
            "total_seconds": eff_sec,
            "last_played_at": best_lp,
            "first_played_at": best_fp,
            "screenshot_count": sh_cnt,
            "highlight_count": hl_cnt,
            "fallback_shot_id": fb_shot,
            "review_count": r_map.get(gid, 0),
            "editions": editions,
            "edition_count": len(editions),
            "sub_platforms": sub_plats,
            "all_platforms": all_plats,
            "platform_breakdown": breakdown,
            "installed_local": inst_local,
            "installed_pc": inst_pc,
            "installed_rom": inst_rom,
        }
        if not slim:
            st["editions_playtime_seconds"] = ed_sec
        result.append(_hydrate_game(row, st, slim=slim))
    result.sort(key=lambda x: (x["last_played_at"] or x["updated_at"]), reverse=True)
    return result


def get_game(game_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM games WHERE id = ?", (game_id,)).fetchone()
        if not row:
            return None
        s = conn.execute(
            """
            SELECT COUNT(*) AS session_count,
                   COALESCE(SUM(duration_seconds), 0) AS total_seconds,
                   MAX(started_at) AS last_played_at,
                   MIN(started_at) AS first_played_at
            FROM sessions WHERE game_id = ?
            """,
            (game_id,),
        ).fetchone()
        sh = conn.execute(
            """
            SELECT COUNT(*) AS screenshot_count,
                   SUM(CASE WHEN is_highlight = 1 THEN 1 ELSE 0 END) AS highlight_count,
                   COALESCE(
                       MAX(CASE WHEN is_highlight = 1 THEN id END),
                       MAX(CASE WHEN is_ai_picked = 1 THEN id END),
                       MAX(id)
                   ) AS fallback_shot_id
            FROM screenshots WHERE game_id = ?
            """,
            (game_id,),
        ).fetchone()
        rc = conn.execute("SELECT COUNT(*) FROM reviews WHERE game_id = ?", (game_id,)).fetchone()[0]
        ed_rows = conn.execute(
            "SELECT * FROM game_editions WHERE game_id = ? ORDER BY playtime_seconds DESC, id ASC",
            (game_id,),
        ).fetchall()
        src_plat_rows = conn.execute(
            """
            SELECT ss.platform, ss.label, ss.folder_path, COALESCE(SUM(s.duration_seconds), 0) AS sec
            FROM sessions s
            JOIN screenshot_sources ss ON s.source_id = ss.id
            WHERE s.game_id = ? AND ss.is_builtin = 0 AND ss.platform IS NOT NULL AND ss.platform != ''
            GROUP BY ss.id
            """,
            (game_id,),
        ).fetchall()
        main_plat = str(row["platform"] or "Windows")
        sp_dict: dict[str, int] = {}
        for spr in src_plat_rows:
            splat = str(spr["platform"])
            eff_p = (
                main_plat
                if (_is_generic_pc_capture_source(str(spr["label"] or ""), str(spr["folder_path"] or "")) and main_plat in _PC_HOST_PLATFORMS)
                else splat
            )
            sp_dict[eff_p] = sp_dict.get(eff_p, 0) + int(spr["sec"] or 0)
        editions = [_hydrate_edition(er) for er in ed_rows]
        rec_sec = int(s["total_seconds"] or 0)
        plat_sec = int(row["platform_playtime_seconds"] or 0)
        ed_sec = sum(int(e["playtime_seconds"] or 0) for e in editions)
        use_plat = bool(row["use_platform_playtime"]) if row["use_platform_playtime"] is not None else True
        breakdown, all_plats, eff_sec = _compute_platform_breakdown(
            main_platform=main_plat,
            editions=editions,
            rec_sec=rec_sec,
            plat_sec=plat_sec,
            playtime_source=str(row["playtime_source"] or ""),
            use_plat=use_plat,
            src_plat_secs=sp_dict,
            main_sub_platform=str(row["sub_platform"] or ""),
        )
        local_lp = s["last_played_at"] or ""
        plat_lp = str(row["platform_last_played"] or "")
        ed_lp = max((e["last_played"] for e in editions if e.get("last_played")), default="")
        best_lp = max((x for x in (local_lp, plat_lp, ed_lp) if x), default="")
        local_fp = s["first_played_at"] or ""
        plat_fp = str(row["platform_first_played"] or "")
        ed_fp = min((e["first_played"] for e in editions if e.get("first_played")), default="")
        best_fp = min((x for x in (local_fp, plat_fp, ed_fp) if x), default="")

        sub_plats: list[str] = []
        if row["sub_platform"]:
            sub_plats.append(str(row["sub_platform"]))
        for e in editions:
            sp = e.get("sub_platform") or ""
            if sp and sp not in sub_plats:
                sub_plats.append(sp)

        inst_local, inst_pc, inst_rom = _compute_installed_flags(
            str(row["install_dir"] or ""),
            str(row["launch_cmd"] or ""),
            editions,
        )
        return _hydrate_game(
            row,
            {
                "session_count": s["session_count"],
                "recorded_seconds": rec_sec,
                "editions_playtime_seconds": ed_sec,
                "total_seconds": eff_sec,
                "last_played_at": best_lp,
                "first_played_at": best_fp,
                "screenshot_count": sh["screenshot_count"],
                "highlight_count": sh["highlight_count"] or 0,
                "fallback_shot_id": sh["fallback_shot_id"],
                "review_count": rc,
                "editions": editions,
                "edition_count": len(editions),
                "sub_platforms": sub_plats,
                "all_platforms": all_plats,
                "platform_breakdown": breakdown,
                "installed_local": inst_local,
                "installed_pc": inst_pc,
                "installed_rom": inst_rom,
            },
        )


def create_game(data: dict[str, Any]) -> dict[str, Any]:
    ts = now_iso()
    proc = [p.strip().lower() for p in data.get("process_names", []) if str(p).strip()]
    kw = [k.strip() for k in data.get("window_keywords", []) if str(k).strip()]
    genres = [g.strip() for g in data.get("genres", []) if str(g).strip()]
    interval = data.get("capture_interval")
    if interval in ("", None, 0):
        interval = recommended_capture_interval(
            name=str(data.get("name") or ""),
            process_names=proc,
            genres=genres,
        )
    else:
        interval = max(3, int(interval))
    rel_year = data.get("release_year")
    rel_year = int(rel_year) if rel_year not in ("", None) else None
    rating = data.get("rating")
    rating = float(rating) if rating not in ("", None) else None

    crop = data.get("capture_crop")
    if not isinstance(crop, dict):
        crop = {}

    cov_p = data.get("cover_path") or ""
    cov_src = str(data.get("cover_source") or ("local" if cov_p else ""))
    online_cov = str(data.get("online_cover_path") or "")
    aliases = [str(a).strip() for a in (data.get("aliases") or []) if str(a).strip()][:16]
    install_dir = str(data.get("install_dir") or "").strip()
    launch_cmd = str(data.get("launch_cmd") or "").strip()
    en_name = str(data.get("en_name") or "").strip()

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO games (
                name, en_name, aliases, process_names, window_keywords, platform, sub_platform, genres, release_year,
                status, rating, capture_interval, auto_capture, capture_in_background,
                capture_crop, cover_path, cover_source, online_cover_path, steam_appid, external_id,
                install_dir, launch_cmd,
                achievements_unlocked, achievements_total, rare_achievements, notes,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                data["name"].strip(),
                en_name,
                json.dumps(aliases, ensure_ascii=False),
                json.dumps(proc, ensure_ascii=False),
                json.dumps(kw, ensure_ascii=False),
                data.get("platform") or "Windows",
                str(data.get("sub_platform") or ""),
                json.dumps(genres, ensure_ascii=False),
                rel_year,
                data.get("status") or "playing",
                rating,
                interval,
                1 if data.get("auto_capture", True) else 0,
                1 if data.get("capture_in_background", False) else 0,
                json.dumps(crop, ensure_ascii=False),
                cov_p,
                cov_src,
                online_cov,
                str(data.get("steam_appid") or ""),
                str(data.get("external_id") or ""),
                install_dir,
                launch_cmd,
                int(data.get("achievements_unlocked") or 0),
                int(data.get("achievements_total") or 0),
                int(data.get("rare_achievements") or 0),
                data.get("notes") or "",
                ts,
                ts,
            ),
        )
        gid = cur.lastrowid
    return get_game(gid)  # type: ignore


def update_game(game_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields = []
    values = []
    for k in (
        "name",
        "platform",
        "sub_platform",
        "status",
        "cover_path",
        "cover_source",
        "online_cover_path",
        "steam_appid",
        "external_id",
        "notes",
        "description",
        "achievements_unlocked",
        "achievements_total",
        "rare_achievements",
        "platform_playtime_seconds",
        "playtime_source",
        "playtime_synced_at",
        "platform_last_played",
        "platform_first_played",
        "install_dir",
        "launch_cmd",
        "default_launch_id",
        "en_name",
        "gc_score_note",
        "gc_ai_adjust",
        "tag_source",
    ):
        if k in patch:
            fields.append(f"{k} = ?")
            values.append(patch[k])
    if "use_platform_playtime" in patch:
        fields.append("use_platform_playtime = ?")
        values.append(1 if patch["use_platform_playtime"] else 0)
    if "cover_path" in patch and "cover_source" not in patch:
        fields.append("cover_source = ?")
        values.append("local" if patch["cover_path"] else "")
    if "capture_in_background" in patch:
        fields.append("capture_in_background = ?")
        values.append(1 if patch["capture_in_background"] else 0)
    if "capture_crop" in patch:
        crop = patch["capture_crop"] if isinstance(patch["capture_crop"], dict) else {}
        fields.append("capture_crop = ?")
        values.append(json.dumps(crop, ensure_ascii=False))
    if "process_names" in patch:
        proc = [p.strip().lower() for p in patch["process_names"] if str(p).strip()]
        fields.append("process_names = ?")
        values.append(json.dumps(proc, ensure_ascii=False))
    if "window_keywords" in patch:
        kw = [k.strip() for k in patch["window_keywords"] if str(k).strip()]
        fields.append("window_keywords = ?")
        values.append(json.dumps(kw, ensure_ascii=False))
    if "genres" in patch:
        genres = [g.strip() for g in patch["genres"] if str(g).strip()]
        fields.append("genres = ?")
        values.append(json.dumps(genres, ensure_ascii=False))
    if "dlcs" in patch:
        seen_d: list[str] = []
        seen_k: set[str] = set()
        for item in (patch["dlcs"] or []):
            s = str(item or "").strip()
            if s and s.lower() not in seen_k:
                seen_k.add(s.lower())
                seen_d.append(s)
        fields.append("dlcs = ?")
        values.append(json.dumps(seen_d[:80], ensure_ascii=False))
    if "custom_tags" in patch:
        ctags = []
        for t in (patch["custom_tags"] or []):
            s = str(t or "").strip().lstrip("#")
            if s and s not in ctags:
                ctags.append(s[:24])
        fields.append("custom_tags = ?")
        values.append(json.dumps(ctags[:20], ensure_ascii=False))
    if "launch_profiles" in patch:
        profs = patch["launch_profiles"] if isinstance(patch["launch_profiles"], list) else []
        fields.append("launch_profiles = ?")
        values.append(json.dumps(profs[:20], ensure_ascii=False))
    if "capture_interval" in patch:
        v = patch["capture_interval"]
        v = None if v in ("", None, 0) else max(3, int(v))
        fields.append("capture_interval = ?")
        values.append(v)
    if "auto_capture" in patch:
        fields.append("auto_capture = ?")
        values.append(1 if patch["auto_capture"] else 0)
    if "release_year" in patch:
        v = patch["release_year"]
        fields.append("release_year = ?")
        values.append(int(v) if v not in ("", None) else None)
    if "rating" in patch:
        v = patch["rating"]
        fields.append("rating = ?")
        values.append(float(v) if v not in ("", None) else None)

    fields.append("updated_at = ?")
    values.append(now_iso())
    values.append(game_id)
    with get_db() as conn:
        cur = conn.execute(f"UPDATE games SET {', '.join(fields)} WHERE id = ?", values)
        if cur.rowcount == 0:
            return None
    return get_game(game_id)


def _canon_name_key(name: str) -> str:
    s = (name or "").strip().lower().replace("™", "").replace("®", "").replace("©", "")
    return re.sub(r"[\s_\-:：·'’\".,!?()\[\]【】（）/\\]+", "", s)


def _game_platform_family(platform: str, sub_platform: str = "") -> str:
    sub = (sub_platform or "").strip().lower()
    pl = (platform or "").strip().lower()
    if sub and ("模拟" in pl or "掌机" in pl or not pl):
        return f"emu:{sub}"
    if not pl or pl == "windows":
        return "pc_generic"
    if "switch" in pl or "ns" in pl:
        return "switch"
    if "playstation" in pl or pl in ("ps", "ps4", "ps5"):
        return "playstation"
    if "xbox" in pl or "xgp" in pl:
        return "xbox"
    if "steam" in pl:
        return "steam"
    if "gog" in pl:
        return "gog"
    if "epic" in pl:
        return "epic"
    if "ubisoft" in pl or "育碧" in pl:
        return "ubisoft"
    if "ea" in pl:
        return "ea"
    if "模拟" in pl:
        return "emulator"
    if "掌机" in pl:
        return "handheld"
    return pl


_PC_STORE_FAMILIES = {"pc_generic", "steam", "gog", "epic", "ubisoft", "ea"}


def find_or_create_game(data: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Thread-safe atomic game lookup/creation by steam_appid or (canonical name + platform family).

    Strictly keeps different platform versions separate (e.g. Switch vs 3DS vs PlayStation vs Steam vs PS2),
    while preventing duplicate game rows when concurrent directory scans hit the same platform.
    Returns (game_dict, created_bool).
    """
    name = str(data.get("name") or "").strip() or "未命名游戏"
    appid = str(data.get("steam_appid") or "").strip()
    req_fam = _game_platform_family(str(data.get("platform") or ""), str(data.get("sub_platform") or ""))
    key_l = name.lower()
    key_c = _canon_name_key(name)

    with _LOCK:
        matched_id: int | None = None
        with get_db() as conn:
            if appid:
                app_hit = conn.execute("SELECT id FROM games WHERE steam_appid = ? LIMIT 1", (appid,)).fetchone()
                if app_hit:
                    matched_id = int(app_hit["id"])
            if matched_id is None:
                rows = conn.execute("SELECT id, name, steam_appid, platform, sub_platform FROM games").fetchall()
                for r in rows:
                    if appid and r["steam_appid"] and str(r["steam_appid"]).strip() == appid:
                        matched_id = int(r["id"])
                        break
                    row_fam = _game_platform_family(str(r["platform"] or ""), str(r["sub_platform"] or ""))
                    same_plat = (row_fam == req_fam) or (
                        (req_fam == "pc_generic" and row_fam in _PC_STORE_FAMILIES)
                        or (row_fam == "pc_generic" and req_fam in _PC_STORE_FAMILIES)
                    )
                    if not same_plat:
                        continue
                    rn = (r["name"] or "").strip()
                    if rn.lower() == key_l:
                        matched_id = int(r["id"])
                        break
                    if key_c and _canon_name_key(rn) == key_c:
                        matched_id = int(r["id"])
                        break
        if matched_id is not None:
            return get_game(matched_id), False  # type: ignore
        return create_game(data), True


def delete_game(game_id: int) -> bool:
    with get_db() as conn:
        conn.execute("DELETE FROM game_visual_digests WHERE game_id = ?", (game_id,))
        cur = conn.execute("DELETE FROM games WHERE id = ?", (game_id,))
        return cur.rowcount > 0


def list_game_editions(game_id: int) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM game_editions WHERE game_id = ? ORDER BY playtime_seconds DESC, id ASC",
            (game_id,),
        ).fetchall()
    return [_hydrate_edition(r) for r in rows]


def get_game_edition(edition_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM game_editions WHERE id = ?", (edition_id,)).fetchone()
    return _hydrate_edition(row) if row else None


def upsert_game_edition(game_id: int, data: dict[str, Any]) -> dict[str, Any]:
    """Create or update an edition under `game_id`, deduplicating by rom_path or (platform, sub_platform, edition_label)."""
    ts = now_iso()
    plat = str(data.get("platform") or "模拟器").strip()
    sub = str(data.get("sub_platform") or "").strip()
    lbl = str(data.get("edition_label") or "").strip()
    if not lbl:
        lbl = f"{sub or plat} 版"
    rom_p = str(data.get("rom_path") or "").strip()
    fhash = str(data.get("file_hash") or "").strip()
    emu = str(data.get("emulator_name") or "").strip()
    reg = str(data.get("region_tag") or "").strip()
    status = str(data.get("status") or "playing").strip()
    pt = max(0, int(data.get("playtime_seconds") or 0))
    pc = max(0, int(data.get("play_count") or 0))
    lp = str(data.get("last_played") or "").strip()
    save_p = str(data.get("save_path") or "").strip()
    save_t = str(data.get("save_updated_at") or "").strip()
    pnote = str(data.get("progress_note") or "").strip()
    src_l = str(data.get("source_label") or "").strip()

    with get_db() as conn:
        existing = None
        if rom_p:
            existing = conn.execute(
                "SELECT * FROM game_editions WHERE game_id = ? AND LOWER(rom_path) = LOWER(?) LIMIT 1",
                (game_id, rom_p),
            ).fetchone()
        if not existing:
            cand = conn.execute(
                """
                SELECT * FROM game_editions
                WHERE game_id = ? AND LOWER(platform) = LOWER(?) AND LOWER(sub_platform) = LOWER(?) AND LOWER(edition_label) = LOWER(?)
                LIMIT 1
                """,
                (game_id, plat, sub, lbl),
            ).fetchone()
            if cand is not None:
                cand_rom = str(cand["rom_path"] or "").strip()
                cand_src = str(cand["source_label"] or "").strip()
                cand_is_peg = ("天马" in cand_src) or ("pegasus" in cand_rom.lower())
                new_is_peg = ("天马" in src_l) or ("pegasus" in rom_p.lower())
                if rom_p and cand_rom and rom_p.lower() != cand_rom.lower() and cand_is_peg != new_is_peg:
                    # Keep Pegasus G and standalone emulator ROMs as separate editions so neither overwrites the other
                    if new_is_peg and "天马" not in lbl:
                        lbl = f"{lbl} · 天马G"
                    existing = None
                else:
                    existing = cand
        if existing:
            eid = int(existing["id"])
            new_pt = max(int(existing["playtime_seconds"] or 0), pt)
            new_pc = max(int(existing["play_count"] or 0), pc)
            new_lp = max(str(existing["last_played"] or ""), lp)
            new_save = save_p or str(existing["save_path"] or "")
            new_save_t = max(str(existing["save_updated_at"] or ""), save_t)
            new_emu = emu or str(existing["emulator_name"] or "")
            new_rom = rom_p or str(existing["rom_path"] or "")
            new_reg = reg or str(existing["region_tag"] or "")
            new_note = str(existing["progress_note"] or "") or pnote
            new_src = str(existing["source_label"] or "") or src_l
            conn.execute(
                """
                UPDATE game_editions
                SET emulator_name = ?, rom_path = ?, file_hash = ?, region_tag = ?,
                    playtime_seconds = ?, play_count = ?, last_played = ?,
                    save_path = ?, save_updated_at = ?, progress_note = ?, source_label = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    new_emu, new_rom, fhash or str(existing["file_hash"] or ""), new_reg,
                    new_pt, new_pc, new_lp, new_save, new_save_t, new_note, new_src, ts, eid,
                ),
            )
            row = conn.execute("SELECT * FROM game_editions WHERE id = ?", (eid,)).fetchone()
        else:
            cur = conn.execute(
                """
                INSERT INTO game_editions (
                    game_id, edition_label, platform, sub_platform, emulator_name, rom_path, file_hash,
                    region_tag, status, playtime_seconds, play_count, last_played,
                    save_path, save_updated_at, progress_note, source_label, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    game_id, lbl, plat, sub, emu, rom_p, fhash,
                    reg, status, pt, pc, lp, save_p, save_t, pnote, src_l, ts, ts,
                ),
            )
            row = conn.execute("SELECT * FROM game_editions WHERE id = ?", (cur.lastrowid,)).fetchone()
        conn.execute("UPDATE games SET updated_at = ? WHERE id = ?", (ts, game_id))
    return _hydrate_edition(row)  # type: ignore


def update_game_edition(edition_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields = []
    values = []
    for k in (
        "edition_label",
        "platform",
        "sub_platform",
        "emulator_name",
        "rom_path",
        "region_tag",
        "status",
        "last_played",
        "first_played",
        "save_path",
        "save_updated_at",
        "progress_note",
        "source_label",
        "cover_path",
    ):
        if k in patch:
            fields.append(f"{k} = ?")
            values.append(str(patch[k] or ""))
    for ik in ("playtime_seconds", "play_count"):
        if ik in patch and patch[ik] is not None:
            fields.append(f"{ik} = ?")
            values.append(max(0, int(patch[ik])))
    if not fields:
        return get_game_edition(edition_id)
    ts = now_iso()
    fields.append("updated_at = ?")
    values.append(ts)
    values.append(edition_id)
    with get_db() as conn:
        cur = conn.execute(f"UPDATE game_editions SET {', '.join(fields)} WHERE id = ?", values)
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM game_editions WHERE id = ?", (edition_id,)).fetchone()
        if row:
            conn.execute("UPDATE games SET updated_at = ? WHERE id = ?", (ts, row["game_id"]))
    return _hydrate_edition(row) if row else None


def delete_game_edition(edition_id: int) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM game_editions WHERE id = ?", (edition_id,))
        return cur.rowcount > 0


def add_edition_session_time(edition_id: int, delta_seconds: int, last_played: str | None = None) -> None:
    if delta_seconds <= 0:
        return
    ts = now_iso()
    lp = last_played or ts
    with get_db() as conn:
        conn.execute(
            """
            UPDATE game_editions
            SET playtime_seconds = playtime_seconds + ?,
                play_count = play_count + 1,
                last_played = CASE WHEN last_played < ? THEN ? ELSE last_played END,
                updated_at = ?
            WHERE id = ?
            """,
            (int(delta_seconds), lp, lp, ts, edition_id),
        )


def split_game_edition(edition_id: int) -> dict[str, Any]:
    """Detach an edition back into its own standalone game card, preserving its status, playtime & tagged sessions."""
    ed = get_game_edition(edition_id)
    if not ed:
        raise ValueError("未找到要拆分的版本")
    origin = get_game(int(ed["game_id"]))
    if not origin:
        raise ValueError("未找到原所属游戏")

    new_name = origin["name"]
    if ed["edition_label"] and ed["edition_label"].lower() not in new_name.lower():
        new_name = f"{origin['name']} ({ed['edition_label']})"

    new_game = create_game(
        {
            "name": new_name,
            "platform": ed["platform"] or "模拟器",
            "sub_platform": ed["sub_platform"] or "",
            "status": ed["status"] or "playing",
            "genres": origin.get("genres") or [],
            "release_year": origin.get("release_year"),
            "cover_path": origin.get("cover_path") or "",
            "cover_source": origin.get("cover_source") or "",
            "online_cover_path": origin.get("online_cover_path") or "",
            "auto_capture": origin.get("auto_capture", True),
            "notes": ed.get("progress_note") or "",
        }
    )
    new_gid = int(new_game["id"])
    with get_db() as conn:
        if ed["playtime_seconds"] > 0:
            conn.execute(
                """
                UPDATE games
                SET platform_playtime_seconds = ?, playtime_source = ?, platform_last_played = ?
                WHERE id = ?
                """,
                (ed["playtime_seconds"], ed["source_label"] or ed["edition_label"], ed["last_played"], new_gid),
            )
        # Reassign any sessions explicitly linked to this edition (subquery avoids SQLite 999 variable limit)
        conn.execute(
            "UPDATE screenshots SET game_id = ? WHERE session_id IN (SELECT id FROM sessions WHERE edition_id = ?)",
            (new_gid, edition_id),
        )
        conn.execute(
            "UPDATE sessions SET game_id = ?, edition_id = NULL WHERE edition_id = ?",
            (new_gid, edition_id),
        )
        # Keep the edition metadata attached if it had a ROM path/save path
        if ed["rom_path"] or ed["save_path"]:
            conn.execute("UPDATE game_editions SET game_id = ? WHERE id = ?", (new_gid, edition_id))
        else:
            conn.execute("DELETE FROM game_editions WHERE id = ?", (edition_id,))
        conn.execute("DELETE FROM game_visual_digests WHERE game_id = ?", (origin["id"],))
    return {"ok": True, "new_game": get_game(new_gid), "origin_game": get_game(origin["id"])}


def merge_games(
    source_game_id: int,
    target_game_id: int,
    as_edition: bool | None = None,
) -> dict[str, Any]:
    """Merge `source_game_id` into `target_game_id` (optionally preserving independent per-edition progress)."""
    if source_game_id == target_game_id:
        raise ValueError("不能将游戏合并到自身")
    with get_db() as conn:
        return _merge_games_in_tx(conn, source_game_id, target_game_id, as_edition=as_edition)


def _merge_games_in_tx(
    conn: sqlite3.Connection,
    source_game_id: int,
    target_game_id: int,
    as_edition: bool | None = None,
) -> dict[str, Any]:
    src = get_game(source_game_id)
    dst = get_game(target_game_id)
    if not src or not dst:
        raise ValueError("未找到待合并的游戏")

    # Auto-enable multi-edition preservation when merging distinct platforms/sub-platforms or existing multi-edition games
    if as_edition is None:
        diff_plat = (
            (src.get("platform") or "").lower() != (dst.get("platform") or "").lower()
            or (src.get("sub_platform") or "").lower() != (dst.get("sub_platform") or "").lower()
        )
        as_edition = diff_plat or bool(src.get("editions")) or bool(dst.get("editions"))

    def _union(a: list, b: list) -> list:
        seen = []
        for item in [*(a or []), *(b or [])]:
            if item and item not in seen:
                seen.append(item)
        return seen

    merged_procs = _union(dst["process_names"], src["process_names"])
    merged_kws = _union(dst["window_keywords"], src["window_keywords"])
    merged_genres = _union(dst["genres"], src["genres"])
    merged_dlcs = _union(dst.get("dlcs") or [], src.get("dlcs") or [])
    merged_notes = "\n".join(x for x in (dst.get("notes", "").strip(), src.get("notes", "").strip()) if x)
    dst_lp = max(str(dst.get("platform_last_played") or ""), str(dst.get("last_played_at") or ""))
    src_lp = max(str(src.get("platform_last_played") or ""), str(src.get("last_played_at") or ""))
    dst_is_manual_cov = dst.get("cover_source") == "manual" and bool(dst.get("cover_path"))
    src_is_manual_cov = src.get("cover_source") == "manual" and bool(src.get("cover_path"))
    src_has_any_cov = bool(src.get("cover_path") or src.get("online_cover_path"))
    prefer_src_cov = (not dst_is_manual_cov) and (src_is_manual_cov or (src_has_any_cov and src_lp > dst_lp))
    if prefer_src_cov:
        merged_cover = src.get("cover_path") or dst.get("cover_path") or ""
        merged_cover_src = src.get("cover_source") or dst.get("cover_source") or ("local" if merged_cover else "")
        merged_online_cov = src.get("online_cover_path") or dst.get("online_cover_path") or ""
    else:
        merged_cover = dst.get("cover_path") or src.get("cover_path") or ""
        merged_cover_src = dst.get("cover_source") or src.get("cover_source") or ("local" if merged_cover else "")
        merged_online_cov = dst.get("online_cover_path") or src.get("online_cover_path") or ""
    same_plat_merge = str(src.get("platform") or "") == str(dst.get("platform") or "")
    merged_steam = dst.get("steam_appid") or src.get("steam_appid") or ""
    dst_ext = str(dst.get("external_id") or "").strip()
    src_ext = str(src.get("external_id") or "").strip()
    if same_plat_merge and src_ext:
        # Prefer PlayStation Title ID (PPSA/CUSA) over Trophy ID (NPWR) so future syncs bind cleanly
        if not dst_ext or (
            any(k in src_ext.upper() for k in ("PPSA", "CUSA"))
            and "NPWR" in dst_ext.upper()
        ):
            merged_ext = src_ext
        else:
            merged_ext = dst_ext
    else:
        merged_ext = dst_ext or (src_ext if same_plat_merge else "") or ""

    # Preserve sub_platform when dst lacked it on same platform
    merged_sub = str(dst.get("sub_platform") or "").strip()
    if same_plat_merge and not merged_sub and src.get("sub_platform"):
        merged_sub = str(src.get("sub_platform") or "").strip()

    # Preserve multilingual aliases & en_name (including src's title!) so future syncs NEVER recreate the duplicate
    merged_en_name = str(dst.get("en_name") or "").strip() or str(src.get("en_name") or "").strip()
    merged_aliases: list[str] = []
    seen_al: set[str] = {(dst.get("name") or "").strip().lower()}
    for cand_a in [
        *(dst.get("aliases") or []),
        *(src.get("aliases") or []),
        src.get("name") or "",
        src.get("en_name") or "",
    ]:
        s_a = str(cand_a or "").strip()
        if s_a and s_a.lower() not in seen_al:
            seen_al.add(s_a.lower())
            merged_aliases.append(s_a)

    merged_desc = str(dst.get("description") or "").strip() or str(src.get("description") or "").strip()
    merged_intro = str(dst.get("official_intro") or "").strip() or str(src.get("official_intro") or "").strip()
    merged_intro_src = str(dst.get("official_intro_source") or "").strip() or str(src.get("official_intro_source") or "").strip()
    merged_install_dir = str(dst.get("install_dir") or "").strip() or str(src.get("install_dir") or "").strip()
    merged_launch_cmd = str(dst.get("launch_cmd") or "").strip() or str(src.get("launch_cmd") or "").strip()
    merged_launch_profiles = list(dst.get("launch_profiles") or [])
    _seen_lp_ids = {str(p.get("id") or "") for p in merged_launch_profiles if isinstance(p, dict)}
    for lp in (src.get("launch_profiles") or []):
        if isinstance(lp, dict) and str(lp.get("id") or "") not in _seen_lp_ids:
            merged_launch_profiles.append(lp)
            _seen_lp_ids.add(str(lp.get("id") or ""))
    merged_default_launch = str(dst.get("default_launch_id") or "").strip() or str(src.get("default_launch_id") or "").strip()
    merged_custom_tags = list(dst.get("custom_tags") or []) or list(src.get("custom_tags") or [])
    merged_auto_tags = list(dst.get("auto_tags") or []) or list(src.get("auto_tags") or [])
    merged_tag_source = str(dst.get("tag_source") or "").strip() or str(src.get("tag_source") or "").strip()
    if dst.get("gc_score") is not None:
        merged_gc_score = dst.get("gc_score")
        merged_gc_rarity = str(dst.get("gc_rarity") or "")
        merged_gc_conf = str(dst.get("gc_confidence") or "")
        merged_gc_note = str(dst.get("gc_score_note") or "")
    else:
        merged_gc_score = src.get("gc_score")
        merged_gc_rarity = str(src.get("gc_rarity") or "")
        merged_gc_conf = str(src.get("gc_confidence") or "")
        merged_gc_note = str(src.get("gc_score_note") or "")

    dst_fp = str(dst.get("platform_first_played") or "").strip()
    src_fp = str(src.get("platform_first_played") or "").strip()
    merged_pt_fp = min(dst_fp, src_fp) if (dst_fp and src_fp) else (dst_fp or src_fp)

    merged_year = dst.get("release_year") or src.get("release_year")
    merged_rating = dst.get("rating") if dst.get("rating") is not None else src.get("rating")
    merged_interval = dst.get("capture_interval") or src.get("capture_interval")
    merged_auto_cap = bool(dst.get("auto_capture")) or bool(src.get("auto_capture"))
    merged_cap_bg = bool(dst.get("capture_in_background")) or bool(src.get("capture_in_background"))
    merged_crop = dst.get("capture_crop") or src.get("capture_crop") or {}
    merged_ach_u = max(int(dst.get("achievements_unlocked") or 0), int(src.get("achievements_unlocked") or 0))
    merged_ach_t = max(int(dst.get("achievements_total") or 0), int(src.get("achievements_total") or 0))
    merged_ach_r = max(int(dst.get("rare_achievements") or 0), int(src.get("rare_achievements") or 0))
    dst_pt = int(dst.get("platform_playtime_seconds") or 0)
    src_pt = int(src.get("platform_playtime_seconds") or 0)
    diff_platform_merge = (src.get("platform") or "").lower() != (dst.get("platform") or "").lower()
    merged_pt = (dst_pt + src_pt) if as_edition else max(dst_pt, src_pt)
    if as_edition and diff_platform_merge:
        merged_pt_src = "多平台合计"
    else:
        merged_pt_src = (dst.get("playtime_source") if dst_pt >= src_pt else src.get("playtime_source")) or dst.get("playtime_source") or src.get("playtime_source") or ""
    merged_pt_sync = max(str(dst.get("playtime_synced_at") or ""), str(src.get("playtime_synced_at") or ""))
    merged_pt_lp = max(str(dst.get("platform_last_played") or ""), str(src.get("platform_last_played") or ""))

    ts = now_iso()
    with get_db() as conn:
        # Preserve independent per-edition progress when merging multi-version games
        src_ed_id: int | None = None
        coalesced_same_ed = False
        if as_edition:
            dst_eds = conn.execute("SELECT * FROM game_editions WHERE game_id = ?", (target_game_id,)).fetchall()
            if not dst_eds:
                dst_bd = dst.get("platform_breakdown") or []
                if len(dst_bd) > 1:
                    # Target already spanned multiple historical folder platforms -> seed one clean edition per platform!
                    primary_ed_id = None
                    for b in dst_bd:
                        bp = str(b.get("platform") or dst.get("platform") or "Windows")
                        bsub = str(b.get("sub_platform") or (dst.get("sub_platform") if bp == dst.get("platform") else "") or "")
                        blbl = f"{bsub or bp} 版"
                        cur_b = conn.execute(
                            """
                            INSERT INTO game_editions (
                                game_id, edition_label, platform, sub_platform, status,
                                playtime_seconds, play_count, last_played, progress_note, source_label, created_at, updated_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                target_game_id,
                                blbl,
                                bp,
                                bsub,
                                dst.get("status") or "playing",
                                int(b.get("seconds") or 0),
                                0,
                                dst.get("last_played_at") or "",
                                "",
                                str(b.get("source") or bp),
                                ts,
                                ts,
                            ),
                        )
                        if bp == (dst.get("platform") or "Windows") and primary_ed_id is None:
                            primary_ed_id = int(cur_b.lastrowid)
                        # Tag historical folder sessions from this platform to this exact edition
                        conn.execute(
                            """
                            UPDATE sessions SET edition_id = ?
                            WHERE game_id = ? AND edition_id IS NULL
                              AND source_id IN (SELECT id FROM screenshot_sources WHERE platform = ? AND is_builtin = 0)
                            """,
                            (cur_b.lastrowid, target_game_id, bp),
                        )
                    if primary_ed_id is not None:
                        conn.execute(
                            "UPDATE sessions SET edition_id = ? WHERE game_id = ? AND edition_id IS NULL",
                            (primary_ed_id, target_game_id),
                        )
                else:
                    dst_lbl = f"{dst.get('sub_platform') or dst.get('platform') or '原版'} 版"
                    dst_cov = str(dst.get("online_cover_path") or dst.get("cover_path") or "")
                    cur_d = conn.execute(
                        """
                        INSERT INTO game_editions (
                            game_id, edition_label, platform, sub_platform, status,
                            playtime_seconds, play_count, last_played, progress_note, source_label, cover_path, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            target_game_id,
                            dst_lbl,
                            dst.get("platform") or "Windows",
                            dst.get("sub_platform") or "",
                            dst.get("status") or "playing",
                            int(dst.get("total_seconds") or 0),
                            int(dst.get("session_count") or 0),
                            dst.get("last_played_at") or "",
                            "",
                            dst.get("playtime_source") or dst.get("platform") or "",
                            dst_cov,
                            ts,
                            ts,
                        ),
                    )
                    conn.execute(
                        "UPDATE sessions SET edition_id = ? WHERE game_id = ? AND edition_id IS NULL",
                        (cur_d.lastrowid, target_game_id),
                    )
            src_eds = conn.execute("SELECT * FROM game_editions WHERE game_id = ?", (source_game_id,)).fetchall()
            if src_eds:
                for sed in src_eds:
                    sed_p = str(sed["platform"] or "")
                    sed_sub = str(sed["sub_platform"] or "")
                    sed_rom = str(sed["rom_path"] or "")
                    existing_ed = conn.execute(
                        """
                        SELECT * FROM game_editions
                        WHERE game_id = ? AND LOWER(platform) = LOWER(?)
                          AND LOWER(COALESCE(sub_platform, '')) = LOWER(?)
                          AND LOWER(COALESCE(rom_path, '')) = LOWER(?)
                        ORDER BY playtime_seconds DESC, id ASC LIMIT 1
                        """,
                        (target_game_id, sed_p, sed_sub, sed_rom),
                    ).fetchone()
                    if existing_ed:
                        coalesced_same_ed = True
                        keep_id = int(existing_ed["id"])
                        best_pt = max(int(existing_ed["playtime_seconds"] or 0), int(sed["playtime_seconds"] or 0))
                        best_cnt = max(int(existing_ed["play_count"] or 0), int(sed["play_count"] or 0))
                        best_lp = max(str(existing_ed["last_played"] or ""), str(sed["last_played"] or ""))
                        best_cov = str(existing_ed["cover_path"] or "") or str(sed["cover_path"] or "")
                        conn.execute(
                            "UPDATE game_editions SET playtime_seconds = ?, play_count = ?, last_played = ?, cover_path = ?, updated_at = ? WHERE id = ?",
                            (best_pt, best_cnt, best_lp, best_cov, ts, keep_id),
                        )
                        conn.execute("UPDATE sessions SET edition_id = ? WHERE edition_id = ?", (keep_id, int(sed["id"])))
                        conn.execute("DELETE FROM game_editions WHERE id = ?", (int(sed["id"]),))
                        if src_ed_id is None:
                            src_ed_id = keep_id
                    else:
                        conn.execute("UPDATE game_editions SET game_id = ? WHERE id = ?", (target_game_id, int(sed["id"])))
                        if src_ed_id is None:
                            src_ed_id = int(sed["id"])
            else:
                src_plat = str(src.get("platform") or "Windows")
                src_sub = str(src.get("sub_platform") or "")
                src_tot = int(src.get("total_seconds") or 0)
                src_lp = str(src.get("last_played_at") or "")
                src_src_lbl = str(src.get("playtime_source") or src_plat)
                # If target already has an edition on this EXACT (platform, sub_platform), or same platform with
                # blank sub_platform & matching/zero playtime, coalesce with max() instead of double-counting!
                same_ed = conn.execute(
                    """
                    SELECT * FROM game_editions
                    WHERE game_id = ? AND LOWER(platform) = LOWER(?) AND LOWER(COALESCE(sub_platform, '')) = LOWER(?)
                    ORDER BY playtime_seconds DESC, id ASC LIMIT 1
                    """,
                    (target_game_id, src_plat, src_sub),
                ).fetchone()
                if not same_ed:
                    cand_ed = conn.execute(
                        """
                        SELECT * FROM game_editions
                        WHERE game_id = ? AND LOWER(platform) = LOWER(?)
                          AND (COALESCE(sub_platform, '') = '' OR ? = '')
                        ORDER BY playtime_seconds DESC, id ASC LIMIT 1
                        """,
                        (target_game_id, src_plat, src_sub),
                    ).fetchone()
                    if cand_ed is not None:
                        c_pt = int(cand_ed["playtime_seconds"] or 0)
                        if c_pt == src_tot or src_tot == 0 or c_pt == 0:
                            same_ed = cand_ed
                if same_ed:
                    coalesced_same_ed = True
                    new_sub_ed = str(same_ed["sub_platform"] or "").strip() or src_sub
                    new_pt_ed = max(int(same_ed["playtime_seconds"] or 0), src_tot)
                    new_lp_ed = max(str(same_ed["last_played"] or ""), src_lp)
                    new_lbl_ed = src_src_lbl if (src_tot >= int(same_ed["playtime_seconds"] or 0) and src.get("playtime_source")) else (same_ed["source_label"] or src_src_lbl)
                    src_cov = str(src.get("online_cover_path") or src.get("cover_path") or "")
                    new_cov_ed = str(same_ed["cover_path"] or "") or src_cov
                    conn.execute(
                        """
                        UPDATE game_editions
                        SET sub_platform = ?, playtime_seconds = ?, play_count = play_count + ?, last_played = ?, source_label = ?, cover_path = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (new_sub_ed, new_pt_ed, int(src.get("session_count") or 0), new_lp_ed, new_lbl_ed, new_cov_ed, ts, same_ed["id"]),
                    )
                    src_ed_id = int(same_ed["id"])
                else:
                    src_lbl = src.get("name") if (src.get("name") or "").lower() != (dst.get("name") or "").lower() else f"{src_sub or src_plat or '版本'} 版"
                    if (src_sub or src_plat) and (src_sub or src_plat).lower() not in src_lbl.lower():
                        src_lbl = f"{src_sub or src_plat} · {src_lbl}"
                    src_cov = str(src.get("online_cover_path") or src.get("cover_path") or "")
                    cur_s = conn.execute(
                        """
                        INSERT INTO game_editions (
                            game_id, edition_label, platform, sub_platform, status,
                            playtime_seconds, play_count, last_played, progress_note, source_label, cover_path, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            target_game_id,
                            src_lbl,
                            src_plat,
                            src_sub,
                            src.get("status") or "playing",
                            src_tot,
                            int(src.get("session_count") or 0),
                            src_lp,
                            "",
                            src_src_lbl,
                            src_cov,
                            ts,
                            ts,
                        ),
                    )
                    src_ed_id = int(cur_s.lastrowid)
        else:
            # Pure duplicate merge: coalesce into an existing matching-platform edition on target if present,
            # and carry over any distinct non-duplicate edition rows from source without double-counting playtime!
            dst_eds = conn.execute("SELECT * FROM game_editions WHERE game_id = ?", (target_game_id,)).fetchall()
            src_eds = conn.execute("SELECT * FROM game_editions WHERE game_id = ?", (source_game_id,)).fetchall()
            src_plat = str(src.get("platform") or "Windows")
            src_sub = str(src.get("sub_platform") or "")
            if dst_eds and not src_eds:
                match_ed = next(
                    (
                        e for e in dst_eds
                        if str(e["platform"] or "").lower() == src_plat.lower()
                        and (not str(e["sub_platform"] or "") or not src_sub or str(e["sub_platform"] or "").lower() == src_sub.lower())
                    ),
                    None,
                )
                if match_ed is not None:
                    coalesced_same_ed = True
                    new_ed_pt = max(int(match_ed["playtime_seconds"] or 0), src_pt)
                    new_ed_sub = str(match_ed["sub_platform"] or "").strip() or src_sub
                    new_ed_lp = max(str(match_ed["last_played"] or ""), src_lp)
                    new_ed_fp = min(str(match_ed["first_played"] or ""), src_fp) if (match_ed["first_played"] and src_fp) else (str(match_ed["first_played"] or "") or src_fp)
                    conn.execute(
                        """
                        UPDATE game_editions
                        SET sub_platform = ?, playtime_seconds = ?, play_count = play_count + ?,
                            last_played = ?, first_played = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (new_ed_sub, new_ed_pt, int(src.get("session_count") or 0), new_ed_lp, new_ed_fp, ts, match_ed["id"]),
                    )
                    src_ed_id = int(match_ed["id"])
            elif src_eds:
                dst_ed_list = list(dst_eds)
                for se in src_eds:
                    se_plat = str(se["platform"] or "").lower()
                    se_sub = str(se["sub_platform"] or "").lower()
                    se_rom = str(se["rom_path"] or "").lower()
                    match_d = next(
                        (
                            de for de in dst_ed_list
                            if str(de["platform"] or "").lower() == se_plat
                            and str(de["rom_path"] or "").lower() == se_rom
                            and (
                                str(de["sub_platform"] or "").lower() == se_sub
                                or not str(de["sub_platform"] or "")
                                or not se_sub
                            )
                        ),
                        None,
                    )
                    if match_d is not None:
                        coalesced_same_ed = True
                        new_sub = str(match_d["sub_platform"] or "").strip() or str(se["sub_platform"] or "").strip()
                        new_pt = max(int(match_d["playtime_seconds"] or 0), int(se["playtime_seconds"] or 0))
                        new_lp = max(str(match_d["last_played"] or ""), str(se["last_played"] or ""))
                        d_fp = str(match_d["first_played"] or "").strip()
                        s_fp = str(se["first_played"] or "").strip()
                        new_fp = min(d_fp, s_fp) if (d_fp and s_fp) else (d_fp or s_fp)
                        conn.execute(
                            """
                            UPDATE game_editions
                            SET sub_platform = ?, playtime_seconds = ?, play_count = play_count + ?,
                                last_played = ?, first_played = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (new_sub, new_pt, int(se["play_count"] or 0), new_lp, new_fp, ts, match_d["id"]),
                        )
                        conn.execute("UPDATE sessions SET edition_id = ? WHERE edition_id = ?", (match_d["id"], se["id"]))
                        conn.execute("DELETE FROM game_editions WHERE id = ?", (se["id"],))
                    else:
                        conn.execute("UPDATE game_editions SET game_id = ? WHERE id = ?", (target_game_id, se["id"]))
                        dst_ed_list.append(se)

        # Avoid double-counting playtime when coalescing a duplicate onto an existing edition
        if coalesced_same_ed:
            ed_rows_now = conn.execute("SELECT playtime_seconds FROM game_editions WHERE game_id = ?", (target_game_id,)).fetchall()
            if ed_rows_now and (dst.get("playtime_source") == "多平台合计" or len(ed_rows_now) > 1):
                merged_pt = sum(int(r["playtime_seconds"] or 0) for r in ed_rows_now)
                merged_pt_src = dst.get("playtime_source") or "多平台合计"
            else:
                merged_pt = max(dst_pt, src_pt)

        # Find custom sources that only had records for source_game_id so re-scanning won't recreate the duplicate
        src_source_rows = conn.execute(
            """
            SELECT DISTINCT source_id FROM sessions
            WHERE game_id = ? AND source_id IS NOT NULL
            """,
            (source_game_id,),
        ).fetchall()
        for r in src_source_rows:
            sid = r["source_id"]
            other_cnt = conn.execute(
                "SELECT COUNT(DISTINCT game_id) FROM sessions WHERE source_id = ? AND game_id != ?",
                (sid, source_game_id),
            ).fetchone()[0]
            if other_cnt == 0:
                conn.execute("UPDATE screenshot_sources SET game_id = ? WHERE id = ?", (target_game_id, sid))

        conn.execute("UPDATE screenshot_sources SET game_id = ? WHERE game_id = ?", (target_game_id, source_game_id))
        if src_ed_id is not None:
            conn.execute(
                "UPDATE sessions SET game_id = ?, edition_id = COALESCE(edition_id, ?) WHERE game_id = ?",
                (target_game_id, src_ed_id, source_game_id),
            )
        else:
            conn.execute("UPDATE sessions SET game_id = ? WHERE game_id = ?", (target_game_id, source_game_id))
        conn.execute("UPDATE screenshots SET game_id = ? WHERE game_id = ?", (target_game_id, source_game_id))
        conn.execute("UPDATE reviews SET game_id = ? WHERE game_id = ?", (target_game_id, source_game_id))

        # Losslessly migrate detailed achievements, daily plays, snapshots, mods & ratings from source -> target
        src_achs = conn.execute("SELECT * FROM game_achievements WHERE game_id = ?", (source_game_id,)).fetchall()
        for sa in src_achs:
            conn.execute(
                """
                INSERT INTO game_achievements (
                    game_id, platform, api_name, title, description, icon_url, icon_gray_url,
                    rarity_pct, trophy_type, gamerscore, unlocked, unlocked_at, hidden, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(game_id, platform, api_name) DO UPDATE SET
                    unlocked = MAX(game_achievements.unlocked, excluded.unlocked),
                    unlocked_at = CASE WHEN excluded.unlocked_at != '' AND (game_achievements.unlocked_at = '' OR excluded.unlocked_at < game_achievements.unlocked_at) THEN excluded.unlocked_at ELSE game_achievements.unlocked_at END,
                    updated_at = MAX(game_achievements.updated_at, excluded.updated_at)
                """,
                (
                    target_game_id, sa["platform"], sa["api_name"], sa["title"], sa["description"],
                    sa["icon_url"], sa["icon_gray_url"], sa["rarity_pct"], sa["trophy_type"],
                    sa["gamerscore"], sa["unlocked"], sa["unlocked_at"], sa["hidden"], sa["updated_at"],
                ),
            )
        conn.execute("DELETE FROM game_achievements WHERE game_id = ?", (source_game_id,))

        for dp in conn.execute("SELECT * FROM platform_daily_plays WHERE game_id = ?", (source_game_id,)).fetchall():
            conn.execute(
                """
                INSERT INTO platform_daily_plays (game_id, platform, play_date, seconds, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(game_id, platform, play_date, source) DO UPDATE SET
                    seconds = MAX(platform_daily_plays.seconds, excluded.seconds),
                    updated_at = MAX(platform_daily_plays.updated_at, excluded.updated_at)
                """,
                (target_game_id, dp["platform"], dp["play_date"], dp["seconds"], dp["source"], dp["updated_at"]),
            )
        conn.execute("DELETE FROM platform_daily_plays WHERE game_id = ?", (source_game_id,))

        for ps in conn.execute("SELECT * FROM playtime_snapshots WHERE game_id = ?", (source_game_id,)).fetchall():
            conn.execute(
                """
                INSERT INTO playtime_snapshots (game_id, platform, cumulative_seconds, recorded_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(game_id, platform) DO UPDATE SET
                    cumulative_seconds = MAX(playtime_snapshots.cumulative_seconds, excluded.cumulative_seconds),
                    recorded_at = MAX(playtime_snapshots.recorded_at, excluded.recorded_at)
                """,
                (target_game_id, ps["platform"], ps["cumulative_seconds"], ps["recorded_at"]),
            )
        conn.execute("DELETE FROM playtime_snapshots WHERE game_id = ?", (source_game_id,))

        for gm in conn.execute("SELECT * FROM game_mods WHERE game_id = ?", (source_game_id,)).fetchall():
            conn.execute(
                """
                INSERT OR IGNORE INTO game_mods (
                    game_id, name, version, author, source, mod_path, disabled_path,
                    enabled, size_bytes, description, installed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_game_id, gm["name"], gm["version"], gm["author"], gm["source"],
                    gm["mod_path"], gm["disabled_path"], gm["enabled"], gm["size_bytes"],
                    gm["description"], gm["installed_at"],
                ),
            )
        conn.execute("DELETE FROM game_mods WHERE game_id = ?", (source_game_id,))

        for gr in conn.execute("SELECT * FROM game_ratings WHERE game_id = ?", (source_game_id,)).fetchall():
            conn.execute(
                """
                INSERT OR IGNORE INTO game_ratings (
                    game_id, source, score100, raw, count, label, url, method, is_manual, extra_json, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_game_id, gr["source"], gr["score100"], gr["raw"], gr["count"],
                    gr["label"], gr["url"], gr["method"], gr["is_manual"], gr["extra_json"], gr["fetched_at"],
                ),
            )
        conn.execute("DELETE FROM game_ratings WHERE game_id = ?", (source_game_id,))

        if coalesced_same_ed:
            merged_pt = max(dst_pt, src_pt)
        conn.execute(
            """
            UPDATE games
            SET process_names = ?, window_keywords = ?, genres = ?, dlcs = ?, notes = ?,
                cover_path = ?, cover_source = ?, online_cover_path = ?, steam_appid = ?, external_id = ?,
                sub_platform = ?, en_name = ?, aliases = ?, description = ?, official_intro = ?, official_intro_source = ?,
                install_dir = ?, launch_cmd = ?, launch_profiles = ?, default_launch_id = ?,
                custom_tags = ?, auto_tags = ?, tag_source = ?,
                gc_score = ?, gc_rarity = ?, gc_confidence = ?, gc_score_note = ?,
                release_year = ?, rating = ?, capture_interval = ?,
                auto_capture = ?, capture_in_background = ?, capture_crop = ?,
                achievements_unlocked = ?, achievements_total = ?, rare_achievements = ?,
                platform_playtime_seconds = ?, playtime_source = ?, playtime_synced_at = ?,
                platform_last_played = ?, platform_first_played = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(merged_procs, ensure_ascii=False),
                json.dumps(merged_kws, ensure_ascii=False),
                json.dumps(merged_genres, ensure_ascii=False),
                json.dumps(merged_dlcs[:80], ensure_ascii=False),
                merged_notes,
                merged_cover,
                merged_cover_src,
                merged_online_cov,
                merged_steam,
                merged_ext,
                merged_sub,
                merged_en_name,
                json.dumps(merged_aliases[:40], ensure_ascii=False),
                merged_desc,
                merged_intro,
                merged_intro_src,
                merged_install_dir,
                merged_launch_cmd,
                json.dumps(merged_launch_profiles[:20], ensure_ascii=False),
                merged_default_launch,
                json.dumps(merged_custom_tags[:20], ensure_ascii=False),
                json.dumps(merged_auto_tags[:20], ensure_ascii=False),
                merged_tag_source,
                merged_gc_score,
                merged_gc_rarity,
                merged_gc_conf,
                merged_gc_note,
                merged_year,
                merged_rating,
                merged_interval,
                1 if merged_auto_cap else 0,
                1 if merged_cap_bg else 0,
                json.dumps(merged_crop, ensure_ascii=False),
                merged_ach_u,
                merged_ach_t,
                merged_ach_r,
                merged_pt,
                merged_pt_src,
                merged_pt_sync,
                merged_pt_lp,
                merged_pt_fp,
                now_iso(),
                target_game_id,
            ),
        )
        conn.execute("DELETE FROM game_visual_digests WHERE game_id IN (?, ?)", (source_game_id, target_game_id))
        conn.execute("DELETE FROM games WHERE id = ?", (source_game_id,))

    return get_game(target_game_id)  # type: ignore


def merge_dlc_into_base_game(dlc_game_id: int, base_game_id: int, dlc_label: str = "") -> dict[str, Any]:
    """Fold a standalone DLC row cleanly into its base game without spawning a fake edition."""
    from app.config import extract_dlc_short_label

    if dlc_game_id == base_game_id:
        return get_game(base_game_id)  # type: ignore
    dlc = get_game(dlc_game_id)
    base = get_game(base_game_id)
    if not dlc or not base:
        raise ValueError("未找到 DLC 或本体游戏")

    label = (dlc_label or "").strip() or extract_dlc_short_label(dlc.get("name") or "", base.get("name") or "")
    existing_dlcs: list[str] = list(base.get("dlcs") or [])
    for extra in [label, *(dlc.get("dlcs") or [])]:
        s = str(extra or "").strip()
        if s and not any(x.lower() == s.lower() for x in existing_dlcs):
            existing_dlcs.append(s)

    with get_db() as conn:
        # Preserve any sessions / screenshots / reviews attached to the DLC row (rare, e.g. OST/expansion)
        conn.execute("UPDATE sessions SET game_id = ? WHERE game_id = ?", (base_game_id, dlc_game_id))
        conn.execute("UPDATE screenshots SET game_id = ? WHERE game_id = ?", (base_game_id, dlc_game_id))
        conn.execute("UPDATE reviews SET game_id = ? WHERE game_id = ?", (base_game_id, dlc_game_id))
        conn.execute("UPDATE screenshot_sources SET game_id = ? WHERE game_id = ?", (base_game_id, dlc_game_id))
        conn.execute(
            "UPDATE games SET dlcs = ?, updated_at = ? WHERE id = ?",
            (json.dumps(existing_dlcs[:80], ensure_ascii=False), now_iso(), base_game_id),
        )
        conn.execute("DELETE FROM game_editions WHERE game_id = ?", (dlc_game_id,))
        conn.execute("DELETE FROM game_visual_digests WHERE game_id = ?", (dlc_game_id,))
        conn.execute("DELETE FROM games WHERE id = ?", (dlc_game_id,))

    return get_game(base_game_id)  # type: ignore


def _load_gog_authoritative_dlc_map() -> tuple[set[str], dict[str, str], dict[str, str]]:
    """Read authoritative DLC flags & parent base-game links from local GOG Galaxy 2.0 DB if installed.

    Returns (dlc_release_keys, child_rk_to_parent_rk, rk_to_title).
    """
    gog_db = Path(os.environ.get("PROGRAMDATA") or r"C:\ProgramData") / "GOG.com" / "Galaxy" / "storage" / "galaxy-2.0.db"
    if not gog_db.exists():
        return set(), {}, {}
    dlc_rks: set[str] = set()
    child_to_parent: dict[str, str] = {}
    rk_titles: dict[str, str] = {}
    conn = None
    try:
        conn = sqlite3.connect(f"{gog_db.resolve().as_uri()}?mode=ro", uri=True, timeout=2)
        conn.row_factory = sqlite3.Row
        tables = {r["name"] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "ReleaseProperties" in tables:
            for r in conn.execute("SELECT releaseKey FROM ReleaseProperties WHERE isDlc = 1").fetchall():
                if r["releaseKey"]:
                    dlc_rks.add(str(r["releaseKey"]))
        if "GamePieceTypes" in tables and "GamePieces" in tables:
            tmap = {str(r["type"]): int(r["id"]) for r in conn.execute("SELECT id, type FROM GamePieceTypes").fetchall()}
            t_id = tmap.get("title")
            ot_id = tmap.get("originalTitle")
            for tid in [x for x in (ot_id, t_id) if x is not None]:
                for r in conn.execute("SELECT releaseKey, value FROM GamePieces WHERE gamePieceTypeId = ?", (tid,)).fetchall():
                    try:
                        t = str(json.loads(r["value"] or "{}").get("title") or "").strip()
                        if t:
                            rk_titles[str(r["releaseKey"])] = t
                    except Exception:
                        pass
            dlcs_tid = tmap.get("dlcs")
            if dlcs_tid is not None:
                for r in conn.execute("SELECT releaseKey, value FROM GamePieces WHERE gamePieceTypeId = ?", (dlcs_tid,)).fetchall():
                    parent_rk = str(r["releaseKey"] or "")
                    if not parent_rk:
                        continue
                    try:
                        arr = json.loads(r["value"] or "{}").get("dlcs") or []
                        for child_rk in arr:
                            ck = str(child_rk or "")
                            if ck and ck != parent_rk:
                                dlc_rks.add(ck)
                                child_to_parent.setdefault(ck, parent_rk)
                    except Exception:
                        pass
    except Exception:
        pass
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    # Also read local GOG Windows Registry `dependsOn` links (authoritative DLC -> base game ID!)
    if os.name == "nt":
        try:
            import winreg

            for root, subkey in (
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\GOG.com\Games"),
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\GOG.com\Games"),
            ):
                try:
                    with winreg.OpenKey(root, subkey) as parent:
                        idx = 0
                        while True:
                            try:
                                gid_k = winreg.EnumKey(parent, idx)
                                idx += 1
                            except OSError:
                                break
                            try:
                                with winreg.OpenKey(parent, gid_k) as gkey:
                                    def _rq(k: str) -> str:
                                        try:
                                            v, _ = winreg.QueryValueEx(gkey, k)
                                            return str(v).strip()
                                        except Exception:
                                            return ""
                                    dep = _rq("dependsOn") or _rq("DEPENDSON")
                                    gn = _rq("gameName") or _rq("GAMENAME")
                                    if gn:
                                        rk_titles.setdefault(f"gog_{gid_k}", gn)
                                    if dep:
                                        dlc_rks.add(f"gog_{gid_k}")
                                        child_to_parent.setdefault(f"gog_{gid_k}", f"gog_{dep}")
                            except Exception:
                                continue
                except OSError:
                    continue
        except Exception:
            pass
    return dlc_rks, child_to_parent, rk_titles


def cleanup_and_merge_dlc_games() -> dict[str, Any]:
    """Identify standalone DLC/Goodies/OST/Upgrade rows in `games` and merge them into their base games."""
    from app.config import extract_dlc_short_label, split_dlc_title

    dlc_rks, child_to_parent, rk_titles = _load_gog_authoritative_dlc_map()
    all_games = list_games()
    if not all_games:
        return {"ok": True, "merged_count": 0, "merged": []}

    by_id: dict[int, dict[str, Any]] = {int(g["id"]): g for g in all_games}
    by_ext: dict[str, dict[str, Any]] = {}
    for g in all_games:
        eid = str(g.get("external_id") or "").strip()
        if eid:
            by_ext[eid] = g
            by_ext[eid.replace(":", "_")] = g
    by_canon: dict[str, list[dict[str, Any]]] = {}
    for g in all_games:
        ck = _canon_name_key(g.get("name") or "")
        if ck:
            by_canon.setdefault(ck, []).append(g)

    def _pick_base_by_name(base_title: str, prefer_platform: str, exclude_id: int) -> dict[str, Any] | None:
        ck = _canon_name_key(base_title)
        if not ck or len(ck) < 3:
            return None
        cands = [x for x in by_canon.get(ck, []) if int(x["id"]) != exclude_id]
        if not cands:
            # Also try trimming trailing edition words on base_title (e.g. "Shadowrun Hong Kong - Extended Edition")
            trimmed = re.sub(r"\s*[-–—:]\s*(?:extended|definitive|enhanced|complete|goty)\s+edition$", "", base_title, flags=re.I).strip()
            if trimmed and trimmed != base_title:
                cands = [x for x in by_canon.get(_canon_name_key(trimmed), []) if int(x["id"]) != exclude_id]
        if not cands:
            return None
        # Prefer same platform, then highest playtime
        pref_l = (prefer_platform or "").lower()
        cands.sort(key=lambda x: (0 if (x.get("platform") or "").lower() == pref_l else 1, -int(x.get("total_seconds") or 0)))
        return cands[0]

    merged_log: list[dict[str, Any]] = []
    removed_ids: set[int] = set()

    for g in all_games:
        gid = int(g["id"])
        if gid in removed_ids:
            continue
        name = str(g.get("name") or "").strip()
        ext_id = str(g.get("external_id") or "").strip()
        ext_norm = ext_id.replace(":", "_")
        plat = str(g.get("platform") or "")

        is_auth_dlc = bool(ext_norm and (ext_norm in dlc_rks or ext_id in dlc_rks))
        sp = split_dlc_title(name)
        if not is_auth_dlc and not sp:
            continue

        base: dict[str, Any] | None = None
        dlc_lbl = ""

        # 1. Exact GOG Galaxy / Registry parent link
        prk = child_to_parent.get(ext_norm) or child_to_parent.get(ext_id) or ""
        if is_auth_dlc and prk:
            p_game = by_ext.get(prk) or by_ext.get(prk.replace("_", ":"))
            if p_game and int(p_game["id"]) != gid and int(p_game["id"]) not in removed_ids:
                base = p_game
            elif prk in rk_titles:
                base = _pick_base_by_name(rk_titles[prk], plat, gid)

        # 2. Title split match (works for both GOG authoritative DLCs and Steam/PS/Xbox/Epic DLCs!)
        if base is None and sp:
            base = _pick_base_by_name(sp[0], plat, gid)
            dlc_lbl = sp[1]

        # 3. For authoritative GOG isDlc=1 items with "Base - Expansion" or "Base: Expansion" names
        if base is None and is_auth_dlc:
            for sep in (" - ", " – ", " — ", ": "):
                if sep in name:
                    pos = name.find(sep)
                    cand_base = name[:pos].strip()
                    cand_suf = name[pos + len(sep):].strip()
                    found = _pick_base_by_name(cand_base, plat, gid)
                    if found:
                        base = found
                        dlc_lbl = cand_suf
                        break

        if base is None or int(base["id"]) in removed_ids or int(base["id"]) == gid:
            continue

        # Never merge if target itself is a DLC we shouldn't target
        if not dlc_lbl:
            dlc_lbl = extract_dlc_short_label(name, base.get("name") or "")
        try:
            merge_dlc_into_base_game(gid, int(base["id"]), dlc_label=dlc_lbl)
            removed_ids.add(gid)
            merged_log.append({
                "dlc_id": gid,
                "dlc_name": name,
                "dlc_label": dlc_lbl,
                "base_id": int(base["id"]),
                "base_name": base.get("name") or "",
            })
        except Exception:
            continue

    return {"ok": True, "merged_count": len(merged_log), "merged": merged_log}


def list_game_sources(game_id: int) -> list[dict[str, Any]]:
    """List all custom screenshot/video directories linked to this game (direct or via indexed sessions)."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT DISTINCT src.*, g.name AS game_name
            FROM screenshot_sources src
            LEFT JOIN games g ON g.id = src.game_id
            WHERE src.is_builtin = 0 AND (
                src.game_id = ?
                OR src.id IN (SELECT DISTINCT source_id FROM sessions WHERE game_id = ? AND source_id IS NOT NULL)
            )
            ORDER BY src.id ASC
            """,
            (game_id, game_id),
        ).fetchall()
    return [_hydrate_source(r) for r in rows]


def _hydrate_session(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    val = d.get("ai_events")
    for _ in range(3):
        if isinstance(val, str):
            try:
                val = json.loads(val)
            except Exception:
                val = []
                break
        else:
            break
    d["ai_events"] = val if isinstance(val, list) else []
    p_raw = d.get("perf_json")
    try:
        p_val = json.loads(p_raw) if isinstance(p_raw, str) and p_raw.strip() else (p_raw if isinstance(p_raw, dict) else {})
    except Exception:
        p_val = {}
    d["perf_stats"] = p_val if isinstance(p_val, dict) else {}

    for raw_key, out_key, default in (("match_json", "matches", []), ("ai_review_json", "ai_review_data", {})):
        raw = d.pop(raw_key, None)
        try:
            val = json.loads(raw) if isinstance(raw, str) and raw.strip() else default
        except Exception:
            val = default
        d[out_key] = val if isinstance(val, type(default)) else default

    v_raw = d.get("videos_json")
    try:
        v_list = json.loads(v_raw) if isinstance(v_raw, str) and v_raw.strip() else (v_raw if isinstance(v_raw, list) else [])
    except Exception:
        v_list = []
    if not isinstance(v_list, list):
        v_list = []
    v_clean: list[dict[str, Any]] = [x for x in v_list if isinstance(x, dict) and x.get("path")]
    if not v_clean and d.get("video_path"):
        vp = str(d["video_path"])
        v_clean = [
            {
                "path": vp,
                "name": Path(vp).name,
                "started_at": d.get("started_at") or "",
                "duration_seconds": int(d.get("duration_seconds") or 0),
            }
        ]
    d["videos"] = v_clean
    if v_clean and not d.get("video_path"):
        d["video_path"] = v_clean[0]["path"]
    return d


def create_session(
    game_id: int,
    started_at: str | None = None,
    ended_at: str | None = None,
    duration_seconds: int = 0,
    source: str = "auto",
    user_note: str = "",
    source_id: int | None = None,
    video_path: str = "",
    videos: list[dict[str, Any]] | None = None,
    edition_id: int | None = None,
) -> dict[str, Any]:
    ts = now_iso()
    st = started_at or ts
    v_list = [x for x in (videos or []) if isinstance(x, dict) and x.get("path")]
    vp = video_path or (v_list[0]["path"] if v_list else "")
    if vp and not v_list:
        v_list = [
            {
                "path": vp,
                "name": Path(vp).name,
                "started_at": st,
                "duration_seconds": int(duration_seconds or 0),
            }
        ]
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO sessions (game_id, started_at, ended_at, duration_seconds, source, user_note, source_id, video_path, videos_json, edition_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (game_id, st, ended_at, int(duration_seconds), source, user_note, source_id, vp, json.dumps(v_list, ensure_ascii=False), edition_id, ts),
        )
        sid = cur.lastrowid
        conn.execute("UPDATE games SET updated_at = ? WHERE id = ?", (ts, game_id))
        row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
    return _hydrate_session(row)


def update_session(session_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields = []
    values = []
    for k in (
        "started_at",
        "ended_at",
        "duration_seconds",
        "user_note",
        "ai_title",
        "ai_summary",
        "ai_status",
        "ai_error",
        "ai_model",
        "ai_tokens_in",
        "ai_tokens_out",
        "ai_review",
        "ai_review_status",
        "ai_review_model",
        "ai_review_at",
    ):
        if k in patch:
            fields.append(f"{k} = ?")
            values.append(patch[k])
    if "match_data" in patch:
        fields.append("match_json = ?")
        values.append(json.dumps(patch["match_data"] if isinstance(patch["match_data"], list) else [], ensure_ascii=False))
    if "ai_review_data" in patch:
        fields.append("ai_review_json = ?")
        values.append(json.dumps(patch["ai_review_data"] if isinstance(patch["ai_review_data"], dict) else {}, ensure_ascii=False))
    if "ai_events" in patch:
        ev = patch["ai_events"]
        while isinstance(ev, str):
            try:
                ev = json.loads(ev)
            except Exception:
                ev = []
                break
        if not isinstance(ev, list):
            ev = []
        fields.append("ai_events = ?")
        values.append(json.dumps(ev, ensure_ascii=False))
    if "perf_stats" in patch:
        ps = patch["perf_stats"] if isinstance(patch["perf_stats"], dict) else {}
        fields.append("perf_json = ?")
        values.append(json.dumps(ps, ensure_ascii=False))
    if "videos" in patch:
        vl = [x for x in (patch["videos"] or []) if isinstance(x, dict) and x.get("path")]
        fields.append("videos_json = ?")
        values.append(json.dumps(vl, ensure_ascii=False))
        if "video_path" not in patch:
            fields.append("video_path = ?")
            values.append(vl[0]["path"] if vl else "")
    elif "video_path" in patch:
        fields.append("video_path = ?")
        values.append(patch["video_path"] or "")
    if not fields:
        return get_session(session_id)
    values.append(session_id)
    with get_db() as conn:
        old_row = None
        if "started_at" in patch and patch["started_at"]:
            old_row = conn.execute("SELECT started_at, duration_seconds, videos_json FROM sessions WHERE id = ?", (session_id,)).fetchone()
        conn.execute(f"UPDATE sessions SET {', '.join(fields)} WHERE id = ?", values)
        # Keep ended_at, screenshot timestamps & multi-clip video timestamps aligned when user corrects session date/time
        if old_row and "started_at" in patch and patch["started_at"] and old_row["started_at"] != patch["started_at"]:
            try:
                old_dt = datetime.strptime(str(old_row["started_at"])[:19], "%Y-%m-%d %H:%M:%S")
                new_dt = datetime.strptime(str(patch["started_at"])[:19], "%Y-%m-%d %H:%M:%S")
                delta = new_dt - old_dt
                if "ended_at" not in patch:
                    dur = int(patch.get("duration_seconds") or old_row["duration_seconds"] or 0)
                    from datetime import timedelta
                    new_end = (new_dt + timedelta(seconds=dur)).strftime("%Y-%m-%d %H:%M:%S")
                    conn.execute("UPDATE sessions SET ended_at = ? WHERE id = ?", (new_end, session_id))
                if "videos" not in patch and old_row["videos_json"]:
                    try:
                        vlist = json.loads(old_row["videos_json"])
                        if isinstance(vlist, list) and vlist:
                            for vc in vlist:
                                if isinstance(vc, dict) and vc.get("started_at"):
                                    vdt = datetime.strptime(str(vc["started_at"])[:19], "%Y-%m-%d %H:%M:%S")
                                    vc["started_at"] = (vdt + delta).strftime("%Y-%m-%d %H:%M:%S")
                            conn.execute(
                                "UPDATE sessions SET videos_json = ? WHERE id = ?",
                                (json.dumps(vlist, ensure_ascii=False), session_id),
                            )
                    except Exception:
                        pass
                sh_rows = conn.execute("SELECT id, captured_at FROM screenshots WHERE session_id = ?", (session_id,)).fetchall()
                for sr in sh_rows:
                    try:
                        sdt = datetime.strptime(str(sr["captured_at"])[:19], "%Y-%m-%d %H:%M:%S")
                        conn.execute(
                            "UPDATE screenshots SET captured_at = ? WHERE id = ?",
                            ((sdt + delta).strftime("%Y-%m-%d %H:%M:%S"), sr["id"]),
                        )
                    except Exception:
                        pass
            except Exception:
                pass
        row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
    return _hydrate_session(row) if row else None


def get_session(session_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if not row:
            return None
        d = _hydrate_session(row)
        shots = conn.execute(
            "SELECT * FROM screenshots WHERE session_id = ? ORDER BY captured_at ASC, id ASC",
            (session_id,),
        ).fetchall()
        d["screenshots"] = [dict(s) for s in shots]
        return d


def list_sessions(game_id: int | None = None, limit: int = 100) -> list[dict[str, Any]]:
    with get_db() as conn:
        if game_id is not None:
            rows = conn.execute(
                """
                SELECT s.*, g.name AS game_name, g.cover_path AS game_cover, g.platform AS game_platform
                FROM sessions s JOIN games g ON g.id = s.game_id
                WHERE s.game_id = ?
                ORDER BY s.started_at DESC, s.id DESC
                LIMIT ?
                """,
                (game_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT s.*, g.name AS game_name, g.cover_path AS game_cover, g.platform AS game_platform
                FROM sessions s JOIN games g ON g.id = s.game_id
                ORDER BY s.started_at DESC, s.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        sids = [row["id"] for row in rows]
        shots_by_sid: dict[int, list[dict[str, Any]]] = {sid: [] for sid in sids}
        # Batch-load screenshots in chunks (avoids N+1 queries and stays under SQLite's 999 variable limit)
        for i in range(0, len(sids), 400):
            chunk = sids[i:i + 400]
            ph = ",".join("?" for _ in chunk)
            sh_rows = conn.execute(
                f"""
                SELECT * FROM screenshots WHERE session_id IN ({ph})
                ORDER BY is_ai_picked DESC, is_highlight DESC, captured_at ASC, id ASC
                """,
                chunk,
            ).fetchall()
            for sr in sh_rows:
                shots_by_sid[sr["session_id"]].append(dict(sr))

        out = []
        for row in rows:
            d = _hydrate_session(row)
            shots = shots_by_sid.get(d["id"], [])
            d["screenshots"] = shots
            d["screenshot_count"] = len(shots)
            d["is_esports"] = is_esports_game(name=str(d.get("game_name") or ""))
            out.append(d)
        return out


def clear_session_ai(session_id: int) -> dict[str, Any] | None:
    """Reset AI summary/title/events for a session while preserving all screenshots, duration, and user notes."""
    with get_db() as conn:
        cur = conn.execute(
            """
            UPDATE sessions
            SET ai_title = '', ai_summary = '', ai_events = '[]',
                ai_status = 'pending', ai_error = '', ai_model = '',
                ai_tokens_in = 0, ai_tokens_out = 0,
                ai_review = '', ai_review_json = '{}', ai_review_status = '', ai_review_model = '', ai_review_at = ''
            WHERE id = ?
            """,
            (session_id,),
        )
        if cur.rowcount == 0:
            return None
        conn.execute("UPDATE screenshots SET is_ai_picked = 0 WHERE session_id = ?", (session_id,))
    return get_session(session_id)


def upsert_platform_daily_play(
    game_id: int,
    platform: str,
    play_date: str,
    seconds: int,
    source: str,
    accumulate: bool = False,
) -> None:
    """Record an authentic per-day playtime entry (from Nintendo daily API, Pegasus stats.db, or sync delta)."""
    d = (play_date or "")[:10]
    sec = max(0, int(seconds or 0))
    if not game_id or len(d) < 10 or sec <= 0:
        return
    ts = now_iso()
    plat = str(platform or "")
    src = str(source or "sync_delta")
    with get_db() as conn:
        if accumulate:
            conn.execute(
                """
                INSERT INTO platform_daily_plays (game_id, platform, play_date, seconds, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(game_id, platform, play_date, source)
                DO UPDATE SET seconds = seconds + excluded.seconds, updated_at = excluded.updated_at
                """,
                (int(game_id), plat, d, sec, src, ts),
            )
        else:
            conn.execute(
                """
                INSERT INTO platform_daily_plays (game_id, platform, play_date, seconds, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(game_id, platform, play_date, source)
                DO UPDATE SET seconds = MAX(seconds, excluded.seconds), updated_at = excluded.updated_at
                """,
                (int(game_id), plat, d, sec, src, ts),
            )


def record_playtime_snapshot_delta(
    game_id: int,
    platform: str,
    new_cumulative_seconds: int,
    last_played_iso: str = "",
) -> int:
    """Store cumulative platform playtime baseline and emit exact daily delta on subsequent syncs."""
    sec = max(0, int(new_cumulative_seconds or 0))
    if not game_id or sec <= 0:
        return 0
    ts = now_iso()
    plat = str(platform or "")
    delta = 0
    with get_db() as conn:
        row = conn.execute(
            "SELECT cumulative_seconds FROM playtime_snapshots WHERE game_id = ? AND platform = ?",
            (int(game_id), plat),
        ).fetchone()
        if row is None:
            # First observation establishes baseline only (never fabricates historical delta!)
            conn.execute(
                "INSERT INTO playtime_snapshots (game_id, platform, cumulative_seconds, recorded_at) VALUES (?, ?, ?, ?)",
                (int(game_id), plat, sec, ts),
            )
            return 0
        old_sec = int(row["cumulative_seconds"] or 0)
        if sec > old_sec:
            delta = sec - old_sec
            conn.execute(
                "UPDATE playtime_snapshots SET cumulative_seconds = ?, recorded_at = ? WHERE game_id = ? AND platform = ?",
                (sec, ts, int(game_id), plat),
            )
    if delta > 0:
        play_date = (last_played_iso or "")[:10]
        if len(play_date) < 10:
            play_date = ts[:10]
        upsert_platform_daily_play(game_id, plat, play_date, delta, source="sync_delta", accumulate=True)
    return delta


def list_platform_daily_plays(start_date: str, end_date: str) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT game_id, platform, play_date, seconds, source
            FROM platform_daily_plays
            WHERE play_date >= ? AND play_date <= ?
            ORDER BY play_date ASC
            """,
            (start_date[:10], end_date[:10]),
        ).fetchall()
        return [dict(r) for r in rows]


def delete_session(session_id: int) -> bool:
    with get_db() as conn:
        srow = conn.execute(
            "SELECT edition_id, duration_seconds, ended_at, started_at, source FROM sessions WHERE id = ?",
            (session_id,),
        ).fetchone()
        # Remove associated screenshot DB rows so no orphan ghost rows stay behind with session_id=NULL
        conn.execute("DELETE FROM screenshots WHERE session_id = ?", (session_id,))
        cur = conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        # Only decrement game_editions when the deleted session was a finalized auto/manual_track session
        # (unfinalized/discarded sessions never called add_edition_session_time!).
        s_ended = str((srow["ended_at"] if srow else "") or "").strip()
        s_src = str((srow["source"] if srow else "") or "").strip()
        if cur.rowcount > 0 and srow and srow["edition_id"] and s_ended and s_src in ("auto", "manual_track"):
            ed_id = int(srow["edition_id"])
            dur = max(0, int(srow["duration_seconds"] or 0))
            ed = conn.execute(
                "SELECT playtime_seconds, play_count, last_played FROM game_editions WHERE id = ?",
                (ed_id,),
            ).fetchone()
            if ed:
                new_pt = max(0, int(ed["playtime_seconds"] or 0) - dur)
                new_cnt = max(0, int(ed["play_count"] or 0) - 1)
                ed_lp = str(ed["last_played"] or "")
                del_ts = s_ended or str(srow["started_at"] or "")
                # Only update last_played when this deleted session was actually the edition's last_played timestamp
                if ed_lp and del_ts and (ed_lp == del_ts or ed_lp.startswith(del_ts[:16])):
                    rem = conn.execute(
                        "SELECT MAX(COALESCE(NULLIF(ended_at, ''), started_at)) AS lp FROM sessions WHERE edition_id = ?",
                        (ed_id,),
                    ).fetchone()
                    rem_lp = str((rem["lp"] if rem else "") or "")
                    conn.execute(
                        "UPDATE game_editions SET playtime_seconds = ?, play_count = ?, last_played = ?, updated_at = ? WHERE id = ?",
                        (new_pt, new_cnt, rem_lp if (new_pt > 0 or rem_lp) else "", now_iso(), ed_id),
                    )
                else:
                    conn.execute(
                        "UPDATE game_editions SET playtime_seconds = ?, play_count = ?, updated_at = ? WHERE id = ?",
                        (new_pt, new_cnt, now_iso(), ed_id),
                    )
        return cur.rowcount > 0


def add_screenshot(
    game_id: int,
    session_id: int | None,
    file_path: str,
    capture_type: str = "auto",
    is_highlight: bool = False,
    dhash: str = "",
    width: int = 0,
    height: int = 0,
    file_size: int = 0,
    captured_at: str | None = None,
    caption: str = "",
    source_id: int | None = None,
    external_path: str = "",
    video_path: str = "",
    video_offset: float = 0.0,
) -> dict[str, Any]:
    ts = captured_at or now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO screenshots (
                game_id, session_id, file_path, captured_at, capture_type,
                is_highlight, dhash, width, height, file_size, caption, source_id, external_path,
                video_path, video_offset
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                game_id,
                session_id,
                file_path,
                ts,
                capture_type,
                1 if is_highlight else 0,
                dhash,
                width,
                height,
                file_size,
                caption,
                source_id,
                external_path,
                video_path,
                float(video_offset or 0.0),
            ),
        )
        sid = cur.lastrowid
        row = conn.execute("SELECT * FROM screenshots WHERE id = ?", (sid,)).fetchone()
    return dict(row)


def add_screenshots_bulk(items: list[dict[str, Any]]) -> int:
    """Insert many screenshot rows in a single SQLite transaction (orders of magnitude faster)."""
    if not items:
        return 0
    default_ts = now_iso()
    rows = [
        (
            it["game_id"],
            it.get("session_id"),
            it.get("file_path", ""),
            it.get("captured_at") or default_ts,
            it.get("capture_type", "folder"),
            1 if it.get("is_highlight") else 0,
            1 if it.get("is_ai_picked") else 0,
            it.get("dhash", ""),
            int(it.get("width") or 0),
            int(it.get("height") or 0),
            int(it.get("file_size") or 0),
            it.get("caption", ""),
            it.get("source_id"),
            it.get("external_path", ""),
            it.get("video_path", ""),
            float(it.get("video_offset") or 0.0),
        )
        for it in items
    ]
    with get_db() as conn:
        conn.executemany(
            """
            INSERT INTO screenshots (
                game_id, session_id, file_path, captured_at, capture_type,
                is_highlight, is_ai_picked, dhash, width, height, file_size, caption, source_id, external_path,
                video_path, video_offset
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )
    return len(rows)


def get_screenshot(shot_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM screenshots WHERE id = ?", (shot_id,)).fetchone()
    return dict(row) if row else None


def get_active_screenshots_dir(settings: dict[str, Any] | None = None) -> Path:
    s = settings if settings is not None else get_all_settings()
    raw = str(s.get("custom_screenshots_dir") or "").strip().strip('"')
    if raw:
        p = Path(raw)
        try:
            p.mkdir(parents=True, exist_ok=True)
            return p
        except Exception:
            pass
    SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)
    return SCREENSHOTS_DIR


def get_active_exports_dir(settings: dict[str, Any] | None = None) -> Path:
    s = settings if settings is not None else get_all_settings()
    raw = str(s.get("custom_exports_dir") or "").strip().strip('"')
    if raw:
        p = Path(raw)
        try:
            p.mkdir(parents=True, exist_ok=True)
            return p
        except Exception:
            pass
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    return EXPORTS_DIR


def resolve_screenshot_path(shot: dict[str, Any]) -> Path:
    ext = (shot.get("external_path") or "").strip()
    if ext:
        return Path(ext)
    fp = str(shot.get("file_path") or "").strip()
    p = Path(fp)
    if p.is_absolute():
        return p
    active = get_active_screenshots_dir()
    if (active / fp).exists():
        return active / fp
    return SCREENSHOTS_DIR / fp


def update_screenshot(shot_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields, values = [], []
    for k in ("is_highlight", "is_ai_picked", "caption"):
        if k in patch:
            v = (1 if patch[k] else 0) if k.startswith("is_") else patch[k]
            fields.append(f"{k} = ?")
            values.append(v)
    if not fields:
        return None
    values.append(shot_id)
    with get_db() as conn:
        conn.execute(f"UPDATE screenshots SET {', '.join(fields)} WHERE id = ?", values)
        row = conn.execute("SELECT * FROM screenshots WHERE id = ?", (shot_id,)).fetchone()
    return dict(row) if row else None


def delete_screenshot(shot_id: int) -> tuple[str | None, bool]:
    """Delete screenshot DB row. Returns (file_path, is_external) so external user files are NEVER deleted."""
    with get_db() as conn:
        row = conn.execute("SELECT file_path, external_path FROM screenshots WHERE id = ?", (shot_id,)).fetchone()
        if not row:
            return (None, False)
        fp = row["file_path"]
        is_ext = bool((row["external_path"] or "").strip())
        conn.execute("DELETE FROM screenshots WHERE id = ?", (shot_id,))
        return (fp, is_ext)


def list_screenshots(game_id: int, session_id: int | None = None, highlights_only: bool = False) -> list[dict[str, Any]]:
    q = "SELECT * FROM screenshots WHERE game_id = ?"
    params: list[Any] = [game_id]
    if session_id is not None:
        q += " AND session_id = ?"
        params.append(session_id)
    if highlights_only:
        q += " AND is_highlight = 1"
    q += " ORDER BY captured_at DESC, id DESC"
    with get_db() as conn:
        return [dict(r) for r in conn.execute(q, params).fetchall()]


def create_review(
    game_id: int,
    style: str,
    title: str,
    content: str,
    rating_suggested: float | None,
    highlight_ids: list[int],
    model_used: str,
) -> dict[str, Any]:
    ts = now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO reviews (game_id, style, title, content, rating_suggested, highlight_ids, model_used, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                game_id,
                style,
                title,
                content,
                rating_suggested,
                json.dumps(highlight_ids),
                model_used,
                ts,
            ),
        )
        rid = cur.lastrowid
        row = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()
    d = dict(row)
    d["highlight_ids"] = json.loads(d["highlight_ids"])
    return d


def get_review(review_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        r = conn.execute(
            """
            SELECT r.*, g.name AS game_name, g.cover_path AS game_cover
            FROM reviews r JOIN games g ON g.id = r.game_id
            WHERE r.id = ?
            """,
            (review_id,),
        ).fetchone()
    if not r:
        return None
    d = dict(r)
    try:
        d["highlight_ids"] = json.loads(d["highlight_ids"])
    except Exception:
        d["highlight_ids"] = []
    return d


def list_reviews(game_id: int | None = None) -> list[dict[str, Any]]:
    with get_db() as conn:
        if game_id is not None:
            rows = conn.execute(
                """
                SELECT r.*, g.name AS game_name, g.cover_path AS game_cover
                FROM reviews r JOIN games g ON g.id = r.game_id
                WHERE r.game_id = ?
                ORDER BY r.created_at DESC
                """,
                (game_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT r.*, g.name AS game_name, g.cover_path AS game_cover
                FROM reviews r JOIN games g ON g.id = r.game_id
                ORDER BY r.created_at DESC
                """
            ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["highlight_ids"] = json.loads(d["highlight_ids"])
        except Exception:
            d["highlight_ids"] = []
        out.append(d)
    return out


def delete_review(review_id: int) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM reviews WHERE id = ?", (review_id,))
        return cur.rowcount > 0


def delete_reviews_batch(review_ids: list[int]) -> int:
    clean_ids = sorted({int(x) for x in review_ids if not isinstance(x, bool) and (isinstance(x, int) or str(x).isdigit())})
    if not clean_ids:
        return 0
    total = 0
    with get_db() as conn:
        for i in range(0, len(clean_ids), 400):
            chunk = clean_ids[i:i + 400]
            ph = ",".join("?" for _ in chunk)
            cur = conn.execute(f"DELETE FROM reviews WHERE id IN ({ph})", chunk)
            total += int(cur.rowcount or 0)
    return total


def _unlink_poster_file(poster_path: str) -> None:
    raw = (poster_path or "").strip()
    if not raw:
        return
    p = Path(raw)
    candidates = [p] if p.is_absolute() else [get_active_exports_dir() / p, EXPORTS_DIR / p]
    for fp in candidates:
        if fp.exists() and fp.is_file():
            try:
                fp.unlink()
            except Exception:
                pass


def save_recap(
    period_type: str,
    start_date: str,
    end_date: str,
    label: str,
    ai_quote: str,
    ai_summary: str,
    stats: dict[str, Any],
    poster_path: str = "",
) -> dict[str, Any]:
    ts = now_iso()
    old_files: list[str] = []
    with get_db() as conn:
        # Auto-deduplicate older exported posters for the same recap period/label (keep only the latest!)
        if period_type == "custom":
            old_rows = conn.execute(
                "SELECT id, poster_path FROM recaps WHERE period_type = ? AND start_date = ? AND end_date = ? AND label = ?",
                (period_type, start_date, end_date, label),
            ).fetchall()
        else:
            old_rows = conn.execute(
                "SELECT id, poster_path FROM recaps WHERE period_type = ? AND label = ?",
                (period_type, label),
            ).fetchall()
        if old_rows:
            old_ids = [int(r["id"]) for r in old_rows]
            old_files = [str(r["poster_path"] or "") for r in old_rows if r["poster_path"] and str(r["poster_path"]) != str(poster_path)]
            ph = ",".join("?" for _ in old_ids)
            conn.execute(f"DELETE FROM recaps WHERE id IN ({ph})", old_ids)

        cur = conn.execute(
            """
            INSERT INTO recaps (period_type, start_date, end_date, label, ai_quote, ai_summary, stats_json, poster_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                period_type,
                start_date,
                end_date,
                label,
                ai_quote,
                ai_summary,
                json.dumps(stats, ensure_ascii=False),
                poster_path,
                ts,
            ),
        )
        rid = cur.lastrowid
        row = conn.execute("SELECT * FROM recaps WHERE id = ?", (rid,)).fetchone()
    for fp in old_files:
        _unlink_poster_file(fp)
    d = dict(row)
    d["stats"] = json.loads(d.pop("stats_json"))
    return d


def delete_recap(recap_id: int) -> bool:
    """Delete an exported recap record and remove its local PNG poster file."""
    old_path = ""
    with get_db() as conn:
        row = conn.execute("SELECT poster_path FROM recaps WHERE id = ?", (recap_id,)).fetchone()
        if not row:
            return False
        old_path = str(row["poster_path"] or "")
        conn.execute("DELETE FROM recaps WHERE id = ?", (recap_id,))
    if old_path:
        _unlink_poster_file(old_path)
    return True


def deduplicate_recaps() -> dict[str, Any]:
    """Deduplicate saved recap posters by period/label, keeping only the newest export for each."""
    removed_ids: list[int] = []
    removed_files: list[str] = []
    with get_db() as conn:
        rows = conn.execute("SELECT id, period_type, start_date, end_date, label, poster_path FROM recaps ORDER BY created_at DESC, id DESC").fetchall()
        seen: set[tuple[str, str, str, str]] = set()
        kept_files: set[str] = set()
        for r in rows:
            pt = str(r["period_type"] or "")
            lbl = str(r["label"] or "")
            key = (pt, lbl, str(r["start_date"] or "") if pt == "custom" else "", str(r["end_date"] or "") if pt == "custom" else "")
            if key in seen:
                removed_ids.append(int(r["id"]))
                if r["poster_path"]:
                    removed_files.append(str(r["poster_path"]))
            else:
                seen.add(key)
                if r["poster_path"]:
                    kept_files.add(str(r["poster_path"]).lower())
        if removed_ids:
            for i in range(0, len(removed_ids), 400):
                chunk = removed_ids[i:i + 400]
                ph = ",".join("?" for _ in chunk)
                conn.execute(f"DELETE FROM recaps WHERE id IN ({ph})", chunk)
    for fp in removed_files:
        if fp.lower() not in kept_files:
            _unlink_poster_file(fp)
    return {"ok": True, "removed": len(removed_ids)}


def get_recap(recap_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        r = conn.execute("SELECT * FROM recaps WHERE id = ?", (recap_id,)).fetchone()
    if not r:
        return None
    d = dict(r)
    try:
        d["stats"] = json.loads(d.pop("stats_json"))
    except Exception:
        d["stats"] = {}
    return d


def list_recaps(limit: int = 30) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM recaps ORDER BY created_at DESC, id DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["stats"] = json.loads(d.pop("stats_json"))
        except Exception:
            d["stats"] = {}
        out.append(d)
    return out


# --- Screenshot Sources (builtin + user custom historical screenshot directories) ---

def _hydrate_source(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["recursive"] = bool(d["recursive"])
    d["enabled"] = bool(d["enabled"])
    d["is_builtin"] = bool(d["is_builtin"])
    d["include_videos"] = bool(d.get("include_videos", 1))
    d["time_mode"] = d.get("time_mode") or "auto"
    return d


def list_screenshot_sources() -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT src.*, g.name AS game_name
            FROM screenshot_sources src
            LEFT JOIN games g ON g.id = src.game_id
            ORDER BY src.is_builtin DESC, src.id ASC
            """
        ).fetchall()
        # Refresh builtin count & per-source image/video breakdown live in a single grouped scan
        shot_agg_rows = conn.execute(
            """
            SELECT source_id,
                   COUNT(*) AS cnt,
                   SUM(CASE WHEN capture_type = 'folder' THEN 1 ELSE 0 END) AS folder_cnt
            FROM screenshots
            GROUP BY source_id
            """
        ).fetchall()
        vid_rows = conn.execute(
            """
            SELECT source_id, video_path, videos_json
            FROM sessions
            WHERE source_id IS NOT NULL AND (video_path != '' OR (videos_json != '' AND videos_json != '[]'))
            """
        ).fetchall()
    builtin_cnt = 0
    img_map: dict[int, int] = {}
    tot_map: dict[int, int] = {}
    for r in shot_agg_rows:
        sid_r = r["source_id"]
        if sid_r is None:
            builtin_cnt = int(r["cnt"] or 0)
        else:
            img_map[sid_r] = int(r["folder_cnt"] or 0)
            tot_map[sid_r] = int(r["cnt"] or 0)
    vid_map: dict[int, int] = {}
    for r in vid_rows:
        sid = r["source_id"]
        cnt = 0
        try:
            vl = json.loads(r["videos_json"] or "[]")
            if isinstance(vl, list) and vl:
                cnt = len([x for x in vl if isinstance(x, dict) and x.get("path")])
        except Exception:
            cnt = 0
        if cnt == 0 and r["video_path"]:
            cnt = 1
        vid_map[sid] = vid_map.get(sid, 0) + cnt
    out = []
    active_sc = str(get_active_screenshots_dir())
    for r in rows:
        d = _hydrate_source(r)
        if d["is_builtin"]:
            d["file_count"] = int(builtin_cnt)
            d["image_count"] = int(builtin_cnt)
            d["video_count"] = 0
            d["folder_path"] = active_sc
        else:
            sid = d["id"]
            d["image_count"] = img_map.get(sid, 0)
            d["video_count"] = vid_map.get(sid, 0)
            if sid in tot_map:
                d["file_count"] = tot_map[sid]
        out.append(d)
    return out


def get_screenshot_source(source_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT src.*, g.name AS game_name
            FROM screenshot_sources src
            LEFT JOIN games g ON g.id = src.game_id
            WHERE src.id = ?
            """,
            (source_id,),
        ).fetchone()
    return _hydrate_source(row) if row else None


def get_builtin_source_id() -> int | None:
    with get_db() as conn:
        row = conn.execute("SELECT id FROM screenshot_sources WHERE is_builtin = 1 LIMIT 1").fetchone()
    return int(row["id"]) if row else None


def create_screenshot_source(
    label: str,
    folder_path: str,
    game_id: int | None = None,
    platform: str = "Windows",
    recursive: bool = True,
    enabled: bool = True,
    include_videos: bool = True,
    time_mode: str = "auto",
) -> dict[str, Any]:
    ts = now_iso()
    tm = time_mode if time_mode in ("auto", "mtime", "exif") else "auto"
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO screenshot_sources (
                label, folder_path, game_id, platform, recursive, enabled, is_builtin, include_videos, time_mode, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
            """,
            (
                label.strip() or Path(folder_path).name or "历史截图目录",
                str(Path(folder_path).resolve()),
                game_id,
                platform or "Windows",
                1 if recursive else 0,
                1 if enabled else 0,
                1 if include_videos else 0,
                tm,
                ts,
            ),
        )
        sid = cur.lastrowid
    return get_screenshot_source(sid)  # type: ignore


def update_screenshot_source(source_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields, values = [], []
    for k in ("label", "folder_path", "game_id", "platform", "last_scanned_at", "file_count", "time_mode"):
        if k in patch:
            fields.append(f"{k} = ?")
            values.append(patch[k])
    for k in ("recursive", "enabled", "include_videos"):
        if k in patch:
            fields.append(f"{k} = ?")
            values.append(1 if patch[k] else 0)
    if not fields:
        return get_screenshot_source(source_id)
    values.append(source_id)
    with get_db() as conn:
        conn.execute(f"UPDATE screenshot_sources SET {', '.join(fields)} WHERE id = ?", values)
    return get_screenshot_source(source_id)


def _unlink_generated_source_frames(conn: sqlite3.Connection, source_id: int) -> None:
    """Clean up only GameChronicle-extracted video frame caches (never user's original external files)."""
    rows = conn.execute(
        "SELECT file_path, external_path FROM screenshots WHERE source_id = ? AND external_path = '' AND file_path != ''",
        (source_id,),
    ).fetchall()
    for r in rows:
        p = resolve_screenshot_path(dict(r))
        if p.exists() and p.is_file():
            try:
                p.unlink()
            except Exception:
                pass


def clear_source_records(source_id: int) -> None:
    """Remove indexed sessions & screenshots derived from a custom directory (never touches user files!)."""
    with get_db() as conn:
        _unlink_generated_source_frames(conn, source_id)
        conn.execute("DELETE FROM screenshots WHERE source_id = ?", (source_id,))
        conn.execute("DELETE FROM sessions WHERE source_id = ?", (source_id,))


def delete_screenshot_source(source_id: int) -> bool:
    src = get_screenshot_source(source_id)
    if not src or src["is_builtin"]:
        return False
    with get_db() as conn:
        _unlink_generated_source_frames(conn, source_id)
        conn.execute("DELETE FROM screenshots WHERE source_id = ?", (source_id,))
        conn.execute("DELETE FROM sessions WHERE source_id = ?", (source_id,))
        cur = conn.execute("DELETE FROM screenshot_sources WHERE id = ?", (source_id,))
        return cur.rowcount > 0


# --- Recap AI Commentary Persistent Cache (per period tab + date range + selected sources + tone) ---

def _norm_recap_tone(tone: str | None) -> str:
    t = (tone or "warm").strip().lower()
    return t if t in ("warm", "roast", "chuuni", "magazine") else "warm"


def _recap_cache_key(
    period_type: str,
    start_date: str,
    end_date: str,
    source_ids: list[int],
    tone: str = "warm",
) -> tuple[str, str]:
    src_key = ",".join(str(x) for x in sorted({int(i) for i in (source_ids or [])}))
    t = _norm_recap_tone(tone)
    base = f"{period_type}|{start_date}|{end_date}|{src_key}"
    return (base if t == "warm" else f"{base}|{t}", src_key)


def _hydrate_recap_ai_row(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if not row:
        return None
    d = dict(row)
    try:
        kw = json.loads(d.pop("keywords_json", "[]") or "[]")
        d["keywords"] = [str(x).strip() for x in kw if str(x).strip()][:5] if isinstance(kw, list) else []
    except Exception:
        d["keywords"] = []
    d["persona_title"] = str(d.get("persona_title") or "").strip()
    d["tone"] = _norm_recap_tone(d.get("tone"))
    try:
        fl = json.loads(d.pop("film_lines_json", "{}") or "{}")
        d["film_lines"] = {str(k): str(v).strip() for k, v in fl.items() if str(v).strip()} if isinstance(fl, dict) else {}
    except Exception:
        d["film_lines"] = {}
    return d


def get_recap_ai_cache(
    period_type: str,
    start_date: str,
    end_date: str,
    source_ids: list[int],
    tone: str = "warm",
) -> dict[str, Any] | None:
    ckey, _ = _recap_cache_key(period_type, start_date, end_date, source_ids, tone=tone)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM recap_ai_cache WHERE cache_key = ?", (ckey,)).fetchone()
    return _hydrate_recap_ai_row(row)


def get_recap_ai_cache_all_tones(
    period_type: str,
    start_date: str,
    end_date: str,
    source_ids: list[int],
) -> dict[str, dict[str, Any]]:
    tones = ("warm", "roast", "chuuni", "magazine")
    key_to_tone = {
        _recap_cache_key(period_type, start_date, end_date, source_ids, tone=t)[0]: t
        for t in tones
    }
    keys = list(key_to_tone.keys())
    ph = ",".join("?" for _ in keys)
    with get_db() as conn:
        rows = conn.execute(f"SELECT * FROM recap_ai_cache WHERE cache_key IN ({ph})", keys).fetchall()
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        hydrated = _hydrate_recap_ai_row(r)
        if hydrated:
            t = key_to_tone.get(str(r["cache_key"]))
            if t:
                out[t] = hydrated
    return out


def set_recap_ai_cache(
    period_type: str,
    start_date: str,
    end_date: str,
    source_ids: list[int],
    ai_quote: str,
    ai_summary: str,
    model_used: str = "",
    tone: str = "warm",
    keywords: list[str] | None = None,
    persona_title: str = "",
    film_lines: dict[str, str] | None = None,
) -> dict[str, Any]:
    t = _norm_recap_tone(tone)
    ckey, src_key = _recap_cache_key(period_type, start_date, end_date, source_ids, tone=t)
    ts = now_iso()
    kw_list = [str(x).strip().lstrip("#") for x in (keywords or []) if str(x).strip()][:5]
    fl_clean = {str(k): str(v).strip()[:160] for k, v in (film_lines or {}).items() if str(v).strip()}
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO recap_ai_cache (
                cache_key, period_type, start_date, end_date, source_key,
                ai_quote, ai_summary, model_used, updated_at, keywords_json, persona_title, tone, film_lines_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                ai_quote = excluded.ai_quote,
                ai_summary = excluded.ai_summary,
                model_used = excluded.model_used,
                updated_at = excluded.updated_at,
                keywords_json = excluded.keywords_json,
                persona_title = excluded.persona_title,
                tone = excluded.tone,
                film_lines_json = excluded.film_lines_json
            """,
            (
                ckey,
                period_type,
                start_date,
                end_date,
                src_key,
                ai_quote,
                ai_summary,
                model_used,
                ts,
                json.dumps(kw_list, ensure_ascii=False),
                (persona_title or "").strip(),
                t,
                json.dumps(fl_clean, ensure_ascii=False),
            ),
        )
        row = conn.execute("SELECT * FROM recap_ai_cache WHERE cache_key = ?", (ckey,)).fetchone()
    return _hydrate_recap_ai_row(row)  # type: ignore


def delete_recap_ai_cache(
    period_type: str,
    start_date: str,
    end_date: str,
    source_ids: list[int],
    tone: str | None = None,
) -> bool:
    if tone:
        ckey, _ = _recap_cache_key(period_type, start_date, end_date, source_ids, tone=tone)
        with get_db() as conn:
            cur = conn.execute("DELETE FROM recap_ai_cache WHERE cache_key = ?", (ckey,))
            return cur.rowcount > 0
    # Clear all tones for this period/source window
    keys = [_recap_cache_key(period_type, start_date, end_date, source_ids, tone=t)[0] for t in ("warm", "roast", "chuuni", "magazine")]
    ph = ",".join("?" for _ in keys)
    with get_db() as conn:
        cur = conn.execute(f"DELETE FROM recap_ai_cache WHERE cache_key IN ({ph})", keys)
        return cur.rowcount > 0


# --- Game Performance Aggregation & Visual Digest Cache ---

def get_game_perf_summary(game_id: int) -> dict[str, Any]:
    """Aggregate real zero-injection performance telemetry across all recorded sessions of a game."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT perf_json FROM sessions WHERE game_id = ? AND perf_json != '' AND perf_json != '{}'",
            (game_id,),
        ).fetchall()
    if not rows:
        return {}
    gpu_name = ""
    fps_avgs, fps_1lows, fps_01lows, stutters_sum = [], [], [], 0
    gpu_utils, gpu_temps, gpu_vrams, gpu_vram_total = [], [], [], 0
    gpu_powers, cpu_avgs, ram_maxs, ram_total = [], [], [], 0.0
    sessions_with_perf = 0
    for r in rows:
        try:
            p = json.loads(r["perf_json"])
        except Exception:
            continue
        if not isinstance(p, dict) or (not p.get("sample_count") and not p.get("fps_avg")):
            continue
        sessions_with_perf += 1
        if p.get("gpu_name") and not gpu_name:
            gpu_name = str(p["gpu_name"])
        if p.get("fps_avg"):
            fps_avgs.append(float(p["fps_avg"]))
        if p.get("fps_1low"):
            fps_1lows.append(float(p["fps_1low"]))
        if p.get("fps_01low"):
            fps_01lows.append(float(p["fps_01low"]))
        stutters_sum += int(p.get("stutter_count") or 0)
        if p.get("gpu_util_avg") is not None:
            gpu_utils.append(float(p["gpu_util_avg"]))
        if p.get("gpu_temp_max") is not None:
            gpu_temps.append(float(p["gpu_temp_max"]))
        if p.get("gpu_vram_max_mb") is not None:
            gpu_vrams.append(int(p["gpu_vram_max_mb"]))
        if p.get("gpu_vram_total_mb"):
            gpu_vram_total = max(gpu_vram_total, int(p["gpu_vram_total_mb"]))
        if p.get("gpu_power_avg_w") is not None:
            gpu_powers.append(float(p["gpu_power_avg_w"]))
        if p.get("cpu_avg_pct") is not None:
            cpu_avgs.append(float(p["cpu_avg_pct"]))
        if p.get("ram_max_gb") is not None:
            ram_maxs.append(float(p["ram_max_gb"]))
        if p.get("ram_total_gb"):
            ram_total = max(ram_total, float(p["ram_total_gb"]))

    if not sessions_with_perf:
        return {}
    out: dict[str, Any] = {
        "sessions_sampled": sessions_with_perf,
        "gpu_name": gpu_name,
    }
    if fps_avgs:
        out["fps_avg"] = round(sum(fps_avgs) / len(fps_avgs), 1)
    if fps_1lows:
        out["fps_1low"] = round(sum(fps_1lows) / len(fps_1lows), 1)
    if fps_01lows:
        out["fps_01low"] = round(sum(fps_01lows) / len(fps_01lows), 1)
    if fps_avgs:
        out["stutter_count"] = stutters_sum
    if gpu_utils:
        out["gpu_util_avg"] = round(sum(gpu_utils) / len(gpu_utils), 1)
    if gpu_temps:
        out["gpu_temp_max"] = int(round(max(gpu_temps)))
    if gpu_vrams:
        out["gpu_vram_max_mb"] = max(gpu_vrams)
        out["gpu_vram_total_mb"] = gpu_vram_total
    if gpu_powers:
        out["gpu_power_avg_w"] = round(sum(gpu_powers) / len(gpu_powers), 1)
    if cpu_avgs:
        out["cpu_avg_pct"] = round(sum(cpu_avgs) / len(cpu_avgs), 1)
    if ram_maxs:
        out["ram_max_gb"] = round(max(ram_maxs), 1)
        out["ram_total_gb"] = ram_total
    return out


def get_visual_digest(cache_key: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM game_visual_digests WHERE cache_key = ?", (cache_key,)).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        d["batches"] = json.loads(d.pop("batches_json") or "[]")
    except Exception:
        d["batches"] = []
    return d


def set_visual_digest(
    cache_key: str,
    game_id: int | None,
    shot_count: int,
    digest_text: str,
    batches: list[str],
    model_used: str = "",
) -> dict[str, Any]:
    ts = now_iso()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO game_visual_digests (
                cache_key, game_id, shot_count, digest_text, batches_json, model_used, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                shot_count = excluded.shot_count,
                digest_text = excluded.digest_text,
                batches_json = excluded.batches_json,
                model_used = excluded.model_used,
                updated_at = excluded.updated_at
            """,
            (cache_key, game_id, int(shot_count), digest_text, json.dumps(batches, ensure_ascii=False), model_used, ts),
        )
    return get_visual_digest(cache_key)  # type: ignore


def _parse_iso_dt(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.strptime(str(s)[:19].replace("T", " "), "%Y-%m-%d %H:%M:%S")
    except Exception:
        return None


def consolidate_nearby_sessions(
    gap_minutes: int = 90,
    game_id: int | None = None,
) -> dict[str, Any]:
    """Merge nearby historical folder/video sessions of the same game into unified multi-media sessions.

    Preserves all video clips (in `videos_json`), stamps every video keyframe with its exact `video_path`
    and `video_offset`, preserves AI summaries & user notes, and eliminates split rows where a game's
    screenshots and short clips from the same sitting were previously split across separate cards.
    """
    gap_sec = max(10, int(gap_minutes)) * 60
    merged_groups = 0
    removed_sessions = 0
    affected_games: set[int] = set()

    with get_db() as conn:
        if game_id is not None:
            rows = conn.execute(
                """
                SELECT * FROM sessions
                WHERE game_id = ? AND source IN ('folder', 'video')
                ORDER BY game_id ASC, started_at ASC, id ASC
                """,
                (game_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM sessions
                WHERE source IN ('folder', 'video')
                ORDER BY game_id ASC, started_at ASC, id ASC
                """
            ).fetchall()

        by_game: dict[int, list[dict[str, Any]]] = {}
        for r in rows:
            s = _hydrate_session(r)
            dt = _parse_iso_dt(s.get("started_at"))
            if dt is None:
                continue
            end_dt = _parse_iso_dt(s.get("ended_at")) or dt
            if end_dt < dt:
                end_dt = dt
            s["_start_dt"] = dt
            s["_end_dt"] = end_dt
            by_game.setdefault((int(s["game_id"]), s.get("source_id"), s.get("edition_id")), []).append(s)

        for (gid, _sid_k, _eid_k), slist in by_game.items():
            if len(slist) < 2:
                continue
            slist.sort(key=lambda x: (x["_start_dt"], x["id"]))
            clusters: list[list[dict[str, Any]]] = []
            for s in slist:
                if not clusters:
                    clusters.append([s])
                    continue
                cur = clusters[-1]
                cur_end = max(x["_end_dt"] for x in cur)
                if (s["_start_dt"] - cur_end).total_seconds() <= gap_sec:
                    cur.append(s)
                else:
                    clusters.append([s])

            for cl in clusters:
                if len(cl) < 2:
                    continue
                # Pick keeper: prefer one that already has an AI summary, else earliest session
                keeper = next((x for x in cl if x.get("ai_status") == "done"), cl[0])
                others = [x for x in cl if x["id"] != keeper["id"]]

                # Stamp legacy video keyframes with exact video_path & video_offset BEFORE merging
                for s in cl:
                    svids = s.get("videos") or []
                    if len(svids) == 1:
                        vp = svids[0]["path"]
                        vdur = float(svids[0].get("duration_seconds") or s.get("duration_seconds") or 0)
                        vstart = _parse_iso_dt(svids[0].get("started_at")) or s["_start_dt"]
                        sh_rows = conn.execute(
                            """
                            SELECT id, captured_at, capture_type, video_path, video_offset
                            FROM screenshots
                            WHERE session_id = ?
                            ORDER BY captured_at ASC, id ASC
                            """,
                            (s["id"],),
                        ).fetchall()
                        vid_sh = [sr for sr in sh_rows if sr["capture_type"] == "video" and not sr["video_path"]]
                        for idx_v, sr in enumerate(vid_sh):
                            off = 0.0
                            sdt = _parse_iso_dt(sr["captured_at"])
                            if sdt and vstart:
                                diff = (sdt - vstart).total_seconds()
                                if 0 <= diff <= max(vdur + 5.0, 60.0):
                                    off = round(diff, 2)
                                elif vdur > 0:
                                    off = round((idx_v / max(1, len(vid_sh))) * vdur, 2)
                            elif vdur > 0:
                                off = round((idx_v / max(1, len(vid_sh))) * vdur, 2)
                            conn.execute(
                                "UPDATE screenshots SET video_path = ?, video_offset = ? WHERE id = ?",
                                (vp, off, sr["id"]),
                            )

                # Combine & deduplicate video clips chronologically
                seen_vpaths: set[str] = set()
                merged_videos: list[dict[str, Any]] = []
                for s in cl:
                    for vc in s.get("videos") or []:
                        p_raw = str(vc.get("path") or "").strip()
                        if not p_raw:
                            continue
                        p_key = p_raw.lower()
                        if p_key in seen_vpaths:
                            continue
                        seen_vpaths.add(p_key)
                        merged_videos.append(
                            {
                                "path": p_raw,
                                "name": vc.get("name") or Path(p_raw).name,
                                "started_at": vc.get("started_at") or s["started_at"],
                                "duration_seconds": int(vc.get("duration_seconds") or 0),
                            }
                        )
                merged_videos.sort(key=lambda x: x.get("started_at") or "")

                # Reassign all screenshots into keeper session (chunked for SQLite variable limits)
                other_ids = [x["id"] for x in others]
                for i in range(0, len(other_ids), 400):
                    chunk = other_ids[i:i + 400]
                    ph = ",".join("?" for _ in chunk)
                    conn.execute(
                        f"UPDATE screenshots SET session_id = ? WHERE session_id IN ({ph})",
                        [keeper["id"], *chunk],
                    )

                # Compute unified timestamps & realistic duration
                min_dt = min(x["_start_dt"] for x in cl)
                max_dt = max(x["_end_dt"] for x in cl)
                span_sec = max(0, int((max_dt - min_dt).total_seconds()))
                total_vid_dur = sum(int(v.get("duration_seconds") or 0) for v in merged_videos)
                has_non_vid_shots = (
                    conn.execute(
                        "SELECT COUNT(*) FROM screenshots WHERE session_id = ? AND capture_type != 'video'",
                        (keeper["id"],),
                    ).fetchone()[0]
                    > 0
                )
                if has_non_vid_shots:
                    new_dur = max(900, span_sec + 600, total_vid_dur)
                else:
                    last_vdur = int(merged_videos[-1].get("duration_seconds") or 0) if merged_videos else 0
                    new_dur = max(total_vid_dur, span_sec + last_vdur) if span_sec <= 1800 else max(total_vid_dur, span_sec)
                    new_dur = max(1, new_dur)

                # Cleanly merge notes (strip redundant per-clip '录像解析：xxx.mp4' prefixes when multi-clip)
                dir_labels: list[str] = []
                custom_notes: list[str] = []
                for s in cl:
                    raw_n = (s.get("user_note") or "").strip()
                    if not raw_n:
                        continue
                    for seg in raw_n.split("|"):
                        seg = seg.strip()
                        if not seg:
                            continue
                        if seg.startswith("录像解析："):
                            continue
                        if seg.startswith("来自历史目录：") or seg.startswith("来自目录："):
                            lbl = seg.split("：", 1)[1].strip()
                            if lbl and lbl not in dir_labels:
                                dir_labels.append(lbl)
                        elif seg not in custom_notes:
                            custom_notes.append(seg)

                note_parts: list[str] = []
                if dir_labels:
                    v_suffix = f"（含 {len(merged_videos)} 段录像）" if merged_videos else ""
                    note_parts.append(f"来自历史目录：{' / '.join(dir_labels)}{v_suffix}")
                elif merged_videos:
                    note_parts.append(f"合并游玩历程（含 {len(merged_videos)} 段录像）")
                note_parts.extend(custom_notes)
                merged_note = " | ".join(note_parts)

                # Keep first non-null source_id
                src_id = keeper.get("source_id") or next((x.get("source_id") for x in cl if x.get("source_id")), None)
                conn.execute(
                    """
                    UPDATE sessions
                    SET started_at = ?, ended_at = ?, duration_seconds = ?,
                        user_note = ?, source_id = ?, video_path = ?, videos_json = ?
                    WHERE id = ?
                    """,
                    (
                        min_dt.strftime("%Y-%m-%d %H:%M:%S"),
                        max_dt.strftime("%Y-%m-%d %H:%M:%S"),
                        int(new_dur),
                        merged_note,
                        src_id,
                        merged_videos[0]["path"] if merged_videos else "",
                        json.dumps(merged_videos, ensure_ascii=False),
                        keeper["id"],
                    ),
                )
                for i in range(0, len(other_ids), 400):
                    chunk = other_ids[i:i + 400]
                    ph = ",".join("?" for _ in chunk)
                    conn.execute(f"DELETE FROM sessions WHERE id IN ({ph})", chunk)
                merged_groups += 1
                removed_sessions += len(other_ids)
                affected_games.add(gid)

    return {
        "ok": True,
        "merged_groups": merged_groups,
        "removed_sessions": removed_sessions,
        "affected_games": len(affected_games),
    }


def cleanup_empty_sessions(include_short_manual: bool = True) -> dict[str, Any]:
    """Remove 0-screenshot ghost sessions while preserving live, LoL match, video, AI, and intentional manual logs."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT s.id, s.source, s.ended_at, s.duration_seconds, s.user_note,
                   s.video_path, s.videos_json, s.match_json, s.ai_summary, s.ai_review
            FROM sessions s
            WHERE NOT EXISTS (SELECT 1 FROM screenshots sh WHERE sh.session_id = s.id)
            """
        ).fetchall()
        to_delete: list[int] = []
        for r in rows:
            # Never touch currently running live sessions
            if not str(r["ended_at"] or "").strip():
                continue
            src = str(r["source"] or "")
            dur = int(r["duration_seconds"] or 0)
            note = (r["user_note"] or "").strip()
            vpath = str(r["video_path"] or "").strip()
            vjson = str(r["videos_json"] or "").strip()
            mjson = str(r["match_json"] or "").strip()
            ai_sum = str(r["ai_summary"] or "").strip()
            ai_rev = str(r["ai_review"] or "").strip()
            # Protect LoL match records, video sessions, and sessions carrying AI summaries/reviews
            if src in ("lcu_match", "rofl_match") or vpath or (vjson and vjson != "[]") or (mjson and mjson != "[]") or ai_sum or ai_rev:
                continue
            # Keep intentional manual logs & timer-only manual_track sessions (>= 60s or with note)
            if src in ("manual", "manual_track"):
                if include_short_manual and dur < 60 and not note:
                    to_delete.append(int(r["id"]))
                continue
            to_delete.append(int(r["id"]))
        if to_delete:
            for i in range(0, len(to_delete), 400):
                chunk = to_delete[i:i + 400]
                ph = ",".join("?" for _ in chunk)
                conn.execute(f"DELETE FROM sessions WHERE id IN ({ph})", chunk)
    return {"ok": True, "removed": len(to_delete), "session_ids": to_delete}


# --- Game Achievements / Trophies Detail CRUD ---

def upsert_game_achievements(game_id: int, platform: str, items: list[dict[str, Any]]) -> dict[str, Any]:
    """Batch upsert detailed achievements/trophies for a game + platform and refresh game summary counters."""
    ts = now_iso()
    plat = (platform or "Steam").strip()
    count = 0
    with get_db() as conn:
        for it in items or []:
            api_name = str(it.get("api_name") or "").strip()
            if not api_name:
                continue
            conn.execute(
                """
                INSERT INTO game_achievements (
                    game_id, platform, api_name, title, description, icon_url, icon_gray_url,
                    rarity_pct, trophy_type, gamerscore, unlocked, unlocked_at, hidden, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(game_id, platform, api_name) DO UPDATE SET
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE game_achievements.title END,
                    description = CASE WHEN excluded.description != '' THEN excluded.description ELSE game_achievements.description END,
                    icon_url = CASE WHEN excluded.icon_url != '' THEN excluded.icon_url ELSE game_achievements.icon_url END,
                    icon_gray_url = CASE WHEN excluded.icon_gray_url != '' THEN excluded.icon_gray_url ELSE game_achievements.icon_gray_url END,
                    rarity_pct = COALESCE(excluded.rarity_pct, game_achievements.rarity_pct),
                    trophy_type = CASE WHEN excluded.trophy_type != '' THEN excluded.trophy_type ELSE game_achievements.trophy_type END,
                    gamerscore = CASE WHEN excluded.gamerscore > 0 THEN excluded.gamerscore ELSE game_achievements.gamerscore END,
                    unlocked = MAX(game_achievements.unlocked, excluded.unlocked),
                    unlocked_at = CASE WHEN excluded.unlocked_at != '' THEN excluded.unlocked_at ELSE game_achievements.unlocked_at END,
                    hidden = excluded.hidden,
                    updated_at = excluded.updated_at
                """,
                (
                    game_id,
                    plat,
                    api_name,
                    str(it.get("title") or api_name),
                    str(it.get("description") or ""),
                    str(it.get("icon_url") or ""),
                    str(it.get("icon_gray_url") or ""),
                    float(it["rarity_pct"]) if it.get("rarity_pct") is not None else None,
                    str(it.get("trophy_type") or ""),
                    int(it.get("gamerscore") or 0),
                    1 if it.get("unlocked") else 0,
                    str(it.get("unlocked_at") or ""),
                    1 if it.get("hidden") else 0,
                    ts,
                ),
            )
            count += 1
        # Update parent game aggregate counters using per-platform MAX (prevents 2x inflation on merged games)
        agg = conn.execute(
            """
            SELECT MAX(tot) AS tot, MAX(unl) AS unl, MAX(rare) AS rare
            FROM (
                SELECT COUNT(*) AS tot,
                       SUM(CASE WHEN unlocked = 1 THEN 1 ELSE 0 END) AS unl,
                       SUM(CASE WHEN unlocked = 1 AND (
                           (rarity_pct IS NOT NULL AND rarity_pct > 0 AND rarity_pct <= 10.0)
                           OR lower(trophy_type) IN ('gold', 'platinum')
                       ) THEN 1 ELSE 0 END) AS rare
                FROM game_achievements
                WHERE game_id = ?
                GROUP BY platform
            )
            """,
            (game_id,),
        ).fetchone()
        if agg and int(agg["tot"] or 0) > 0:
            cur_g = conn.execute(
                "SELECT achievements_unlocked, achievements_total, rare_achievements FROM games WHERE id = ?",
                (game_id,),
            ).fetchone()
            if cur_g:
                new_tot = max(int(cur_g["achievements_total"] or 0), int(agg["tot"] or 0))
                new_unl = max(int(cur_g["achievements_unlocked"] or 0), int(agg["unl"] or 0))
                new_rare = max(int(cur_g["rare_achievements"] or 0), int(agg["rare"] or 0))
                conn.execute(
                    "UPDATE games SET achievements_unlocked = ?, achievements_total = ?, rare_achievements = ? WHERE id = ?",
                    (new_unl, new_tot, new_rare, game_id),
                )
    return {"ok": True, "upserted": count}


def list_game_achievements(game_id: int | None = None, platform: str = "", unlocked_only: bool = False, limit: int = 500) -> list[dict[str, Any]]:
    q = """
        SELECT ga.*, g.name AS game_name, g.cover_path AS game_cover
        FROM game_achievements ga
        JOIN games g ON g.id = ga.game_id
        WHERE 1=1
    """
    params: list[Any] = []
    if game_id is not None:
        q += " AND ga.game_id = ?"
        params.append(game_id)
    if platform:
        q += " AND ga.platform = ?"
        params.append(platform)
    if unlocked_only:
        q += " AND ga.unlocked = 1"
    q += " ORDER BY ga.unlocked DESC, CASE WHEN ga.unlocked_at != '' THEN ga.unlocked_at ELSE '0000' END DESC, COALESCE(ga.rarity_pct, 999) ASC, ga.id ASC LIMIT ?"
    params.append(limit)
    with get_db() as conn:
        rows = conn.execute(q, params).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["unlocked"] = bool(d["unlocked"])
        d["hidden"] = bool(d["hidden"])
        out.append(d)
    return out


# --- Game MODs CRUD ---

def list_game_mods(game_id: int) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM game_mods WHERE game_id = ? ORDER BY enabled DESC, installed_at DESC, id DESC",
            (game_id,),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["enabled"] = bool(d["enabled"])
        out.append(d)
    return out


def upsert_game_mod(game_id: int, mod: dict[str, Any]) -> dict[str, Any]:
    ts = now_iso()
    mpath = str(mod.get("mod_path") or "").strip()
    if not mpath:
        raise ValueError("mod_path 不能为空")
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO game_mods (
                game_id, name, version, author, source, mod_path, disabled_path, enabled, size_bytes, description, installed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(game_id, mod_path) DO UPDATE SET
                name = excluded.name,
                version = CASE WHEN excluded.version != '' THEN excluded.version ELSE game_mods.version END,
                author = CASE WHEN excluded.author != '' THEN excluded.author ELSE game_mods.author END,
                source = excluded.source,
                disabled_path = excluded.disabled_path,
                enabled = excluded.enabled,
                size_bytes = excluded.size_bytes,
                description = CASE WHEN excluded.description != '' THEN excluded.description ELSE game_mods.description END
            """,
            (
                game_id,
                str(mod.get("name") or Path(mpath).name),
                str(mod.get("version") or ""),
                str(mod.get("author") or ""),
                str(mod.get("source") or "local"),
                mpath,
                str(mod.get("disabled_path") or ""),
                1 if mod.get("enabled", True) else 0,
                int(mod.get("size_bytes") or 0),
                str(mod.get("description") or ""),
                str(mod.get("installed_at") or ts),
            ),
        )
        row = conn.execute("SELECT * FROM game_mods WHERE game_id = ? AND mod_path = ?", (game_id, mpath)).fetchone()
    d = dict(row)
    d["enabled"] = bool(d["enabled"])
    return d


def get_game_mod(mod_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM game_mods WHERE id = ?", (mod_id,)).fetchone()
    if not row:
        return None
    d = dict(row)
    d["enabled"] = bool(d["enabled"])
    return d


def update_game_mod(mod_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields, vals = [], []
    for k in ("name", "version", "author", "mod_path", "disabled_path", "description", "size_bytes"):
        if k in patch:
            fields.append(f"{k} = ?")
            vals.append(patch[k])
    if "enabled" in patch:
        fields.append("enabled = ?")
        vals.append(1 if patch["enabled"] else 0)
    if not fields:
        return get_game_mod(mod_id)
    vals.append(mod_id)
    with get_db() as conn:
        conn.execute(f"UPDATE game_mods SET {', '.join(fields)} WHERE id = ?", vals)
    return get_game_mod(mod_id)


def delete_game_mod(mod_id: int) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM game_mods WHERE id = ?", (mod_id,))
        return cur.rowcount > 0


# --- Dynamic Collections CRUD ---

def _hydrate_collection(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    try:
        d["rules"] = json.loads(d.pop("rules_json") or "{}")
    except Exception:
        d["rules"] = {}
    try:
        d["game_ids"] = json.loads(d.pop("game_ids_json") or "[]")
    except Exception:
        d["game_ids"] = []
    d["is_builtin"] = bool(d.get("is_builtin", 0))
    return d


def list_collections() -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM collections ORDER BY sort_order ASC, id ASC").fetchall()
    return [_hydrate_collection(r) for r in rows]


def create_collection(
    name: str,
    icon: str = "🏷️",
    color: str = "",
    kind: str = "dynamic",
    rules: dict[str, Any] | None = None,
    game_ids: list[int] | None = None,
) -> dict[str, Any]:
    nm = (name or "").strip()[:40]
    if not nm:
        raise ValueError("分类名称不能为空")
    knd = kind if kind in ("dynamic", "manual") else "dynamic"
    ts = now_iso()
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO collections (name, icon, color, kind, rules_json, game_ids_json, is_builtin, sort_order, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, 100, ?)
            """,
            (nm, (icon or "🏷️")[:8], (color or "")[:20], knd, json.dumps(rules or {}, ensure_ascii=False), json.dumps(game_ids or []), ts),
        )
        row = conn.execute("SELECT * FROM collections WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _hydrate_collection(row)


def update_collection(col_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    fields, vals = [], []
    for k in ("name", "icon", "color", "kind", "sort_order"):
        if k in patch and patch[k] is not None:
            fields.append(f"{k} = ?")
            vals.append(patch[k])
    if "rules" in patch:
        fields.append("rules_json = ?")
        vals.append(json.dumps(patch["rules"] or {}, ensure_ascii=False))
    if "game_ids" in patch:
        fields.append("game_ids_json = ?")
        vals.append(json.dumps([int(x) for x in (patch["game_ids"] or []) if str(x).isdigit() or isinstance(x, int)]))
    if not fields:
        return None
    vals.append(col_id)
    with get_db() as conn:
        conn.execute(f"UPDATE collections SET {', '.join(fields)} WHERE id = ?", vals)
        row = conn.execute("SELECT * FROM collections WHERE id = ?", (col_id,)).fetchone()
    return _hydrate_collection(row) if row else None


def delete_collection(col_id: int) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM collections WHERE id = ?", (col_id,))
        return cur.rowcount > 0


# --- Game Ratings / Reputation ---

def list_game_ratings(game_id: int) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM game_ratings WHERE game_id = ? ORDER BY id ASC", (game_id,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["is_manual"] = bool(d["is_manual"])
        try:
            d["extra"] = json.loads(d.pop("extra_json") or "{}")
        except Exception:
            d["extra"] = {}
        out.append(d)
    return out


def upsert_game_rating(game_id: int, rec: dict[str, Any], manual: bool = False) -> None:
    ts = now_iso()
    with get_db() as conn:
        if not manual:
            cur = conn.execute("SELECT is_manual FROM game_ratings WHERE game_id = ? AND source = ?", (game_id, rec["source"])).fetchone()
            if cur and cur["is_manual"]:
                return  # never overwrite user's manual entry
        conn.execute(
            """
            INSERT INTO game_ratings (game_id, source, score100, raw, count, label, url, method, is_manual, extra_json, fetched_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(game_id, source) DO UPDATE SET
                score100 = excluded.score100, raw = excluded.raw, count = excluded.count, label = excluded.label,
                url = excluded.url, method = excluded.method, is_manual = excluded.is_manual,
                extra_json = excluded.extra_json, fetched_at = excluded.fetched_at
            """,
            (
                game_id,
                rec["source"],
                float(rec["score100"]) if rec.get("score100") is not None else None,
                str(rec.get("raw") or "")[:40],
                int(rec.get("count") or 0),
                str(rec.get("label") or "")[:120],
                str(rec.get("url") or "")[:400],
                "manual" if manual else str(rec.get("method") or "api"),
                1 if manual else 0,
                json.dumps(rec.get("extra") or {}, ensure_ascii=False),
                ts,
            ),
        )


def delete_game_rating(game_id: int, source: str) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM game_ratings WHERE game_id = ? AND source = ?", (game_id, source))
        return cur.rowcount > 0


def update_game_rating_meta(game_id: int, patch: dict[str, Any]) -> None:
    """Update reputation metadata WITHOUT bumping updated_at (so batch refresh never reorders the library)."""
    allowed = {k: v for k, v in patch.items() if k in ("en_name", "gc_score_note", "gc_ai_adjust")}
    if not allowed:
        return
    sets = ", ".join(f"{k} = ?" for k in allowed)
    with get_db() as conn:
        conn.execute(f"UPDATE games SET {sets} WHERE id = ?", [*allowed.values(), game_id])


def update_game_reputation(game_id: int, score: float | None, rarity: str, confidence: str) -> None:
    with get_db() as conn:
        conn.execute(
            "UPDATE games SET gc_score = ?, gc_rarity = ?, gc_confidence = ?, rating_updated_at = ? WHERE id = ?",
            (score, rarity or "", confidence or "", now_iso(), game_id),
        )



def update_game_tags(
    game_id: int,
    custom_tags: list[str] | None = None,
    auto_tags: list[dict[str, Any]] | None = None,
    tag_source: str | None = None,
    genres: list[str] | None = None,
    release_year: int | None = None,
) -> None:
    """Write classification data WITHOUT bumping updated_at (batch jobs must not reorder the library)."""
    sets: list[str] = []
    vals: list[Any] = []
    if custom_tags is not None:
        clean: list[str] = []
        for t in custom_tags:
            s = str(t or "").strip().lstrip("#").strip()
            if s and s not in clean:
                clean.append(s[:24])
        sets.append("custom_tags = ?")
        vals.append(json.dumps(clean[:20], ensure_ascii=False))
    if auto_tags is not None:
        sets.append("auto_tags = ?")
        vals.append(json.dumps(auto_tags[:30], ensure_ascii=False))
    if tag_source is not None:
        sets.append("tag_source = ?")
        vals.append(tag_source)
    if genres is not None:
        sets.append("genres = ?")
        vals.append(json.dumps([g for g in genres if g][:4], ensure_ascii=False))
    if release_year is not None:
        sets.append("release_year = ?")
        vals.append(int(release_year))
    if not sets:
        return
    with get_db() as conn:
        conn.execute(f"UPDATE games SET {', '.join(sets)} WHERE id = ?", [*vals, game_id])


def add_game_aliases(game_id: int, new_aliases: list[str]) -> None:
    """Merge multilingual aliases (CN / EN / JP / nicknames) into games.aliases WITHOUT bumping updated_at."""
    cleaned: list[str] = []
    for a in new_aliases or []:
        s = str(a or "").strip()
        if s and len(s) <= 120 and s not in cleaned:
            cleaned.append(s)
    if not cleaned:
        return
    with get_db() as conn:
        row = conn.execute("SELECT name, aliases FROM games WHERE id = ?", (game_id,)).fetchone()
        if not row:
            return
        cur_name = str(row["name"] or "").strip().lower()
        try:
            existing = json.loads(row["aliases"] or "[]")
            if not isinstance(existing, list):
                existing = []
        except Exception:
            existing = []
        seen = {str(x).strip().lower() for x in existing} | {cur_name}
        changed = False
        for s in cleaned:
            if s.lower() not in seen:
                existing.append(s)
                seen.add(s.lower())
                changed = True
        if changed:
            conn.execute("UPDATE games SET aliases = ? WHERE id = ?", (json.dumps(existing[:16], ensure_ascii=False), game_id))


def update_game_description(
    game_id: int,
    description: str = "",
    official_intro: str | None = None,
    official_intro_source: str | None = None,
    bump_updated_at: bool = True,
) -> None:
    sets: list[str] = []
    vals: list[Any] = []
    desc = str(description or "").strip()[:600]
    if desc:
        sets.append("description = ?")
        vals.append(desc)
    if official_intro is not None:
        sets.append("official_intro = ?")
        vals.append(str(official_intro or "").strip()[:6000])
    if official_intro_source is not None:
        sets.append("official_intro_source = ?")
        vals.append(str(official_intro_source or "").strip()[:60])
    if not sets:
        return
    if bump_updated_at:
        sets.append("updated_at = ?")
        vals.append(now_iso())
    vals.append(game_id)
    with get_db() as conn:
        conn.execute(f"UPDATE games SET {', '.join(sets)} WHERE id = ?", vals)


def update_game_launch_prefs(
    game_id: int,
    launch_profiles: list[dict[str, Any]] | None = None,
    default_launch_id: str | None = None,
    install_dir: str | None = None,
) -> None:
    """Persist launch profiles / active server selection WITHOUT bumping updated_at."""
    sets: list[str] = []
    vals: list[Any] = []
    if launch_profiles is not None:
        sets.append("launch_profiles = ?")
        vals.append(json.dumps(launch_profiles[:20], ensure_ascii=False))
    if default_launch_id is not None:
        sets.append("default_launch_id = ?")
        vals.append(str(default_launch_id or "")[:120])
    if install_dir is not None:
        sets.append("install_dir = ?")
        vals.append(str(install_dir or "").strip())
    if not sets:
        return
    with get_db() as conn:
        conn.execute(f"UPDATE games SET {', '.join(sets)} WHERE id = ?", [*vals, game_id])


# --- Secret Arcade Persistent Rhythm Track Library ---

def _row_to_arcade_track(row: sqlite3.Row, include_score: bool = False) -> dict[str, Any]:
    d = dict(row)
    d["is_instrumental"] = bool(d.get("is_instrumental"))
    fav = bool(d.get("favorite"))
    d["favorite"] = fav
    d["is_favorite"] = fav
    if include_score:
        try:
            d["score"] = json.loads(d.get("score_json") or "{}")
        except Exception:
            d["score"] = {}
    d.pop("score_json", None)
    return d


_ARCADE_TRACK_META_COLS = (
    "id, title, artist, kind, is_instrumental, lead_instrument, bpm, musical_key, "
    "duration, producer_style, voice_id, notes_count, play_count, best_score, "
    "favorite, created_at, updated_at"
)


def list_arcade_tracks(include_score: bool = False) -> list[dict[str, Any]]:
    cols = "*" if include_score else _ARCADE_TRACK_META_COLS
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT {cols} FROM arcade_tracks ORDER BY favorite DESC, updated_at DESC, id DESC LIMIT 200"
        ).fetchall()
    return [_row_to_arcade_track(r, include_score=include_score) for r in rows]


def get_arcade_track(track_id: int) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM arcade_tracks WHERE id = ?", (int(track_id),)).fetchone()
    return _row_to_arcade_track(row, include_score=True) if row else None


_MAX_ARCADE_SCORE_JSON_BYTES = 2 * 1024 * 1024


def _coerce_arcade_float(val: Any, default: float, lo: float, hi: float) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if f != f or f == float("inf") or f == float("-inf"):
        return default
    return max(lo, min(hi, f))


def _coerce_arcade_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if f != f or f == float("inf") or f == float("-inf"):
        return default
    return max(lo, min(hi, int(round(f))))


def _serialize_arcade_score(score_obj: Any) -> str:
    if not isinstance(score_obj, dict):
        raise ValueError("score 必须为 JSON 对象")
    try:
        raw = json.dumps(score_obj, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"谱面 JSON 包含非法数值或不可序列化字段：{exc}") from exc
    if len(raw.encode("utf-8")) > _MAX_ARCADE_SCORE_JSON_BYTES:
        raise ValueError("谱面数据过大（上限 2 MB）")
    return raw


def save_arcade_track(payload: dict[str, Any]) -> dict[str, Any]:
    now = now_iso()
    score_obj = payload.get("score") if isinstance(payload.get("score"), dict) else {}
    score_str = _serialize_arcade_score(score_obj)
    default_notes = len(score_obj.get("vocal_notes") or []) if isinstance(score_obj.get("vocal_notes"), list) else 0
    notes_cnt = _coerce_arcade_int(payload.get("notes_count"), default_notes, 0, 50000)
    bpm = _coerce_arcade_int(payload.get("bpm"), 120, 55, 220)
    duration = _coerce_arcade_float(payload.get("duration"), 60.0, 1.0, 600.0)
    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO arcade_tracks (
                title, artist, kind, is_instrumental, lead_instrument, bpm, musical_key,
                duration, producer_style, voice_id, notes_count, score_json,
                play_count, best_score, favorite, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
            """,
            (
                str(payload.get("title") or "未命名曲目").strip()[:120] or "未命名曲目",
                str(payload.get("artist") or "").strip()[:120],
                str(payload.get("kind") or "audio_pure").strip()[:32] or "audio_pure",
                1 if payload.get("is_instrumental", True) else 0,
                str(payload.get("lead_instrument") or "auto").strip()[:32] or "auto",
                bpm,
                str(payload.get("musical_key") or "").strip()[:40],
                duration,
                str(payload.get("producer_style") or "mitchie_m").strip()[:32],
                str(payload.get("voice_id") or "").strip()[:32],
                notes_cnt,
                score_str,
                1 if (payload.get("favorite") or payload.get("is_favorite")) else 0,
                now,
                now,
            ),
        )
        tid = int(cur.lastrowid)
    return get_arcade_track(tid)  # type: ignore


def update_arcade_track(track_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
    sets: list[str] = []
    vals: list[Any] = []
    if "title" in patch and str(patch["title"] or "").strip():
        sets.append("title = ?")
        vals.append(str(patch["title"]).strip()[:120])
    if "artist" in patch and patch["artist"] is not None:
        sets.append("artist = ?")
        vals.append(str(patch["artist"] or "").strip()[:120])
    if "kind" in patch and str(patch["kind"] or "").strip():
        sets.append("kind = ?")
        vals.append(str(patch["kind"]).strip()[:32])
    if "is_instrumental" in patch and patch["is_instrumental"] is not None:
        sets.append("is_instrumental = ?")
        vals.append(1 if patch["is_instrumental"] else 0)
    if "lead_instrument" in patch and patch["lead_instrument"] is not None:
        sets.append("lead_instrument = ?")
        vals.append(str(patch["lead_instrument"] or "auto").strip()[:32] or "auto")
    if "bpm" in patch and patch["bpm"] is not None:
        sets.append("bpm = ?")
        vals.append(_coerce_arcade_int(patch["bpm"], 120, 55, 220))
    if "musical_key" in patch and patch["musical_key"] is not None:
        sets.append("musical_key = ?")
        vals.append(str(patch["musical_key"] or "").strip()[:40])
    if "duration" in patch and patch["duration"] is not None:
        sets.append("duration = ?")
        vals.append(_coerce_arcade_float(patch["duration"], 60.0, 1.0, 600.0))
    if "producer_style" in patch and patch["producer_style"] is not None:
        sets.append("producer_style = ?")
        vals.append(str(patch["producer_style"] or "mitchie_m").strip()[:32])
    if "voice_id" in patch and patch["voice_id"] is not None:
        sets.append("voice_id = ?")
        vals.append(str(patch["voice_id"] or "").strip()[:32])
    if "score" in patch and isinstance(patch["score"], dict):
        score_obj = patch["score"]
        sets.append("score_json = ?")
        vals.append(_serialize_arcade_score(score_obj))
        default_notes = len(score_obj.get("vocal_notes") or []) if isinstance(score_obj.get("vocal_notes"), list) else 0
        notes_cnt = _coerce_arcade_int(patch.get("notes_count"), default_notes, 0, 50000)
        sets.append("notes_count = ?")
        vals.append(notes_cnt)
    elif "notes_count" in patch and patch["notes_count"] is not None:
        sets.append("notes_count = ?")
        vals.append(_coerce_arcade_int(patch["notes_count"], 0, 0, 50000))
    if "favorite" in patch or "is_favorite" in patch:
        fav_v = patch["is_favorite"] if "is_favorite" in patch else patch["favorite"]
        if fav_v is not None:
            sets.append("favorite = ?")
            vals.append(1 if fav_v else 0)
    if "play_inc" in patch and patch["play_inc"] is not None:
        sets.append("play_count = play_count + ?")
        vals.append(_coerce_arcade_int(patch["play_inc"], 1, 1, 1000))
    if "best_score" in patch and patch["best_score"] is not None:
        sets.append("best_score = MAX(best_score, ?)")
        vals.append(_coerce_arcade_int(patch["best_score"], 0, 0, 10000000))
    if not sets:
        return get_arcade_track(track_id)
    sets.append("updated_at = ?")
    vals.append(now_iso())
    vals.append(int(track_id))
    with get_db() as conn:
        conn.execute(f"UPDATE arcade_tracks SET {', '.join(sets)} WHERE id = ?", vals)
    return get_arcade_track(track_id)


def delete_arcade_track(track_id: int) -> bool:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM arcade_tracks WHERE id = ?", (int(track_id),))
        return cur.rowcount > 0
