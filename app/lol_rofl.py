"""League of Legends local .rofl replay parser (ROFL v1 & ROFL v2) and session importer.

100% offline, read-only local disk file parsing:
- Zero game process interaction, zero memory reading, zero DLL injection (Vanguard & ACE 100% safe).
- Supports both legacy ROFL v1 (`RIOT\\x00\\x00`, header offset 262 metadata pointer) and
  modern ROFL v2 (`RIOT\\x02\\x00`, Patch 14.11+ footer length-prefixed metadata JSON).
- Translates champion SKIN IDs, items, summoner spells, full runes & stat shards via Riot Data Dragon zh_CN.
"""
from __future__ import annotations

import json
import os
import re
import struct
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from app.lol_live import (
    _load_ddragon_zh_maps,
    _norm_pos,
    _parse_ts,
    build_lane_opponent,
    resolve_champion_name,
    resolve_runes,
)

_VER_RE = re.compile(rb"\b(\d{1,2}\.\d{1,2}\.\d+\.\d+)\b")
_FILENAME_GID_RE = re.compile(r"^([A-Za-z0-9]+)[-_](\d{6,})$")


def _safe_int(v: Any, default: int = 0) -> int:
    try:
        return int(float(v))
    except Exception:
        return default


def _safe_float(v: Any, default: float = 0.0) -> float:
    try:
        return float(v)
    except Exception:
        return default


def parse_rofl_raw(path: str | Path) -> dict[str, Any]:
    """Read only the header/footer metadata JSON from a .rofl replay file (ROFL v1 & v2)."""
    fp = Path(path)
    if not fp.is_file():
        raise ValueError(f"回放文件不存在：{fp}")
    file_size = fp.stat().st_size
    if file_size < 64:
        raise ValueError(f"文件过小，不是有效的 .rofl 回放：{fp.name}")

    meta_obj: dict[str, Any] | None = None
    rofl_ver = 1
    header_game_version = ""

    with fp.open("rb") as f:
        head = f.read(min(file_size, 320))
        if len(head) < 16 or head[:4] != b"RIOT":
            raise ValueError(f"文件头标识不匹配（非 RIOT .rofl 格式）：{fp.name}")

        # ROFL v2 (`RIOT\x02\x00`, Patch 14.11+)
        if head[4:6] == b"\x02\x00":
            rofl_ver = 2
            # Version string in ROFL2 header: byte 14 is length, followed by ASCII version
            if len(head) > 20:
                vlen = head[14]
                if 4 <= vlen <= 32 and 15 + vlen <= len(head):
                    cand = head[15 : 15 + vlen]
                    if re.fullmatch(rb"\d{1,2}\.\d{1,2}(?:\.\d+){0,3}", cand):
                        header_game_version = cand.decode("ascii", errors="ignore")
                if not header_game_version:
                    m_v = _VER_RE.search(head[:128])
                    if m_v:
                        header_game_version = m_v.group(1).decode("ascii", errors="ignore")

            # Last 4 bytes store little-endian uint32 metadata JSON byte length
            if file_size >= 8:
                f.seek(file_size - 4)
                tail_b = f.read(4)
                tail_len = struct.unpack("<I", tail_b)[0] if len(tail_b) == 4 else 0
            else:
                tail_len = 0
            if 16 <= tail_len <= min(file_size - 4, 8 * 1024 * 1024):
                f.seek(file_size - 4 - tail_len)
                raw_meta = f.read(tail_len)
                try:
                    cand_obj = json.loads(raw_meta.decode("utf-8", errors="replace"))
                    if isinstance(cand_obj, dict) and ("statsJson" in cand_obj or "gameLength" in cand_obj):
                        meta_obj = cand_obj
                except Exception:
                    meta_obj = None

        # ROFL v1 (`RIOT\x00\x00`, pre-14.9)
        if meta_obj is None and len(head) >= 276 and head[4:6] == b"\x00\x00":
            rofl_ver = 1
            meta_off = struct.unpack_from("<I", head, 268)[0]
            meta_len = struct.unpack_from("<I", head, 272)[0]
            if 16 <= meta_off < file_size and 16 <= meta_len <= min(file_size - meta_off, 8 * 1024 * 1024):
                f.seek(meta_off)
                raw_meta = f.read(meta_len)
                try:
                    cand_obj = json.loads(raw_meta.decode("utf-8", errors="replace"))
                    if isinstance(cand_obj, dict) and ("statsJson" in cand_obj or "gameLength" in cand_obj):
                        meta_obj = cand_obj
                except Exception:
                    meta_obj = None

        # Fallback scan (tail 512KB then head 512KB) for edge patches
        if meta_obj is None:
            dec = json.JSONDecoder()
            scan_window = min(file_size, 512 * 1024)
            for start_pos in (max(0, file_size - scan_window), 0):
                f.seek(start_pos)
                buf = f.read(scan_window)
                idx = buf.rfind(b'{"gameLength"')
                if idx == -1:
                    idx = buf.find(b'{"gameLength"')
                if idx == -1:
                    marker = buf.rfind(b'"statsJson"')
                    if marker != -1:
                        idx = buf.rfind(b"{", 0, marker)
                if idx != -1:
                    try:
                        txt = buf[idx:].decode("utf-8", errors="replace")
                        cand_obj, _ = dec.raw_decode(txt)
                        if isinstance(cand_obj, dict) and ("statsJson" in cand_obj or "gameLength" in cand_obj):
                            meta_obj = cand_obj
                            break
                    except Exception:
                        continue

    if not meta_obj:
        raise ValueError(
            f"未能在 {fp.name} 中找到对局元数据（可能是 14.9–14.10 特殊版本无元数据回放，或文件已损坏）"
        )

    stats_raw = meta_obj.get("statsJson")
    if isinstance(stats_raw, str):
        try:
            players_raw = json.loads(stats_raw)
        except Exception as exc:
            raise ValueError(f"{fp.name} 内嵌 statsJson 解析失败：{exc}")
    elif isinstance(stats_raw, list):
        players_raw = stats_raw
    else:
        players_raw = []

    if isinstance(players_raw, list):
        players_raw = [p for p in players_raw if isinstance(p, dict)]
    else:
        players_raw = []
    if not players_raw:
        raise ValueError(f"{fp.name} 未包含有效玩家战绩数据")

    game_version = str(meta_obj.get("gameVersion") or header_game_version or "").strip()
    if game_version.count(".") >= 2:
        game_version = ".".join(game_version.split(".")[:2])

    return {
        "rofl_version": rofl_ver,
        "game_version": game_version,
        "game_length_ms": _safe_int(meta_obj.get("gameLength"), 0),
        "players_raw": players_raw,
        "file_path": str(fp.resolve()),
        "file_name": fp.name,
        "file_mtime": fp.stat().st_mtime,
    }


def _rofl_player_identity(raw_p: dict[str, Any]) -> tuple[str, str, str]:
    """Return (display_name, tag_line, puuid_lower) for one ROFL statsJson participant."""
    riot_name = str(raw_p.get("RIOT_ID_GAME_NAME") or "").strip()
    tag = str(raw_p.get("RIOT_ID_TAG_LINE") or "").strip()
    legacy_name = str(raw_p.get("NAME") or "").strip()
    name = riot_name or legacy_name
    puuid = str(raw_p.get("PUUID") or "").strip().lower()
    return name, tag, puuid


def _infer_rofl_mode_and_map(players_raw: list[dict[str, Any]]) -> tuple[str, int]:
    subteams = {_safe_int(p.get("PLAYER_SUBTEAM"), 0) for p in players_raw if _safe_int(p.get("PLAYER_SUBTEAM"), 0) > 0}
    if len(subteams) >= 3:
        return "斗魂竞技场", 30

    has_augments = any(_safe_int(p.get("PLAYER_AUGMENT_1"), 0) > 0 for p in players_raw)
    poro_or_snow = any(
        _safe_int(p.get("Missions_PorosFed"), 0) > 0 or _safe_int(p.get("Missions_SnowballsHit"), 0) > 0
        for p in players_raw
    )
    has_positions = any(
        str(p.get("INDIVIDUAL_POSITION") or p.get("TEAM_POSITION") or "").upper()
        in ("TOP", "JUNGLE", "MIDDLE", "MID", "BOTTOM", "UTILITY")
        for p in players_raw
    )
    has_jungle_or_epic = any(
        _safe_int(p.get("NEUTRAL_MINIONS_KILLED"), 0) > 0
        or _safe_int(p.get("DRAGON_KILLS"), 0) > 0
        or _safe_int(p.get("BARON_KILLS"), 0) > 0
        or _safe_int(p.get("RIFT_HERALD_KILLS"), 0) > 0
        or _safe_int(p.get("HORDE_KILLS"), 0) > 0
        for p in players_raw
    )

    if poro_or_snow or (not has_positions and not has_jungle_or_epic):
        return ("海克斯大乱斗" if has_augments else "极地大乱斗"), 12
    return "召唤师峡谷", 11


def build_rofl_match(
    raw: dict[str, Any],
    preferred_names: set[str] | None = None,
    preferred_puuids: set[str] | None = None,
    dd: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Convert raw parsed .rofl metadata into GameChronicle's unified LOL match schema."""
    dd = dd or _load_ddragon_zh_maps()
    it_map = dd.get("items") or {}
    sp_map = dd.get("spells") or {}

    players_raw: list[dict[str, Any]] = raw["players_raw"]
    dur_ms = int(raw.get("game_length_ms") or 0)
    dur_sec = max(1, round(dur_ms / 1000.0)) if dur_ms > 0 else max(
        1, max((_safe_int(p.get("TIME_PLAYED"), 0) for p in players_raw), default=0)
    )

    mtime = float(raw.get("file_mtime") or datetime.now().timestamp())
    dt_end = datetime.fromtimestamp(mtime)
    dt_start = dt_end - timedelta(seconds=dur_sec)

    fp = Path(raw["file_path"])
    region = ""
    game_id = 0
    m_gid = _FILENAME_GID_RE.match(fp.stem)
    if m_gid:
        region = m_gid.group(1).upper()
        game_id = int(m_gid.group(2))
    match_id = f"rofl_{region}_{game_id}" if (region and game_id) else f"rofl_{fp.stem}"

    game_mode, map_id = _infer_rofl_mode_and_map(players_raw)

    # Team totals for KP & damage share + team objectives
    team_kills: dict[int, int] = {}
    team_dmg: dict[int, int] = {}
    team_obj: dict[int, dict[str, int]] = {}
    for rp in players_raw:
        tid = _safe_int(rp.get("TEAM"), 100)
        team_kills[tid] = team_kills.get(tid, 0) + _safe_int(rp.get("CHAMPIONS_KILLED"), 0)
        team_dmg[tid] = team_dmg.get(tid, 0) + _safe_int(rp.get("TOTAL_DAMAGE_DEALT_TO_CHAMPIONS"), 0)
        ob = team_obj.setdefault(tid, {"towers": 0, "inhibs": 0, "dragons": 0, "barons": 0, "heralds": 0, "hordes": 0})
        ob["towers"] += _safe_int(rp.get("TURRETS_KILLED"), 0)
        ob["inhibs"] += _safe_int(rp.get("BARRACKS_KILLED"), 0)
        ob["dragons"] += _safe_int(rp.get("DRAGON_KILLS"), 0) + _safe_int(rp.get("ELDER_DRAGON_KILLS"), 0)
        ob["barons"] += _safe_int(rp.get("BARON_KILLS"), 0)
        ob["heralds"] += _safe_int(rp.get("RIFT_HERALD_KILLS"), 0)
        ob["hordes"] += _safe_int(rp.get("HORDE_KILLS"), 0)

    pref_names_low = {s.strip().lower() for s in (preferred_names or set()) if s and s.strip()}
    pref_names_base = {s.split("#")[0].strip() for s in pref_names_low if s}
    pref_puuids_low = {s.strip().lower() for s in (preferred_puuids or set()) if s and s.strip()}

    parsed_players: list[tuple[int, dict[str, Any]]] = []
    me_idx = -1

    for idx_p, rp in enumerate(players_raw):
        tid = _safe_int(rp.get("TEAM"), 100)
        name, tag, puuid = _rofl_player_identity(rp)
        display_name = name or f"玩家{idx_p + 1}"
        skin = str(rp.get("SKIN") or "").strip()
        champ = resolve_champion_name(dd, skin_id=skin)

        kills = _safe_int(rp.get("CHAMPIONS_KILLED"), 0)
        deaths = _safe_int(rp.get("NUM_DEATHS"), 0)
        assists = _safe_int(rp.get("ASSISTS"), 0)
        cs = _safe_int(rp.get("MINIONS_KILLED"), 0) + _safe_int(rp.get("NEUTRAL_MINIONS_KILLED"), 0)
        gold = _safe_int(rp.get("GOLD_EARNED"), 0)
        dmg = _safe_int(rp.get("TOTAL_DAMAGE_DEALT_TO_CHAMPIONS"), 0)
        taken = _safe_int(rp.get("TOTAL_DAMAGE_TAKEN"), 0)
        mitigated = _safe_int(rp.get("TOTAL_DAMAGE_SELF_MITIGATED"), 0)
        dmg_obj = _safe_int(rp.get("TOTAL_DAMAGE_DEALT_TO_OBJECTIVES"), 0)
        dmg_tur = _safe_int(rp.get("TOTAL_DAMAGE_DEALT_TO_TURRETS"), 0)
        cc_time = _safe_int(rp.get("TIME_CCING_OTHERS"), 0)
        v_score = round(_safe_float(rp.get("VISION_SCORE"), 0.0), 1)
        w_placed = _safe_int(rp.get("WARD_PLACED"), 0)
        w_killed = _safe_int(rp.get("WARD_KILLED"), 0)
        ctrl_wards = _safe_int(rp.get("VISION_WARDS_BOUGHT_IN_GAME"), 0)
        dead_sec = _safe_int(rp.get("TOTAL_TIME_SPENT_DEAD"), 0)
        longest_live = _safe_int(rp.get("LONGEST_TIME_SPENT_LIVING"), 0)
        plates = _safe_int(rp.get("Missions_TurretPlatesDestroyed"), 0)
        cs_10 = _safe_int(rp.get("Missions_CreepScoreBy10Minutes"), 0)

        tk = max(1, team_kills.get(tid, 1))
        td = max(1, team_dmg.get(tid, 1))
        kp = min(100, round((kills + assists) * 100.0 / tk))
        dmg_share = min(100, round(dmg * 100.0 / td))

        items: list[str] = []
        for idx_i in range(7):
            iid = _safe_int(rp.get(f"ITEM{idx_i}"), 0)
            if iid > 0:
                items.append(it_map.get(str(iid)) or f"装备#{iid}")

        spells: list[str] = []
        for sk in ("SUMMONER_SPELL_1", "SUMMONER_SPELL_2"):
            sid = _safe_int(rp.get(sk), 0)
            if sid > 0:
                spells.append(sp_map.get(str(sid)) or str(sid))

        runes = resolve_runes(
            dd,
            primary_style=rp.get("PERK_PRIMARY_STYLE"),
            sub_style=rp.get("PERK_SUB_STYLE"),
            perk_ids=[rp.get(f"PERK{i}") for i in range(6)],
            stat_ids=[rp.get(f"STAT_PERK_{i}") for i in range(3)],
        )

        multi = ""
        if _safe_int(rp.get("PENTA_KILLS"), 0) > 0:
            multi = "五杀"
        elif _safe_int(rp.get("QUADRA_KILLS"), 0) > 0:
            multi = "四杀"
        elif _safe_int(rp.get("TRIPLE_KILLS"), 0) > 0:
            multi = "三杀"
        elif _safe_int(rp.get("DOUBLE_KILLS"), 0) > 0:
            multi = "双杀"

        pos = _norm_pos(
            str(rp.get("INDIVIDUAL_POSITION") or rp.get("TEAM_POSITION") or rp.get("PLAYER_POSITION") or ""),
            str(rp.get("PLAYER_ROLE") or ""),
        )
        win_bool = str(rp.get("WIN") or "").strip().lower() in ("win", "true", "1")

        pdata: dict[str, Any] = {
            "name": display_name,
            "champion": champ,
            "champion_full": champ,
            "skin": skin,
            "team": "ORDER" if tid == 100 else "CHAOS",
            "position": pos,
            "level": _safe_int(rp.get("LEVEL"), 0),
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
            "win": win_bool,
        }
        if tag:
            pdata["tag_line"] = tag
        if puuid:
            pdata["puuid"] = puuid
        if runes:
            pdata["runes"] = runes
        if ctrl_wards > 0:
            pdata["control_wards"] = ctrl_wards
        if dmg_obj > 0:
            pdata["damage_to_objectives"] = dmg_obj
        if dmg_tur > 0:
            pdata["damage_to_turrets"] = dmg_tur
        if mitigated > 0:
            pdata["damage_mitigated"] = mitigated
        if cc_time > 0:
            pdata["cc_time"] = cc_time
        if dead_sec > 0:
            pdata["time_spent_dead"] = dead_sec
        if longest_live > 0:
            pdata["longest_living"] = longest_live
        if plates > 0:
            pdata["turret_plates"] = plates
        if cs_10 > 0:
            pdata["cs_at_10"] = cs_10

        parsed_players.append((tid, pdata))

        if me_idx < 0:
            full_id_low = f"{display_name}#{tag}".lower() if tag else display_name.lower()
            legacy_low = str(rp.get("NAME") or "").strip().lower()
            if (
                (puuid and puuid in pref_puuids_low)
                or (display_name.lower() in pref_names_base)
                or (full_id_low in pref_names_low)
                or (legacy_low and legacy_low in pref_names_base)
            ):
                me_idx = idx_p

    me_inferred = me_idx >= 0
    if me_idx < 0:
        me_idx = 0

    me_tid, me_dict = parsed_players[me_idx]
    my_team = [pd for tid, pd in parsed_players if tid == me_tid]
    enemy_team = [pd for tid, pd in parsed_players if tid != me_tid]
    enemy_tid = next((tid for tid, _ in parsed_players if tid != me_tid), 200 if me_tid == 100 else 100)

    early_surr = any(_safe_int(rp.get("GAME_ENDED_IN_EARLY_SURRENDER"), 0) > 0 for rp in players_raw)
    if dur_sec < 240 or early_surr:
        result = "Remake"
    else:
        result = "Win" if me_dict.get("win") else "Lose"

    my_ob = team_obj.get(me_tid) or {}
    en_ob = team_obj.get(enemy_tid) or {}
    team_objectives = {
        "my_kills": team_kills.get(me_tid, 0),
        "my_towers": my_ob.get("towers", 0),
        "my_inhibs": my_ob.get("inhibs", 0),
        "my_dragons": my_ob.get("dragons", 0),
        "my_barons": my_ob.get("barons", 0),
        "my_heralds": my_ob.get("heralds", 0),
        "enemy_kills": team_kills.get(enemy_tid, 0),
        "enemy_towers": en_ob.get("towers", 0),
        "enemy_inhibs": en_ob.get("inhibs", 0),
        "enemy_dragons": en_ob.get("dragons", 0),
        "enemy_barons": en_ob.get("barons", 0),
        "enemy_heralds": en_ob.get("heralds", 0),
    }

    lane_opponent = build_lane_opponent(me_dict, enemy_team)
    out: dict[str, Any] = {
        "match_id": match_id,
        "game_id": game_id,
        "region": region,
        "source": "rofl",
        "rofl_version": int(raw.get("rofl_version") or 1),
        "rofl_path": str(raw["file_path"]),
        "map_id": map_id,
        "started_at": dt_start.strftime("%Y-%m-%d %H:%M:%S"),
        "ended_at": dt_end.strftime("%Y-%m-%d %H:%M:%S"),
        "game_mode": game_mode,
        "duration_sec": dur_sec,
        "result": result,
        "me": me_dict,
        "me_inferred": me_inferred,
        "my_team": my_team,
        "enemy_team": enemy_team,
        "team_objectives": team_objectives,
        "events": [],
    }
    if raw.get("game_version"):
        out["game_version"] = str(raw["game_version"])
    if lane_opponent:
        out["lane_opponent"] = lane_opponent
    return out


def discover_rofl_dirs(extra_dir: str = "") -> list[Path]:
    """Locate local League of Legends Replays directories across Documents / OneDrive / Registry."""
    candidates: list[Path] = []
    if extra_dir:
        candidates.append(Path(extra_dir))

    home = Path.home()
    candidates.extend(
        [
            home / "Documents" / "League of Legends" / "Replays",
            home / "OneDrive" / "Documents" / "League of Legends" / "Replays",
            home / "OneDrive" / "文档" / "League of Legends" / "Replays",
        ]
    )

    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            ) as k:
                val, _ = winreg.QueryValueEx(k, "Personal")
                if val:
                    expanded = os.path.expandvars(str(val))
                    candidates.insert(0, Path(expanded) / "League of Legends" / "Replays")
        except Exception:
            pass

    seen: set[str] = set()
    out: list[Path] = []
    for p in candidates:
        try:
            rp = p.resolve()
        except Exception:
            rp = p
        key = str(rp).lower()
        if key not in seen and rp.is_dir():
            seen.add(key)
            out.append(rp)
    return out


def scan_local_rofl_summary(extra_dir: str = "", limit: int = 30) -> dict[str, Any]:
    """Fast directory listing of local .rofl replay files (no binary reads)."""
    dirs = discover_rofl_dirs(extra_dir=extra_dir)
    files: list[Path] = []
    seen_files: set[str] = set()
    for d in dirs:
        try:
            for fp in d.glob("*.rofl"):
                if fp.is_file():
                    key = str(fp.resolve()).lower()
                    if key not in seen_files:
                        seen_files.add(key)
                        files.append(fp)
        except Exception:
            continue
    def _safe_stat_info(p: Path) -> tuple[float, int] | None:
        try:
            st = p.stat()
            return float(st.st_mtime), int(st.st_size)
        except OSError:
            return None

    file_rows: list[tuple[Path, float, int]] = []
    for fp in files:
        info = _safe_stat_info(fp)
        if info is not None:
            file_rows.append((fp, info[0], info[1]))
    file_rows.sort(key=lambda row: row[1], reverse=True)
    return {
        "dirs": [str(d) for d in dirs],
        "default_dir": str(dirs[0]) if dirs else "",
        "total_count": len(file_rows),
        "files": [
            {
                "path": str(fp.resolve()),
                "name": fp.name,
                "size": sz,
                "mtime": datetime.fromtimestamp(mt).strftime("%Y-%m-%d %H:%M"),
            }
            for fp, mt, sz in file_rows[: max(1, min(100, int(limit or 30)))]
        ],
    }


def _collect_preferred_summoner_hints(
    game_id: int,
    summoner_hint: str = "",
) -> tuple[set[str], set[str]]:
    """Gather known player names & PUUIDs from explicit hint, saved settings, and existing sessions."""
    from app import db

    names: set[str] = set()
    puuids: set[str] = set()
    if summoner_hint and summoner_hint.strip():
        names.add(summoner_hint.strip())

    try:
        settings = db.get_all_settings()
        if settings.get("lol_preferred_summoner"):
            names.add(str(settings["lol_preferred_summoner"]).strip())
        if settings.get("lol_preferred_puuid"):
            puuids.add(str(settings["lol_preferred_puuid"]).strip().lower())
    except Exception:
        pass

    try:
        for s in db.list_sessions(game_id=game_id, limit=120):
            for m in (s.get("matches") or []):
                if m.get("source") in ("lcu", "lcu+rofl", "live") or m.get("me_inferred"):
                    me = m.get("me") or {}
                    if me.get("name"):
                        names.add(str(me["name"]).strip())
                    if me.get("puuid"):
                        puuids.add(str(me["puuid"]).strip().lower())
    except Exception:
        pass

    return names, puuids


def _infer_consensus_player(raw_list: list[dict[str, Any]]) -> tuple[set[str], set[str]]:
    """When importing >=2 .rofl files with no prior summoner hint, find the player appearing in the most games."""
    if len(raw_list) < 2:
        return set(), set()
    puuid_cnt: Counter[str] = Counter()
    name_cnt: Counter[str] = Counter()
    for raw in raw_list:
        seen_p: set[str] = set()
        seen_n: set[str] = set()
        for rp in raw.get("players_raw") or []:
            nm, _tag, puuid = _rofl_player_identity(rp)
            if puuid and puuid not in seen_p:
                seen_p.add(puuid)
                puuid_cnt[puuid] += 1
            if nm and nm.lower() not in seen_n:
                seen_n.add(nm.lower())
                name_cnt[nm.lower()] += 1

    if puuid_cnt:
        top_p, cnt_p = puuid_cnt.most_common(1)[0]
        if cnt_p >= 2:
            return set(), {top_p}
    if name_cnt:
        top_n, cnt_n = name_cnt.most_common(1)[0]
        if cnt_n >= 2:
            return {top_n}, set()
    return set(), set()


def import_rofl_files_to_game(
    game_id: int,
    file_paths: list[str] | None = None,
    scan_default: bool = False,
    limit: int = 20,
    summoner_hint: str = "",
) -> dict[str, Any]:
    """Parse one or more local .rofl files and deduplicated-import/merge them into the LoL game's sessions."""
    from app import db

    game = db.get_game(game_id)
    if not game:
        raise ValueError("未找到该游戏档案")

    targets: list[Path] = []
    seen_paths: set[str] = set()

    def _is_safe_local_rofl_path(raw_str: str) -> bool:
        s = (raw_str or "").strip().strip('"')
        if not s:
            return False
        # Reject Windows UNC/SMB network paths (\\server\share, //server/share, \\?\UNC\...)
        if s.startswith("\\\\") or s.startswith("//"):
            return False
        if os.name == "nt":
            if len(s) < 3 or not s[0].isalpha() or s[1] != ":" or s[2] not in ("\\", "/"):
                return False
        return True

    def _safe_mtime(p: Path) -> float:
        try:
            return float(p.stat().st_mtime)
        except OSError:
            return 0.0

    def _add_path(p: Path) -> None:
        try:
            resolved = p.resolve()
            if not _is_safe_local_rofl_path(str(resolved)):
                return
            if resolved.is_file() and resolved.suffix.lower() == ".rofl":
                key = str(resolved).lower()
                if key not in seen_paths:
                    seen_paths.add(key)
                    targets.append(resolved)
        except OSError:
            return

    for raw_p in (file_paths or []):
        cleaned = str(raw_p).strip().strip('"')
        if not _is_safe_local_rofl_path(cleaned):
            raise ValueError("仅支持本地磁盘上的 .rofl 文件或目录，不允许访问网络共享路径 (UNC)")
        p = Path(cleaned)
        try:
            is_dir = p.is_dir()
        except OSError:
            is_dir = False
        if is_dir:
            try:
                children = sorted(p.glob("*.rofl"), key=_safe_mtime, reverse=True)
            except OSError:
                children = []
            for child in children:
                _add_path(child)
        else:
            _add_path(p)

    if scan_default and not targets:
        summary = scan_local_rofl_summary(limit=max(1, min(50, int(limit or 20))))
        for item in summary.get("files") or []:
            _add_path(Path(item["path"]))

    if not targets:
        raise ValueError("未找到可导入的 .rofl 回放文件。请先在客户端下载回放，或手动选择 .rofl 文件。")

    targets = targets[: max(1, min(50, int(limit or 20)))]

    raw_items: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for fp in targets:
        try:
            raw_items.append(parse_rofl_raw(fp))
        except Exception as exc:
            errors.append({"file": fp.name, "error": str(exc)})

    if not raw_items:
        first_err = errors[0]["error"] if errors else "回放解析失败"
        raise ValueError(first_err)

    pref_names, pref_puuids = _collect_preferred_summoner_hints(game_id, summoner_hint=summoner_hint)
    if not pref_names and not pref_puuids:
        c_names, c_puuids = _infer_consensus_player(raw_items)
        pref_names |= c_names
        pref_puuids |= c_puuids

    dd = _load_ddragon_zh_maps()
    parsed_matches: list[dict[str, Any]] = []
    for raw in raw_items:
        try:
            parsed_matches.append(
                build_rofl_match(raw, preferred_names=pref_names, preferred_puuids=pref_puuids, dd=dd)
            )
        except Exception as exc:
            errors.append({"file": str(raw.get("file_name") or "unknown.rofl"), "error": str(exc)})
    if not parsed_matches:
        first_err = errors[0]["error"] if errors else "回放战绩构建失败"
        raise ValueError(first_err)

    existing_sessions = db.list_sessions(game_id=game_id, limit=400)
    known_match_ids: dict[str, tuple[dict[str, Any], int]] = {}
    known_by_gid: dict[int, tuple[dict[str, Any], int]] = {}
    known_rofl_paths: set[str] = set()
    for s in existing_sessions:
        for idx_m, m in enumerate(s.get("matches") or []):
            mid = str(m.get("match_id") or "")
            if mid:
                known_match_ids[mid] = (s, idx_m)
            gid_int = int(m.get("game_id") or 0)
            if gid_int > 0:
                known_by_gid[gid_int] = (s, idx_m)
            rp = str(m.get("rofl_path") or "").strip().lower()
            if rp:
                known_rofl_paths.add(rp)

    imported = 0
    updated = 0
    skipped = 0
    synced_rows: list[dict[str, Any]] = []

    for m in parsed_matches:
        mid = str(m.get("match_id") or "")
        gid_int = int(m.get("game_id") or 0)
        rpath_low = str(m.get("rofl_path") or "").strip().lower()

        if rpath_low and rpath_low in known_rofl_paths:
            skipped += 1
            continue

        if mid and mid in known_match_ids:
            skipped += 1
            continue

        # If same game_id already exists from LCU, enrich existing match with ROFL linkage & extra stats
        if gid_int > 0 and gid_int in known_by_gid:
            ex_sess, ex_idx = known_by_gid[gid_int]
            cur_list = list(ex_sess.get("matches") or [])
            if 0 <= ex_idx < len(cur_list):
                ex_m = dict(cur_list[ex_idx])
                ex_m["rofl_path"] = m["rofl_path"]
                if ex_m.get("source") == "lcu":
                    ex_m["source"] = "lcu+rofl"
                if m.get("game_version") and not ex_m.get("game_version"):
                    ex_m["game_version"] = m["game_version"]
                ex_me = dict(ex_m.get("me") or {})
                new_me = m.get("me") or {}
                for k in ("time_spent_dead", "longest_living", "turret_plates", "control_wards", "damage_to_objectives", "damage_to_turrets", "cc_time", "runes"):
                    if new_me.get(k) and not ex_me.get(k):
                        ex_me[k] = new_me[k]
                ex_m["me"] = ex_me
                cur_list[ex_idx] = ex_m
                db.update_session(ex_sess["id"], {"match_data": cur_list})
                ex_sess["matches"] = cur_list
                if rpath_low:
                    known_rofl_paths.add(rpath_low)
                updated += 1
                synced_rows.append({"session_id": ex_sess["id"], "match": ex_m, "action": "enriched"})
                continue

        # Try attaching to an overlapping screenshot/auto session (±20 min)
        m_start = _parse_ts(str(m.get("started_at") or ""))
        m_end = _parse_ts(str(m.get("ended_at") or ""))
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
            from app.lol_live import _find_overlapping_live_index

            cur_list = list(attached_sess.get("matches") or [])
            live_idx = _find_overlapping_live_index(cur_list, m)
            if live_idx >= 0:
                cur_list[live_idx] = m
            else:
                cur_list.append(m)
            db.update_session(attached_sess["id"], {"match_data": cur_list})
            attached_sess["matches"] = cur_list
            for idx_i, item_m in enumerate(cur_list):
                im_mid = str(item_m.get("match_id") or "")
                if im_mid:
                    known_match_ids[im_mid] = (attached_sess, idx_i)
                im_gid = int(item_m.get("game_id") or 0)
                if im_gid > 0:
                    known_by_gid[im_gid] = (attached_sess, idx_i)
            if rpath_low:
                known_rofl_paths.add(rpath_low)
            updated += 1
            synced_rows.append({"session_id": attached_sess["id"], "match": m, "action": "updated"})
        else:
            sess = db.create_session(
                game_id=game_id,
                started_at=str(m.get("started_at") or ""),
                ended_at=str(m.get("ended_at") or ""),
                duration_seconds=int(m.get("duration_sec") or 0),
                source="rofl_match",
                user_note="",
            )
            db.update_session(sess["id"], {"match_data": [m]})
            sess["matches"] = [m]
            existing_sessions.append(sess)
            if mid:
                known_match_ids[mid] = (sess, 0)
            if gid_int > 0:
                known_by_gid[gid_int] = (sess, 0)
            if rpath_low:
                known_rofl_paths.add(rpath_low)
            imported += 1
            synced_rows.append({"session_id": sess["id"], "match": m, "action": "imported"})

    return {
        "ok": True,
        "parsed": len(parsed_matches),
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "errors": errors[:10],
        "synced": synced_rows,
    }


def _reorient_match_for_player(match: dict[str, Any], target_name: str = "", target_puuid: str = "") -> dict[str, Any] | None:
    """Re-orient me / my_team / enemy_team / result / lane_opponent / team_objectives to a chosen player."""
    all_players = list(match.get("my_team") or []) + list(match.get("enemy_team") or [])
    if not all_players:
        return None
    t_name_low = target_name.strip().lower()
    t_puuid_low = target_puuid.strip().lower()
    chosen = None
    for p in all_players:
        p_puuid = str(p.get("puuid") or "").strip().lower()
        p_name = str(p.get("name") or "").strip().lower()
        if (t_puuid_low and p_puuid == t_puuid_low) or (t_name_low and p_name == t_name_low):
            chosen = p
            break
    if not chosen:
        return None

    old_me = match.get("me") or {}
    old_team = str(old_me.get("team") or "")
    new_team = str(chosen.get("team") or "")
    switched_side = bool(old_team and new_team and old_team != new_team)
    old_puuid = str(old_me.get("puuid") or "").strip().lower()
    new_puuid = str(chosen.get("puuid") or "").strip().lower()
    if old_puuid and new_puuid:
        switched_player = old_puuid != new_puuid
    else:
        switched_player = (str(old_me.get("name") or "").strip().lower() != str(chosen.get("name") or "").strip().lower())

    updated = dict(match)
    updated["me"] = chosen
    updated["me_inferred"] = True
    updated["my_team"] = [p for p in all_players if str(p.get("team") or "") == new_team]
    updated["enemy_team"] = [p for p in all_players if str(p.get("team") or "") != new_team]
    cur_res = str(updated.get("result") or "")
    if cur_res != "Remake":
        if "win" in chosen:
            updated["result"] = "Win" if chosen.get("win") else "Lose"
        elif switched_side and cur_res in ("Win", "Lose"):
            updated["result"] = "Lose" if cur_res == "Win" else "Win"

    updated["lane_opponent"] = build_lane_opponent(chosen, updated["enemy_team"])
    if not updated["lane_opponent"]:
        updated.pop("lane_opponent", None)

    objs = dict(updated.get("team_objectives") or {})
    if switched_side and objs:
        swapped: dict[str, int] = {}
        for k, v in objs.items():
            if k.startswith("my_"):
                swapped["enemy_" + k[3:]] = v
            elif k.startswith("enemy_"):
                swapped["my_" + k[6:]] = v
            else:
                swapped[k] = v
        updated["team_objectives"] = swapped

    # If perspective switched to another player on an LCU match, player-specific timeline fields no longer match
    if switched_player and updated.get("source") in ("lcu", "lcu+rofl"):
        for k in ("timeline_curve", "build_order", "skill_order", "combat_positions", "events"):
            updated.pop(k, None)

    return updated


def switch_match_perspective(
    session_id: int,
    match_id: str,
    player_name: str = "",
    player_puuid: str = "",
    save_default: bool = True,
    match_index: int | None = None,
) -> dict[str, Any]:
    """Switch the 'me' perspective of a stored match (especially .rofl) and optionally propagate default."""
    from app import db

    sess = db.get_session(session_id)
    if not sess:
        raise ValueError("未找到该游玩记录")

    matches = list(sess.get("matches") or [])
    target_idx = -1
    if match_id:
        for i, m in enumerate(matches):
            if str(m.get("match_id") or "") == str(match_id):
                target_idx = i
                break
    if target_idx < 0 and match_index is not None and 0 <= int(match_index) < len(matches):
        target_idx = int(match_index)
    if target_idx < 0 and not match_id and matches:
        target_idx = 0
    if target_idx < 0:
        raise ValueError("未找到对应的对局记录")

    reoriented = _reorient_match_for_player(matches[target_idx], target_name=player_name, target_puuid=player_puuid)
    if not reoriented:
        raise ValueError("在该局 10 名玩家中未找到目标召唤师")

    matches[target_idx] = reoriented
    db.update_session(session_id, {"match_data": matches})

    chosen_me = reoriented.get("me") or {}
    also_updated = 0
    if save_default:
        pref_patch: dict[str, Any] = {}
        if chosen_me.get("name"):
            pref_patch["lol_preferred_summoner"] = str(chosen_me["name"])
        if chosen_me.get("puuid"):
            pref_patch["lol_preferred_puuid"] = str(chosen_me["puuid"]).lower()
        if pref_patch:
            try:
                db.update_settings(pref_patch)
            except Exception:
                pass
        # Also auto-orient other unconfirmed .rofl sessions of the same game
        for other_s in db.list_sessions(game_id=sess["game_id"], limit=250):
            if other_s["id"] == session_id:
                continue
            o_matches = list(other_s.get("matches") or [])
            changed = False
            for idx_o, om in enumerate(o_matches):
                if om.get("source") == "rofl" and not om.get("me_inferred"):
                    fixed = _reorient_match_for_player(
                        om,
                        target_name=str(chosen_me.get("name") or ""),
                        target_puuid=str(chosen_me.get("puuid") or ""),
                    )
                    if fixed:
                        o_matches[idx_o] = fixed
                        changed = True
            if changed:
                db.update_session(other_s["id"], {"match_data": o_matches})
                also_updated += 1

    return {
        "ok": True,
        "session_id": session_id,
        "match": reoriented,
        "summoner_name": str(chosen_me.get("name") or ""),
        "also_updated": also_updated,
    }
