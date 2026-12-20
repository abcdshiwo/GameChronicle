"""AI-assisted Multi-Platform & Port/Remaster vs Remake Merge Analyzer.

Covers ALL platforms in GameChronicle:
  - PC stores (Steam, Epic Games, GOG, Ubisoft, EA App, Battle.net, WeGame, Windows)
  - Modern consoles (Switch / NS2, PlayStation, Xbox / XGP, Xbox 主机)
  - Real handhelds (掌机实机) & Retro emulators (模拟器 · FC/SFC/GBA/NDS/3DS/PSP/PS1/PS2/DC/NGC/Wii/...)

Core judgment rule:
  - Same game across platforms & pure Ports / HD Remasters -> MERGE (preserving independent per-platform playtime via game_editions).
  - Full Remakes / Reimaginings (e.g., Resident Evil 2 PS1 vs RE2 Remake, FF7 PS1 vs FF7 Remake, Persona 3 vs P3R,
    Link's Awakening GBC vs Switch, Silent Hill 2 PS2 vs 2024) & Demos / Sequels -> KEEP SEPARATE and persist exclusions.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Callable

from app import ai_service, db
from app.config import DATA_DIR, is_demo_or_trial_game

CACHE_PATH = DATA_DIR / "ai_merge_cache.json"
_MERGE_STATE_LOCK = threading.RLock()

_GENERIC_SKIP_KEYS = {
    "", "其他", "其它", "未命名", "未命名游戏", "other", "unknown", "game", "demo", "beta", "test",
}

# Edition / port / remaster / remake suffixes stripped ONLY during candidate discovery
# so that both remasters AND remakes enter the same candidate cluster for AI adjudication!
_DISCOVERY_SUFFIX_RE = re.compile(
    r"(?:"
    r"\s*[-:：/·|]?\s*(?:"
    r"hd\s*remaster(?:ed)?|remaster(?:ed)?|hd\s*ver\.?|hd\s*edition|hd\s*collection|"
    r"remake|reimagined|reload(?:ed)?|kiwami|definitive\s+edition|game\s+of\s+the\s+year(?:\s+edition)?|"
    r"goty(?:\s+edition)?|complete\s+edition|director'?s\s+cut|special\s+edition|anniversary\s+edition|"
    r"(?:\d+(?:th|st|nd|rd)?\s*(?:year|anniversary)\s+)?celebration(?:\s+edition)?|"
    r"standard\s+edition|gold\s+edition|platinum\s+edition|digital\s+deluxe(?:\s+edition)?|base\s+game|"
    r"ultimate\s+edition|deluxe\s+edition|enhanced\s+edition|royal|golden|final\s+remix|"
    r"nintendo\s+switch\s+ver\.?|switch\s*版|ps4\s*[&和/+]\s*ps5|ps[1-5]\s*版|for\s+ps[45]|"
    r"pc\s*版|steam\s*版|xbox\s*版|psp\s*版|3ds\s*版|nds\s*版|gba\s*版|gbc\s*版|"
    r"高清重制版?|完全重制版?|重制版?|高清复刻版?|复刻版?|高清版|决定版|终极版|完全版|完整版|"
    r"年度版|导演剪辑版|皇家版|黄金版|加强版|典藏版|豪华版|绝景版|周年纪念版|中文版|汉化版|简体中文|繁体中文|"
    r"ver\.?\s*\d+(?:\.\d+)*"
    r")"
    r")+$",
    re.IGNORECASE,
)

_BRACKET_TAGS_RE = re.compile(
    r"[\(\[【（]\s*(?:u|j|e|c|usa|jpn|eur|chn|chs|cht|jp|us|eu|cn|hk|tw|asia|en|zh|"
    r"汉化|简中|繁中|中文|日版|美版|欧版|港版|原版|重制版?|复刻版?|hd|remake|remaster|switch|ps[1-5]|psp|3ds|nds|gba|gbc|sfc|fc|dc|ngc|wii|"
    r"v\d+(?:\.\d+)*|rev\s*\w*|disc\s*\d+|cd\s*\d+|hack|fix|beta|proto)\s*[\)\]】）]",
    re.IGNORECASE,
)


def _has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", text or ""))


def _platform_slot(g: dict[str, Any]) -> str:
    p = str(g.get("platform") or "Windows").strip()
    sub = str(g.get("sub_platform") or "").strip()
    return f"{p}:{sub}" if sub else p


def _strict_canon_key(name: str) -> str:
    s = (name or "").strip().lower()
    s = s.replace("™", "").replace("®", "").replace("©", "")
    s = re.sub(r"\s*(ps4\s*[&和/+]\s*ps5|ps4\s*版|ps5\s*版|for\s+ps[45]|nintendo\s+switch\s+ver\.?|switch\s*版)\s*$", "", s, flags=re.I)
    s = re.sub(r"[\s_\-:：·'’\".,!?()\[\]【】（）/\\《》]+", "", s)
    return s


def _discovery_root_key(name: str) -> str:
    """Loose root key used ONLY to gather candidate clusters (including remasters & remakes) for AI review."""
    s = (name or "").strip()
    s = s.replace("™", "").replace("®", "").replace("©", "")
    # Strip bracketed region/platform/language tags
    for _ in range(3):
        ns = _BRACKET_TAGS_RE.sub("", s).strip()
        if ns == s:
            break
        s = ns
    # Strip trailing edition / port / remaster / remake suffixes iteratively
    for _ in range(3):
        ns = _DISCOVERY_SUFFIX_RE.sub("", s).strip()
        if ns == s:
            break
        s = ns
    # Also handle Japanese/Chinese "极" suffix for Yakuza Kiwami discovery (e.g. 如龙 极 -> 如龙)
    s_low = s.lower()
    s_low = re.sub(r"[\s_\-:：·'’\".,!?()\[\]【】（）/\\《》]+", "", s_low)
    return s_low


def _stopword_root_key(name: str) -> str:
    """Secondary discovery key ignoring minor English articles ('the'/'a'/'an') so
    'Rise of the Tomb Raider' and Sony PSN's 'Rise of Tomb Raider' enter the same AI candidate group."""
    s = (name or "").strip()
    s = s.replace("™", "").replace("®", "").replace("©", "")
    for _ in range(3):
        ns = _BRACKET_TAGS_RE.sub("", s).strip()
        if ns == s:
            break
        s = ns
    for _ in range(3):
        ns = _DISCOVERY_SUFFIX_RE.sub("", s).strip()
        if ns == s:
            break
        s = ns
    # Strip standalone English articles before collapsing whitespace
    s = re.sub(r"\b(?:the|a|an)\b", " ", s, flags=re.I)
    s_low = re.sub(r"[\s_\-:：·'’\".,!?()\[\]【】（）/\\《》]+", "", s.lower())
    return s_low


def _extract_json_payload(raw_text: str) -> Any:
    parsed = ai_service._extract_json(raw_text or "")
    if parsed is not None:
        return parsed
    txt = (raw_text or "").strip()
    if txt.startswith("```"):
        txt = re.sub(r"^```(?:json)?\s*", "", txt, flags=re.I)
        txt = re.sub(r"\s*```$", "", txt)
    try:
        return json.loads(txt)
    except Exception:
        pass
    m = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])", txt)
    if m:
        return json.loads(m.group(1))
    raise ValueError(f"AI 返回非合法 JSON: {txt[:240]}")


def _game_brief(g: dict[str, Any]) -> dict[str, Any]:
    plat = str(g.get("platform") or "Windows")
    sub = str(g.get("sub_platform") or "")
    hrs = round(int(g.get("total_seconds") or 0) / 3600.0, 1)
    ed_plats = [
        f"{e.get('platform')}/{e.get('sub_platform')}" if e.get("sub_platform") else str(e.get("platform") or "")
        for e in (g.get("editions") or [])
    ]
    return {
        "id": int(g["id"]),
        "name": str(g.get("name") or ""),
        "platform": plat,
        "sub_platform": sub,
        "all_platforms": g.get("all_platforms") or [plat],
        "platform_breakdown": g.get("platform_breakdown") or [],
        "release_year": g.get("release_year"),
        "total_seconds": int(g.get("total_seconds") or 0),
        "hours": hrs,
        "session_count": int(g.get("session_count") or 0),
        "screenshot_count": int(g.get("screenshot_count") or 0),
        "playtime_source": str(g.get("playtime_source") or ""),
        "status": str(g.get("status") or ""),
        "edition_count": int(g.get("edition_count") or 0),
        "editions_summary": ed_plats,
    }


def _pick_default_target_id(members: list[dict[str, Any]]) -> int:
    """Pick the best primary target game (preferring most sessions/screenshots, cover, and playtime)."""
    def _score(g: dict[str, Any]) -> tuple:
        has_cov = 1 if (g.get("cover_path") or g.get("online_cover_path") or g.get("fallback_shot_id")) else 0
        sess = int(g.get("session_count") or 0)
        shots = int(g.get("screenshot_count") or 0)
        eds = int(g.get("edition_count") or 0)
        secs = int(g.get("total_seconds") or 0)
        # Prefer games with sessions/screenshots or editions first, then cover, then highest playtime
        return (1 if (sess > 0 or shots > 0) else 0, eds > 0, has_cov, sess + shots, secs, -int(g["id"]))

    best = max(members, key=_score)
    return int(best["id"])


class _UnionFind:
    def __init__(self) -> None:
        self.parent: dict[int, int] = {}

    def find(self, x: int) -> int:
        if x not in self.parent:
            self.parent[x] = x
            return x
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            if ra < rb:
                self.parent[rb] = ra
            else:
                self.parent[ra] = rb


def _discover_local_clusters(games: list[dict[str, Any]]) -> list[list[int]]:
    """Fast local candidate clustering across ALL platforms (including same-platform cross-language / PSN Trophy duplicates)."""
    uf = _UnionFind()
    by_root: dict[str, list[dict[str, Any]]] = {}
    by_stop: dict[str, list[dict[str, Any]]] = {}
    by_strict: dict[str, list[dict[str, Any]]] = {}
    by_ext_norm: dict[str, list[dict[str, Any]]] = {}
    by_pt_lp: dict[tuple[str, str, int, str], list[dict[str, Any]]] = {}
    by_en_plat: dict[tuple[str, str], list[dict[str, Any]]] = {}

    for g in games:
        names_to_index = [g.get("name") or ""]
        if g.get("en_name"):
            names_to_index.append(g.get("en_name") or "")
        for nm in names_to_index:
            rk = _discovery_root_key(nm)
            stk = _stopword_root_key(nm)
            sk = _strict_canon_key(nm)
            if len(sk) >= 2 and sk not in _GENERIC_SKIP_KEYS:
                by_strict.setdefault(sk, []).append(g)
            if len(rk) >= 2 and rk not in _GENERIC_SKIP_KEYS:
                by_root.setdefault(rk, []).append(g)
            if len(stk) >= 4 and stk not in _GENERIC_SKIP_KEYS:
                by_stop.setdefault(stk, []).append(g)

        # Normalized external_id match (e.g. gog:1454587428 vs gog_1454587428, psn_CUSA03023_00 dupes)
        ext = str(g.get("external_id") or "").strip().lower().replace(":", "_")
        if ext.startswith("xboxone_"):
            ext = "xbox_" + ext[8:]
        if ext:
            by_ext_norm.setdefault(ext, []).append(g)

        # Exact same (platform, sub_platform, playtime >= 60s, last_played) -> certain duplicate (e.g. ELDEN RING vs 艾尔登法环)
        pt = int(g.get("platform_playtime_seconds") or 0)
        lp = str(g.get("platform_last_played") or "").strip()
        if pt >= 60 and lp:
            by_pt_lp.setdefault((str(g.get("platform") or "").lower(), str(g.get("sub_platform") or "").lower(), pt, lp), []).append(g)

        # Same-platform identical en_name (e.g. PS5 ELDEN RING™ vs 艾尔登法环, PS4 女神异闻录 vs 女神異聞錄)
        en_k = _strict_canon_key(g.get("en_name") or "")
        if len(en_k) >= 3 and en_k not in _GENERIC_SKIP_KEYS:
            by_en_plat.setdefault((str(g.get("platform") or "").lower(), en_k), []).append(g)

    def _link_group(items: list[dict[str, Any]], allow_same_slot: bool = False) -> None:
        # Deduplicate game objects by ID
        uniq: dict[int, dict[str, Any]] = {}
        for x in items:
            uniq[int(x["id"])] = x
        u_items = list(uniq.values())
        if len(u_items) < 2 or len(u_items) > 16:
            return
        slots = {_platform_slot(x) for x in u_items}
        strict_keys = {_strict_canon_key(x.get("name") or "") for x in u_items}
        if not allow_same_slot and len(slots) < 2 and len(strict_keys) >= len(u_items):
            return
        first_id = int(u_items[0]["id"])
        for x in u_items[1:]:
            uf.union(first_id, int(x["id"]))

    for items in by_ext_norm.values():
        _link_group(items, allow_same_slot=True)
    for items in by_pt_lp.values():
        _link_group(items, allow_same_slot=True)
    for items in by_en_plat.values():
        _link_group(items, allow_same_slot=True)
    for items in by_strict.values():
        _link_group(items, allow_same_slot=True)
    for items in by_root.values():
        _link_group(items, allow_same_slot=False)
    for items in by_stop.values():
        _link_group(items, allow_same_slot=False)

    # Also detect close prefix pairs where one title is a known edition/remaster/remake of another across platforms
    # e.g., "Persona 3" (PS2) vs "Persona 3 Reload" (Steam), "Final Fantasy X" (PS2) vs "FINAL FANTASY X_X-2 HD Remaster"
    # Group by alphanumeric/CJK first 6+ chars token prefix safely when len >= 6
    by_prefix: dict[str, list[dict[str, Any]]] = {}
    for g in games:
        rk = _discovery_root_key(g.get("name") or "")
        # Only use prefix matching for longer distinctive roots (>= 7 chars for latin, >= 4 chars for CJK)
        if (_has_cjk(rk) and len(rk) >= 4) or (not _has_cjk(rk) and len(rk) >= 8):
            by_prefix.setdefault(rk[:8] if not _has_cjk(rk) else rk[:4], []).append(g)

    for bucket in by_prefix.values():
        if len(bucket) < 2 or len(bucket) > 14:
            continue
        for i in range(len(bucket)):
            g1 = bucket[i]
            k1 = _discovery_root_key(g1.get("name") or "")
            if not k1:
                continue
            for j in range(i + 1, len(bucket)):
                g2 = bucket[j]
                if _platform_slot(g1) == _platform_slot(g2):
                    continue
                k2 = _discovery_root_key(g2.get("name") or "")
                if not k2 or k1 == k2:
                    continue
                short, long = (k1, k2) if len(k1) <= len(k2) else (k2, k1)
                # Ensure `short` is a substantial prefix (>= 60% length) and doesn't end right before a sequel digit!
                if long.startswith(short) and len(short) >= 4:
                    rest = long[len(short):]
                    if rest and (rest[0].isdigit() or rest[0] in "一二三四五六七八九十零"):
                        continue
                    # Only link if the remaining suffix looks like a subtitle/edition/remake/ver/demo/hd (not a different sequel number)
                    min_ratio = 0.48 if len(short) >= 10 else 0.55
                    if len(short) / max(1, len(long)) >= min_ratio:
                        uf.union(int(g1["id"]), int(g2["id"]))

    clusters_map: dict[int, list[int]] = {}
    for gid in uf.parent:
        r = uf.find(gid)
        clusters_map.setdefault(r, []).append(gid)

    return [sorted(ids) for ids in clusters_map.values() if len(ids) >= 2]


def _discover_cross_language_pairs(
    games: list[dict[str, Any]],
    cfg: dict[str, Any],
    cancel_check: Callable[[], bool] | None = None,
) -> list[list[int]]:
    """Ask AI once to spot cross-language (ZH/JP <-> EN) multi-platform or original-vs-remake/port matches."""
    if cancel_check and cancel_check():
        return []
    cjk_games = [g for g in games if _has_cjk(g.get("name") or "")]
    latin_games = [g for g in games if not _has_cjk(g.get("name") or "")]
    if not cjk_games or not latin_games:
        return []

    def _fmt(g: dict[str, Any]) -> str:
        p = _platform_slot(g)
        yr = f",{g['release_year']}" if g.get("release_year") else ""
        return f"{g['id']}|{g['name']}|[{p}{yr}]"

    # Keep prompt crisp & bounded even on giant libraries (prioritize played/emulator/console/distinct titles)
    cjk_sorted = sorted(cjk_games, key=lambda g: (-(int(g.get("total_seconds") or 0) + int(g.get("session_count") or 0) * 600), int(g["id"])))[:900]
    latin_sorted = sorted(latin_games, key=lambda g: (-(int(g.get("total_seconds") or 0) + int(g.get("session_count") or 0) * 600), int(g["id"])))[:1400]

    prompt = (
        "你是资深全平台游戏资料库专家（精通 PC / Switch / PS / Xbox / 掌机实机及 FC/SFC/GB/GBC/GBA/NDS/3DS/PSP/PS1/PS2/DC/NGC/Wii/街机 等全世代模拟器游戏）。\n"
        "下方有两份游戏列表：列表 A 为中日文标题，列表 B 为英文/罗马音标题（格式：ID|游戏名|[平台,年份]）。\n"
        "请找出**跨列表（中日英跨语言）以及列表 A 内部不同中文译名（如「口袋妖怪↔宝可梦」「马里奥↔马力欧」「生化危机↔恶灵古堡」「最终幻想↔太空战士」）**中，指向「同一款游戏（跨平台/移植/高清复刻）」或「原版与重制版关系」的所有配对组。\n"
        "要求：\n"
        "1. 重点覆盖模拟器/掌机与现代平台之间的跨语言与异译名对应，例如：《最终幻想6》(GBA) ↔ FINAL FANTASY VI、《合金弹头》(街机) ↔ Metal Slug、《拳皇98》↔ THE KING OF FIGHTERS '98、《生化危机2》(PS1) ↔ Resident Evil 2、《怪物猎人 崛起》↔ MONSTER HUNTER RISE、《双人成行》↔ It Takes Two、《如龙 极》↔ Yakuza Kiwami、《塞尔达传说 织梦岛》↔ Link's Awakening 等。\n"
        "2. 不同续作（如 1 代和 2 代、生化2和生化3）不要放进同一组；只把真正属于同作多平台/移植复刻/原版与重制版关系的 ID 放入同一数组。\n"
        "3. 不确定或无关的不要编造，只返回确凿的 ID 组。\n"
        "仅返回严格 JSON：{\"groups\": [[id1, id2, ...], ...]}\n\n"
        "=== 列表 A（中日文标题）===\n"
        + "\n".join(_fmt(g) for g in cjk_sorted)
        + "\n\n=== 列表 B（英文标题）===\n"
        + "\n".join(_fmt(g) for g in latin_sorted)
    )

    try:
        res = ai_service._call_llm(
            cfg,
            [{"type": "text", "text": prompt}],
            expect_json=True,
            temperature=0.1,
        )
        parsed = _extract_json_payload(res["text"])
        raw_groups = parsed.get("groups") if isinstance(parsed, dict) else (parsed if isinstance(parsed, list) else [])
        valid_ids = {int(g["id"]) for g in games}
        out: list[list[int]] = []
        for grp in raw_groups or []:
            if not isinstance(grp, list):
                continue
            ids = sorted({int(x) for x in grp if str(x).isdigit() and int(x) in valid_ids})
            if len(ids) >= 2:
                out.append(ids)
        return out
    except Exception:
        # Cross-language discovery is a bonus pass — never fail the entire analysis if it hits rate limits
        return []


_EXT_ID_PLATFORM_PREFIXES = (
    ("nintendo_", "Switch / NS2"),
    ("psn_", "PlayStation"),
    ("steam_", "Steam"),
    ("epic_", "Epic Games"),
    ("gog_", "GOG"),
    ("xbox_", "Xbox / XGP"),
    ("ubisoft_", "Ubisoft"),
)

_EXPLICIT_PORT_OR_CLASSIC_RE = re.compile(
    r"(?:nintendo\s*(?:switch\s*online|classics)|virtual\s*console|arcade\s*archives|"
    r"\bhd\b|remaster(?:ed)?|collection|anniversary|anthology|classic\s*edition|复刻|高清|合集|绝景版)",
    re.I,
)

_EMU_REGION_TAG_RE = re.compile(
    r"^(?:(?:模拟版|刻盘版|整合版|修正版|测试版|原版|完全版|典藏版|高清版|HD|"
    r"简中汉化|繁中汉化|中文汉化|汉化版?|简中|繁中|中文|日版|美版|欧版|港版|台版|亚版|英文版|多国语言|官中|Hack|MOD)[\s·\-_/]*)+$",
    re.I,
)


def _is_retro_game(m: dict[str, Any]) -> bool:
    plat = str(m.get("platform") or "")
    return plat in ("模拟器", "掌机实机")


def _is_ns2_native_game(m: dict[str, Any]) -> bool:
    """Detect Nintendo Switch 2 native titles (BEE 0400... TitleID), distinct from Switch 1 (HAC 0100...)."""
    eid = str(m.get("external_id") or "").lower()
    return eid.startswith("nintendo_bee_0400")


def _hardware_generation_hint(m: dict[str, Any]) -> str:
    plat = str(m.get("platform") or "")
    sub = str(m.get("sub_platform") or "")
    eid = str(m.get("external_id") or "").lower()
    nm = str(m.get("name") or "")
    if eid.startswith("nintendo_bee_0400"):
        return "Nintendo Switch 2 原生新作/新世代版 (BEE-0400, 2025-2026)"
    if eid.startswith("nintendo_bee_0100") or "switch 2 edition" in nm.lower():
        return "Nintendo Switch 2 升级版 (Switch 2 Edition, BEE-0100)"
    if eid.startswith("nintendo_hac_"):
        return "Nintendo Switch 1 (HAC)"
    if plat == "模拟器" and sub:
        return f"经典复古机种模拟器 ({sub})"
    if plat == "掌机实机":
        return f"复古掌机实机 ({sub or '掌机'})"
    return plat or "PC"


def _is_unsafe_cross_gen_pair(a: dict[str, Any], b: dict[str, Any]) -> str:
    """Deterministic safety guard: prevent retro ROMs from auto-merging with NS2 native (BEE-0400) releases."""
    pairs = ((a, b), (b, a))
    for retro, modern in pairs:
        if _is_retro_game(retro) and _is_ns2_native_game(modern):
            m_name = str(modern.get("name") or "")
            if not _EXPLICIT_PORT_OR_CLASSIC_RE.search(m_name):
                r_sub = str(retro.get("sub_platform") or retro.get("platform") or "复古机种")
                return (
                    f"《{m_name}》为 Nintendo Switch 2 原生世代软件（TitleID: {modern.get('external_id')}），"
                    f"与 {r_sub} 复古原版跨越多个主机世代且无官方复刻/NSO 标识，系统保守按重制/独立版本拦截，避免误合并。"
                )
    return ""


def _adjudicate_batch(
    batch: list[tuple[int, list[dict[str, Any]]]],
    cfg: dict[str, Any],
) -> list[dict[str, Any]]:
    """Ask AI to classify each candidate cluster into mergeable ports/remasters vs unmergeable remakes/different games."""
    clusters_desc: list[dict[str, Any]] = []
    for cid, members in batch:
        clusters_desc.append(
            {
                "cluster_id": cid,
                "games": [
                    {
                        "id": int(m["id"]),
                        "name": m.get("name") or "",
                        "platform": m.get("platform") or "",
                        "sub_platform": m.get("sub_platform") or "",
                        "hardware_hint": _hardware_generation_hint(m),
                        "external_id": m.get("external_id") or "",
                        "release_year": m.get("release_year"),
                        "last_played": (m.get("last_played_at") or m.get("platform_last_played") or "")[:10],
                        "hours": round(int(m.get("total_seconds") or 0) / 3600.0, 1),
                        "playtime_source": m.get("playtime_source") or "",
                        "editions": [
                            f"{e.get('platform')}/{e.get('sub_platform')}" if e.get("sub_platform") else str(e.get("platform") or "")
                            for e in (m.get("editions") or [])
                        ],
                    }
                    for m in members
                ],
            }
        )

    prompt = (
        "你是极其严谨的全平台游戏历史与版本架构专家（覆盖 PC、PlayStation、Switch 1 / Switch 2、Xbox、掌机实机及 FC/SFC/N64/GB/GBC/GBA/NDS/3DS/PSP/PS1/PS2/DC/NGC/Wii 等全世代模拟器）。\n"
        "用户希望整理自己的多平台游戏库，将**同一款游戏的不同平台版、纯粹的移植版（Port）或高清复刻版（HD Remaster）**合并成一条多平台档案（各平台独立计时、全平台可汇总），但**严格禁止把「完全重制版（Remake）」和「原版」合并**！\n\n"
        "【核心判定铁律（务必严格执行，「宁可拦截，绝不误合」）】\n"
        "1. ✅ 可以合并（放入 merge_groups）：\n"
        "   - `same_game`：同一游戏在不同平台的同期发行版（如 Switch + Steam + Xbox 的《Monster Hunter Rise》，PS + Steam 的《Monster Hunter: World》，Steam + PS4/PS5 的《双人成行》，Steam + Epic + GOG + PS 的同款游戏，同款作品的 Switch 1 版与 Switch 2 Edition 升级版如 `BEE-0100`）。\n"
        "   - `port_remaster`：**确凿无疑**的纯粹移植版（Port）或高清复刻版（HD Remaster）（底层核心引擎、关卡结构与玩法主干基本一致，仅做画质分辨率帧率升级、跨世代移植或整合 DLC，例如：PS2《Final Fantasy X》↔ Steam/PS《FFX HD Remaster》；3DS《MHXX》↔ Switch《MHXX》；PSV《Persona 4 Golden》↔ Steam/Switch；PS3/PS4《The Last of Us Remastered》；PC/PS《Skyrim》与《Skyrim Special Edition》；Wii《天空之剑》↔ Switch《天空之剑 HD》；PS2/Wii《大神》↔ Steam《大神 绝景版》）。\n"
        "2. 🚫 绝对禁止合并（放入 blocked_groups）：\n"
        "   - `remake`：**完全重制版（Full Remake / Reimagining）、大幅重构的跨世代新版，以及任何无法 100% 确定底层架构的跨多世代复古↔现代同名版本**！典型例子：\n"
        "     * 《生化危机2》(PS1/N64/DC 1998) ≠ 《生化危机2 重制版 / Resident Evil 2 (2019)》\n"
        "     * 《生化危机3》(PS1 1999) ≠ 《生化危机3 重制版 (2020)》；《生化危机4》(2005) ≠ 《生化危机4 重制版 (2023)》\n"
        "     * 《最终幻想7》(PS1 1997) ≠ 《FINAL FANTASY VII REMAKE / REBIRTH》\n"
        "     * 《寂静岭2》(PS2 2001) ≠ 《SILENT HILL 2 (2024)》\n"
        "     * 《女神异闻录3 / P3P》(PS2/PSP) ≠ 《Persona 3 Reload》\n"
        "     * 《塞尔达传说 时之笛》(N64/NGC 1998) ≠ 《时之笛 3D》(3DS 2011) ≠ 《ゼルダの伝説 時のオカリナ》(Nintendo Switch 2 原生版 `BEE-0400`)\n"
        "     * 《塞尔达传说 织梦岛》(GB/GBC) ≠ 《塞尔达传说 织梦岛 (Switch 2019)》\n"
        "     * 《恶魔之魂》(PS3) ≠ 《Demon's Souls (PS5)》；《死亡空间》(2008) ≠ 《Dead Space (2023)》\n"
        "     * 《如龙 / 如龙2》(PS2) ≠ 《如龙 极 / 极2 (Yakuza Kiwami)》\n"
        "     * 《宝可梦 钻石/珍珠》(NDS) ≠ 《晶灿钻石/明亮珍珠》(Switch)；红绿≠火红叶绿；金银≠心金魂银；红蓝宝石≠ORAS\n"
        "     * 《空之轨迹 FC》(PC/PSP) ≠ 《空之轨迹 the 1st》(3D重制)；《勇者斗恶龙7》(PS1/3DS) ≠ 《勇者斗恶龙 VII Reimagined》(NS2)\n"
        "     * 《超级马力欧RPG》(SFC) ≠ Switch 重制；《Live A Live》(SFC) ≠ HD-2D 重制；《星际火狐》(SFC/N64) ≠ 《Star Fox》(NS2 原生版)\n"
        "     * **【NS2 / 跨多世代保守铁律】**：注意检查每个游戏的 `hardware_hint` 与 `external_id`！凡是标有 `Nintendo Switch 2 原生新作/新世代版 (BEE-0400)`（2025–2026 发售）或 PS5/现代 PC 同名游戏，与 FC/SFC/N64/NGC/PS1/PS2/GB/GBA/3DS 等古早主机 ROM 碰撞时：**除非标题明确带有 `HD` / `Remastered` / `Collection` / `Nintendo Switch Online` / `Nintendo Classics` 且你 100% 确定只是原底版移植，否则一律保守判为 `remake` 拦截，绝不可合并！** 若你对 2025–2026 年的新版底层架构不确定，也必须遵循「宁可拦截，绝不误合」放入 `blocked_groups`！\n"
        "     * 注意：即便英文名一字不差（如 PS1 `Resident Evil 2` 和 Steam `Resident Evil 2`），只要平台世代或年份说明一个是老原版、一个是现代完全重制版，就必须拆入 `remake`！如果重制版自身有多个现代平台（如 RE2 2019 的 Steam 和 PS5），那两个现代版可以放进 `merge_groups`，同时将 PS1 原版与重制版记入 `blocked_groups`（category=\"remake\"）！\n"
        "   - `different`：不同游戏、正统续作、独立外传、附加内容/DLC/特典包/OST、或 **试玩版/Demo/Beta/测试服 与 正式版**。\n\n"
        "【返回格式】\n"
        "请严格返回 JSON 对象（不要输出任何 Markdown 解释文字）：\n"
        "{\n"
        "  \"results\": [\n"
        "    {\n"
        "      \"cluster_id\": 0,\n"
        "      \"merge_groups\": [\n"
        "        {\n"
        "          \"game_ids\": [101, 202],\n"
        "          \"relation\": \"same_game\" 或 \"port_remaster\",\n"
        "          \"suggested_name\": \"推荐统一展示名\",\n"
        "          \"confidence\": \"high\" 或 \"medium\",\n"
        "          \"reason\": \"25~60字精炼中文判定理由\"\n"
        "        }\n"
        "      ],\n"
        "      \"blocked_groups\": [\n"
        "        {\n"
        "          \"game_ids\": [301, 101],\n"
        "          \"category\": \"remake\" 或 \"different\",\n"
        "          \"reason\": \"25~60字精炼中文说明为何不可合并\"\n"
        "        }\n"
        "      ]\n"
        "    }\n"
        "  ]\n"
        "}\n\n"
        "待分析候选组数据：\n"
        + json.dumps(clusters_desc, ensure_ascii=False)
    )

    last_exc: Exception | None = None
    res = None
    for attempt in range(2):
        try:
            res = ai_service._call_llm(
                cfg,
                [{"type": "text", "text": prompt}],
                expect_json=True,
                temperature=0.1,
            )
            break
        except Exception as exc:
            last_exc = exc
            if ai_service._is_non_retryable_ai_error(exc) or attempt >= 1:
                raise
            time.sleep(1.2)
    if res is None:
        raise last_exc or RuntimeError("AI 多平台分析请求失败")
    parsed = _extract_json_payload(res["text"])
    if isinstance(parsed, dict) and isinstance(parsed.get("results"), list):
        return parsed["results"]
    if isinstance(parsed, list):
        return parsed
    return []


def _load_exclusion_map() -> dict[tuple[int, int], dict[str, Any]]:
    """Load persisted Remake/Independent pair exclusions keyed by sorted (a, b)."""
    raw = db.get_all_settings().get("ai_merge_exclusions", [])
    if not isinstance(raw, list):
        return {}
    out: dict[tuple[int, int], dict[str, Any]] = {}
    for item in raw:
        if isinstance(item, dict):
            a, b = int(item.get("a") or 0), int(item.get("b") or 0)
            if a > 0 and b > 0 and a != b:
                k = (min(a, b), max(a, b))
                reason = str(item.get("reason") or "")
                src = str(item.get("source") or "").strip().lower()
                if src not in ("user", "ai"):
                    src = "user" if ("用户手动" in reason or "用户标记" in reason) else "ai"
                out[k] = {
                    "a": k[0],
                    "b": k[1],
                    "category": str(item.get("category") or "remake"),
                    "reason": reason,
                    "source": src,
                }
        elif isinstance(item, list) and len(item) >= 2:
            a, b = int(item[0] or 0), int(item[1] or 0)
            if a > 0 and b > 0 and a != b:
                k = (min(a, b), max(a, b))
                out[k] = {"a": k[0], "b": k[1], "category": "remake", "reason": "", "source": "ai"}
    return out


def _split_excluded_group(
    gids: list[int],
    excl_map: dict[tuple[int, int], dict[str, Any]],
    games_by_id: dict[int, dict[str, Any]] | None = None,
) -> tuple[list[int], list[tuple[int, int, dict[str, Any]]]]:
    """Filter a merge group against excluded pairs.

    Returns (allowed_gids, hit_excluded_pairs). For a 2-game excluded group, allowed_gids is [].
    For >2-game groups where only a subset conflicts, keeps the largest conflict-free subset (>=2).
    """
    uniq = sorted({int(x) for x in gids if int(x) > 0})
    if len(uniq) < 2 or not excl_map:
        return uniq, []
    hits: list[tuple[int, int, dict[str, Any]]] = []
    conflict_adj: dict[int, set[int]] = {gid: set() for gid in uniq}
    for i in range(len(uniq)):
        for j in range(i + 1, len(uniq)):
            k = (uniq[i], uniq[j])
            if k in excl_map:
                hits.append((k[0], k[1], excl_map[k]))
                conflict_adj[k[0]].add(k[1])
                conflict_adj[k[1]].add(k[0])
    if not hits:
        return uniq, []
    if len(uniq) == 2:
        return [], hits
    # Greedily keep the largest mutually compatible subset (preferring higher-playtime titles)
    order = sorted(
        uniq,
        key=lambda gid: (
            len(conflict_adj[gid]),
            -(int((games_by_id or {}).get(gid, {}).get("total_seconds") or 0)),
            gid,
        ),
    )
    kept: list[int] = []
    for gid in order:
        if all((min(gid, other), max(gid, other)) not in excl_map for other in kept):
            kept.append(gid)
    kept.sort()
    return (kept if len(kept) >= 2 else []), hits


def _make_blocked_entry(
    gids: list[int],
    games_by_id: dict[int, dict[str, Any]],
    category: str = "remake",
    reason: str = "",
    source: str = "ai",
) -> dict[str, Any]:
    sids = sorted({int(x) for x in gids if int(x) in games_by_id})
    cat = category if category in ("remake", "different") else "remake"
    if source == "user":
        label = "用户标记保留独立"
        default_reason = "已手动标记为独立作品/重制版，不再自动建议合并。"
    else:
        label = "完全重制版 (Remake)" if cat == "remake" else "不同作品 / 试玩版"
        default_reason = "AI 判定为独立作品或完全重制版，不建议合并。"
    return {
        "id": f"b_{'_'.join(str(x) for x in sids)}",
        "game_ids": sids,
        "category": cat,
        "category_label": label,
        "source": source,
        "reason": (reason or default_reason).strip(),
        "games": [_game_brief(games_by_id[gid]) for gid in sids],
    }


def load_cached_analysis() -> dict[str, Any] | None:
    with _MERGE_STATE_LOCK:
        if not CACHE_PATH.exists():
            return None
        try:
            raw_text = CACHE_PATH.read_text(encoding="utf-8")
        except Exception:
            return None
    try:
        data = json.loads(raw_text)
        if not isinstance(data, dict):
            return None
        # Hydrate against current DB & active exclusions so deleted/merged/independent pairs never resurface!
        games_by_id = {int(g["id"]): g for g in db.list_games()}
        excl_map = _load_exclusion_map()

        clean_blocked: list[dict[str, Any]] = []
        seen_block_keys: set[tuple[int, ...]] = set()
        for blk in data.get("blocked_groups") or []:
            gids = sorted({int(x) for x in (blk.get("game_ids") or []) if int(x) in games_by_id})
            if len(gids) < 2:
                continue
            key = tuple(gids)
            if key in seen_block_keys:
                continue
            seen_block_keys.add(key)
            # Detect whether any pair in this blocked card is user-marked
            blk_source = str(blk.get("source") or "").strip().lower()
            blk_reason = str(blk.get("reason") or "")
            if blk_source not in ("user", "ai"):
                blk_source = "user" if ("用户手动" in blk_reason or "用户标记" in blk_reason) else "ai"
            for i in range(len(gids)):
                for j in range(i + 1, len(gids)):
                    ex = excl_map.get((gids[i], gids[j]))
                    if ex and ex.get("source") == "user":
                        blk_source = "user"
                        if ex.get("reason"):
                            blk_reason = ex["reason"]
            entry = dict(blk)
            entry["game_ids"] = gids
            entry["source"] = blk_source
            entry["reason"] = blk_reason
            if blk_source == "user":
                entry["category_label"] = "用户标记保留独立"
            entry["games"] = [_game_brief(games_by_id[gid]) for gid in gids]
            clean_blocked.append(entry)

        clean_merges: list[dict[str, Any]] = []
        for grp in data.get("merge_suggestions") or []:
            gids = sorted({int(x) for x in (grp.get("game_ids") or []) if int(x) in games_by_id})
            if len(gids) < 2:
                continue
            cross_gen_excl: dict[tuple[int, int], dict[str, Any]] = {}
            for i in range(len(gids)):
                for j in range(i + 1, len(gids)):
                    guard_reason = _is_unsafe_cross_gen_pair(games_by_id[gids[i]], games_by_id[gids[j]])
                    if guard_reason:
                        cross_gen_excl[(gids[i], gids[j])] = {
                            "a": gids[i], "b": gids[j], "category": "remake", "reason": guard_reason, "source": "ai",
                        }
            combined_excl = {**excl_map, **cross_gen_excl} if cross_gen_excl else excl_map
            kept_gids, hit_excl = _split_excluded_group(gids, combined_excl, games_by_id)
            for a, b, ex in hit_excl:
                bkey = (a, b)
                if bkey not in seen_block_keys and a in games_by_id and b in games_by_id:
                    seen_block_keys.add(bkey)
                    clean_blocked.insert(
                        0 if ex.get("source") == "user" else len(clean_blocked),
                        _make_blocked_entry(
                            [a, b],
                            games_by_id,
                            category=str(ex.get("category") or "remake"),
                            reason=str(ex.get("reason") or ""),
                            source=str(ex.get("source") or "ai"),
                        ),
                    )
            if len(kept_gids) < 2:
                continue
            members = [games_by_id[gid] for gid in kept_gids]
            entry = dict(grp)
            entry["game_ids"] = kept_gids
            entry["games"] = [_game_brief(m) for m in members]
            if int(entry.get("target_id") or 0) not in kept_gids:
                entry["target_id"] = _pick_default_target_id(members)
            clean_merges.append(entry)

        # Put user-marked blocked groups first for visibility
        clean_blocked.sort(key=lambda x: (0 if x.get("source") == "user" else 1, 0 if x.get("category") == "remake" else 1))
        data["merge_suggestions"] = clean_merges
        data["blocked_groups"] = clean_blocked
        return data
    except Exception:
        return None


def _save_cache(payload: dict[str, Any]) -> None:
    with _MERGE_STATE_LOCK:
        tmp_path: Path | None = None
        try:
            CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = CACHE_PATH.parent / f".{CACHE_PATH.name}.{secrets.token_hex(4)}.tmp"
            tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp_path, CACHE_PATH)
            tmp_path = None
        except Exception:
            pass
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except Exception:
                    pass


def _persist_exclusions(
    blocked_groups: list[dict[str, Any]],
    merge_suggestions: list[dict[str, Any]] | None = None,
    source: str = "ai",
) -> int:
    """Persist AI-detected or user-marked Remake/Different pairs into settings['ai_merge_exclusions']."""
    with _MERGE_STATE_LOCK:
        seen = _load_exclusion_map()
        # Never block two IDs that AI explicitly placed into the same merge_group
        # (unless the user explicitly marked them independent — user rules always win!).
        allowed_merge_pairs: set[tuple[int, int]] = set()
        for mg in (merge_suggestions or []):
            mids = sorted({int(x) for x in (mg.get("game_ids") or []) if int(x) > 0})
            for i in range(len(mids)):
                for j in range(i + 1, len(mids)):
                    allowed_merge_pairs.add((mids[i], mids[j]))

        added = 0
        for blk in blocked_groups:
            gids = sorted({int(x) for x in (blk.get("game_ids") or []) if int(x) > 0})
            cat = str(blk.get("category") or "remake")
            reason = str(blk.get("reason") or "")
            blk_src = str(blk.get("source") or source or "ai").strip().lower()
            if blk_src not in ("user", "ai"):
                blk_src = "ai"
            for i in range(len(gids)):
                for j in range(i + 1, len(gids)):
                    k = (gids[i], gids[j])
                    if blk_src != "user" and k in allowed_merge_pairs:
                        continue
                    prev = seen.get(k)
                    # Never allow an AI run to overwrite a manual user exclusion!
                    if prev and prev.get("source") == "user" and blk_src != "user":
                        continue
                    if prev is None:
                        added += 1
                    seen[k] = {"a": k[0], "b": k[1], "category": cat, "reason": reason, "source": blk_src}

        # Prune pairs referencing deleted games (lightweight SELECT id query)
        valid_ids = db.get_all_game_ids()
        final_list = [v for (a, b), v in sorted(seen.items()) if a in valid_ids and b in valid_ids]
        db.update_settings({"ai_merge_exclusions": final_list})
        return added


def add_manual_exclusion(game_ids: list[int], category: str = "remake", reason: str = "用户手动判定为独立作品/重制版") -> dict[str, Any]:
    ids = sorted({int(x) for x in game_ids if int(x) > 0})
    if len(ids) < 2:
        return {"ok": False, "count": 0}
    with _MERGE_STATE_LOCK:
        added = _persist_exclusions(
            [{"game_ids": ids, "category": category, "reason": reason, "source": "user"}],
            source="user",
        )
        # Immediately sync on-disk AI cache so reopening the modal never shows this group again!
        cached = load_cached_analysis()
        if cached is not None:
            _save_cache(cached)
        return {"ok": True, "added": added}


def remove_exclusion(game_ids: list[int]) -> dict[str, Any]:
    """Remove exclusion rules for the given game_ids pair(s) so they may be merged or reconsidered."""
    ids = sorted({int(x) for x in game_ids if int(x) > 0})
    if len(ids) < 2:
        return {"ok": False, "removed": 0}
    drop_pairs = {(ids[i], ids[j]) for i in range(len(ids)) for j in range(i + 1, len(ids))}
    with _MERGE_STATE_LOCK:
        seen = _load_exclusion_map()
        removed = 0
        for k in drop_pairs:
            if k in seen:
                del seen[k]
                removed += 1
        db.update_settings({"ai_merge_exclusions": [v for _, v in sorted(seen.items())]})

        # Also remove matching blocked_groups card from on-disk cache
        if CACHE_PATH.exists():
            try:
                data = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("blocked_groups"), list):
                    id_set = set(ids)
                    data["blocked_groups"] = [
                        blk for blk in data["blocked_groups"]
                        if set(int(x) for x in (blk.get("game_ids") or [])) != id_set
                    ]
                    _save_cache(data)
            except Exception:
                pass
        return {"ok": True, "removed": removed}


def run_ai_merge_analysis(
    include_cross_language: bool = True,
    include_emulators: bool = True,
    progress_cb: Callable[[int, str], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Run full-library AI multi-platform & port/remaster vs remake merge analysis."""
    settings = db.get_all_settings()
    cfg = ai_service._resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = ai_service._resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」页面配置后再使用 AI 多平台分析。")
    # Cap thinking level to LOW on bulk library merge analysis to prevent runaway thinking token bills
    cfg = ai_service.cap_batch_thinking(cfg, "LOW")

    def _prog(pct: int, msg: str) -> None:
        if progress_cb:
            progress_cb(pct, msg)

    _prog(5, "正在读取全平台游戏库（含 PC / 主机 / 掌机 / 模拟器）...")
    all_games = db.list_games()
    hide_demos = bool(settings.get("hide_demo_games", True))
    games = [
        g for g in all_games
        if (include_emulators or str(g.get("platform") or "") not in ("模拟器", "掌机实机"))
        and (not hide_demos or not is_demo_or_trial_game(str(g.get("name") or "")))
    ]
    games_by_id = {int(g["id"]): g for g in games}

    _prog(12, f"正在扫描 {len(games)} 款游戏的本地跨平台与跨版本候选组...")
    local_clusters = _discover_local_clusters(games)

    uf = _UnionFind()
    for cl in local_clusters:
        for gid in cl[1:]:
            uf.union(cl[0], gid)

    cross_lang_count = 0
    if include_cross_language and not (cancel_check and cancel_check()):
        _prog(22, f"已发现 {len(local_clusters)} 组本地候选，正在通过 AI 发现中日英跨语言多平台配对...")
        xl_groups = _discover_cross_language_pairs(games, cfg, cancel_check=cancel_check)
        cross_lang_count = len(xl_groups)
        for grp in xl_groups:
            valid = [x for x in grp if x in games_by_id]
            if len(valid) >= 2:
                for gid in valid[1:]:
                    uf.union(valid[0], gid)

    merged_map: dict[int, list[int]] = {}
    for gid in uf.parent:
        r = uf.find(gid)
        merged_map.setdefault(r, []).append(gid)

    final_clusters: list[list[dict[str, Any]]] = []
    for ids in merged_map.values():
        uniq = sorted({i for i in ids if i in games_by_id})
        if len(uniq) >= 2:
            # Cap oversized noisy clusters to 12 most relevant items
            members = [games_by_id[i] for i in uniq]
            if len(members) > 12:
                members.sort(key=lambda x: -(int(x.get("total_seconds") or 0) + int(x.get("session_count") or 0) * 600))
                members = members[:12]
            final_clusters.append(members)

    # Sort clusters: those involving emulators/handhelds or high playtime first so user sees rich results
    final_clusters.sort(
        key=lambda ms: (
            -sum(int(m.get("total_seconds") or 0) for m in ms),
            -len(ms),
            str(ms[0].get("name") or "").lower(),
        )
    )

    if not final_clusters:
        payload = {
            "analyzed_at": db.now_iso(),
            "model": cfg["model"],
            "total_games_scanned": len(games),
            "candidate_clusters": 0,
            "cross_lang_found": cross_lang_count,
            "merge_suggestions": [],
            "blocked_groups": [],
        }
        _save_cache(payload)
        _prog(100, "分析完成：未发现可合并的多平台重复游戏")
        return payload

    # Respect previously persisted exclusion rules (both user-marked "设为独立" and already-blocked pairs):
    # Skip sending clusters whose every pair is already excluded so we never waste tokens or flip-flop!
    excl_map = _load_exclusion_map()
    clusters_for_ai: list[list[dict[str, Any]]] = []
    merge_suggestions: list[dict[str, Any]] = []
    blocked_groups: list[dict[str, Any]] = []
    seen_merge_keys: set[tuple[int, ...]] = set()
    seen_block_keys: set[tuple[int, ...]] = set()

    for ms in final_clusters:
        c_ids = sorted(int(m["id"]) for m in ms)
        all_excluded = True
        first_ex: dict[str, Any] | None = None
        any_user = False
        for i in range(len(c_ids)):
            for j in range(i + 1, len(c_ids)):
                ex = excl_map.get((c_ids[i], c_ids[j]))
                if not ex:
                    all_excluded = False
                    break
                if first_ex is None or (ex.get("source") == "user" and not any_user):
                    first_ex = ex
                if ex.get("source") == "user":
                    any_user = True
            if not all_excluded:
                break
        if all_excluded and first_ex is not None:
            bkey = tuple(c_ids)
            if bkey not in seen_block_keys:
                seen_block_keys.add(bkey)
                blocked_groups.append(
                    _make_blocked_entry(
                        c_ids,
                        games_by_id,
                        category=str(first_ex.get("category") or "remake"),
                        reason=str(first_ex.get("reason") or ""),
                        source="user" if any_user else str(first_ex.get("source") or "ai"),
                    )
                )
        else:
            clusters_for_ai.append(ms)

    batch_size = 18
    batches = [
        [(idx, clusters_for_ai[idx]) for idx in range(i, min(i + batch_size, len(clusters_for_ai)))]
        for i in range(0, len(clusters_for_ai), batch_size)
    ]

    eff_workers = max(1, min(6, len(batches)))
    completed_batches: list[tuple[list[tuple[int, list[dict[str, Any]]]], list[dict[str, Any]]]] = []
    batch_errors: list[Exception] = []
    if batches:
        _prog(32, f"AI ({cfg['model']} · {eff_workers}路并发) 正在甄别移植/复刻与重制版（共 {len(batches)} 批，待判 {len(clusters_for_ai)} 组）...")
        done_b = 0
        from app.task_manager import task_manager as _tm
        parent_tid = _tm.get_current_task_id()

        def _adjudicate_bound(b_arg: list[tuple[int, list[dict[str, Any]]]]) -> list[dict[str, Any]]:
            prev_tid = _tm.bind_current_task(parent_tid)
            try:
                return _adjudicate_batch(b_arg, cfg)
            finally:
                _tm.bind_current_task(prev_tid)

        ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-merge")
        try:
            futs = {ex.submit(_adjudicate_bound, batch): (b_idx, batch) for b_idx, batch in enumerate(batches)}
            for fut in as_completed(futs):
                if cancel_check and cancel_check():
                    for f in futs:
                        f.cancel()
                    raise RuntimeError("用户已取消 AI 多平台分析")
                b_idx, batch = futs[fut]
                try:
                    batch_results = fut.result()
                    completed_batches.append((batch, batch_results))
                except Exception as exc:
                    if ai_service._is_non_retryable_ai_error(exc):
                        for f in futs:
                            f.cancel()
                        raise
                    batch_errors.append(exc)
                done_b += 1
                pct = 32 + int((done_b / max(1, len(batches))) * 60)
                _prog(pct, f"AI ({cfg['model']} · {eff_workers}路并发) 已完成 {done_b}/{len(batches)} 批（待判 {len(clusters_for_ai)} 组）...")
        finally:
            ex.shutdown(wait=False, cancel_futures=True)
        if not completed_batches and batch_errors:
            raise batch_errors[-1]

    claimed_merge_gids: set[int] = set()
    for batch, batch_results in completed_batches:
        cluster_member_ids = {cid: {int(m["id"]) for m in ms} for cid, ms in batch}

        for item in batch_results:
            if not isinstance(item, dict):
                continue
            raw_cid = item.get("cluster_id")
            try:
                cid = int(raw_cid) if raw_cid is not None else None
            except (TypeError, ValueError):
                cid = None
            allowed_ids = cluster_member_ids.get(cid) if cid is not None else None

            for mg in (item.get("merge_groups") or []):
                if not isinstance(mg, dict):
                    continue
                gids = sorted({
                    int(x) for x in (mg.get("game_ids") or [])
                    if str(x).isdigit() and int(x) in games_by_id and (allowed_ids is None or int(x) in allowed_ids)
                })
                if len(gids) < 2:
                    continue
                # Deterministic cross-generation guard: block retro ROM <-> Switch 2 native (BEE-0400) mis-merges
                cross_gen_excl: dict[tuple[int, int], dict[str, Any]] = {}
                for i in range(len(gids)):
                    for j in range(i + 1, len(gids)):
                        ga, gb = games_by_id[gids[i]], games_by_id[gids[j]]
                        guard_reason = _is_unsafe_cross_gen_pair(ga, gb)
                        if guard_reason:
                            cross_gen_excl[(gids[i], gids[j])] = {
                                "a": gids[i],
                                "b": gids[j],
                                "category": "remake",
                                "reason": guard_reason,
                                "source": "ai",
                            }
                combined_excl = {**excl_map, **cross_gen_excl} if cross_gen_excl else excl_map
                # Hard guard: NEVER suggest merging any pair that is in excl_map or blocked by cross-gen guard!
                kept_gids, hit_excl = _split_excluded_group(gids, combined_excl, games_by_id)
                for a, b, ex in hit_excl:
                    bkey = (a, b)
                    if bkey not in seen_block_keys and a in games_by_id and b in games_by_id:
                        seen_block_keys.add(bkey)
                        blocked_groups.append(
                            _make_blocked_entry(
                                [a, b],
                                games_by_id,
                                category=str(ex.get("category") or "remake"),
                                reason=str(ex.get("reason") or ""),
                                source=str(ex.get("source") or "ai"),
                            )
                        )
                if len(kept_gids) < 2:
                    continue
                # Prevent overlapping game_ids across multiple merge suggestions (would collide on batch apply)
                kept_gids = [gid for gid in kept_gids if gid not in claimed_merge_gids]
                if len(kept_gids) < 2:
                    continue
                gids = kept_gids
                key = tuple(gids)
                if key in seen_merge_keys:
                    continue
                seen_merge_keys.add(key)
                claimed_merge_gids.update(gids)
                members = [games_by_id[gid] for gid in gids]
                rel = str(mg.get("relation") or "same_game").strip().lower()
                if rel not in ("same_game", "port_remaster"):
                    rel = "same_game"
                merge_suggestions.append(
                    {
                        "id": f"m_{'_'.join(str(x) for x in gids)}",
                        "game_ids": gids,
                        "target_id": _pick_default_target_id(members),
                        "relation": rel,
                        "relation_label": "纯粹移植 / 高清复刻" if rel == "port_remaster" else "同作多平台",
                        "suggested_name": str(mg.get("suggested_name") or members[0].get("name") or "").strip(),
                        "confidence": str(mg.get("confidence") or "high").strip().lower(),
                        "reason": str(mg.get("reason") or "AI 判定为同一作品跨平台/移植版本，建议合并并保留各平台独立时长。").strip(),
                        "includes_retro": any(str(m.get("platform") or "") in ("模拟器", "掌机实机") for m in members),
                        "games": [_game_brief(m) for m in members],
                    }
                )

            for bg in (item.get("blocked_groups") or []):
                if not isinstance(bg, dict):
                    continue
                gids = sorted({
                    int(x) for x in (bg.get("game_ids") or [])
                    if str(x).isdigit() and int(x) in games_by_id and (allowed_ids is None or int(x) in allowed_ids)
                })
                if len(gids) < 2:
                    continue
                key = tuple(gids)
                if key in seen_block_keys:
                    continue
                seen_block_keys.add(key)
                cat = str(bg.get("category") or "remake").strip().lower()
                if cat not in ("remake", "different"):
                    cat = "remake"
                blocked_groups.append(
                    _make_blocked_entry(
                        gids,
                        games_by_id,
                        category=cat,
                        reason=str(bg.get("reason") or ""),
                        source="ai",
                    )
                )

    # Also ensure every active user-marked exclusion appears in blocked_groups (even if discovery changed)
    for (a, b), ex in excl_map.items():
        if ex.get("source") == "user" and a in games_by_id and b in games_by_id:
            if (a, b) not in seen_block_keys and not any(a in bg["game_ids"] and b in bg["game_ids"] for bg in blocked_groups):
                seen_block_keys.add((a, b))
                blocked_groups.append(
                    _make_blocked_entry(
                        [a, b],
                        games_by_id,
                        category=str(ex.get("category") or "remake"),
                        reason=str(ex.get("reason") or ""),
                        source="user",
                    )
                )

    _prog(95, "正在保存分析结果并同步重制版防误合并规则...")
    exclusions_added = _persist_exclusions(blocked_groups, merge_suggestions, source="ai")

    # Sort suggestions: port_remaster & high-playtime groups first, then same_game
    merge_suggestions.sort(
        key=lambda x: (
            0 if x["includes_retro"] else 1,
            0 if x["relation"] == "port_remaster" else 1,
            -sum(g["total_seconds"] for g in x["games"]),
        )
    )
    blocked_groups.sort(key=lambda x: (0 if x.get("source") == "user" else 1, 0 if x["category"] == "remake" else 1, -len(x["games"])))

    payload = {
        "analyzed_at": db.now_iso(),
        "model": cfg["model"],
        "total_games_scanned": len(games),
        "candidate_clusters": len(final_clusters),
        "cross_lang_found": cross_lang_count,
        "exclusions_added": exclusions_added,
        "merge_suggestions": merge_suggestions,
        "blocked_groups": blocked_groups,
    }
    _save_cache(payload)
    try:
        from app import guild_system

        guild_system.record_interaction_event("ai_merge_runs", 1)
    except Exception:
        pass
    _prog(
        100,
        f"分析完成：建议合并 {len(merge_suggestions)} 组 · 拦截重制版/独立作品 {len(blocked_groups)} 组",
    )
    return payload


def apply_merge_groups(
    groups: list[dict[str, Any]],
    progress_cb: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    """Execute user-approved multi-platform merges cleanly via db.merge_games(..., as_edition=True)."""
    merged_groups = 0
    merged_rows = 0
    errors: list[str] = []
    total = max(1, len(groups))

    for idx, grp in enumerate(groups):
        target_id = int(grp.get("target_id") or 0)
        source_ids = [int(x) for x in (grp.get("source_ids") or []) if int(x) > 0 and int(x) != target_id]
        if not target_id or not source_ids:
            continue
        if progress_cb:
            progress_cb(int((idx / total) * 95), f"正在合并第 {idx + 1}/{len(groups)} 组多平台档案...")
        ok_any = False
        for sid in source_ids:
            try:
                db.merge_games(sid, target_id, as_edition=True)
                merged_rows += 1
                ok_any = True
            except Exception as e:
                errors.append(f"#{sid}->#{target_id}: {e}")
        if ok_any:
            merged_groups += 1

    # Refresh cache cleanly so applied groups vanish from pending suggestions
    cached = load_cached_analysis()
    if cached is not None:
        _save_cache(cached)
    if merged_groups > 0:
        try:
            from app import guild_system

            guild_system.record_interaction_event("ai_merge_runs", 1)
        except Exception:
            pass

    if progress_cb:
        progress_cb(100, f"合并完成：{merged_groups} 组（共归并 {merged_rows} 条跨平台记录）")
    return {
        "ok": True,
        "merged_groups": merged_groups,
        "merged_rows": merged_rows,
        "errors": errors,
    }


def count_merged_multiplat_games() -> int:
    """Count multi-platform merged games (`playtime_source == '多平台合计'` with >1 editions)."""
    with db.get_db() as conn:
        row = conn.execute(
            """
            SELECT COUNT(*) FROM games g
            WHERE g.playtime_source = '多平台合计'
              AND (SELECT COUNT(*) FROM game_editions e WHERE e.game_id = g.id) > 1
            """
        ).fetchone()
    return int(row[0] or 0) if row else 0


def clear_ai_merge_cache(clear_exclusions: bool = True, preserve_user_exclusions: bool = True) -> dict[str, Any]:
    """Delete cached AI merge analysis report and clear AI-generated exclusion rules (preserving manual user rules by default)."""
    with _MERGE_STATE_LOCK:
        removed_cache = False
        if CACHE_PATH.exists():
            try:
                CACHE_PATH.unlink()
                removed_cache = True
            except Exception:
                pass
        cleared_excl = 0
        preserved_user = 0
        if clear_exclusions:
            cur_map = _load_exclusion_map()
            if preserve_user_exclusions:
                kept = [v for _, v in sorted(cur_map.items()) if v.get("source") == "user"]
                cleared_excl = len(cur_map) - len(kept)
                preserved_user = len(kept)
                db.update_settings({"ai_merge_exclusions": kept})
            else:
                cleared_excl = len(cur_map)
                db.update_settings({"ai_merge_exclusions": []})
        return {
            "ok": True,
            "removed_cache": removed_cache,
            "cleared_exclusions": cleared_excl,
            "preserved_user_exclusions": preserved_user,
        }


def _restore_edition_title(origin_name: str, ed: dict[str, Any]) -> str:
    """Recover clean original title from an edition_label created by merge_games()."""
    lbl = str(ed.get("edition_label") or "").strip()
    plat = str(ed.get("platform") or "").strip()
    sub = str(ed.get("sub_platform") or "").strip()
    reg_tag = str(ed.get("region_tag") or "").strip()
    if not lbl:
        return origin_name
    # Pattern from merge_games when names differed: "{sub_or_plat} · {orig_src_name}"
    if " · " in lbl:
        prefix, rest = lbl.split(" · ", 1)
        rest_s = rest.strip()
        if rest_s and prefix.strip().lower() in (plat.lower(), sub.lower()):
            # Never mistake emulator region/patch tags (e.g. "PS2 · 简中汉化", "DC · 模拟版 简中汉化") for a game title!
            if (reg_tag and rest_s.lower() == reg_tag.lower()) or _EMU_REGION_TAG_RE.match(rest_s):
                return origin_name
            return rest_s
    # Pattern from merge_games when names matched: "{sub_or_plat} 版"
    if lbl.lower() in (f"{plat.lower()} 版", f"{sub.lower()} 版", "原版 版", "版本 版"):
        return origin_name
    return origin_name


def _scrub_mismatched_external_ids(conn: Any, gid: int, platform: str) -> None:
    """Clear external_id / steam_appid on a single-platform game if it belongs to a different platform."""
    row = conn.execute("SELECT external_id, steam_appid FROM games WHERE id = ?", (gid,)).fetchone()
    if not row:
        return
    eid = str(row["external_id"] or "")
    sapp = str(row["steam_appid"] or "")
    new_eid = eid
    for pref, expected_plat in _EXT_ID_PLATFORM_PREFIXES:
        if eid.startswith(pref) and platform != expected_plat:
            new_eid = ""
            break
    new_sapp = sapp if (not sapp or platform == "Steam") else ""
    if new_eid != eid or new_sapp != sapp:
        conn.execute(
            "UPDATE games SET external_id = ?, steam_appid = ? WHERE id = ?",
            (new_eid, new_sapp, gid),
        )


def reset_merged_multiplat_games(
    progress_cb: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    """Split all AI/multi-platform merged games (`playtime_source == '多平台合计'`) back into independent platform cards.

    Preserves every platform's playtime, status, source_label, sessions, screenshots, and emulator ROM/save metadata,
    while leaving non-merged emulator multi-ROM editions completely untouched.
    """
    with db.get_db() as conn:
        target_rows = conn.execute(
            """
            SELECT id FROM games g
            WHERE g.playtime_source = '多平台合计'
              AND (SELECT COUNT(*) FROM game_editions e WHERE e.game_id = g.id) > 1
            ORDER BY id ASC
            """
        ).fetchall()
    target_ids = [int(r["id"]) for r in target_rows]
    total = len(target_ids)
    if total == 0:
        clear_ai_merge_cache(clear_exclusions=False)
        if progress_cb:
            progress_cb(100, "当前没有已合并的多平台档案需要拆回")
        return {"ok": True, "games_unmerged": 0, "editions_split": 0}

    games_unmerged = 0
    editions_split = 0
    ts = db.now_iso()

    for idx, gid in enumerate(target_ids, 1):
        origin = db.get_game(gid)
        if not origin:
            continue
        eds = list(origin.get("editions") or [])
        if len(eds) <= 1:
            continue

        if progress_cb:
            pct = int(((idx - 1) / max(1, total)) * 92)
            progress_cb(pct, f"正在拆回多平台档案 [{idx}/{total}]：《{origin['name'][:22]}》")

        orig_plat = str(origin.get("platform") or "Windows")
        orig_sub = str(origin.get("sub_platform") or "")
        # Pick primary edition matching origin's native (platform, sub_platform), or first edition
        primary_ed = next(
            (e for e in eds if str(e.get("platform") or "") == orig_plat and str(e.get("sub_platform") or "") == orig_sub),
            eds[0],
        )
        # Keep same-(platform, sub_platform) emulator multi-ROM editions attached to origin (don't split ROM variants!)
        other_eds = [
            e for e in eds
            if int(e["id"]) != int(primary_ed["id"])
            and not (
                orig_plat == "模拟器"
                and str(e.get("platform") or "") == orig_plat
                and str(e.get("sub_platform") or "") == orig_sub
                and bool(e.get("rom_path"))
            )
        ]

        for ed in other_eds:
            eid = int(ed["id"])
            ed_plat = str(ed.get("platform") or "Windows")
            ed_sub = str(ed.get("sub_platform") or "")
            new_name = _restore_edition_title(origin["name"], ed)
            ed_pt = int(ed.get("playtime_seconds") or 0)
            ed_src = str(ed.get("source_label") or "")
            # Avoid bogus playtime_source equal to generic platform name when playtime is 0
            clean_src = ed_src if (ed_pt > 0 or (ed_src and ed_src != ed_plat and ed_src != "历史目录实录")) else ""
            new_game = db.create_game(
                {
                    "name": new_name,
                    "platform": ed_plat,
                    "sub_platform": ed_sub,
                    "steam_appid": str(origin.get("steam_appid") or "") if ed_plat == "Steam" else "",
                    "status": ed.get("status") or origin.get("status") or "playing",
                    "genres": origin.get("genres") or [],
                    "release_year": origin.get("release_year"),
                    "auto_capture": False if ed_plat in ("PlayStation", "Switch / NS2", "Xbox 主机") else bool(origin.get("auto_capture", False)),
                    "notes": ed.get("progress_note") or "",
                }
            )
            new_gid = int(new_game["id"])
            ed_cov = str(ed.get("cover_path") or "").strip()
            with db.get_db() as conn:
                conn.execute(
                    """
                    UPDATE games
                    SET platform_playtime_seconds = ?, playtime_source = ?, platform_last_played = ?,
                        online_cover_path = CASE WHEN ? != '' THEN ? ELSE online_cover_path END,
                        en_name = ?, aliases = ?, custom_tags = ?, auto_tags = ?, tag_source = ?,
                        description = ?, official_intro = ?, official_intro_source = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        ed_pt,
                        clean_src,
                        str(ed.get("last_played") or ""),
                        ed_cov,
                        ed_cov,
                        str(origin.get("en_name") or ""),
                        json.dumps(origin.get("aliases") or [], ensure_ascii=False),
                        json.dumps(origin.get("custom_tags") or [], ensure_ascii=False),
                        json.dumps(origin.get("auto_tags") or [], ensure_ascii=False),
                        str(origin.get("tag_source") or ""),
                        str(origin.get("description") or ""),
                        str(origin.get("official_intro") or ""),
                        str(origin.get("official_intro_source") or ""),
                        ts,
                        new_gid,
                    ),
                )
                # Reassign any sessions/screenshots explicitly tagged to this edition (subquery avoids 999 variable limit)
                conn.execute(
                    "UPDATE screenshots SET game_id = ? WHERE session_id IN (SELECT id FROM sessions WHERE edition_id = ?)",
                    (new_gid, eid),
                )
                conn.execute(
                    "UPDATE sessions SET game_id = ?, edition_id = NULL WHERE edition_id = ?",
                    (new_gid, eid),
                )
                if ed.get("rom_path") or ed.get("save_path"):
                    conn.execute("UPDATE game_editions SET game_id = ?, updated_at = ? WHERE id = ?", (new_gid, ts, eid))
                else:
                    conn.execute("DELETE FROM game_editions WHERE id = ?", (eid,))
            editions_split += 1

        # Restore origin game's single-platform playtime fields from primary_ed and clean synthetic primary edition
        p_pt = int(primary_ed.get("playtime_seconds") or 0)
        p_src = str(primary_ed.get("source_label") or "")
        p_clean_src = p_src if (p_pt > 0 or (p_src and p_src != orig_plat and p_src != "本机/目录实录")) else ""
        with db.get_db() as conn:
            conn.execute(
                """
                UPDATE games
                SET platform_playtime_seconds = ?, playtime_source = ?, platform_last_played = ?, updated_at = ?
                WHERE id = ?
                """,
                (p_pt, p_clean_src, str(primary_ed.get("last_played") or ""), ts, gid),
            )
            if not (primary_ed.get("rom_path") or primary_ed.get("save_path")):
                conn.execute("UPDATE sessions SET edition_id = NULL WHERE edition_id = ?", (int(primary_ed["id"]),))
                conn.execute("DELETE FROM game_editions WHERE id = ?", (int(primary_ed["id"]),))
            _scrub_mismatched_external_ids(conn, gid, orig_plat)
            conn.execute("DELETE FROM game_visual_digests WHERE game_id = ?", (gid,))
        games_unmerged += 1

    clear_ai_merge_cache(clear_exclusions=False)
    summary = f"已拆回 {games_unmerged} 组多平台档案（恢复 {editions_split} 条独立平台卡片）"
    if progress_cb:
        progress_cb(100, summary)
    return {
        "ok": True,
        "games_unmerged": games_unmerged,
        "editions_split": editions_split,
        "summary_text": summary,
    }
