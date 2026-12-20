"""League of Legends match data collectors via Riot's official local read-only APIs.

1. Live Client Data API (127.0.0.1:2999):
   Riot's official read-only HTTPS endpoint during active matches
   (https://developer.riotgames.com/docs/lol#game-client-api).

2. League Client Update (LCU) Local API (127.0.0.1:<port> via lockfile):
   Riot's official local client lobby HTTPS REST API used by Blitz / OP.GG /
   Porofessor / WeGame helpers to fetch recent match history & full 10-player
   scoreboards + match timelines.

Security & Anti-Cheat Guarantee (Vanguard & Tencent ACE / WeGame 100% Safe):
- Strictly read-only local HTTPS GET requests to Riot's own local APIs.
- ZERO memory reading, ZERO DLL injection, ZERO hooking, ZERO client file edits,
  ZERO handles opened to `League of Legends.exe`.
"""
from __future__ import annotations

import ctypes
import json
import math
import os
import re
import subprocess
import threading
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import httpx

from app import config, db

LIVE_URL = "https://127.0.0.1:2999/liveclientdata/allgamedata"
DDRAGON_CACHE_PATH = config.DATA_DIR / "lol_ddragon_cache.json"

_KEEP_EVENTS = {
    "FirstBlood", "ChampionKill", "Multikill", "Ace", "DragonKill", "HeraldKill",
    "BaronKill", "HordeKill", "AtakhanKill", "TurretKilled", "InhibKilled", "FirstBrick", "GameEnd",
}

_QUEUE_NAMES_ZH: dict[int, str] = {
    400: "匹配模式(征召)",
    420: "单双排位",
    430: "匹配模式(自选)",
    440: "灵活组排",
    450: "极地大乱斗",
    490: "快速匹配",
    700: "冠军杯赛",
    720: "极地杯赛",
    830: "人机入门",
    840: "人机新手",
    850: "人机一般",
    870: "人机入门",
    880: "人机新手",
    890: "人机一般",
    900: "无限火力",
    1020: "克隆大作战",
    1300: "极限闪击",
    1400: "终极魔典",
    1700: "斗魂竞技场",
    1710: "斗魂竞技场",
    1900: "无限乱斗",
    2000: "新手教程",
}

_POS_ZH: dict[str, str] = {
    "TOP": "上单",
    "JUNGLE": "打野",
    "MIDDLE": "中单",
    "MID": "中单",
    "BOTTOM": "下路",
    "ADC": "下路",
    "CARRY": "下路",
    "UTILITY": "辅助",
    "SUPPORT": "辅助",
    "NONE": "",
    "INVALID": "",
}


def _player_name(p: dict[str, Any]) -> str:
    return str(p.get("riotIdGameName") or p.get("summonerName") or p.get("riotId") or "").split("#")[0].strip()


def _trim_player(p: dict[str, Any]) -> dict[str, Any]:
    sc = p.get("scores") or {}
    spells = p.get("summonerSpells") or {}
    return {
        "name": _player_name(p),
        "champion": str(p.get("championName") or p.get("rawChampionName") or ""),
        "team": str(p.get("team") or ""),
        "position": str(p.get("position") or ""),
        "level": int(p.get("level") or 0),
        "kills": int(sc.get("kills") or 0),
        "deaths": int(sc.get("deaths") or 0),
        "assists": int(sc.get("assists") or 0),
        "cs": int(sc.get("creepScore") or 0),
        "ward_score": round(float(sc.get("wardScore") or 0), 1),
        "items": [str(i.get("displayName") or "") for i in (p.get("items") or []) if i.get("displayName")][:7],
        "spells": [str((spells.get(k) or {}).get("displayName") or "") for k in ("summonerSpellOne", "summonerSpellTwo") if spells.get(k)],
    }


def _trim_event(e: dict[str, Any]) -> dict[str, Any]:
    out = {"name": e.get("EventName"), "t": int(float(e.get("EventTime") or 0))}
    for k in ("KillerName", "VictimName", "Assisters", "DragonType", "Stolen", "TurretKilled", "InhibKilled", "KillStreak", "Result", "AcingTeam"):
        if k in e and e[k] not in (None, "", []):
            out[k] = e[k]
    return out


class LolLiveCollector:
    """Background poller for the official Riot Live Client Data API during one tracked session."""

    def __init__(self, interval: float = 15.0) -> None:
        self.interval = max(5.0, float(interval))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._matches: list[dict[str, Any]] = []
        self._cur: dict[str, Any] | None = None
        self._last_game_time = 0.0

    def start(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="LolLiveData", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=4)
        # Fast final attempt to capture the scoreboard right as the game ends (short timeout avoids 2s Windows loopback RST stall)
        self._poll_once(timeout=0.6)
        with self._lock:
            if self._cur:
                self._matches.append(self._cur)
                self._cur = None

    def matches(self) -> list[dict[str, Any]]:
        with self._lock:
            out = list(self._matches)
            if self._cur:
                out.append(self._cur)
            return out

    def _loop(self) -> None:
        while not self._stop.wait(self.interval):
            self._poll_once()

    def _poll_once(self, timeout: float = 2.5) -> None:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                with httpx.Client(verify=False, trust_env=False, timeout=timeout) as c:
                    r = c.get(LIVE_URL)
            if r.status_code != 200:
                return
            data = r.json() or {}
        except Exception:
            return
        gd = data.get("gameData") or {}
        game_time = float(gd.get("gameTime") or 0)
        if game_time <= 0:
            return
        active = data.get("activePlayer") or {}
        me_name = str(active.get("riotIdGameName") or active.get("summonerName") or active.get("riotId") or "").split("#")[0].strip()
        players = [_trim_player(p) for p in (data.get("allPlayers") or [])]
        me = next((p for p in players if p["name"] and p["name"] == me_name), None)
        my_team = me["team"] if me else ""
        events = [_trim_event(e) for e in ((data.get("events") or {}).get("Events") or []) if e.get("EventName") in _KEEP_EVENTS]
        result = next((str(e.get("Result")) for e in events if e.get("name") == "GameEnd" and e.get("Result")), "")

        with self._lock:
            if self._cur and game_time + 30 < self._last_game_time:
                self._matches.append(self._cur)
                self._cur = None
            self._last_game_time = game_time
            now_dt = datetime.now()
            start_dt = now_dt - timedelta(seconds=int(game_time))
            prev_started = (self._cur or {}).get("started_at") or start_dt.strftime("%Y-%m-%d %H:%M:%S")
            prev_mid = (self._cur or {}).get("match_id") or f"live_{int(start_dt.timestamp())}"
            self._cur = {
                "source": "live",
                "match_id": prev_mid,
                "started_at": prev_started,
                "ended_at": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
                "game_mode": str(gd.get("gameMode") or ""),
                "map": str(gd.get("mapName") or ""),
                "duration_sec": int(game_time),
                "result": result,
                "me": me or {"name": me_name, "level": int(active.get("level") or 0)},
                "my_team": [p for p in players if p["team"] == my_team],
                "enemy_team": [p for p in players if my_team and p["team"] != my_team],
                "events": events[-160:],
            }


def is_live_in_match() -> bool:
    """Quick read-only check whether Riot Live Client Data API (port 2999) is active."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            with httpx.Client(
                verify=False,
                trust_env=False,
                timeout=httpx.Timeout(1.0, connect=0.35),
            ) as c:
                r = c.get(LIVE_URL)
        return r.status_code == 200
    except Exception:
        return False


# ==============================================================================
# Riot Official Data Dragon zh_CN Dictionary (Cached Locally for 14 Days)
# ==============================================================================
_DDRAGON_SCHEMA = 2
_DDRAGON_MEM: dict[str, Any] | None = None
_DDRAGON_FAIL_TS: float = 0.0
_DDRAGON_FAIL_COOLDOWN_SEC: float = 300.0
_DDRAGON_LOCK = threading.Lock()

_RUNE_STYLES_ZH: dict[str, str] = {
    "8000": "精密",
    "8100": "主宰",
    "8200": "巫术",
    "8300": "启迪",
    "8400": "坚决",
}

_STAT_PERKS_ZH: dict[str, str] = {
    "5008": "自适应之力",
    "5005": "攻速",
    "5007": "技能急速",
    "5010": "移速",
    "5011": "固定生命",
    "5001": "成长生命",
    "5013": "韧性/减速抗性",
    "5002": "护甲",
    "5003": "魔抗",
}

# Retired S10–S15 runes (kept so historical .rofl v1/v2 replays resolve cleanly in zh_CN)
_LEGACY_RUNES_ZH: dict[str, str] = {
    "8120": "幽灵魄罗",
    "8124": "掠食者",
    "8134": "灵性猎手",
    "8136": "僵尸守卫",
    "8138": "眼球收集器",
    "8224": "无效化之法球",
    "8316": "小兵去质器",
    "8321": "未来市场",
    "8352": "时间扭曲补药",
    "8359": "行窃预兆",
    "9101": "过量治疗",
    "9105": "传说：韧性",
}

_STARTER_ITEM_IDS: set[str] = {
    "1054", "1055", "1056", "1082", "1083", "1101", "1102", "1103",
    "3865", "3070", "1036", "1052", "1029", "1033", "2051", "3112",
}


def _classify_item_meta(item_id: str, info: dict[str, Any]) -> dict[str, Any]:
    gold_total = int(((info.get("gold") or {}).get("total")) or 0)
    tags = {str(t) for t in (info.get("tags") or [])}
    into = info.get("into") or []
    depth = int(info.get("depth") or 1)
    if item_id == "2055":
        kind = "ward"
    elif "Trinket" in tags:
        kind = "trinket"
    elif "Consumable" in tags:
        kind = "consumable"
    elif "Boots" in tags:
        kind = "boots" if gold_total >= 900 else "boots_t1"
    elif item_id in _STARTER_ITEM_IDS or (gold_total <= 500 and "Lane" in tags and not into):
        kind = "starter"
    elif (not into and gold_total >= 1500) or depth >= 3 or gold_total >= 2200:
        kind = "core"
    else:
        kind = "component"
    return {"g": gold_total, "k": kind}


def _load_ddragon_zh_maps() -> dict[str, dict[str, Any]]:
    """Fetch & cache Riot official zh_CN champion, item, spell, and rune dictionaries."""
    global _DDRAGON_MEM
    with _DDRAGON_LOCK:
        if _DDRAGON_MEM is not None:
            return _DDRAGON_MEM

        cached: dict[str, Any] = {}
        if DDRAGON_CACHE_PATH.exists():
            try:
                cached = json.loads(DDRAGON_CACHE_PATH.read_text(encoding="utf-8"))
                fetched_ts = float(cached.get("fetched_at") or 0)
                if (
                    int(cached.get("schema") or 1) >= _DDRAGON_SCHEMA
                    and time.time() - fetched_ts < 14 * 86400
                    and cached.get("champions")
                    and cached.get("runes")
                ):
                    _DDRAGON_MEM = {
                        "champions": dict(cached.get("champions") or {}),
                        "champions_by_id": dict(cached.get("champions_by_id") or {}),
                        "items": dict(cached.get("items") or {}),
                        "item_meta": dict(cached.get("item_meta") or {}),
                        "spells": dict(cached.get("spells") or {}),
                        "runes": dict(cached.get("runes") or {}),
                        "rune_styles": {**_RUNE_STYLES_ZH, **dict(cached.get("rune_styles") or {})},
                    }
                    return _DDRAGON_MEM
            except Exception:
                cached = {}

        # Refresh from official Riot Data Dragon CDN (with 5-min backoff on network failure)
        global _DDRAGON_FAIL_TS
        if _DDRAGON_FAIL_TS > 0 and (time.time() - _DDRAGON_FAIL_TS) < _DDRAGON_FAIL_COOLDOWN_SEC:
            if cached.get("champions"):
                _DDRAGON_MEM = {
                    "champions": dict(cached.get("champions") or {}),
                    "champions_by_id": dict(cached.get("champions_by_id") or {}),
                    "items": dict(cached.get("items") or {}),
                    "item_meta": dict(cached.get("item_meta") or {}),
                    "spells": dict(cached.get("spells") or {}),
                    "runes": dict(cached.get("runes") or {}),
                    "rune_styles": {**_RUNE_STYLES_ZH, **dict(cached.get("rune_styles") or {})},
                }
                return _DDRAGON_MEM
            return {
                "champions": {},
                "champions_by_id": {},
                "items": {},
                "item_meta": {},
                "spells": {},
                "runes": {},
                "rune_styles": dict(_RUNE_STYLES_ZH),
            }
        try:
            proxy_raw = str((db.get_all_settings() or {}).get("ai_proxy") or "").strip()
            cli_kw: dict[str, Any] = {"timeout": 9.0, "follow_redirects": True}
            if proxy_raw:
                cli_kw["proxy"] = proxy_raw if "://" in proxy_raw else f"http://{proxy_raw}"
            with httpx.Client(**cli_kw) as c:
                vr = c.get("https://ddragon.leagueoflegends.com/api/versions.json")
                vr.raise_for_status()
                versions = vr.json() or []
                ver = str(versions[0]) if versions else "15.1.1"
                base = f"https://ddragon.leagueoflegends.com/cdn/{ver}/data/zh_CN"

                ch_r = c.get(f"{base}/champion.json")
                it_r = c.get(f"{base}/item.json")
                sp_r = c.get(f"{base}/summoner.json")
                rn_r = c.get(f"{base}/runesReforged.json")

                champions: dict[str, str] = {}
                champions_by_id: dict[str, str] = {}
                if ch_r.status_code == 200:
                    for info in (ch_r.json().get("data") or {}).values():
                        key = str(info.get("key") or "").strip()
                        cid = str(info.get("id") or "").strip()
                        nm = str(info.get("name") or cid or "").strip()
                        title = str(info.get("title") or "").strip()
                        label = f"{nm}" if not title else f"{nm}·{title}"
                        if key and nm:
                            champions[key] = label
                        if cid and nm:
                            champions_by_id[cid.lower()] = label
                            alnum = re.sub(r"[^a-z0-9]", "", cid.lower())
                            if alnum:
                                champions_by_id[alnum] = label
                    if "monkeyking" in champions_by_id:
                        champions_by_id.setdefault("wukong", champions_by_id["monkeyking"])

                items: dict[str, str] = {}
                item_meta: dict[str, dict[str, Any]] = {}
                if it_r.status_code == 200:
                    for k, info in (it_r.json().get("data") or {}).items():
                        nm = re.sub(r"<[^>]+>", "", str(info.get("name") or "")).strip()
                        if nm:
                            sk = str(k)
                            items[sk] = nm
                            item_meta[sk] = _classify_item_meta(sk, info)

                spells: dict[str, str] = {}
                if sp_r.status_code == 200:
                    for info in (sp_r.json().get("data") or {}).values():
                        key = str(info.get("key") or "").strip()
                        nm = str(info.get("name") or "").strip()
                        if key and nm:
                            spells[key] = nm

                runes: dict[str, str] = {}
                rune_styles: dict[str, str] = dict(_RUNE_STYLES_ZH)
                if rn_r.status_code == 200:
                    for tree in (rn_r.json() or []):
                        tid = str(tree.get("id") or "").strip()
                        tnm = str(tree.get("name") or "").strip()
                        if tid and tnm:
                            rune_styles[tid] = tnm
                        for slot in (tree.get("slots") or []):
                            for r_info in (slot.get("runes") or []):
                                rid = str(r_info.get("id") or "").strip()
                                rnm = str(r_info.get("name") or "").strip()
                                if rid and rnm:
                                    runes[rid] = rnm

                if champions:
                    payload = {
                        "schema": _DDRAGON_SCHEMA,
                        "version": ver,
                        "fetched_at": time.time(),
                        "champions": champions,
                        "champions_by_id": champions_by_id,
                        "items": items,
                        "item_meta": item_meta,
                        "spells": spells,
                        "runes": runes,
                        "rune_styles": rune_styles,
                    }
                    try:
                        DDRAGON_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
                        tmp_f = DDRAGON_CACHE_PATH.with_name(
                            f".{DDRAGON_CACHE_PATH.name}.{os.getpid()}.{threading.get_ident()}.tmp"
                        )
                        try:
                            tmp_f.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                            os.replace(tmp_f, DDRAGON_CACHE_PATH)
                        finally:
                            if tmp_f.exists():
                                try:
                                    tmp_f.unlink()
                                except Exception:
                                    pass
                    except Exception:
                        pass
                    _DDRAGON_FAIL_TS = 0.0
                    _DDRAGON_MEM = {
                        "champions": champions,
                        "champions_by_id": champions_by_id,
                        "items": items,
                        "item_meta": item_meta,
                        "spells": spells,
                        "runes": runes,
                        "rune_styles": rune_styles,
                    }
                    return _DDRAGON_MEM
        except Exception:
            _DDRAGON_FAIL_TS = time.time()

        if not cached.get("champions"):
            _DDRAGON_FAIL_TS = time.time()
        # Fallback to stale cache if network failed
        if cached.get("champions"):
            _DDRAGON_MEM = {
                "champions": dict(cached.get("champions") or {}),
                "champions_by_id": dict(cached.get("champions_by_id") or {}),
                "items": dict(cached.get("items") or {}),
                "item_meta": dict(cached.get("item_meta") or {}),
                "spells": dict(cached.get("spells") or {}),
                "runes": dict(cached.get("runes") or {}),
                "rune_styles": {**_RUNE_STYLES_ZH, **dict(cached.get("rune_styles") or {})},
            }
            return _DDRAGON_MEM
        return {
            "champions": {},
            "champions_by_id": {},
            "items": {},
            "item_meta": {},
            "spells": {},
            "runes": {},
            "rune_styles": dict(_RUNE_STYLES_ZH),
        }


def resolve_champion_name(dd: dict[str, dict[str, Any]], champion_id: Any = "", skin_id: str = "") -> str:
    """Resolve zh_CN champion display name from numeric championId or ROFL SKIN internal id."""
    cid = str(champion_id or "").strip()
    if cid and cid != "0":
        hit = (dd.get("champions") or {}).get(cid)
        if hit:
            return str(hit)
    sid = str(skin_id or "").strip()
    if sid:
        by_id = dd.get("champions_by_id") or {}
        low = sid.lower()
        if low in by_id:
            return str(by_id[low])
        alnum = re.sub(r"[^a-z0-9]", "", low)
        if alnum in by_id:
            return str(by_id[alnum])
        return sid
    return f"英雄#{cid}" if cid else "未知英雄"


def resolve_runes(
    dd: dict[str, dict[str, Any]],
    primary_style: Any = 0,
    sub_style: Any = 0,
    perk_ids: list[Any] | tuple[Any, ...] = (),
    stat_ids: list[Any] | tuple[Any, ...] = (),
) -> dict[str, Any]:
    """Translate Riot rune & stat-shard IDs into clean zh_CN coaching structures."""
    r_map = {**_LEGACY_RUNES_ZH, **(dd.get("runes") or {})}
    s_map = {**_RUNE_STYLES_ZH, **(dd.get("rune_styles") or {})}

    def _to_id(v: Any) -> str:
        try:
            iv = int(v or 0)
            return str(iv) if iv > 0 else ""
        except Exception:
            return ""

    ps_id = _to_id(primary_style)
    ss_id = _to_id(sub_style)
    clean_perks = [_to_id(x) for x in perk_ids]
    clean_stats = [_to_id(x) for x in stat_ids]

    primary_names = [r_map.get(pid, f"符文#{pid}") for pid in clean_perks[:4] if pid]
    sub_names = [r_map.get(pid, f"符文#{pid}") for pid in clean_perks[4:6] if pid]
    shard_names = [_STAT_PERKS_ZH.get(sid, f"碎片#{sid}") for sid in clean_stats[:3] if sid]

    if not (ps_id or primary_names or sub_names or shard_names):
        return {}
    return {
        "primary_style": s_map.get(ps_id, ""),
        "sub_style": s_map.get(ss_id, ""),
        "keystone": primary_names[0] if primary_names else "",
        "primary": primary_names,
        "sub": sub_names,
        "shards": shard_names,
    }


def classify_sr_zone(x: int, y: int, my_team_id: int = 100, map_id: int = 11) -> str:
    """Classify Summoner's Rift (0..14870) or Howling Abyss coordinates into readable Chinese tactical zones."""
    if not x and not y:
        return ""
    if int(map_id or 11) == 12:
        my_is_blue = int(my_team_id or 100) == 100
        if x + y < 8600:
            return "我方基地/塔下" if my_is_blue else "敌方基地/塔下"
        if x + y > 16800:
            return "敌方基地/塔下" if my_is_blue else "我方基地/塔下"
        return "嚎哭深渊中段"
    if int(map_id or 11) != 11:
        return ""

    my_is_blue = int(my_team_id or 100) == 100

    def _side(is_blue_half: bool) -> str:
        return "我方" if (is_blue_half == my_is_blue) else "敌方"

    if (x <= 4200 and y <= 4200) or (x + y <= 6200):
        return f"{_side(True)}基地高地"
    if (x >= 10650 and y >= 10650) or (x + y >= 23500):
        return f"{_side(False)}基地高地"

    if math.hypot(x - 5000, y - 10470) <= 1550:
        return "大龙/先锋坑"
    if math.hypot(x - 9866, y - 4414) <= 1550:
        return "小龙坑"

    if (x <= 2650 and y >= 3800) or (y >= 12250 and x <= 11000):
        if x <= 3400 and y >= 11400:
            return "上路对线中段"
        return f"上路{_side((x + y) < 14870)}半区"

    if (y <= 2650 and x >= 3800) or (x >= 12250 and y <= 11000):
        if x >= 11400 and y <= 3400:
            return "下路对线中段"
        return f"下路{_side((x + y) < 14870)}半区"

    if abs(x - y) <= 1800:
        if 6000 <= x <= 8850 and 6000 <= y <= 8850:
            return "中路对线中段"
        return f"中路{_side((x + y) < 14870)}半区"

    if abs((x + y) - 14870) <= 1850:
        return "上半河道" if x < 7435 else "下半河道"

    is_blue_half = (x + y) < 14870
    is_top_half = y > x
    return f"{_side(is_blue_half)}{'上半' if is_top_half else '下半'}野区"


def build_lane_opponent(me_dict: dict[str, Any], enemy_team: list[dict[str, Any]]) -> dict[str, Any]:
    """Find the enemy player matching my position and compute end-game lane diffs."""
    pos = str(me_dict.get("position") or "").strip()
    if not pos or not enemy_team:
        return {}
    opp = next((p for p in enemy_team if str(p.get("position") or "").strip() == pos), None)
    if not opp:
        return {}
    return {
        "name": str(opp.get("name") or ""),
        "champion": str(opp.get("champion") or ""),
        "position": pos,
        "level": int(opp.get("level") or 0),
        "kills": int(opp.get("kills") or 0),
        "deaths": int(opp.get("deaths") or 0),
        "assists": int(opp.get("assists") or 0),
        "cs": int(opp.get("cs") or 0),
        "gold": int(opp.get("gold") or 0),
        "damage_to_champions": int(opp.get("damage_to_champions") or 0),
        "ward_score": float(opp.get("ward_score") or 0),
        "keystone": str(((opp.get("runes") or {}).get("keystone")) or ""),
        "cs_diff": int(me_dict.get("cs") or 0) - int(opp.get("cs") or 0),
        "gold_diff": int(me_dict.get("gold") or 0) - int(opp.get("gold") or 0),
        "dmg_diff": int(me_dict.get("damage_to_champions") or 0) - int(opp.get("damage_to_champions") or 0),
        "lvl_diff": int(me_dict.get("level") or 0) - int(opp.get("level") or 0),
    }


# ==============================================================================
# Anti-Cheat-Safe Official LCU Local Client Discovery & Match History Fetcher
# ==============================================================================
def _parse_lockfile(path: Path) -> dict[str, Any] | None:
    try:
        if not path.is_file():
            return None
        raw = path.read_text(encoding="utf-8", errors="ignore").strip()
        parts = raw.split(":")
        if len(parts) < 5:
            return None
        port = int(parts[2])
        token = parts[3].strip()
        proto = parts[4].strip() or "https"
        if port <= 0 or not token:
            return None
        return {"port": port, "token": token, "protocol": proto, "source": f"lockfile:{path}"}
    except Exception:
        return None


def _is_process_elevated() -> bool:
    if os.name != "nt":
        return False
    try:
        return bool(ctypes.WinDLL("shell32").IsUserAnAdmin())
    except Exception:
        return False


def _discover_registry_install_dirs() -> list[Path]:
    """Read-only lookup of Tencent WeGame / Riot LoL install paths from Windows Registry & RiotClientInstalls.json."""
    dirs: list[Path] = []
    if os.name != "nt":
        return dirs
    try:
        import winreg

        reg_targets = (
            (winreg.HKEY_CURRENT_USER, r"Software\Tencent\LOL", "InstallPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Tencent\LOL", "InstallPath"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Tencent\LOL", "InstallPath"),
        )
        for root_key, sub_key, val_name in reg_targets:
            try:
                with winreg.OpenKey(root_key, sub_key) as k:
                    val, _ = winreg.QueryValueEx(k, val_name)
                    s = str(val or "").strip().strip('"')
                    if s:
                        dirs.append(Path(s))
            except OSError:
                continue
    except Exception:
        pass
    try:
        prog_data = Path(os.environ.get("PROGRAMDATA", r"C:\ProgramData"))
        rc_json = prog_data / "Riot Games" / "RiotClientInstalls.json"
        if rc_json.is_file():
            data = json.loads(rc_json.read_text(encoding="utf-8", errors="ignore"))
            if isinstance(data, dict):
                for v in data.values():
                    if isinstance(v, str) and v.strip():
                        p = Path(v.strip()).parent
                        dirs.append(p.parent / "League of Legends")
    except Exception:
        pass
    return dirs


def _discover_lockfile_candidates(install_dir: str = "") -> list[Path]:
    paths: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path) -> None:
        key = str(p).lower()
        if key not in seen:
            seen.add(key)
            paths.append(p)

    def _add_base(base: Path) -> None:
        for cand in (
            base / "lockfile",
            base / "LeagueClient" / "lockfile",
            base.parent / "lockfile",
            base.parent / "LeagueClient" / "lockfile",
        ):
            _add(cand)

    if install_dir:
        _add_base(Path(install_dir))

    for reg_dir in _discover_registry_install_dirs():
        _add_base(reg_dir)

    # Common CN WeGame + Global Riot Client install directories across drives C-H
    for drive in ("C", "D", "E", "F", "G", "H"):
        root = Path(f"{drive}:\\")
        if not root.exists():
            continue
        for rel in (
            r"Riot Games\League of Legends\lockfile",
            r"WeGameApps\英雄联盟\LeagueClient\lockfile",
            r"WeGameApps\英雄联盟\lockfile",
            r"Program Files\WeGameApps\英雄联盟\LeagueClient\lockfile",
            r"Program Files (x86)\WeGameApps\英雄联盟\LeagueClient\lockfile",
            r"Tencent Games\英雄联盟\LeagueClient\lockfile",
            r"Games\League of Legends\lockfile",
            r"Games\英雄联盟\LeagueClient\lockfile",
        ):
            _add(root / rel)
    return paths


def _detect_lcu_lobby_process() -> tuple[bool, bool]:
    """Fast read-only check whether LeagueClientUx.exe / LeagueClient.exe is running & if cmdline was access-denied."""
    running = False
    denied = False
    try:
        import psutil

        for proc in psutil.process_iter(["name"]):
            try:
                nm = str(proc.info.get("name") or "").lower()
                if nm in ("leagueclientux.exe", "leagueclient.exe"):
                    running = True
                    if nm == "leagueclientux.exe":
                        try:
                            cl = proc.cmdline()
                            if not cl:
                                denied = True
                        except psutil.AccessDenied:
                            denied = True
                        except Exception:
                            pass
            except Exception:
                continue
    except Exception:
        pass
    return running, denied


def _discover_lcu_from_process_cmdline() -> list[dict[str, Any]]:
    """Read-only query of LeagueClientUx.exe lobby command line (never touches game exe)."""
    if os.name != "nt":
        return []
    out: list[dict[str, Any]] = []
    seen_ports: set[int] = set()

    # Fast path: read-only psutil inspection (1ms, zero PowerShell spawn)
    try:
        import psutil

        for proc in psutil.process_iter(["name"]):
            try:
                nm = str(proc.info.get("name") or "").lower()
                if nm != "leagueclientux.exe":
                    continue
                cl = proc.cmdline()
                if not cl:
                    continue
                line = " ".join(cl)
                m_port = re.search(r"--app-port=(\d+)", line)
                m_tok = re.search(r"--remoting-auth-token=([A-Za-z0-9_\-]+)", line)
                if m_port and m_tok:
                    port = int(m_port.group(1))
                    if port not in seen_ports:
                        seen_ports.add(port)
                        out.append({
                            "port": port,
                            "token": m_tok.group(1),
                            "protocol": "https",
                            "source": "LeagueClientUx",
                        })
            except Exception:
                continue
        if out:
            return out
    except Exception:
        pass

    # Fallback: read-only WMI query via PowerShell
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        cmd = [
            "powershell", "-NoProfile", "-NonInteractive", "-Command",
            "$OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
            "[Console]::OutputEncoding=$OutputEncoding;"
            "Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine",
        ]
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=4.5,
            creationflags=flags,
        )
        text = res.stdout or ""
        for line in text.splitlines():
            m_port = re.search(r"--app-port=(\d+)", line)
            m_tok = re.search(r"--remoting-auth-token=([A-Za-z0-9_\-]+)", line)
            if m_port and m_tok:
                port = int(m_port.group(1))
                if port not in seen_ports:
                    seen_ports.add(port)
                    out.append({
                        "port": port,
                        "token": m_tok.group(1),
                        "protocol": "https",
                        "source": "LeagueClientUx",
                    })
    except Exception:
        pass
    return out


def _lcu_get(client: httpx.Client, path: str) -> Any:
    r = client.get(path)
    if r.status_code != 200:
        return None
    try:
        return r.json()
    except Exception:
        return None


def _probe_lcu_candidates(
    candidates: list[dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]] | tuple[None, None]:
    for cred in candidates:
        base_url = f"https://127.0.0.1:{cred['port']}"
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                with httpx.Client(
                    base_url=base_url,
                    auth=("riot", cred["token"]),
                    verify=False,
                    trust_env=False,
                    timeout=httpx.Timeout(2.2, connect=0.6),
                ) as hc:
                    summ = _lcu_get(hc, "/lol-summoner/v1/current-summoner")
                    if isinstance(summ, dict) and (
                        summ.get("puuid")
                        or summ.get("summonerId")
                        or summ.get("displayName")
                        or summ.get("gameName")
                    ):
                        return cred, summ
        except Exception:
            continue
    return None, None


def find_lcu_credentials(install_dir: str = "") -> tuple[dict[str, Any], dict[str, Any]] | tuple[None, None]:
    """Locate a live LCU lobby endpoint and return (creds, current_summoner)."""
    lockfile_candidates: list[dict[str, Any]] = []
    seen_ports: set[int] = set()

    for lf in _discover_lockfile_candidates(install_dir):
        c = _parse_lockfile(lf)
        if c and c["port"] not in seen_ports:
            seen_ports.add(c["port"])
            lockfile_candidates.append(c)

    # Probe fast lockfile candidates FIRST; only invoke PowerShell WMI as a fallback
    hit_cred, hit_summ = _probe_lcu_candidates(lockfile_candidates)
    if hit_cred and hit_summ:
        return hit_cred, hit_summ

    # Fallback: check running LeagueClientUx.exe process (covers custom install folders)
    proc_candidates: list[dict[str, Any]] = []
    for c in _discover_lcu_from_process_cmdline():
        if c["port"] not in seen_ports:
            seen_ports.add(c["port"])
            proc_candidates.append(c)

    return _probe_lcu_candidates(proc_candidates)


def get_lcu_status(install_dir: str = "") -> dict[str, Any]:
    """Check whether LoL lobby client (LCU) or live match API (2999) is currently reachable."""
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="gc-lcu-stat") as ex:
        fut_live = ex.submit(is_live_in_match)
        fut_lcu = ex.submit(find_lcu_credentials, install_dir)
        try:
            live = bool(fut_live.result())
        except Exception:
            live = False
        try:
            cred, summ = fut_lcu.result()
        except Exception:
            cred, summ = None, None
    is_admin = _is_process_elevated()
    if not cred or not summ:
        lobby_running, cmd_denied = _detect_lcu_lobby_process()
        needs_admin = bool(lobby_running and not is_admin)
        if needs_admin:
            msg = (
                "检测到《英雄联盟》客户端大厅正在运行，但国服 WeGame 以管理员权限启动了大厅且清空了 lockfile，"
                "当前普通权限下 Windows 禁止读取大厅本地接口凭证。点击右侧「🛡 管理员权限重启服务」授权后即可一键直连拉取完整时间线战绩；"
                "也可保持普通权限，在客户端下载回放后用「⚡ 扫描本机 Replays / 📂 导入 .rofl」离线分析。"
            )
        elif live:
            msg = "检测到正在对局中（2999 实时接口已就绪），但未发现客户端大厅 LCU；打完后回到大厅即可一键拉取近期完整战绩。"
        elif lobby_running:
            msg = "检测到《英雄联盟》大厅进程正在启动中，请等待大厅完全加载登录后点击「🔍 检测大厅」重试。"
        else:
            msg = "未检测到运行中的《英雄联盟》客户端大厅（支持国服 WeGame 与国际服 Riot 客户端）。请先打开游戏大厅再点击拉取。"
        return {
            "ok": True,
            "lcu_connected": False,
            "lcu_process_detected": lobby_running,
            "lcu_needs_admin": needs_admin,
            "lcu_cmdline_denied": cmd_denied,
            "is_admin": is_admin,
            "live_in_match": live,
            "summoner_name": "",
            "tag_line": "",
            "summoner_level": 0,
            "message": msg,
        }
    gname = str(summ.get("gameName") or summ.get("displayName") or summ.get("internalName") or "").strip()
    tag = str(summ.get("tagLine") or "").strip()
    full_name = f"{gname}#{tag}" if (gname and tag) else gname
    return {
        "ok": True,
        "lcu_connected": True,
        "lcu_process_detected": True,
        "lcu_needs_admin": False,
        "is_admin": is_admin,
        "live_in_match": live,
        "summoner_name": full_name,
        "game_name": gname,
        "tag_line": tag,
        "summoner_level": int(summ.get("summonerLevel") or 0),
        "puuid": str(summ.get("puuid") or ""),
        "port": cred["port"],
        "source": cred["source"],
        "message": f"已安全连接官方客户端大厅：{full_name}（Lv.{int(summ.get('summonerLevel') or 0)}）",
    }


def _norm_pos(lane: str, role: str) -> str:
    l = str(lane or "").upper().strip()
    r = str(role or "").upper().strip()
    if l in ("BOTTOM", "BOT"):
        return "辅助" if "SUPPORT" in r else "下路"
    if l in _POS_ZH and _POS_ZH[l]:
        return _POS_ZH[l]
    if r in _POS_ZH and _POS_ZH[r]:
        return _POS_ZH[r]
    return ""


def _extract_lcu_perks(p: dict[str, Any], st: dict[str, Any], dd: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Extract runes from either LCU Match-V4 flat stats (perk0..5) or Match-V5 nested perks."""
    nested = p.get("perks")
    if isinstance(nested, dict) and nested.get("styles"):
        styles = nested.get("styles") or []
        p_style = styles[0] if len(styles) > 0 and isinstance(styles[0], dict) else {}
        s_style = styles[1] if len(styles) > 1 and isinstance(styles[1], dict) else {}
        p_ids = [sel.get("perk") for sel in (p_style.get("selections") or []) if isinstance(sel, dict)]
        s_ids = [sel.get("perk") for sel in (s_style.get("selections") or []) if isinstance(sel, dict)]
        sp = nested.get("statPerks") or {}
        stat_ids = [sp.get("offense"), sp.get("flex"), sp.get("defense")]
        return resolve_runes(
            dd,
            primary_style=p_style.get("style"),
            sub_style=s_style.get("style"),
            perk_ids=list(p_ids[:4]) + list(s_ids[:2]),
            stat_ids=stat_ids,
        )
    perk_ids = [st.get(f"perk{i}") for i in range(6)]
    stat_ids = [st.get("statPerk0"), st.get("statPerk1"), st.get("statPerk2")]
    return resolve_runes(
        dd,
        primary_style=st.get("perkPrimaryStyle"),
        sub_style=st.get("perkSubStyle"),
        perk_ids=perk_ids,
        stat_ids=stat_ids,
    )


def _extract_timeline_analytics(
    timeline_obj: dict[str, Any] | None,
    me_pid: int,
    me_team_id: int,
    opp_pid: int,
    me_name: str,
    parsed_players: list[tuple[int, int, dict[str, Any]]],
    pid_to_label: dict[int, str],
    dd: dict[str, dict[str, Any]],
    map_id: int = 11,
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    dict[str, Any],
    list[dict[str, Any]],
    dict[str, Any],
]:
    """Parse LCU game-timelines frames into events, lane curves, build order, skill order & map positions."""
    if not isinstance(timeline_obj, dict):
        return [], [], [], {}, [], {}
    frames = timeline_obj.get("frames") or ((timeline_obj.get("info") or {}).get("frames")) or []
    if not isinstance(frames, list) or not frames:
        return [], [], [], {}, [], {}

    my_pids = {pid for pid, tid, _ in parsed_players if tid == me_team_id}
    enemy_pids = {pid for pid, tid, _ in parsed_players if tid != me_team_id}
    it_map = dd.get("items") or {}
    it_meta = dd.get("item_meta") or {}

    events: list[dict[str, Any]] = []
    raw_curve: list[dict[str, Any]] = []
    raw_buys: list[dict[str, Any]] = []
    skill_slots: list[str] = []
    combat_positions: list[dict[str, Any]] = []
    turret_plates = 0
    control_wards_bought = 0

    slot_letters = {1: "Q", 2: "W", 3: "E", 4: "R"}

    def _pframe(pframes: dict[str, Any], pid: int) -> dict[str, Any] | None:
        if not pid or not isinstance(pframes, dict):
            return None
        pf = pframes.get(str(pid)) or pframes.get(pid)
        return pf if isinstance(pf, dict) else None

    for idx_fr, fr in enumerate(frames):
        if not isinstance(fr, dict):
            continue
        ts_ms = int(fr.get("timestamp") or (idx_fr * 60000))
        minute = max(0, round(ts_ms / 60000.0))
        pframes = fr.get("participantFrames") or {}
        if minute >= 1 and isinstance(pframes, dict) and pframes:
            mpf = _pframe(pframes, me_pid)
            if mpf:
                m_cs = int(mpf.get("minionsKilled") or 0) + int(mpf.get("jungleMinionsKilled") or 0)
                m_gold = int(mpf.get("totalGold") or 0)
                m_xp = int(mpf.get("xp") or 0)
                m_lvl = int(mpf.get("level") or 0)

                my_team_g = sum(int((_pframe(pframes, pid) or {}).get("totalGold") or 0) for pid in my_pids)
                en_team_g = sum(int((_pframe(pframes, pid) or {}).get("totalGold") or 0) for pid in enemy_pids)

                pt: dict[str, Any] = {
                    "m": minute,
                    "cs": m_cs,
                    "gold": m_gold,
                    "xp": m_xp,
                    "lvl": m_lvl,
                    "team_gold_diff": my_team_g - en_team_g,
                }
                opf = _pframe(pframes, opp_pid) if opp_pid else None
                if opf:
                    o_cs = int(opf.get("minionsKilled") or 0) + int(opf.get("jungleMinionsKilled") or 0)
                    o_gold = int(opf.get("totalGold") or 0)
                    o_xp = int(opf.get("xp") or 0)
                    o_lvl = int(opf.get("level") or 0)
                    pt.update(
                        {
                            "opp_cs": o_cs,
                            "cs_diff": m_cs - o_cs,
                            "opp_gold": o_gold,
                            "gold_diff": m_gold - o_gold,
                            "opp_xp": o_xp,
                            "xp_diff": m_xp - o_xp,
                            "opp_lvl": o_lvl,
                        }
                    )
                raw_curve.append(pt)

        for ev in (fr.get("events") or []):
            if not isinstance(ev, dict):
                continue
            etype = str(ev.get("type") or "")
            ts_sec = int(int(ev.get("timestamp") or 0) / 1000)

            if etype == "CHAMPION_KILL":
                kpid = int(ev.get("killerId") or 0)
                vpid = int(ev.get("victimId") or 0)
                apids = [int(x) for x in (ev.get("assistingParticipantIds") or []) if x]
                if me_pid in (kpid, vpid) or me_pid in apids:
                    pos = ev.get("position") or {}
                    px = int(pos.get("x") or 0)
                    py = int(pos.get("y") or 0)
                    zone = classify_sr_zone(px, py, me_team_id, map_id) if (px or py) else ""
                    ev_item: dict[str, Any] = {
                        "name": "ChampionKill",
                        "t": ts_sec,
                        "KillerName": me_name if kpid == me_pid else pid_to_label.get(kpid, "防御塔/野怪"),
                        "VictimName": me_name if vpid == me_pid else pid_to_label.get(vpid, "未知"),
                        "Assisters": [me_name if a == me_pid else pid_to_label.get(a, "") for a in apids if a],
                    }
                    if px or py:
                        ev_item["x"] = px
                        ev_item["y"] = py
                    if zone:
                        ev_item["zone"] = zone
                    if vpid == me_pid:
                        ev_item["enemies_involved"] = (1 if kpid in enemy_pids else 0) + sum(1 for a in apids if a in enemy_pids)
                    events.append(ev_item)

                    if px or py:
                        ctype = "death" if vpid == me_pid else ("kill" if kpid == me_pid else "assist")
                        nx = round(max(0.0, min(1.0, px / 14870.0)), 3) if int(map_id or 11) == 11 else 0.0
                        ny = round(max(0.0, min(1.0, py / 14870.0)), 3) if int(map_id or 11) == 11 else 0.0
                        combat_positions.append(
                            {
                                "type": ctype,
                                "t": ts_sec,
                                "x": px,
                                "y": py,
                                "nx": nx,
                                "ny": ny,
                                "zone": zone,
                                "actor": ev_item["KillerName"] if ctype == "death" else ev_item["VictimName"],
                                "assisters": ev_item["Assisters"][:4],
                                "enemies_involved": ev_item.get("enemies_involved", 1),
                                "allies_involved": (1 + len(apids)) if ctype != "death" else 1,
                            }
                        )

            elif etype == "ELITE_MONSTER_KILL":
                kpid = int(ev.get("killerId") or 0)
                ktid = int(ev.get("killerTeamId") or 0)
                mtype = str(ev.get("monsterType") or "")
                msub = str(ev.get("monsterSubType") or "")
                nm_map = {
                    "DRAGON": "DragonKill",
                    "BARON_NASHOR": "BaronKill",
                    "RIFTHERALD": "HeraldKill",
                    "HORDE": "HordeKill",
                    "ATAKHAN": "AtakhanKill",
                }
                mapped = nm_map.get(mtype)
                if mapped:
                    is_my = (ktid == me_team_id) if ktid else (kpid in my_pids)
                    item: dict[str, Any] = {"name": mapped, "t": ts_sec, "KillerName": me_name if is_my else "敌方"}
                    if msub:
                        item["DragonType"] = msub.replace("_DRAGON", "")
                    events.append(item)

            elif etype == "BUILDING_KILL":
                btype = str(ev.get("buildingType") or "")
                kpid = int(ev.get("killerId") or 0)
                btid = int(ev.get("teamId") or 0)  # team that LOST the building
                killer_is_my = (btid != me_team_id) if btid else (kpid in my_pids)
                events.append(
                    {
                        "name": "InhibKilled" if "INHIBITOR" in btype else "TurretKilled",
                        "t": ts_sec,
                        "KillerName": me_name if killer_is_my else "敌方",
                    }
                )

            elif etype == "TURRET_PLATE_DESTROYED":
                kpid = int(ev.get("killerId") or 0)
                if kpid == me_pid:
                    turret_plates += 1

            elif etype == "ITEM_PURCHASED" and int(ev.get("participantId") or 0) == me_pid:
                iid = int(ev.get("itemId") or 0)
                if iid == 2055:
                    control_wards_bought += 1
                elif iid > 0:
                    sid = str(iid)
                    meta = it_meta.get(sid) or {}
                    raw_buys.append(
                        {
                            "t": ts_sec,
                            "id": iid,
                            "item": it_map.get(sid) or f"装备#{iid}",
                            "kind": str(meta.get("k") or "component"),
                            "gold": int(meta.get("g") or 0),
                        }
                    )

            elif etype == "ITEM_UNDO" and int(ev.get("participantId") or 0) == me_pid:
                before_id = int(ev.get("beforeId") or 0)
                if before_id == 2055 and control_wards_bought > 0:
                    control_wards_bought -= 1
                elif before_id > 0:
                    for bi in range(len(raw_buys) - 1, -1, -1):
                        if raw_buys[bi]["id"] == before_id and ts_sec - raw_buys[bi]["t"] <= 120:
                            raw_buys.pop(bi)
                            break

            elif etype == "SKILL_LEVEL_UP" and int(ev.get("participantId") or 0) == me_pid:
                lv_type = str(ev.get("levelUpType") or "NORMAL").upper()
                if lv_type in ("NORMAL", ""):
                    sk = slot_letters.get(int(ev.get("skillSlot") or 0))
                    if sk:
                        skill_slots.append(sk)

    # Condense timeline_curve to crisp key milestones (<= 14 points) while preserving @5/@10/@14/@15/@20/@25/@30 & final
    timeline_curve: list[dict[str, Any]] = []
    if raw_curve:
        by_min = {pt["m"]: pt for pt in raw_curve}
        max_m = max(by_min.keys())
        step = 2 if max_m <= 22 else (3 if max_m <= 36 else 5)
        keep_mins = {m for m in (5, 10, 14, 15, 20, 25, 30, 35, 40, max_m) if m in by_min}
        for m in sorted(by_min.keys()):
            if m % step == 0 or m in keep_mins:
                timeline_curve.append(by_min[m])
        if len(timeline_curve) > 15:
            must = {5, 10, 14, 15, 20, 25, 30, 35, 40, max_m}
            timeline_curve = [pt for pt in timeline_curve if pt["m"] in must or pt["m"] % 5 == 0][:15]

    # Build clean build_order timeline (starter <= 120s, tier-2 boots, completed core items; fallback major components)
    build_order: list[dict[str, Any]] = []
    starters_kept = 0
    for b in raw_buys:
        kind = b["kind"]
        if kind in ("consumable", "trinket", "ward"):
            continue
        if kind == "starter" and b["t"] <= 120 and starters_kept < 3:
            build_order.append({"t": b["t"], "item": b["item"], "kind": "starter"})
            starters_kept += 1
        elif kind == "boots":
            build_order.append({"t": b["t"], "item": b["item"], "kind": "boots"})
        elif kind == "core" or b["gold"] >= 2200:
            build_order.append({"t": b["t"], "item": b["item"], "kind": "core"})
    # If short match with < 2 completed items, include major components (>= 1100g)
    if sum(1 for x in build_order if x["kind"] in ("core", "boots")) < 2:
        existing_keys = {(x["t"], x["item"]) for x in build_order}
        for b in raw_buys:
            if b["kind"] == "component" and b["gold"] >= 1100 and (b["t"], b["item"]) not in existing_keys:
                build_order.append({"t": b["t"], "item": b["item"], "kind": "component"})
        build_order.sort(key=lambda x: x["t"])
    build_order = build_order[:14]

    # Summarize skill_order
    skill_order: dict[str, Any] = {}
    if skill_slots:
        counts = {"Q": 0, "W": 0, "E": 0}
        maxed_at: dict[str, int] = {}
        for idx_s, sk in enumerate(skill_slots, 1):
            if sk in counts:
                counts[sk] += 1
                if counts[sk] == 5 and sk not in maxed_at:
                    maxed_at[sk] = idx_s
        ordered_basic = sorted(
            ("Q", "W", "E"),
            key=lambda s: (0 if s in maxed_at else 1, maxed_at.get(s, 999), -counts[s]),
        )
        skill_order = {
            "max_order": " > ".join(ordered_basic),
            "first_6": skill_slots[:6],
            "sequence": "".join(skill_slots[:18]),
        }

    # Prioritize all deaths + kills first in combat_positions, then assists (capped at 40)
    deaths_kills = [cp for cp in combat_positions if cp["type"] in ("death", "kill")]
    assists_pos = [cp for cp in combat_positions if cp["type"] == "assist"]
    combat_positions = (deaths_kills + assists_pos[: max(0, 40 - len(deaths_kills))])[:40]
    combat_positions.sort(key=lambda cp: cp["t"])

    extra: dict[str, Any] = {}
    if turret_plates > 0:
        extra["turret_plates"] = turret_plates
    if control_wards_bought > 0:
        extra["control_wards_bought"] = control_wards_bought
    by_m_all = {pt["m"]: pt for pt in raw_curve}
    if 10 in by_m_all:
        extra["cs_at_10"] = by_m_all[10].get("cs")
        extra["gold_at_10"] = by_m_all[10].get("gold")
        if "cs_diff" in by_m_all[10]:
            extra["cs_diff_at_10"] = by_m_all[10]["cs_diff"]
            extra["gold_diff_at_10"] = by_m_all[10]["gold_diff"]
    if 15 in by_m_all and "cs_diff" in by_m_all[15]:
        extra["cs_diff_at_15"] = by_m_all[15]["cs_diff"]
        extra["gold_diff_at_15"] = by_m_all[15]["gold_diff"]

    return events, timeline_curve, build_order, skill_order, combat_positions, extra


def _parse_lcu_match(
    game_obj: dict[str, Any],
    summoner: dict[str, Any],
    dd: dict[str, dict[str, Any]],
    timeline_obj: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    game_id = game_obj.get("gameId")
    if not game_id:
        return None
    dur_sec = int(game_obj.get("gameDuration") or 0)
    creation_ms = int(game_obj.get("gameCreation") or 0)
    if creation_ms > 0:
        dt_start = datetime.fromtimestamp(creation_ms / 1000.0)
    else:
        dt_start = datetime.now()
    dt_end = dt_start + timedelta(seconds=max(0, dur_sec))

    queue_id = int(game_obj.get("queueId") or 0)
    map_id = int(game_obj.get("mapId") or (12 if queue_id == 450 else 11))
    raw_mode = str(game_obj.get("gameMode") or "")
    game_mode = _QUEUE_NAMES_ZH.get(queue_id) or (
        {"CLASSIC": "召唤师峡谷", "ARAM": "极地大乱斗", "CHERRY": "斗魂竞技场", "URF": "无限火力"}.get(raw_mode.upper(), raw_mode or "经典模式")
    )
    game_version = str(game_obj.get("gameVersion") or "").strip()
    if game_version.count(".") >= 2:
        game_version = ".".join(game_version.split(".")[:2])

    # Map participantId -> identity info
    id_map: dict[int, dict[str, Any]] = {}
    for pi in (game_obj.get("participantIdentities") or []):
        pid = int(pi.get("participantId") or 0)
        pl = pi.get("player") or {}
        if pid:
            id_map[pid] = pl

    my_puuid = str(summoner.get("puuid") or "").strip().lower()
    my_sid = str(summoner.get("summonerId") or "").strip()
    my_aid = str(summoner.get("accountId") or "").strip()
    my_name_low = str(summoner.get("gameName") or summoner.get("displayName") or "").strip().lower()

    it_map = dd.get("items") or {}
    sp_map = dd.get("spells") or {}

    participants = game_obj.get("participants") or []
    if not participants:
        return None

    # Compute per-team totals first for Kill Participation & Damage Share
    team_kills: dict[int, int] = {}
    team_dmg: dict[int, int] = {}
    for p in participants:
        tid = int(p.get("teamId") or 0)
        st = p.get("stats") or {}
        team_kills[tid] = team_kills.get(tid, 0) + int(st.get("kills") or 0)
        team_dmg[tid] = team_dmg.get(tid, 0) + int(st.get("totalDamageDealtToChampions") or 0)

    me_pid = 0
    me_team_id = 0
    parsed_players: list[tuple[int, int, dict[str, Any]]] = []  # (pid, teamId, player_dict)
    pid_to_label: dict[int, str] = {}

    for p in participants:
        pid = int(p.get("participantId") or 0)
        tid = int(p.get("teamId") or 0)
        st = p.get("stats") or {}
        tl = p.get("timeline") or {}
        ident = id_map.get(pid) or {}

        p_name = str(
            ident.get("gameName")
            or ident.get("summonerName")
            or p.get("riotIdGameName")
            or p.get("summonerName")
            or f"玩家{pid}"
        ).strip()

        champ_full = resolve_champion_name(dd, champion_id=p.get("championId"), skin_id=str(p.get("championName") or ""))
        champ_short = champ_full

        kills = int(st.get("kills") or 0)
        deaths = int(st.get("deaths") or 0)
        assists = int(st.get("assists") or 0)
        cs = int(st.get("totalMinionsKilled") or 0) + int(st.get("neutralMinionsKilled") or 0)
        gold = int(st.get("goldEarned") or 0)
        dmg = int(st.get("totalDamageDealtToChampions") or 0)
        taken = int(st.get("totalDamageTaken") or 0)
        v_score = round(float(st.get("visionScore") or 0), 1)
        w_placed = int(st.get("wardsPlaced") or 0)
        w_killed = int(st.get("wardsKilled") or 0)
        ctrl_wards = int(st.get("visionWardsBoughtInGame") or 0)
        dmg_obj = int(st.get("damageDealtToObjectives") or 0)
        dmg_tur = int(st.get("damageDealtToTurrets") or 0)
        dmg_mit = int(st.get("damageSelfMitigated") or 0)
        cc_time = int(st.get("timeCCingOthers") or 0)
        dead_sec = int(st.get("totalTimeSpentDead") or 0)
        longest_live = int(st.get("longestTimeSpentLiving") or 0)

        tk = max(1, team_kills.get(tid, 1))
        td = max(1, team_dmg.get(tid, 1))
        kp = min(100, round((kills + assists) * 100.0 / tk))
        dmg_share = min(100, round(dmg * 100.0 / td))

        items: list[str] = []
        for idx in range(7):
            iid = int(st.get(f"item{idx}") or 0)
            if iid > 0:
                items.append(it_map.get(str(iid)) or f"装备#{iid}")

        spells: list[str] = []
        for sk in ("spell1Id", "spell2Id"):
            sid = int(p.get(sk) or 0)
            if sid > 0:
                spells.append(sp_map.get(str(sid)) or str(sid))

        multi = ""
        if int(st.get("pentaKills") or 0) > 0:
            multi = "五杀"
        elif int(st.get("quadraKills") or 0) > 0:
            multi = "四杀"
        elif int(st.get("tripleKills") or 0) > 0:
            multi = "三杀"
        elif int(st.get("doubleKills") or 0) > 0:
            multi = "双杀"

        pos = _norm_pos(tl.get("lane") or p.get("teamPosition") or p.get("individualPosition") or "", tl.get("role") or "")
        runes = _extract_lcu_perks(p, st, dd)
        p_puuid = str(ident.get("puuid") or p.get("puuid") or "").strip().lower()

        pdata: dict[str, Any] = {
            "name": p_name,
            "champion": champ_short,
            "champion_full": champ_full,
            "champion_id": int(p.get("championId") or 0),
            "team": "ORDER" if tid == 100 else "CHAOS",
            "position": pos,
            "level": int(st.get("champLevel") or 0),
            "kills": kills,
            "deaths": deaths,
            "assists": assists,
            "cs": cs,
            "gold": gold,
            "damage_to_champions": dmg,
            "damage_taken": taken,
            "ward_score": v_score,
            "wards_placed": w_placed,
            "wards_killed": w_killed,
            "kill_participation": kp,
            "damage_share": dmg_share,
            "items": items[:7],
            "spells": spells[:2],
            "multi_kill": multi,
            "win": bool(st.get("win")),
        }
        if runes:
            pdata["runes"] = runes
        if ctrl_wards > 0:
            pdata["control_wards"] = ctrl_wards
        if dmg_obj > 0:
            pdata["damage_to_objectives"] = dmg_obj
        if dmg_tur > 0:
            pdata["damage_to_turrets"] = dmg_tur
        if dmg_mit > 0:
            pdata["damage_mitigated"] = dmg_mit
        if cc_time > 0:
            pdata["cc_time"] = cc_time
        if dead_sec > 0:
            pdata["time_spent_dead"] = dead_sec
        if longest_live > 0:
            pdata["longest_living"] = longest_live
        if p_puuid:
            pdata["puuid"] = p_puuid

        parsed_players.append((pid, tid, pdata))
        pid_to_label[pid] = f"{champ_short}({p_name})" if p_name else champ_short

        # Match current summoner by puuid / summonerId / accountId / name
        p_sid = str(ident.get("summonerId") or "").strip()
        p_aid = str(ident.get("accountId") or "").strip()
        if (
            (my_puuid and p_puuid == my_puuid)
            or (my_sid and p_sid == my_sid)
            or (my_aid and p_aid == my_aid)
            or (my_name_low and p_name.lower() == my_name_low)
        ):
            me_pid = pid
            me_team_id = tid

    if not me_pid:
        me_pid, me_team_id, _ = parsed_players[0]

    me_dict = next((pd for pid, _, pd in parsed_players if pid == me_pid), parsed_players[0][2])
    my_team = [pd for _, tid, pd in parsed_players if tid == me_team_id]
    enemy_team = [pd for _, tid, pd in parsed_players if tid != me_team_id]

    if dur_sec < 240:
        result = "Remake"
    else:
        result = "Win" if me_dict.get("win") else "Lose"

    # Identify lane opponent participantId for timeline curve diff
    opp_pid = 0
    me_pos = str(me_dict.get("position") or "").strip()
    if me_pos:
        for pid, tid, pd in parsed_players:
            if tid != me_team_id and str(pd.get("position") or "").strip() == me_pos:
                opp_pid = pid
                break
    lane_opponent = build_lane_opponent(me_dict, enemy_team)

    # Team objectives from teams[]
    team_objectives: dict[str, int] = {}
    for tm in (game_obj.get("teams") or []):
        tid = int(tm.get("teamId") or 0)
        prefix = "my" if tid == me_team_id else "enemy"
        team_objectives[f"{prefix}_kills"] = team_kills.get(tid, 0)
        team_objectives[f"{prefix}_towers"] = int(tm.get("towerKills") or 0)
        team_objectives[f"{prefix}_inhibs"] = int(tm.get("inhibitorKills") or 0)
        team_objectives[f"{prefix}_dragons"] = int(tm.get("dragonKills") or 0)
        team_objectives[f"{prefix}_barons"] = int(tm.get("baronKills") or 0)
        team_objectives[f"{prefix}_heralds"] = int(tm.get("riftHeraldKills") or 0)

    events, timeline_curve, build_order, skill_order, combat_positions, tl_extra = _extract_timeline_analytics(
        timeline_obj=timeline_obj,
        me_pid=me_pid,
        me_team_id=me_team_id,
        opp_pid=opp_pid,
        me_name=me_dict["name"],
        parsed_players=parsed_players,
        pid_to_label=pid_to_label,
        dd=dd,
        map_id=map_id,
    )
    if tl_extra.get("turret_plates"):
        me_dict["turret_plates"] = tl_extra["turret_plates"]
    if tl_extra.get("control_wards_bought") and not me_dict.get("control_wards"):
        me_dict["control_wards"] = tl_extra["control_wards_bought"]
    for k in ("cs_at_10", "gold_at_10", "cs_diff_at_10", "gold_diff_at_10", "cs_diff_at_15", "gold_diff_at_15"):
        if tl_extra.get(k) is not None:
            me_dict[k] = tl_extra[k]

    out: dict[str, Any] = {
        "match_id": f"lcu_{game_id}",
        "game_id": int(game_id),
        "source": "lcu",
        "map_id": map_id,
        "started_at": dt_start.strftime("%Y-%m-%d %H:%M:%S"),
        "ended_at": dt_end.strftime("%Y-%m-%d %H:%M:%S"),
        "queue_id": queue_id,
        "game_mode": game_mode,
        "duration_sec": dur_sec,
        "result": result,
        "me": me_dict,
        "my_team": my_team,
        "enemy_team": enemy_team,
        "team_objectives": team_objectives,
        "events": events[:140],
    }
    if game_version:
        out["game_version"] = game_version
    if lane_opponent:
        out["lane_opponent"] = lane_opponent
    if timeline_curve:
        out["timeline_curve"] = timeline_curve
    if build_order:
        out["build_order"] = build_order
    if skill_order:
        out["skill_order"] = skill_order
    if combat_positions:
        out["combat_positions"] = combat_positions
    return out


def fetch_lcu_recent_matches(limit: int = 15, install_dir: str = "") -> dict[str, Any]:
    """Fetch recent LoL matches safely from Riot's official local LCU REST API."""
    limit = max(1, min(20, int(limit or 15)))
    cred, summ = find_lcu_credentials(install_dir)
    if not cred or not summ:
        lobby_running, _ = _detect_lcu_lobby_process()
        if lobby_running and not _is_process_elevated():
            raise RuntimeError(
                "检测到《英雄联盟》国服大厅正在运行，但 WeGame 以管理员权限启动且清空了 lockfile，"
                "当前普通权限无法读取大厅只读接口凭证。请点击下方状态栏的「🛡 管理员权限重启服务」授权后即可一键拉取（或改用「📂 导入 .rofl」离线回放）。"
            )
        raise RuntimeError(
            "未检测到运行中的《英雄联盟》客户端大厅。请先打开英雄联盟客户端（支持国服 WeGame 与国际服 Riot 客户端），无需进对局，在客户端大厅即可安全拉取近期战绩。"
        )

    dd = _load_ddragon_zh_maps()
    base_url = f"https://127.0.0.1:{cred['port']}"
    puuid = str(summ.get("puuid") or "").strip()
    gname = str(summ.get("gameName") or summ.get("displayName") or "").strip()
    tag = str(summ.get("tagLine") or "").strip()
    summoner_label = f"{gname}#{tag}" if (gname and tag) else gname

    raw_games: list[dict[str, Any]] = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        with httpx.Client(
            base_url=base_url,
            auth=("riot", cred["token"]),
            verify=False,
            trust_env=False,
            timeout=6.0,
        ) as hc:
            endpoints = [
                f"/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex={limit - 1}",
            ]
            if puuid:
                endpoints.append(f"/lol-match-history/v1/products/lol/{puuid}/matches?begIndex=0&endIndex={limit - 1}")
            for ep in endpoints:
                data = _lcu_get(hc, ep)
                if isinstance(data, dict):
                    glist = ((data.get("games") or {}).get("games")) or data.get("games") or []
                    if isinstance(glist, list) and glist:
                        raw_games = glist[:limit]
                        break

            parsed: list[dict[str, Any]] = []
            for g_summary in raw_games:
                gid = g_summary.get("gameId")
                full_obj = None
                tl_obj = None
                if gid:
                    full_obj = _lcu_get(hc, f"/lol-match-history/v1/games/{gid}")
                    # Timeline enriches AI death/dragon/baron review — fetch best-effort
                    tl_obj = _lcu_get(hc, f"/lol-match-history/v1/game-timelines/{gid}")
                m = _parse_lcu_match(full_obj if isinstance(full_obj, dict) else g_summary, summ, dd, tl_obj)
                if m:
                    parsed.append(m)

    return {
        "ok": True,
        "summoner_name": summoner_label,
        "game_name": gname,
        "puuid": puuid,
        "summoner_level": int(summ.get("summonerLevel") or 0),
        "count": len(parsed),
        "matches": parsed,
    }


def _parse_ts(s: str) -> datetime | None:
    if not s:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(s[:19], fmt)
        except Exception:
            pass
    return None


def _find_overlapping_live_index(cur_list: list[dict[str, Any]], full_match: dict[str, Any]) -> int:
    """Locate an existing live-API (2999) snapshot in `cur_list` that represents the same match as `full_match`."""
    full_start = _parse_ts(str(full_match.get("started_at") or ""))
    full_end = _parse_ts(str(full_match.get("ended_at") or ""))
    full_dur = int(full_match.get("duration_sec") or 0)
    full_champ = str((full_match.get("me") or {}).get("champion") or "").strip().lower()
    full_me = str((full_match.get("me") or {}).get("name") or "").strip().lower()

    best_idx = -1
    best_delta = 10**9
    for idx, item in enumerate(cur_list):
        if not isinstance(item, dict) or item.get("source") != "live":
            continue
        live_dur = int(item.get("duration_sec") or 0)
        if full_dur > 0 and live_dur > full_dur + 300:
            continue
        live_start = _parse_ts(str(item.get("started_at") or ""))
        if full_start and live_start:
            win_lo = full_start - timedelta(minutes=20)
            win_hi = (full_end or (full_start + timedelta(seconds=max(600, full_dur)))) + timedelta(minutes=20)
            if not (win_lo <= live_start <= win_hi):
                continue
            delta = abs((live_start - full_start).total_seconds())
        else:
            delta = 0.0
        live_champ = str((item.get("me") or {}).get("champion") or "").strip().lower()
        live_me = str((item.get("me") or {}).get("name") or "").strip().lower()
        champ_ok = (not live_champ) or (not full_champ) or (live_champ in full_champ) or (full_champ in live_champ)
        me_ok = (not live_me) or (not full_me) or (live_me == full_me)
        if not (champ_ok or (me_ok and delta <= 600 and abs(full_dur - live_dur) <= 600)):
            continue
        if delta < best_delta:
            best_delta = delta
            best_idx = idx
    return best_idx


def _merge_rofl_extras_into_lcu(lcu_m: dict[str, Any], old_m: dict[str, Any]) -> dict[str, Any]:
    """Preserve .rofl file linkage and any ROFL-only metrics when upgrading a match with LCU timeline."""
    merged = dict(lcu_m)
    if old_m.get("rofl_path"):
        merged["rofl_path"] = old_m["rofl_path"]
        merged["source"] = "lcu+rofl"
    if old_m.get("game_version") and not merged.get("game_version"):
        merged["game_version"] = old_m["game_version"]
    old_me = old_m.get("me") or {}
    new_me = dict(merged.get("me") or {})
    for k in ("time_spent_dead", "longest_living", "turret_plates", "control_wards", "damage_to_objectives", "damage_to_turrets", "cc_time"):
        if old_me.get(k) and not new_me.get(k):
            new_me[k] = old_me[k]
    merged["me"] = new_me
    return merged


def _summary_matches_session_window(
    g_summary: dict[str, Any],
    s_start: datetime | None,
    s_end: datetime | None,
    s_dur: int,
    existing_gids: set[int],
) -> bool:
    """Return True if an LCU match summary belongs to this specific session (avoids adjacent back-to-back false matches)."""
    gid_int = int(g_summary.get("gameId") or 0)
    if gid_int > 0 and gid_int in existing_gids:
        return True
    if not s_start:
        return False
    creation_ms = int(g_summary.get("gameCreation") or 0)
    if creation_ms <= 0:
        return False
    m_dur = max(0, int(g_summary.get("gameDuration") or 0))
    m_start = datetime.fromtimestamp(creation_ms / 1000.0)
    m_end = m_start + timedelta(seconds=m_dur)

    # Single-point / screenshot-only session without duration: check if timestamp falls inside [m_start-5m, m_end+5m]
    if not s_end or s_dur < 60:
        return (m_start - timedelta(minutes=5)) <= s_start <= (m_end + timedelta(minutes=5))

    # Normal tracked session: require genuine wall-clock overlap (>= 60s or >= 25% of shorter span)
    # OR very close start-time alignment (±6 min) within the session span
    ov_start = max(m_start, s_start)
    ov_end = min(m_end, s_end)
    overlap_sec = (ov_end - ov_start).total_seconds()
    min_req = min(60.0, max(15.0, 0.25 * min(max(1, m_dur), max(1, s_dur))))
    if overlap_sec >= min_req:
        return True
    start_delta = abs((m_start - s_start).total_seconds())
    if start_delta <= 360 and m_start <= s_end + timedelta(minutes=4) and s_start <= m_end + timedelta(minutes=4):
        return True
    return False


def _match_has_deep_lcu(m: dict[str, Any]) -> bool:
    src = str(m.get("source") or "")
    if src not in ("lcu", "lcu+rofl"):
        return False
    return bool(
        m.get("timeline_curve")
        or m.get("build_order")
        or m.get("combat_positions")
        or (m.get("me") or {}).get("runes")
    )


def ensure_lcu_match_for_session(
    session_id: int,
    limit: int = 20,
    retry_if_recent: bool = False,
) -> dict[str, Any]:
    """Best-effort: pull recent LCU match summaries from the open lobby and attach ONLY the match(es)
    that match `session_id`'s time window (or upgrade existing live/rofl records in-place).

    Never raises on unavailable lobby or network issues so AI review always proceeds smoothly.
    """
    from app import db

    sess = db.get_session(session_id)
    if not sess:
        return {"ok": False, "matched": 0, "reason": "session_not_found"}
    game = db.get_game(sess["game_id"])
    if not game:
        return {"ok": False, "matched": 0, "reason": "game_not_found"}

    cur_matches = list(sess.get("matches") or [])
    # Fast skip if this session already has full deep LCU data and no un-upgraded live/rofl snapshots
    if cur_matches and all(_match_has_deep_lcu(m) for m in cur_matches if isinstance(m, dict)):
        return {"ok": True, "matched": 0, "already_ready": True}

    s_start = _parse_ts(str(sess.get("started_at") or ""))
    s_dur = int(sess.get("duration_seconds") or 0)
    s_end = _parse_ts(str(sess.get("ended_at") or ""))
    if not s_end and s_start and s_dur > 0:
        s_end = s_start + timedelta(seconds=s_dur)

    existing_gids: set[int] = {
        int(m.get("game_id") or 0)
        for m in cur_matches
        if isinstance(m, dict) and int(m.get("game_id") or 0) > 0
    }
    if not s_start and not existing_gids:
        return {"ok": False, "matched": 0, "reason": "no_time_window"}

    try:
        cred, summ = find_lcu_credentials(str(game.get("install_dir") or ""))
    except Exception:
        cred, summ = None, None
    if not cred or not summ:
        return {"ok": False, "matched": 0, "reason": "lcu_unavailable"}

    gname = str(summ.get("gameName") or summ.get("displayName") or "").strip()
    puuid = str(summ.get("puuid") or "").strip()
    pref_patch: dict[str, Any] = {}
    if gname:
        pref_patch["lol_preferred_summoner"] = gname
    if puuid:
        pref_patch["lol_preferred_puuid"] = puuid.lower()
    if pref_patch:
        try:
            db.update_settings(pref_patch)
        except Exception:
            pass

    lim = max(1, min(20, int(limit or 20)))
    base_url = f"https://127.0.0.1:{cred['port']}"

    # If a game just ended seconds ago (auto post-game review), Riot's match-history endpoint can lag 2-4s.
    attempts = 2 if (
        retry_if_recent
        and s_end is not None
        and abs((datetime.now() - s_end).total_seconds()) <= 25
    ) else 1

    matched_summaries: list[dict[str, Any]] = []
    parsed_matches: list[dict[str, Any]] = []
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            with httpx.Client(
                base_url=base_url,
                auth=("riot", cred["token"]),
                verify=False,
                trust_env=False,
                timeout=6.0,
            ) as hc:
                endpoints = [
                    f"/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex={lim - 1}",
                ]
                if puuid:
                    endpoints.append(f"/lol-match-history/v1/products/lol/{puuid}/matches?begIndex=0&endIndex={lim - 1}")

                for attempt in range(attempts):
                    raw_games: list[dict[str, Any]] = []
                    for ep in endpoints:
                        data = _lcu_get(hc, ep)
                        if isinstance(data, dict):
                            glist = ((data.get("games") or {}).get("games")) or data.get("games") or []
                            if isinstance(glist, list) and glist:
                                raw_games = glist[:lim]
                                break
                    matched_summaries = [
                        gs for gs in raw_games
                        if isinstance(gs, dict)
                        and _summary_matches_session_window(gs, s_start, s_end, s_dur, existing_gids)
                    ]
                    if matched_summaries or attempt + 1 >= attempts:
                        break
                    time.sleep(3.0)

                if not matched_summaries:
                    return {"ok": True, "matched": 0, "reason": "no_matching_recent_game"}

                dd = _load_ddragon_zh_maps()
                for gs in matched_summaries[:4]:
                    gid = gs.get("gameId")
                    full_obj = _lcu_get(hc, f"/lol-match-history/v1/games/{gid}") if gid else None
                    tl_obj = _lcu_get(hc, f"/lol-match-history/v1/game-timelines/{gid}") if gid else None
                    m = _parse_lcu_match(full_obj if isinstance(full_obj, dict) else gs, summ, dd, tl_obj)
                    if m:
                        parsed_matches.append(m)
    except Exception:
        return {"ok": False, "matched": 0, "reason": "lcu_fetch_error"}

    if not parsed_matches:
        return {"ok": True, "matched": 0, "reason": "parse_empty"}

    changed = False
    for m in parsed_matches:
        mid = str(m.get("match_id") or "")
        gid_int = int(m.get("game_id") or 0)
        ex_idx = -1
        for i, old_m in enumerate(cur_matches):
            if not isinstance(old_m, dict):
                continue
            if (mid and str(old_m.get("match_id") or "") == mid) or (gid_int > 0 and int(old_m.get("game_id") or 0) == gid_int):
                ex_idx = i
                break
        if ex_idx >= 0:
            old_m = cur_matches[ex_idx]
            if not _match_has_deep_lcu(old_m):
                cur_matches[ex_idx] = _merge_rofl_extras_into_lcu(m, old_m)
                changed = True
            continue
        live_idx = _find_overlapping_live_index(cur_matches, m)
        if live_idx >= 0:
            cur_matches[live_idx] = m
            changed = True
        else:
            cur_matches.append(m)
            changed = True

    if changed:
        db.update_session(session_id, {"match_data": cur_matches})
    return {
        "ok": True,
        "matched": len(parsed_matches) if changed else 0,
        "already_ready": not changed,
        "summoner_name": gname,
    }


def sync_lcu_matches_to_game(game_id: int, limit: int = 15) -> dict[str, Any]:
    """Pull recent LCU matches and deduplicated-attach/import/enrich them into the LoL game's sessions."""
    from app import db

    game = db.get_game(game_id)
    if not game:
        raise ValueError("未找到该游戏档案")

    fetched = fetch_lcu_recent_matches(limit=limit, install_dir=str(game.get("install_dir") or ""))
    # Remember connected summoner for automatic .rofl perspective detection
    pref_patch: dict[str, Any] = {}
    if fetched.get("game_name"):
        pref_patch["lol_preferred_summoner"] = str(fetched["game_name"])
    if fetched.get("puuid"):
        pref_patch["lol_preferred_puuid"] = str(fetched["puuid"]).lower()
    if pref_patch:
        try:
            db.update_settings(pref_patch)
        except Exception:
            pass

    matches = fetched.get("matches") or []
    existing_sessions = db.list_sessions(game_id=game_id, limit=300)

    # Index existing matches by match_id AND numeric game_id for strict idempotency & cross-source upgrades
    known_match_ids: dict[str, tuple[dict[str, Any], int]] = {}
    known_by_gid: dict[int, tuple[dict[str, Any], int]] = {}
    for s in existing_sessions:
        for idx_m, m in enumerate(s.get("matches") or []):
            mid = str(m.get("match_id") or "")
            if mid:
                known_match_ids[mid] = (s, idx_m)
            gid_int = int(m.get("game_id") or 0)
            if gid_int > 0:
                known_by_gid[gid_int] = (s, idx_m)

    imported = 0
    updated = 0
    skipped = 0
    synced_rows: list[dict[str, Any]] = []

    for m in matches:
        mid = str(m.get("match_id") or "")
        gid_int = int(m.get("game_id") or 0)

        # Case 1: Same match_id or same game_id already exists (either older LCU without deep fields, or ROFL-only)
        existing_ref = known_match_ids.get(mid) or (known_by_gid.get(gid_int) if gid_int > 0 else None)
        if existing_ref:
            ex_sess, ex_idx = existing_ref
            cur_list = list(ex_sess.get("matches") or [])
            if 0 <= ex_idx < len(cur_list):
                old_m = cur_list[ex_idx]
                old_src = str(old_m.get("source") or "")
                old_has_deep = bool(old_m.get("timeline_curve") or old_m.get("build_order") or old_m.get("combat_positions") or (old_m.get("me") or {}).get("runes"))
                new_has_deep = bool(m.get("timeline_curve") or m.get("build_order") or m.get("combat_positions") or (m.get("me") or {}).get("runes"))
                # Upgrade if previously ROFL-only, or if older LCU record lacked deep analytics
                if old_src == "rofl" or (not old_has_deep and new_has_deep):
                    upgraded = _merge_rofl_extras_into_lcu(m, old_m)
                    cur_list[ex_idx] = upgraded
                    db.update_session(ex_sess["id"], {"match_data": cur_list})
                    ex_sess["matches"] = cur_list
                    if mid:
                        known_match_ids[mid] = (ex_sess, ex_idx)
                    if gid_int > 0:
                        known_by_gid[gid_int] = (ex_sess, ex_idx)
                    updated += 1
                    synced_rows.append({"session_id": ex_sess["id"], "match": upgraded, "action": "upgraded"})
                    continue
            skipped += 1
            continue

        m_start = _parse_ts(str(m.get("started_at") or ""))
        m_end = _parse_ts(str(m.get("ended_at") or ""))
        # Try attaching to an existing screenshot/auto session overlapping this match (±20 min)
        attached_sess = None
        if m_start:
            for s in existing_sessions:
                if s.get("source") in ("lcu_match", "rofl_match"):
                    continue
                s_start = _parse_ts(str(s.get("started_at") or ""))
                s_end = _parse_ts(str(s.get("ended_at") or "")) or (
                    s_start + timedelta(seconds=int(s.get("duration_seconds") or 1800)) if s_start else None
                )
                if not s_start or not s_end:
                    continue
                if (m_start <= s_end + timedelta(minutes=20)) and ((m_end or m_start) >= s_start - timedelta(minutes=20)):
                    attached_sess = s
                    break

        if attached_sess:
            cur_list = list(attached_sess.get("matches") or [])
            cur_list = [x for x in cur_list if not mid or str(x.get("match_id") or "") != mid]
            live_idx = _find_overlapping_live_index(cur_list, m)
            if live_idx >= 0:
                cur_list[live_idx] = m
            else:
                cur_list.append(m)
            db.update_session(attached_sess["id"], {"match_data": cur_list})
            attached_sess["matches"] = cur_list
            # Re-index all matches on attached_sess so indices stay exact after any replacement/removal
            for idx_i, item_m in enumerate(cur_list):
                im_mid = str(item_m.get("match_id") or "")
                if im_mid:
                    known_match_ids[im_mid] = (attached_sess, idx_i)
                im_gid = int(item_m.get("game_id") or 0)
                if im_gid > 0:
                    known_by_gid[im_gid] = (attached_sess, idx_i)
            updated += 1
            synced_rows.append({"session_id": attached_sess["id"], "match": m, "action": "updated"})
        else:
            sess = db.create_session(
                game_id=game_id,
                started_at=str(m.get("started_at") or ""),
                ended_at=str(m.get("ended_at") or ""),
                duration_seconds=int(m.get("duration_sec") or 0),
                source="lcu_match",
                user_note="",
            )
            db.update_session(sess["id"], {"match_data": [m]})
            sess["matches"] = [m]
            existing_sessions.append(sess)
            if mid:
                known_match_ids[mid] = (sess, 0)
            if gid_int > 0:
                known_by_gid[gid_int] = (sess, 0)
            imported += 1
            synced_rows.append({"session_id": sess["id"], "match": m, "action": "imported"})

    return {
        "ok": True,
        "summoner_name": fetched.get("summoner_name") or "",
        "summoner_level": fetched.get("summoner_level") or 0,
        "fetched": len(matches),
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "synced": synced_rows,
    }


def _mmss(sec: int) -> str:
    sec = max(0, int(sec))
    return f"{sec // 60:02d}:{sec % 60:02d}"


def _signed(val: Any) -> str:
    iv = int(val or 0)
    return f"+{iv}" if iv > 0 else str(iv)


def _fmt_runes_text(runes: dict[str, Any]) -> str:
    if not isinstance(runes, dict) or not runes:
        return ""
    parts: list[str] = []
    ps = runes.get("primary_style") or ""
    p_list = [str(x) for x in (runes.get("primary") or []) if x]
    if ps or p_list:
        parts.append(f"主系 {ps}（{' / '.join(p_list)}）" if p_list else f"主系 {ps}")
    ss = runes.get("sub_style") or ""
    s_list = [str(x) for x in (runes.get("sub") or []) if x]
    if ss or s_list:
        parts.append(f"副系 {ss}（{' / '.join(s_list)}）" if s_list else f"副系 {ss}")
    shards = [str(x) for x in (runes.get("shards") or []) if x]
    if shards:
        parts.append(f"属性碎片（{' / '.join(shards)}）")
    return " + ".join(parts)


def format_matches_for_prompt(matches: list[dict[str, Any]]) -> str:
    """Render captured matches (Live 2999, LCU full history, or .rofl replay) into rich Chinese coaching text."""
    if not matches:
        return ""
    lines: list[str] = []
    src_labels = {
        "lcu": "LCU官方含时间线",
        "lcu+rofl": "LCU+ROFL完整融合",
        "rofl": "ROFL本地回放(终局全维统计)",
        "live": "2999对局实时采集",
    }
    for idx, m in enumerate(matches, 1):
        me = m.get("me") or {}
        res_map = {"Win": "胜利", "Lose": "失败", "Remake": "重开"}
        src_lbl = src_labels.get(str(m.get("source") or ""), str(m.get("source") or ""))
        ver_txt = f" · 版本 {m['game_version']}" if m.get("game_version") else ""
        lines.append(
            f"【第 {idx} 局】模式 {m.get('game_mode') or '?'} · 时长 {_mmss(m.get('duration_sec') or 0)} · 结果 {res_map.get(m.get('result') or '', '未知')}{ver_txt}"
            + (f" · 来源 {src_lbl}" if src_lbl else "")
        )
        if me.get("champion"):
            mins = max(1.0, (m.get("duration_sec") or 60) / 60.0)
            extra_stats: list[str] = []
            if me.get("gold"):
                extra_stats.append(f"经济 {int(me['gold']):,}（{int(me['gold'] / mins)}/分）")
            if me.get("damage_to_champions"):
                ds = f"（占比{me['damage_share']}%）" if me.get("damage_share") else ""
                extra_stats.append(f"对英雄伤害 {int(me['damage_to_champions']):,}{ds}")
            if me.get("damage_taken"):
                extra_stats.append(f"承伤 {int(me['damage_taken']):,}")
            if me.get("kill_participation"):
                extra_stats.append(f"参团率 {me['kill_participation']}%")
            if me.get("wards_placed") or me.get("wards_killed"):
                cw = f" / 真眼 {me['control_wards']}" if me.get("control_wards") else ""
                extra_stats.append(f"插眼 {me.get('wards_placed', 0)} / 排眼 {me.get('wards_killed', 0)}{cw}")
            if me.get("multi_kill"):
                extra_stats.append(f"高光 {me['multi_kill']}")
            extra_txt = (" · " + " · ".join(extra_stats)) if extra_stats else ""
            spells_txt = f" · 召唤师技能 {'/'.join(me.get('spells') or [])}" if me.get("spells") else ""
            lines.append(
                f"- 我：{me['champion']}（{me.get('position') or '位置未知'}）Lv{me.get('level')} · KDA {me.get('kills')}/{me.get('deaths')}/{me.get('assists')}"
                f" · 补刀 {me.get('cs')}（{me.get('cs', 0) / mins:.1f}/分）· 视野分 {me.get('ward_score')}{extra_txt}{spells_txt}"
                f" · 终局出装 {', '.join(me.get('items') or []) or '无'}"
            )

            # Deep personal efficiency stats (dead time, turret/objective dmg, plates, CC)
            adv: list[str] = []
            if me.get("time_spent_dead"):
                dead_s = int(me["time_spent_dead"])
                pct = round(dead_s * 100.0 / max(1, int(m.get("duration_sec") or 1)), 1)
                adv.append(f"黑屏阵亡总时长 {_mmss(dead_s)}（占局时 {pct}%）")
            if me.get("longest_living"):
                adv.append(f"最长存活 {_mmss(int(me['longest_living']))}")
            if me.get("turret_plates"):
                adv.append(f"镀层塔皮 {me['turret_plates']} 层")
            if me.get("damage_to_turrets"):
                adv.append(f"推塔伤害 {int(me['damage_to_turrets']):,}")
            if me.get("damage_to_objectives"):
                adv.append(f"战略点伤害 {int(me['damage_to_objectives']):,}")
            if me.get("cc_time"):
                adv.append(f"控制时长 {int(me['cc_time'])}s")
            if me.get("cs_at_10") is not None:
                c10_d = f"（对位{_signed(me['cs_diff_at_10'])}）" if me.get("cs_diff_at_10") is not None else ""
                adv.append(f"10分钟补刀 {me['cs_at_10']}{c10_d}")
            if adv:
                lines.append("- 进阶效率：" + " · ".join(adv))

            # Runes & Skill Order
            rune_txt = _fmt_runes_text(me.get("runes") or {})
            if rune_txt:
                lines.append(f"- 符文配置：{rune_txt}")
            sk = m.get("skill_order") or {}
            if sk.get("max_order"):
                f6 = "-".join(sk.get("first_6") or [])
                lines.append(f"- 技能加点：主副顺序 {sk['max_order']}" + (f"（前6级：{f6}）" if f6 else ""))

        # Build Order Timeline
        bo = m.get("build_order") or []
        if bo:
            bo_str = " → ".join(f"{_mmss(x.get('t') or 0)} {x.get('item')}" for x in bo[:12])
            lines.append(f"- 出装顺序时间轴：{bo_str}")

        # Lane Opponent Comparison + Timeline Gold/CS/XP Curve
        opp = m.get("lane_opponent") or {}
        if opp.get("champion"):
            opp_ks = f"（基石:{opp['keystone']}）" if opp.get("keystone") else ""
            lines.append(
                f"- 同分路对位（vs {opp['champion']}{opp_ks}）：敌方 {opp.get('kills', 0)}/{opp.get('deaths', 0)}/{opp.get('assists', 0)} · Lv{opp.get('level', 0)} · 刀{opp.get('cs', 0)} · 经{int(opp.get('gold') or 0):,} · 伤{int(opp.get('damage_to_champions') or 0):,}"
                f" ｜ 终局我方对位差：补刀 {_signed(opp.get('cs_diff'))} · 经济 {_signed(opp.get('gold_diff'))} · 伤害 {_signed(opp.get('dmg_diff'))} · 等级 {_signed(opp.get('lvl_diff'))}"
            )

        curve = m.get("timeline_curve") or []
        if curve:
            pts: list[str] = []
            for pt in curve[:12]:
                seg = f"@{pt['m']}分:刀{pt['cs']}"
                if "cs_diff" in pt:
                    seg += f"({_signed(pt['cs_diff'])})"
                seg += f" 经{pt['gold'] / 1000:.1f}k"
                if "gold_diff" in pt:
                    seg += f"({_signed(pt['gold_diff'])})"
                if "xp_diff" in pt and pt.get("xp_diff"):
                    seg += f" 经差XP{_signed(pt['xp_diff'])}"
                if pt.get("team_gold_diff"):
                    seg += f" [队差{_signed(pt['team_gold_diff'])}]"
                pts.append(seg)
            lines.append("- 对位经济/补刀曲线：" + " ｜ ".join(pts))

        objs = m.get("team_objectives") or {}
        if objs:
            lines.append(
                f"- 团队资源：我方 击杀{objs.get('my_kills', 0)}/推塔{objs.get('my_towers', 0)}/小龙{objs.get('my_dragons', 0)}/大龙{objs.get('my_barons', 0)}/先锋{objs.get('my_heralds', 0)}"
                f" vs 敌方 击杀{objs.get('enemy_kills', 0)}/推塔{objs.get('enemy_towers', 0)}/小龙{objs.get('enemy_dragons', 0)}/大龙{objs.get('enemy_barons', 0)}/先锋{objs.get('enemy_heralds', 0)}"
            )

        def _fmt_p(p: dict[str, Any]) -> str:
            dmg_s = f" 伤{int(p['damage_to_champions'] / 1000)}k" if p.get("damage_to_champions") else ""
            ks = (p.get("runes") or {}).get("keystone") or ""
            ks_s = f"[{ks}]" if ks else ""
            return f"{p['champion']}({p.get('position') or '-'}){ks_s} {p['kills']}/{p['deaths']}/{p['assists']} 刀{p['cs']}{dmg_s}"

        mates = [p for p in (m.get("my_team") or []) if p.get("name") != me.get("name")]
        if mates:
            lines.append("- 我方：" + "；".join(_fmt_p(p) for p in mates))
        if m.get("enemy_team"):
            lines.append("- 敌方：" + "；".join(_fmt_p(p) for p in m["enemy_team"]))

        # Dedicated Death Coordinates & Tactical Zone Summary
        cpos = m.get("combat_positions") or []
        deaths_pos = [cp for cp in cpos if cp.get("type") == "death"]
        if deaths_pos:
            d_items: list[str] = []
            for dp in deaths_pos[:15]:
                t_s = _mmss(dp.get("t") or 0)
                z_s = dp.get("zone") or "未知区域"
                xy_s = f"({dp.get('x', 0)},{dp.get('y', 0)})" if (dp.get("x") or dp.get("y")) else ""
                cnt = int(dp.get("enemies_involved") or 1)
                ctx = "单杀" if cnt <= 1 else f"{cnt}人围杀"
                d_items.append(f"{t_s} {z_s}{xy_s} 被{dp.get('actor') or '敌方'}({ctx})")
            lines.append(f"- 阵亡点位与区域（共{len(deaths_pos)}次）：" + "；".join(d_items))

        my_names = {p["name"] for p in (m.get("my_team") or [])}
        me_name = me.get("name") or ""
        timeline: list[str] = []
        for e in m.get("events") or []:
            nm, t = e.get("name"), _mmss(e.get("t") or 0)
            killer, victim = str(e.get("KillerName") or ""), str(e.get("VictimName") or "")
            z_tag = f"@{e['zone']}" if e.get("zone") else ""
            if nm == "ChampionKill":
                if killer == me_name:
                    timeline.append(f"{t} 我击杀了 {victim}{z_tag}")
                elif victim == me_name:
                    timeline.append(f"{t} 我被 {killer} 击杀{z_tag}" + (f"（助攻：{', '.join(e.get('Assisters') or [])}）" if e.get("Assisters") else ""))
                elif me_name in (e.get("Assisters") or []):
                    timeline.append(f"{t} 我助攻击杀 {victim}{z_tag}")
            elif nm in ("DragonKill", "BaronKill", "HeraldKill", "HordeKill", "AtakhanKill"):
                side = "我方" if (killer == me_name or killer in my_names) else "敌方"
                label = {"DragonKill": f"{e.get('DragonType') or ''}小龙", "BaronKill": "大龙", "HeraldKill": "峡谷先锋", "HordeKill": "虚空巢虫", "AtakhanKill": "阿塔坎"}[nm]
                timeline.append(f"{t} {side}拿下{label}" + ("（抢龙）" if str(e.get("Stolen")).lower() == "true" else ""))
            elif nm in ("TurretKilled", "InhibKilled"):
                side = "我方" if (killer == me_name or killer in my_names) else "敌方"
                timeline.append(f"{t} {side}推掉{'防御塔' if nm == 'TurretKilled' else '水晶'}")
            elif nm == "Multikill" and killer == me_name:
                timeline.append(f"{t} 我完成 {e.get('KillStreak')} 连杀")
        if timeline:
            lines.append("- 关键时间线：" + "；".join(timeline[:60]))
        lines.append("")
    return "\n".join(lines).strip()
