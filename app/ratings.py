"""Game reputation aggregation: multi-source ratings -> GC composite score (0-100) -> rarity tier.

Sources (each stored with its own fetched_at timestamp in `game_ratings`):
- mc_critic    Metacritic Metascore (Steam appdetails / Steam store search / metacritic.com JSON-LD + Nuxt / Wikipedia / AI)
- opencritic   OpenCritic Top Critic Average + Critics Recommend % (free opencritic.com JSON-LD via Wikipedia / RapidAPI / AI)
- steam        Steam user reviews (SteamSpy / official appreviews), SteamDB-style formula
- ign          IGN review score (0-10 -> 0-100; Wikipedia MediaWiki API / AI)
- gamespot     GameSpot review score (0-10 -> 0-100; Wikipedia MediaWiki API / AI)
- famitsu      Famitsu / Fami通 review score (0-40 -> 0-100, e.g. 40/40 Platinum; EN/JA Wikipedia / AI)
- edge         Edge Magazine review score (0-10 -> 0-100; Wikipedia MediaWiki API / AI)
- igdb_critic  IGDB aggregated critic rating (optional Twitch app credentials)
- mc_user      Metacritic User Score (0-10 -> 0-100, scraped from Metacritic page or AI)
- backloggd    Backloggd gamer community 5-star rating
- bangumi      Bangumi community score (0-10)
- launchbox    LaunchBox retro/arcade community score (0-5)
- xbox_store   Microsoft Store / Xbox star rating (public displaycatalog API)
- ps_store     PlayStation Store star rating (AI grounded web search or manual)
- nintendo     Nintendo eShop / player star rating (AI grounded web search or manual)
- igdb_user    IGDB user rating
- ai_web       AI grounded web-search supplement (fallback only when primary sources are missing)

Formula is primary; AI enriches missing authoritative critic/media/community sources, writes a one-line
interpretation and may adjust the final score by at most ±3.
Manual entries (is_manual=1) always win and are never overwritten by automatic refresh.
"""
from __future__ import annotations

import json
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

import httpx

from app import db, platform_sync
from app.version import APP_VERSION

UA_BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

# source -> (label, base_weight, n_full (sample size for full weight), bayes_m (prior strength, 0 = none), reliability, cat)
SOURCE_META: dict[str, dict[str, Any]] = {
    "mc_critic":   {"label": "Metacritic 媒体", "w": 34, "n_full": 25,   "m": 0,   "rel": 1.0, "cat": "critic_agg"},
    "opencritic":  {"label": "OpenCritic",      "w": 16, "n_full": 25,   "m": 0,   "rel": 1.0, "cat": "critic_agg"},
    "steam":       {"label": "Steam 用户评测",  "w": 14, "n_full": 1000, "m": 0,   "rel": 1.0, "cat": "user_major"},
    "igdb_critic": {"label": "IGDB 媒体",       "w": 8,  "n_full": 8,    "m": 0,   "rel": 1.0, "cat": "critic_agg"},
    "famitsu":     {"label": "Fami通",          "w": 5,  "n_full": 1,    "m": 0,   "rel": 1.0, "cat": "critic_media"},
    "ign":         {"label": "IGN",             "w": 5,  "n_full": 1,    "m": 0,   "rel": 1.0, "cat": "critic_media"},
    "edge":        {"label": "Edge",            "w": 6,  "n_full": 1,    "m": 0,   "rel": 1.0, "cat": "critic_media"},
    "gamespot":    {"label": "GameSpot",        "w": 5,  "n_full": 1,    "m": 0,   "rel": 1.0, "cat": "critic_media"},
    "backloggd":   {"label": "Backloggd 玩家",  "w": 10, "n_full": 500,  "m": 40,  "rel": 1.0, "cat": "user_comm"},
    "mc_user":     {"label": "Metacritic 玩家", "w": 9,  "n_full": 500,  "m": 80,  "rel": 1.0, "cat": "user_comm"},
    "bangumi":     {"label": "Bangumi",         "w": 8,  "n_full": 200,  "m": 35,  "rel": 1.0, "cat": "user_comm"},
    "launchbox":   {"label": "LaunchBox 复古库", "w": 7, "n_full": 40,   "m": 15,  "rel": 1.0, "cat": "user_comm"},
    "igdb_user":   {"label": "IGDB 玩家",       "w": 5,  "n_full": 50,   "m": 20,  "rel": 1.0, "cat": "user_comm"},
    "xbox_store":  {"label": "Xbox 商店",       "w": 3,  "n_full": 500,  "m": 150, "rel": 1.0, "cat": "store"},
    "ps_store":    {"label": "PS 商店",         "w": 3,  "n_full": 2000, "m": 300, "rel": 1.0, "cat": "store"},
    "nintendo":    {"label": "Nintendo 玩家",   "w": 2,  "n_full": 500,  "m": 100, "rel": 1.0, "cat": "store"},
    "ai_web":      {"label": "AI 检索补充",     "w": 3,  "n_full": 1,    "m": 0,   "rel": 1.0, "cat": "fallback"},
}
CRITIC_AGG_SOURCES = frozenset({"mc_critic", "opencritic", "igdb_critic"})
CRITIC_MEDIA_SOURCES = frozenset({"ign", "gamespot", "famitsu", "edge"})
CRITIC_SOURCES = CRITIC_AGG_SOURCES | CRITIC_MEDIA_SOURCES
AUTHORITATIVE_ENRICH_SOURCES = ("mc_critic", "opencritic", "ign", "gamespot", "famitsu", "edge")
COMM_USER_SOURCES = frozenset({"steam", "backloggd", "bangumi", "mc_user", "launchbox", "igdb_user"})
STORE_USER_SOURCES = frozenset({"xbox_store", "ps_store", "nintendo"})
SECONDARY_USER_SOURCES = frozenset({
    "bangumi", "xbox_store", "ps_store", "nintendo", "mc_user",
    "backloggd", "launchbox", "igdb_user",
})

# Two-pillar balance caps (Critic pillar up to 40, Player pillar up to 20 -> 2:1 platform-fair balance)
CRITIC_PILLAR_CAP = 40.0
PLAYER_PILLAR_CAP = 20.0

# Reliability multiplier by how the value was obtained (strictly de-weight unverified AI scrapes)
METHOD_REL = {"api": 1.0, "scrape": 0.90, "ai": 0.62, "manual": 1.0}
PRIOR = 68.0
RARITY_ORDER = ["UR", "SSR", "SR", "R", "N", "C", "D"]

# Calibrated anchor curves mapped onto Metacritic's 0-100 consensus scale:
_STORE_STAR_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (1.0, 10.0), (2.5, 35.0), (3.5, 56.0),
    (4.0, 69.0), (4.5, 81.0), (4.8, 88.5), (5.0, 93.5),
)
_STEAM_PCT_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (30.0, 26.0), (50.0, 44.0), (65.0, 58.0),
    (75.0, 68.5), (85.0, 79.0), (92.0, 88.0), (94.0, 90.8),
    (96.5, 93.5), (98.0, 95.2), (100.0, 96.8),
)
_BANGUMI_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (40.0, 36.0), (50.0, 48.0), (60.0, 60.0),
    (70.0, 72.0), (75.0, 78.0), (80.0, 83.5), (85.0, 88.5),
    (90.0, 93.5), (100.0, 97.5),
)
_COMMUNITY_5STAR_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (1.5, 22.0), (2.5, 48.0), (3.0, 61.0),
    (3.5, 72.0), (4.0, 82.0), (4.2, 86.0), (4.4, 90.5),
    (4.5, 92.5), (4.65, 95.0), (5.0, 97.5),
)
_FAMITSU_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (50.0, 48.0), (70.0, 66.0), (80.0, 75.0),
    (85.0, 80.5), (90.0, 86.0), (95.0, 92.5), (97.5, 95.0), (100.0, 97.0),
)
_MEDIA_10_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (50.0, 50.0), (60.0, 60.0), (70.0, 70.0),
    (80.0, 80.0), (85.0, 85.0), (90.0, 90.0), (95.0, 94.5), (100.0, 96.5),
)
_EDGE_10_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (50.0, 55.0), (60.0, 66.0), (70.0, 76.0),
    (80.0, 84.0), (90.0, 91.5), (100.0, 97.5),
)
_USER_10_CURVE: tuple[tuple[float, float], ...] = (
    (0.0, 0.0), (40.0, 40.0), (60.0, 61.0), (70.0, 71.5),
    (80.0, 81.0), (85.0, 86.5), (88.0, 89.5), (90.0, 92.0),
    (92.0, 94.0), (95.0, 96.0), (100.0, 97.5),
)


def famitsu_tier_label(score40: float) -> str:
    """Official Famitsu Hall of Fame tier (白金/黄金/白银殿堂)."""
    if score40 >= 40:
        return "满分白金殿堂"
    if score40 >= 35:
        return "白金殿堂"
    if score40 >= 32:
        return "黄金殿堂"
    if score40 >= 30:
        return "白银殿堂"
    return "Fami通评分"


def _piecewise_map(val: float, curve: tuple[tuple[float, float], ...]) -> float:
    x = max(curve[0][0], min(curve[-1][0], float(val)))
    for (x0, y0), (x1, y1) in zip(curve, curve[1:]):
        if x <= x1:
            return y0 + (x - x0) / max(1e-9, (x1 - x0)) * (y1 - y0)
    return curve[-1][1]


# =============================================================================
# Scoring engine
# =============================================================================

def steamdb_rating(positive: int, total: int) -> float:
    """SteamDB rating: shrinks the positive ratio toward 50% when the review count is small."""
    if total <= 0:
        return 0.0
    avg = positive / total
    return round((avg - (avg - 0.5) * 2 ** (-math.log10(total + 1))) * 100, 1)


def _adjusted_score(source: str, score100: float, count: int) -> float:
    s = float(score100)
    if source in ("xbox_store", "ps_store", "nintendo"):
        s = _piecewise_map(s / 20.0, _STORE_STAR_CURVE)
    elif source in ("backloggd", "launchbox"):
        s = _piecewise_map(s / 20.0, _COMMUNITY_5STAR_CURVE)
    elif source == "steam":
        s = _piecewise_map(s, _STEAM_PCT_CURVE)
    elif source == "bangumi":
        s = _piecewise_map(s, _BANGUMI_CURVE)
    elif source == "famitsu":
        s = _piecewise_map(s, _FAMITSU_CURVE)
    elif source in ("ign", "gamespot"):
        s = _piecewise_map(s, _MEDIA_10_CURVE)
    elif source == "edge":
        s = _piecewise_map(s, _EDGE_10_CURVE)
    elif source == "mc_user":
        s = _piecewise_map(s, _USER_10_CURVE)
    meta = SOURCE_META.get(source, {})
    m = float(meta.get("m") or 0)
    if m > 0 and count > 0:
        s = (count * s + m * PRIOR) / (count + m)
    return s


def _round_half_up(val: float) -> int:
    """Match JavaScript Math.round() half-up rounding for non-negative displayed scores."""
    return int(math.floor(float(val) + 0.5))


def compute_composite(ratings: list[dict[str, Any]], ai_adjust: float = 0.0) -> dict[str, Any]:
    """Two-pillar platform-fair weighted composite calibrated onto Metacritic's 0-100 scale.

    - Critic pillar (capped at 40) vs Player pillar (capped at 20) yields a fair 2:1 critic/player blend
      across Steam, console exclusives, and retro libraries alike (no Steam-only penalty or console inflation).
    - Discounts single media outlets (IGN/GameSpot/Edge/Famitsu -> 0.45x) when MC/OpenCritic exists,
      and discounts store star ratings (Xbox/PS/Nintendo -> 0.50x) when real player communities exist.
    - Keeps UR (传世神作) truly sacred via dual verification:
      1) Displayed score >= 94 and high confidence;
      2) Verified elite critic aggregator consensus (MC/OpenCritic >= 96 with >= 20 reviews, OR >= 95
         with no critic aggregator below 95 paired with extraordinary player acclaim >= 91.5);
      3) Verified non-store player community cross-validation (Steam/Backloggd/MC User/Bangumi/LaunchBox/IGDB)
         >= 89.5 — blocking critic-only single-source titles, store-star-only hype, and divisive launches.
    """
    raw_parts: list[dict[str, Any]] = []
    has_primary = any(
        r["source"] in ({"steam"} | CRITIC_SOURCES) and r.get("score100") is not None
        for r in ratings
    )
    has_agg = any(
        r["source"] in ("mc_critic", "opencritic") and r.get("score100") is not None
        for r in ratings
    )
    has_comm_user = any(
        r["source"] in COMM_USER_SOURCES and r.get("score100") is not None
        for r in ratings
    )
    verified_mc_scores = [
        float(r["score100"]) for r in ratings
        if r["source"] == "mc_critic"
        and r.get("score100") is not None
        and (r.get("is_manual") or (r.get("method") or "api") in ("api", "scrape"))
        and int(r.get("count") or 0) >= 20
    ]
    verified_mc_ref = verified_mc_scores[0] if verified_mc_scores else None
    for r in ratings:
        src = r["source"]
        meta = SOURCE_META.get(src)
        if not meta or r.get("score100") is None:
            continue
        if src == "ai_web" and has_primary:
            continue  # AI supplement only kicks in when real primary data is absent
        cnt = int(r.get("count") or 0)
        method = "manual" if r.get("is_manual") else (r.get("method") or "api")
        if src == "opencritic" and method == "ai" and verified_mc_ref is not None and abs(float(r["score100"]) - verified_mc_ref) >= 10.0:
            continue  # Ignore unverified AI OpenCritic score when it contradicts verified Metascore by >=10 pts (port/remake mismatch)
        if meta["n_full"] <= 1:
            frac = 1.0
        elif cnt > 0:
            frac = min(1.0, cnt / meta["n_full"])
        else:
            frac = 0.60 if (src in CRITIC_AGG_SOURCES and method in ("api", "manual")) else 0.45
        base_w = float(meta["w"])
        if src in CRITIC_MEDIA_SOURCES and has_agg:
            base_w *= 0.45  # Avoid double-counting reviews already folded into Metacritic/OpenCritic
        elif src in STORE_USER_SOURCES and has_comm_user:
            base_w *= 0.50  # Prevent noisy/inflated store stars from overriding real player communities
        w_eff = base_w * METHOD_REL.get(method, 1.0) * math.sqrt(max(0.05, frac))
        s = _adjusted_score(src, float(r["score100"]), cnt)
        raw_parts.append({
            "source": src,
            "score": round(s, 1),
            "s_exact": s,
            "raw100": float(r["score100"]),
            "weight": w_eff,
            "cnt": cnt,
            "frac": frac,
            "method": method,
            "cat": meta.get("cat", ""),
        })
    if not raw_parts:
        return {"score": None, "confidence": "", "rarity": "", "parts": []}

    # Two-pillar cap so PC/Steam games and console exclusives share the same critic/player balance
    critic_parts = [p for p in raw_parts if p["source"] in CRITIC_SOURCES]
    player_parts = [p for p in raw_parts if p["source"] not in CRITIC_SOURCES]
    wc_raw = sum(p["weight"] for p in critic_parts)
    wp_raw = sum(p["weight"] for p in player_parts)
    c_scale = min(1.0, CRITIC_PILLAR_CAP / wc_raw) if wc_raw > 0 else 1.0
    p_scale = min(1.0, PLAYER_PILLAR_CAP / wp_raw) if wp_raw > 0 else 1.0
    for p in critic_parts:
        p["w_bal"] = p["weight"] * c_scale
    for p in player_parts:
        p["w_bal"] = p["weight"] * p_scale

    tot_w = sum(p["w_bal"] for p in raw_parts)
    base = sum(p["s_exact"] * p["w_bal"] for p in raw_parts) / tot_w
    adj = max(-3.0, min(3.0, float(ai_adjust or 0)))
    score = round(max(0.0, min(100.0, base + adj)), 1)

    critic_avg = (sum(p["s_exact"] * p["weight"] for p in critic_parts) / wc_raw) if wc_raw > 0 else None
    comm_verified = [
        p for p in raw_parts
        if p["source"] in COMM_USER_SOURCES
        and p["method"] in ("api", "scrape", "manual")
        and (
            (p["source"] == "steam" and p["cnt"] >= 500)
            or (p["source"] == "launchbox" and p["cnt"] >= 20)
            or (p["source"] in ("backloggd", "bangumi", "mc_user", "igdb_user") and p["cnt"] >= 50)
            or (p["method"] == "manual")
        )
    ]
    w_comm = sum(p["weight"] for p in comm_verified)
    player_comm_avg = (sum(p["s_exact"] * p["weight"] for p in comm_verified) / w_comm) if w_comm > 0 else None

    solid_agg = any(
        p["source"] in ("mc_critic", "opencritic")
        and p["cnt"] >= 20
        and p["method"] in ("api", "scrape", "manual")
        for p in raw_parts
    )
    core_solid = any(
        (p["source"] == "steam" and p["cnt"] >= 500)
        or (
            p["source"] in ("mc_critic", "opencritic")
            and (p["cnt"] >= 15 or (p["cnt"] == 0 and p["method"] in ("api", "manual")))
        )
        for p in raw_parts
    )
    raw_tot_w = wc_raw + wp_raw
    if solid_agg or (core_solid and raw_tot_w >= 24.0 and len(raw_parts) >= 2):
        confidence = "high"
    elif raw_tot_w >= 15.0:
        confidence = "medium"
    else:
        confidence = "low"

    verified_aggs = [
        p for p in raw_parts
        if p["source"] in ("mc_critic", "opencritic")
        and p["method"] in ("api", "scrape", "manual")
        and (p["cnt"] >= 20 or (p["cnt"] == 0 and p["method"] in ("api", "manual")))
    ]
    max_verified_agg = max((p["raw100"] for p in verified_aggs), default=0.0)
    min_any_agg = min(
        (p["raw100"] for p in raw_parts if p["source"] in ("mc_critic", "opencritic")),
        default=0.0,
    )
    ur_critic_ok = False
    ur_player_ok = False
    if player_comm_avg is not None:
        if max_verified_agg >= 96.0:
            ur_critic_ok = True
            ur_player_ok = player_comm_avg >= 89.5
        elif max_verified_agg >= 95.0 and min_any_agg >= 95.0:
            ur_critic_ok = True
            ur_player_ok = player_comm_avg >= 91.5

    parts = [
        {"source": p["source"], "score": p["score"], "weight": round(p["w_bal"], 2)}
        for p in raw_parts
    ]
    return {
        "score": score,
        "confidence": confidence,
        "rarity": rarity_for(score, confidence, ur_critic_ok=ur_critic_ok, ur_player_ok=ur_player_ok),
        "parts": parts,
        "base": round(base, 1),
        "ai_adjust": adj,
        "critic_score": round(critic_avg, 1) if critic_avg is not None else None,
        "player_score": round(player_comm_avg, 1) if player_comm_avg is not None else None,
    }


def rarity_for(
    score: float | None,
    confidence: str,
    has_critic: bool = True,
    ur_critic_ok: bool | None = None,
    ur_player_ok: bool | None = None,
) -> str:
    """7-tier strict reputation ladder: UR / SSR / SR / R / N / C / D.

    - UR (传世神作): displayed score >= 94 + high confidence + verified elite critic consensus
      (MC/OpenCritic >= 96 w/ >= 20 reviews, or >= 95 unanimous w/ player consensus >= 91.5)
      AND verified non-store player community cross-validation (>= 89.5).
    - SSR (必玩神作): 86–93 | SR: 79–85 | R: 71–78 | N: 60–70 | C: 48–59 | D: < 48
    """
    if score is None:
        return ""
    s = _round_half_up(float(score))
    c_ok = has_critic if ur_critic_ok is None else bool(ur_critic_ok)
    p_ok = True if ur_player_ok is None else bool(ur_player_ok)
    if s >= 94:
        return "UR" if (confidence == "high" and c_ok and p_ok) else "SSR"
    if s >= 86:
        return "SSR"
    if s >= 79:
        return "SR"
    if s >= 71:
        return "R"
    if s >= 60:
        return "N"
    if s >= 48:
        return "C"
    return "D"


def recompute_game(game_id: int) -> dict[str, Any]:
    ratings = db.list_game_ratings(game_id)
    g = db.get_game(game_id) or {}
    comp = compute_composite(ratings, ai_adjust=float(g.get("gc_ai_adjust") or 0))
    db.update_game_reputation(game_id, comp["score"], comp["rarity"], comp["confidence"])
    return comp


def recompute_all_games() -> dict[str, Any]:
    """Instant offline recalculation of all rated games from stored `game_ratings` (preserves timestamps)."""
    by_g: dict[int, list[dict[str, Any]]] = {}
    with db.get_db() as conn:
        for r in conn.execute("SELECT * FROM game_ratings").fetchall():
            by_g.setdefault(int(r["game_id"]), []).append(dict(r))
        adj_map = {
            int(r["id"]): float(r["gc_ai_adjust"] or 0.0)
            for r in conn.execute("SELECT id, gc_ai_adjust FROM games").fetchall()
        }
        counts: dict[str, int] = {k: 0 for k in RARITY_ORDER}
        updated = 0
        for gid, rs in by_g.items():
            if gid not in adj_map:
                continue
            comp = compute_composite(rs, ai_adjust=adj_map[gid])
            conn.execute(
                "UPDATE games SET gc_score = ?, gc_rarity = ?, gc_confidence = ? WHERE id = ?",
                (comp["score"], comp["rarity"] or "", comp["confidence"] or "", gid),
            )
            if comp["rarity"] in counts:
                counts[comp["rarity"]] += 1
            updated += 1
    return {"ok": True, "recomputed": updated, "counts": counts}


# =============================================================================
# HTTP helpers
# =============================================================================

def _client(timeout: float = 9.0, connect_timeout: float = 3.5) -> httpx.Client:
    c = platform_sync._build_client(timeout=timeout)
    c.timeout = httpx.Timeout(timeout, connect=connect_timeout)
    c.headers["User-Agent"] = UA_BROWSER
    return c


_HOST_LOCK = threading.Lock()
_HOST_FAILS: dict[str, list[float]] = {}  # host -> [consecutive_fail_count, blocked_until]


def _host_blocked(host: str) -> bool:
    with _HOST_LOCK:
        st = _HOST_FAILS.get(host)
        if not st:
            return False
        if time.time() < st[1]:
            return True
        # Cooldown expired: reset consecutive failure count so one transient blip doesn't immediately re-ban
        if st[1] > 0.0:
            st[0] = 0
            st[1] = 0.0
        return False


def _host_mark(host: str, ok: bool) -> None:
    with _HOST_LOCK:
        st = _HOST_FAILS.setdefault(host, [0, 0.0])
        if ok:
            st[0] = 0
            st[1] = 0.0
        else:
            st[0] += 1
            # Relax circuit breaker for high-concurrency scrape hosts so brief burst blips don't blackout the batch
            if host in (
                "www.backloggd.com",
                "www.metacritic.com",
                "gamesdb.launchbox-app.com",
                "en.wikipedia.org",
                "zh.wikipedia.org",
                "ja.wikipedia.org",
                "opencritic.com",
            ):
                if st[0] >= 8:
                    st[1] = time.time() + 90
            elif st[0] >= 3:
                st[1] = time.time() + 600


def _get_json(client: httpx.Client, url: str, retries: int = 1, **kw: Any) -> Any:
    """GET JSON with retries + a thread-safe per-host circuit breaker (unreachable hosts are skipped for 10 min)."""
    host = httpx.URL(url).host
    if _host_blocked(host):
        return None
    last: Exception | None = None
    transport_failed = False
    for i in range(retries + 1):
        try:
            r = client.get(url, **kw)
            _host_mark(host, True)
            if r.status_code == 200:
                if "steamspy.com" in host:
                    with _STEAMSPY_LOCK:
                        _STEAMSPY_GAP[0] = max(0.28, _STEAMSPY_GAP[0] - 0.05)
                try:
                    return r.json()
                except ValueError:
                    # Malformed JSON / HTML interstitial on HTTP 200 must NOT trip the host network circuit breaker
                    return None
            if r.status_code in (403, 404):
                return None
            if r.status_code == 429:
                if "steamspy.com" in host:
                    with _STEAMSPY_LOCK:
                        _STEAMSPY_GAP[0] = min(1.2, _STEAMSPY_GAP[0] + 0.3)
                time.sleep(1.2 * (i + 1))
                continue
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            last = exc
            transport_failed = True
        except Exception as exc:
            last = exc
        if i < retries:
            time.sleep(0.5 * (i + 1))
    if last:
        if transport_failed:
            _host_mark(host, False)
        raise last
    return None


_EDITION_SUFFIX_RE = re.compile(
    r"""(?:\s*[-–—:|/]\s*|\s+)(?:
        nintendo\s+switch\s*2\s+edition
        | switch\s*2\s+edition
        | nintendo\s+switch\s+edition
        | switch\s+edition
        | steam\s+edition
        | pc\s+edition
        | ps5\s+edition
        | xbox\s+series\s+x(?:\|s)?\s+edition
        | game\s+of\s+the\s+year\s+edition
        | goty\s+edition
        | definitive\s+edition
        | enhanced\s+edition
        | complete\s+edition
        | ultimate\s+edition
        | deluxe\s+edition
        | special\s+edition
        | standard\s+edition
        | tarnished\s+edition
        | the\s+old\s+hunters\s+edition
        | director'?s\s+cut
        | remastered
        | hd
        | 完全版 | 决定版 | 高清版 | 终极版 | 年度版
    )\s*$""",
    re.I | re.X,
)


def _clean_title_chars(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").replace("\u3000", " ").replace("™", "").replace("®", "").replace("©", "")).strip()


_LEADING_JUNK_PREFIX_RE = re.compile(r"^(?:duplicate\s+)+", re.I)
_DECOR_JOINER_RE = re.compile(r"[†‡・·★☆♥♡♪♫✦✧※～~]+")
_INVERTED_THE_RE = re.compile(r"^(.+?),\s*the$", re.I)


def _clean_en_search_title(s: str) -> str:
    """Normalize dirty English/ROM titles for public rating lookups (e.g. 'duplicate CROSS†CHANNEL: Steam Edition' -> 'CROSS CHANNEL')."""
    cur = _clean_title_chars(s)
    if not cur:
        return ""
    cur = _LEADING_JUNK_PREFIX_RE.sub("", cur).strip()
    cur = _DECOR_JOINER_RE.sub(" ", cur)
    cur = re.sub(r"\s+", " ", cur).strip(" -–—:|/")
    cur = _strip_edition_suffix(cur)
    m_the = _INVERTED_THE_RE.match(cur)
    if m_the:
        cur = f"The {m_the.group(1).strip()}"
    return re.sub(r"\s+", " ", cur).strip()


def _strip_edition_suffix(s: str) -> str:
    cur = _clean_title_chars(s)
    for _ in range(2):
        nxt = _EDITION_SUFFIX_RE.sub("", cur).strip(" -–—:|/")
        if not nxt or nxt == cur:
            break
        cur = nxt
    return cur


def _canon(s: str) -> str:
    return platform_sync._canon_key(re.sub(r"\(\d{4}\)", "", _clean_title_chars(s)))


_TOLERATED_CANON_SUFFIXES: tuple[str, ...] = (
    "nintendoswitch2edition", "switch2edition", "nintendoswitchedition", "switchedition",
    "gotyedition", "gameoftheyearedition", "definitiveedition", "enhancededition",
    "deluxeedition", "standardedition", "completeedition", "specialedition", "ultimateedition",
    "tarnishededition", "remastered", "directorscut", "hd",
)


def _names_match(a: str, b: str) -> bool:
    ca, cb = _canon(a), _canon(b)
    if not ca or not cb:
        return False
    if ca == cb:
        return True
    for suf in _TOLERATED_CANON_SUFFIXES:
        if cb.endswith(suf) and cb[: -len(suf)] == ca:
            return True
        if ca.endswith(suf) and ca[: -len(suf)] == cb:
            return True
    return False


def _slugify(name: str) -> str:
    s = _clean_title_chars(name).lower().replace("&", "and")
    s = re.sub(r"[':’.,!?]", "", s)
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


# =============================================================================
# Source fetchers -> each returns dict or None
# =============================================================================

_STEAMSPY_LOCK = threading.Lock()
_STEAMSPY_LAST = [0.0]
_STEAMSPY_GAP = [0.28]  # fast polite default; widens automatically on HTTP 429


def steam_review_label(pct: float, total: int) -> str:
    """Reproduce Steam's own review summary wording from positive ratio and review count."""
    if total < 10:
        return f"{total} 篇用户评测"
    if pct >= 80:
        if total >= 500 and pct >= 95:
            return "好评如潮"
        return "特别好评" if total >= 50 else "好评"
    if pct >= 70:
        return "多半好评"
    if pct >= 40:
        return "褒贬不一"
    if pct >= 20:
        return "多半差评"
    if total >= 500:
        return "差评如潮"
    return "特别差评" if total >= 50 else "差评"


def fetch_steam(client: httpx.Client, appid: str) -> dict[str, Any] | None:
    if not appid or not str(appid).isdigit():
        return None
    pos = tot = 0
    steam_tags: dict[str, Any] = {}
    try:  # SteamSpy first: public, stable from CN networks (store.steampowered.com often resets TLS).
        # Reserve next rate-limit slot under lock, then sleep OUTSIDE lock so other threads don't stall on mutex
        with _STEAMSPY_LOCK:
            now_s = time.monotonic()
            next_slot = max(now_s, _STEAMSPY_LAST[0] + _STEAMSPY_GAP[0])
            wait = next_slot - now_s
            _STEAMSPY_LAST[0] = next_slot
        if wait > 0:
            time.sleep(wait)
        d = _get_json(client, "https://steamspy.com/api.php", retries=1, params={"request": "appdetails", "appid": appid})
        pos, neg = int((d or {}).get("positive") or 0), int((d or {}).get("negative") or 0)
        tot = pos + neg
        steam_tags = (d or {}).get("tags") if isinstance((d or {}).get("tags"), dict) else {}
    except Exception:
        pass
    if tot <= 0 and not _host_blocked("store.steampowered.com"):
        try:
            d = _get_json(client, f"https://store.steampowered.com/appreviews/{appid}", retries=0,
                          params={"json": 1, "language": "all", "purchase_type": "all", "num_per_page": 0})
            qs = (d or {}).get("query_summary") or {}
            pos, tot = int(qs.get("total_positive") or 0), int(qs.get("total_reviews") or 0)
        except Exception:
            return None
    if tot <= 0:
        return None
    pct = round(pos / tot * 100, 1)
    return {
        "source": "steam", "score100": steamdb_rating(pos, tot), "count": tot, "method": "api",
        "raw": f"{pct}%", "label": steam_review_label(pct, tot),
        "url": f"https://store.steampowered.com/app/{appid}/",
        "extra": {"positive": pos, "total": tot, "positive_pct": pct},
        "_tags": steam_tags,
    }


def fetch_mc_via_steam(client: httpx.Client, appid: str, name: str) -> dict[str, Any] | None:
    if _host_blocked("store.steampowered.com"):
        return None
    try:
        if appid and str(appid).isdigit():
            d = _get_json(client, "https://store.steampowered.com/api/appdetails", retries=0, params={"appids": appid, "filters": "metacritic"})
            mc = (((d or {}).get(str(appid)) or {}).get("data") or {}).get("metacritic") if isinstance(d, dict) else None
            if mc and mc.get("score"):
                return {"source": "mc_critic", "score100": float(mc["score"]), "count": 0, "method": "api",
                        "raw": str(mc["score"]), "label": "Metascore", "url": str(mc.get("url") or "").split("?")[0]}
        if name and re.search(r"[A-Za-z]", name) and not _host_blocked("store.steampowered.com"):
            d = _get_json(client, "https://store.steampowered.com/api/storesearch/", retries=0, params={"term": name, "l": "english", "cc": "US"})
            for it in (d or {}).get("items") or []:
                ms = str(it.get("metascore") or "").strip()
                if ms.isdigit() and _names_match(name, str(it.get("name") or "")):
                    return {"source": "mc_critic", "score100": float(ms), "count": 0, "method": "api",
                            "raw": ms, "label": "Metascore", "url": ""}
    except Exception:
        return None
    return None


def _parse_release_year(val: Any, fallback_title: str = "") -> int | None:
    if val is not None:
        try:
            y = int(str(val).strip()[:4])
            if 1970 <= y <= 2035:
                return y
        except Exception:
            pass
    if fallback_title:
        m = re.search(r"\((\d{4})\)", fallback_title)
        if m:
            y = int(m.group(1))
            if 1970 <= y <= 2035:
                return y
    return None


def _parse_date_and_year(s: str) -> tuple[datetime | None, int | None]:
    txt = str(s or "").strip()
    if not txt:
        return None, None
    for fmt in ("%Y-%m-%d", "%b %d, %Y", "%B %d, %Y"):
        try:
            dt = datetime.strptime(txt[:20].strip(), fmt)
            return dt, dt.year
        except Exception:
            pass
    m_y = re.search(r"\b((?:19|20)\d{2})\b", txt)
    return None, (int(m_y.group(1)) if m_y else None)


def _mc_title_matches(cand_name: str, orig_name: str, page_name: str, is_redirect: bool = False) -> bool:
    if not page_name:
        return False
    if _names_match(cand_name, page_name) or _names_match(orig_name, page_name):
        return True
    if is_redirect:
        # Handle canonical compilation redirects such as "A Link to the Past / Four Swords"
        for sep in (" / ", "/", " + ", "+"):
            if sep in page_name:
                head = page_name.split(sep, 1)[0].strip()
                if head and (_names_match(cand_name, head) or _names_match(orig_name, head)):
                    return True
    return False


def fetch_mc_bundle(
    client: httpx.Client,
    en_name: str,
    release_year: int | None = None,
) -> list[dict[str, Any]]:
    """Fetch Metacritic critic Metascore AND user score from metacritic.com in a single request.

    - Tries exact slug first, then falls back to edition-stripped base title (e.g. Switch 2 Edition -> base game).
    - Uses final redirected slug for Nuxt user/critic review extraction.
    - Guards against unreleased future titles and remake-hijacked slugs: if the page release year is >= 5 years
      newer than `release_year` (e.g., 2023 RE4 Remake hijacking 2005/2014 Resident Evil 4), automatically
      discovers and fetches the classic year-tagged slug (e.g. `resident-evil-4-2005`).
    """
    gy = _parse_release_year(release_year, en_name)
    queue: list[tuple[str, str]] = []
    exact_slug = _slugify(en_name)
    if exact_slug:
        queue.append((en_name, exact_slug))
    base_name = _strip_edition_suffix(en_name)
    base_slug = _slugify(base_name) if base_name and base_name != en_name else ""
    if base_slug and len(base_slug) >= 4 and base_slug != exact_slug:
        queue.append((base_name, base_slug))

    if _host_blocked("www.metacritic.com"):
        return []
    visited: set[str] = set()
    future_cutoff = datetime.now() + timedelta(days=14)
    idx = 0
    while idx < len(queue) and idx < 8:
        cand_name, slug = queue[idx]
        idx += 1
        if not slug or slug in visited:
            continue
        visited.add(slug)
        url = f"https://www.metacritic.com/game/{slug}/"
        try:
            r = client.get(url, headers={"Accept-Language": "en-US,en;q=0.9"})
            _host_mark("www.metacritic.com", True)
            if r.status_code != 200:
                continue
            m_actual = re.search(r"/game/([^/?#]+)", str(r.url.path or ""))
            actual_slug = m_actual.group(1) if m_actual else slug
            is_redirect = actual_slug != slug
            page_url = f"https://www.metacritic.com/game/{actual_slug}/"

            out: list[dict[str, Any]] = []
            title_ok = False
            page_dt: datetime | None = None
            page_year: int | None = None
            ld_rejected = False
            for blob in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', r.text, re.S):
                try:
                    j = json.loads(blob)
                except Exception:
                    continue
                if not isinstance(j, dict):
                    continue
                if j.get("datePublished") and page_year is None:
                    page_dt, page_year = _parse_date_and_year(str(j.get("datePublished")))
                page_name = str(j.get("name") or "")
                if page_name and _mc_title_matches(cand_name, en_name, page_name, is_redirect):
                    title_ok = True
                ag = j.get("aggregateRating")
                if ag and ag.get("ratingValue") is not None:
                    if page_name and not _mc_title_matches(cand_name, en_name, page_name, is_redirect):
                        ld_rejected = True
                        break
                    title_ok = True
                    sc = float(ag["ratingValue"])
                    if 1 <= sc <= 100:
                        out.append({
                            "source": "mc_critic",
                            "score100": sc,
                            "count": int(ag.get("reviewCount") or 0),
                            "method": "scrape",
                            "raw": str(int(round(sc))),
                            "label": "Metascore",
                            "url": page_url,
                        })
                        break
            if ld_rejected:
                continue

            # Parse __NUXT_DATA__ for releaseDate, Metacritic User Score, and related classic slugs
            arr: list[Any] | None = None
            m_nuxt = re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', r.text, re.S)
            if m_nuxt:
                try:
                    parsed_arr = json.loads(m_nuxt.group(1))
                    if isinstance(parsed_arr, list):
                        arr = parsed_arr
                except Exception:
                    arr = None

            def _res_val(val: Any) -> Any:
                return arr[val] if (arr is not None and isinstance(val, int) and 0 <= val < len(arr)) else val

            if arr is not None:
                for item in arr[:120]:
                    if isinstance(item, dict) and item.get("slug") is not None:
                        it_slug = str(_res_val(item["slug"]) or "")
                        if it_slug in (actual_slug, slug):
                            if not title_ok and item.get("title") is not None:
                                t_str = str(_res_val(item["title"]) or "")
                                if _mc_title_matches(cand_name, en_name, t_str, is_redirect):
                                    title_ok = True
                            if page_year is None and item.get("releaseDate") is not None:
                                page_dt, page_year = _parse_date_and_year(str(_res_val(item["releaseDate"]) or ""))
                            break

            # Guard 1: reject phantom scores for unreleased future games
            if page_dt is not None and page_dt > future_cutoff:
                continue

            # Guard 2: remake hijacked canonical slug (page is >= 5 years newer than the game's release year).
            # Exempt pre-Metacritic retro games (<= 1996) whose only MC page is a classic GBA/DS/VC port (<= 2010).
            if gy is not None and page_year is not None and (page_year - gy) >= 5 and not (gy <= 1996 and page_year <= 2010):
                classic_hits: list[tuple[int, str]] = []
                base_prefix = re.sub(r"-\d{4}$", "", actual_slug)
                pat = re.compile(rf"/game/({re.escape(base_prefix)}-(\d{{4}}))(?:[/?\"']|$)")
                for m_cl in pat.finditer(r.text):
                    c_slug, c_yr = m_cl.group(1), int(m_cl.group(2))
                    if c_yr <= gy + 1 and c_slug not in visited:
                        classic_hits.append((abs(gy - c_yr), c_slug))
                classic_hits.sort(key=lambda x: x[0])
                seen_cl: set[str] = set()
                for _, c_slug in classic_hits:
                    if c_slug not in seen_cl:
                        seen_cl.add(c_slug)
                        queue.append((cand_name, c_slug))
                yr_slug = f"{base_prefix}-{gy}"
                if yr_slug not in visited and yr_slug not in seen_cl:
                    queue.append((cand_name, yr_slug))
                continue

            if arr is not None and title_ok:
                user_prefix = f"/game/{actual_slug}/user-reviews/"
                critic_prefix = f"/game/{actual_slug}/critic-reviews/"
                has_critic = any(x["source"] == "mc_critic" for x in out)
                has_user = False
                for item in arr:
                    if not isinstance(item, dict) or "reviewCount" not in item or "max" not in item:
                        continue
                    u_str = str(_res_val(item.get("url")) or "")
                    mx = _res_val(item.get("max"))
                    sc_v = _res_val(item.get("score"))
                    rc_v = _res_val(item.get("reviewCount"))
                    if not isinstance(sc_v, (int, float)) or not isinstance(rc_v, (int, float)):
                        continue
                    if not has_critic and mx == 100 and u_str.startswith(critic_prefix) and 1 <= float(sc_v) <= 100:
                        out.append({
                            "source": "mc_critic",
                            "score100": float(sc_v),
                            "count": int(rc_v),
                            "method": "scrape",
                            "raw": str(int(round(float(sc_v)))),
                            "label": "Metascore",
                            "url": page_url,
                        })
                        has_critic = True
                    elif not has_user and mx == 10 and u_str.startswith(user_prefix) and 0.5 <= float(sc_v) <= 10.0 and int(rc_v) >= 10:
                        out.append({
                            "source": "mc_user",
                            "score100": round(float(sc_v) * 10.0, 1),
                            "count": int(rc_v),
                            "method": "scrape",
                            "raw": f"{float(sc_v):.1f}",
                            "label": f"{int(rc_v):,} 人评分",
                            "url": f"https://www.metacritic.com{user_prefix}",
                        })
                        has_user = True
                    if has_critic and has_user:
                        break
            if out:
                return out
        except (httpx.TransportError, httpx.TimeoutException):
            _host_mark("www.metacritic.com", False)
            if _host_blocked("www.metacritic.com"):
                return []
            continue
        except Exception:
            continue
    return []


def fetch_mc_page(client: httpx.Client, en_name: str, release_year: int | None = None) -> dict[str, Any] | None:
    """metacritic.com critic Metascore + review count (backward-compatible single-dict wrapper)."""
    for rec in fetch_mc_bundle(client, en_name, release_year=release_year):
        if rec.get("source") == "mc_critic":
            return rec
    return None


def fetch_xbox(client: httpx.Client, en_name: str) -> dict[str, Any] | None:
    if not en_name or not re.search(r"[A-Za-z]", en_name):
        return None
    try:
        d = _get_json(client, "https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest",
                      params={"market": "US", "languages": "en-US", "query": en_name, "productFamilyNames": "Games"})
        cands: list[tuple[str, str]] = []
        for rs in (d or {}).get("Results") or []:
            for p in rs.get("Products") or []:
                if p.get("ProductId") and _names_match(en_name, str(p.get("Title") or "")):
                    cands.append((p["ProductId"], str(p.get("Title") or "")))
        if not cands:
            return None
        cands.sort(key=lambda x: (0 if "standard" in x[1].lower() else 1, len(x[1])))
        pid = cands[0][0]
        d2 = _get_json(client, "https://displaycatalog.mp.microsoft.com/v7.0/products", params={"bigIds": pid, "market": "US", "languages": "en-US"})
        mp = ((((d2 or {}).get("Products") or [{}])[0].get("MarketProperties")) or [{}])[0]
        best = None
        for u in mp.get("UsageData") or []:
            if u.get("AggregateTimeSpan") == "AllTime":
                best = u
        if not best or not best.get("RatingCount"):
            return None
        avg, cnt = float(best.get("AverageRating") or 0), int(best.get("RatingCount") or 0)
        return {"source": "xbox_store", "score100": round(avg * 20, 1), "count": cnt, "method": "api",
                "raw": f"★{avg:.1f}", "label": f"{cnt:,} 人评分", "url": f"https://www.xbox.com/en-US/games/store/p/{pid}"}
    except Exception:
        return None


_BGM_CONSOLE_TAG_ALIASES: dict[str, tuple[str, ...]] = {
    "PS1": ("ps", "ps1", "psx", "playstation"),
    "PS2": ("ps2", "playstation 2"),
    "PS3": ("ps3", "playstation 3"),
    "PS4": ("ps4", "playstation 4"),
    "PS5": ("ps5", "playstation 5"),
    "PSP": ("psp",),
    "PSV": ("psv", "psvita", "vita"),
    "SS": ("ss", "saturn", "sega saturn"),
    "DC": ("dc", "dreamcast"),
    "FC": ("fc", "nes", "fds", "famicom"),
    "SFC": ("sfc", "snes", "super famicom"),
    "MD": ("md", "megadrive", "genesis"),
    "GBA": ("gba", "game boy advance"),
    "GB / GBC": ("gb", "gbc", "game boy"),
    "NDS": ("nds", "ds"),
    "3DS": ("3ds",),
    "N64": ("n64",),
    "NGC": ("ngc", "gc", "gamecube"),
    "WII": ("wii",),
    "WII U": ("wiiu", "wii u"),
    "街机 ARCADE": ("arc", "arcade", "街机", "neogeo", "mvs", "cps1", "cps2", "naomi"),
    "SWITCH / NS2": ("ns", "switch", "ns2", "switch 2", "nintendo switch"),
    "SWITCH": ("ns", "switch", "nintendo switch"),
    "NS2": ("ns2", "switch 2", "ns", "switch"),
}
_BGM_RETRO_MAX_YEAR: dict[str, int] = {
    "FC": 1998, "SFC": 2002, "MD": 1999, "GB / GBC": 2004,
    "GBA": 2010, "NDS": 2016, "3DS": 2022, "PS1": 2007,
    "PS2": 2015, "PSP": 2017, "SS": 2002, "DC": 2009,
    "NGC": 2009, "N64": 2004, "WII": 2018, "街机 ARCADE": 2018,
}
_BGM_ALL_HW_TAGS: frozenset[str] = frozenset({
    "pc", "windows", "mac", "linux", "web", "ios", "android", "手游", "mobile",
    "ps", "ps1", "psx", "ps2", "ps3", "ps4", "ps5", "psp", "psv", "psvita",
    "ss", "saturn", "dc", "dreamcast", "fc", "nes", "fds", "sfc", "snes", "md", "megadrive", "genesis",
    "gb", "gbc", "gba", "nds", "ds", "3ds", "n64", "ngc", "gc", "wii", "wiiu", "ns", "switch", "ns2",
    "xbox", "xbox360", "x360", "xboxone", "xsx", "arc", "arcade", "街机", "pce", "msx", "3do", "pc-98", "pc98",
}) | frozenset(a for vals in _BGM_CONSOLE_TAG_ALIASES.values() for a in vals)

_BGM_NINTENDO_CLASSIC_FAMILY: frozenset[str] = frozenset({
    "fc", "nes", "fds", "famicom", "sfc", "snes", "super famicom",
    "gb", "gbc", "game boy", "gba", "game boy advance", "nds", "ds", "3ds",
    "n64", "ngc", "gc", "gamecube", "wii", "pc", "windows",
})
_BGM_PS_CLASSIC_FAMILY: frozenset[str] = frozenset({
    "ps", "ps1", "psx", "playstation", "ps2", "playstation 2", "ps3", "playstation 3",
    "psp", "psv", "psvita", "vita", "pc", "windows",
})
_BGM_SEGA_CLASSIC_FAMILY: frozenset[str] = frozenset({
    "md", "megadrive", "genesis", "ss", "saturn", "sega saturn", "dc", "dreamcast",
    "arc", "arcade", "街机", "neogeo", "pc", "windows",
})


def _bgm_item_compatible(
    it: dict[str, Any],
    platform: str = "",
    sub_platform: str = "",
    release_year: Any = None,
) -> bool:
    """Reject obvious cross-platform / cross-era Bangumi collisions (e.g., PS1 game matching 2018 PC RPGMaker indie)."""
    sub_u = str(sub_platform or "").strip().upper()
    plat_u = str(platform or "").strip().upper()
    is_retro = platform in ("模拟器", "掌机实机") or (sub_u in _BGM_RETRO_MAX_YEAR)

    # Parse Bangumi subject year
    bgm_yr: int | None = None
    m_yr = re.match(r"(\d{4})", str(it.get("date") or "").strip())
    if m_yr:
        bgm_yr = int(m_yr.group(1))

    # Extract explicit hardware tags from Bangumi meta_tags + top tags
    raw_tags: list[str] = [str(x).strip().lower() for x in (it.get("meta_tags") or []) if str(x).strip()]
    for t in (it.get("tags") or [])[:10]:
        if isinstance(t, dict) and t.get("name"):
            raw_tags.append(str(t["name"]).strip().lower())
    hw_tags = {t for t in raw_tags if t in _BGM_ALL_HW_TAGS}

    target_key = sub_u if sub_u in _BGM_CONSOLE_TAG_ALIASES else (plat_u if plat_u in _BGM_CONSOLE_TAG_ALIASES else "")
    target_aliases = _BGM_CONSOLE_TAG_ALIASES.get(target_key, ())
    has_target_hw = bool(target_aliases and (hw_tags & set(target_aliases)))

    # 1. Retro console max-era guard: a PS1/SS/FC/SFC/DC/MD/GBA game cannot match a brand-new modern indie years after hardware died
    if is_retro and sub_u in _BGM_RETRO_MAX_YEAR and bgm_yr is not None:
        if bgm_yr > _BGM_RETRO_MAX_YEAR[sub_u] and not has_target_hw:
            return False

    # 2. Explicit hardware conflict guard: if Bangumi explicitly lists hardware platforms and NONE overlap with retro console
    if is_retro and target_aliases and hw_tags and not has_target_hw:
        # Allow classic cross-platform port families when Bangumi year fits within the console's retro era
        gy_check = _parse_release_year(release_year)
        year_ok = (
            bgm_yr is not None
            and bgm_yr <= _BGM_RETRO_MAX_YEAR.get(sub_u, 2025)
            and (gy_check is None or (bgm_yr - gy_check) < 8)
        )
        arcade_compat = bool(
            sub_u in ("SS", "DC", "PS1", "PS2", "FC", "SFC", "MD", "NGC", "街机 ARCADE")
            and (hw_tags & {"arc", "arcade", "街机", "neogeo", "ss", "dc", "ps", "ps1", "ps2", "fc", "sfc", "md", "nes", "snes"})
        )
        family_compat = bool(
            year_ok and (
                (sub_u in ("FC", "SFC", "GB / GBC", "GBA", "NDS", "3DS", "N64", "NGC", "WII") and (hw_tags & _BGM_NINTENDO_CLASSIC_FAMILY))
                or (sub_u in ("PS1", "PS2", "PS3", "PSP", "PSV") and (hw_tags & _BGM_PS_CLASSIC_FAMILY))
                or (sub_u in ("MD", "SS", "DC") and (hw_tags & _BGM_SEGA_CLASSIC_FAMILY))
            )
        )
        if not arcade_compat and not family_compat:
            return False

    # 3. Release year consistency when both sides know year and hardware isn't explicitly matched
    gy = _parse_release_year(release_year)
    if gy is not None and bgm_yr is not None and not has_target_hw:
        # Retro target matching much newer unrelated game, or modern PS4/PS5/Switch original matching ancient unrelated PC-98/1980s title
        if is_retro and (bgm_yr - gy) >= 8:
            return False
        if not is_retro and abs(bgm_yr - gy) >= 15 and (hw_tags & {"pc-98", "pc98", "msx", "fc", "nes"}):
            return False
    return True


def fetch_bangumi(
    client: httpx.Client,
    names: list[str],
    min_votes: int = 3,
    platform: str = "",
    sub_platform: str = "",
    release_year: Any = None,
) -> dict[str, Any] | None:
    expanded: list[str] = []
    for raw_n in names:
        clean = _clean_title_chars(str(raw_n or ""))
        if not clean:
            continue
        if clean not in expanded:
            expanded.append(clean)
        stripped = _strip_edition_suffix(clean)
        if stripped and stripped != clean and len(stripped) >= 2 and stripped not in expanded:
            expanded.append(stripped)
    dedup_kw = expanded[:6]
    fallback_bgm: dict[str, Any] | None = None
    for kw in dedup_kw:
        try:
            r = client.post("https://api.bgm.tv/v0/search/subjects?limit=6", json={"keyword": kw, "filter": {"type": [4]}},
                            headers={"User-Agent": "ZeldaBreath/GameChronicle (https://github.com/ZeldaBreath/GameChronicle)"})
            if r.status_code != 200:
                continue
            for it in (r.json() or {}).get("data") or []:
                rt = it.get("rating") or {}
                if min_votes > 0 and (not rt.get("score") or int(rt.get("total") or 0) < min_votes):
                    continue
                if min_votes == 0 and not (it.get("summary") or rt.get("score")):
                    continue
                if not any(_names_match(n, str(it.get(k) or "")) for n in dedup_kw if n for k in ("name", "name_cn")):
                    continue
                if not _bgm_item_compatible(it, platform=platform, sub_platform=sub_platform, release_year=release_year):
                    continue
                sc, tot = float(rt.get("score") or 0.0), int(rt.get("total") or 0)
                orig = str(it.get("name") or "").strip()
                summary_txt = str(it.get("summary") or "").strip()
                bgm_en = orig if (orig and re.search(r"[A-Za-z]", orig) and not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", orig)) else ""
                rec = {"source": "bangumi", "score100": round(sc * 10, 1) if sc > 0 else None, "count": tot, "method": "api",
                       "raw": f"{sc:.1f}" if sc > 0 else "", "label": f"{tot:,} 人评分" if tot else "",
                       "url": f"https://bgm.tv/subject/{it.get('id')}",
                       "_tags": it.get("tags") if isinstance(it.get("tags"), list) else [], "_en_name": bgm_en,
                       "_summary": summary_txt,
                       "_aliases": [x for x in (orig, str(it.get("name_cn") or "").strip()) if x]}
                if min_votes == 0 and len(summary_txt) < 28:
                    if fallback_bgm is None:
                        fallback_bgm = rec
                    continue
                return rec
        except Exception:
            continue
    return fallback_bgm


def fetch_backloggd(
    client: httpx.Client,
    en_name: str,
    release_year: int | None = None,
) -> dict[str, Any] | None:
    """Backloggd (IGDB-backed gamer community) 5-star rating — great coverage for retro, arcade & modern titles.

    Handles year-tagged names (e.g. 'Resident Evil 4 (2005)' -> 'resident-evil-4') and automatically probes
    `--1` / `--2` duplicate-title disambiguation pages (e.g. 'Hades (2020)' at `hades--1`, 'RE4 (2023)' at
    `resident-evil-4--1`) when the canonical slug has no ratings or belongs to a different release era.
    """
    gy = _parse_release_year(release_year, en_name)
    cands: list[tuple[str, str]] = []
    seen_slugs: set[str] = set()

    def _add_cand(nm: str) -> None:
        sl = _slugify(nm)
        if sl and len(sl) >= 2 and sl not in seen_slugs:
            seen_slugs.add(sl)
            cands.append((nm, sl))

    # Backloggd rarely puts "(YYYY)" in its slug — try year-stripped slug first when year tag is in title
    no_yr_name = re.sub(r"\s*\(\d{4}\)\s*", " ", en_name or "").strip()
    if no_yr_name and no_yr_name != (en_name or "").strip():
        _add_cand(no_yr_name)
    _add_cand(en_name)
    base_name = _strip_edition_suffix(no_yr_name or en_name)
    if base_name and len(_slugify(base_name)) >= 4:
        _add_cand(base_name)

    if _host_blocked("www.backloggd.com"):
        return None

    def _probe_slug(cand_name: str, slug: str) -> tuple[dict[str, Any] | None, int | None, bool]:
        url = f"https://www.backloggd.com/games/{slug}/"
        try:
            r = client.get(url, headers={"Accept-Language": "en-US,en;q=0.9"})
            _host_mark("www.backloggd.com", True)
            if r.status_code != 200:
                return None, None, False
            m_title = re.search(r"<h1[^>]*class=\"[^\"]*game-title[^\"]*\"[^>]*>(.*?)</h1>", r.text, re.I | re.S)
            if not m_title:
                m_title = re.search(r"<title>\s*(.*?)\s*(?:(?:\||-|\u2014)\s*Backloggd)?\s*</title>", r.text, re.I | re.S)
            page_title = re.sub(r"<[^>]+>", "", m_title.group(1)).strip() if m_title else ""
            if "game not found" in page_title.lower():
                return None, None, False
            if page_title and not (_names_match(cand_name, page_title) or _names_match(en_name, page_title)) and _canon(cand_name) not in _canon(page_title):
                return None, None, False
            m_py = re.search(r"\((\d{4})\)", page_title)
            page_yr = int(m_py.group(1)) if m_py else None
            m_sc = re.search(r'"ratingValue"\s*:\s*"?([\d.]+)"?', r.text) or re.search(r'id="score"[^>]*>\s*([\d.]+)', r.text)
            if not m_sc:
                return None, page_yr, True  # valid title page but unrated (e.g. Hades 1995) -> worth probing --1
            stars = float(m_sc.group(1))
            if not (0.5 <= stars <= 5.0):
                return None, page_yr, True
            m_cnt = re.search(r'"ratingCount"\s*:\s*"?(\d+)"?', r.text) or re.search(r'([\d,]+)\s*ratings', r.text, re.I)
            cnt = int(m_cnt.group(1).replace(",", "")) if m_cnt else 0
            if cnt < 5:
                return None, page_yr, True
            return {
                "source": "backloggd",
                "score100": round(stars * 20.0, 1),
                "count": cnt,
                "method": "scrape",
                "raw": f"★{stars:.2f}",
                "label": f"{cnt:,} 位玩家",
                "url": url,
            }, page_yr, True
        except (httpx.TransportError, httpx.TimeoutException):
            _host_mark("www.backloggd.com", False)
            return None, None, False
        except Exception:
            return None, None, False

    fallback_rec: dict[str, Any] | None = None
    for cand_name, slug in cands:
        if _host_blocked("www.backloggd.com"):
            return None
        rec, page_yr, matched_page = _probe_slug(cand_name, slug)
        if rec is not None:
            # Reject if page is a much newer remake (>= 5 years newer than game's release_year)
            if gy is not None and page_yr is not None and (page_yr - gy) >= 5:
                pass  # try disambiguation variants below
            elif gy is not None and page_yr is not None and gy >= 2018 and (gy - page_yr) >= 12:
                # Possible modern remake/reboot sharing title with an older game; keep as fallback and probe --1/--2
                if fallback_rec is None:
                    fallback_rec = rec
            else:
                return rec
        # Probe Backloggd duplicate-title variants (--1, --2) only when the canonical page actually existed (unrated or year-mismatched)
        if matched_page:
            best_alt: tuple[int, dict[str, Any]] | None = None
            for suf in ("--1", "--2"):
                if _host_blocked("www.backloggd.com"):
                    break
                alt_rec, alt_yr, alt_ok = _probe_slug(cand_name, f"{slug}{suf}")
                if not alt_ok:
                    break  # no further numbered variants
                if alt_rec is None:
                    continue
                if gy is not None and alt_yr is not None and (alt_yr - gy) >= 5:
                    continue
                if gy is None or alt_yr is None:
                    return alt_rec
                dist = abs(gy - alt_yr)
                if dist <= 3:
                    return alt_rec
                if best_alt is None or dist < best_alt[0]:
                    best_alt = (dist, alt_rec)
            if best_alt is not None:
                return best_alt[1]
    return fallback_rec


_LB_PLAT_HINTS: dict[str, tuple[str, ...]] = {
    "SS": ("saturn",), "DC": ("dreamcast",), "PS1": ("playstation",), "PS2": ("playstation 2",),
    "PS3": ("playstation 3",), "PS4": ("playstation 4",), "PS5": ("playstation 5",),
    "PSP": ("psp",), "PSV": ("playstation vita", "vita"),
    "N64": ("nintendo 64",), "NGC": ("gamecube",),
    "WII": ("wii",), "WII U": ("wii u",), "SFC": ("super nintendo", "snes"), "FC": ("nintendo entertainment", "nes"),
    "MD": ("genesis", "mega drive"), "GBA": ("game boy advance",), "GB / GBC": ("game boy",),
    "NDS": ("nintendo ds",), "3DS": ("3ds",), "街机 ARCADE": ("arcade",),
    "XBOX / 360": ("xbox 360", "xbox"), "XBOX 360": ("xbox 360",),
    "SWITCH / NS2": ("nintendo switch",), "SWITCH": ("nintendo switch",), "NS2": ("nintendo switch",),
    "PLAYSTATION": ("playstation 5", "playstation 4", "playstation 3", "playstation vita"),
}
_LB_SUB_EDITION_RE = re.compile(
    r"\b(?:ultimate|definitive|complete|goty|game\s+of\s+the\s+year|deluxe|special|collector'?s|gold|standard|limited|remastered|remake|anniversary|director'?s\s+cut)\b",
    re.IGNORECASE,
)


def _lb_plat_matches(pl_low: str, plat_hints: tuple[str, ...], sub_u: str, plat_u: str) -> bool:
    """Word-boundary & exclusion-aware LaunchBox platform matcher (prevents 'nes' in 'genesis', PS1 matching PS2-PS5, etc.)."""
    if not pl_low or not plat_hints:
        return False
    if sub_u == "PS1" and any(x in pl_low for x in ("playstation 2", "playstation 3", "playstation 4", "playstation 5", "vita", "psp", "portable")):
        return False
    if sub_u == "WII" and "wii u" in pl_low:
        return False
    if sub_u in ("GB / GBC", "GB", "GBC") and "advance" in pl_low:
        return False
    if sub_u == "FC" and ("super" in pl_low or "genesis" in pl_low):
        return False
    if sub_u in ("XBOX", "XBOX 360", "360") and ("xbox one" in pl_low or "series" in pl_low):
        return False
    if plat_u == "PLAYSTATION" and sub_u not in ("PS1", "PS2", "PS3", "PSP", "PSV"):
        return any(re.search(rf"(?<![a-z0-9]){re.escape(h)}(?![a-z0-9])", pl_low) for h in ("playstation 4", "playstation 5", "ps4", "ps5"))
    return any(re.search(rf"(?<![a-z0-9]){re.escape(h)}(?![a-z0-9])", pl_low) for h in plat_hints)
_LB_RETRO_SUBS: frozenset[str] = frozenset({
    "SS", "DC", "PS1", "PS2", "PS3", "PSP", "PSV", "N64", "NGC", "WII", "WII U",
    "SFC", "FC", "MD", "GBA", "GB / GBC", "NDS", "3DS", "街机 ARCADE", "XBOX / 360", "XBOX 360",
})
_LB_VINTAGE_COMPUTER_PLATS: tuple[str, ...] = (
    "apple ii", "ms-dos", "commodore", "atari 2600", "atari 800", "atari st",
    "zx spectrum", "amiga", "amstrad", "bbc micro", "trs-80", "pc-98", "pc-88", "sharp x68000", "fm towns",
)


def _is_retro_platform(platform: str, sub_platform: str = "") -> bool:
    """True only for genuine retro emulators / handhelds / legacy hardware (NOT modern PS5/PS4/XSX/NS2 sub-platforms)."""
    return platform in ("模拟器", "掌机实机") or (sub_platform.strip().upper() in _LB_RETRO_SUBS)


_LB_SEM = threading.Semaphore(2)


def fetch_launchbox(
    client: httpx.Client,
    en_name: str,
    sub_platform: str = "",
    platform: str = "",
    release_year: Any = None,
) -> dict[str, Any] | None:
    """LaunchBox GamesDB — authoritative retro/console database with strict title & platform/era validation."""
    q = (en_name or "").strip()
    if not q or not re.search(r"[A-Za-z]", q):
        return None
    if _host_blocked("gamesdb.launchbox-app.com"):
        return None
    # Strip parenthetical region tags or long subtitle prefixes for cleaner search
    clean_q = re.sub(r"\([^)]*\)|\[[^\]]*\]", "", q).strip()
    if " - " in clean_q and len(clean_q) > 26:
        # e.g. "Senkutsu Katsuryu Taisen - Chaos Seed" -> try full title first, then clean subtitle only if not an edition tag
        sub_part = clean_q.split(" - ", 1)[1].strip()
        if not _LB_SUB_EDITION_RE.search(sub_part) and _canon(sub_part) not in _TOLERATED_CANON_SUFFIXES and len(sub_part) >= 8:
            queries = [clean_q, sub_part]
        else:
            queries = [clean_q]
    else:
        queries = [clean_q]

    import urllib.parse as _up
    sub_u = (sub_platform or "").strip().upper()
    plat_u = (platform or "").strip().upper()
    plat_hints = _LB_PLAT_HINTS.get(sub_u) or _LB_PLAT_HINTS.get(plat_u) or ()
    is_console_target = bool(sub_u in _LB_RETRO_SUBS or plat_u in ("PLAYSTATION", "SWITCH / NS2", "XBOX / XGP", "XBOX 主机") or sub_u in ("PS4", "PS5", "SWITCH", "NS2"))
    is_modern_console = bool(sub_u in ("PS4", "PS5", "SWITCH", "NS2", "XBOX ONE", "XSX") or (plat_u in ("PLAYSTATION", "SWITCH / NS2") and sub_u not in _LB_RETRO_SUBS))
    gy = _parse_release_year(release_year, en_name)

    for cand_q in queries:
        if len(cand_q) < 2 or _host_blocked("gamesdb.launchbox-app.com"):
            continue
        try:
            with _LB_SEM:
                r = client.get(f"https://gamesdb.launchbox-app.com/games/results/{_up.quote(cand_q)}")
            if r.status_code in (403, 429, 503):
                _host_mark("gamesdb.launchbox-app.com", False)
                return None
            if r.status_code != 200:
                continue
            _host_mark("gamesdb.launchbox-app.com", True)
            links = list(dict.fromkeys(re.findall(r'href="(/games/details/\d+-[^"]+)"', r.text)))
            if not links:
                continue
            # Inspect up to top 6 candidate detail pages to find an exact title & platform match
            best_hit: dict[str, Any] | None = None
            for lk in links[:6]:
                if _host_blocked("gamesdb.launchbox-app.com"):
                    break
                url = "https://gamesdb.launchbox-app.com" + lk
                with _LB_SEM:
                    rd = client.get(url)
                if rd.status_code in (403, 429, 503):
                    _host_mark("gamesdb.launchbox-app.com", False)
                    break
                if rd.status_code != 200:
                    continue
                m = re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', rd.text, re.S)
                if not m:
                    continue
                arr = json.loads(m.group(1))
                obj = next((x for x in arr[:45] if isinstance(x, dict) and ("communityRating" in x or "overview" in x)), None)
                if not obj:
                    continue

                def _rv(key: str) -> Any:
                    v = obj.get(key)
                    return arr[v] if isinstance(v, int) and 0 <= v < len(arr) else v

                gname = str(_rv("name") or "").strip()
                if not gname:
                    continue
                # Strict title match only (never loose substring `in`, which let 'Radirgy' match 'Radirgy Noa' or 'Origins' match 'Red Alert 3'!)
                if not (_names_match(cand_q, gname) or _names_match(clean_q, gname) or _names_match(_strip_edition_suffix(clean_q), _strip_edition_suffix(gname))):
                    continue
                plat_obj = _rv("platform")
                plat_name = ""
                if isinstance(plat_obj, dict):
                    pn_idx = plat_obj.get("name")
                    plat_name = str(arr[pn_idx] if isinstance(pn_idx, int) and pn_idx < len(arr) else (pn_idx or "")).strip()
                pl_low = plat_name.lower()

                # Strict platform & era guards: reject Apple II / MS-DOS vintage collisions and cross-gen false matches
                if sub_u == "PS1" and any(x in pl_low for x in ("playstation 2", "playstation 3", "playstation 4", "playstation 5", "vita", "psp", "portable")):
                    continue
                plat_match = _lb_plat_matches(pl_low, plat_hints, sub_u, plat_u)
                if not plat_match and pl_low:
                    if is_console_target and any(vp in pl_low for vp in _LB_VINTAGE_COMPUTER_PLATS):
                        continue
                    # Modern console targets (PS4/PS5/Switch/NS2) must NOT fall back to unrelated ancient platforms
                    if is_modern_console and not any(x in pl_low for x in ("playstation 4", "playstation 5", "nintendo switch", "xbox one", "xbox series", "windows", "pc")):
                        continue
                    # Check release year mismatch when platform didn't match (e.g. 1989 DOS vs 2013 PS4, 1980 Apple II vs 1995 SS)
                    m_ry = re.match(r"(\d{4})", str(_rv("releaseDate") or "").strip())
                    lb_yr = int(m_ry.group(1)) if m_ry else None
                    if lb_yr is not None and gy is not None and abs(lb_yr - gy) >= 8:
                        continue
                    if is_modern_console and lb_yr is not None and lb_yr < 2005:
                        continue

                stars_raw = _rv("communityRating")
                votes_raw = _rv("totalVotes")
                overview = str(_rv("overview") or "").strip()
                stars = float(stars_raw) if isinstance(stars_raw, (int, float)) else 0.0
                votes = int(votes_raw) if isinstance(votes_raw, (int, float)) else 0
                rec = {
                    "source": "launchbox",
                    "score100": round(stars * 20.0, 1) if (0.5 <= stars <= 5.0 and votes >= 2) else None,
                    "count": votes,
                    "method": "scrape",
                    "raw": f"★{stars:.2f}" if stars else "",
                    "label": f"{votes} 人评分{(' · ' + plat_name) if plat_name else ''}",
                    "url": url,
                    "_overview": overview,
                    "_plat_match": plat_match,
                }
                if (
                    best_hit is None
                    or (plat_match and not best_hit.get("_plat_match"))
                    or (plat_match == best_hit.get("_plat_match") and rec["score100"] is not None and best_hit.get("score100") is None)
                    or (plat_match == best_hit.get("_plat_match") and rec["score100"] is not None and votes > best_hit.get("count", 0))
                    or (not plat_match and not best_hit.get("_plat_match") and best_hit.get("score100") is None and len(overview) > len(best_hit.get("_overview") or ""))
                ):
                    best_hit = rec
                if plat_match and rec["score100"] is not None and len(overview) >= 28:
                    break
            if best_hit and (best_hit["score100"] is not None or best_hit.get("_overview")):
                return best_hit
        except (httpx.TimeoutException, httpx.TransportError):
            _host_mark("gamesdb.launchbox-app.com", False)
            return None
        except Exception:
            continue
    return None


_IGDB_LOCK = threading.Lock()
_IGDB_TOKEN: dict[str, Any] = {"token": "", "exp": 0.0, "cid": ""}


def fetch_igdb(client: httpx.Client, settings: dict[str, Any], en_name: str, year: int | None) -> list[dict[str, Any]]:
    cid = str(settings.get("igdb_client_id") or "").strip()
    sec = str(settings.get("igdb_client_secret") or "").strip()
    if not cid or not sec or not en_name:
        return []
    try:
        with _IGDB_LOCK:
            if not _IGDB_TOKEN["token"] or _IGDB_TOKEN["cid"] != cid or time.time() > _IGDB_TOKEN["exp"]:
                r = client.post("https://id.twitch.tv/oauth2/token", params={"client_id": cid, "client_secret": sec, "grant_type": "client_credentials"})
                if r.status_code != 200:
                    return []
                j = r.json()
                _IGDB_TOKEN.update({"token": j.get("access_token", ""), "exp": time.time() + int(j.get("expires_in") or 3600) - 120, "cid": cid})
            tok = _IGDB_TOKEN["token"]
        q = f'search "{en_name.replace(chr(34), "")}"; fields name,slug,rating,rating_count,aggregated_rating,aggregated_rating_count,first_release_date; limit 6;'
        r = client.post("https://api.igdb.com/v4/games", content=q,
                        headers={"Client-ID": cid, "Authorization": f"Bearer {tok}", "Accept": "application/json"})
        if r.status_code != 200:
            return []
        for it in r.json() or []:
            if not _names_match(en_name, str(it.get("name") or "")):
                continue
            if year and it.get("first_release_date"):
                iy = datetime.fromtimestamp(int(it["first_release_date"])).year
                if abs(iy - int(year)) > 1:
                    continue
            url = f"https://www.igdb.com/games/{it.get('slug')}"
            out = []
            if it.get("aggregated_rating"):
                out.append({"source": "igdb_critic", "score100": round(float(it["aggregated_rating"]), 1), "count": int(it.get("aggregated_rating_count") or 0),
                            "method": "api", "raw": f"{float(it['aggregated_rating']):.0f}", "label": f"{int(it.get('aggregated_rating_count') or 0)} 家媒体", "url": url})
            if it.get("rating"):
                out.append({"source": "igdb_user", "score100": round(float(it["rating"]), 1), "count": int(it.get("rating_count") or 0),
                            "method": "api", "raw": f"{float(it['rating']):.0f}", "label": f"{int(it.get('rating_count') or 0)} 人评分", "url": url})
            return out
    except Exception:
        return []
    return []


def fetch_opencritic(client: httpx.Client, settings: dict[str, Any], en_name: str) -> dict[str, Any] | None:
    key = str(settings.get("opencritic_rapidapi_key") or "").strip()
    if not key or not en_name:
        return None
    hdr = {"X-RapidAPI-Key": key, "X-RapidAPI-Host": "opencritic-api.p.rapidapi.com"}
    try:
        r = client.get("https://opencritic-api.p.rapidapi.com/game/search", params={"criteria": en_name}, headers=hdr)
        if r.status_code != 200:
            return None
        hit = next((x for x in (r.json() or []) if _names_match(en_name, str(x.get("name") or ""))), None)
        if not hit:
            return None
        r2 = client.get(f"https://opencritic-api.p.rapidapi.com/game/{hit['id']}", headers=hdr)
        if r2.status_code != 200:
            return None
        j = r2.json() or {}
        sc = j.get("topCriticScore")
        if sc is None or float(sc) < 0:
            return None
        return {"source": "opencritic", "score100": round(float(sc), 1), "count": int(j.get("numTopCriticReviews") or 0), "method": "api",
                "raw": f"{float(sc):.0f}", "label": str(j.get("tier") or "Top Critic Average"),
                "url": f"https://opencritic.com/game/{hit['id']}/{j.get('url') or ''}".rstrip("/")}
    except Exception:
        return None


# =============================================================================
# Free Local Authoritative Scrapers: Wikipedia MediaWiki API + OpenCritic Page
# =============================================================================

WIKI_API_UA = f"GameChronicle/{APP_VERSION} (https://github.com/ZeldaBreath/GameChronicle; local personal game library)"

_WIKI_TITLE_SUFFIX_RE = re.compile(
    r"\s*\((?:\d{4}\s+)?(?:video\s+game|game|expansion|remake|series|franchise|film|tv\s+series|novel|manga|anime)\)\s*$",
    re.I,
)
_WIKI_TITLE_YEAR_RE = re.compile(r"\((\d{4})\s+(?:video\s+)?game\)", re.I)
_WIKI_REF_BLOCK_RE = re.compile(r"<ref\b[^>]*>.*?</ref>|<ref\b[^/]*/\s*>", re.I | re.S)
_WIKI_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
_WIKI_DLC_LINE_KEYWORDS = (
    "dlc", "expansion", "master trials", "shadow of the erdtree",
    "separate ways", "phantom liberty", "hearts of stone", "blood and wine",
    "burning shores", "frozen wilds", "torna", "future redeemed",
)


def _wiki_article_url(lang: str, page_title: str, anchor: str = "") -> str:
    encoded = quote(str(page_title or "").replace(" ", "_"), safe="/:@!$&'()*+,;=")
    return f"https://{lang}.wikipedia.org/wiki/{encoded}{anchor}"


def _strip_wiki_disambig(title: str) -> str:
    return _WIKI_TITLE_SUFFIX_RE.sub("", str(title or "").strip()).strip()


def _strip_named_templates(text: str, names_re: str) -> str:
    """Remove balanced `{{name|...}}` templates (including arbitrarily nested inner templates)."""
    s = str(text or "")
    pat = re.compile(rf"\{{\{{\s*(?:{names_re})\b", re.I)
    for _ in range(32):
        m = pat.search(s)
        if not m:
            break
        start = m.start()
        depth = 0
        i = start
        n = len(s)
        end = n
        while i < n - 1:
            two = s[i : i + 2]
            if two == "{{":
                depth += 1
                i += 2
                continue
            if two == "}}":
                depth -= 1
                i += 2
                if depth <= 0:
                    end = i
                    break
                continue
            i += 1
        s = s[:start] + " " + s[end:]
    return s


def _extract_balanced_template(wikitext: str, template_name_re: str, max_span: int = 18000) -> str:
    """Extract the first balanced `{{TemplateName ...}}` block from wikitext."""
    m = re.search(rf"\{{\{{\s*(?:{template_name_re})\b", wikitext, re.I)
    if not m:
        return ""
    start = m.start()
    limit = min(len(wikitext), start + max_span)
    depth = 0
    i = start
    while i < limit - 1:
        two = wikitext[i : i + 2]
        if two == "{{":
            depth += 1
            i += 2
            continue
        if two == "}}":
            depth -= 1
            i += 2
            if depth <= 0:
                return wikitext[start:i]
            continue
        i += 1
    return wikitext[start:limit]


def _extract_template_param(tpl_block: str, param_names: tuple[str, ...]) -> str:
    """Extract a top-level `| param = value` from a MediaWiki template block (handling nested `{{...}}` & `[[...]]`)."""
    if not tpl_block:
        return ""
    # Split top-level `|` delimiters inside the outer `{{ ... }}`
    inner = tpl_block[2:-2] if tpl_block.startswith("{{") and tpl_block.endswith("}}") else tpl_block
    inner_l = inner.lower()
    want = {p.lower() for p in param_names}
    depth_brace = 0
    depth_brack = 0
    in_ref = False
    segments: list[str] = []
    cur_start = 0
    i = 0
    n = len(inner)
    while i < n:
        if not in_ref and inner_l[i : i + 4] == "<ref":
            # Distinguish self-closing <ref .../> and malformed unclosed <ref ...> from paired <ref ...>...</ref>
            gt = inner.find(">", i)
            if gt != -1:
                if inner[gt - 1 : gt] != "/" and inner_l.find("</ref>", gt + 1) != -1:
                    in_ref = True
                i = gt + 1
                continue
        elif in_ref and inner_l[i : i + 6] == "</ref>":
            in_ref = False
            i += 6
            continue
        if not in_ref:
            two = inner[i : i + 2]
            if two == "{{":
                depth_brace += 1
                i += 2
                continue
            if two == "}}":
                depth_brace = max(0, depth_brace - 1)
                i += 2
                continue
            if two == "[[":
                depth_brack += 1
                i += 2
                continue
            if two == "]]":
                depth_brack = max(0, depth_brack - 1)
                i += 2
                continue
            if inner[i] == "|" and depth_brace == 0 and depth_brack == 0:
                segments.append(inner[cur_start:i])
                cur_start = i + 1
        i += 1
    segments.append(inner[cur_start:])

    for seg in segments[1:]:
        if "=" not in seg:
            continue
        k, v = seg.split("=", 1)
        if k.strip().lower() in want:
            return v.strip()
    return ""


def _clean_wiki_cell(raw: str) -> str:
    """Strip refs, HTML comments, nested footnote/citation templates, and wiki markup from a review cell value."""
    s = _WIKI_COMMENT_RE.sub("", str(raw or ""))
    s = _WIKI_REF_BLOCK_RE.sub("", s)
    # Remove arbitrarily nested footnote / citation templates like {{efn|...{{cite web|...}}}}
    s = _strip_named_templates(s, r"efn|efn-ua|note|refn|cite\s+[a-z]+|citation|sfn")
    # Unwrap simple formatting templates like {{ubl|a|b}} / {{plainlist|...}}
    s = re.sub(r"\{\{\s*(?:ubl|unbulleted\s+list|plainlist|flatlist)\s*\|", "\n", s, flags=re.I)
    s = s.replace("{{", " ").replace("}}", " ")
    # Replace wiki links [[Target|Label]] -> Label, [[Target]] -> Target
    s = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"'{2,5}", "", s)
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    return s.strip()


def _extract_first_url_for_host(raw: str, host_sub: str) -> str:
    m = re.search(rf"https?://[^\s|}}<>\"]*{re.escape(host_sub)}[^\s|}}<>\"]*", str(raw or ""), re.I)
    return m.group(0).rstrip(".,;])'\"") if m else ""


def _wiki_platform_hints(platform: str, sub_platform: str, en_name: str) -> list[str]:
    hints: list[str] = []
    p = f"{platform} {sub_platform}".lower()
    if any(k in p for k in ("steam", "windows", "epic", "gog", "pc", "ea", "ubisoft")):
        hints.extend(["pc", "win"])
    if "ps5" in p:
        hints.append("ps5")
    elif "ps4" in p:
        hints.append("ps4")
    elif "ps3" in p:
        hints.append("ps3")
    elif "ps2" in p:
        hints.append("ps2")
    elif "ps1" in p or "psx" in p:
        hints.extend(["ps1", "ps"])
    elif "playstation" in p:
        hints.extend(["ps5", "ps4"])
    if "ns2" in p or "switch 2" in p or "switch 2" in en_name.lower():
        hints.extend(["ns2", "switch 2"])
    elif "switch" in p:
        hints.extend(["ns", "switch"])
    if "xbox" in p:
        hints.extend(["xsxs", "xsx", "xone", "xbox"])
    low_en = en_name.lower()
    for ed_tok in ("royal", "golden", "reload", "rebirth", "remake", "remastered", "definitive", "complete", "tarnished"):
        if ed_tok in low_en:
            hints.insert(0, ed_tok)
    return hints


def _wiki_pick_10_score(raw: str, hints: list[str]) -> float | None:
    """Parse a 0-10 media score (IGN/GameSpot/Edge) from a Wikipedia review cell, honoring edition/platform hints."""
    cleaned = _clean_wiki_cell(raw)
    if not cleaned:
        return None
    lines = [ln.strip() for ln in re.split(r"[\n;|*]+", cleaned) if ln.strip()]
    candidates: list[tuple[int, float]] = []
    for ln in lines:
        low_ln = ln.lower()
        # Skip DLC / expansion lines unless the game itself is an expansion
        if any(k in low_ln for k in _WIKI_DLC_LINE_KEYWORDS) and not any(
            k in hints for k in ("dlc", "expansion")
        ):
            continue
        m = re.search(r"\b(\d{1,2}(?:\.\d{1,2})?)\s*/\s*(10|100|5)\b", ln)
        if not m:
            continue
        num = float(m.group(1))
        den = float(m.group(2))
        if den == 10 and 0.5 <= num <= 10.0:
            sc10 = num
        elif den == 100 and 5.0 <= num <= 100.0:
            sc10 = round(num / 10.0, 2)
        elif den == 5 and 0.5 <= num <= 5.0:
            sc10 = round(num * 2.0, 2)
        else:
            continue
        prio = 0
        for idx_h, h in enumerate(hints):
            if re.search(rf"\b{re.escape(h)}\b", low_ln):
                prio = max(prio, 100 - idx_h * 5)
        candidates.append((prio, sc10))
    if not candidates:
        return None
    candidates.sort(key=lambda x: -x[0])
    if candidates[0][0] > 0:
        return round(candidates[0][1], 1)
    # If multiple unhinted editions exist (e.g. original then Royal/remaster), take the first primary review score
    return round(candidates[0][1], 1)


def _wiki_pick_famitsu_40(raw: str, hints: list[str]) -> int | None:
    """Parse Famitsu /40 score (either `38/40` or 4-reviewer `10/10, 10/10, 10/10, 9/10` or `9/9/9/9`)."""
    cleaned = _clean_wiki_cell(raw)
    if not cleaned:
        return None
    lines = [ln.strip() for ln in re.split(r"[\n;|*]+", cleaned) if ln.strip()]
    candidates: list[tuple[int, int]] = []
    for ln in lines:
        low_ln = ln.lower()
        if any(k in low_ln for k in _WIKI_DLC_LINE_KEYWORDS) and not any(
            k in hints for k in ("dlc", "expansion")
        ):
            continue
        prio = 0
        for idx_h, h in enumerate(hints):
            if re.search(rf"\b{re.escape(h)}\b", low_ln):
                prio = max(prio, 100 - idx_h * 5)
        # Format A: 39/40
        m40 = re.search(r"\b([1-4]\d)\s*/\s*40\b", ln)
        if m40:
            val = int(m40.group(1))
            if 10 <= val <= 40:
                candidates.append((prio, val))
                continue
        # Format B: 4 x /10 scores like "10/10, 10/10, 10/10, 9/10"
        tens = re.findall(r"\b(10|[1-9])\s*/\s*10\b", ln)
        if len(tens) == 4:
            val = sum(int(x) for x in tens)
            if 10 <= val <= 40:
                candidates.append((prio, val))
                continue
        # Format C: compact "9/9/9/10" or "9, 9, 9, 10"
        m_quad = re.search(r"\b(10|[1-9])\s*[/,]\s*(10|[1-9])\s*[/,]\s*(10|[1-9])\s*[/,]\s*(10|[1-9])\b", ln)
        if m_quad:
            val = sum(int(m_quad.group(k)) for k in range(1, 5))
            if 10 <= val <= 40:
                candidates.append((prio, val))
                continue
    if not candidates:
        return None
    candidates.sort(key=lambda x: -x[0])
    return candidates[0][1]


def _wiki_pick_mc_100(raw: str, hints: list[str]) -> tuple[int, int] | None:
    """Parse Metacritic `96/100` (plus optional review count from `Based on N reviews`) from a Wikipedia cell."""
    cleaned = _clean_wiki_cell(raw)
    if not cleaned:
        return None
    lines = [ln.strip() for ln in re.split(r"[\n;|*]+", cleaned) if ln.strip()]
    candidates: list[tuple[int, int, int]] = []
    for ln in lines:
        low_ln = ln.lower()
        if any(k in low_ln for k in _WIKI_DLC_LINE_KEYWORDS) and not any(
            k in hints for k in ("dlc", "expansion")
        ):
            continue
        m_sc = re.search(r"\b(\d{2,3})\s*/\s*100\b", ln)
        if not m_sc:
            continue
        sc = int(m_sc.group(1))
        if not (10 <= sc <= 100):
            continue
        m_cnt = re.search(r"(\d{1,4})\s+(?:critic\s+)?reviews?", ln, re.I)
        cnt = int(m_cnt.group(1)) if m_cnt else 0
        prio = 0
        for idx_h, h in enumerate(hints):
            if re.search(rf"\b{re.escape(h)}\b", low_ln):
                prio = max(prio, 100 - idx_h * 5)
        candidates.append((prio, cnt, sc))
    if not candidates:
        return None
    candidates.sort(key=lambda x: (-x[0], -x[1], -x[2]))
    return candidates[0][2], candidates[0][1]


def fetch_opencritic_page(
    client: httpx.Client,
    oc_url: str,
    en_name: str = "",
    release_year: int | None = None,
    recommend_pct: int | None = None,
    fallback_count: int = 0,
) -> dict[str, Any] | None:
    """Free direct OpenCritic game page scraper using Schema.org VideoGame JSON-LD (zero API key / zero AI)."""
    url = str(oc_url or "").strip()
    m_id = re.search(r"https?://(?:www\.)?opencritic\.com/game/(\d+)(?:/([A-Za-z0-9_.-]+))?", url, re.I)
    if not m_id:
        return None
    gy = _parse_release_year(release_year, en_name)
    if gy is not None and gy < 2015:
        return None
    if _host_blocked("opencritic.com"):
        return None
    norm_url = f"https://opencritic.com/game/{m_id.group(1)}/{m_id.group(2) or ''}".rstrip("/")
    try:
        r = client.get(norm_url, headers={"Accept-Language": "en-US,en;q=0.9"})
        _host_mark("opencritic.com", True)
        if r.status_code != 200:
            return None
        for blob in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', r.text, re.S):
            try:
                j = json.loads(blob)
            except Exception:
                continue
            if not isinstance(j, dict) or j.get("@type") != "VideoGame":
                continue
            page_name = str(j.get("name") or "").strip()
            if en_name and page_name and not _mc_title_matches(_strip_edition_suffix(en_name), en_name, page_name, False):
                continue
            # Guard against remake/original collision via Schema.org datePublished when target year is known
            if gy is not None:
                m_dp = re.search(r"\b(19[789]\d|20[012]\d)\b", str(j.get("datePublished") or ""))
                if m_dp and abs(int(m_dp.group(1)) - gy) >= 5:
                    continue
            ag = j.get("aggregateRating")
            if not isinstance(ag, dict) or ag.get("ratingValue") is None:
                continue
            sc = float(ag["ratingValue"])
            if not (1 <= sc <= 100):
                continue
            cnt = int(ag.get("reviewCount") or ag.get("ratingCount") or fallback_count or 0)
            tier = "Mighty" if sc >= 84 else ("Strong" if sc >= 75 else ("Fair" if sc >= 66 else "Weak"))
            parts_lbl = [tier]
            if recommend_pct is not None and 0 <= recommend_pct <= 100:
                parts_lbl.append(f"{recommend_pct}% 推荐")
            elif cnt > 0:
                parts_lbl.append(f"{cnt} 家媒体")
            return {
                "source": "opencritic",
                "score100": round(sc, 1),
                "count": cnt,
                "method": "scrape",
                "raw": str(int(round(sc))),
                "label": " · ".join(parts_lbl),
                "url": norm_url,
            }
    except (httpx.TransportError, httpx.TimeoutException):
        _host_mark("opencritic.com", False)
    except Exception:
        pass
    return None


def fetch_wikipedia_en_title(client: httpx.Client, raw_name: str) -> tuple[str, list[str]]:
    """Discover official English title for a CJK/Japanese game name via free zh/ja Wikipedia langlinks (0 AI tokens)."""
    nm = _strip_edition_suffix(str(raw_name or "").strip())
    if len(nm) < 2:
        return "", []
    has_kana = bool(re.search(r"[\u3040-\u30ff]", nm))
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", nm))
    if not (has_kana or has_cjk):
        return "", []
    wiki_host = "ja.wikipedia.org" if (has_kana and not has_cjk) else "zh.wikipedia.org"
    if _host_blocked(wiki_host):
        return "", []
    try:
        q_params: dict[str, Any] = {
            "action": "query",
            "generator": "search",
            "gsrsearch": nm,
            "gsrlimit": 3,
            "prop": "langlinks|categories",
            "lllang": "en",
            "cllimit": 12,
            "redirects": 1,
            "format": "json",
        }
        if wiki_host == "zh.wikipedia.org":
            q_params["variant"] = "zh-cn"
        r = client.get(
            f"https://{wiki_host}/w/api.php",
            params=q_params,
            headers={"User-Agent": WIKI_API_UA},
        )
        _host_mark(wiki_host, True)
        if r.status_code != 200:
            return "", []
        q_obj = r.json().get("query") or {}
        pages = q_obj.get("pages") or {}
        if not pages:
            return "", []

        def _norm_cjk(s: str) -> str:
            return re.sub(r"[\s:：·\-—_~!！?？'\"《》「」『』（）()]+", "", _strip_wiki_disambig(s)).lower()

        q_norm = _norm_cjk(nm)
        # Sort by MediaWiki search relevance index (index=1 is top match)
        best: tuple[int, str, str] | None = None
        for p in pages.values():
            if not isinstance(p, dict) or p.get("missing") is not None:
                continue
            lls = p.get("langlinks") or []
            if not lls:
                continue
            en_raw = str(lls[0].get("*") or "").strip()
            en_clean = _strip_wiki_disambig(en_raw)
            if not en_clean or not re.search(r"[A-Za-z]", en_clean):
                continue
            local_t = str(p.get("title") or "")
            l_norm = _norm_cjk(local_t)
            cats = " ".join(str(c.get("title") or "") for c in (p.get("categories") or [])).lower()
            is_vg = (
                "video game" in en_raw.lower()
                or any(k in cats for k in ("游戏", "遊戲", "ゲーム", "playstation", "nintendo", "xbox", "steam"))
            )
            rank_idx = int(p.get("index") or 9)
            score = 0
            if l_norm == q_norm:
                score += 60
            elif q_norm in l_norm or l_norm in q_norm:
                score += 35
            elif rank_idx == 1 and is_vg and abs(len(l_norm) - len(q_norm)) <= 3:
                # Handles residual Simplified/Traditional character variants on zh.wikipedia top VG match
                score += 30
            if is_vg:
                score += 40
            if score >= 55 and (best is None or score > best[0]):
                best = (score, en_clean[:120], _strip_wiki_disambig(local_t))
        if best:
            aliases = [x for x in (best[1], best[2]) if x]
            return best[1], aliases
    except (httpx.TransportError, httpx.TimeoutException):
        _host_mark(wiki_host, False)
    except Exception:
        pass
    return "", []


def _score_wiki_game_page(
    page: dict[str, Any],
    en_name: str,
    base_name: str,
    target_year: int | None,
    is_redirect: bool = False,
) -> tuple[int, str, str]:
    """Validate & rank a Wikipedia EN page candidate so series pages / mods / wrong remakes are never matched."""
    if not isinstance(page, dict) or page.get("missing") is not None:
        return -1, "", ""
    title = str(page.get("title") or "").strip()
    revs = page.get("revisions") or []
    if not title or not revs:
        return -1, "", ""
    txt = str((revs[0].get("slots") or {}).get("main", {}).get("*") or "")
    if not txt:
        return -1, "", ""

    clean_t = _strip_wiki_disambig(title)
    title_matched = (
        _mc_title_matches(base_name, en_name, clean_t, False)
        or _mc_title_matches(en_name, en_name, clean_t, False)
    )
    if not title_matched:
        # Allow official Wikipedia redirects for expanded/definitive editions (e.g. "Persona 5 Royal" -> "Persona 5",
        # "Persona 4 Golden" -> "Persona 4"), while strictly rejecting unrelated redirects ("tModLoader" -> "Terraria")
        # and numbered sequels ("Game 2" -> "Game")!
        if is_redirect:
            base_low = re.sub(r"[^a-z0-9]+", " ", base_name.lower()).strip()
            clean_low = re.sub(r"[^a-z0-9]+", " ", clean_t.lower()).strip()
            if clean_low and len(clean_low) >= 4 and base_low.startswith(clean_low + " "):
                tail = base_low[len(clean_low) + 1 :].strip()
                if tail and not re.search(r"(?:^|\s)(?:\d+|ii|iii|iv|vi|vii|viii|ix|xi|xii)(?:\s|$)", tail):
                    title_matched = True
        if not title_matched:
            return -1, "", ""

    has_vgr = bool(re.search(r"\{\{\s*(?:Video game reviews|VG reviews)\b", txt, re.I))
    has_infobox_vg = bool(re.search(r"\{\{\s*Infobox video game\b", txt, re.I))
    cats = " ".join(str(c.get("title") or "") for c in (page.get("categories") or [])).lower()
    is_vg = has_vgr or has_infobox_vg or ("video games" in cats) or ("video game)" in title.lower())
    if not is_vg:
        return -1, "", ""

    # Remake / wrong-year guard
    page_year: int | None = None
    m_ty = _WIKI_TITLE_YEAR_RE.search(title)
    if m_ty:
        page_year = int(m_ty.group(1))
    elif has_infobox_vg:
        ib = _extract_balanced_template(txt, r"Infobox video game", max_span=5000)
        rel_p = _extract_template_param(ib, ("released", "release"))
        yrs = [int(y) for y in re.findall(r"\b(19[789]\d|20[012]\d)\b", rel_p)]
        if yrs:
            page_year = min(yrs)

    score = 0
    if has_vgr:
        score += 100
    if has_infobox_vg:
        score += 30
    if clean_t.lower() == en_name.lower():
        score += 25
    elif clean_t.lower() == base_name.lower():
        score += 18
    if target_year is not None and page_year is not None:
        diff = abs(page_year - target_year)
        if diff == 0:
            score += 30
        elif diff <= 2:
            score += 15
        elif diff >= 5:
            # Allow multi-generation remasters/ports on the original article ONLY if the title doesn't specify another year
            if m_ty is not None:
                return -1, "", ""
            # Check if target year appears in the article's release/port section
            if str(target_year) not in txt[:8000]:
                score -= 40
    return score, title, txt


def fetch_wikipedia_reviews(
    client: httpx.Client,
    en_name: str,
    release_year: int | None = None,
    platform: str = "",
    sub_platform: str = "",
) -> list[dict[str, Any]]:
    """Fetch verified IGN / GameSpot / Famitsu / Edge / OpenCritic / Metacritic scores from official Wikipedia EN API (0 AI tokens)."""
    en = str(en_name or "").strip()
    if len(en) < 2 or _host_blocked("en.wikipedia.org"):
        return []
    base = _strip_edition_suffix(en) or en
    gy = _parse_release_year(release_year, en)

    # Build up to 5 high-precision candidate page titles for a SINGLE batched MediaWiki API call
    cand_titles: list[str] = []
    def _add_c(t: str) -> None:
        t_c = t.strip()
        if t_c and t_c not in cand_titles:
            cand_titles.append(t_c)

    if gy is not None:
        _add_c(f"{base} ({gy} video game)")
    _add_c(f"{base} (video game)")
    _add_c(base)
    if en.lower() != base.lower():
        _add_c(f"{en} (video game)")
        _add_c(en)

    def _query_pages(titles_list: list[str]) -> tuple[str, str]:
        r = client.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "prop": "revisions|categories",
                "rvprop": "content",
                "rvslots": "main",
                "cllimit": 20,
                "redirects": 1,
                "format": "json",
                "titles": "|".join(titles_list[:6]),
            },
            headers={"User-Agent": WIKI_API_UA},
        )
        _host_mark("en.wikipedia.org", True)
        if r.status_code != 200:
            return "", ""
        q_obj = r.json().get("query") or {}
        pages = q_obj.get("pages") or {}
        redir_targets = {str(rd.get("to") or "").strip() for rd in (q_obj.get("redirects") or []) if isinstance(rd, dict)}
        best_sc, best_t, best_txt = -1, "", ""
        for p in pages.values():
            pt_raw = str((p or {}).get("title") or "").strip()
            sc, pt, txt = _score_wiki_game_page(p, en, base, gy, is_redirect=(pt_raw in redir_targets))
            if sc > best_sc:
                best_sc, best_t, best_txt = sc, pt, txt
        return (best_t, best_txt) if best_sc >= 80 else ("", "")

    page_title, wikitext = "", ""
    try:
        page_title, wikitext = _query_pages(cand_titles)
        if not wikitext:
            # Fallback: 1 search call with strict title pre-filtering before fetching content
            rs = client.get(
                "https://en.wikipedia.org/w/api.php",
                params={
                    "action": "query",
                    "list": "search",
                    "srsearch": f'"{base}" video game',
                    "srlimit": 4,
                    "format": "json",
                },
                headers={"User-Agent": WIKI_API_UA},
            )
            _host_mark("en.wikipedia.org", True)
            if rs.status_code == 200:
                matched_titles: list[str] = []
                for h in (rs.json().get("query") or {}).get("search") or []:
                    ht = str(h.get("title") or "").strip()
                    hc = _strip_wiki_disambig(ht)
                    if ht and (_mc_title_matches(base, en, hc, False) or _mc_title_matches(en, en, hc, False)):
                        matched_titles.append(ht)
                if matched_titles:
                    page_title, wikitext = _query_pages(matched_titles[:3])
    except (httpx.TransportError, httpx.TimeoutException):
        _host_mark("en.wikipedia.org", False)
        return []
    except Exception:
        return []

    if not wikitext:
        return []

    vgr = _extract_balanced_template(wikitext, r"Video game reviews|VG reviews", max_span=20000)
    if not vgr:
        return []

    wiki_url = _wiki_article_url("en", page_title, "#Reception")
    hints = _wiki_platform_hints(platform, sub_platform, en)
    out: list[dict[str, Any]] = []

    # 1. IGN (0-10)
    raw_ign = _extract_template_param(vgr, ("IGN",))
    if raw_ign:
        sc10 = _wiki_pick_10_score(raw_ign, hints)
        if sc10 is not None:
            out.append({
                "source": "ign",
                "score100": round(sc10 * 10.0, 1),
                "count": 1,
                "method": "scrape",
                "raw": f"{sc10:g}/10",
                "label": "IGN 评测",
                "url": _extract_first_url_for_host(raw_ign, "ign.com") or wiki_url,
            })

    # 2. GameSpot (0-10)
    raw_gs = _extract_template_param(vgr, ("GSpot", "GameSpot"))
    if raw_gs:
        sc10 = _wiki_pick_10_score(raw_gs, hints)
        if sc10 is not None:
            out.append({
                "source": "gamespot",
                "score100": round(sc10 * 10.0, 1),
                "count": 1,
                "method": "scrape",
                "raw": f"{sc10:g}/10",
                "label": "GameSpot 评测",
                "url": _extract_first_url_for_host(raw_gs, "gamespot.com") or wiki_url,
            })

    # 3. Famitsu (0-40)
    raw_fam = _extract_template_param(vgr, ("Fam", "Famitsu"))
    if raw_fam:
        sc40 = _wiki_pick_famitsu_40(raw_fam, hints)
        if sc40 is not None:
            out.append({
                "source": "famitsu",
                "score100": round(sc40 * 2.5, 1),
                "count": 4,
                "method": "scrape",
                "raw": f"{sc40}/40",
                "label": famitsu_tier_label(sc40),
                "url": _extract_first_url_for_host(raw_fam, "famitsu.com") or wiki_url,
            })

    # 4. Edge (0-10)
    raw_edge = _extract_template_param(vgr, ("Edge",))
    if raw_edge:
        sc10 = _wiki_pick_10_score(raw_edge, hints)
        if sc10 is not None:
            out.append({
                "source": "edge",
                "score100": round(sc10 * 10.0, 1),
                "count": 1,
                "method": "scrape",
                "raw": f"{sc10:g}/10",
                "label": "Edge 杂志评测",
                "url": wiki_url,
            })

    # 5. Metacritic Critic backup (0-100) — only wins if direct metacritic.com scrape missed or had fewer reviews
    raw_mc = _extract_template_param(vgr, ("MC", "Metacritic"))
    if raw_mc:
        mc_hit = _wiki_pick_mc_100(raw_mc, hints)
        if mc_hit is not None:
            mc_sc, mc_cnt = mc_hit
            out.append({
                "source": "mc_critic",
                "score100": float(mc_sc),
                "count": mc_cnt,
                "method": "scrape",
                "raw": str(mc_sc),
                "label": f"{mc_cnt} 家媒体" if mc_cnt else "Metascore",
                "url": _extract_first_url_for_host(raw_mc, "metacritic.com") or wiki_url,
            })

    # 6. OpenCritic (extract URL + recommend% from Wikipedia -> fetch exact 0-100 Top Critic JSON-LD!)
    raw_oc = _extract_template_param(vgr, ("OC", "OpenCritic"))
    if gy is None or gy >= 2015:
        oc_url = (
            _extract_first_url_for_host(raw_oc, "opencritic.com/game/")
            or _extract_first_url_for_host(vgr, "opencritic.com/game/")
            or _extract_first_url_for_host(wikitext, "opencritic.com/game/")
        )
        if oc_url:
            clean_oc = _clean_wiki_cell(raw_oc)
            m_rec = re.search(r"(?<![\d.])(\d{1,3})\s*%", clean_oc)
            rec_pct = int(m_rec.group(1)) if m_rec and 0 <= int(m_rec.group(1)) <= 100 else None
            m_oc_cnt = re.search(r"(\d{1,4})\s+(?:critic\s+)?reviews?", clean_oc, re.I)
            fb_cnt = int(m_oc_cnt.group(1)) if m_oc_cnt else 0
            oc_rec = fetch_opencritic_page(
                client, oc_url, en_name=en, release_year=gy, recommend_pct=rec_pct, fallback_count=fb_cnt
            )
            if oc_rec:
                out.append(oc_rec)

    return out


def fetch_ja_wiki_famitsu(client: httpx.Client, names: list[str]) -> dict[str, Any] | None:
    """Fallback Famitsu /40 cross-review lookup from Japanese Wikipedia for Japan-focused / retro titles."""
    if _host_blocked("ja.wikipedia.org"):
        return None
    ja_cand = next((str(n).strip() for n in names if n and re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", str(n))), "")
    if len(ja_cand) < 2:
        return None
    try:
        r = client.get(
            "https://ja.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "generator": "search",
                "gsrsearch": f"{ja_cand} ファミ通 クロスレビュー",
                "gsrlimit": 2,
                "prop": "revisions",
                "rvprop": "content",
                "rvslots": "main",
                "redirects": 1,
                "format": "json",
            },
            headers={"User-Agent": WIKI_API_UA},
        )
        _host_mark("ja.wikipedia.org", True)
        if r.status_code != 200:
            return None
        pages = (r.json().get("query") or {}).get("pages") or {}
        q_norm = re.sub(r"[\s:：·\-—_~!！?？'\"《》「」『』（）()]+", "", ja_cand).lower()
        for p in pages.values():
            if not isinstance(p, dict) or p.get("missing") is not None:
                continue
            pt = str(p.get("title") or "")
            pt_norm = re.sub(r"[\s:：·\-—_~!！?？'\"《》「」『』（）()]+", "", _strip_wiki_disambig(pt)).lower()
            if not (q_norm in pt_norm or pt_norm in q_norm):
                continue
            revs = p.get("revisions") or []
            if not revs:
                continue
            txt = str((revs[0].get("slots") or {}).get("main", {}).get("*") or "")
            # Look for explicit Famitsu cross-review /40 mention (use (?<!\d) since \b fails after CJK/kana)
            m_fam = re.search(r"(?:ファミ通[^\n。]{0,40}クロスレビュー|クロスレビュー)[^\n。]{0,45}(?<!\d)([1-4]\d)\s*/\s*40", txt)
            if not m_fam:
                m_fam = re.search(r"ファミ通[^\n。]{0,35}40点満点中\s*([1-4]\d)\s*点", txt)
            if m_fam:
                sc40 = int(m_fam.group(1))
                if 10 <= sc40 <= 40:
                    return {
                        "source": "famitsu",
                        "score100": round(sc40 * 2.5, 1),
                        "count": 4,
                        "method": "scrape",
                        "raw": f"{sc40}/40",
                        "label": famitsu_tier_label(sc40),
                        "url": _wiki_article_url("ja", pt),
                    }
    except (httpx.TransportError, httpx.TimeoutException):
        _host_mark("ja.wikipedia.org", False)
    except Exception:
        pass
    return None


# =============================================================================
# AI: identity resolution + authoritative media enrichment + interpretation
# =============================================================================

def _parse_frac_score(val: Any, max_scale: float) -> float | None:
    """Parse numeric score or fraction string like '40/40', '10/10', '9.5/10', '96' into [0, max_scale]."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if (0 < f <= max_scale) else None
    s = str(val).strip()
    if not s:
        return None
    m = re.match(r"^[★☆]?\s*([\d.]+)\s*(?:/\s*([\d.]+))?", s)
    if not m:
        return None
    num = float(m.group(1))
    den = float(m.group(2)) if m.group(2) else None
    if den and den > 0:
        if abs(den - max_scale) < 0.01:
            return num if 0 < num <= max_scale else None
        scaled = num / den * max_scale
        return scaled if 0 < scaled <= max_scale else None
    return num if 0 < num <= max_scale else None


_EXCLUDED_MEDIA_KEYS: tuple[str, ...] = (
    "游民", "gamersky", "机核", "gcores", "游研社", "yystv", "游侠", "ali213",
    "3dm", "a9vg", "篝火", "gouhuo", "豆瓣", "douban", "小黑盒", "xiaoheihe",
    "taptap", "巴哈姆特", "nga", "二柄",
)


def _parse_ai_rating_records(
    ai: dict[str, Any],
    protected: set[str],
    allow_ps: bool = True,
    allow_nintendo: bool = True,
    release_year: Any = None,
) -> list[dict[str, Any]]:
    """Normalize AI-returned authoritative review scores into `game_ratings` rows.

    Accepts both rich dict payloads and compact scalar payloads, and promotes recognized international outlets
    inside `other_media` (IGN, GameSpot, Famitsu, Edge) while strictly excluding Chinese domestic media.
    """
    out: dict[str, dict[str, Any]] = {}
    gy = _parse_release_year(release_year)

    def _can_add(src: str) -> bool:
        return src in SOURCE_META and src not in protected and src not in out

    def _as_dict(v: Any, key: str = "score") -> dict[str, Any]:
        if isinstance(v, dict):
            return v
        if isinstance(v, (int, float, str)):
            return {key: v}
        return {}

    # 1. Metacritic Critic (0-100)
    mc = _as_dict(ai.get("mc_critic"))
    if _can_add("mc_critic"):
        sc = _parse_frac_score(mc.get("score"), 100.0)
        if sc is not None and sc >= 1:
            cnt = int(mc.get("count") or 0) if str(mc.get("count") or "").isdigit() else 0
            out["mc_critic"] = {
                "source": "mc_critic",
                "score100": round(sc, 1),
                "count": cnt,
                "method": "ai",
                "raw": str(int(round(sc))),
                "label": f"{cnt} 家媒体（AI）" if cnt else "Metascore（AI 检索）",
                "url": str(mc.get("url") or ""),
            }

    # 2. Metacritic User (0-10)
    mcu = _as_dict(ai.get("mc_user"))
    if _can_add("mc_user"):
        sc = _parse_frac_score(mcu.get("score"), 10.0)
        if sc is not None and sc >= 0.5:
            cnt = int(mcu.get("count") or 0) if str(mcu.get("count") or "").isdigit() else 0
            out["mc_user"] = {
                "source": "mc_user",
                "score100": round(sc * 10.0, 1),
                "count": cnt,
                "method": "ai",
                "raw": f"{sc:.1f}",
                "label": f"{cnt:,} 人评分（AI）" if cnt else "玩家评分（AI）",
                "url": str(mcu.get("url") or ""),
            }

    # 3. OpenCritic (0-100 + optional recommend_pct + tier; OpenCritic launched Sept 2015 -> skip AI OC for <=2014 classics)
    oc = _as_dict(ai.get("opencritic"))
    if _can_add("opencritic") and (gy is None or gy >= 2015):
        sc = _parse_frac_score(oc.get("score"), 100.0)
        if sc is not None and sc >= 1:
            cnt = int(oc.get("count") or 0) if str(oc.get("count") or "").isdigit() else 0
            rec_pct = _parse_frac_score(oc.get("recommend_pct"), 100.0)
            tier = str(oc.get("tier") or "").strip()
            lbl_parts: list[str] = []
            if rec_pct is not None:
                lbl_parts.append(f"{int(round(rec_pct))}% 推荐")
            if tier:
                lbl_parts.append(tier)
            elif not lbl_parts:
                lbl_parts.append("Top Critic（AI）")
            extra: dict[str, Any] = {}
            if rec_pct is not None:
                extra["recommend_pct"] = round(rec_pct, 1)
            if tier:
                extra["tier"] = tier
            out["opencritic"] = {
                "source": "opencritic",
                "score100": round(sc, 1),
                "count": cnt,
                "method": "ai",
                "raw": str(int(round(sc))),
                "label": " · ".join(lbl_parts),
                "url": str(oc.get("url") or ""),
                "extra": extra,
            }

    # 4. Flagship 10-point media: IGN, GameSpot, Edge
    for src_key, default_lbl in (
        ("ign", "IGN 媒体评测"),
        ("gamespot", "GameSpot 媒体评测"),
        ("edge", "Edge 杂志评测"),
    ):
        md = _as_dict(ai.get(src_key))
        if _can_add(src_key):
            sc = _parse_frac_score(md.get("score"), 10.0)
            if sc is not None and sc >= 0.5:
                raw_str = f"{sc:g}/10"
                out[src_key] = {
                    "source": src_key,
                    "score100": round(sc * 10.0, 1),
                    "count": 1,
                    "method": "ai",
                    "raw": raw_str,
                    "label": str(md.get("label") or default_lbl)[:60],
                    "url": str(md.get("url") or ""),
                }

    # 5. Famitsu / Fami通 (0-40)
    fam = _as_dict(ai.get("famitsu"))
    if _can_add("famitsu"):
        sc40 = _parse_frac_score(fam.get("score") if fam.get("score") is not None else fam.get("raw"), 40.0)
        if sc40 is not None and sc40 >= 10:
            out["famitsu"] = {
                "source": "famitsu",
                "score100": round(sc40 / 40.0 * 100.0, 1),
                "count": 1,
                "method": "ai",
                "raw": f"{int(round(sc40))}/40",
                "label": famitsu_tier_label(sc40),
                "url": str(fam.get("url") or ""),
                "extra": {"score40": int(round(sc40))},
            }

    # 6. Store star ratings: PS Store & Nintendo
    if allow_ps and _can_add("ps_store"):
        ps = _as_dict(ai.get("ps_store"), key="stars")
        st = _parse_frac_score(ps.get("stars") if ps.get("stars") is not None else ps.get("score"), 5.0)
        if st is not None and st >= 0.5:
            cnt = int(ps.get("count") or 0) if str(ps.get("count") or "").isdigit() else 0
            out["ps_store"] = {
                "source": "ps_store",
                "score100": round(st * 20.0, 1),
                "count": cnt,
                "method": "ai",
                "raw": f"★{st:.1f}",
                "label": f"{cnt:,} 人评分（AI）" if cnt else "PS 商店（AI）",
                "url": str(ps.get("url") or ""),
            }
    if allow_nintendo and _can_add("nintendo"):
        ni = _as_dict(ai.get("nintendo"), key="stars")
        st = _parse_frac_score(ni.get("stars") if ni.get("stars") is not None else ni.get("score"), 5.0)
        if st is not None and st >= 0.5:
            cnt = int(ni.get("count") or 0) if str(ni.get("count") or "").isdigit() else 0
            out["nintendo"] = {
                "source": "nintendo",
                "score100": round(st * 20.0, 1),
                "count": cnt,
                "method": "ai",
                "raw": f"★{st:.1f}",
                "label": f"{cnt:,} 人评分（AI）" if cnt else "Nintendo 玩家（AI）",
                "url": str(ni.get("url") or ""),
            }

    # 7. Promote recognized international outlets if the model tucked them inside `other_media`
    other_leftovers: list[str] = []
    for item in ai.get("other_media") or []:
        if not isinstance(item, dict):
            continue
        mname = str(item.get("name") or "").strip()
        mraw = item.get("score")
        ml = mname.lower()
        if not mname or mraw is None:
            continue
        if any(k in ml or k in mname for k in _EXCLUDED_MEDIA_KEYS):
            # Strictly exclude Chinese domestic game media & unverified domestic outlets
            continue
        if ("famitsu" in ml or "fami" in ml or "法米通" in mname or "fami通" in ml) and _can_add("famitsu"):
            sc40 = _parse_frac_score(mraw, 40.0)
            if sc40 is not None and sc40 >= 10:
                out["famitsu"] = {
                    "source": "famitsu", "score100": round(sc40 / 40.0 * 100.0, 1), "count": 1,
                    "method": "ai", "raw": f"{int(round(sc40))}/40", "label": famitsu_tier_label(sc40),
                    "url": str(item.get("url") or ""), "extra": {"score40": int(round(sc40))},
                }
                continue
        elif ml == "ign" or ml.startswith("ign "):
            if _can_add("ign"):
                sc10 = _parse_frac_score(mraw, 10.0)
                if sc10 is not None:
                    out["ign"] = {
                        "source": "ign", "score100": round(sc10 * 10.0, 1), "count": 1,
                        "method": "ai", "raw": f"{sc10:g}/10", "label": "IGN 媒体评测",
                        "url": str(item.get("url") or ""),
                    }
                    continue
        elif "gamespot" in ml and _can_add("gamespot"):
            sc10 = _parse_frac_score(mraw, 10.0)
            if sc10 is not None:
                out["gamespot"] = {
                    "source": "gamespot", "score100": round(sc10 * 10.0, 1), "count": 1,
                    "method": "ai", "raw": f"{sc10:g}/10", "label": "GameSpot 媒体评测",
                    "url": str(item.get("url") or ""),
                }
                continue
        elif (ml == "edge" or ml.startswith("edge ")) and _can_add("edge"):
            sc10 = _parse_frac_score(mraw, 10.0)
            if sc10 is not None:
                out["edge"] = {
                    "source": "edge", "score100": round(sc10 * 10.0, 1), "count": 1,
                    "method": "ai", "raw": f"{sc10:g}/10", "label": "Edge 杂志评测",
                    "url": str(item.get("url") or ""),
                }
                continue
        other_leftovers.append(f"{mname} {mraw}")

    # 8. Fallback web_score
    ws = _parse_frac_score(ai.get("web_score"), 100.0)
    if ws is not None and ws >= 1 and _can_add("ai_web"):
        out["ai_web"] = {
            "source": "ai_web",
            "score100": round(ws, 1),
            "count": 0,
            "method": "ai",
            "raw": str(int(round(ws))),
            "label": "、".join(other_leftovers)[:120] or "国际权威媒体综合",
        }
    return list(out.values())


def _extract_rom_ascii_hint(game: dict[str, Any]) -> str:
    """Extract a clean multi-word ASCII title from an emulator edition's ROM filename when informative."""
    eds = game.get("editions") or []
    for ed in eds:
        rp = str(ed.get("rom_path") or "").strip()
        if not rp:
            continue
        stem = Path(rp).stem
        # Strip bracketed tags like (Japan), [CHS], [v1.0]
        clean = re.sub(r"[\[\(（【][^\]\)）】]*[\]\)）】]", " ", stem)
        clean = re.sub(r"[_]+", " ", clean)
        clean = re.sub(r"\s+", " ", clean).strip(" -_.")
        if not clean or re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", clean):
            continue
        low = clean.lower()
        if any(k in low for k in ("bios", "scph", "firmware", "disc ", "disk ", "roms", "decryptfiles")):
            continue
        # Require at least 2 words (or >= 8 chars with space/hyphen/colon) so gibberish stems like "hotmouse" / "207" don't pollute search
        words = re.findall(r"[A-Za-z][A-Za-z0-9']*", clean)
        if len(words) >= 2 and sum(len(w) for w in words) >= 6:
            return clean[:120]
    return ""


def _is_suspicious_acronym_en(en: str, name: str) -> bool:
    """Detect 2-5 char uppercase pinyin/acronym `en_name` (e.g. 'JBRS') attached to a CJK game title."""
    s = (en or "").strip()
    return bool(s and re.fullmatch(r"[A-Z0-9]{2,5}", s) and re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", name or ""))


def _candidate_en_names(game: dict[str, Any]) -> list[str]:
    """Return prioritized English search titles: clean English names first, demoting suspicious short acronyms."""
    name = str(game.get("name") or "").strip()
    en = str(game.get("en_name") or "").strip()
    primary: list[str] = []
    demoted: list[str] = []
    seen: set[str] = set()

    def _push(val: str, bucket: list[str]) -> None:
        s = (val or "").strip()
        if not s or not re.search(r"[A-Za-z]", s) or re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", s):
            return
        k = s.lower()
        if k in seen:
            return
        seen.add(k)
        bucket.append(s)

    def _push_with_clean(val: str, bucket: list[str], prefer_clean: bool = False) -> None:
        cleaned = _clean_en_search_title(val)
        if prefer_clean and cleaned and cleaned.lower() != (val or "").strip().lower():
            _push(cleaned, bucket)
            _push(val, bucket)
        else:
            _push(val, bucket)
            if cleaned and cleaned.lower() != (val or "").strip().lower():
                _push(cleaned, bucket)

    if en:
        if _is_suspicious_acronym_en(en, name):
            _push(en, demoted)
        else:
            _push_with_clean(en, primary, prefer_clean=bool(_LEADING_JUNK_PREFIX_RE.search(en) or _DECOR_JOINER_RE.search(en) or _INVERTED_THE_RE.match(en)))
    if name:
        _push_with_clean(name, primary, prefer_clean=bool(_LEADING_JUNK_PREFIX_RE.search(name) or _DECOR_JOINER_RE.search(name) or _INVERTED_THE_RE.match(name)))
    for a in (game.get("aliases") or []):
        s = str(a or "").strip()
        if _is_suspicious_acronym_en(s, name):
            _push(s, demoted)
        else:
            _push_with_clean(s, primary)
    rom_hint = _extract_rom_ascii_hint(game)
    if rom_hint:
        _push_with_clean(rom_hint, primary)
    return primary + demoted


def _extract_en_name(game: dict[str, Any]) -> str:
    cands = _candidate_en_names(game)
    return cands[0] if cands else ""


def _needs_ai_enrichment(
    game: dict[str, Any],
    ratings_list: list[dict[str, Any]] | None = None,
    existing_map: dict[str, dict[str, Any]] | None = None,
) -> tuple[bool, bool]:
    """Single source of truth for deciding whether a game needs AI rating/alias/note enrichment.

    Shared identically by `refresh_game_ratings` (Game Detail) and `batch_refresh` (Smart Organize / Batch).
    Returns `(needs_ai, want_fill)`.
    """
    merged: dict[str, dict[str, Any]] = {}
    if existing_map:
        for k, v in existing_map.items():
            if v and v.get("score100") is not None:
                merged[k] = v
    if ratings_list:
        for r in ratings_list:
            src = r.get("source")
            if src and r.get("score100") is not None:
                merged[src] = r

    en_name = _extract_en_name(game)
    verified_sources = {
        src for src, r in merged.items()
        if r.get("is_manual") or (r.get("method") or "api") in ("api", "scrape")
    }
    all_sources = set(merged.keys())

    have_auth_media = sum(1 for k in AUTHORITATIVE_ENRICH_SOURCES if k in all_sources)
    has_critic_agg = bool(all_sources & {"mc_critic", "opencritic"})
    # Two-pillar fairness guard: a game's critic pillar is already solid if it has >=2 authoritative media
    # (incl. mc_critic) with verified/multi-source backing, OR a critic aggregator (MC/OpenCritic) + >=3 total sources.
    # Games with 0 critic sources NEVER satisfy this and always retain AI enrichment eligibility.
    critic_pillar_solid = (
        (have_auth_media >= 2 and (bool(verified_sources) or len(all_sources) >= 3))
        or (has_critic_agg and len(all_sources) >= 3)
    )
    want_fill = not critic_pillar_solid
    missing_note = not str(game.get("gc_score_note") or "").strip()
    needs_ai = (not en_name) or want_fill or missing_note
    return needs_ai, want_fill


def _protected_for_ai(
    existing: dict[str, dict[str, Any]],
    fresh_found: dict[str, dict[str, Any]] | None = None,
) -> set[str]:
    """Protect manual entries and verified api/scrape sources from AI overwrites, while allowing stale AI rows to refresh."""
    protected: set[str] = set()
    for k, v in existing.items():
        if v.get("is_manual") or v.get("method") in ("api", "scrape"):
            protected.add(k)
    if fresh_found:
        for k, v in fresh_found.items():
            if v.get("is_manual") or v.get("method") in ("api", "scrape"):
                protected.add(k)
    return protected


def _format_have_summary(ratings_map: dict[str, dict[str, Any]]) -> str:
    return "；".join(
        f"{SOURCE_META[k]['label']} {v.get('raw')}（{v.get('label') or ''}）"
        for k, v in ratings_map.items()
        if k in SOURCE_META and v.get("score100") is not None
    ) or "无"


_AI_RATING_RULES_PROMPT = (
    "- Metacritic 媒体分（mc_critic：Metascore 0-100 及可选媒体评测数 count）与玩家分（mc_user：0-10 及可选评分人数 count）\n"
    "- OpenCritic（opencritic：Top Critic Average 0-100、可选 count / recommend_pct 0-100 / tier；OpenCritic 成立于 2015 年底，2014 年及之前发售的经典游戏请直接省略 opencritic，切勿填后期移植版评分）\n"
    "- 国际权威单项媒体：IGN（ign：0-10）、GameSpot（gamespot：0-10）、Fami通（famitsu：0-40，对任天堂/日式/主机大作尤为重要）、Edge（edge：0-10）\n"
    "- 平台商店（仅适用对应平台且查得到时填写）：PlayStation 商店（ps_store：0-5星及可选人数，仅PS游戏）、Nintendo 玩家评分（nintendo：0-5星及可选人数，仅NS/NS2）。\n"
    "- 严禁引用任何中国国内商业游戏媒体及国内评分站点（如游民星空、机核、游研社、3DM、游侠网、A9VG、篝火营地、豆瓣等），不要在任何字段或 other_media 中出现。\n"
    "原则：只输出明确确认的真实数字，查不到或不确定的字段请**直接省略**（不要输出 null、空对象、空数组或空 url），严禁估算或编造！\n"
    "民间汉化/别名识别：部分复古模拟器标题为民间汉化中文名（如《太阳的表决》实为《Sol Divide》，《劲爆热鼠》实为《Running High》，《森林卫士》实为《Growl》），请结合平台与 ROM 文件名辨认真实官方英文名；严禁将中文名逐字机翻成不存在的假罗马音、假英文或拼音缩写，无法确信官方英文名时省略 en_name。\n"
    "版本区分：完全重制版（Remake，如 2023 版 Resident Evil 4）与原版（如 2005 原版及 2014 Ultimate HD 高清移植版）必须严格区分，绝不混用评分；"
    "对于 Switch 2 Edition / 高清强化版等，若该版有独立 Metascore/OpenCritic 优先填该版，若 IGN/GameSpot/Fami通/Edge 仅评测过原版则可填原版对应权威分。\n"
)


def _ai_enrich(
    game: dict[str, Any],
    found: dict[str, dict[str, Any]],
    want_fill: bool,
    settings: dict[str, Any] | None = None,
    cancel_event: Any = None,
    allow_web_search: bool = True,
) -> dict[str, Any]:
    from app import ai_service

    settings = settings or db.get_all_settings()
    # Use the fast tier (vision) with LOW thinking for quick factual lookup instead of flagship writer HIGH
    cfg = ai_service._resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = ai_service._resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        return {}
    fast_cfg = ai_service.cap_batch_thinking(cfg, "LOW" if allow_web_search else "MINIMAL")
    eff_search = bool(want_fill and allow_web_search)
    have = _format_have_summary(found)
    plat = f"{game.get('platform')}{('/' + game['sub_platform']) if game.get('sub_platform') else ''}"
    cur_en = str(game.get("en_name") or "").strip()
    cur_al = [str(a).strip() for a in (game.get("aliases") or []) if str(a).strip()][:4]
    rom_hint = _extract_rom_ascii_hint(game)
    clue_bits = []
    if cur_en:
        clue_bits.append(f"当前记录英文名：{cur_en}（若有误请纠正）")
    if cur_al:
        clue_bits.append(f"已有别名：{' / '.join(cur_al)}")
    if rom_hint:
        clue_bits.append(f"ROM文件名线索：{rom_hint}")
    clue_line = ("附加线索：" + "；".join(clue_bits) + "\n") if clue_bits else ""
    prompt = (
        f"你是严谨的游戏资料编辑。目标游戏：《{game['name']}》（平台：{plat}，发售年：{game.get('release_year') or '未知'}）。\n"
        f"{clue_line}"
        f"已获取的评分：{have}\n"
        + (
            "请联网检索并补充**缺失**的国际权威媒体与玩家评分：\n" + _AI_RATING_RULES_PROMPT
            if want_fill else "已有数据足够，不需要补充评分，只需核对英文名/别名并完成下面的解读。\n"
        )
        + "最后基于全部数据给出一句 40 字内的口碑解读 note；仅在存在评论轰炸、口碑反转、版本差异等公式无法体现的情况时才输出非 0 的 adjust（-3 到 3 整数，为 0 则省略）。\n"
        "返回严格且精简的 JSON（**仅输出确认有值的字段，所有未知/为空字段及空 url 一律省略**；ign/gamespot/famitsu/edge 可直接写数字）：\n"
        '{"en_name": "Elden Ring", "aliases": ["艾尔登法环"], '
        '"mc_critic": {"score": 96, "count": 93}, "mc_user": {"score": 8.5, "count": 27280}, '
        '"opencritic": {"score": 95, "count": 150, "recommend_pct": 98, "tier": "Mighty"}, '
        '"ign": 10, "gamespot": 10, "famitsu": 39, "edge": 10, '
        '"note": "开放世界魂系巅峰之作"}'
        "（仅当适用对应平台且确知星级时输出 ps_store/nintendo；仅当以上主流分全缺失时才输出 web_score 0-100）"
    )
    try:
        res = ai_service._call_llm(
            fast_cfg,
            [{"type": "text", "text": prompt}],
            expect_json=True,
            temperature=0.2,
            use_google_search=eff_search,
            search_query=f"{game.get('name', '')} Metacritic OpenCritic IGN Famitsu score" if eff_search else "",
            cancel_event=cancel_event,
        )
        return ai_service._extract_json(res.get("text") or "") or {}
    except Exception:
        return {}


fetch_ai_ratings = _ai_enrich


# =============================================================================
# Orchestration (unified pipeline for Game Detail & Smart Organize / Batch)
# =============================================================================

def _fetch_en_public_sources(
    client: httpx.Client,
    en: str,
    game: dict[str, Any],
    settings: dict[str, Any],
    already_have: set[str],
    put: Callable[[dict[str, Any] | None], None],
    parallel_sources: bool = False,
    cancel_event: Any = None,
) -> None:
    """Fetch all English-keyed public sources for `en`, respecting release_year and platform rules."""
    plat_str = str(game.get("platform") or "")
    sub_plat = str(game.get("sub_platform") or "")
    rel_yr = game.get("release_year")
    is_retro = _is_retro_platform(plat_str, sub_plat) or (int(rel_yr or 2025) <= 2012)
    allow_xbox = plat_str not in ("模拟器", "掌机实机")

    jobs: list[Callable[[], Any]] = []
    if "mc_critic" not in already_have or "mc_user" not in already_have:
        jobs.append(lambda: fetch_mc_bundle(client, en, release_year=rel_yr) or (
            [r] if ("mc_critic" not in already_have and (r := fetch_mc_via_steam(client, "", en))) else []
        ))
    if any(k not in already_have for k in ("ign", "gamespot", "famitsu", "edge", "opencritic", "mc_critic")):
        jobs.append(lambda: fetch_wikipedia_reviews(client, en, release_year=rel_yr, platform=plat_str, sub_platform=sub_plat))
    if "backloggd" not in already_have:
        jobs.append(lambda: fetch_backloggd(client, en, release_year=rel_yr))
    if is_retro and "launchbox" not in already_have:
        jobs.append(lambda: fetch_launchbox(client, en, sub_plat, platform=plat_str, release_year=rel_yr))
    if allow_xbox and "xbox_store" not in already_have:
        jobs.append(lambda: fetch_xbox(client, en))
    if settings.get("igdb_client_id") and settings.get("igdb_client_secret") and ("igdb_critic" not in already_have or "igdb_user" not in already_have):
        jobs.append(lambda: fetch_igdb(client, settings, en, rel_yr))
    if settings.get("opencritic_rapidapi_key") and "opencritic" not in already_have:
        jobs.append(lambda: fetch_opencritic(client, settings, en))

    if parallel_sources and len(jobs) > 1:
        with ThreadPoolExecutor(max_workers=len(jobs), thread_name_prefix="gc-rt-src") as sex:
            for f in [sex.submit(fn) for fn in jobs]:
                try:
                    res = f.result()
                except Exception:
                    continue
                if isinstance(res, list):
                    for r in res:
                        put(r)
                else:
                    put(res)
    else:
        for fn in jobs:
            if cancel_event and cancel_event.is_set():
                return
            try:
                res = fn()
            except Exception:
                continue
            if isinstance(res, list):
                for r in res:
                    put(r)
            else:
                put(res)


def _apply_ai_enrichment(
    game_id: int,
    game: dict[str, Any],
    ai: dict[str, Any],
    client: httpx.Client,
    settings: dict[str, Any],
    existing: dict[str, dict[str, Any]],
    found: dict[str, dict[str, Any]],
    put: Callable[[dict[str, Any] | None], None],
    alias_bag: list[str],
    en_name: str,
    parallel_sources: bool = False,
    cancel_event: Any = None,
    already_probed: set[str] | None = None,
) -> tuple[str, dict[str, Any]]:
    """Shared post-AI application used identically by `refresh_game_ratings` and `batch_refresh` Stage 2.

    1. Saves discovered `en_name` and runs real public fetchers (`MC`, `Backloggd`, `LaunchBox`, `Xbox`, `Bangumi`)
       first so verified api/scrape scores always outrank AI estimates (skipping titles already probed in Phase 1).
    2. Auto-heals a broken `en_name` when AI's corrected title hits a verified public source.
    3. Applies `_parse_ai_rating_records` with `_protected_for_ai(existing, found)` (protecting only manual/api/scrape).
    """
    name = str(game.get("name") or "")
    rel_yr = game.get("release_year")
    plat_str = str(game.get("platform") or "")
    all_plats = set(game.get("all_platforms") or [plat_str])
    allow_ps = ("PlayStation" in all_plats) or (plat_str == "PlayStation")
    allow_nintendo = ("Switch / NS2" in all_plats) or (plat_str == "Switch / NS2")

    cand = str(ai.get("en_name") or "").strip()
    ai_aliases = [str(x).strip() for x in (ai.get("aliases") or []) if str(x).strip()]
    probed_l = {x.lower() for x in (already_probed or set()) if x}
    verified_have = _protected_for_ai(existing, found)
    _EN_VERIFIED_SRCS = ("mc_critic", "mc_user", "backloggd", "launchbox", "xbox_store", "ign", "gamespot", "famitsu", "edge", "opencritic")
    had_en_verified = any(s in verified_have for s in _EN_VERIFIED_SRCS)

    if cand and re.search(r"[A-Za-z]", cand) and not en_name:
        en_name = cand[:120]
        db.update_game_rating_meta(game_id, {"en_name": en_name})
        if en_name.lower() not in probed_l:
            probed_l.add(en_name.lower())
            _fetch_en_public_sources(
                client, en_name, game, settings, already_have=verified_have,
                put=put, parallel_sources=parallel_sources, cancel_event=cancel_event,
            )
    else:
        # Probe missing verified public sources for newly discovered `cand` (and unprobed `en_name` from direct_ai_pool),
        # never wasting time re-scraping the exact same title that already failed in Phase 1!
        probe_titles: list[str] = []
        raw_cands: list[str] = []
        for t_c in (cand, en_name):
            t_s = str(t_c or "").strip()
            if not t_s:
                continue
            cleaned_t = _clean_en_search_title(t_s)
            if cleaned_t and cleaned_t.lower() != t_s.lower():
                raw_cands.append(cleaned_t)
            raw_cands.append(t_s)
        for t_s in raw_cands:
            if t_s and re.search(r"[A-Za-z]", t_s) and t_s.lower() not in probed_l and t_s.lower() not in [x.lower() for x in probe_titles]:
                probe_titles.append(t_s)
        if probe_titles:
            for pt_name in probe_titles:
                if cancel_event and cancel_event.is_set():
                    break
                cur_v = _protected_for_ai(existing, found)
                if (
                    "mc_critic" not in cur_v
                    or "mc_user" not in cur_v
                    or "backloggd" not in cur_v
                    or any(k not in cur_v for k in ("ign", "gamespot", "famitsu", "edge", "opencritic"))
                    or ("launchbox" not in cur_v and (_is_retro_platform(plat_str, str(game.get("sub_platform") or "")) or int(rel_yr or 2025) <= 2012))
                    or ("xbox_store" not in cur_v and plat_str not in ("模拟器", "掌机实机"))
                ):
                    probed_l.add(pt_name.lower())
                    _fetch_en_public_sources(
                        client, pt_name, game, settings, already_have=cur_v,
                        put=put, parallel_sources=parallel_sources, cancel_event=cancel_event,
                    )
                    # Self-heal broken/empty en_name in DB when AI's or cleaned title yields a verified public hit!
                    cur_saved_en = str(game.get("en_name") or "").strip().lower()
                    if not had_en_verified and pt_name.lower() != cur_saved_en:
                        after_v = _protected_for_ai(existing, found)
                        if any(s in after_v for s in _EN_VERIFIED_SRCS):
                            en_name = pt_name[:120]
                            db.update_game_rating_meta(game_id, {"en_name": en_name})
                            had_en_verified = True

    verified_have = _protected_for_ai(existing, found)
    if "bangumi" not in verified_have and (ai_aliases or cand):
        put(
            fetch_bangumi(
                client,
                [cand, *ai_aliases, _strip_edition_suffix(name)],
                platform=plat_str,
                sub_platform=str(game.get("sub_platform") or ""),
                release_year=rel_yr,
            )
        )

    protected_ai = _protected_for_ai(existing, found)
    for rec in _parse_ai_rating_records(
        ai, protected=protected_ai, allow_ps=allow_ps, allow_nintendo=allow_nintendo, release_year=rel_yr
    ):
        put(rec)

    patch: dict[str, Any] = {}
    if ai.get("note"):
        patch["gc_score_note"] = str(ai["note"]).strip()[:120]
    if "adjust" in ai and ai["adjust"] is not None:
        try:
            patch["gc_ai_adjust"] = max(-3, min(3, int(round(float(ai["adjust"])))))
        except Exception:
            pass
    if ai_aliases:
        alias_bag.extend(ai_aliases)
    if en_name:
        alias_bag.append(en_name)
    return en_name, patch


def refresh_game_ratings(
    game_id: int,
    use_ai: bool = True,
    client: httpx.Client | None = None,
    settings: dict[str, Any] | None = None,
    parallel_sources: bool | None = None,
    cancel_event: Any = None,
    progress_cb: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    g = db.get_game(game_id)
    if not g:
        raise ValueError("游戏不存在")
    settings = settings if settings is not None else db.get_all_settings()
    own = client is None
    if parallel_sources is None:
        parallel_sources = own  # standalone refresh runs hosts concurrently; batch refresh parallelizes across games
    client = client or _client()
    try:
        existing = {r["source"]: r for r in db.list_game_ratings(game_id)}
        manual = {k for k, v in existing.items() if v.get("is_manual")}
        found: dict[str, dict[str, Any]] = {}
        tag_bag: dict[str, Any] = {}
        alias_bag: list[str] = []

        def put(rec: dict[str, Any] | None) -> None:
            if not rec:
                return
            if rec.get("_tags"):
                tag_bag[rec["source"]] = rec["_tags"]
            if rec.get("_aliases"):
                alias_bag.extend(rec["_aliases"])
            if rec.get("score100") is not None and rec["source"] not in manual:
                # Prefer official api/scrape over AI, and preserve richer review count/URL when merging same-source hits
                cur = found.get(rec["source"])
                if cur:
                    if cur.get("method") in ("api", "scrape") and rec.get("method") == "ai":
                        return
                    if cur.get("method") in ("api", "scrape") and rec.get("method") in ("api", "scrape"):
                        cur_cnt = int(cur.get("count") or 0)
                        new_cnt = int(rec.get("count") or 0)
                        if cur_cnt > new_cnt:
                            if not cur.get("url") and rec.get("url"):
                                cur["url"] = rec["url"]
                            return
                        if not rec.get("url") and cur.get("url"):
                            rec = {**rec, "url": cur["url"]}
                found[rec["source"]] = rec

        appid = str(g.get("steam_appid") or "")
        name = str(g.get("name") or "")
        rel_yr = g.get("release_year")
        aliases_existing = [str(a).strip() for a in (g.get("aliases") or []) if str(a).strip()]
        en_cands = _candidate_en_names(g)
        en_name = en_cands[0] if en_cands else ""
        probed_en: set[str] = set()
        if en_name:
            probed_en.add(en_name.lower())

        plat_str = str(g.get("platform") or "")
        sub_plat = str(g.get("sub_platform") or "")
        is_retro = _is_retro_platform(plat_str, sub_plat) or (int(rel_yr or 2025) <= 2012)
        allow_xbox = plat_str not in ("模拟器", "掌机实机")

        if progress_cb:
            progress_cb(18, f"正在查询公开评分源（{en_name or name}）...")

        # Phase 1: ALL fast public sources FIRST (Steam + Metacritic + Wikipedia/IGN/GS/Famitsu/Edge/OpenCritic + Bangumi + Backloggd + LaunchBox + Xbox/IGDB)
        phase1_jobs: list[Callable[[], Any]] = []
        if appid and appid.isdigit():
            phase1_jobs.append(lambda: fetch_steam(client, appid))
            phase1_jobs.append(lambda: fetch_mc_via_steam(client, appid, en_name or name))
        # Prefer confirmed [name, g.en_name] + CJK/Kana aliases (for JP/CN titles indexed under native name on Bangumi!)
        confirmed_en = str(g.get("en_name") or "").strip()
        cjk_aliases = [
            str(a).strip() for a in aliases_existing
            if str(a or "").strip() and re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", str(a))
        ]
        bgm_cands = [name]
        if confirmed_en and confirmed_en.lower() != name.lower():
            bgm_cands.append(confirmed_en)
        if not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", name):
            bgm_cands.extend(cjk_aliases[:2])
        if not confirmed_en:
            bgm_cands.extend([str(a).strip() for a in aliases_existing[:3] if str(a or "").strip()])
        bgm_cands = list(dict.fromkeys([c for c in bgm_cands if c]))
        phase1_jobs.append(lambda: fetch_bangumi(client, bgm_cands, platform=plat_str, sub_platform=sub_plat, release_year=rel_yr))
        if en_name:
            phase1_jobs.append(lambda: fetch_mc_bundle(client, en_name, release_year=rel_yr))
            phase1_jobs.append(lambda: fetch_wikipedia_reviews(client, en_name, release_year=rel_yr, platform=plat_str, sub_platform=sub_plat))
            phase1_jobs.append(lambda: fetch_backloggd(client, en_name, release_year=rel_yr))
            if is_retro:
                phase1_jobs.append(lambda: fetch_launchbox(client, en_name, sub_plat, platform=plat_str, release_year=rel_yr))
            if allow_xbox:
                phase1_jobs.append(lambda: fetch_xbox(client, en_name))
            if settings.get("igdb_client_id") and settings.get("igdb_client_secret"):
                phase1_jobs.append(lambda: fetch_igdb(client, settings, en_name, rel_yr))
            if settings.get("opencritic_rapidapi_key"):
                phase1_jobs.append(lambda: fetch_opencritic(client, settings, en_name))

        bgm_en = ""
        if parallel_sources and len(phase1_jobs) > 1:
            with ThreadPoolExecutor(max_workers=min(6, len(phase1_jobs)), thread_name_prefix="gc-rt-p1") as sex:
                futs = [sex.submit(fn) for fn in phase1_jobs]
                for f in futs:
                    try:
                        res = f.result()
                    except Exception:
                        continue
                    if isinstance(res, list):
                        for r in res:
                            put(r)
                    elif isinstance(res, dict):
                        if res.get("_en_name") and not en_name:
                            bgm_en = str(res["_en_name"])
                        put(res)
        else:
            for fn in phase1_jobs:
                if cancel_event and cancel_event.is_set():
                    break
                try:
                    res = fn()
                except Exception:
                    continue
                if isinstance(res, list):
                    for r in res:
                        put(r)
                elif isinstance(res, dict):
                    if res.get("_en_name") and not en_name:
                        bgm_en = str(res["_en_name"])
                    put(res)

        if cancel_event and cancel_event.is_set():
            return {"ok": False, "game_id": game_id, "fetched": [], "cancelled": True}

        # Fallback English probe: if primary en_name got 0 verified English hits, try alias / ROM-stem English titles
        _EN_VERIFIED_SRCS = ("mc_critic", "mc_user", "backloggd", "launchbox", "xbox_store", "ign", "gamespot", "famitsu", "edge", "opencritic")
        if not any(s in found for s in _EN_VERIFIED_SRCS) and len(en_cands) > 1:
            for alt_en in en_cands[1:3]:
                if cancel_event and cancel_event.is_set():
                    break
                if alt_en.lower() in probed_en:
                    continue
                probed_en.add(alt_en.lower())
                if progress_cb:
                    progress_cb(38, f"尝试备用英文名查询公开评分（{alt_en}）...")
                _fetch_en_public_sources(
                    client, alt_en, g, settings, already_have=set(found.keys()),
                    put=put, parallel_sources=parallel_sources, cancel_event=cancel_event,
                )
                if any(s in found for s in _EN_VERIFIED_SRCS):
                    # Self-heal en_name when alias / ROM-stem succeeded where old en_name failed
                    en_name = alt_en[:120]
                    db.update_game_rating_meta(game_id, {"en_name": en_name})
                    g = {**g, "en_name": en_name}
                    break
        elif en_name and en_name != str(g.get("en_name") or "").strip() and any(s in found for s in _EN_VERIFIED_SRCS):
            # Promoted alias succeeded (e.g. 'Running High' beat 'JBRS') -> heal DB en_name
            db.update_game_rating_meta(game_id, {"en_name": en_name[:120]})
            g = {**g, "en_name": en_name[:120]}

        # Free English title discovered from Bangumi or zh/ja Wikipedia langlinks -> fetch English public sources BEFORE AI!
        if not en_name:
            free_en = bgm_en
            if not free_en and not (cancel_event and cancel_event.is_set()):
                wiki_en, wiki_als = fetch_wikipedia_en_title(client, name)
                if wiki_en:
                    free_en = wiki_en
                    alias_bag.extend(wiki_als)
            if free_en:
                en_name = free_en[:120]
                probed_en.add(en_name.lower())
                db.update_game_rating_meta(game_id, {"en_name": en_name})
                g = {**g, "en_name": en_name}
                _fetch_en_public_sources(
                    client, en_name, g, settings, already_have=set(found.keys()),
                    put=put, parallel_sources=parallel_sources, cancel_event=cancel_event,
                )

        # Free Japanese Wikipedia Famitsu /40 fallback for Japanese / console / retro games when Famitsu still missing
        if (
            "famitsu" not in found
            and "famitsu" not in manual
            and not (cancel_event and cancel_event.is_set())
            and (is_retro or plat_str in ("Switch / NS2", "PlayStation") or bool(re.search(r"[\u3040-\u30ff]", " ".join([name, *aliases_existing]))))
        ):
            ja_fam = fetch_ja_wiki_famitsu(client, [name, *aliases_existing])
            if ja_fam:
                put(ja_fam)

        # Phase 2: Shared AI enrichment check (identical to batch_refresh / Smart Organize)
        merged_after_p1 = {**existing, **found}
        needs_ai, want_fill = _needs_ai_enrichment(g, existing_map=merged_after_p1)
        patch: dict[str, Any] = {}
        if use_ai and needs_ai:
            note_only_single = bool(en_name and not want_fill)
            if progress_cb:
                progress_cb(
                    56,
                    f"公开源已命中 {len(found)} 项，正在生成一句话口碑点评..."
                    if note_only_single
                    else f"公开源命中 {len(found)} 项，正在 AI 核验补充权威评分与解读...",
                )
            ai = _ai_enrich(
                g,
                merged_after_p1,
                want_fill=want_fill,
                settings=settings,
                cancel_event=cancel_event,
                allow_web_search=(not note_only_single),
            )
            if ai:
                if progress_cb:
                    progress_cb(80, "正在按 AI 核验结果回查公开评分并汇总...")
                en_name, patch = _apply_ai_enrichment(
                    game_id=game_id,
                    game=g,
                    ai=ai,
                    client=client,
                    settings=settings,
                    existing=existing,
                    found=found,
                    put=put,
                    alias_bag=alias_bag,
                    en_name=en_name,
                    parallel_sources=parallel_sources,
                    cancel_event=cancel_event,
                    already_probed=probed_en,
                )

        if progress_cb:
            progress_cb(94, "正在保存评分并重新计算综合口碑...")

        for rec in found.values():
            db.upsert_game_rating(game_id, {k: v for k, v in rec.items() if not k.startswith("_")})

        # Non-AI classification from the same responses (Steam player-voted tags + Bangumi community tags)
        try:
            from app import game_tags
            auto = game_tags.build_auto_tags(tag_bag.get("steam"), tag_bag.get("bangumi"))
            if auto:
                game_tags.apply_auto_tags(game_id, auto)
        except Exception:
            pass

        if patch:
            db.update_game_rating_meta(game_id, patch)
        if en_name and en_name not in alias_bag:
            alias_bag.append(en_name)
        if alias_bag:
            try:
                db.add_game_aliases(game_id, alias_bag)
            except Exception:
                pass
        comp = recompute_game(game_id)
        return {"ok": True, "game_id": game_id, "fetched": sorted(found.keys()), "composite": comp,
                "ratings": db.list_game_ratings(game_id), "game": db.get_game(game_id), "probed_en": sorted(probed_en)}
    finally:
        if own:
            client.close()


def _ai_enrich_batch(
    batch: list[dict[str, Any]],
    settings: dict[str, Any],
    cancel_event: Any = None,
    use_web_search: bool | None = None,
) -> dict[int, dict[str, Any]]:
    """Fast batched AI rating/alias enrichment (12 games/call in cost-saving mode, 5/call when live web search is enabled)."""
    from app import ai_service

    cfg = ai_service._resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = ai_service._resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        return {}
    eff_batch_search = bool(
        settings.get("ai_batch_web_search", False) if use_web_search is None else use_web_search
    )
    fast_cfg = ai_service.cap_batch_thinking(cfg, "MINIMAL")

    use_search = bool(
        eff_batch_search
        and ai_service.provider_supports_native_search(fast_cfg)
        and any(g.get("_want_fill", True) for g in batch)
    )
    lines = [
        f"- id={g['id']} | 《{g['name']}》"
        + (f" | 英文名:{g.get('en_name')}" if g.get("en_name") else "")
        + (f" | ROM线索:{_extract_rom_ascii_hint(g)}" if _extract_rom_ascii_hint(g) else "")
        + f" | 平台:{g.get('platform')}{('/' + g['sub_platform']) if g.get('sub_platform') else ''} | "
        f"发售年:{g.get('release_year') or '未知'} | 模式:{'补全评分+解读' if g.get('_want_fill', True) else '仅核对英文名+解读'} | 已有:{g.get('_have') or '无'}"
        for g in batch
    ]
    search_verb = "请联网检索并逐一核实" if use_search else "请为以下每款游戏核对官方英文名与别名，并按每行指定的模式补充"
    prompt = (
        f"你是严谨的游戏资料编辑。{search_verb}以下每款游戏的官方英文名、别名及**缺失**的国际权威媒体与玩家评分（尤其是近两年新作与日式/主机游戏的 IGN / Fami通 / GameSpot / OpenCritic / Metacritic / Edge）：\n"
        "1. en_name：官方英文名（如已是英文可省略或复述）；aliases：1~3 个其它语言译名或简称（无则省略）。\n"
        "2. 当模式为「补全评分+解读」时，仅补充确认的缺失评分（模式为「仅核对英文名+解读」时不输出任何评分字段）：\n"
        + _AI_RATING_RULES_PROMPT
        + "3. web_score：0-100 整数（仅当以上主流分与已有评分全缺失且确知该作口碑时才输出，否则省略）。\n"
        "4. note：35 字内口碑一句话解读（不认识则省略）；adjust：-3 到 3 非 0 整数（仅特殊口碑反转/轰炸时才输出，为 0 则省略）。\n\n"
        "【待处理游戏】\n" + "\n".join(lines) + "\n\n"
        "返回严格且极简的 JSON（必须包含上述全部 id；**严禁输出任何 null、空对象、空数组、空 url 或 adjust:0，没有的字段直接省略**；ign/gamespot/famitsu/edge 直接写数字）：\n"
        '{"items": ['
        '{"id": 123, "en_name": "Elden Ring", "aliases": ["艾尔登法环"], '
        '"mc_critic": {"score": 96, "count": 93}, "mc_user": {"score": 8.5, "count": 27280}, '
        '"opencritic": {"score": 95, "count": 150, "recommend_pct": 98, "tier": "Mighty"}, '
        '"ign": 10, "gamespot": 10, "famitsu": 39, "edge": 10, "note": "开放世界魂系巅峰之作"}, '
        '{"id": 456, "en_name": "Sol Divide", "aliases": ["太阳的表决"], "note": "彩京出品奇幻横版射击"}'
        "]}"
    )
    for attempt in range(2):
        if cancel_event and cancel_event.is_set():
            return {}
        try:
            res = ai_service._call_llm(
                fast_cfg,
                [{"type": "text", "text": prompt}],
                expect_json=True,
                temperature=0.15,
                use_google_search=use_search,
                cancel_event=cancel_event,
            )
            parsed = ai_service._extract_json(res.get("text") or "") or {}
            valid_ids = {int(g["id"]) for g in batch}
            out: dict[int, dict[str, Any]] = {}
            for it in (parsed.get("items") or []):
                if isinstance(it, dict) and str(it.get("id") or "").isdigit():
                    gid_i = int(it["id"])
                    if gid_i in valid_ids:
                        out[gid_i] = it
            if out:
                return out
        except Exception as exc:
            if ai_service._is_non_retryable_ai_error(exc) or "鉴权失败" in str(exc) or "401" in str(exc) or "403" in str(exc):
                raise
            if attempt == 0:
                if cancel_event is not None and hasattr(cancel_event, "wait"):
                    if cancel_event.wait(1.2):
                        return {}
                else:
                    time.sleep(1.2)
    return {}


def _ai_notes_only_batch(
    batch: list[dict[str, Any]],
    settings: dict[str, Any],
    cancel_event: Any = None,
) -> dict[int, str]:
    """Ultra-cheap batched one-liner `gc_score_note` generator (30 games/call, MINIMAL thinking, ZERO web search).

    Used for games whose authoritative ratings were already fully scraped locally so we keep high-quality
    Chinese reputation notes at ~5% of the cost of full rating enrichment.
    """
    from app import ai_service

    cfg = ai_service._resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = ai_service._resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        return {}
    fast_cfg = ai_service.cap_batch_thinking(cfg, "MINIMAL")

    lines = [
        f"- id={g['id']} | 《{g['name']}》"
        + (f" ({g.get('en_name')})" if g.get("en_name") else "")
        + f" | {g.get('platform')}{('/' + g['sub_platform']) if g.get('sub_platform') else ''} | "
        f"{g.get('release_year') or '未知'} | 已有评分:{g.get('_have') or '无'}"
        for g in batch
    ]
    prompt = (
        "你是资深游戏编辑。以下游戏均已获取真实权威评分，请仅基于已有评分与游戏口碑，"
        "为每款写一句 15~35 字的中文「一句话口碑定位」（凝练准确、客观有趣、不编造数据；不认识填 \"\"）。\n\n"
        "【游戏列表】\n" + "\n".join(lines) + "\n\n"
        '仅返回严格 JSON：{"items": [{"id": 123, "note": "重新定义开放世界自由度的标杆之作"}]}'
    )
    for attempt in range(2):
        if cancel_event and cancel_event.is_set():
            return {}
        try:
            res = ai_service._call_llm(
                fast_cfg,
                [{"type": "text", "text": prompt}],
                expect_json=True,
                temperature=0.25,
                use_google_search=False,
                cancel_event=cancel_event,
            )
            parsed = ai_service._extract_json(res.get("text") or "") or {}
            valid_ids = {int(g["id"]) for g in batch}
            out: dict[int, str] = {}
            for it in (parsed.get("items") or []):
                if isinstance(it, dict) and str(it.get("id") or "").isdigit():
                    gid_i = int(it["id"])
                    if gid_i not in valid_ids:
                        continue
                    note = re.sub(r"\s+", " ", str(it.get("note") or "").strip())[:120]
                    if len(note) >= 4:
                        out[gid_i] = note
            if out:
                return out
        except Exception as exc:
            if ai_service._is_non_retryable_ai_error(exc) or "鉴权失败" in str(exc) or "401" in str(exc) or "403" in str(exc):
                raise
            if attempt == 0:
                if cancel_event is not None and hasattr(cancel_event, "wait"):
                    if cancel_event.wait(1.0):
                        return {}
                else:
                    time.sleep(1.0)
    return {}


def batch_refresh(
    game_ids: list[int] | None = None,
    stale_days: int = 30,
    use_ai: bool = True,
    progress_cb: Callable[[int, str], None] | None = None,
    cancel_event: Any = None,
    workers: int = 12,
    include_untagged: bool = False,
    ai_only: bool = False,
    batch_web_search: bool | None = None,
) -> dict[str, Any]:
    """Two-stage high-throughput batch refresh aligned 100% with `refresh_game_ratings` (Game Detail):
    Stage 1: Pure public APIs & free local scrapers (Steam / Metacritic / Wikipedia EN+ZH+JA / OpenCritic /
             Bangumi / Backloggd / LaunchBox / Xbox) at full concurrency (12-way, zero AI stalls).
    Stage 2: Two-tier batched AI enrichment (up to 8-way concurrent):
             - Tier 2A: Games still missing authoritative ratings/en_name (12/call cost-saving, 5/call web search).
             - Tier 2B: Games already fully scored locally that only need a concise `gc_score_note` (30/call, 0 search).
    """
    from app.config import is_demo_or_trial_game

    settings = db.get_all_settings()
    games = db.list_games()
    if ai_only:
        use_ai = True

    # Single lightweight SQL scan for existing ratings (avoids N+1 queries when filtering pending games)
    ratings_by_gid: dict[int, list[dict[str, Any]]] = {}
    with db.get_db() as conn:
        for r in conn.execute("SELECT * FROM game_ratings").fetchall():
            d = dict(r)
            d["is_manual"] = bool(d.get("is_manual"))
            ratings_by_gid.setdefault(int(d["game_id"]), []).append(d)

    stage1_pool: list[dict[str, Any]] = []
    direct_ai_pool: list[dict[str, Any]] = []

    if game_ids:
        wanted = {int(x) for x in game_ids}
        selected = [g for g in games if int(g["id"]) in wanted]
        if ai_only:
            direct_ai_pool = selected
        else:
            stage1_pool = selected
    else:
        cutoff = time.time() - stale_days * 86400
        for g in games:
            if is_demo_or_trial_game(str(g.get("name") or "")):
                continue
            gid = int(g["id"])
            rs_existing = ratings_by_gid.get(gid, [])
            needs_ai, want_fill = _needs_ai_enrichment(g, ratings_list=rs_existing)
            if ai_only:
                if stale_days == 0 or needs_ai:
                    rmap = {r["source"]: r for r in rs_existing}
                    direct_ai_pool.append({**g, "_have": _format_have_summary(rmap), "_want_fill": (True if stale_days == 0 else want_fill)})
                continue
            ts = str(g.get("rating_updated_at") or "")
            want_tags = bool(
                include_untagged and g.get("steam_appid") and not (g.get("auto_tags") or [])
                and str(g.get("tag_source") or "") in ("", "auto")
            )
            is_fresh = False
            if stale_days > 0 and ts and not want_tags:
                try:
                    is_fresh = datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S").timestamp() > cutoff
                except Exception:
                    is_fresh = False
            if not is_fresh:
                stage1_pool.append(g)
            elif use_ai and needs_ai:
                # Public ratings are still fresh (< stale_days), but authoritative AI enrichment is still missing
                rmap = {r["source"]: r for r in rs_existing}
                direct_ai_pool.append({**g, "_have": _format_have_summary(rmap), "_want_fill": want_fill})
        stage1_pool.sort(key=lambda g: -int(g.get("total_seconds") or 0))
        direct_ai_pool.sort(key=lambda g: -int(g.get("total_seconds") or 0))

    total = len(stage1_pool) + len(direct_ai_pool)
    if not total:
        msg = "所有待补全游戏均已有完整权威评分与解读" if ai_only else "所有游戏评分都在有效期内且权威来源完整，无需刷新"
        return {"ok": True, "total": 0, "updated": 0, "summary_text": msg}

    eff_workers = max(1, min(16, int(workers or 12), total))
    if progress_cb:
        if stage1_pool:
            progress_cb(1, f"公开评分 ({eff_workers}路并发) 准备刷新 {len(stage1_pool)} 款游戏...")
        else:
            progress_cb(1, f"AI 批量补全准备处理 {len(direct_ai_pool)} 款游戏...")

    tls = threading.local()
    all_clients: list[httpx.Client] = []
    clients_lock = threading.Lock()

    def _get_cli() -> httpx.Client:
        c = getattr(tls, "client", None)
        if c is None:
            c = _client(timeout=8.5, connect_timeout=3.5)
            tls.client = c
            with clients_lock:
                all_clients.append(c)
        return c

    def _stage1_worker(gid: int) -> dict[str, Any]:
        if cancel_event and cancel_event.is_set():
            return {}
        return refresh_game_ratings(
            gid,
            use_ai=False,
            client=_get_cli(),
            settings=settings,
            parallel_sources=False,
            cancel_event=cancel_event,
        )

    done = 0
    ok_ids: set[int] = set()
    meta_ids: set[int] = set()
    stage1_split = 2 if not stage1_pool else (65 if use_ai else 100)
    need_ai_list: list[dict[str, Any]] = []
    abort_exc: BaseException | None = None

    try:
        # Prepare direct AI entries (for ai_only or fresh-public games still missing AI enrichment)
        for g in direct_ai_pool:
            if "_have" in g and "_want_fill" in g:
                need_ai_list.append(g)
            else:
                gid = int(g["id"])
                rs_list = ratings_by_gid.get(gid) or db.list_game_ratings(gid)
                needs_ai, want_fill = _needs_ai_enrichment(g, ratings_list=rs_list)
                if stale_days == 0 or needs_ai:
                    rmap = {r["source"]: r for r in rs_list}
                    need_ai_list.append({**g, "_have": _format_have_summary(rmap), "_want_fill": (True if stale_days == 0 else want_fill)})

        # -------- Stage 1: Public APIs at full concurrency --------
        if stage1_pool:
            s1_total = len(stage1_pool)
            ex = ThreadPoolExecutor(max_workers=min(eff_workers, s1_total), thread_name_prefix="gc-ratings-p1")
            futs = {ex.submit(_stage1_worker, int(g["id"])): g for g in stage1_pool}
            try:
                for fut in as_completed(futs):
                    g = futs[fut]
                    done += 1
                    try:
                        res = fut.result() or {}
                        fetched = res.get("fetched") or []
                        if fetched:
                            ok_ids.add(int(g["id"]))
                        if use_ai:
                            fresh = res.get("game") or g
                            rs_list = res.get("ratings") or []
                            needs_ai, want_fill = _needs_ai_enrichment(fresh, ratings_list=rs_list)
                            if needs_ai:
                                rmap = {r["source"]: r for r in rs_list}
                                need_ai_list.append(
                                    {
                                        **fresh,
                                        "_have": _format_have_summary(rmap),
                                        "_want_fill": want_fill,
                                        "_probed_en": res.get("probed_en") or [],
                                    }
                                )
                    except Exception:
                        pass
                    try:
                        if cancel_event and cancel_event.is_set():
                            from app.task_manager import TaskCancelledError
                            raise TaskCancelledError("任务已被用户撤销")
                        if progress_cb:
                            progress_cb(
                                int(done / s1_total * stage1_split),
                                f"公开评分 ({eff_workers}路并发) [{done}/{s1_total}] 已命中 {len(ok_ids)} · 《{g['name'][:18]}》",
                            )
                    except BaseException as exc:
                        abort_exc = exc
                        for f in futs:
                            f.cancel()
                        break
            finally:
                ex.shutdown(wait=(abort_exc is None), cancel_futures=(abort_exc is not None))

        # -------- Stage 2: Two-Tier Batched AI Enrichment --------
        # Tier 2A: Games that genuinely still need score/en_name enrichment after local scrapers (12/batch cost-saving; 5/batch web search)
        # Tier 2B: Games already fully scored by local Wikipedia/MC/OC/Steam/Backloggd that ONLY miss `gc_score_note` (30/batch, 0 web search!)
        if abort_exc is None and use_ai and need_ai_list:
            from app import ai_service as _ais
            _rcfg = _ais._resolve_provider(settings, tier="vision")
            if _rcfg.get("requires_key", True) and not _rcfg.get("api_key"):
                _rcfg = _ais._resolve_provider(settings, tier="writer")
            eff_batch_search = bool(
                settings.get("ai_batch_web_search", False) if batch_web_search is None else batch_web_search
            )
            score_ai_pool: list[dict[str, Any]] = []
            note_only_pool: list[dict[str, Any]] = []
            for g_need in need_ai_list:
                if bool(g_need.get("_want_fill", True)) or not _extract_en_name(g_need):
                    score_ai_pool.append(g_need)
                else:
                    note_only_pool.append(g_need)

            # Pack 16/call in cost-saving mode (sparse JSON keeps each batch ~1.5-2k out tokens); shrink to 5 for paid live web search
            chunk_size = 5 if (eff_batch_search and _rcfg.get("provider") == "gemini") else 16
            score_chunks = [score_ai_pool[i : i + chunk_size] for i in range(0, len(score_ai_pool), chunk_size)]
            note_chunks = [note_only_pool[i : i + 30] for i in range(0, len(note_only_pool), 30)]
            total_ai_batches = len(score_chunks) + len(note_chunks)
            ai_workers = max(1, min(8, eff_workers, max(1, total_ai_batches)))
            mode_tag = "联网搜索" if eff_batch_search else "省钱模式"
            if progress_cb:
                progress_cb(
                    stage1_split,
                    f"AI 补充（{mode_tag} · {ai_workers}路并发）：补分 {len(score_ai_pool)} 款 + 仅写点评 {len(note_only_pool)} 款，共 {total_ai_batches} 批...",
                )

            def _stage2_note_chunk(batch: list[dict[str, Any]]) -> tuple[list[int], list[int], list[dict[str, Any]]]:
                if cancel_event and cancel_event.is_set():
                    return [], [], []
                notes_map = _ai_notes_only_batch(batch, settings, cancel_event=cancel_event)
                meta_only: list[int] = []
                for gid, note_txt in notes_map.items():
                    if cancel_event and cancel_event.is_set():
                        break
                    db.update_game_rating_meta(gid, {"gc_score_note": note_txt})
                    meta_only.append(gid)
                return [], meta_only, []

            def _stage2_chunk(batch: list[dict[str, Any]], collect_missed: bool = True) -> tuple[list[int], list[int], list[dict[str, Any]]]:
                if cancel_event and cancel_event.is_set():
                    return [], [], []
                cli = _get_cli()
                ai_map = _ai_enrich_batch(batch, settings, cancel_event=cancel_event, use_web_search=eff_batch_search)
                batch_had_any = bool(ai_map)
                hit_ids: list[int] = []
                meta_only: list[int] = []
                missed_items: list[dict[str, Any]] = []
                for g_item in batch:
                    if cancel_event and cancel_event.is_set():
                        break
                    gid = int(g_item["id"])
                    ai = ai_map.get(gid)
                    if not ai:
                        # Collect omitted items for consolidated batch retry instead of firing costly single-game calls!
                        if collect_missed and batch_had_any:
                            missed_items.append(g_item)
                        continue
                    existing = {r["source"]: r for r in db.list_game_ratings(gid)}
                    manual = {k for k, v in existing.items() if v.get("is_manual")}
                    found_i: dict[str, dict[str, Any]] = {}
                    alias_bag_i: list[str] = []
                    tag_bag_i: dict[str, Any] = {}

                    def _put_i(rec: dict[str, Any] | None) -> None:
                        if not rec:
                            return
                        if rec.get("_tags"):
                            tag_bag_i[rec["source"]] = rec["_tags"]
                        if rec.get("_aliases"):
                            alias_bag_i.extend(rec["_aliases"])
                        if rec.get("score100") is not None and rec["source"] not in manual:
                            cur = found_i.get(rec["source"])
                            if cur:
                                if cur.get("method") in ("api", "scrape") and rec.get("method") == "ai":
                                    return
                                if cur.get("method") in ("api", "scrape") and rec.get("method") in ("api", "scrape"):
                                    if int(cur.get("count") or 0) > int(rec.get("count") or 0):
                                        if not cur.get("url") and rec.get("url"):
                                            cur["url"] = rec["url"]
                                        return
                                    if not rec.get("url") and cur.get("url"):
                                        rec = {**rec, "url": cur["url"]}
                            found_i[rec["source"]] = rec

                    en_cur = _extract_en_name(g_item)
                    probed_prev = set(g_item.get("_probed_en") or [])
                    en_cur, patch = _apply_ai_enrichment(
                        game_id=gid,
                        game=g_item,
                        ai=ai,
                        client=cli,
                        settings=settings,
                        existing=existing,
                        found=found_i,
                        put=_put_i,
                        alias_bag=alias_bag_i,
                        en_name=en_cur,
                        parallel_sources=False,
                        cancel_event=cancel_event,
                        already_probed=probed_prev,
                    )

                    for rec in found_i.values():
                        db.upsert_game_rating(gid, {k: v for k, v in rec.items() if not k.startswith("_")})
                    if tag_bag_i.get("bangumi"):
                        try:
                            from app import game_tags
                            auto_t = game_tags.build_auto_tags(None, tag_bag_i.get("bangumi"))
                            if auto_t:
                                game_tags.apply_auto_tags(gid, auto_t)
                        except Exception:
                            pass
                    if patch:
                        db.update_game_rating_meta(gid, patch)
                    if alias_bag_i:
                        try:
                            db.add_game_aliases(gid, alias_bag_i)
                        except Exception:
                            pass
                    if found_i or patch:
                        recompute_game(gid)
                        if found_i:
                            hit_ids.append(gid)
                        else:
                            meta_only.append(gid)
                    else:
                        meta_only.append(gid)
                return hit_ids, meta_only, missed_items

            done_c = 0
            missed_ai_pool: list[dict[str, Any]] = []
            aex = ThreadPoolExecutor(max_workers=ai_workers, thread_name_prefix="gc-ratings-ai")
            afuts: dict[Any, int] = {}
            b_idx = 0
            for ch in score_chunks:
                b_idx += 1
                afuts[aex.submit(_stage2_chunk, ch, True)] = b_idx
            for ch in note_chunks:
                b_idx += 1
                afuts[aex.submit(_stage2_note_chunk, ch)] = b_idx
            try:
                for fut in as_completed(afuts):
                    done_c += 1
                    try:
                        h_ids, m_only, m_items = fut.result() or ([], [], [])
                        for hid in h_ids:
                            ok_ids.add(int(hid))
                        for mid in m_only:
                            meta_ids.add(int(mid))
                        if m_items:
                            missed_ai_pool.extend(m_items)
                    except Exception as exc:
                        if _ais._is_non_retryable_ai_error(exc) or "鉴权失败" in str(exc) or "401" in str(exc) or "403" in str(exc):
                            abort_exc = exc
                            for f in afuts:
                                f.cancel()
                            break
                    try:
                        if cancel_event and cancel_event.is_set():
                            from app.task_manager import TaskCancelledError
                            raise TaskCancelledError("任务已被用户撤销")
                        if progress_cb:
                            pct = stage1_split + int(done_c / max(1, total_ai_batches) * (99 - stage1_split))
                            handled = min(total, len(ok_ids | meta_ids))
                            progress_cb(pct, f"AI 批量补充 ({ai_workers}路并发) [{done_c}/{total_ai_batches}批 · 新补评分 {len(ok_ids)} · 已核对 {handled}/{total}]")
                    except BaseException as exc:
                        abort_exc = exc
                        for f in afuts:
                            f.cancel()
                        break

                # Consolidated batch retry for any items omitted from partial batch outputs (replaces N single-game calls!)
                if abort_exc is None and missed_ai_pool and not (cancel_event and cancel_event.is_set()):
                    retry_chunks = [missed_ai_pool[i : i + chunk_size] for i in range(0, len(missed_ai_pool), chunk_size)]
                    if progress_cb:
                        progress_cb(99, f"AI 漏项合并补查（{len(missed_ai_pool)} 款 · {len(retry_chunks)} 批）...")
                    rfuts = [aex.submit(_stage2_chunk, ch, False) for ch in retry_chunks]
                    for fut in as_completed(rfuts):
                        try:
                            h_ids, m_only, _ = fut.result() or ([], [], [])
                            for hid in h_ids:
                                ok_ids.add(int(hid))
                            for mid in m_only:
                                meta_ids.add(int(mid))
                        except Exception as exc:
                            if _ais._is_non_retryable_ai_error(exc) or "鉴权失败" in str(exc) or "401" in str(exc) or "403" in str(exc):
                                abort_exc = exc
                                for f in rfuts:
                                    f.cancel()
                                break
                        if cancel_event and cancel_event.is_set():
                            from app.task_manager import TaskCancelledError
                            abort_exc = TaskCancelledError("任务已被用户撤销")
                            for f in rfuts:
                                f.cancel()
                            break
            finally:
                aex.shutdown(wait=(abort_exc is None), cancel_futures=(abort_exc is not None))
    finally:
        with clients_lock:
            for c in all_clients:
                try:
                    c.close()
                except Exception:
                    pass
    if abort_exc is not None:
        from app.task_manager import TaskCancelledError
        if isinstance(abort_exc, TaskCancelledError) or (cancel_event and cancel_event.is_set()):
            raise abort_exc if isinstance(abort_exc, TaskCancelledError) else TaskCancelledError("任务已被用户撤销")
        raise abort_exc
    ok_total = min(total, len(ok_ids))
    meta_only_total = len(meta_ids - ok_ids)
    handled_total = min(total, len(ok_ids | meta_ids))
    summary = (
        f"评分刷新完成（{eff_workers}路并发）：新补评分 {ok_total} 款，核对/补点评 {meta_only_total} 款（共处理 {handled_total}/{total} 款）"
        if meta_only_total > 0
        else f"评分刷新完成（{eff_workers}路并发）：{ok_total}/{total} 款游戏获取到评分"
    )
    return {
        "ok": True,
        "total": total,
        "updated": ok_total,
        "checked": handled_total,
        "workers": eff_workers,
        "summary_text": summary,
    }
