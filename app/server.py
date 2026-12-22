"""FastAPI local server powering GameChronicle's Web UI and REST API."""
from __future__ import annotations

import asyncio
import io
import json
import os
import re
import secrets
import shutil
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

from app import achievements_service, ai_merge, ai_service, capture, cover_fetcher, db, emulator_installer, emulator_scanner, folder_import, game_launcher, guild_system, library_scanner, mod_manager, music_rhythm, perf_monitor, platform_sync, poster, ratings, recap, rinne_asr, rinne_persona, rinne_voice, rinne_voice_baker, steam_import, updater, video_import
from app.config import (
    COVERS_DIR,
    DATA_DIR,
    PORT,
    EMULATOR_SUBPLATFORMS,
    EXPORTS_DIR,
    GENRE_PRESETS,
    MODELS_DIR,
    PLATFORM_PRESETS,
    SCREENSHOTS_DIR,
    STATUS_LABELS,
    THUMBS_DIR,
    WEB_DIR,
    is_anticheat_protected_game,
    is_esports_game,
)
from app.task_manager import TaskReporter, task_manager
from app.tracker import GameTracker
from app.version import APP_VERSION

_BOOT_ID = secrets.token_hex(8)
_SAFE_COVER_BASENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_PUBLIC_STRIP_SECRET_KEYS = (
    "sync_xbox_refresh_token",
    "sync_epic_refresh_token",
    "sync_nintendo_session_token",
)
_INTERNAL_ONLY_SETTING_KEYS = frozenset({
    "gc_unlocked_achievements",
    "gc_ach_initialized",
    "gc_weekly_flag_history",
    "gc_interaction_stats",
    "sync_xbox_linked",
    "sync_epic_linked",
    "sync_nintendo_linked",
})
_FILENAME_ONLY_SETTING_KEYS = ("ui_theme_bg_image", "user_avatar")
_MAX_MOD_UPLOAD_BYTES = 256 * 1024 * 1024
_MAX_SCREENSHOT_UPLOAD_FILES = 60


def _sanitize_settings_for_client(raw: dict[str, Any]) -> dict[str, Any]:
    out = dict(raw or {})
    out["sync_xbox_linked"] = bool(str(out.get("sync_xbox_refresh_token") or "").strip())
    out["sync_epic_linked"] = bool(str(out.get("sync_epic_refresh_token") or "").strip())
    out["sync_nintendo_linked"] = bool(str(out.get("sync_nintendo_session_token") or "").strip())
    for k in _PUBLIC_STRIP_SECRET_KEYS:
        out.pop(k, None)
    return out


def _safe_unlink_cover_file(fname: str, required_prefix: str) -> None:
    s = str(fname or "").strip()
    if (
        not s
        or not s.startswith(required_prefix)
        or "/" in s
        or "\\" in s
        or ".." in s
        or Path(s).name != s
        or not _SAFE_COVER_BASENAME_RE.fullmatch(s)
    ):
        return
    try:
        covers_root = COVERS_DIR.resolve()
        target = (covers_root / s).resolve()
        if target.is_relative_to(covers_root) and target.is_file():
            target.unlink()
    except Exception:
        pass

db.init_db()
try:
    db.cleanup_and_merge_dlc_games()
except Exception:
    pass


def _auto_summarize_callback(session_id: int) -> None:
    """Run post-exit AI summary inside task_manager so it shows in the bottom-right dock & can be cancelled."""
    try:
        sess = db.get_session(session_id)
        if not sess:
            return
        gname = sess.get("game_name") or "游戏"
        g_row = db.get_game(sess["game_id"]) or {}
        gname = g_row.get("name") or gname
        is_comp = is_esports_game(
            name=str(g_row.get("name") or ""),
            process_names=g_row.get("process_names"),
            genres=g_row.get("genres"),
        )

        def _job(rep: TaskReporter) -> dict[str, Any]:
            if is_comp:
                # Competitive games get a coaching-style post-game review (auto-syncs LCU match if lobby is open)
                rep.update(detail=f"正在为《{gname}》本局拉取战绩并生成 AI 复盘...")
                res = ai_service.review_session(
                    session_id,
                    progress_cb=lambda msg: rep.update(detail=msg),
                    auto_sync_lcu=True,
                    retry_recent_lcu=True,
                )
                extra = "（已自动匹配 LCU 完整战绩）" if res.get("auto_synced_lcu") else ""
                res["summary_text"] = f"《{gname}》赛后 AI 复盘完成{extra}"
                return res
            rep.update(detail=f"正在自动分析《{gname}》本次截图并生成历程日志...")
            res = ai_service.summarize_session(session_id)
            res["summary_text"] = f"《{gname}》自动 AI 总结完成（分析 {res.get('frames_sent', 0)} 帧）"
            return res

        task_manager.submit(
            kind="summarize",
            title=f"自动 AI {'复盘' if is_comp else '总结'}《{gname}》",
            fn=_job,
            detail="游玩已结束，正在自动调用视觉 AI 总结本次历程...",
            indeterminate=True,
            refresh_hint="sessions",
            dedup_key=f"summarize:{session_id}",
        )
    except Exception:
        pass


def _cleanup_shot_thumbs(shot_ids: list[int]) -> None:
    """Remove disk-cached WebP thumbnails for deleted screenshots so data/thumbs never leaks."""
    for sid in shot_ids:
        for bucket in (360, 640, 960):
            tp = THUMBS_DIR / f"s{sid}_{bucket}.webp"
            if tp.exists():
                try:
                    tp.unlink()
                except Exception:
                    pass


tracker = GameTracker(on_session_ended=_auto_summarize_callback)
updater.register_restore_hooks(
    stop_tracker_fn=lambda: tracker.force_stop_session(trigger_ai=False, discard=True) if tracker.is_game_running() else None,
    invalidate_cache_fn=tracker.invalidate_games_cache,
)

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # Background non-blocking check: if user placed a voice-pack ZIP in/next to the app folder, auto-extract on launch!
    threading.Thread(
        target=rinne_voice_baker.auto_extract_local_voice_pack_if_needed,
        name="gc-voicepack-autoextract",
        daemon=True,
    ).start()
    yield
    try:
        await asyncio.to_thread(rinne_voice_baker.baker.stop)
    except Exception:
        pass
    try:
        await asyncio.to_thread(rinne_asr.unload_offline_asr)
    except Exception:
        pass
    db.close_connection()


app = FastAPI(title="GameChronicle", version=APP_VERSION, lifespan=_lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
_BOUND_PORT = str(os.environ.get("GC_PORT") or PORT)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        f"http://127.0.0.1:{_BOUND_PORT}",
        f"http://localhost:{_BOUND_PORT}",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _local_csrf_guard(request: Request, call_next):
    """Block cross-site browser requests against local mutating endpoints (CSRF protection)."""
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        sfs = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sfs == "cross-site":
            return Response(content='{"detail":"禁止跨站写操作请求"}', status_code=403, media_type="application/json")
        origin = (request.headers.get("origin") or "").strip()
        if origin:
            try:
                po = urlparse(origin)
                o_host = (po.hostname or "").lower()
                o_port = str(po.port or (443 if po.scheme == "https" else 80))
                req_port = str(request.url.port or _BOUND_PORT)
                if o_host not in ("127.0.0.1", "localhost") or o_port != req_port:
                    return Response(content='{"detail":"禁止来自非本机同端口 Origin 的写操作请求"}', status_code=403, media_type="application/json")
            except Exception:
                return Response(content='{"detail":"无效的 Origin 请求头"}', status_code=403, media_type="application/json")
    return await call_next(request)


# --- Pydantic Models ---

class GameCreate(BaseModel):
    name: str
    process_names: list[str] = Field(default_factory=list)
    window_keywords: list[str] = Field(default_factory=list)
    platform: str = "Windows"
    sub_platform: str = ""
    genres: list[str] = Field(default_factory=list)
    release_year: int | None = None
    status: str = "playing"
    rating: float | None = None
    capture_interval: int | None = None
    auto_capture: bool = True
    capture_in_background: bool = False
    capture_crop: dict[str, float] = Field(default_factory=dict)
    cover_path: str = ""
    steam_appid: str = ""
    external_id: str = ""
    achievements_unlocked: int = 0
    achievements_total: int = 0
    rare_achievements: int = 0
    notes: str = ""
    description: str = ""


class GameUpdate(BaseModel):
    name: str | None = None
    process_names: list[str] | None = None
    window_keywords: list[str] | None = None
    platform: str | None = None
    sub_platform: str | None = None
    genres: list[str] | None = None
    release_year: int | None = None
    status: str | None = None
    rating: float | None = None
    capture_interval: int | None = None
    auto_capture: bool | None = None
    capture_in_background: bool | None = None
    capture_crop: dict[str, float] | None = None
    cover_path: str | None = None
    steam_appid: str | None = None
    external_id: str | None = None
    achievements_unlocked: int | None = None
    achievements_total: int | None = None
    rare_achievements: int | None = None
    platform_playtime_seconds: int | None = None
    playtime_source: str | None = None
    use_platform_playtime: bool | None = None
    install_dir: str | None = None
    launch_cmd: str | None = None
    custom_tags: list[str] | None = None
    tag_source: str | None = None
    notes: str | None = None
    description: str | None = None


class SmartOrganizeReq(BaseModel):
    platform_data: bool = True   # ratings + Steam / Bangumi tags (no AI needed)
    ai_tags: bool = True         # AI refines tags on top of platform tags
    ai_ratings: bool = True      # AI fills missing ratings (respects batch_web_search)
    ai_aliases: bool = True      # AI builds CN/EN/JP cross-language search aliases
    ai_descriptions: bool = True # AI writes concise Chinese game synopses
    auto_launch: bool = True     # Heuristics + AI auto-configure local PC/Emulator launch paths
    scope: str = "pending"       # pending | all
    workers: int = 8             # concurrent workers for ratings, tagging, aliases, descriptions & launch matching
    batch_web_search: bool | None = None  # None = inherit settings['ai_batch_web_search'] (default False = cost-saving)


class LaunchStatusBatchReq(BaseModel):
    game_ids: list[int] = Field(default_factory=list)


class PlatformSyncReq(BaseModel):
    sources: list[str] = Field(default_factory=list)
    existing_only: bool = True
    min_import_hours: float = 1.0
    enrich_steam_meta: bool = True
    sync_achievements_detail: bool = True


class PlatformCatalogReq(BaseModel):
    sources: list[str] = Field(default_factory=list)


class PlatformCatalogImportReq(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)


class SwitchImportApplyReq(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)
    import_missing: bool = True


class NintendoExchangeReq(BaseModel):
    callback_url: str
    state: str = ""
    locale: str = "zh-HK"


class SimpleCodeExchangeReq(BaseModel):
    code_input: str


class OnlineCoverReq(BaseModel):
    url: str
    as_manual: bool = True
    steam_appid: str = ""


class GameMergeReq(BaseModel):
    source_game_id: int | None = None
    source_game_ids: list[int] = Field(default_factory=list)
    target_game_id: int
    as_edition: bool | None = None


class EditionCreateReq(BaseModel):
    edition_label: str = ""
    platform: str = "模拟器"
    sub_platform: str = ""
    emulator_name: str = ""
    rom_path: str = ""
    region_tag: str = ""
    status: str = "playing"
    playtime_seconds: int = 0
    progress_note: str = ""
    source_label: str = "手动添加"


class EditionUpdateReq(BaseModel):
    edition_label: str | None = None
    platform: str | None = None
    sub_platform: str | None = None
    emulator_name: str | None = None
    rom_path: str | None = None
    region_tag: str | None = None
    status: str | None = None
    playtime_seconds: int | None = None
    progress_note: str | None = None


class EmulatorRootsReq(BaseModel):
    roots: list[str] = Field(default_factory=list)


class EmulatorScanReq(BaseModel):
    roots: list[str] | None = None
    use_ai: bool = False
    workers: int = 8


class PcAiScanReq(BaseModel):
    folder_path: str
    workers: int = 6


class CatalogImportReq(BaseModel):
    catalog_ids: list[str] = Field(default_factory=list)


class ManualSessionCreate(BaseModel):
    started_at: str | None = None
    duration_minutes: int = 60
    user_note: str = ""


class SessionUpdate(BaseModel):
    started_at: str | None = None
    ended_at: str | None = None
    user_note: str | None = None
    ai_title: str | None = None
    ai_summary: str | None = None
    duration_seconds: int | None = None


class ScreenshotUpdate(BaseModel):
    is_highlight: bool | None = None
    is_ai_picked: bool | None = None
    caption: str | None = None


class ReviewGenerateReq(BaseModel):
    style: str = "deep"
    custom_prompt: str = ""
    include_images: bool = True
    deep_scan: bool = True
    include_web_reviews: bool = True


class FolderReviewReq(BaseModel):
    folder_path: str = ""
    source_id: int | None = None
    game_id: int | None = None
    game_name: str = ""
    style: str = "deep"
    custom_prompt: str = ""
    include_videos: bool = True
    deep_scan: bool = True
    include_web_reviews: bool = True


class ReviewBatchDeleteReq(BaseModel):
    ids: list[int] = Field(default_factory=list)


class RecapQuoteReq(BaseModel):
    period_type: str = "year"
    start_date: str | None = None
    end_date: str | None = None
    source_ids: list[int] | None = None
    tone: str = "warm"


class RecapExportReq(BaseModel):
    period_type: str = "year"
    start_date: str | None = None
    end_date: str | None = None
    source_ids: list[int] | None = None
    ai_quote: str = ""
    ai_summary: str = ""


class SteamImportItem(BaseModel):
    steam_appid: str = ""
    external_id: str = ""
    platform: str = "Steam"
    name: str
    en_name: str = ""
    aliases: list[str] = Field(default_factory=list)
    install_dir: str = ""
    release_year: int | None = None
    process_names: list[str] = Field(default_factory=list)
    genres: list[str] = Field(default_factory=list)
    cover_source: str = ""
    capture_interval: int | None = None


class SteamImportReq(BaseModel):
    items: list[SteamImportItem]


class SourceCreateReq(BaseModel):
    label: str = ""
    folder_path: str
    game_id: int | None = None
    platform: str = "Windows"
    recursive: bool = True
    enabled: bool = True
    include_videos: bool = True
    time_mode: str = "auto"
    auto_scan: bool = True


class SourceUpdateReq(BaseModel):
    label: str | None = None
    folder_path: str | None = None
    game_id: int | None = None
    platform: str | None = None
    recursive: bool | None = None
    enabled: bool | None = None
    include_videos: bool | None = None
    time_mode: str | None = None


class DiscoverImportItem(BaseModel):
    folder_path: str
    label: str = ""
    platform: str = "Windows"
    include_videos: bool = True
    time_mode: str = "auto"


class DiscoverImportReq(BaseModel):
    items: list[DiscoverImportItem]


class ParseVideosReq(BaseModel):
    video_paths: list[str]
    game_id: int | None = None
    game_name: str = ""
    interval_seconds: int | None = None
    user_note: str = ""
    dedup: bool = True
    auto_summarize: bool = False


class LolImportRoflReq(BaseModel):
    file_paths: list[str] = Field(default_factory=list)
    scan_default: bool = False
    limit: int = 20
    summoner_hint: str = ""


class LolSetPerspectiveReq(BaseModel):
    match_id: str = ""
    match_index: int | None = None
    player_name: str = ""
    player_puuid: str = ""
    save_default: bool = True


class AiMergeAnalyzeReq(BaseModel):
    include_cross_language: bool = True
    include_emulators: bool = True


class AiMergeApplyItem(BaseModel):
    target_id: int
    source_ids: list[int] = Field(default_factory=list)


class AiMergeApplyReq(BaseModel):
    groups: list[AiMergeApplyItem] = Field(default_factory=list)


class AiMergeExcludeReq(BaseModel):
    game_ids: list[int] = Field(default_factory=list)
    category: str = "remake"
    reason: str = "用户标记保留独立"


class GuildEventReq(BaseModel):
    event_key: str
    inc: int = 1


class GuildAiTitlesReq(BaseModel):
    style_hint: str = ""


class GuildCustomTitleReq(BaseModel):
    label: str


class CollectionCreateReq(BaseModel):
    name: str
    icon: str = "🏷️"
    color: str = ""
    kind: str = "dynamic"
    rules: dict[str, Any] = Field(default_factory=dict)
    game_ids: list[int] = Field(default_factory=list)


class CollectionUpdateReq(BaseModel):
    name: str | None = None
    icon: str | None = None
    color: str | None = None
    kind: str | None = None
    rules: dict[str, Any] | None = None
    game_ids: list[int] | None = None


class AiTagBatchReq(BaseModel):
    game_ids: list[int] | None = None
    only_untagged: bool = True
    max_games: int = 0           # 0 = all matching games (全量)
    workers: int = 6


class ModToggleReq(BaseModel):
    enabled: bool


class OpenDirReq(BaseModel):
    path: str = ""
    profile_id: str = ""


class LaunchGameReq(BaseModel):
    profile_id: str = ""
    auto_track: bool = True


class LaunchProfilesReq(BaseModel):
    launch_profiles: list[dict[str, Any]] = Field(default_factory=list)
    default_launch_id: str | None = None


class RatingManualReq(BaseModel):
    value: float
    count: int = 0
    url: str = ""


class RatingBatchReq(BaseModel):
    game_ids: list[int] | None = None
    stale_days: int = 30
    use_ai: bool = True
    workers: int = 10
    batch_web_search: bool | None = None


class AchBatchSyncReq(BaseModel):
    only_missing: bool = True    # True = skip games with up-to-date cached details
    scope: str = "played"        # played (has playtime or achievement counts) | all
    workers: int = 8


# --- Bootstrap & Tracker ---

@app.get("/api/bootstrap")
def api_bootstrap() -> dict[str, Any]:
    return {
        "status": tracker.get_status(),
        "settings": _sanitize_settings_for_client(db.get_all_settings()),
        "presets": {
            "genres": GENRE_PRESETS,
            "platforms": PLATFORM_PRESETS,
            "emulator_subplatforms": EMULATOR_SUBPLATFORMS,
            "status_labels": STATUS_LABELS,
            "review_styles": {k: v["label"] for k, v in ai_service.REVIEW_STYLES.items()},
        },
    }


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    st = tracker.get_status()
    st["active_bg_tasks"] = task_manager.active_count()
    st["boot_id"] = _BOOT_ID
    return st


@app.get("/api/perf/capabilities")
def api_perf_capabilities() -> dict[str, Any]:
    return perf_monitor.get_perf_capabilities()


@app.get("/api/sync/status")
def api_sync_status() -> dict[str, Any]:
    return platform_sync.get_sync_sources_status()


@app.get("/api/sync/auth-alerts")
def api_sync_auth_alerts() -> dict[str, Any]:
    return {"ok": True, "alerts": platform_sync.get_platform_auth_alerts()}


class DismissAuthAlertReq(BaseModel):
    provider: str = ""


@app.post("/api/sync/auth-alerts/dismiss")
def api_sync_auth_alerts_dismiss(body: DismissAuthAlertReq | None = None) -> dict[str, Any]:
    prov = (body.provider if body else "").strip()
    return {"ok": True, "alerts": platform_sync.clear_platform_auth_alert(prov)}


@app.post("/api/sync/run")
def api_sync_run(body: PlatformSyncReq, async_mode: bool = True) -> dict[str, Any]:
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return platform_sync.run_platform_sync(
                sources=body.sources or None,
                existing_only=body.existing_only,
                min_import_hours=body.min_import_hours,
                enrich_steam_meta=body.enrich_steam_meta,
                sync_achievements_detail=body.sync_achievements_detail,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_check=rep.is_cancelled,
                warn_cb=rep.warn,
            )

        task = task_manager.submit(
            kind="platform_sync",
            title="全平台数据与成就/奖杯校准",
            fn=_job,
            detail="正在连接已选平台并读取时长、成就/奖杯与元数据...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="platform_sync",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    return platform_sync.run_platform_sync(
        sources=body.sources or None,
        existing_only=body.existing_only,
        min_import_hours=body.min_import_hours,
        enrich_steam_meta=body.enrich_steam_meta,
        sync_achievements_detail=body.sync_achievements_detail,
    )


@app.get("/api/sync/catalog/cached")
def api_sync_catalog_cached() -> dict[str, Any]:
    cached = platform_sync.load_cached_platform_catalog()
    return {"ok": True, "has_cache": cached is not None, "data": cached}


@app.post("/api/sync/catalog")
def api_sync_catalog(body: PlatformCatalogReq, async_mode: bool = False) -> dict[str, Any]:
    """List ALL games across configured/local stats platforms (concurrent fetch + live progress + disk cache)."""
    if async_mode:
        srcs = body.sources or None

        def _job(rep: TaskReporter) -> dict[str, Any]:
            return platform_sync.preview_platform_catalog(
                sources=srcs,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_check=rep.is_cancelled,
                warn_cb=rep.warn,
            )

        task = task_manager.submit(
            kind="platform_catalog",
            title="聚合全平台云端游戏库",
            fn=_job,
            detail="正在并发拉取各平台云端游戏列表...",
            indeterminate=False,
            refresh_hint="platform_catalog",
            dedup_key="platform_catalog",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return platform_sync.preview_platform_catalog(sources=body.sources or None)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sync/catalog/import")
def api_sync_catalog_import(body: PlatformCatalogImportReq, async_mode: bool = False) -> dict[str, Any]:
    if not body.items:
        raise HTTPException(status_code=400, detail="请至少选择一款要入库的平台游戏")
    if async_mode:
        items_copy = list(body.items)

        def _job(rep: TaskReporter) -> dict[str, Any]:
            return platform_sync.import_platform_catalog_items(
                items_copy,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )

        task = task_manager.submit(
            kind="catalog_import",
            title=f"导入平台云端库 ({len(items_copy)} 款)",
            fn=_job,
            detail=f"正在后台批量入库 {len(items_copy)} 款平台游戏...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="platform_catalog_import",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return platform_sync.import_platform_catalog_items(body.items)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sync/switch/parse-screenshots")
async def api_sync_switch_parse_screenshots(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="请至少上传 1 张 Switch / NS2 游玩记录截图")
    imgs: list[tuple[str, bytes]] = []
    for f in files[:10]:
        raw = await f.read()
        if raw and len(raw) <= 25 * 1024 * 1024:
            imgs.append((f.filename or "switch.jpg", raw))
    try:
        return await asyncio.to_thread(platform_sync.parse_switch_playtime_screenshots, imgs)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sync/switch/parse-file")
async def api_sync_switch_parse_file(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    if not raw or len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="上传文件为空或超过 25MB 限制")
    try:
        return await asyncio.to_thread(platform_sync.parse_switch_playtime_file, file.filename or "switch.json", raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sync/switch/import")
def api_sync_switch_import(body: SwitchImportApplyReq, async_mode: bool = False) -> dict[str, Any]:
    if not body.items:
        raise HTTPException(status_code=400, detail="请至少保留一条 Switch / NS2 游玩记录")
    if async_mode:
        items_copy = list(body.items)
        imp_missing = body.import_missing

        def _job(rep: TaskReporter) -> dict[str, Any]:
            return platform_sync.apply_switch_playtime_records(
                items_copy,
                import_missing=imp_missing,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )

        task = task_manager.submit(
            kind="switch_import",
            title=f"导入 Switch / NS2 记录 ({len(items_copy)} 款)",
            fn=_job,
            detail="正在后台校准并入库 Switch / NS2 游玩记录...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="switch_playtime_import",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return platform_sync.apply_switch_playtime_records(body.items, import_missing=body.import_missing)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sync/nintendo/auth-url")
def api_sync_nintendo_auth_url() -> dict[str, Any]:
    return platform_sync.start_nintendo_oauth()


@app.post("/api/sync/nintendo/exchange")
def api_sync_nintendo_exchange(body: NintendoExchangeReq) -> dict[str, Any]:
    try:
        res = platform_sync.complete_nintendo_oauth(
            callback_input=body.callback_url,
            state_hint=body.state,
            locale=body.locale,
        )
        platform_sync.clear_platform_auth_alert("nintendo")
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/sync/nintendo/token")
def api_sync_nintendo_unlink() -> dict[str, Any]:
    db.update_settings({"sync_nintendo_session_token": "", "sync_nintendo_nickname": ""})
    platform_sync.clear_platform_auth_alert("nintendo")
    return {"ok": True}


@app.post("/api/sync/xbox/auth-url")
def api_sync_xbox_auth_url() -> dict[str, Any]:
    return platform_sync.start_xbox_oauth()


@app.post("/api/sync/xbox/exchange")
def api_sync_xbox_exchange(body: SimpleCodeExchangeReq) -> dict[str, Any]:
    try:
        res = platform_sync.complete_xbox_oauth(body.code_input)
        platform_sync.clear_platform_auth_alert("xbox")
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/sync/xbox/token")
def api_sync_xbox_unlink() -> dict[str, Any]:
    db.update_settings({"sync_xbox_refresh_token": "", "sync_xbox_gamertag": ""})
    platform_sync.clear_platform_auth_alert("xbox")
    return {"ok": True}


@app.post("/api/sync/epic/auth-url")
def api_sync_epic_auth_url() -> dict[str, Any]:
    return platform_sync.start_epic_oauth()


@app.post("/api/sync/epic/exchange")
def api_sync_epic_exchange(body: SimpleCodeExchangeReq) -> dict[str, Any]:
    try:
        res = platform_sync.complete_epic_oauth(body.code_input)
        platform_sync.clear_platform_auth_alert("epic")
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/sync/epic/token")
def api_sync_epic_unlink() -> dict[str, Any]:
    db.update_settings({"sync_epic_refresh_token": "", "sync_epic_account_id": "", "sync_epic_display_name": ""})
    platform_sync.clear_platform_auth_alert("epic")
    return {"ok": True}


class TrackingModeReq(BaseModel):
    mode: str = "auto"  # "auto" | "manual"


@app.post("/api/tracker/toggle")
def api_tracker_toggle() -> dict[str, Any]:
    return tracker.toggle_pause()


@app.post("/api/tracker/mode")
def api_tracker_mode(body: TrackingModeReq) -> dict[str, Any]:
    return tracker.set_tracking_mode(body.mode)


@app.post("/api/tracker/takeover-manual")
def api_tracker_takeover_manual() -> dict[str, Any]:
    try:
        return tracker.convert_to_manual()
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/tracker/start/{game_id}")
def api_tracker_start(
    game_id: int,
    hwnd: int | None = None,
    edition_id: int | None = None,
) -> dict[str, Any]:
    try:
        return tracker.force_start_session(game_id, hwnd=hwnd, edition_id=edition_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/tracker/stop")
def api_tracker_stop(trigger_ai: bool = True, discard: bool = False) -> dict[str, Any]:
    return tracker.force_stop_session(trigger_ai=trigger_ai, discard=discard)


@app.post("/api/tracker/capture")
def api_tracker_capture(game_id: int | None = None) -> dict[str, Any]:
    res = tracker.trigger_manual_capture(is_highlight=True, game_id=game_id)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "抓拍失败"))
    return res


@app.get("/api/windows")
def api_windows() -> list[dict[str, Any]]:
    return capture.list_running_windows(include_shell=False)


@app.get("/api/windows/{hwnd}/preview")
def api_window_preview(
    hwnd: int,
    top: float = 0.0,
    bottom: float = 0.0,
    left: float = 0.0,
    right: float = 0.0,
) -> Response:
    """Live preview snapshot of a running window (with optional OBS crop margins applied)."""
    crop = {"top": top, "bottom": bottom, "left": left, "right": right}
    allow_pw = True
    if bool(db.get_all_settings().get("anti_cheat_safe_mode", True)):
        win_info = next((w for w in capture.list_running_windows(include_shell=True) if int(w.get("hwnd") or 0) == int(hwnd)), None)
        if win_info is None:
            # Fail closed when window identity cannot be confirmed under anti-cheat safe mode
            allow_pw = False
        else:
            exe_name = str(win_info.get("exe_name") or win_info.get("exe") or "")
            if is_anticheat_protected_game(
                name=str(win_info.get("title") or ""),
                process_names=[exe_name] if exe_name else [],
            ):
                allow_pw = False
    img = capture.capture_window_image(hwnd, crop=crop, allow_printwindow=allow_pw)
    if img is None:
        raise HTTPException(status_code=404, detail="无法截取该窗口（可能已最小化或已关闭）")
    img.thumbnail((840, 500), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=80)
    return Response(content=buf.getvalue(), media_type="image/jpeg")


# --- Games ---

@app.get("/api/games")
def api_list_games(full: bool = False) -> list[dict[str, Any]]:
    return db.list_games(slim=not full)


@app.post("/api/games")
def api_create_game(body: GameCreate) -> dict[str, Any]:
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="游戏名称不能为空")
    created = db.create_game(body.model_dump())
    tracker.invalidate_games_cache()
    rinne_persona.invalidate_library_context()
    return created


@app.post("/api/games/launch-status")
def api_games_launch_status(body: LaunchStatusBatchReq) -> dict[str, Any]:
    return {"ok": True, "statuses": game_launcher.get_batch_launch_status(body.game_ids)}


@app.post("/api/games/merge")
def api_merge_games(body: GameMergeReq) -> dict[str, Any]:
    """Merge one or more duplicate games (sessions, screenshots, videos, reviews & linked folders) into target game."""
    src_ids: list[int] = []
    if body.source_game_ids:
        src_ids.extend(int(x) for x in body.source_game_ids if int(x) != body.target_game_id)
    if body.source_game_id is not None and int(body.source_game_id) != body.target_game_id:
        if int(body.source_game_id) not in src_ids:
            src_ids.append(int(body.source_game_id))
    # Deduplicate while preserving order
    src_ids = list(dict.fromkeys(src_ids))
    if not src_ids:
        raise HTTPException(status_code=400, detail="请至少选择一款与目标不同的游戏进行合并")
    try:
        for sid in src_ids:
            db.merge_games(sid, body.target_game_id, as_edition=body.as_edition)
        try:
            db.consolidate_nearby_sessions(gap_minutes=90, game_id=body.target_game_id)
        except Exception:
            pass
        merged = db.get_game(body.target_game_id)
        tracker.invalidate_games_cache()
        rinne_persona.invalidate_library_context()
        return {"ok": True, "merged_count": len(src_ids), "game": merged}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- AI Multi-Platform & Port/Remaster vs Remake Merge Analysis ---

@app.get("/api/games/ai-merge/cached")
def api_ai_merge_cached() -> dict[str, Any]:
    cached = ai_merge.load_cached_analysis()
    excl = db.get_all_settings().get("ai_merge_exclusions", [])
    return {
        "ok": True,
        "has_cache": cached is not None,
        "data": cached,
        "exclusions_count": len(excl) if isinstance(excl, list) else 0,
        "merged_multiplat_count": ai_merge.count_merged_multiplat_games(),
    }


@app.post("/api/games/ai-merge/clear-cache")
def api_ai_merge_clear_cache(clear_exclusions: bool = True, preserve_user_exclusions: bool = True) -> dict[str, Any]:
    return ai_merge.clear_ai_merge_cache(
        clear_exclusions=clear_exclusions,
        preserve_user_exclusions=preserve_user_exclusions,
    )


@app.post("/api/games/ai-merge/reset-merged")
def api_ai_merge_reset_merged(async_mode: bool = True) -> dict[str, Any]:
    cnt = ai_merge.count_merged_multiplat_games()
    if cnt == 0:
        ai_merge.clear_ai_merge_cache(clear_exclusions=False)
        return {"ok": True, "async": False, "games_unmerged": 0, "editions_split": 0}
    if async_mode and cnt > 10:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return ai_merge.reset_merged_multiplat_games(
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )

        task = task_manager.submit(
            kind="ai_merge_reset",
            title=f"清空并拆回已合并多平台档案（{cnt} 组）",
            fn=_job,
            detail="正在将多平台档案安全拆回为独立平台卡片...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="ai_merge_reset",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    return ai_merge.reset_merged_multiplat_games()


@app.post("/api/games/ai-merge/analyze")
def api_ai_merge_analyze(body: AiMergeAnalyzeReq | None = None, async_mode: bool = True) -> dict[str, Any]:
    req = body or AiMergeAnalyzeReq()
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return ai_merge.run_ai_merge_analysis(
                include_cross_language=req.include_cross_language,
                include_emulators=req.include_emulators,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_check=rep.is_cancelled,
            )

        task = task_manager.submit(
            kind="ai_merge_analyze",
            title="AI 智能多平台合并分析（移植/复刻 vs 重制版）",
            fn=_job,
            detail="正在扫描全平台游戏库（含 PC / 主机 / 掌机 / 模拟器）...",
            indeterminate=False,
            refresh_hint="ai_merge",
            dedup_key="ai_merge_analyze",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return ai_merge.run_ai_merge_analysis(
            include_cross_language=req.include_cross_language,
            include_emulators=req.include_emulators,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/games/ai-merge/apply")
def api_ai_merge_apply(body: AiMergeApplyReq, async_mode: bool = True) -> dict[str, Any]:
    groups = [g.model_dump() for g in body.groups if g.target_id and g.source_ids]
    if not groups:
        raise HTTPException(status_code=400, detail="请至少勾选一组要合并的多平台游戏")
    if async_mode and len(groups) > 3:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return ai_merge.apply_merge_groups(
                groups,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )

        task = task_manager.submit(
            kind="ai_merge_apply",
            title=f"执行多平台游戏合并（{len(groups)} 组）",
            fn=_job,
            detail="正在合并各平台独立版本并保留各自时长...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="ai_merge_apply",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    return ai_merge.apply_merge_groups(groups)


@app.post("/api/games/ai-merge/exclude")
def api_ai_merge_exclude(body: AiMergeExcludeReq) -> dict[str, Any]:
    return ai_merge.add_manual_exclusion(body.game_ids, category=body.category, reason=body.reason)


@app.post("/api/games/ai-merge/unexclude")
def api_ai_merge_unexclude(body: AiMergeExcludeReq) -> dict[str, Any]:
    return ai_merge.remove_exclusion(body.game_ids)


# --- Game Editions ("一游多版" with independent per-edition progress) ---

@app.get("/api/games/{game_id}/editions")
def api_list_game_editions(game_id: int) -> list[dict[str, Any]]:
    return db.list_game_editions(game_id)


@app.post("/api/games/{game_id}/editions")
def api_create_game_edition(game_id: int, body: EditionCreateReq) -> dict[str, Any]:
    if not db.get_game(game_id):
        raise HTTPException(status_code=404, detail="未找到该游戏")
    ed = db.upsert_game_edition(game_id, body.model_dump())
    return {"ok": True, "edition": ed, "game": db.get_game(game_id)}


@app.put("/api/editions/{edition_id}")
def api_update_game_edition(edition_id: int, body: EditionUpdateReq) -> dict[str, Any]:
    updated = db.update_game_edition(edition_id, body.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该版本")
    return {"ok": True, "edition": updated, "game": db.get_game(int(updated["game_id"]))}


@app.delete("/api/editions/{edition_id}")
def api_delete_game_edition(edition_id: int) -> dict[str, Any]:
    ed = db.get_game_edition(edition_id)
    if not ed:
        raise HTTPException(status_code=404, detail="未找到该版本")
    db.delete_game_edition(edition_id)
    return {"ok": True, "game": db.get_game(int(ed["game_id"]))}


@app.post("/api/editions/{edition_id}/split")
def api_split_game_edition(edition_id: int) -> dict[str, Any]:
    try:
        return db.split_game_edition(edition_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- Emulator Library Scanner & Pegasus G ROM Catalog ---

@app.get("/api/emulators/roots")
def api_get_emulator_roots() -> dict[str, Any]:
    roots = emulator_scanner.get_configured_emulator_roots()
    cat = emulator_scanner.load_pegasus_catalog()
    peg_installs = game_launcher.detect_pegasus_installations()
    return {
        "roots": roots,
        "catalog_count": int(cat.get("count") or 0),
        "catalog_updated_at": cat.get("updated_at") or "",
        "pegasus_installs": peg_installs,
    }


@app.put("/api/emulators/roots")
def api_set_emulator_roots(body: EmulatorRootsReq) -> dict[str, Any]:
    saved = emulator_scanner.set_configured_emulator_roots(body.roots)
    game_launcher.invalidate_pegasus_cache()
    return {"ok": True, "roots": saved}


class PegasusLinkReq(BaseModel):
    pegasus_root: str = ""
    prefer_pegasus_default: bool = False


@app.post("/api/emulators/link-pegasus")
def api_link_pegasus_launcher(body: PegasusLinkReq | None = None, async_mode: bool = False) -> dict[str, Any]:
    peg_root = (body.pegasus_root if body else "") or ""
    prefer_def = bool(body.prefer_pegasus_default) if body else False
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = game_launcher.scan_and_link_pegasus_launcher(
                pegasus_root=peg_root,
                prefer_pegasus_default=prefer_def,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_event=rep.cancel_event,
            )
            tracker.invalidate_games_cache()
            return res

        task = task_manager.submit(
            kind="pegasus_link",
            title="扫描并关联天马启动器",
            fn=_job,
            detail="正在解析天马启动器全部平台与单游戏启动规则...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="pegasus_link",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        res = game_launcher.scan_and_link_pegasus_launcher(
            pegasus_root=peg_root,
            prefer_pegasus_default=prefer_def,
        )
        tracker.invalidate_games_cache()
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/emulators/scan")
def api_scan_emulators(body: EmulatorScanReq | None = None, async_mode: bool = True) -> dict[str, Any]:
    roots = body.roots if (body and body.roots is not None) else None
    use_ai = bool(body.use_ai) if body else False
    workers = max(1, min(12, int(body.workers or 8))) if body else 8
    if roots is not None:
        emulator_scanner.set_configured_emulator_roots(roots)
        game_launcher.invalidate_pegasus_cache()
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = emulator_scanner.scan_emulator_libraries(
                roots=roots,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                use_ai=use_ai,
                workers=workers,
                cancel_event=rep.cancel_event,
            )
            game_launcher.invalidate_pegasus_cache()
            if game_launcher.detect_pegasus_installations(force=True):
                try:
                    game_launcher.scan_and_link_pegasus_launcher(cancel_event=rep.cancel_event)
                except Exception:
                    pass
            tracker.invalidate_games_cache()
            return res

        task = task_manager.submit(
            kind="emulator_scan",
            title="AI 智能扫描模拟器库与 ROM 图鉴" if use_ai else "扫描模拟器目录与天马 ROM 图鉴",
            fn=_job,
            detail="正在解析独立模拟器与天马 G 游玩/存档记录...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="emulator_scan",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    res = emulator_scanner.scan_emulator_libraries(roots=roots, use_ai=use_ai, workers=workers)
    game_launcher.invalidate_pegasus_cache()
    if game_launcher.detect_pegasus_installations(force=True):
        try:
            game_launcher.scan_and_link_pegasus_launcher()
        except Exception:
            pass
    tracker.invalidate_games_cache()
    return res


@app.get("/api/emulators/catalog")
def api_query_emulator_catalog(
    sub_platform: str = "",
    q: str = "",
    only_played: bool = False,
    page: int = 1,
    page_size: int = 48,
) -> dict[str, Any]:
    return emulator_scanner.query_pegasus_catalog(
        sub_platform=sub_platform,
        q=q,
        only_played=only_played,
        page=page,
        page_size=page_size,
    )


@app.get("/api/emulators/catalog-cover")
def api_serve_catalog_cover(path: str = "") -> FileResponse:
    """Safely serve a local Pegasus ROM catalog cover image inside configured emulator directories."""
    p = Path(path)
    if not path or not p.exists() or not p.is_file():
        raise HTTPException(status_code=404, detail="封面文件不存在")
    if p.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp", ".bmp"):
        raise HTTPException(status_code=400, detail="不支持的图片格式")
    roots = emulator_scanner.get_configured_emulator_roots()
    rp = str(p.resolve()).lower()
    allowed = False
    for r in roots:
        rp_root = Path(r)
        if not rp_root.exists():
            continue
        rr = str(rp_root.resolve()).lower().rstrip("\\/")
        if rp == rr or rp.startswith(rr + os.sep):
            allowed = True
            break
    if not allowed:
        raise HTTPException(status_code=403, detail="路径不在已配置的模拟器目录内")
    return FileResponse(p, headers={"Cache-Control": "public, max-age=604800"})


@app.post("/api/emulators/catalog/import")
def api_import_catalog_items(body: CatalogImportReq) -> dict[str, Any]:
    if not body.catalog_ids:
        raise HTTPException(status_code=400, detail="请至少选择一款图鉴游戏")
    return emulator_scanner.import_catalog_items(body.catalog_ids)


class EmuRecommendReq(BaseModel):
    sub_platform: str = ""
    game_id: int | None = None
    game_name: str = ""
    preference: str = ""
    current_emulator: str = ""


class EmuInstallReq(BaseModel):
    emu_id: str
    install_dir: str = ""
    bind_game_id: int | None = None
    add_to_scan_roots: bool = True


class EmuBindReq(BaseModel):
    emu_id: str
    game_id: int


@app.get("/api/emulators/install-catalog")
def api_emulator_install_catalog(sub_platform: str = "") -> dict[str, Any]:
    return emulator_installer.list_catalog_with_status(sub_platform=sub_platform)


@app.post("/api/emulators/ai-recommend")
def api_emulator_ai_recommend(body: EmuRecommendReq) -> dict[str, Any]:
    try:
        return emulator_installer.ai_recommend_emulators(
            sub_platform=body.sub_platform,
            game_id=body.game_id,
            game_name=body.game_name,
            preference=body.preference,
            current_emulator=body.current_emulator,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/emulators/install")
def api_emulator_install(body: EmuInstallReq, async_mode: bool = True) -> dict[str, Any]:
    emu = emulator_installer._CATALOG_BY_ID.get(body.emu_id)
    if not emu:
        raise HTTPException(status_code=404, detail=f"未知的模拟器：{body.emu_id}")
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return emulator_installer.install_emulator(
                emu_id=body.emu_id,
                install_root=body.install_dir,
                bind_game_id=body.bind_game_id,
                add_to_scan_roots=body.add_to_scan_roots,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_check=rep.is_cancelled,
            )

        task = task_manager.submit(
            kind="emulator_install",
            title=f"安装模拟器：{emu['name']}",
            fn=_job,
            detail=f"正在准备下载并安装 {emu['name']}...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key=f"emu_install:{body.emu_id}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return emulator_installer.install_emulator(
            emu_id=body.emu_id,
            install_root=body.install_dir,
            bind_game_id=body.bind_game_id,
            add_to_scan_roots=body.add_to_scan_roots,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/emulators/bind-installed")
def api_emulator_bind_installed(body: EmuBindReq) -> dict[str, Any]:
    try:
        return emulator_installer.bind_emulator_to_game(body.emu_id, body.game_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/games/{game_id}/sources")
def api_game_sources(game_id: int) -> list[dict[str, Any]]:
    return db.list_game_sources(game_id)


@app.get("/api/games/search-expand")
def api_search_expand(q: str = Query(..., min_length=1, max_length=80)) -> dict[str, Any]:
    try:
        terms = ai_service.expand_search_query(q)
        return {"ok": True, "query": q, "terms": terms}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/games/{game_id}")
def api_get_game(game_id: int) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    g["perf_summary"] = db.get_game_perf_summary(game_id)
    return g


@app.put("/api/games/{game_id}")
def api_update_game(game_id: int, body: GameUpdate) -> dict[str, Any]:
    patch = body.model_dump(exclude_unset=True)
    updated = db.update_game(game_id, patch)
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    tracker.invalidate_games_cache()
    rinne_persona.invalidate_library_context()
    return updated


@app.delete("/api/games/{game_id}")
def api_delete_game(game_id: int) -> dict[str, Any]:
    # Stop active tracking session cleanly if user deletes the currently tracked game
    cur_st = tracker.get_status()
    act_g = cur_st.get("active_game") or {}
    if act_g and int(act_g.get("id") or 0) == int(game_id):
        try:
            tracker.force_stop_session(trigger_ai=False, discard=True)
        except Exception:
            pass
    # Collect GameChronicle-owned screenshots BEFORE cascade delete (never touch external historical files!)
    shots = db.list_screenshots(game_id)
    shot_ids = [int(sh["id"]) for sh in shots if sh.get("id")]
    owned_files = [
        db.resolve_screenshot_path(sh)
        for sh in shots
        if not sh.get("external_path") and sh.get("file_path")
    ]
    ok = db.delete_game(game_id)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    _cleanup_shot_thumbs(shot_ids)
    for fp in owned_files:
        if fp.exists() and fp.is_file():
            try:
                fp.unlink()
            except Exception:
                pass
    for base in {SCREENSHOTS_DIR, db.get_active_screenshots_dir()}:
        shot_dir = base / str(game_id)
        if shot_dir.exists():
            shutil.rmtree(shot_dir, ignore_errors=True)
    tracker.invalidate_games_cache()
    rinne_persona.invalidate_library_context()
    return {"ok": True}


@app.post("/api/games/{game_id}/cover")
async def api_upload_cover(game_id: int, file: UploadFile = File(...)) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    raw = await file.read()
    if not raw or len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="封面图片为空或超过 25MB 限制")

    def _save_cover_sync() -> str:
        COVERS_DIR.mkdir(parents=True, exist_ok=True)
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            im.thumbnail((900, 1200), Image.Resampling.LANCZOS)
            fname = f"game_{game_id}_{secrets.token_hex(3)}.webp"
            im.save(COVERS_DIR / fname, format="WEBP", quality=88)
        return fname

    try:
        fname = await asyncio.to_thread(_save_cover_sync)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"图片解析失败: {exc}")
    updated = db.update_game(game_id, {"cover_path": fname, "cover_source": "manual"})
    return {"ok": True, "cover_path": fname, "game": updated}


@app.get("/api/covers/search")
def api_search_covers(
    q: str = "",
    steam_appid: str = "",
    platform: str = "",
    sub_platform: str = "",
    game_id: int | None = None,
    limit: int = 8,
) -> dict[str, Any]:
    editions = db.list_game_editions(game_id) if game_id else []
    extra_aliases: list[str] = []
    external_id = ""
    if game_id:
        g = db.get_game(game_id)
        if g:
            external_id = str(g.get("external_id") or "")
            if not sub_platform:
                sub_platform = str(g.get("sub_platform") or "")
            if not platform:
                platform, resolved_sub = cover_fetcher.resolve_latest_played_platform(g)
                if not sub_platform:
                    sub_platform = resolved_sub
                if platform not in ("Steam", "Windows", ""):
                    steam_appid = ""
            # Only attach stored en_name / aliases when searching the game's own title (not a manual custom query)
            if not q.strip() or cover_fetcher._norm(q) == cover_fetcher._norm(str(g.get("name") or "")):
                en = str(g.get("en_name") or "").strip()
                if en:
                    extra_aliases.append(en)
                al_raw = g.get("aliases")
                if isinstance(al_raw, list):
                    for x in al_raw[:3]:
                        sx = str(x or "").strip()
                        if sx and sx not in extra_aliases:
                            extra_aliases.append(sx)
    items = cover_fetcher.search_online_covers(
        query=q,
        steam_appid=steam_appid,
        platform=platform,
        sub_platform=sub_platform,
        editions=editions,
        limit=limit,
        batch_mode=False,
        extra_aliases=extra_aliases,
        external_id=external_id,
    )
    return {"ok": True, "count": len(items), "items": items}


@app.post("/api/games/{game_id}/cover/online")
def api_set_online_cover(game_id: int, body: OnlineCoverReq) -> dict[str, Any]:
    try:
        return cover_fetcher.download_and_save_cover(
            game_id=game_id,
            image_url=body.url,
            as_manual=body.as_manual,
            steam_appid=body.steam_appid,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/games/{game_id}/cover/from-shot/{shot_id}")
def api_set_cover_from_shot(game_id: int, shot_id: int) -> dict[str, Any]:
    try:
        return cover_fetcher.set_cover_from_screenshot(game_id=game_id, shot_id=shot_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/covers/batch-fetch")
def api_batch_fetch_covers(overwrite_online: bool = False, workers: int = 8, async_mode: bool = True) -> dict[str, Any]:
    eff_workers = max(1, min(12, int(workers or 8)))
    if async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            return cover_fetcher.batch_fetch_missing_covers(
                overwrite_online=overwrite_online,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
                cancel_check=rep.is_cancelled,
                max_workers=eff_workers,
            )

        task = task_manager.submit(
            kind="cover_fetch",
            title="刷新全库实体盒绘与封面校验" if overwrite_online else "一键联网补全缺失游戏封面",
            fn=_job,
            detail=f"正在以实体盒绘优先策略启动 {eff_workers} 路并发检索...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="cover_fetch",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    return cover_fetcher.batch_fetch_missing_covers(overwrite_online=overwrite_online, max_workers=eff_workers)


@app.post("/api/games/{game_id}/sessions")
def api_create_manual_session(game_id: int, body: ManualSessionCreate) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    dur = max(60, int(body.duration_minutes) * 60)
    started = body.started_at or db.now_iso()
    if len(started) == 10:
        started += " 20:00:00"
    elif "T" in started:
        started = started.replace("T", " ")
        if len(started) == 16:
            started += ":00"
    try:
        ended = (datetime.strptime(started[:19], "%Y-%m-%d %H:%M:%S") + timedelta(seconds=dur)).strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        ended = started
    sess = db.create_session(
        game_id=game_id,
        started_at=started,
        ended_at=ended,
        duration_seconds=dur,
        source="manual",
        user_note=body.user_note,
    )
    return sess


@app.post("/api/games/{game_id}/screenshots")
async def api_upload_screenshots(
    game_id: int,
    files: list[UploadFile] = File(...),
    session_id: int | None = Form(default=None),
    is_highlight: bool = Form(default=True),
    caption: str = Form(default=""),
) -> dict[str, Any]:
    """Import console / Switch / NS2 / manual screenshots into a game."""
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    if len(files) > _MAX_SCREENSHOT_UPLOAD_FILES:
        raise HTTPException(status_code=400, detail=f"单次最多上传 {_MAX_SCREENSHOT_UPLOAD_FILES} 张截图")
    settings = db.get_all_settings()
    if session_id is None:
        # Attach to latest session or create an import session
        existing_sessions = db.list_sessions(game_id=game_id, limit=1)
        if existing_sessions:
            session_id = existing_sessions[0]["id"]
        else:
            s = db.create_session(game_id=game_id, duration_seconds=1800, source="import", user_note="导入截图记录")
            session_id = s["id"]

    raw_blobs: list[bytes] = []
    for f in files:
        raw = await f.read()
        if raw and len(raw) <= 25 * 1024 * 1024:
            raw_blobs.append(raw)

    def _save_shots_sync() -> list[dict[str, Any]]:
        out_shots: list[dict[str, Any]] = []
        for raw_b in raw_blobs:
            try:
                with Image.open(io.BytesIO(raw_b)) as im:
                    meta = capture.save_screenshot_image(
                        img=im,
                        game_id=game_id,
                        session_id=session_id,
                        is_highlight=is_highlight,
                        settings=settings,
                    )
            except Exception:
                continue
            shot = db.add_screenshot(
                game_id=game_id,
                session_id=session_id,
                file_path=meta["file_path"],
                capture_type="import",
                is_highlight=is_highlight,
                dhash=meta["dhash"],
                width=meta["width"],
                height=meta["height"],
                file_size=meta["file_size"],
                caption=caption,
            )
            out_shots.append(shot)
        return out_shots

    created = await asyncio.to_thread(_save_shots_sync)
    return {"ok": True, "count": len(created), "screenshots": created, "session_id": session_id}


@app.post("/api/games/{game_id}/import-steam-shots")
def api_import_steam_shots(game_id: int, limit: int = 30) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    appid = (g.get("steam_appid") or "").strip()
    if not appid:
        raise HTTPException(status_code=400, detail="该游戏尚未绑定 Steam AppID")
    dirs = steam_import.find_steam_screenshot_dirs(appid)
    if not dirs:
        return {"ok": True, "imported": 0, "message": "未找到该游戏的本地 Steam 截图目录"}

    existing_hashes = {s["dhash"] for s in db.list_screenshots(game_id) if s.get("dhash")}
    settings = db.get_all_settings()
    sessions = db.list_sessions(game_id=game_id, limit=1)
    sid = sessions[0]["id"] if sessions else db.create_session(game_id, duration_seconds=1800, source="import")["id"]

    files: list[Path] = []
    for d in dirs:
        for ext in ("*.jpg", "*.jpeg", "*.png"):
            files.extend(d.glob(ext))
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)

    imported = 0
    for fp in files[: max(1, min(100, limit))]:
        try:
            with Image.open(fp) as im:
                dh = capture.compute_dhash(im)
                if dh in existing_hashes:
                    continue
                meta = capture.save_screenshot_image(im, game_id, sid, is_highlight=True, settings=settings, dhash=dh)
                ts = datetime.fromtimestamp(fp.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")
                db.add_screenshot(
                    game_id=game_id,
                    session_id=sid,
                    file_path=meta["file_path"],
                    capture_type="steam",
                    is_highlight=True,
                    dhash=dh,
                    width=meta["width"],
                    height=meta["height"],
                    file_size=meta["file_size"],
                    captured_at=ts,
                    caption="Steam 截图导入",
                )
                existing_hashes.add(dh)
                imported += 1
        except Exception:
            continue
    return {"ok": True, "imported": imported}


# --- Universal PC Library Scanner (Steam / Epic / GOG / Xbox / Ubisoft / EA / Battle.net) ---

def _build_existing_library_identities() -> tuple[list[dict[str, Any]], set[str], set[str]]:
    games = db.list_game_identities()
    ex_names: set[str] = set()
    for g in games:
        for raw_n in (g.get("name"), g.get("en_name")):
            sn = str(raw_n or "").strip().lower()
            if sn:
                ex_names.add(sn)
        for al in (g.get("aliases") or []):
            sa = str(al or "").strip().lower()
            if sa:
                ex_names.add(sa)
    ex_dirs = {
        library_scanner._norm_install_dir(g["install_dir"])
        for g in games
        if g.get("install_dir") and library_scanner._norm_install_dir(g["install_dir"])
    }
    return games, ex_names, ex_dirs


@app.get("/api/library/scan")
def api_library_scan() -> dict[str, Any]:
    games, ex_names, ex_dirs = _build_existing_library_identities()
    return library_scanner.scan_all_pc_libraries(
        existing_steam_ids={g["steam_appid"] for g in games if g.get("steam_appid")},
        existing_ext_ids={g["external_id"] for g in games if g.get("external_id")},
        existing_names=ex_names,
        existing_install_dirs=ex_dirs,
    )


@app.post("/api/library/ai-scan")
def api_library_ai_scan(body: PcAiScanReq) -> dict[str, Any]:
    _, ex_names, _ = _build_existing_library_identities()
    try:
        return library_scanner.ai_scan_custom_folder(
            folder_path=body.folder_path,
            existing_names=ex_names,
            workers=max(1, min(8, int(body.workers or 6))),
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/library/import")
def api_library_import(body: SteamImportReq) -> dict[str, Any]:
    games, ex_names, ex_dirs = _build_existing_library_identities()
    ex_steam = {g["steam_appid"] for g in games if g.get("steam_appid")}
    ex_ext = {g["external_id"] for g in games if g.get("external_id")}
    imported = []
    for item in body.items:
        norm_dir = library_scanner._norm_install_dir(item.install_dir or "")
        item_name_l = item.name.strip().lower()
        item_en_l = str(item.en_name or "").strip().lower()
        if item.steam_appid and item.steam_appid in ex_steam:
            continue
        if item.external_id and item.external_id in ex_ext:
            continue
        if item_name_l in ex_names or (item_en_l and item_en_l in ex_names):
            continue
        if norm_dir and norm_dir in ex_dirs:
            continue
        slug = item.steam_appid or item.external_id or item.name
        cover = (
            steam_import.copy_steam_cover(item.cover_source, item.steam_appid)
            if item.steam_appid
            else library_scanner.copy_local_cover(item.cover_source, slug)
        )
        g = db.create_game(
            {
                "name": item.name,
                "en_name": item.en_name,
                "aliases": item.aliases,
                "install_dir": item.install_dir,
                "release_year": item.release_year,
                "process_names": item.process_names,
                "genres": item.genres,
                "platform": item.platform or "Windows",
                "status": "playing",
                "capture_interval": item.capture_interval,
                "cover_path": cover,
                "steam_appid": item.steam_appid,
                "external_id": item.external_id,
            }
        )
        imported.append(g)
        if item.steam_appid:
            ex_steam.add(item.steam_appid)
        if item.external_id:
            ex_ext.add(item.external_id)
        ex_names.add(item_name_l)
        if item_en_l:
            ex_names.add(item_en_l)
        if norm_dir:
            ex_dirs.add(norm_dir)
    return {"ok": True, "count": len(imported), "games": imported}


@app.get("/api/steam/scan")
def api_steam_scan() -> dict[str, Any]:
    existing_ids = set(db.get_steam_appid_names().keys())
    return steam_import.scan_installed_steam_games(existing_appids=existing_ids)


@app.post("/api/steam/import")
def api_steam_import(body: SteamImportReq) -> dict[str, Any]:
    return api_library_import(body)


# --- Background Tasks (Non-blocking Async Job Queue) ---

@app.get("/api/tasks")
def api_list_tasks() -> dict[str, Any]:
    tasks = task_manager.list_tasks()
    active = sum(1 for t in tasks if t["status"] in ("queued", "running"))
    return {"ok": True, "active_count": active, "tasks": tasks}


@app.post("/api/tasks/{task_id}/cancel")
def api_cancel_task(task_id: str) -> dict[str, Any]:
    task = task_manager.cancel(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到该后台任务")
    return {"ok": True, "task": task}


@app.delete("/api/tasks/{task_id}")
def api_dismiss_task(task_id: str) -> dict[str, Any]:
    return {"ok": task_manager.dismiss(task_id)}


@app.post("/api/tasks/clear")
def api_clear_finished_tasks() -> dict[str, Any]:
    return {"ok": True, "removed": task_manager.clear_finished()}


@app.post("/api/tasks/{task_id}/retry-failed")
def api_retry_failed_task_items(task_id: str) -> dict[str, Any]:
    """Re-run only the games that hit timeouts/warnings in a previous background task."""
    t = task_manager.get_task(task_id)
    if not t:
        raise HTTPException(status_code=404, detail="未找到该后台任务")
    fids = list(t.get("failed_ids") or [])
    if not fids and isinstance(t.get("result"), dict):
        fids = list(t["result"].get("failed_ids") or [])
    fids = sorted({int(x) for x in fids if str(x).isdigit()})
    if not fids:
        raise HTTPException(status_code=400, detail="该任务暂无可重试的失败游戏记录")

    rkind = str(t.get("retry_kind") or t.get("kind") or "").strip().lower()

    def _job(rep: TaskReporter) -> dict[str, Any]:
        rep.set_retry_kind(rkind or "descriptions")
        if rkind in ("covers", "covers_batch", "cover_fetch"):
            res = cover_fetcher.batch_fetch_missing_covers(
                overwrite_online=True,
                game_ids=fids,
                progress_cb=lambda p, d: rep.update(progress=p, detail=d),
                cancel_check=rep.is_cancelled,
            )
            return res
        res = ai_service.batch_generate_game_descriptions(
            game_ids=fids,
            only_missing=False,
            workers=8,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
            warn_cb=rep.warn,
        )
        return res

    new_task = task_manager.submit(
        kind="retry_failed",
        title=f"重试异常项（{len(fids)} 款）",
        fn=_job,
        detail=f"正在重试上次超时的 {len(fids)} 款游戏...",
        indeterminate=False,
        refresh_hint="games",
        dedup_key=f"retry_failed:{task_id}",
    )
    return {"ok": True, "count": len(fids), "task": new_task}


# --- Custom Historical Screenshot Directories (Optional, Add / Remove / Toggle anytime) ---

@app.get("/api/sources")
def api_list_sources() -> list[dict[str, Any]]:
    return db.list_screenshot_sources()


@app.get("/api/sources/discover")
def api_discover_sources() -> dict[str, Any]:
    items = folder_import.discover_platform_screenshot_dirs()
    return {"ok": True, "count": len(items), "items": items}


@app.post("/api/sources/auto-import")
def api_auto_import_sources(body: DiscoverImportReq, async_mode: bool = False) -> dict[str, Any]:
    if not body.items:
        raise HTTPException(status_code=400, detail="请至少选择一个截图目录")

    def _run_batch(reporter: TaskReporter | None = None) -> dict[str, Any]:
        existing = db.list_screenshot_sources()
        by_path: dict[str, dict[str, Any]] = {}
        for s in existing:
            try:
                by_path[str(Path(s["folder_path"]).resolve()).lower()] = s
            except Exception:
                by_path[(s.get("folder_path") or "").lower()] = s

        results = []
        added_count = 0
        total_files = 0
        total_videos = 0
        total_sessions = 0
        valid_items = [it for it in body.items if Path(it.folder_path.strip().strip('"')).is_dir()]
        n_items = max(1, len(valid_items))

        for idx, item in enumerate(valid_items):
            p = Path(item.folder_path.strip().strip('"'))
            lbl = item.label or p.name
            base_pct = int(idx * 100 / n_items)
            span_pct = max(1, int(100 / n_items))
            if reporter:
                reporter.update(progress=base_pct, detail=f"[{idx + 1}/{n_items}] 准备扫描：{lbl}")
            rkey = str(p.resolve()).lower()
            src = by_path.get(rkey)
            if not src:
                src = db.create_screenshot_source(
                    label=lbl,
                    folder_path=str(p.resolve()),
                    game_id=None,
                    platform=item.platform or "Windows",
                    recursive=True,
                    enabled=True,
                    include_videos=item.include_videos,
                    time_mode=item.time_mode or "auto",
                )
                by_path[rkey] = src
                added_count += 1
            else:
                db.update_screenshot_source(
                    src["id"],
                    {
                        "enabled": True,
                        "include_videos": item.include_videos,
                        "time_mode": item.time_mode or "auto",
                    },
                )

            def _sub_cb(sub_pct: int, sub_msg: str, _b=base_pct, _s=span_pct, _i=idx) -> None:
                if reporter:
                    overall = min(99, _b + int(_s * sub_pct / 100))
                    reporter.update(progress=overall, detail=f"[{_i + 1}/{n_items}] {sub_msg}")

            scan_res = folder_import.scan_screenshot_source(src["id"], progress_cb=_sub_cb)
            total_files += int(scan_res.get("indexed_files") or 0)
            total_videos += int(scan_res.get("videos_parsed") or 0)
            total_sessions += int(scan_res.get("sessions_created") or 0)
            results.append(scan_res)

        v_txt = f"（含 {total_videos} 段录像）" if total_videos else ""
        return {
            "ok": True,
            "sources_added": added_count,
            "sources_scanned": len(results),
            "total_indexed_files": total_files,
            "total_videos_parsed": total_videos,
            "total_sessions": total_sessions,
            "results": results,
            "summary_text": f"已扫描 {len(results)} 个目录：{total_files} 帧{v_txt} · {total_sessions} 次历程",
        }

    if async_mode:
        names = "、".join((it.label or Path(it.folder_path).name) for it in body.items[:2])
        if len(body.items) > 2:
            names += f" 等 {len(body.items)} 个目录"
        dkey = "auto_import:" + ",".join(sorted(str(it.folder_path).strip().lower() for it in body.items))
        task = task_manager.submit(
            kind="auto_import",
            title=f"导入并扫描 {names}",
            fn=_run_batch,
            detail="正在后台启动平台截图扫描...",
            refresh_hint="all",
            dedup_key=dkey,
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    return _run_batch(None)


@app.post("/api/sources/browse")
def api_browse_folder() -> dict[str, Any]:
    path = folder_import.pick_folder_dialog()
    return {"ok": bool(path), "path": path}


@app.post("/api/sources")
def api_create_source(body: SourceCreateReq, async_mode: bool = False) -> dict[str, Any]:
    p = Path(body.folder_path.strip().strip('"'))
    if not p.exists() or not p.is_dir():
        raise HTTPException(status_code=400, detail=f"目录不存在：{p}")
    src = db.create_screenshot_source(
        label=body.label or p.name,
        folder_path=str(p),
        game_id=body.game_id,
        platform=body.platform,
        recursive=body.recursive,
        enabled=body.enabled,
        include_videos=body.include_videos,
        time_mode=body.time_mode,
    )
    if body.auto_scan and async_mode:
        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = folder_import.scan_screenshot_source(src["id"], progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg))
            v_txt = f"（含 {res.get('videos_parsed')} 段录像）" if res.get("videos_parsed") else ""
            res["summary_text"] = f"索引 {res.get('indexed_files', 0)} 帧{v_txt} · {res.get('sessions_created', 0)} 次历程"
            return res

        task = task_manager.submit(
            kind="scan_source",
            title=f"扫描目录「{src['label']}」",
            fn=_job,
            detail="正在后台索引截图与录像...",
            refresh_hint="all",
            dedup_key=f"scan_source:{src['id']}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "source": src, "task": task}

    scan_res = None
    if body.auto_scan:
        try:
            scan_res = folder_import.scan_screenshot_source(src["id"])
            src = scan_res["source"]
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"目录已添加但扫描失败：{exc}")
    return {"ok": True, "source": src, "scan": scan_res}


@app.put("/api/sources/{source_id}")
def api_update_source(source_id: int, body: SourceUpdateReq, rescan: bool = False, async_mode: bool = False) -> dict[str, Any]:
    updated = db.update_screenshot_source(source_id, body.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="未找到截图目录源")
    if rescan and not updated.get("is_builtin"):
        if async_mode:
            def _job(rep: TaskReporter) -> dict[str, Any]:
                res = folder_import.scan_screenshot_source(source_id, progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg))
                res["summary_text"] = f"已重新归类：{res.get('indexed_files', 0)} 帧 · {res.get('sessions_created', 0)} 次历程"
                return res

            task = task_manager.submit(
                kind="scan_source",
                title=f"重扫归类「{updated['label']}」",
                fn=_job,
                detail="正在后台重新归类目录...",
                refresh_hint="all",
                dedup_key=f"scan_source:{source_id}",
            )
            return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "source": updated, "task": task}
        try:
            scan_res = folder_import.scan_screenshot_source(source_id)
            return scan_res["source"]
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    return updated


@app.post("/api/sources/{source_id}/scan")
def api_scan_source(source_id: int, gap_minutes: int = 90, async_mode: bool = False) -> dict[str, Any]:
    src = db.get_screenshot_source(source_id)
    if not src:
        raise HTTPException(status_code=404, detail="未找到截图目录源")
    if async_mode and not src.get("is_builtin"):
        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = folder_import.scan_screenshot_source(
                source_id,
                gap_minutes=gap_minutes,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )
            v_txt = f"（含 {res.get('videos_parsed')} 段录像）" if res.get("videos_parsed") else ""
            res["summary_text"] = f"扫描完成：{res.get('indexed_files', 0)} 帧{v_txt} · {res.get('sessions_created', 0)} 次历程"
            return res

        task = task_manager.submit(
            kind="scan_source",
            title=f"扫描目录「{src['label']}」",
            fn=_job,
            detail="正在后台索引目录变化...",
            refresh_hint="all",
            dedup_key=f"scan_source:{source_id}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return folder_import.scan_screenshot_source(source_id, gap_minutes=gap_minutes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/sources/{source_id}")
def api_delete_source(source_id: int) -> dict[str, Any]:
    if not db.delete_screenshot_source(source_id):
        raise HTTPException(status_code=400, detail="内置目录不可删除（可直接取消勾选停用）或目录不存在")
    return {"ok": True}


@app.post("/api/videos/browse")
def api_browse_videos() -> dict[str, Any]:
    paths = video_import.pick_video_files_dialog()
    return {"ok": bool(paths), "paths": paths}


@app.post("/api/games/{game_id}/parse-videos")
def api_parse_game_videos(game_id: int, body: ParseVideosReq, async_mode: bool = False) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    paths = [p.strip().strip('"') for p in body.video_paths if p and p.strip()]
    if not paths:
        raise HTTPException(status_code=400, detail="请至少选择一个视频文件")

    def _run_videos(rep: TaskReporter | None = None) -> dict[str, Any]:
        results = []
        errors = []
        total = len(paths)
        for idx, vp in enumerate(paths, start=1):
            if rep:
                rep.update(
                    progress=int((idx - 1) * 100 / max(1, total)),
                    detail=f"[{idx}/{total}] 正在抽帧：{Path(vp).name[:36]}",
                )
            try:
                r = video_import.import_video_to_game(
                    game_id=game_id,
                    video_path=vp,
                    interval_seconds=body.interval_seconds,
                    user_note=body.user_note,
                    dedup=body.dedup,
                )
                if body.auto_summarize and r.get("session"):
                    if rep:
                        rep.update(detail=f"[{idx}/{total}] AI 正在总结：{Path(vp).name[:32]}")
                    try:
                        ai_service.summarize_session(r["session"]["id"])
                        r["session"] = db.get_session(r["session"]["id"])
                    except Exception as exc:
                        r["ai_error"] = str(exc)
                results.append(r)
            except Exception as exc:
                errors.append({"path": vp, "error": str(exc)})

        if not results and errors:
            raise ValueError(errors[0]["error"])
        total_frames = sum(r.get("kept_frames", 0) for r in results)
        return {
            "ok": True,
            "parsed_count": len(results),
            "total_frames": total_frames,
            "results": results,
            "errors": errors,
            "summary_text": f"已解析 {len(results)} 段录像 · 提取 {total_frames} 帧画面",
        }

    if async_mode:
        dkey = f"parse_videos:{game_id}:" + ",".join(sorted(str(p).lower() for p in paths))
        task = task_manager.submit(
            kind="parse_videos",
            title=f"解析《{g['name']}》{len(paths)} 段录像",
            fn=_run_videos,
            detail="正在后台抽帧解析...",
            refresh_hint="sessions",
            dedup_key=dkey,
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return _run_videos(None)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/videos/parse")
def api_parse_videos_direct(body: ParseVideosReq, async_mode: bool = False) -> dict[str, Any]:
    """Parse local videos directly from the Dashboard without entering a game page first."""
    gid = body.game_id
    if not gid:
        gname = (body.game_name or "").strip()
        if not gname and body.video_paths:
            gname = Path(body.video_paths[0].strip().strip('"')).parent.name or "录像游玩记录"
        if not gname:
            raise HTTPException(status_code=400, detail="请选择一款游戏或填写游戏名称")
        existing_id = db.find_game_id_by_name(gname)
        if existing_id is not None:
            gid = existing_id
        else:
            gid = db.create_game({"name": gname, "platform": "Windows", "status": "playing", "auto_capture": False})["id"]
    return api_parse_game_videos(gid, body, async_mode=async_mode)


@app.get("/api/media/video/{session_id}")
def api_serve_session_video(session_id: int, clip: int = 0) -> FileResponse:
    """Stream any local gameplay video clip attached to a session (supports HTTP Range seeking & multi-clip)."""
    sess = db.get_session(session_id)
    if not sess:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    videos = sess.get("videos") or []
    raw_path = ""
    if videos and 0 <= clip < len(videos):
        raw_path = str(videos[clip].get("path") or "")
    elif sess.get("video_path"):
        raw_path = str(sess["video_path"])
    if not raw_path:
        raise HTTPException(status_code=404, detail="该会话没有关联的原视频文件")
    vp = Path(raw_path)
    if not vp.exists() or not vp.is_file():
        raise HTTPException(status_code=404, detail=f"原视频文件不存在或已被移动：{vp}")
    return FileResponse(vp)


@app.post("/api/sessions/consolidate")
def api_consolidate_sessions(gap_minutes: int = 90, game_id: int | None = None) -> dict[str, Any]:
    """Merge nearby historical video & screenshot sessions of the same game into unified sessions."""
    return db.consolidate_nearby_sessions(gap_minutes=gap_minutes, game_id=game_id)


@app.post("/api/sessions/cleanup-empty")
def api_cleanup_empty_sessions(include_short_manual: bool = True) -> dict[str, Any]:
    """Remove 0-screenshot empty ghost sessions (preserving intentional manual playtime logs)."""
    return db.cleanup_empty_sessions(include_short_manual=include_short_manual)


@app.get("/api/media/shot/{shot_id}")
def api_serve_screenshot(shot_id: int, w: int | None = None) -> FileResponse:
    """Serve built-in or external screenshots; when `w` is specified, serve a disk-cached WebP thumbnail (500x lighter than 4K PNGs!)."""
    shot = db.get_screenshot(shot_id)
    if not shot:
        raise HTTPException(status_code=404, detail="截图不存在")
    p = db.resolve_screenshot_path(shot)
    if not p.exists() or not p.is_file():
        raise HTTPException(status_code=404, detail="原图文件不存在或已被移动")
    if w is not None and 80 <= int(w) <= 960:
        tw = min(960, max(120, int(w)))
        # Snap width to clean buckets so cache hits stay near 100%
        bucket = 360 if tw <= 420 else (640 if tw <= 720 else 960)
        thumb_path = THUMBS_DIR / f"s{shot_id}_{bucket}.webp"
        tmp_out: Path | None = None
        try:
            src_mtime = p.stat().st_mtime
            if not thumb_path.exists() or thumb_path.stat().st_mtime < src_mtime:
                with Image.open(p) as im:
                    im = im.convert("RGB")
                    if im.width > bucket:
                        h = max(1, int(round(im.height * (bucket / float(im.width)))))
                        im = im.resize((bucket, h), Image.Resampling.BILINEAR)
                    tmp_out = THUMBS_DIR / f"s{shot_id}_{bucket}_{secrets.token_hex(3)}.tmp.webp"
                    im.save(tmp_out, format="WEBP", quality=76, method=0)
                    try:
                        os.replace(tmp_out, thumb_path)
                        tmp_out = None
                    except PermissionError:
                        # Another concurrent request on Windows is already replacing/reading thumb_path
                        pass
            if thumb_path.exists():
                return FileResponse(
                    thumb_path,
                    media_type="image/webp",
                    headers={"Cache-Control": "public, max-age=604800"},
                )
        except Exception:
            pass
        finally:
            if tmp_out is not None and tmp_out.exists():
                try:
                    tmp_out.unlink()
                except Exception:
                    pass
    return FileResponse(p, headers={"Cache-Control": "public, max-age=86400"})


# --- Sessions & Screenshots ---

@app.get("/api/sessions")
def api_list_sessions(game_id: int | None = None, limit: int = Query(default=60, le=2000)) -> list[dict[str, Any]]:
    return db.list_sessions(game_id=game_id, limit=limit)


@app.get("/api/sessions/{session_id}")
def api_get_session(session_id: int) -> dict[str, Any]:
    s = db.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    return s


@app.put("/api/sessions/{session_id}")
def api_update_session(session_id: int, body: SessionUpdate) -> dict[str, Any]:
    updated = db.update_session(session_id, body.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    rinne_persona.invalidate_library_context()
    return updated


@app.delete("/api/sessions/{session_id}")
def api_delete_session(session_id: int) -> dict[str, Any]:
    # If the session is currently active in GameTracker, cleanly detach/discard it first
    try:
        st = tracker.get_status()
        if st.get("active_session_id") == session_id:
            s_pre = db.get_session(session_id)
            pre_shot_ids = [int(sh["id"]) for sh in ((s_pre or {}).get("screenshots") or []) if sh.get("id")]
            tracker.force_stop_session(trigger_ai=False, discard=True)
            _cleanup_shot_thumbs(pre_shot_ids)
            if not db.get_session(session_id):
                rinne_persona.invalidate_library_context()
                return {"ok": True}
    except Exception:
        pass
    s = db.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    shot_ids = [int(sh["id"]) for sh in (s.get("screenshots") or []) if sh.get("id")]
    for sh in s.get("screenshots") or []:
        if not sh.get("external_path") and sh.get("file_path"):
            p = db.resolve_screenshot_path(sh)
            if p.exists():
                try:
                    p.unlink()
                except Exception:
                    pass
    db.delete_session(session_id)
    _cleanup_shot_thumbs(shot_ids)
    rinne_persona.invalidate_library_context()
    return {"ok": True}


@app.post("/api/sessions/{session_id}/summarize")
def api_summarize_session(session_id: int, async_mode: bool = False) -> dict[str, Any]:
    if async_mode:
        sess = db.get_session(session_id)
        if not sess:
            raise HTTPException(status_code=404, detail="未找到游玩记录")
        g = db.get_game(sess["game_id"])
        gname = g["name"] if g else f"会话 #{session_id}"

        def _job(rep: TaskReporter) -> dict[str, Any]:
            rep.update(detail="正在打包关键帧并调用多模态 AI 看图...")
            res = ai_service.summarize_session(session_id)
            res["summary_text"] = f"AI 总结完成：分析 {res.get('frames_sent', 0)} 帧（{res.get('tokens_in', 0)} in / {res.get('tokens_out', 0)} out）"
            return res

        task = task_manager.submit(
            kind="ai_summarize",
            title=f"AI 总结《{gname}》历程",
            fn=_job,
            detail="排队中...",
            indeterminate=True,
            refresh_hint="sessions",
            dedup_key=f"ai_summarize:{session_id}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return ai_service.summarize_session(session_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sessions/{session_id}/clear-ai")
def api_clear_session_ai(session_id: int) -> dict[str, Any]:
    updated = db.clear_session_ai(session_id)
    if not updated:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    return {"ok": True, "session": updated}


@app.post("/api/sessions/{session_id}/review")
def api_review_session(session_id: int, async_mode: bool = True) -> dict[str, Any]:
    """Esports post-game AI review (复盘)."""
    sess = db.get_session(session_id)
    if not sess:
        raise HTTPException(status_code=404, detail="未找到游玩记录")
    g = db.get_game(sess["game_id"]) or {}
    gname = g.get("name") or f"会话 #{session_id}"

    def _job(rep: TaskReporter | None = None) -> dict[str, Any]:
        if rep:
            rep.update(detail="正在整理对局数据与关键帧，准备深度复盘...")
        res = ai_service.review_session(
            session_id,
            progress_cb=(lambda msg: rep.update(detail=msg)) if rep else None,
            auto_sync_lcu=True,
            retry_recent_lcu=False,
        )
        if res.get("auto_synced_lcu"):
            src_note = "已自动匹配大厅 LCU 完整战绩"
        elif res.get("has_match_data"):
            src_note = "含客户端对局数据"
        else:
            src_note = "基于截图"
        res["summary_text"] = f"《{gname}》AI 复盘完成（{src_note}）"
        return res

    if async_mode:
        task = task_manager.submit(
            kind="ai_review",
            title=f"AI 复盘《{gname}》",
            fn=_job,
            detail="排队中...",
            indeterminate=True,
            refresh_hint="sessions",
            dedup_key=f"ai_review:{session_id}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return _job(None)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/lol/lcu-status")
def api_lol_lcu_status(game_id: int | None = None) -> dict[str, Any]:
    """Read-only check of Riot official local LCU lobby, 2999 Live Client API & local .rofl replays."""
    from app.lol_live import get_lcu_status
    from app.lol_rofl import scan_local_rofl_summary

    install_dir = ""
    if game_id:
        g = db.get_game(game_id)
        if g:
            install_dir = str(g.get("install_dir") or "")
    st = get_lcu_status(install_dir=install_dir)
    try:
        rofl_info = scan_local_rofl_summary(limit=10)
        st["rofl_count"] = int(rofl_info.get("total_count") or 0)
        st["rofl_default_dir"] = str(rofl_info.get("default_dir") or "")
    except Exception:
        st["rofl_count"] = 0
        st["rofl_default_dir"] = ""
    try:
        st["preferred_summoner"] = str(db.get_all_settings().get("lol_preferred_summoner") or "")
    except Exception:
        st["preferred_summoner"] = ""
    return st


@app.post("/api/lol/pick-rofl")
def api_lol_pick_rofl() -> dict[str, Any]:
    """Open native Windows 11 multi-file picker for local .rofl replay files."""
    from app.lol_rofl import discover_rofl_dirs
    from app.win_dialogs import pick_modern_rofl_files

    dirs = discover_rofl_dirs()
    init_dir = str(dirs[0]) if dirs else ""
    paths = pick_modern_rofl_files(initial_dir=init_dir)
    return {"ok": bool(paths), "paths": paths}


@app.get("/api/lol/rofl-scan")
def api_lol_rofl_scan(limit: int = 30) -> dict[str, Any]:
    """List local .rofl replay files from standard League of Legends Replays folders."""
    from app.lol_rofl import scan_local_rofl_summary

    return {"ok": True, **scan_local_rofl_summary(limit=max(1, min(100, int(limit or 30))))}


@app.post("/api/games/merge-dlcs")
def api_merge_dlc_games() -> dict[str, Any]:
    """Detect standalone DLC/Goodies/OST/Upgrade entries and merge them cleanly into their base games."""
    return db.cleanup_and_merge_dlc_games()


@app.post("/api/games/{game_id}/lol/sync-matches")
def api_sync_lol_matches(game_id: int, limit: int = 15) -> dict[str, Any]:
    """Fetch recent LoL matches from Riot official local LCU API and deduplicated-save to sessions."""
    from app.lol_live import sync_lcu_matches_to_game

    try:
        return sync_lcu_matches_to_game(game_id, limit=max(1, min(20, int(limit or 15))))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"拉取战绩失败：{exc}")


@app.post("/api/games/{game_id}/lol/import-rofl")
def api_import_lol_rofl(game_id: int, body: LolImportRoflReq) -> dict[str, Any]:
    """Parse local .rofl replay file(s) and deduplicated-import/enrich them into LoL sessions."""
    from app.lol_rofl import import_rofl_files_to_game

    try:
        return import_rofl_files_to_game(
            game_id=game_id,
            file_paths=body.file_paths,
            scan_default=bool(body.scan_default),
            limit=max(1, min(50, int(body.limit or 20))),
            summoner_hint=str(body.summoner_hint or ""),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"解析 .rofl 回放失败：{exc}")


@app.post("/api/sessions/{session_id}/lol/set-perspective")
def api_lol_set_perspective(session_id: int, body: LolSetPerspectiveReq) -> dict[str, Any]:
    """Switch the 'me' summoner perspective on a stored LoL match (especially .rofl replays)."""
    from app.lol_rofl import switch_match_perspective

    try:
        return switch_match_perspective(
            session_id=session_id,
            match_id=str(body.match_id or ""),
            player_name=str(body.player_name or ""),
            player_puuid=str(body.player_puuid or ""),
            save_default=bool(body.save_default),
            match_index=body.match_index,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"切换视角失败：{exc}")


@app.put("/api/screenshots/{shot_id}")
def api_update_screenshot(shot_id: int, body: ScreenshotUpdate) -> dict[str, Any]:
    updated = db.update_screenshot(shot_id, body.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="未找到截图")
    return updated


@app.delete("/api/screenshots/{shot_id}")
def api_delete_screenshot(shot_id: int) -> dict[str, Any]:
    shot_before = db.get_screenshot(shot_id)
    parent_sid = shot_before.get("session_id") if shot_before else None
    fp, is_ext = db.delete_screenshot(shot_id)
    if fp is None and not is_ext:
        raise HTTPException(status_code=404, detail="未找到截图")
    _cleanup_shot_thumbs([shot_id])
    if not is_ext and fp:
        p = Path(fp) if Path(fp).is_absolute() else (db.get_active_screenshots_dir() / fp)
        if not p.exists():
            p = SCREENSHOTS_DIR / fp
        if p.exists():
            try:
                p.unlink()
            except Exception:
                pass
    # Only auto-clean an ended auto/import session when deleting its last screenshot leaves zero content behind
    if parent_sid:
        parent = db.get_session(parent_sid)
        if (
            parent
            and parent.get("ended_at")
            and parent.get("source") not in ("manual", "manual_track", "lcu_match", "rofl_match")
            and not (parent.get("screenshots") or [])
            and not (parent.get("matches") or [])
            and not (parent.get("videos") or [])
            and not str(parent.get("video_path") or "").strip()
            and not str(parent.get("ai_summary") or "").strip()
            and not str(parent.get("ai_review") or "").strip()
        ):
            db.delete_session(parent_sid)
    return {"ok": True}


# --- Reviews ("小作文") ---

@app.get("/api/reviews")
def api_list_reviews(game_id: int | None = None) -> list[dict[str, Any]]:
    return db.list_reviews(game_id=game_id)


@app.post("/api/games/{game_id}/review")
def api_generate_review(game_id: int, body: ReviewGenerateReq, async_mode: bool = False) -> dict[str, Any]:
    if async_mode:
        g = db.get_game(game_id)
        if not g:
            raise HTTPException(status_code=404, detail="未找到该游戏")

        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = ai_service.generate_game_review(
                game_id=game_id,
                style=body.style,
                custom_prompt=body.custom_prompt,
                include_images=body.include_images,
                deep_scan=body.deep_scan,
                include_web_reviews=body.include_web_reviews,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )
            r_title = ((res.get("review") or {}).get("title") or "")[:28]
            frames_n = int(res.get("frames_analyzed") or 0)
            parts_meta = []
            if frames_n:
                parts_meta.append(f"分析 {frames_n} 帧{'·命中缓存' if res.get('digest_cached') else ''}")
            if res.get("web_reviews_used"):
                parts_meta.append("融合全网评测")
            extra = f"（{' · '.join(parts_meta)}）" if parts_meta else ""
            return {"review": res.get("review"), "summary_text": f"《{g['name']}》评测已完成{extra}：{r_title}"}

        task = task_manager.submit(
            kind="ai_review",
            title=f"AI 撰写《{g['name']}》评测",
            fn=_job,
            detail="正在检索网上专业评测、整理截图与历程素材...",
            indeterminate=False,
            refresh_hint="reviews",
            dedup_key=f"ai_review:game:{game_id}:{body.style}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return ai_service.generate_game_review(
            game_id=game_id,
            style=body.style,
            custom_prompt=body.custom_prompt,
            include_images=body.include_images,
            deep_scan=body.deep_scan,
            include_web_reviews=body.include_web_reviews,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/reviews/generate-from-folder")
def api_generate_review_from_folder(body: FolderReviewReq, async_mode: bool = False) -> dict[str, Any]:
    folder = (body.folder_path or "").strip()
    if not folder and body.source_id:
        src = db.get_screenshot_source(body.source_id)
        if not src:
            raise HTTPException(status_code=404, detail="未找到指定的截图目录源")
        folder = src["folder_path"]
    if not folder:
        raise HTTPException(status_code=400, detail="请先选择一个本地截图/录像目录")
    if async_mode:
        title_name = (body.game_name or Path(folder).name or "目录").strip()

        def _job(rep: TaskReporter) -> dict[str, Any]:
            res = ai_service.generate_review_from_folder(
                folder_path=folder,
                game_name=body.game_name,
                game_id=body.game_id,
                style=body.style,
                custom_prompt=body.custom_prompt,
                include_videos=body.include_videos,
                deep_scan=body.deep_scan,
                include_web_reviews=body.include_web_reviews,
                progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
            )
            r_title = ((res.get("review") or {}).get("title") or "")[:28]
            frames_n = int(res.get("frames_analyzed") or 0)
            parts_meta = []
            if frames_n:
                parts_meta.append(f"分析 {frames_n} 帧{'·命中缓存' if res.get('digest_cached') else ''}")
            if res.get("web_reviews_used"):
                parts_meta.append("融合全网评测")
            extra = f"（{' · '.join(parts_meta)}）" if parts_meta else ""
            return {"review": res.get("review"), "summary_text": f"评测已生成{extra}：{r_title}"}

        task = task_manager.submit(
            kind="ai_review",
            title=f"AI 基于目录写《{title_name}》评测",
            fn=_job,
            detail="正在读取目录截图、检索专业评测与口碑...",
            indeterminate=False,
            refresh_hint="reviews",
            dedup_key=f"ai_review:folder:{folder.lower()}:{body.style}",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return ai_service.generate_review_from_folder(
            folder_path=folder,
            game_name=body.game_name,
            game_id=body.game_id,
            style=body.style,
            custom_prompt=body.custom_prompt,
            include_videos=body.include_videos,
            deep_scan=body.deep_scan,
            include_web_reviews=body.include_web_reviews,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/reviews/batch-delete")
def api_batch_delete_reviews(body: ReviewBatchDeleteReq) -> dict[str, Any]:
    if not body.ids:
        raise HTTPException(status_code=400, detail="请先勾选要删除的评测")
    deleted = db.delete_reviews_batch(body.ids)
    return {"ok": True, "deleted": deleted}


@app.delete("/api/reviews/{review_id}")
def api_delete_review(review_id: int) -> dict[str, Any]:
    if not db.delete_review(review_id):
        raise HTTPException(status_code=404, detail="未找到评测")
    return {"ok": True}


@app.get("/api/reviews/{review_id}/export")
def api_export_review_md(review_id: int) -> Response:
    rev = db.get_review(review_id)
    if not rev:
        raise HTTPException(status_code=404, detail="未找到评测")
    rating_line = f"> 推荐评分：{rev['rating_suggested']} / 10\n\n" if rev.get("rating_suggested") else ""
    md = f"# {rev['title']}\n\n{rating_line}{rev['content']}\n\n---\n*生成于 {rev['created_at']} · GameChronicle*\n"
    fname = quote(f"{rev.get('game_name', 'review')}_{rev['id']}.md")
    return Response(
        content=md.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{fname}"},
    )


# --- Period Recap & HD Replay Strip Poster ---

@app.get("/api/recap")
def api_get_recap(
    period_type: str = "year",
    start_date: str | None = None,
    end_date: str | None = None,
    source_ids: str | None = None,
    tone: str = "warm",
) -> dict[str, Any]:
    parsed_ids: list[int] | None = None
    if source_ids is not None:
        if source_ids.strip() == "":
            parsed_ids = []
        else:
            parsed_ids = [int(x) for x in source_ids.split(",") if x.strip().isdigit()]
    data = recap.compute_recap(
        period_type=period_type,
        start_date=start_date,
        end_date=end_date,
        source_ids=parsed_ids,
    )
    all_cached = db.get_recap_ai_cache_all_tones(
        data["period_type"],
        data["start_date"],
        data["end_date"],
        data["active_source_ids"],
    )
    tone_key = (tone or "warm").strip().lower()
    if tone_key not in ("warm", "roast", "chuuni", "magazine"):
        tone_key = "warm"
    data["cached_ai_by_tone"] = all_cached
    data["cached_ai"] = all_cached.get(tone_key)
    return data


@app.post("/api/recap/ai-quote")
def api_recap_ai_quote(body: RecapQuoteReq, async_mode: bool = False) -> dict[str, Any]:
    stats = recap.compute_recap(
        period_type=body.period_type,
        start_date=body.start_date,
        end_date=body.end_date,
        source_ids=body.source_ids,
    )
    tone_key = (body.tone or "warm").strip().lower()
    if tone_key not in ("warm", "roast", "chuuni", "magazine"):
        tone_key = "warm"
    tone_labels = {"warm": "温暖手账", "roast": "毒舌锐评", "chuuni": "中二旁白", "magazine": "编辑部总评"}

    def _run_quote(rep: TaskReporter | None = None) -> dict[str, Any]:
        if rep:
            rep.update(detail=f"正在以「{tone_labels[tone_key]}」风格提炼「{stats.get('label', '阶段')}」金句与总结...")
        res = ai_service.generate_recap_commentary(stats, tone=tone_key)
        cached = db.set_recap_ai_cache(
            period_type=stats["period_type"],
            start_date=stats["start_date"],
            end_date=stats["end_date"],
            source_ids=stats["active_source_ids"],
            ai_quote=res.get("ai_quote") or "",
            ai_summary=res.get("ai_summary") or "",
            model_used=res.get("model") or "",
            tone=tone_key,
            keywords=res.get("keywords") or [],
            persona_title=res.get("persona_title") or "",
            film_lines=res.get("film_lines") or {},
        )
        res["updated_at"] = cached["updated_at"]
        res["summary_text"] = f"「{stats.get('label', '阶段')}」{tone_labels[tone_key]} AI 总结已生成并缓存"
        return res

    if async_mode:
        dkey = f"recap_ai:{stats['period_type']}:{stats['start_date']}:{stats['end_date']}:{tone_key}"
        task = task_manager.submit(
            kind="recap_ai",
            title=f"AI 生成「{stats.get('label', '阶段回顾')}」({tone_labels[tone_key]})",
            fn=_run_quote,
            detail=f"正在调用 AI 以「{tone_labels[tone_key]}」口吻生成金句、关键词与总结...",
            indeterminate=True,
            refresh_hint="recap",
            dedup_key=dkey,
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return _run_quote(None)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/recap/ai-cache/clear")
def api_clear_recap_ai_cache(body: RecapQuoteReq) -> dict[str, Any]:
    all_sources = db.list_screenshot_sources()
    src_where, src_params, active_src_ids, _ = recap._build_source_clause(body.source_ids, all_sources)
    pt, s_str, e_str, _, _ = recap.resolve_period_bounds(
        body.period_type, body.start_date, body.end_date, src_where=src_where, src_params=src_params
    )
    tone_key = (body.tone or "").strip().lower() or None
    db.delete_recap_ai_cache(
        pt,
        s_str,
        e_str,
        active_src_ids,
        tone=tone_key if tone_key in ("warm", "roast", "chuuni", "magazine") else None,
    )
    return {"ok": True}


@app.post("/api/recap/upload-poster")
async def api_recap_upload_poster(
    file: UploadFile = File(...),
    period_type: str = Form("year"),
    start_date: str = Form(""),
    end_date: str = Form(""),
    label: str = Form(""),
    style: str = Form("theme"),
    ai_quote: str = Form(""),
    ai_summary: str = Form(""),
) -> dict[str, Any]:
    """Save a client-rendered multi-style HD PNG poster into exports dir & recaps history."""
    raw = await file.read()
    if not raw or len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="海报图片无效或超过 25MB 上限")

    def _validate_and_normalize_png() -> bytes:
        with Image.open(io.BytesIO(raw)) as im:
            im.verify()
        with Image.open(io.BytesIO(raw)) as im2:
            if (im2.format or "").upper() != "PNG":
                buf_png = io.BytesIO()
                im2.convert("RGBA").save(buf_png, format="PNG")
                return buf_png.getvalue()
        return raw

    try:
        png_bytes = await asyncio.to_thread(_validate_and_normalize_png)
    except Exception:
        raise HTTPException(status_code=400, detail="上传的文件不是有效的 PNG/图片")

    safe_style = "".join(c for c in (style or "theme").lower() if c.isalnum() or c in ("-", "_"))[:24] or "theme"
    safe_pt = "".join(c for c in (period_type or "year").lower() if c.isalnum() or c in ("-", "_"))[:16] or "year"
    style_names = {
        "theme": "主题看板",
        "journal": "二次元手账",
        "receipt": "时光小票",
        "cyber": "赛博街机",
        "magazine": "杂志特刊",
    }
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_dir = db.get_active_exports_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"recap_{safe_pt}_{safe_style}_{ts}.png"
    await asyncio.to_thread(out_path.write_bytes, png_bytes)

    base_lbl = (label or f"{safe_pt} 回顾").strip()[:80]
    style_tag = style_names.get(safe_style, safe_style)
    full_label = base_lbl if style_tag in base_lbl else f"{base_lbl} · {style_tag}"
    saved = db.save_recap(
        period_type=safe_pt,
        start_date=(start_date or "")[:10],
        end_date=(end_date or "")[:10],
        label=full_label,
        ai_quote=(ai_quote or "").strip()[:300],
        ai_summary=(ai_summary or "").strip()[:4000],
        stats={"style": safe_style, "period_type": safe_pt, "start_date": start_date, "end_date": end_date},
        poster_path=str(out_path),
    )
    return {
        "ok": True,
        "recap_id": saved["id"],
        "filename": out_path.name,
        "poster_url": f"/api/media/export/{saved['id']}",
        "file_path": str(out_path),
    }


@app.post("/api/recap/export-poster")
def api_recap_export_poster(body: RecapExportReq) -> dict[str, Any]:
    stats = recap.compute_recap(
        period_type=body.period_type,
        start_date=body.start_date,
        end_date=body.end_date,
        source_ids=body.source_ids,
    )
    quote_txt = body.ai_quote.strip() or stats.get("default_quote", "")
    out_path = poster.render_replay_poster(stats, ai_quote=quote_txt)
    saved = db.save_recap(
        period_type=stats["period_type"],
        start_date=stats["start_date"],
        end_date=stats["end_date"],
        label=stats["label"],
        ai_quote=quote_txt,
        ai_summary=body.ai_summary.strip(),
        stats=stats,
        poster_path=str(out_path),
    )
    return {
        "ok": True,
        "recap_id": saved["id"],
        "filename": out_path.name,
        "poster_url": f"/api/media/export/{saved['id']}",
        "file_path": str(out_path),
    }


@app.get("/api/media/export/{recap_id}")
def api_serve_export_poster(recap_id: int) -> FileResponse:
    """Serve exported Replay Strip PNG whether stored in default or custom exports folder."""
    rec = db.get_recap(recap_id)
    if not rec or not rec.get("poster_path"):
        raise HTTPException(status_code=404, detail="海报记录不存在")
    raw = Path(rec["poster_path"])
    candidates = [raw] if raw.is_absolute() else [db.get_active_exports_dir() / raw, EXPORTS_DIR / raw]
    for p in candidates:
        if p.exists() and p.is_file():
            return FileResponse(p, media_type="image/png")
    raise HTTPException(status_code=404, detail="海报文件不存在或已被移动")


@app.get("/api/recaps")
def api_list_recaps() -> list[dict[str, Any]]:
    return db.list_recaps(limit=30)


@app.delete("/api/recaps/{recap_id}")
def api_delete_recap(recap_id: int) -> dict[str, Any]:
    if not db.delete_recap(recap_id):
        raise HTTPException(status_code=404, detail="未找到该导出海报")
    return {"ok": True}


@app.post("/api/recaps/dedup")
def api_dedup_recaps() -> dict[str, Any]:
    return db.deduplicate_recaps()


@app.get("/api/heatmap")
def api_heatmap(year: int | None = None) -> dict[str, Any]:
    return recap.get_year_heatmap(year=year)


# --- Settings ---

@app.get("/api/settings")
def api_get_settings() -> dict[str, Any]:
    return _sanitize_settings_for_client(db.get_all_settings())


@app.put("/api/settings")
def api_update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise HTTPException(status_code=400, detail="设置参数必须是对象")
    clean_patch = dict(patch)
    for k_int in _INTERNAL_ONLY_SETTING_KEYS:
        clean_patch.pop(k_int, None)
    for k_fn in _FILENAME_ONLY_SETTING_KEYS:
        if k_fn in clean_patch:
            val_fn = str(clean_patch[k_fn] or "").strip()
            if val_fn:
                if (
                    "/" in val_fn
                    or "\\" in val_fn
                    or ".." in val_fn
                    or Path(val_fn).name != val_fn
                    or not _SAFE_COVER_BASENAME_RE.fullmatch(val_fn)
                ):
                    raise HTTPException(status_code=400, detail=f"非法的文件名参数：{k_fn}")
            clean_patch[k_fn] = val_fn
    old_hotkey = db.get_all_settings().get("highlight_hotkey")
    # Validate & auto-create custom folders if specified
    for k in ("custom_screenshots_dir", "custom_exports_dir"):
        if k in clean_patch:
            v = str(clean_patch[k] or "").strip().strip('"')
            if v:
                p = Path(v)
                try:
                    p.mkdir(parents=True, exist_ok=True)
                    clean_patch[k] = str(p.resolve())
                except Exception as exc:
                    raise HTTPException(status_code=400, detail=f"无法创建或访问目录 {v}: {exc}")
            else:
                clean_patch[k] = ""
    updated = db.update_settings(clean_patch)
    if "sync_psn_npsso" in clean_patch and str(clean_patch["sync_psn_npsso"] or "").strip():
        platform_sync.clear_platform_auth_alert("psn")
    if "sync_steam_api_key" in clean_patch and str(clean_patch["sync_steam_api_key"] or "").strip():
        platform_sync.clear_platform_auth_alert("steam_api")
    if "sync_xbox_api_key" in clean_patch and str(clean_patch["sync_xbox_api_key"] or "").strip():
        platform_sync.clear_platform_auth_alert("xbox")
    if "highlight_hotkey" in clean_patch and clean_patch["highlight_hotkey"] != old_hotkey:
        tracker.reload_hotkey()
    return _sanitize_settings_for_client(updated)


@app.post("/api/settings/open-folder")
def api_open_storage_folder(kind: str = "screenshots") -> dict[str, Any]:
    if kind == "exports":
        target = db.get_active_exports_dir()
    elif kind == "data":
        target = SCREENSHOTS_DIR.parent
    else:
        target = db.get_active_screenshots_dir()
    target.mkdir(parents=True, exist_ok=True)
    try:
        os.startfile(str(target))
        return {"ok": True, "path": str(target)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/settings/ai-providers")
def api_ai_providers() -> dict[str, Any]:
    return {"ok": True, "providers": ai_service.get_ai_providers_meta()}


@app.post("/api/settings/ai-models")
def api_ai_models(override: dict[str, Any] | None = None, tier: str = "vision") -> dict[str, Any]:
    norm_tier = tier if tier in ("vision", "writer", "chat") else "vision"
    return ai_service.list_available_models(override, tier=norm_tier)


@app.post("/api/settings/test-ai")
def api_test_ai(override: dict[str, Any] | None = None, tier: str = "vision") -> dict[str, Any]:
    norm_tier = tier if tier in ("vision", "writer", "chat") else "vision"
    return ai_service.test_ai_connection(override, tier=norm_tier)


@app.post("/api/settings/avatar")
async def api_upload_avatar(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    if not raw or len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="头像图片为空或超过 25MB 限制")

    def _save_avatar_sync() -> str:
        COVERS_DIR.mkdir(parents=True, exist_ok=True)
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            s = min(im.width, im.height)
            im = im.crop(((im.width - s) // 2, (im.height - s) // 2, (im.width + s) // 2, (im.height + s) // 2))
            im = im.resize((256, 256), Image.Resampling.LANCZOS)
            fname = f"avatar_{secrets.token_hex(3)}.webp"
            im.save(COVERS_DIR / fname, format="WEBP", quality=90)
        return fname

    try:
        fname = await asyncio.to_thread(_save_avatar_sync)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"头像解析失败: {exc}")
    db.update_settings({"user_avatar": fname})
    return {"ok": True, "user_avatar": fname}


@app.post("/api/settings/theme-bg")
async def api_upload_theme_bg(file: UploadFile = File(...)) -> dict[str, Any]:
    """Upload a custom wallpaper/anime illustration for the UI background."""
    raw = await file.read()
    if not raw or len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="壁纸图片为空或超过 25MB 限制")
    old_bg = str(db.get_all_settings().get("ui_theme_bg_image") or "").strip()

    def _save_bg_sync() -> str:
        COVERS_DIR.mkdir(parents=True, exist_ok=True)
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            im.thumbnail((2560, 1440), Image.Resampling.LANCZOS)
            fname = f"theme_bg_{secrets.token_hex(4)}.webp"
            im.save(COVERS_DIR / fname, format="WEBP", quality=86)
        return fname

    try:
        fname = await asyncio.to_thread(_save_bg_sync)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"壁纸图片解析失败: {exc}")
    db.update_settings({"ui_theme_bg_image": fname})
    if old_bg and old_bg != fname:
        _safe_unlink_cover_file(old_bg, "theme_bg_")
    return {"ok": True, "filename": fname, "url": f"/media/covers/{fname}"}


@app.delete("/api/settings/theme-bg")
def api_clear_theme_bg() -> dict[str, Any]:
    old_bg = str(db.get_all_settings().get("ui_theme_bg_image") or "").strip()
    db.update_settings({"ui_theme_bg_image": ""})
    if old_bg:
        _safe_unlink_cover_file(old_bg, "theme_bg_")
    return {"ok": True}


# --- Guild System: 200 Built-in Titles, AI Exclusive Titles & 75 Software Achievements ---

@app.get("/api/guild/state")
def api_guild_state() -> dict[str, Any]:
    return guild_system.evaluate_guild_state()


@app.post("/api/guild/event")
def api_guild_event(body: GuildEventReq) -> dict[str, Any]:
    return guild_system.record_interaction_event(body.event_key, inc=body.inc)


@app.post("/api/guild/ai-titles")
def api_guild_ai_titles(body: GuildAiTitlesReq | None = None) -> dict[str, Any]:
    try:
        req = body or GuildAiTitlesReq()
        return guild_system.generate_ai_guild_titles(style_hint=req.style_hint)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/guild/custom-title")
def api_guild_add_custom_title(body: GuildCustomTitleReq) -> dict[str, Any]:
    try:
        return guild_system.add_custom_guild_title(body.label)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/guild/custom-title")
def api_guild_delete_title(label: str = Query(...)) -> dict[str, Any]:
    return guild_system.delete_guild_title(label)


# --- Detailed Achievements / Trophies Browser (Steam / PSN / Xbox / GOG Local) ---

@app.get("/api/achievements/overview")
def api_global_achievements_overview() -> dict[str, Any]:
    return achievements_service.get_global_achievements_overview()


@app.post("/api/achievements/batch-sync")
def api_batch_sync_achievements(body: AchBatchSyncReq) -> dict[str, Any]:
    def _run(rep: TaskReporter) -> dict[str, Any]:
        return achievements_service.batch_sync_all_achievements(
            only_missing=body.only_missing,
            scope=body.scope,
            workers=max(1, min(12, int(body.workers or 8))),
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
            warn_cb=rep.warn,
        )

    task = task_manager.submit(
        kind="ach_batch_sync",
        title="全库同步成就与奖杯明细",
        fn=_run,
        detail="正在准备多路并发同步 Steam / PS / Xbox / GOG 成就...",
        indeterminate=False,
        refresh_hint="games",
        dedup_key="ach_batch_sync",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


@app.get("/api/games/{game_id}/achievements")
def api_game_achievements(game_id: int, platform: str = "") -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="游戏不存在")
    items = db.list_game_achievements(game_id=game_id, platform=platform)
    return {"ok": True, "game": g, "achievements": items}


@app.post("/api/games/{game_id}/achievements/sync")
def api_sync_game_achievements(game_id: int) -> dict[str, Any]:
    try:
        return achievements_service.sync_game_achievements(game_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- Game Direct Launcher & Explorer Folder Locator ---

@app.get("/api/games/{game_id}/launch-info")
def api_game_launch_info(game_id: int) -> dict[str, Any]:
    try:
        return game_launcher.resolve_launch_info(game_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/games/{game_id}/launch")
def api_launch_game(game_id: int, auto_track: bool = True, body: LaunchGameReq | None = None) -> dict[str, Any]:
    try:
        pid = (body.profile_id if body else "") or ""
        want_track = (body.auto_track if body is not None else auto_track)
        res = game_launcher.launch_game(game_id, profile_id=pid)
        # Hand exact spawned PID / ROM path / Pegasus root to auto-tracker so shared emulators
        # (e.g. RetroArch with numeric Pegasus ROMs like 192.chd) ALWAYS bind 100% accurately
        # and sync completed playtime back to Pegasus G stats.db!
        try:
            opt = res.get("option") or {}
            if opt.get("kind") in ("emulator", "exe", "custom"):
                tracker.register_launched_game(
                    game_id=game_id,
                    pid=int(res.get("spawned_pid") or 0),
                    exe_name=str(res.get("spawned_exe") or ""),
                    rom_path=str(res.get("rom_path") or ""),
                    edition_id=res.get("edition_id"),
                    pegasus_root=str(res.get("pegasus_root") or ""),
                )
        except Exception:
            pass
        # Only attach manual tracking when launch succeeded AND the game genuinely needs manual
        # attachment (e.g. emulator ROM or EXE without monitored process_names). Platform launchers
        # (WeGame / Riot Client / Steam / Epic / Battle.net / HoYoPlay) & monitored EXEs are picked
        # up automatically by the background tracker when the real game starts — zero empty sessions!
        if want_track and res.get("should_manual_track"):
            try:
                tracker.start_manual_session(game_id)
            except Exception:
                pass
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.put("/api/games/{game_id}/launch-profiles")
def api_save_launch_profiles(game_id: int, body: LaunchProfilesReq) -> dict[str, Any]:
    if not db.get_game(game_id):
        raise HTTPException(status_code=404, detail="游戏不存在")
    db.update_game_launch_prefs(
        game_id,
        launch_profiles=body.launch_profiles,
        default_launch_id=body.default_launch_id,
    )
    return {"ok": True, "info": game_launcher.resolve_launch_info(game_id)}


@app.post("/api/games/{game_id}/open-dir")
def api_open_game_dir(game_id: int, body: OpenDirReq | None = None) -> dict[str, Any]:
    try:
        explicit = (body.path if body else "") or ""
        pid = (body.profile_id if body else "") or ""
        return game_launcher.open_game_directory(game_id, explicit_path=explicit, profile_id=pid)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/system/browse-exe")
def api_browse_exe() -> dict[str, Any]:
    """Open modern Windows 11 Explorer file picker via dedicated in-process STA thread (<15ms)."""
    try:
        from app.win_dialogs import pick_modern_exe

        p = pick_modern_exe(title="选择游戏或平台启动器程序")
        return {"ok": bool(p), "path": str(Path(p)) if p else ""}
    except Exception as exc:
        return {"ok": False, "path": "", "error": str(exc)}


# --- Open-Source Software Version & Auto-Update ---

class CheckUpdateReq(BaseModel):
    force: bool = True
    repo: str = ""
    channel: str = ""


@app.get("/api/system/version")
def api_system_version() -> dict[str, Any]:
    return updater.get_cached_update_status()


@app.get("/api/system/voice-pack")
def api_system_voice_pack(check_remote: bool = False, repo: str = "") -> dict[str, Any]:
    local_sum = rinne_voice_baker.get_static_voice_pack_summary(force=True)
    out: dict[str, Any] = {
        "ok": True,
        **local_sum,
        "remote": None,
        "has_update": False,
        "can_download": False,
        "status_reason": "",
    }
    if check_remote:
        try:
            remote = rinne_voice_baker.find_remote_voice_pack_asset(repo_override=repo)
            cur_ver = updater.get_version_info().get("version", "")
            need, reason = rinne_voice_baker.needs_voice_pack_update(
                remote, local_sum, strict_untracked=False, current_app_version=cur_ver
            )
            out["remote"] = remote
            out["has_update"] = bool(local_sum.get("installed") and need)
            out["can_download"] = bool(remote)
            out["status_reason"] = reason
        except Exception as exc:
            out["remote_error"] = str(exc)
    return out


@app.post("/api/system/check-update")
def api_check_update(body: CheckUpdateReq | None = None) -> dict[str, Any]:
    req = body or CheckUpdateReq()
    return updater.check_for_updates(force=req.force, repo_override=req.repo, channel_override=req.channel)


@app.post("/api/system/apply-update")
def api_apply_update() -> dict[str, Any]:
    def _run(rep: TaskReporter) -> dict[str, Any]:
        return updater.apply_update(
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
        )

    task = task_manager.submit(
        kind="app_update",
        title="软件在线更新（自动备份数据库）",
        fn=_run,
        detail="正在准备检查并下载更新...",
        indeterminate=False,
        refresh_hint="all",
        dedup_key="app_update",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


class RollbackReq(BaseModel):
    target_tag: str
    download_url: str = ""
    repo: str = ""


class RestoreBackupReq(BaseModel):
    filename: str


@app.get("/api/system/releases")
def api_system_releases(repo: str = "", include_prerelease: bool = False) -> dict[str, Any]:
    return updater.list_stable_releases(repo_override=repo, include_prerelease=include_prerelease)


@app.post("/api/system/rollback")
def api_system_rollback(body: RollbackReq) -> dict[str, Any]:
    tag = (body.target_tag or "").strip()
    if not tag:
        raise HTTPException(status_code=400, detail="请选择目标版本")

    def _run(rep: TaskReporter) -> dict[str, Any]:
        return updater.rollback_to_version(
            target_tag=tag,
            download_url=body.download_url,
            repo_override=body.repo,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
        )

    task = task_manager.submit(
        kind="app_rollback",
        title=f"切换 / 回退版本至 {tag}",
        fn=_run,
        detail="正在备份数据库快照并切换版本...",
        indeterminate=False,
        refresh_hint="all",
        dedup_key="app_update",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


@app.get("/api/system/backups")
def api_system_backups() -> dict[str, Any]:
    return {"ok": True, "backups": updater.list_db_backups()}


@app.post("/api/system/restore-backup")
def api_system_restore_backup(body: RestoreBackupReq) -> dict[str, Any]:
    try:
        # restore_database_backup stops active tracker first and manages db.suspended_connection() internally
        res = updater.restore_database_backup(body.filename)
        rinne_persona.invalidate_library_context()
        return res
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"恢复快照失败：{exc}") from exc


@app.post("/api/system/restart")
def api_system_restart(elevate: bool = False) -> dict[str, Any]:
    if elevate:
        try:
            updater.request_elevated_app_restart(delay_seconds=0.45)
        except PermissionError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"管理员提权重启失败：{exc}") from exc
        return {"ok": True, "elevated": True, "message": "管理员授权成功，正在切换至管理员权限后台服务，请稍候..."}
    updater.request_app_restart(delay_seconds=0.55)
    return {"ok": True, "elevated": False, "message": "正在重启后台服务，请稍候..."}


# --- Game MOD Manager & Safe Importer ---

@app.get("/api/games/{game_id}/mods")
def api_list_game_mods(game_id: int, scan: bool = True) -> dict[str, Any]:
    try:
        if scan:
            return mod_manager.scan_game_mods(game_id)
        return {"ok": True, "mods": db.list_game_mods(game_id), "mod_dirs": [], "install_dir": "", "workshop_dir": ""}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/games/{game_id}/mods/import")
async def api_import_game_mod(
    game_id: int,
    file: UploadFile = File(...),
    target_dir: str = Form(""),
    mod_name: str = Form(""),
) -> dict[str, Any]:
    try:
        chunks: list[bytes] = []
        total_b = 0
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            total_b += len(chunk)
            if total_b > _MAX_MOD_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail="MOD 文件体积超过 256MB 上限")
            chunks.append(chunk)
        raw = b"".join(chunks)
        return await asyncio.to_thread(
            mod_manager.import_mod_file,
            game_id=game_id,
            filename=file.filename or "mod.zip",
            raw_bytes=raw,
            target_dir=target_dir,
            mod_name=mod_name,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.put("/api/mods/{mod_id}/toggle")
def api_toggle_mod(mod_id: int, body: ModToggleReq) -> dict[str, Any]:
    try:
        return mod_manager.toggle_mod(mod_id, enabled=body.enabled)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/mods/{mod_id}")
def api_delete_mod(mod_id: int, delete_files: bool = False) -> dict[str, Any]:
    try:
        return mod_manager.remove_mod(mod_id, delete_files=delete_files)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- Steam-Style Dynamic Collections & AI Auto-Tagging ---

@app.get("/api/collections")
def api_list_collections() -> list[dict[str, Any]]:
    return db.list_collections()


# --- Game Reputation: multi-source ratings, composite score & rarity ---

def _rating_payload(game_id: int) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="游戏不存在")
    rs = db.list_game_ratings(game_id)
    comp = ratings.compute_composite(rs, ai_adjust=float(g.get("gc_ai_adjust") or 0))
    return {
        "ok": True,
        "game_id": game_id,
        "ratings": rs,
        "composite": comp,
        "note": g.get("gc_score_note") or "",
        "en_name": g.get("en_name") or "",
        "rating_updated_at": g.get("rating_updated_at") or "",
        "sources": {k: {"label": v["label"], "weight": v["w"]} for k, v in ratings.SOURCE_META.items()},
    }


@app.get("/api/games/{game_id}/ratings")
def api_game_ratings(game_id: int) -> dict[str, Any]:
    return _rating_payload(game_id)


@app.post("/api/games/{game_id}/ratings/refresh")
def api_refresh_game_ratings(game_id: int, use_ai: bool = True) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="游戏不存在")

    def _run(rep: TaskReporter) -> dict[str, Any]:
        rep.update(progress=10, detail="正在拉取 Metacritic / OpenCritic / IGN / GameSpot / Fami通 / Edge / 商店与社区评分...")
        r = ratings.refresh_game_ratings(
            game_id,
            use_ai=use_ai,
            cancel_event=rep.cancel_event,
            progress_cb=lambda pct, msg: rep.update(progress=pct, detail=msg),
        )
        comp = r.get("composite") or {}
        got = "、".join(ratings.SOURCE_META[k]["label"] for k in r.get("fetched") or [] if k in ratings.SOURCE_META)
        if comp.get("score") is None:
            return {"ok": True, "summary_text": "未找到可用评分，可手动录入"}
        return {"ok": True, "summary_text": f"综合 {ratings._round_half_up(comp['score'])} 分 · {comp.get('rarity') or '未定级'}" + (f"（{got}）" if got else "")}

    task = task_manager.submit(
        kind="ratings_one",
        title=f"更新评分《{str(g.get('name') or '')[:20]}》",
        fn=_run,
        detail="排队中...",
        indeterminate=True,
        refresh_hint="games",
        dedup_key=f"ratings_one_{game_id}",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


@app.put("/api/games/{game_id}/ratings/{source}")
def api_set_manual_rating(game_id: int, source: str, body: RatingManualReq) -> dict[str, Any]:
    if not db.get_game(game_id):
        raise HTTPException(status_code=404, detail="游戏不存在")
    if source not in ratings.SOURCE_META or source == "ai_web":
        raise HTTPException(status_code=400, detail="不支持的评分来源")
    v, cnt = float(body.value), max(0, int(body.count or 0))
    if source == "steam":
        if not 0 <= v <= 100:
            raise HTTPException(status_code=400, detail="Steam 好评率范围 0-100")
        s100 = ratings.steamdb_rating(int(round(v * cnt / 100)), cnt) if cnt > 0 else v
        raw, label = f"{v:g}%", ratings.steam_review_label(v, cnt) if cnt else "手动录入"
    elif source == "famitsu":
        if not 0 < v <= 40:
            raise HTTPException(status_code=400, detail="Fami通评分范围 0-40")
        s100 = round(v / 40.0 * 100.0, 1)
        raw = f"{v:g}/40"
        label = ratings.famitsu_tier_label(v) or "手动录入"
    elif source in ("ign", "gamespot", "edge"):
        if not 0 < v <= 10:
            raise HTTPException(status_code=400, detail="权威媒体评分范围 0-10")
        s100, raw, label = round(v * 10.0, 1), f"{v:g}/10", "手动录入"
    elif source in ("ps_store", "xbox_store", "nintendo", "backloggd", "launchbox"):
        if not 0 < v <= 5:
            raise HTTPException(status_code=400, detail="星级范围 0-5")
        star_txt = f"★{v:.2f}" if abs(v * 10 - round(v * 10)) > 1e-6 else f"★{v:.1f}"
        s100, raw, label = round(v * 20, 1), star_txt, f"{cnt:,} 人评分" if cnt else "手动录入"
    elif source in ("bangumi", "mc_user"):
        if not 0 < v <= 10:
            raise HTTPException(status_code=400, detail="评分范围 0-10")
        s100, raw, label = round(v * 10, 1), f"{v:.1f}", f"{cnt:,} 人评分" if cnt else "手动录入"
    else:
        if not 0 < v <= 100:
            raise HTTPException(status_code=400, detail="评分范围 0-100")
        s100, raw, label = v, f"{v:g}", "手动录入"
    db.upsert_game_rating(game_id, {"source": source, "score100": s100, "raw": raw, "count": cnt, "label": label, "url": body.url}, manual=True)
    ratings.recompute_game(game_id)
    return _rating_payload(game_id)


@app.delete("/api/games/{game_id}/ratings/{source}")
def api_delete_rating(game_id: int, source: str) -> dict[str, Any]:
    if not db.get_game(game_id):
        raise HTTPException(status_code=404, detail="游戏不存在")
    db.delete_game_rating(game_id, source)
    ratings.recompute_game(game_id)
    return _rating_payload(game_id)


@app.post("/api/ratings/recompute-all")
def api_recompute_all_ratings() -> dict[str, Any]:
    return ratings.recompute_all_games()


@app.post("/api/ratings/batch-refresh")
def api_batch_refresh_ratings(body: RatingBatchReq) -> dict[str, Any]:
    def _run(rep: TaskReporter) -> dict[str, Any]:
        return ratings.batch_refresh(
            game_ids=body.game_ids,
            stale_days=max(0, int(body.stale_days)),
            use_ai=body.use_ai,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
            workers=max(1, min(16, int(body.workers or 10))),
            batch_web_search=body.batch_web_search,
        )

    task = task_manager.submit(
        kind="ratings_batch",
        title="批量刷新游戏评分与稀有度",
        fn=_run,
        detail="正在多路并发汇总 Steam / Metacritic / 商店 / 社区评分...",
        indeterminate=False,
        refresh_hint="games",
        dedup_key="ratings_batch",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


@app.post("/api/collections")
def api_create_collection(body: CollectionCreateReq) -> dict[str, Any]:
    try:
        return db.create_collection(
            name=body.name,
            icon=body.icon,
            color=body.color,
            kind=body.kind,
            rules=body.rules,
            game_ids=body.game_ids,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.put("/api/collections/{col_id}")
def api_update_collection(col_id: int, body: CollectionUpdateReq) -> dict[str, Any]:
    updated = db.update_collection(col_id, body.model_dump(exclude_unset=True))
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该分类")
    return updated


@app.delete("/api/collections/{col_id}")
def api_delete_collection(col_id: int) -> dict[str, Any]:
    if not db.delete_collection(col_id):
        raise HTTPException(status_code=404, detail="未找到该分类")
    return {"ok": True}


@app.post("/api/games/ai-tag")
def api_ai_tag_games(body: AiTagBatchReq, async_mode: bool = True) -> dict[str, Any]:
    def _run(rep: TaskReporter | None = None) -> dict[str, Any]:
        return ai_service.batch_tag_games(
            game_ids=body.game_ids,
            only_untagged=body.only_untagged,
            max_games=body.max_games,
            progress_cb=(lambda p, d: rep.update(progress=p, detail=d)) if rep else None,
            cancel_event=rep.cancel_event if rep else None,
            workers=max(1, min(12, int(body.workers or 6))),
        )

    if async_mode:
        task = task_manager.submit(
            kind="ai_tag",
            title="AI 批量识别游戏标签与动态分类",
            fn=_run,
            detail="正在启动多路并发 AI 分类...",
            indeterminate=False,
            refresh_hint="games",
            dedup_key="ai_tag_batch",
        )
        return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}
    try:
        return _run(None)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# --- Static Media & Frontend ---


@app.post("/api/games/{game_id}/description/ai")
def api_gen_single_description(game_id: int) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise HTTPException(status_code=404, detail="未找到该游戏")
    try:
        res = ai_service.batch_generate_game_descriptions(game_ids=[game_id], only_missing=False, workers=1)
        fresh = db.get_game(game_id)
        return {
            "ok": True,
            "described": res.get("described", 0),
            "description": (fresh or {}).get("description", ""),
            "official_intro": (fresh or {}).get("official_intro", ""),
            "official_intro_source": (fresh or {}).get("official_intro_source", ""),
            "game": fresh,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/smart-organize")
def api_smart_organize(body: SmartOrganizeReq) -> dict[str, Any]:
    """One-click library organizer: platform data / AI ratings -> AI tags -> AI search index -> AI descriptions -> Auto launch paths."""
    if not (body.platform_data or body.ai_ratings or body.ai_tags or body.ai_aliases or body.ai_descriptions or body.auto_launch):
        raise HTTPException(status_code=400, detail="请至少勾选一项")
    pending = body.scope != "all"

    def _run(rep: TaskReporter) -> dict[str, Any]:
        parts: list[str] = []
        run_ratings = bool(body.platform_data or body.ai_ratings)
        weights = [
            ("platform", 35 if run_ratings else 0),
            ("tags", 20 if body.ai_tags else 0),
            ("aliases", 15 if body.ai_aliases else 0),
            ("descriptions", 18 if body.ai_descriptions else 0),
            ("launch", 12 if body.auto_launch else 0),
        ]
        total_w = max(1, sum(w for _, w in weights))
        cursor = 0.0
        w_rt = max(1, min(16, int(body.workers or 8)))
        w_ai = max(1, min(12, int(body.workers or 8)))

        def _slice_cb(span: float, prefix: str = ""):
            base = cursor
            def _cb(p: int, d: str) -> None:
                pct = min(99, int(base + (max(0, min(100, int(p))) / 100.0) * span))
                rep.update(progress=pct, detail=f"{prefix}{d}" if prefix else d)
            return _cb

        if run_ratings:
            span = (35.0 / total_w) * 100.0
            only_ai_rt = bool(body.ai_ratings and not body.platform_data)
            r = ratings.batch_refresh(
                stale_days=30 if pending else 0,
                use_ai=bool(body.ai_ratings),
                progress_cb=_slice_cb(span, "AI 补全评分 " if only_ai_rt else "平台数据 "),
                cancel_event=rep.cancel_event,
                workers=w_rt,
                include_untagged=bool(body.platform_data),
                ai_only=only_ai_rt,
                batch_web_search=body.batch_web_search,
            )
            cursor += span
            rt_lbl = "AI 评分补全" if only_ai_rt else "评分/标签"
            rt_upd = int(r.get("updated", 0) or 0)
            rt_chk = int(r.get("checked", rt_upd) or rt_upd)
            rt_tot = int(r.get("total", 0) or 0)
            if rt_chk > rt_upd:
                parts.append(f"{rt_lbl} 新补 {rt_upd} · 核对 {rt_chk}/{rt_tot}")
            else:
                parts.append(f"{rt_lbl} {rt_upd}/{rt_tot}")
        if body.ai_tags:
            span = (20.0 / total_w) * 100.0
            r2 = ai_service.batch_tag_games(
                only_untagged=pending,
                max_games=0,
                progress_cb=_slice_cb(span),
                cancel_event=rep.cancel_event,
                workers=w_ai,
            )
            cursor += span
            parts.append(f"AI 分类 {r2.get('tagged', 0)} 款")
        if body.ai_aliases:
            span = (15.0 / total_w) * 100.0
            r3 = ai_service.batch_build_search_aliases(
                only_missing=pending,
                progress_cb=_slice_cb(span),
                cancel_event=rep.cancel_event,
                workers=w_ai,
            )
            cursor += span
            parts.append(f"搜索索引 {r3.get('indexed', 0)} 款")
        if body.ai_descriptions:
            rep.set_retry_kind("descriptions")
            span = (18.0 / total_w) * 100.0
            r_desc = ai_service.batch_generate_game_descriptions(
                only_missing=pending,
                progress_cb=_slice_cb(span),
                cancel_event=rep.cancel_event,
                workers=w_ai,
                warn_cb=rep.warn,
            )
            cursor += span
            parts.append(f"游戏简介 {r_desc.get('described', 0)} 款")
        if body.auto_launch:
            span = (12.0 / total_w) * 100.0
            r4 = game_launcher.batch_auto_configure_launch_paths(
                only_missing=pending,
                use_ai=True,
                workers=min(8, w_ai),
                progress_cb=_slice_cb(span),
                cancel_event=rep.cancel_event,
            )
            cursor += span
            parts.append(f"启动路径就绪 {r4.get('total_ready', 0)} 款")
        rep.update(progress=100, detail="智能整理完成")
        return {"ok": True, "summary_text": "智能整理完成：" + "，".join(parts)}

    task = task_manager.submit(
        kind="smart_organize",
        title="智能整理游戏库",
        fn=_run,
        detail="排队中...",
        indeterminate=False,
        refresh_hint="games",
        dedup_key="smart_organize",
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


@app.get("/api/arcade/music/search")
def api_arcade_music_search(q: str = Query(..., min_length=1, max_length=100), limit: int = 12) -> dict[str, Any]:
    items = music_rhythm.search_songs(q, limit=max(1, min(20, int(limit or 12))))
    return {"ok": True, "query": q, "count": len(items), "items": items}


@app.get("/api/arcade/music/audio")
def api_arcade_music_audio(url: str = Query(..., min_length=10)) -> Response:
    try:
        data, content_type = music_rhythm.fetch_audio_preview_bytes(url)
        return Response(
            content=data,
            media_type=content_type,
            headers={
                "Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "sandbox",
            },
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_scrub_secrets(str(exc)))


@app.get("/api/arcade/music/midi-search")
def api_arcade_midi_search(q: str = Query(..., min_length=1, max_length=100), limit: int = 16) -> dict[str, Any]:
    items = music_rhythm.search_midi_scores(q, limit=max(1, min(30, int(limit or 16))))
    return {"ok": True, "query": q, "count": len(items), "items": items}


@app.get("/api/arcade/music/midi-file")
def api_arcade_midi_file(url: str = Query(..., min_length=10)) -> Response:
    try:
        data = music_rhythm.fetch_midi_bytes(url)
        return Response(
            content=data,
            media_type="audio/midi",
            headers={
                "Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "sandbox",
            },
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=_scrub_secrets(str(exc)))


class SaveArcadeTrackRequest(BaseModel):
    title: str
    artist: str = ""
    kind: str = "midi"
    is_instrumental: bool = True
    lead_instrument: str = "auto"
    bpm: int = 120
    musical_key: str = ""
    duration: float = 60.0
    producer_style: str = "mitchie_m"
    voice_id: str = ""
    notes_count: int = 0
    score: dict[str, Any] = Field(default_factory=dict)


class PatchArcadeTrackRequest(BaseModel):
    title: str | None = None
    artist: str | None = None
    kind: str | None = None
    is_instrumental: bool | None = None
    lead_instrument: str | None = None
    bpm: int | None = None
    musical_key: str | None = None
    duration: float | None = None
    producer_style: str | None = None
    voice_id: str | None = None
    notes_count: int | None = None
    score: dict[str, Any] | None = None
    favorite: bool | None = None
    is_favorite: bool | None = None
    play_inc: int | None = None
    best_score: int | None = None


@app.get("/api/arcade/music/library")
def api_arcade_music_library() -> dict[str, Any]:
    items = db.list_arcade_tracks(include_score=False)
    return {"ok": True, "count": len(items), "items": items}


@app.get("/api/arcade/music/library/{track_id}")
def api_arcade_music_track_get(track_id: int) -> dict[str, Any]:
    tr = db.get_arcade_track(track_id)
    if not tr:
        raise HTTPException(status_code=404, detail="曲目不存在")
    return {"ok": True, "track": tr}


@app.post("/api/arcade/music/library")
def api_arcade_music_track_save(body: SaveArcadeTrackRequest) -> dict[str, Any]:
    try:
        tr = db.save_arcade_track(body.model_dump())
    except ValueError as exc:
        msg = str(exc)
        raise HTTPException(status_code=413 if "过大" in msg else 400, detail=msg)
    return {"ok": True, "track": tr}


@app.patch("/api/arcade/music/library/{track_id}")
def api_arcade_music_track_patch(track_id: int, patch: PatchArcadeTrackRequest) -> dict[str, Any]:
    try:
        tr = db.update_arcade_track(track_id, patch.model_dump(exclude_unset=True))
    except ValueError as exc:
        msg = str(exc)
        raise HTTPException(status_code=413 if "过大" in msg else 400, detail=msg)
    if not tr:
        raise HTTPException(status_code=404, detail="曲目不存在")
    return {"ok": True, "track": tr}


@app.delete("/api/arcade/music/library/{track_id}")
def api_arcade_music_track_delete(track_id: int) -> dict[str, Any]:
    ok = db.delete_arcade_track(track_id)
    if not ok:
        raise HTTPException(status_code=404, detail="曲目不存在")
    return {"ok": True}


class AiComposeRequest(BaseModel):
    prompt: str = ""
    style_hint: str = ""


@app.post("/api/arcade/music/ai-compose")
def api_arcade_music_ai_compose(body: AiComposeRequest) -> dict[str, Any]:
    brief = (body.prompt or "").strip().replace("\n", " ")
    if len(brief) > 16:
        brief = brief[:16] + "…"
    task_title = f"AI 灵感作曲「{brief}」" if brief else "AI 灵感作曲"

    def _run(rep: Any) -> dict[str, Any]:
        rep.update(progress=5, detail="正在准备灵感词与作曲模型...")
        try:
            res = ai_service.ai_compose_rhythm_track(
                prompt=body.prompt,
                style_hint=body.style_hint,
                progress_cb=lambda p, d: rep.update(progress=p, detail=d),
                cancel_event=rep.cancel_event,
            )
        except Exception as exc:
            if exc.__class__.__name__ == "TaskCancelledError":
                raise
            raise RuntimeError(_scrub_secrets(str(exc))) from exc
        rep.check_cancelled()
        score = res.get("score") if isinstance(res, dict) else None
        if not isinstance(score, dict) or not (score.get("lead_events") or []):
            raise RuntimeError("AI 未生成可用乐谱，请重试一次")

        rep.update(progress=95, detail="正在存入「我的曲库」...")
        raw_title = str(score.get("title") or "AI 原创曲").strip()
        bpm = int(score.get("bpm") or 120)
        key_str = str(score.get("key") or "C").strip()
        display_title = f"{raw_title} ({bpm} BPM · {key_str})"
        saved_track = db.save_arcade_track(
            {
                "title": display_title,
                "artist": str(score.get("artist") or "AI 灵感作曲"),
                "kind": "ai_arrange",
                "is_instrumental": True,
                "lead_instrument": str(score.get("lead_instrument") or "piano"),
                "bpm": bpm,
                "musical_key": key_str,
                "duration": float(score.get("duration") or 45.0),
                "producer_style": str(score.get("producer_style") or "mitchie_m"),
                "voice_id": "",
                "notes_count": len(score.get("lead_events") or []),
                "score": score,
            }
        )
        rep.update(progress=100, detail=f"《{raw_title}》已存入「我的曲库」")
        return {
            "ok": True,
            "track_id": saved_track["id"],
            "title": saved_track.get("title") or display_title,
            "raw_title": raw_title,
            "bpm": bpm,
            "key": key_str,
            "model": str(res.get("model") or ""),
        }

    task = task_manager.submit(
        kind="arcade_ai_compose",
        title=task_title,
        fn=_run,
        detail="排队中...",
        indeterminate=False,
        refresh_hint="arcade_music",
        dedup_key="arcade_ai_compose",
        stall_threshold=55,
    )
    return {"ok": True, "async": True, "deduplicated": bool(task.get("deduplicated")), "task": task}


# --- Hidden 3D Companion: Built-In Original Cel-Shaded Model + Local BYO-VRM / GLB Slot ---
_ALLOWED_3D_EXTS = {".vrm", ".glb"}
_MAX_3D_MODEL_BYTES = 85 * 1024 * 1024
_MAX_VOICE_PACK_ZIP_BYTES = 350 * 1024 * 1024
_MAX_VOICE_CHAT_AUDIO_BYTES = 8 * 1024 * 1024
_SECRET_QUERY_RE = re.compile(r"(?i)(key=)[^&\s\"']+")
_SECRET_BEARER_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"']+")
_SECRET_GOOG_HDR_RE = re.compile(r"(?i)(x-goog-api-key[\"'=:\s]+)[^\s\"',}]+")


def _scrub_secrets(text: str) -> str:
    s = _SECRET_QUERY_RE.sub(r"\1***", str(text or ""))
    s = _SECRET_BEARER_RE.sub(r"\1***", s)
    return _SECRET_GOOG_HDR_RE.sub(r"\1***", s)


def _safe_model_filename(raw: str) -> str:
    base = Path(str(raw or "")).name
    p = Path(base)
    ext = p.suffix.lower()
    stem = p.stem if ext else base
    cleaned_stem = "".join(ch if (ch.isalnum() or ch in "._- ()") else "_" for ch in stem).strip(" .")
    cleaned_ext = "".join(ch for ch in ext if ch.isalnum() or ch == ".")[:12]
    if not cleaned_stem:
        cleaned_stem = "avatar"
    return f"{cleaned_stem[:115]}{cleaned_ext}"


def _resolve_existing_3d_model(raw: str) -> Path | None:
    val = str(raw or "").strip()
    if not val or Path(val).name != val or val in (".", "..") or "/" in val or "\\" in val:
        return None
    models_root = MODELS_DIR.resolve()
    p = (MODELS_DIR / val).resolve()
    if not p.is_relative_to(models_root):
        return None
    try:
        if not p.is_file() or p.suffix.lower() not in _ALLOWED_3D_EXTS:
            return None
    except OSError:
        return None
    return p


@app.get("/api/mascot/models")
def api_list_3d_models() -> dict[str, Any]:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    entries: list[tuple[float, int, Path]] = []
    try:
        for p in MODELS_DIR.iterdir():
            try:
                if p.is_file() and p.suffix.lower() in _ALLOWED_3D_EXTS:
                    st = p.stat()
                    entries.append((st.st_mtime, st.st_size, p))
            except OSError:
                continue
    except OSError:
        pass
    entries.sort(key=lambda x: x[0], reverse=True)
    items: list[dict[str, Any]] = [
        {
            "filename": p.name,
            "ext": p.suffix.lower(),
            "size_mb": round(sz / (1024 * 1024), 2),
            "url": f"/media/models/{quote(p.name)}",
        }
        for _, sz, p in entries
    ]
    s = db.get_all_settings()
    active = str(s.get("secret_3d_model") or "builtin")
    if active != "builtin" and not any(it["filename"] == active for it in items):
        active = "builtin"
    return {
        "ok": True,
        "active_model": active,
        "builtin_name": "凛音 · 雪窗",
        "models": items,
    }


class RinneSettingsReq(BaseModel):
    enabled: bool | None = None
    voice_enabled: bool | None = None
    voice_lang: str | None = None
    voice_preset: str | None = None
    ai_mode: bool | None = None
    use_voicevox: bool | None = None
    idle_bake_enabled: bool | None = None
    voice_mode: str | None = None
    chat_web_search: bool | None = None


class RinneTtsReq(BaseModel):
    text: str = ""
    lang: str = "zh"
    mood: str = "smirk"
    preset: str = ""
    line_id: int | str | None = None
    audition: bool = False
    realtime_chat: bool = False


class RinneChatReq(BaseModel):
    message: str = ""
    history: list[dict[str, str]] = Field(default_factory=list)
    lang: str = "zh"
    web_search: bool | None = None
    detail_mode: str = "auto"


class RinneBakeStaticReq(BaseModel):
    langs: list[str] = Field(default_factory=lambda: ["zh", "ja"])


class RinneBakeDynamicReq(BaseModel):
    langs: list[str] = Field(default_factory=lambda: ["zh", "ja"])
    max_new: int = 18


class RinneSelectModelReq(BaseModel):
    tier: str = "auto"


class RinneDownloadModelReq(BaseModel):
    tier: str = ""


@app.get("/api/rinne/state")
def api_rinne_state() -> dict[str, Any]:
    s = db.get_all_settings()
    vis_cfg = ai_service._resolve_provider(s, tier="vision")
    has_ai = (not vis_cfg.get("requires_key", True)) or bool(vis_cfg.get("api_key"))
    has_gem = vis_cfg.get("protocol") == "gemini" and bool(vis_cfg.get("api_key"))
    chat_cfg = ai_service._resolve_provider(s, tier="chat")
    has_chat_ai = (not chat_cfg.get("requires_key", True)) or bool(chat_cfg.get("api_key"))
    lines = rinne_persona.get_all_lines()
    saved_ach = s.get("gc_unlocked_achievements") or {}
    unlocked = bool(s.get("rinne_unlocked", False)) or (isinstance(saved_ach, dict) and bool(saved_ach.get("ach_rinne_window")))
    return {
        "ok": True,
        "unlocked": unlocked,
        "enabled": bool(s.get("rinne_enabled", True)),
        "voice_enabled": bool(s.get("rinne_voice_enabled", True)),
        "voice_lang": "ja" if str(s.get("rinne_voice_lang") or "zh").strip().lower() == "ja" else "zh",
        "voice_preset": str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET),
        "voice_mode": rinne_voice_baker.get_voice_mode(s),
        "ai_mode": bool(s.get("rinne_ai_mode", False)),
        "use_voicevox": bool(s.get("rinne_use_voicevox", False)),
        "has_ai_key": has_ai or has_chat_ai,
        "has_chat_ai_key": has_chat_ai,
        "chat_model": chat_cfg.get("model") or "",
        "chat_provider": chat_cfg.get("provider") or "",
        "chat_custom": bool((s.get("ai_chat_model") or "").strip() or (s.get("ai_chat_provider_type") or "").strip()),
        "chat_web_search": bool(s.get("ai_web_search_enabled", True)) and bool(s.get("ai_chat_web_search", True)),
        "has_gemini_tts": has_gem,
        "line_count": len(lines),
        "context": rinne_persona.get_library_context(),
    }


@app.get("/api/rinne/voices")
def api_rinne_voices() -> dict[str, Any]:
    return rinne_voice.list_voice_presets()


@app.get("/api/rinne/lines")
def api_rinne_lines() -> dict[str, Any]:
    lines = rinne_persona.get_all_lines()
    return {"ok": True, "total": len(lines), "lines": lines}


@app.post("/api/rinne/settings")
def api_rinne_settings(body: RinneSettingsReq) -> dict[str, Any]:
    patch: dict[str, Any] = {}
    if body.enabled is not None:
        patch["rinne_enabled"] = bool(body.enabled)
    if body.voice_enabled is not None:
        patch["rinne_voice_enabled"] = bool(body.voice_enabled)
    if body.voice_lang is not None:
        patch["rinne_voice_lang"] = "ja" if str(body.voice_lang).strip().lower() == "ja" else "zh"
    if body.voice_preset is not None and str(body.voice_preset).strip():
        vp = str(body.voice_preset).strip()
        if vp not in rinne_voice._PRESET_MAP:
            raise HTTPException(status_code=400, detail=f"不支持的语音音色预设：{vp}")
        patch["rinne_voice_preset"] = vp
    if body.ai_mode is not None:
        patch["rinne_ai_mode"] = bool(body.ai_mode)
    if body.use_voicevox is not None:
        patch["rinne_use_voicevox"] = bool(body.use_voicevox)
    if body.idle_bake_enabled is not None:
        patch["rinne_idle_bake_enabled"] = bool(body.idle_bake_enabled)
    if body.voice_mode is not None:
        vm = str(body.voice_mode).strip().lower()
        patch["rinne_voice_mode"] = "realtime" if vm == "realtime" else "async_only"
    if body.chat_web_search is not None:
        patch["ai_chat_web_search"] = bool(body.chat_web_search)
    if patch:
        db.update_settings(patch)
    s = db.get_all_settings()
    eff_mode = rinne_voice_baker.get_voice_mode(s)
    voice_on = bool(s.get("rinne_voice_enabled", True))
    rinne_on = s.get("rinne_enabled", True) is not False
    is_locked_preset = str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET) == rinne_voice.DEFAULT_VOICE_PRESET
    if patch.get("rinne_voice_mode") == "realtime" and voice_on and rinne_on and is_locked_preset:
        rinne_voice_baker.warmup_worker_async()
    elif (
        patch.get("rinne_voice_enabled") is False
        or patch.get("rinne_enabled") is False
        or patch.get("rinne_voice_mode") == "async_only"
    ):
        def _unload_resources(unload_asr: bool) -> None:
            rinne_voice_baker.unload_worker_vram()
            if unload_asr:
                rinne_asr.unload_offline_asr()

        threading.Thread(
            target=_unload_resources,
            args=(patch.get("rinne_enabled") is False,),
            daemon=True,
        ).start()
    saved_ach = s.get("gc_unlocked_achievements") or {}
    unlocked = bool(s.get("rinne_unlocked", False)) or (isinstance(saved_ach, dict) and bool(saved_ach.get("ach_rinne_window")))
    return {
        "ok": True,
        "unlocked": unlocked,
        "enabled": bool(s.get("rinne_enabled", True)),
        "voice_enabled": bool(s.get("rinne_voice_enabled", True)),
        "voice_lang": "ja" if str(s.get("rinne_voice_lang") or "zh").strip().lower() == "ja" else "zh",
        "voice_preset": str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET),
        "voice_mode": eff_mode,
        "ai_mode": bool(s.get("rinne_ai_mode", False)),
        "use_voicevox": bool(s.get("rinne_use_voicevox", False)),
        "idle_bake_enabled": bool(s.get("rinne_idle_bake_enabled", True)),
        "chat_web_search": bool(s.get("ai_web_search_enabled", True)) and bool(s.get("ai_chat_web_search", True)),
    }


@app.post("/api/rinne/unlock")
def api_rinne_unlock() -> dict[str, Any]:
    """Persist Rinne Snow-Window unlock and officially grant the hidden UR achievement `ach_rinne_window`."""
    s = db.get_all_settings()
    saved_ach = s.get("gc_unlocked_achievements") or {}
    was_unlocked = bool(s.get("rinne_unlocked", False)) or (isinstance(saved_ach, dict) and bool(saved_ach.get("ach_rinne_window")))
    db.update_settings({"rinne_unlocked": True, "rinne_enabled": True})
    inter = s.get("gc_interaction_stats") or {}
    already_counted = isinstance(inter, dict) and int(inter.get("rinne_unlocked") or 0) >= 1
    if (not was_unlocked) or (not already_counted):
        guild_state = guild_system.record_interaction_event("rinne_unlocked", 1)
    else:
        guild_state = guild_system.evaluate_guild_state()
    return {
        "ok": True,
        "first_unlock": not was_unlocked,
        "unlocked": True,
        "enabled": True,
        "guild": guild_state,
    }


@app.post("/api/rinne/ai-lines")
async def api_rinne_ai_lines() -> dict[str, Any]:
    """Low-frequency grounded ephemeral lines. Silently returns [] on any failure so UI is never disturbed."""
    try:
        lines = await asyncio.to_thread(rinne_persona.fetch_ephemeral_ai_lines, 6)
        if lines:
            def _maybe_enqueue() -> None:
                s = db.get_all_settings()
                if s.get("rinne_enabled", True) is not False and bool(s.get("rinne_voice_enabled", True)):
                    rinne_voice_baker.baker.enqueue_ai_lines(lines)
            await asyncio.to_thread(_maybe_enqueue)
    except Exception:
        lines = []
    return {"ok": True, "lines": lines}


@app.post("/api/rinne/chat")
async def api_rinne_chat(body: RinneChatReq) -> dict[str, Any]:
    """Multi-turn interactive AI chat with Rinne grounded in the user's real game library."""
    msg = (body.message or "").strip()
    if not msg:
        raise HTTPException(status_code=400, detail="请输入想对凛音说的话")

    def _prepare_chat_voice() -> bool:
        s = db.get_all_settings()
        hw = rinne_voice_baker.detect_hardware_tier()
        can_rt = bool(hw.get("ready") and hw.get("model_downloaded"))
        rinne_on = s.get("rinne_enabled", True) is not False
        is_locked_preset = str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET) == rinne_voice.DEFAULT_VOICE_PRESET
        # Quietly pre-warm GPU ONLY if Rinne + voice + locked preset + realtime mode are all active!
        if (
            can_rt
            and rinne_on
            and bool(s.get("rinne_voice_enabled", True))
            and is_locked_preset
            and rinne_voice_baker.get_voice_mode(s) == "realtime"
        ):
            rinne_voice_baker.warmup_worker_async()
        return can_rt

    can_rt = await asyncio.to_thread(_prepare_chat_voice)
    try:
        reply = await asyncio.to_thread(
            rinne_persona.chat_with_rinne,
            msg,
            body.history,
            body.lang,
            body.web_search,
            body.detail_mode,
            False,
        )
        return {
            "ok": True,
            "reply": reply,
            "can_realtime_voice": can_rt,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_scrub_secrets(str(exc)))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"凛音暂时没听清：{_scrub_secrets(str(exc))}")


@app.get("/api/rinne/voice-chat/status")
async def api_rinne_voice_chat_status() -> dict[str, Any]:
    """Return Scheme C multi-route voice conversation capabilities and active ASR route."""
    return await asyncio.to_thread(rinne_asr.get_voice_chat_status)


@app.post("/api/rinne/voice-chat/install-asr")
def api_rinne_voice_chat_install_asr() -> dict[str, Any]:
    """Install optional CPU-only SenseVoiceSmall int8 ONNX offline ASR (~230 MB, 0 VRAM) in background."""
    def _run(rep: TaskReporter) -> dict[str, Any]:
        return rinne_asr.install_offline_asr(
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
        )

    task = task_manager.submit(
        kind="rinne_asr_install",
        title="安装离线语音识别 (SenseVoice)",
        fn=_run,
        detail="正在安装纯 CPU 离线语音识别引擎与 SenseVoiceSmall 模型（约 230 MB，不占显存）...",
        indeterminate=False,
        refresh_hint="",
        dedup_key="rinne_asr_install",
        stall_threshold=90,
    )
    return {"ok": True, "async": True, "task": task}


@app.post("/api/rinne/voice-chat")
async def api_rinne_voice_chat(
    audio: UploadFile | None = File(default=None),
    transcript: str = Form(default=""),
    history: str = Form(default="[]"),
    lang: str = Form(default="zh"),
    web_search: str = Form(default="true"),
    detail_mode: str = Form(default="auto"),
) -> dict[str, Any]:
    """Scheme C Voice Conversation Mode: accepts audio blob or client transcript and replies as Rinne."""
    audio_buf = bytearray()
    mime_type = "audio/webm"
    if audio is not None:
        mime_type = str(audio.content_type or "audio/webm").strip() or "audio/webm"
        try:
            while True:
                chunk = await audio.read(512 * 1024)
                if not chunk:
                    break
                if len(audio_buf) + len(chunk) > _MAX_VOICE_CHAT_AUDIO_BYTES:
                    raise HTTPException(status_code=413, detail="录音文件过大（上限 8 MB）")
                audio_buf.extend(chunk)
        finally:
            try:
                await audio.close()
            except Exception:
                pass
    audio_bytes = bytes(audio_buf)
    clean_transcript = (transcript or "").strip()

    if not clean_transcript and not audio_bytes:
        raise HTTPException(status_code=400, detail="没有收到语音或文字内容")

    parsed_history: list[dict[str, str]] = []
    try:
        raw_hist = json.loads(history or "[]")
        if isinstance(raw_hist, list):
            for item in raw_hist[-12:]:
                if not isinstance(item, dict):
                    continue
                role = str(item.get("role") or "").strip().lower()
                txt = str(item.get("text") or "").strip()[:600]
                if txt and role in ("user", "assistant", "rinne"):
                    parsed_history.append({"role": "user" if role == "user" else "rinne", "text": txt})
    except Exception:
        parsed_history = []

    norm_lang = "ja" if str(lang or "").strip().lower().startswith("ja") else "zh"
    ws_raw = str(web_search if web_search is not None else "true").strip().lower()
    ws_bool = ws_raw not in ("0", "false", "no", "off")
    norm_detail = str(detail_mode or "auto").strip().lower()

    status: dict[str, Any] = {}
    if not clean_transcript:
        status = await asyncio.to_thread(rinne_asr.get_voice_chat_status)
        if not (
            status.get("gemini_audio_supported")
            or status.get("offline_asr_ready")
            or status.get("openai_whisper_supported")
        ):
            raise HTTPException(
                status_code=422,
                detail="当前聊天模型不支持直接听音频，可在雪窗设置中一键安装离线语音识别包，或改用支持语音识别的浏览器",
            )

    def _prepare_voice_chat_tts() -> bool:
        s = db.get_all_settings()
        hw = rinne_voice_baker.detect_hardware_tier()
        can_rt_local = bool(hw.get("ready") and hw.get("model_downloaded"))
        rinne_on = s.get("rinne_enabled", True) is not False
        is_locked_preset = str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET) == rinne_voice.DEFAULT_VOICE_PRESET
        # Quietly pre-warm GPU ONLY if Rinne + voice + locked preset + realtime mode are all active!
        if (
            can_rt_local
            and rinne_on
            and bool(s.get("rinne_voice_enabled", True))
            and is_locked_preset
            and rinne_voice_baker.get_voice_mode(s) == "realtime"
        ):
            rinne_voice_baker.warmup_worker_async()
        return can_rt_local

    warmup_task = asyncio.create_task(asyncio.to_thread(_prepare_voice_chat_tts))
    try:
        asr_route = ""
        final_transcript = ""
        reply: dict[str, Any] = {}

        if clean_transcript:
            asr_route = "browser_speech"
            final_transcript = clean_transcript
            reply = await asyncio.to_thread(
                rinne_persona.chat_with_rinne,
                final_transcript,
                parsed_history,
                norm_lang,
                ws_bool,
                norm_detail,
                True,
            )
        elif status.get("gemini_audio_supported"):
            asr_route = "gemini_direct"
            final_transcript, reply = await asyncio.to_thread(
                rinne_persona.chat_with_rinne_audio,
                audio_bytes,
                mime_type,
                parsed_history,
                norm_lang,
                ws_bool,
                norm_detail,
            )
        elif status.get("offline_asr_ready"):
            asr_route = "offline_asr"
            final_transcript = await asyncio.to_thread(
                rinne_asr.transcribe_offline_sensevoice,
                audio_bytes,
                mime_type,
                norm_lang,
            )
            final_transcript = (final_transcript or "").strip()
            if final_transcript:
                reply = await asyncio.to_thread(
                    rinne_persona.chat_with_rinne,
                    final_transcript,
                    parsed_history,
                    norm_lang,
                    ws_bool,
                    norm_detail,
                    True,
                )
        else:
            asr_route = "openai_whisper"
            chat_cfg = await asyncio.to_thread(
                lambda: ai_service._resolve_provider(db.get_all_settings(), tier="chat")
            )
            final_transcript = await asyncio.to_thread(
                rinne_asr.transcribe_openai_whisper,
                audio_bytes,
                mime_type,
                chat_cfg,
                norm_lang,
            )
            final_transcript = (final_transcript or "").strip()
            if final_transcript:
                reply = await asyncio.to_thread(
                    rinne_persona.chat_with_rinne,
                    final_transcript,
                    parsed_history,
                    norm_lang,
                    ws_bool,
                    norm_detail,
                    True,
                )

        final_transcript = (final_transcript or "").strip()
        can_rt = await warmup_task
        if not final_transcript:
            return {
                "ok": True,
                "empty_speech": True,
                "transcript": "",
                "asr_route": asr_route,
                "reply": None,
                "realtime_voice_ready": can_rt,
                "detail": "没听清刚才说的话，可以靠近麦克风再说一遍哦",
            }

        return {
            "ok": True,
            "empty_speech": False,
            "transcript": final_transcript,
            "asr_route": asr_route,
            "reply": reply,
            "realtime_voice_ready": can_rt,
        }
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_scrub_secrets(str(exc)))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"语音对话处理失败：{_scrub_secrets(str(exc))}")
    finally:
        try:
            await warmup_task
        except Exception:
            pass


@app.get("/api/rinne/dynamic-pool")
def api_rinne_dynamic_pool(lang: str = "zh") -> dict[str, Any]:
    """Return personalized library/AI lines that ALREADY have baked locked-timbre audio on disk."""
    items = rinne_voice_baker.baker.get_ready_dynamic_pool(lang)
    return {"ok": True, "lang": lang, "lines": items}


@app.get("/api/rinne/voice-pack/status")
def api_rinne_voice_pack_status() -> dict[str, Any]:
    return rinne_voice_baker.baker.status()


@app.post("/api/rinne/voice-pack/select-model")
def api_rinne_select_model(body: RinneSelectModelReq) -> dict[str, Any]:
    try:
        st = rinne_voice_baker.select_local_model_tier(body.tier)
        return {"ok": True, "voice_pack": st}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/rinne/voice-pack/download-model")
def api_rinne_download_model(body: RinneDownloadModelReq | None = None) -> dict[str, Any]:
    hw = rinne_voice_baker.detect_hardware_tier(force=True)
    if not hw["can_local_clone"]:
        raise HTTPException(status_code=400, detail="当前设备未检测到 ≥ 4 GB NVIDIA 显卡（宁缺勿滥：仅使用静态音声库）")
    req_tier = (body.tier if body else "").strip()
    if req_tier:
        try:
            resolved_tier, resolved_model_id = rinne_voice_baker.resolve_model_tier_for_hardware(req_tier, hw)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    else:
        resolved_tier = str(hw.get("tier") or "")
        resolved_model_id = str(hw.get("model_id") or "")

    need_env = not hw["env_installed"]

    def _run(rep: TaskReporter) -> dict[str, Any]:
        return rinne_voice_baker.download_local_model(
            model_id=resolved_model_id,
            tier=req_tier or resolved_tier,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
        )

    task = task_manager.submit(
        kind="rinne_model_dl",
        title=f"{'部署本地语音环境并下载' if need_env else '下载本地声线克隆模型'} ({resolved_tier})",
        fn=_run,
        detail=(
            "正在自动部署独立 GPU 推理环境并从 ModelScope 下载模型权重..."
            if need_env
            else "正在从 ModelScope 6 路并发下载模型权重..."
        ),
        indeterminate=False,
        refresh_hint="",
        dedup_key="rinne_model_download",
        stall_threshold=60,
    )
    return {"ok": True, "async": True, "task": task}


class RinneInstallStaticReq(BaseModel):
    prefer_local: bool = True
    force_remote: bool = False
    skip_if_up_to_date: bool = False
    repo: str = ""


@app.post("/api/rinne/voice-pack/install-static")
def api_rinne_install_static_pack(body: RinneInstallStaticReq | None = None) -> dict[str, Any]:
    """Auto-extract a locally placed voice-pack ZIP, or download & update from GitHub Releases (dual-route Proxy <-> Direct)."""
    req = body or RinneInstallStaticReq()
    prefer_local = bool(req.prefer_local) and not bool(req.force_remote)
    skip_if_same = bool(req.skip_if_up_to_date)
    # Pin repository strictly to saved `update_repo` setting (never trust arbitrary per-request repo overrides)
    repo_override = ""
    is_update = rinne_voice_baker.has_local_voice_pack() and not prefer_local

    def _run(rep: TaskReporter) -> dict[str, Any]:
        return rinne_voice_baker.install_static_voice_pack(
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
            prefer_local=prefer_local,
            repo_override=repo_override,
            skip_if_up_to_date=skip_if_same,
        )

    task = task_manager.submit(
        kind="rinne_voice_pack_install",
        title="检查并更新凛音离线语音包" if is_update else "下载并安装凛音 2,000 句离线语音包",
        fn=_run,
        detail=(
            "正在连接 GitHub Releases 校验并同步最新语音包..."
            if is_update
            else "正在检测本地压缩包或从 GitHub Releases 自动下载并解压..."
        ),
        indeterminate=False,
        refresh_hint="",
        dedup_key="rinne_static_pack_install",
        stall_threshold=90,
    )
    return {"ok": True, "async": True, "task": task}


@app.post("/api/rinne/voice-pack/import-zip")
async def api_rinne_import_voice_pack_zip(file: UploadFile = File(...)) -> dict[str, Any]:
    """Accept a user-selected local voice-pack .zip and safely extract all 2,000 static clips."""
    fname = Path(str(file.filename or "rinne-voice-pack.zip")).name
    if not fname.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="请选择 .zip 格式的凛音语音压缩包")
    tmp_dir = DATA_DIR / "tmp"
    await asyncio.to_thread(tmp_dir.mkdir, parents=True, exist_ok=True)
    tmp_zip = tmp_dir / f"upload_{secrets.token_hex(6)}.zip"
    try:
        total_written = 0
        out_f = await asyncio.to_thread(tmp_zip.open, "wb")
        try:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > _MAX_VOICE_PACK_ZIP_BYTES:
                    raise HTTPException(status_code=413, detail="语音包压缩文件过大（上限 350 MB）")
                await asyncio.to_thread(out_f.write, chunk)
        finally:
            await asyncio.to_thread(out_f.close)
        res = await asyncio.to_thread(
            rinne_voice_baker.extract_static_voice_pack_zip,
            tmp_zip,
            manifest_meta={"source": "upload_zip", "asset_name": fname},
        )
        vp_status = await asyncio.to_thread(rinne_voice_baker.baker.status)
        vp_summary = await asyncio.to_thread(rinne_voice_baker.get_static_voice_pack_summary, True)
        return {**res, "voice_pack": vp_status, "voice_pack_summary": vp_summary}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    finally:
        try:
            await asyncio.to_thread(tmp_zip.unlink, missing_ok=True)
        except OSError:
            pass


@app.post("/api/rinne/voice-pack/bake-static")
def api_rinne_bake_static(body: RinneBakeStaticReq) -> dict[str, Any]:
    hw = rinne_voice_baker.detect_hardware_tier(force=True)
    if not hw["ready"]:
        raise HTTPException(status_code=400, detail="当前设备未检测到 ≥ 4 GB NVIDIA 显卡或本地克隆环境尚未就绪")
    if not hw["model_downloaded"]:
        raise HTTPException(status_code=400, detail="请先下载本地声线克隆模型权重，再启动静态语音库烘焙")
    langs = [l for l in (body.langs or ["zh", "ja"]) if l in ("zh", "ja")] or ["zh", "ja"]

    def _run(rep: TaskReporter) -> dict[str, Any]:
        return rinne_voice_baker.baker.bake_static_voice_pack(
            langs=langs,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
        )

    task = task_manager.submit(
        kind="rinne_voice_bake",
        title="预烘焙凛音 1,000 句固定音声库",
        fn=_run,
        detail=f"启动 {hw['tier']} 本地声线克隆引擎（玩游戏自动暂停释显存，支持断点续烤）...",
        indeterminate=False,
        refresh_hint="",
        dedup_key="rinne_static_voice_bake",
    )
    return {"ok": True, "async": True, "task": task}


@app.post("/api/rinne/voice-pack/bake-dynamic")
def api_rinne_bake_dynamic(body: RinneBakeDynamicReq | None = None) -> dict[str, Any]:
    hw = rinne_voice_baker.detect_hardware_tier(force=True)
    if not hw["can_local_clone"]:
        raise HTTPException(status_code=400, detail="当前设备未检测到 ≥ 4 GB NVIDIA 显卡（宁缺勿滥：仅使用静态音声库）")
    req = body or RinneBakeDynamicReq()
    langs = [l for l in (req.langs or ["zh", "ja"]) if l in ("zh", "ja")] or ["zh", "ja"]
    mx = max(4, min(60, int(req.max_new or 18)))
    needs_bootstrap = (not hw["env_installed"]) or (not hw["model_downloaded"])

    def _run(rep: TaskReporter) -> dict[str, Any]:
        return rinne_voice_baker.baker.bake_dynamic_pool_batch(
            langs=langs,
            max_new=mx,
            require_idle=False,
            progress_cb=lambda p, d: rep.update(progress=p, detail=d),
            cancel_event=rep.cancel_event,
            auto_bootstrap=True,
        )

    task = task_manager.submit(
        kind="rinne_dynamic_bake",
        title="为游戏库生成凛音专属语音",
        fn=_run,
        detail=(
            f"首次生成将自动部署本地语音环境并下载 {hw['tier']} 模型，随后为你的游戏库离线生成专属语音..."
            if needs_bootstrap
            else "正在按你的游戏库离线生成个性化推荐语音（玩游戏会自动暂停释显存）..."
        ),
        indeterminate=False,
        refresh_hint="",
        dedup_key="rinne_dynamic_voice_bake",
        stall_threshold=60,
    )
    return {"ok": True, "async": True, "task": task}


@app.post("/api/rinne/voice-pack/unload")
def api_rinne_voice_unload() -> dict[str, Any]:
    rinne_voice_baker.unload_worker_vram()
    return rinne_voice_baker.baker.status()


@app.post("/api/rinne/voice-pack/warmup")
def api_rinne_voice_warmup(force: bool = False) -> dict[str, Any]:
    """Non-blocking warmup of local GPU worker + Dual CUDAGraph when realtime mode or chat is active."""
    s = db.get_all_settings()
    started = False
    rinne_on = s.get("rinne_enabled", True) is not False
    is_locked_preset = str(s.get("rinne_voice_preset") or rinne_voice.DEFAULT_VOICE_PRESET) == rinne_voice.DEFAULT_VOICE_PRESET
    if (
        rinne_on
        and bool(s.get("rinne_voice_enabled", True))
        and is_locked_preset
        and (force or rinne_voice_baker.get_voice_mode(s) == "realtime")
    ):
        started = rinne_voice_baker.warmup_worker_async()
    return {"ok": True, "warming": started, "voice_pack": rinne_voice_baker.baker.status(s)}


@app.post("/api/rinne/voice-pack/prune")
def api_rinne_voice_prune() -> dict[str, Any]:
    """Validate all dynamic/AI voice entries against TTL & live game library and delete expired/orphan audio."""
    rinne_persona.invalidate_library_context()
    pruned = rinne_voice_baker.baker.prune_expired_dynamic_pool(force_disk_gc=True, force_db=True)
    return {
        "ok": True,
        "pruned": pruned,
        "voice_pack": rinne_voice_baker.baker.status(),
    }


@app.post("/api/rinne/tts")
async def api_rinne_tts(body: RinneTtsReq) -> Response:
    """Resolve pre-baked locked-timbre speech or audition clip; returns 204 cleanly under '宁缺勿滥' silence rule."""
    text = (body.text or "").strip()
    if not text:
        return Response(status_code=204)
    try:
        res = await rinne_voice.synthesize_rinne_speech(
            text=text,
            lang=body.lang,
            mood=body.mood,
            preset_override=body.preset,
            line_id=body.line_id,
            audition=bool(body.audition),
            realtime_chat=bool(body.realtime_chat),
        )
        if not res:
            return Response(status_code=204)
        audio_bytes, mime = res
        return Response(
            content=audio_bytes,
            media_type=mime,
            headers={"Cache-Control": "private, no-store"},
        )
    except Exception:
        return Response(status_code=204)


@app.post("/api/mascot/models/upload")
async def api_upload_3d_model(file: UploadFile = File(...)) -> dict[str, Any]:
    await asyncio.to_thread(MODELS_DIR.mkdir, parents=True, exist_ok=True)
    orig = _safe_model_filename(file.filename or "avatar.vrm")
    ext = Path(orig).suffix.lower()
    if ext not in _ALLOWED_3D_EXTS:
        raise HTTPException(status_code=400, detail="仅支持导入 .vrm 或 .glb 格式的 3D 模型文件")
    dest = (MODELS_DIR / orig).resolve()
    if not dest.is_relative_to(MODELS_DIR.resolve()):
        raise HTTPException(status_code=400, detail="无效的模型文件名")
    tmp_path = MODELS_DIR / f".upload_{secrets.token_hex(6)}.tmp"
    total_written = 0
    header_buf = bytearray()
    try:
        out_f = await asyncio.to_thread(tmp_path.open, "wb")
        try:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                if len(header_buf) < 4:
                    header_buf.extend(chunk[: 4 - len(header_buf)])
                    if len(header_buf) == 4 and bytes(header_buf) != b"glTF":
                        raise HTTPException(status_code=400, detail="模型文件格式无效（缺少 glTF 文件头）")
                total_written += len(chunk)
                if total_written > _MAX_3D_MODEL_BYTES:
                    raise HTTPException(status_code=413, detail="单个模型文件请不超过 85 MB")
                await asyncio.to_thread(out_f.write, chunk)
        finally:
            await asyncio.to_thread(out_f.close)
        if total_written < 128 or bytes(header_buf) != b"glTF":
            raise HTTPException(status_code=400, detail="模型文件内容无效")
        await asyncio.to_thread(os.replace, tmp_path, dest)
        await asyncio.to_thread(db.set_setting, "secret_3d_model", orig)
        return {
            "ok": True,
            "filename": orig,
            "url": f"/media/models/{quote(orig)}",
            "size_mb": round(total_written / (1024 * 1024), 2),
        }
    finally:
        try:
            await asyncio.to_thread(tmp_path.unlink, missing_ok=True)
        except OSError:
            pass


class Select3DModelReq(BaseModel):
    model: str = "builtin"


@app.post("/api/mascot/models/select")
def api_select_3d_model(body: Select3DModelReq) -> dict[str, Any]:
    val = str(body.model or "builtin").strip()
    if val != "builtin":
        p = _resolve_existing_3d_model(val)
        if p is None:
            raise HTTPException(status_code=404, detail="未找到该本地 3D 模型")
        val = p.name
    db.set_setting("secret_3d_model", val)
    return {"ok": True, "active_model": val}


@app.delete("/api/mascot/models/{filename}")
def api_delete_3d_model(filename: str) -> dict[str, Any]:
    p = _resolve_existing_3d_model(filename)
    if p is None:
        raise HTTPException(status_code=404, detail="模型文件不存在")
    actual_name = p.name
    p.unlink()
    s = db.get_all_settings()
    if str(s.get("secret_3d_model") or "") == actual_name:
        db.set_setting("secret_3d_model", "builtin")
    return {"ok": True}


@app.get("/api/smart-organize/stats")
def api_smart_organize_stats() -> dict[str, Any]:
    stats = db.get_smart_organize_stats()
    s = db.get_all_settings()
    prov = str(s.get("ai_provider_type") or "gemini").strip().lower()
    wprov = str(s.get("ai_writer_provider_type") or "").strip().lower()
    has_ai = (
        prov == "ollama"
        or wprov == "ollama"
        or bool(str(s.get("ai_api_key") or "").strip() or str(s.get("ai_writer_api_key") or "").strip())
    )
    return {**stats, "has_ai": has_ai, "batch_web_search": bool(s.get("ai_batch_web_search", False))}


@app.get("/api/ai/usage")
def api_ai_usage_summary() -> dict[str, Any]:
    return ai_service.get_ai_usage_summary()


@app.post("/api/ai/usage/reset")
def api_ai_usage_reset() -> dict[str, Any]:
    return ai_service.reset_ai_usage_ledger()


# --- vNext Features: Ticket Card, Backlog Rescue / Weekly Flag, Cross-Decades Galaxy ---

class WeeklyFlagClaimReq(BaseModel):
    game_id: int
    goal_type: str = "play_2h"
    target_hours: float = 2.0
    note: str = ""


class BacklogRescueReq(BaseModel):
    mood: str = "weekend"
    platform: str = ""
    exclude_ids: list[int] = Field(default_factory=list)
    count: int = 3


@app.get("/api/vnext/games/{game_id}/ticket")
def api_vnext_ticket_payload(game_id: int) -> dict[str, Any]:
    from app import vnext_service
    try:
        return vnext_service.get_ticket_card_payload(game_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/vnext/backlog-rescue/suggest")
def api_vnext_backlog_rescue(body: BacklogRescueReq | None = None) -> dict[str, Any]:
    from app import vnext_service
    b = body or BacklogRescueReq()
    return vnext_service.suggest_backlog_rescue(
        mood=b.mood,
        platform=b.platform,
        exclude_ids=b.exclude_ids,
        count=b.count,
    )


@app.get("/api/vnext/weekly-flag")
def api_vnext_weekly_flag_get() -> dict[str, Any]:
    from app import vnext_service
    return vnext_service.get_weekly_flag_state()


@app.post("/api/vnext/weekly-flag/claim")
def api_vnext_weekly_flag_claim(body: WeeklyFlagClaimReq) -> dict[str, Any]:
    from app import vnext_service
    try:
        return vnext_service.claim_weekly_flag(
            game_id=body.game_id,
            goal_type=body.goal_type,
            target_hours=body.target_hours,
            note=body.note,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/vnext/weekly-flag/complete")
def api_vnext_weekly_flag_complete() -> dict[str, Any]:
    from app import vnext_service
    try:
        return vnext_service.complete_weekly_flag()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/vnext/weekly-flag/abandon")
def api_vnext_weekly_flag_abandon() -> dict[str, Any]:
    from app import vnext_service
    return vnext_service.abandon_weekly_flag()


@app.get("/api/vnext/decades-galaxy")
def api_vnext_decades_galaxy(played_only: bool = False) -> dict[str, Any]:
    from app import vnext_service
    return vnext_service.get_cross_decades_galaxy(played_only=played_only)


app.mount("/media/screenshots", StaticFiles(directory=str(SCREENSHOTS_DIR)), name="screenshots")
app.mount("/media/covers", StaticFiles(directory=str(COVERS_DIR)), name="covers")
app.mount("/media/exports", StaticFiles(directory=str(EXPORTS_DIR)), name="exports")
MODELS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/media/models", StaticFiles(directory=str(MODELS_DIR)), name="models")

WEB_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.middleware("http")
async def _frontend_cache_headers(request: Request, call_next):
    resp = await call_next(request)
    p = request.url.path
    if p == "/":
        resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        resp.headers["Pragma"] = "no-cache"
    elif p.startswith("/static/"):
        # Unlock HTTP disk cache + V8 compiled bytecode cache (CodeCache):
        # - Versioned URLs (?v=<mtime>) are immutable -> 0ms instant hit without revalidation
        # - Unversioned URLs (lazy modules / theme art) use ETag revalidation without `no-store`
        if resp.status_code == 200 and request.query_params.get("v"):
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif resp.status_code in (200, 304):
            resp.headers["Cache-Control"] = "public, max-age=0, must-revalidate"
    return resp


@app.get("/")
def serve_index() -> HTMLResponse:
    idx = WEB_DIR / "index.html"
    if not idx.exists():
        raise HTTPException(status_code=404, detail="Web UI not found")
    html = idx.read_text(encoding="utf-8")

    def _bust_static(m: re.Match[str]) -> str:
        attr, rel_asset = m.group(1), m.group(2)
        fpath = WEB_DIR / rel_asset
        ver = int(fpath.stat().st_mtime) if fpath.is_file() else 1
        return f'{attr}="/static/{rel_asset}?v={ver}"'

    def _bust_importmap(m: re.Match[str]) -> str:
        rel_asset = m.group(1)
        fpath = WEB_DIR / rel_asset
        ver = int(fpath.stat().st_mtime) if fpath.is_file() else 1
        return f'"/static/{rel_asset}?v={ver}"'

    html = re.sub(r'(href|src)="/static/([^"?]+\.(?:css|js))(?:\?v=[^"]*)?"', _bust_static, html)
    html = re.sub(r'"/static/(vendor/[^"?]+\.js)(?:\?v=[^"]*)?"', _bust_importmap, html)
    return HTMLResponse(
        content=html,
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )
