"""Music search, full-length free MIDI score discovery, and safe audio/MIDI proxy
for Secret Arcade Rhythm Game.

Zero copyrighted full-length audio piracy:
1. Audio preview search: Apple iTunes Search API (multi-region) + Deezer Public API (30s previews).
2. Full-length free MIDI score search: VGMusic (Game OST full MIDIs) + FreeMidi (Pop/Rock/Anime MIDIs).
"""
from __future__ import annotations

import html as _html_lib
import ipaddress
import json
import os
import re
import secrets
import socket
import threading
import time
import urllib.parse
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

import httpx

from app import config, db

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

_ALLOWED_AUDIO_HOST_SUFFIXES = (
    ".itunes.apple.com",
    ".mzstatic.com",
    ".dzcdn.net",
    ".deezer.com",
)

_ALLOWED_AUDIO_MIMES = frozenset(
    {
        "audio/mpeg",
        "audio/mp4",
        "audio/aac",
        "audio/ogg",
        "audio/wav",
        "audio/flac",
        "audio/webm",
    }
)

_AUDIO_MIME_ALIASES = {
    "audio/x-m4p": "audio/mp4",
    "audio/x-m4a": "audio/mp4",
    "audio/m4a": "audio/mp4",
    "audio/mp3": "audio/mpeg",
    "audio/x-mpeg": "audio/mpeg",
    "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav",
}

_ALLOWED_MIDI_HOSTS = (
    "www.vgmusic.com",
    "vgmusic.com",
    "freemidi.org",
    "www.freemidi.org",
)

_ALLOWED_FREEMIDI_HOSTS = (
    "freemidi.org",
    "www.freemidi.org",
)

_VGMUSIC_CACHE_PATH = config.DATA_DIR / "vgmusic_midi_index.json"
_VGMUSIC_PAGES = (
    ("SNES", "https://www.vgmusic.com/music/console/nintendo/snes/"),
    ("N64", "https://www.vgmusic.com/music/console/nintendo/n64/"),
    ("GBA", "https://www.vgmusic.com/music/console/nintendo/gba/"),
    ("PS1", "https://www.vgmusic.com/music/console/sony/ps1/"),
    ("PS2", "https://www.vgmusic.com/music/console/sony/ps2/"),
    ("NES", "https://www.vgmusic.com/music/console/nintendo/nes/"),
    ("PC", "https://www.vgmusic.com/music/computer/ibm/windows/"),
)


def _normalize_proxy_url(raw: Any) -> str | None:
    p = str(raw or "").strip()
    if not p:
        return None
    if "://" not in p:
        p = f"http://{p}"
    return p


def _client(timeout: float = 10.0, follow_redirects: bool = True) -> httpx.Client:
    proxy = _normalize_proxy_url(db.get_all_settings().get("ai_proxy"))
    kw: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": follow_redirects,
        "headers": {"User-Agent": _UA},
    }
    if proxy:
        kw["proxy"] = proxy
    return httpx.Client(**kw)


_TUN_FAKE_IP_NET = ipaddress.IPv4Network("198.18.0.0/15")


def _is_public_ip(ip_str: str, *, allow_tun_fake_ip: bool = False) -> bool:
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if allow_tun_fake_ip and isinstance(addr, ipaddress.IPv4Address) and addr in _TUN_FAKE_IP_NET:
        return True
    return not (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    )


def _is_public_host(host: str, *, allow_dns_fail_with_proxy: bool = False) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    if not h or h == "localhost" or h.endswith(".localhost") or h.endswith(".local"):
        return False
    try:
        ipaddress.ip_address(h)
        # Never allow raw IP literals in Fake-IP or private ranges
        return _is_public_ip(h, allow_tun_fake_ip=False)
    except ValueError:
        pass
    # When an explicit HTTP proxy is configured, the proxy resolves DNS remotely; domain allowlist still applies.
    if allow_dns_fail_with_proxy:
        return True
    try:
        infos = socket.getaddrinfo(h, None, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    if not infos:
        return False
    for info in infos:
        sockaddr = info[4]
        ip_s = str(sockaddr[0]) if sockaddr else ""
        # Allow RFC 2544 198.18.0.0/15 TUN Fake-IPs (Clash/Mihomo/sing-box) for whitelisted domain names
        if not ip_s or not _is_public_ip(ip_s, allow_tun_fake_ip=True):
            return False
    return True


def _is_allowed_audio_host(host: str) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    return bool(h) and any(h.endswith(suf) for suf in _ALLOWED_AUDIO_HOST_SUFFIXES)


def _is_allowed_midi_host(host: str) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    return h in _ALLOWED_MIDI_HOSTS


def _is_allowed_freemidi_host(host: str) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    return h in _ALLOWED_FREEMIDI_HOSTS


@contextmanager
def _stream_get_validated(
    cli: httpx.Client,
    url: str,
    host_validator: Callable[[str], bool],
    headers: dict[str, str] | None = None,
    max_hops: int = 5,
) -> Iterator[httpx.Response]:
    """Perform a streamed GET with manual redirect validation to prevent open-redirect SSRF."""
    has_proxy = bool(_normalize_proxy_url(db.get_all_settings().get("ai_proxy")))
    cur_url = (url or "").strip()
    cur_headers = dict(headers or {})
    for hop in range(max_hops + 1):
        parsed = urllib.parse.urlparse(cur_url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in ("http", "https") or not host_validator(host):
            raise ValueError("目标域名不在允许的白名单中")
        if not _is_public_host(host, allow_dns_fail_with_proxy=has_proxy):
            raise ValueError("拒绝访问非公网目标地址")
        with cli.stream("GET", cur_url, headers=cur_headers) as r:
            if r.status_code in (301, 302, 303, 307, 308):
                loc = (r.headers.get("location") or "").strip()
                if not loc or hop >= max_hops:
                    raise RuntimeError("重定向次数过多或地址无效")
                next_url = urllib.parse.urljoin(cur_url, loc)
                next_host = (urllib.parse.urlparse(next_url).hostname or "").lower()
                if next_host != host:
                    cur_headers.pop("Referer", None)
                cur_url = next_url
                continue
            r.raise_for_status()
            yield r
            return
    raise RuntimeError("重定向次数过多")


def _read_stream_capped(resp: httpx.Response, max_bytes: int, err_msg: str) -> bytes:
    """Read an httpx streamed response body with a strict memory cap."""
    cl = resp.headers.get("content-length")
    if cl and cl.isdigit() and int(cl) > max_bytes:
        raise RuntimeError(err_msg)
    buf = bytearray()
    for chunk in resp.iter_bytes(chunk_size=65536):
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise RuntimeError(err_msg)
    return bytes(buf)


def _norm_key(title: str, artist: str) -> str:
    s = f"{title} {artist}".lower()
    s = re.sub(r"[\s\-—–_()（）\[\]【】'\".,!?:：·/]+", "", s)
    return s


# ==============================================================================
# 1. Audio Preview Search (Apple iTunes + Deezer)
# ==============================================================================
def _search_itunes_region(query: str, country: str, limit: int = 8) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        with _client(timeout=8.5) as cli:
            r = cli.get(
                "https://itunes.apple.com/search",
                params={
                    "term": query,
                    "media": "music",
                    "entity": "song",
                    "limit": limit,
                    "country": country,
                },
            )
            if r.status_code != 200:
                return out
            for it in (r.json() or {}).get("results") or []:
                pu = str(it.get("previewUrl") or "").strip()
                title = str(it.get("trackName") or "").strip()
                artist = str(it.get("artistName") or "").strip()
                if not pu or not title:
                    continue
                art = str(it.get("artworkUrl100") or it.get("artworkUrl60") or "").strip()
                if art:
                    art = art.replace("100x100bb", "300x300bb").replace("60x60bb", "300x300bb")
                out.append(
                    {
                        "id": f"itunes_{it.get('trackId') or abs(hash(pu))}",
                        "title": title,
                        "artist": artist,
                        "album": str(it.get("collectionName") or "").strip(),
                        "cover": art,
                        "preview_url": pu,
                        "duration_sec": 30,
                        "full_duration_sec": int((it.get("trackTimeMillis") or 0) / 1000),
                        "source": f"Apple Music ({country})",
                    }
                )
    except Exception:
        pass
    return out


def _search_deezer(query: str, limit: int = 6) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        with _client(timeout=8.5) as cli:
            r = cli.get("https://api.deezer.com/search", params={"q": query, "limit": limit})
            if r.status_code != 200:
                return out
            for it in (r.json() or {}).get("data") or []:
                pu = str(it.get("preview") or "").strip()
                title = str(it.get("title") or "").strip()
                artist = str((it.get("artist") or {}).get("name") or "").strip()
                if not pu or not title:
                    continue
                alb = it.get("album") or {}
                art = str(alb.get("cover_medium") or alb.get("cover") or "").strip()
                out.append(
                    {
                        "id": f"deezer_{it.get('id') or abs(hash(pu))}",
                        "title": title,
                        "artist": artist,
                        "album": str(alb.get("title") or "").strip(),
                        "cover": art,
                        "preview_url": pu,
                        "duration_sec": 30,
                        "full_duration_sec": int(it.get("duration") or 0),
                        "source": "Deezer",
                    }
                )
    except Exception:
        pass
    return out


def search_songs(query: str, limit: int = 12) -> list[dict[str, Any]]:
    """Concurrently search C-Pop, J-Pop, Anime OP, Western Pop & Game OST tracks with playable audio previews."""
    q = (query or "").strip()
    if not q:
        return []
    has_kana = bool(re.search(r"[\u3040-\u30ff]", q))
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", q))

    if has_kana:
        regions = ["JP", "TW", "US"]
    elif has_cjk:
        regions = ["TW", "JP", "HK", "US"]
    else:
        regions = ["US", "JP", "TW"]

    jobs: list[tuple[str, str]] = [("itunes", cc) for cc in regions[:3]] + [("deezer", "")]
    raw_lists: list[list[dict[str, Any]]] = []
    with ThreadPoolExecutor(max_workers=len(jobs), thread_name_prefix="gc-music") as ex:
        futs = [
            ex.submit(_search_itunes_region, q, cc, 8) if kind == "itunes" else ex.submit(_search_deezer, q, 6)
            for kind, cc in jobs
        ]
        for f in futs:
            try:
                raw_lists.append(f.result() or [])
            except Exception:
                raw_lists.append([])

    deduped: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    seen_urls: set[str] = set()
    for lst in raw_lists:
        for item in lst:
            u = item["preview_url"]
            k = _norm_key(item["title"], item["artist"])
            if u in seen_urls or (k and k in seen_keys):
                continue
            seen_urls.add(u)
            if k:
                seen_keys.add(k)
            deduped.append(item)
            if len(deduped) >= limit:
                return deduped
    return deduped


def fetch_audio_preview_bytes(url: str) -> tuple[bytes, str]:
    """Safely download audio preview bytes from whitelisted Apple/Deezer CDN hosts."""
    raw_url = (url or "").strip()
    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in ("http", "https") or not _is_allowed_audio_host(host):
        raise ValueError("不支持的音频源域名")
    with _client(timeout=20.0, follow_redirects=False) as cli:
        with _stream_get_validated(cli, raw_url, _is_allowed_audio_host) as r:
            raw_ct = (r.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
            ct = _AUDIO_MIME_ALIASES.get(raw_ct, raw_ct)
            if ct not in _ALLOWED_AUDIO_MIMES:
                raise ValueError(f"不支持的音频内容类型: {raw_ct or 'unknown'}")
            data = _read_stream_capped(r, 15 * 1024 * 1024, "音频文件大小异常")
            if len(data) < 4096:
                raise RuntimeError("音频文件大小异常")
            return data, ct


# ==============================================================================
# 2. Free Full-Length MIDI Score Search (VGMusic Game OSTs + FreeMidi Pop/Rock)
# ==============================================================================
_VGMUSIC_LOCK = threading.Lock()
_VGMUSIC_MEM: list[dict[str, str]] | None = None
_VGMUSIC_MEM_TS: float = 0.0
_VGMUSIC_FAIL_TS: float = 0.0
_VGMUSIC_FAIL_COOLDOWN_SEC: float = 60.0


def _parse_vgmusic_page(platform_tag: str, base_url: str, html_text: str) -> list[dict[str, str]]:
    """Parse VGMusic table HTML into (game, track, platform, midi_url) entries."""
    entries: list[dict[str, str]] = []
    cur_game = platform_tag
    # VGMusic groups rows under <tr class="gameheader"><td class="header" ...>Game Name</td></tr>
    token_re = re.compile(
        r'<td[^>]*class=["\']?header["\']?[^>]*>(.*?)</td>|<a\s+href=["\']([^"\']+\.mid)["\'][^>]*>([^<]{1,140})</a>',
        re.I | re.S,
    )
    for m in token_re.finditer(html_text):
        if m.group(1) is not None:
            g = _html_lib.unescape(re.sub(r"<[^>]+>", "", m.group(1))).replace("\xa0", " ").strip()
            g = re.sub(r"\s+", " ", g)
            if g and len(g) < 120:
                cur_game = g
        elif m.group(2) and m.group(3):
            href = m.group(2).strip()
            track = _html_lib.unescape(re.sub(r"\s+", " ", m.group(3))).replace("\xa0", " ").strip()
            if not track or href.startswith("http"):
                continue
            entries.append(
                {
                    "title": track,
                    "artist": f"{cur_game} ({platform_tag})",
                    "url": urllib.parse.urljoin(base_url, href),
                    "source": f"VGMusic · {platform_tag}",
                }
            )
    return entries


def _load_vgmusic_index() -> list[dict[str, str]]:
    """Load & locally cache full-length Game OST MIDI catalog from VGMusic (7-day TTL)."""
    global _VGMUSIC_MEM, _VGMUSIC_MEM_TS, _VGMUSIC_FAIL_TS
    now_ts = time.time()
    if _VGMUSIC_MEM is not None and (now_ts - _VGMUSIC_MEM_TS) < 7 * 86400:
        return _VGMUSIC_MEM
    if _VGMUSIC_FAIL_TS > 0 and (now_ts - _VGMUSIC_FAIL_TS) < _VGMUSIC_FAIL_COOLDOWN_SEC:
        return []
    with _VGMUSIC_LOCK:
        now_ts = time.time()
        if _VGMUSIC_MEM is not None and (now_ts - _VGMUSIC_MEM_TS) < 7 * 86400:
            return _VGMUSIC_MEM
        if _VGMUSIC_FAIL_TS > 0 and (now_ts - _VGMUSIC_FAIL_TS) < _VGMUSIC_FAIL_COOLDOWN_SEC:
            return []
        if _VGMUSIC_CACHE_PATH.exists():
            try:
                cached = json.loads(_VGMUSIC_CACHE_PATH.read_text(encoding="utf-8"))
                cached_ts = float(cached.get("ts") or 0)
                if cached.get("v") == 2 and now_ts - cached_ts < 7 * 86400 and cached.get("items"):
                    _VGMUSIC_MEM = cached["items"]
                    _VGMUSIC_MEM_TS = cached_ts
                    _VGMUSIC_FAIL_TS = 0.0
                    return _VGMUSIC_MEM
            except Exception:
                pass

        def _fetch_one(pair: tuple[str, str]) -> list[dict[str, str]]:
            tag, url = pair
            try:
                with _client(timeout=12.0, follow_redirects=False) as cli:
                    with _stream_get_validated(cli, url, _is_allowed_midi_host) as r:
                        raw = _read_stream_capped(r, 8 * 1024 * 1024, "VGMusic 索引页面过大")
                        text = raw.decode("utf-8", errors="replace")
                        if len(text) > 5000:
                            return _parse_vgmusic_page(tag, url, text)
            except Exception:
                pass
            return []

        all_items: list[dict[str, str]] = []
        with ThreadPoolExecutor(max_workers=4, thread_name_prefix="gc-vgm") as ex:
            for res in ex.map(_fetch_one, _VGMUSIC_PAGES):
                all_items.extend(res)

        if all_items:
            _VGMUSIC_MEM = all_items
            _VGMUSIC_MEM_TS = time.time()
            _VGMUSIC_FAIL_TS = 0.0
            tmp_path: Path | None = None
            try:
                _VGMUSIC_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
                tmp_path = _VGMUSIC_CACHE_PATH.parent / f".{_VGMUSIC_CACHE_PATH.name}.{secrets.token_hex(4)}.tmp"
                tmp_path.write_text(
                    json.dumps({"v": 2, "ts": _VGMUSIC_MEM_TS, "items": all_items}, ensure_ascii=False),
                    encoding="utf-8",
                )
                os.replace(tmp_path, _VGMUSIC_CACHE_PATH)
                tmp_path = None
            except Exception:
                pass
            finally:
                if tmp_path is not None and tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except Exception:
                        pass
        else:
            _VGMUSIC_FAIL_TS = time.time()
        return all_items


def _extract_freemidi_downloads(html_text: str, seen: set[str], limit: int) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    for m in re.finditer(r'href=["\']?(/?download3-(\d+)-([^"\'\s>]+))', html_text, re.I):
        gid = m.group(2)
        if gid in seen:
            continue
        seen.add(gid)
        slug = urllib.parse.unquote(m.group(3)).replace("-", " ").strip()
        slug = re.sub(r"\s+", " ", slug).title()
        page_url = "https://freemidi.org/" + m.group(1).lstrip("/")
        items.append(
            {
                "title": slug or f"Track #{gid}",
                "artist": "FreeMidi 完整曲谱",
                "url": f"https://freemidi.org/getter-{gid}?ref={urllib.parse.quote(page_url, safe='')}",
                "source": "FreeMidi · 完整 MIDI",
            }
        )
        if len(items) >= limit:
            break
    return items


def _search_freemidi(query: str, limit: int = 8) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    try:
        with _client(timeout=9.0, follow_redirects=False) as cli:
            search_url = "https://freemidi.org/search?" + urllib.parse.urlencode({"q": query})
            with _stream_get_validated(cli, search_url, _is_allowed_freemidi_host) as r:
                search_html = _read_stream_capped(r, 2 * 1024 * 1024, "FreeMidi 页面过大").decode(
                    "utf-8", errors="replace"
                )
            out.extend(_extract_freemidi_downloads(search_html, seen, limit))
            # If user searched an artist name (e.g. "Coldplay", "Queen"), follow the matched artist page
            if len(out) < limit:
                artist_links = re.findall(r'href=["\']?(/?artist-\d+-[^"\'\s>]+)', search_html, re.I)
                visited: set[str] = set()
                for al in artist_links:
                    apath = "/" + al.lstrip("/")
                    if apath in visited:
                        continue
                    visited.add(apath)
                    try:
                        with _stream_get_validated(
                            cli, "https://freemidi.org" + apath, _is_allowed_freemidi_host
                        ) as ra:
                            artist_html = _read_stream_capped(
                                ra, 2 * 1024 * 1024, "FreeMidi 艺人页过大"
                            ).decode("utf-8", errors="replace")
                            out.extend(_extract_freemidi_downloads(artist_html, seen, limit - len(out)))
                    except Exception:
                        pass
                    if len(out) >= limit or len(visited) >= 2:
                        break
    except Exception:
        pass
    return out


# Helpful Chinese/Japanese game & anime aliases -> English VGMusic search keywords
_MIDI_QUERY_ALIASES: dict[str, list[str]] = {
    "塞尔达": ["zelda", "ocarina", "hyrule"],
    "最终幻想": ["final fantasy"],
    "女神异闻录": ["persona"],
    "恶魔城": ["castlevania"],
    "宝可梦": ["pokemon"],
    "口袋妖怪": ["pokemon"],
    "马里奥": ["mario"],
    "星之卡比": ["kirby"],
    "超时空之轮": ["chrono trigger"],
    "火焰纹章": ["fire emblem"],
    "勇者斗恶龙": ["dragon quest"],
    "王国之心": ["kingdom hearts"],
    "东方": ["touhou", "bad apple"],
    "洛克人": ["mega man", "megaman"],
    "索尼克": ["sonic"],
    "合金装备": ["metal gear"],
    "逆转裁判": ["phoenix wright", "ace attorney"],
    "传说之下": ["undertale"],
    "空洞骑士": ["hollow knight"],
    "寂静岭": ["silent hill"],
    "生化危机": ["resident evil"],
    "鬼泣": ["devil may cry"],
    "怪物猎人": ["monster hunter"],
    "初音": ["miku", "vocaloid", "senbonzakura"],
    "千本樱": ["senbonzakura"],
    "千本桜": ["senbonzakura"],
}


def search_midi_scores(query: str, limit: int = 16) -> list[dict[str, Any]]:
    """Search free full-length multi-track MIDI scores across VGMusic (Game OSTs) & FreeMidi (Pop/Rock)."""
    q = (query or "").strip()
    if not q:
        return []
    ql = q.lower()
    terms = [ql]
    for zh, alts in _MIDI_QUERY_ALIASES.items():
        if zh in ql:
            terms.extend(alts)

    fm_q = terms[1] if (len(terms) > 1 and not ql.isascii()) else q
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="gc-midi") as ex:
        fut_vgm = ex.submit(_load_vgmusic_index)
        fut_fm = ex.submit(_search_freemidi, fm_q, 6)
        try:
            vgm_items = fut_vgm.result() or []
        except Exception:
            vgm_items = []
        try:
            fm_items = fut_fm.result() or []
        except Exception:
            fm_items = []

    term_tokens: list[tuple[str, list[str]]] = [
        (t, toks)
        for t in terms
        if (toks := [tok for tok in re.split(r"\s+", t) if tok])
    ]
    scored: list[tuple[int, dict[str, str]]] = []
    for it in vgm_items:
        title_l = it["title"].lower()
        hay = f"{title_l} {it['artist'].lower()}"
        score = 0
        for t, tokens in term_tokens:
            if all(tok in hay for tok in tokens):
                score = max(score, 100 if t in title_l else 80)
            elif any(len(tok) >= 3 and tok in hay for tok in tokens):
                score = max(score, 40)
        if score > 0:
            scored.append((score, it))
    scored.sort(key=lambda x: (-x[0], len(x[1]["title"])))

    results: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for _, it in scored[: max(8, limit - 4)]:
        if it["url"] not in seen_urls:
            seen_urls.add(it["url"])
            results.append(it)

    # Also merge FreeMidi results (pop/rock/anime MIDIs)
    for it in fm_items:
        if it["url"] not in seen_urls:
            seen_urls.add(it["url"])
            results.append(it)

    return results[:limit]


def fetch_midi_bytes(url: str) -> bytes:
    """Safely download full-length MIDI file bytes from whitelisted VGMusic / FreeMidi hosts."""
    raw_url = (url or "").strip()
    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in ("http", "https") or not _is_allowed_midi_host(host):
        raise ValueError("不支持的 MIDI 曲谱域名")
    headers = {"User-Agent": _UA}
    # FreeMidi requires Referer pointing to its own whitelisted song page (validate to prevent SSRF!)
    qs = urllib.parse.parse_qs(parsed.query)
    if _is_allowed_freemidi_host(host) and qs.get("ref"):
        ref_url = qs["ref"][0].strip()
        ref_parsed = urllib.parse.urlparse(ref_url)
        ref_host = (ref_parsed.hostname or "").lower()
        raw_url = urllib.parse.urlunparse(parsed._replace(query=""))
        if ref_parsed.scheme in ("http", "https") and _is_allowed_freemidi_host(ref_host):
            headers["Referer"] = ref_url

    with _client(timeout=18.0, follow_redirects=False) as cli:
        if _is_allowed_freemidi_host(host) and headers.get("Referer"):
            # Prime session cookie cleanly on the whitelisted FreeMidi song page first (capped at 512 KB)
            try:
                with _stream_get_validated(cli, headers["Referer"], _is_allowed_freemidi_host) as pr:
                    _read_stream_capped(pr, 512 * 1024, "FreeMidi 预热页过大")
            except Exception:
                pass
        with _stream_get_validated(cli, raw_url, _is_allowed_midi_host, headers=headers) as r:
            data = _read_stream_capped(r, 4 * 1024 * 1024, "MIDI 文件过大")
            if len(data) < 32 or data[:4] != b"MThd":
                raise RuntimeError("返回的文件不是有效的标准 MIDI 曲谱")
            return data
