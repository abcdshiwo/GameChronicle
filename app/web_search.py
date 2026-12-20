"""Zero-Key Universal Real-Time Web Search Retriever for ALL AI Providers.

Provides fast, CAPTCHA-free live internet context for models/providers that lack
native server-side web search (DeepSeek, OpenAI standard Chat Completions, Kimi,
Doubao, SiliconFlow, Ollama, Custom OpenAI Relays) and acts as a seamless fallback
if a native search tool is rejected by a relay or older model.

Public sources queried concurrently (respecting `ai_proxy`, 5-min TTL cache):
1. Bing News RSS (`bing.com/news/search?format=rss`) — ~500ms, fresh CN + global news
2. Google News RSS (`news.google.com/rss/search`) — broad real-time headlines
3. Wikipedia OpenSearch / Search API (ZH + EN) — clean factual / release / gameplay info
"""
from __future__ import annotations

import html
import re
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import httpx

_UA = "GameChronicle/1.0 (+https://github.com/ZeldaBreath/GameChronicle)"
_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_SEC = 300.0
_EMPTY_CACHE_TTL_SEC = 15.0
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _clean_snippet(raw: str, max_len: int = 180) -> str:
    txt = html.unescape(_TAG_RE.sub(" ", raw or ""))
    txt = _WS_RE.sub(" ", txt).strip()
    if len(txt) > max_len:
        txt = txt[:max_len].rstrip() + "…"
    return txt


def _clean_query(query: str) -> str:
    q = _WS_RE.sub(" ", (query or "").strip())
    q = re.sub(r"[《》「」『』【】\"'`]+", " ", q)
    q = _WS_RE.sub(" ", q).strip()
    return q[:110]


def _fetch_bing_news_rss(client: httpx.Client, query: str, limit: int = 5) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    try:
        r = client.get(
            "https://www.bing.com/news/search",
            params={"q": query, "format": "rss", "mkt": "zh-CN"},
            timeout=4.2,
        )
        if r.status_code != 200 or not r.text:
            return out
        root = ET.fromstring(r.text)
        for item in root.findall(".//item")[:limit]:
            title = _clean_snippet(item.findtext("title") or "", 110)
            desc = _clean_snippet(item.findtext("description") or "", 180)
            pub = _clean_snippet(item.findtext("pubDate") or "", 32)
            if title:
                out.append({"title": title, "snippet": desc, "date": pub, "source": "Bing News"})
    except Exception:
        pass
    return out


def _fetch_google_news_rss(client: httpx.Client, query: str, limit: int = 4) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    try:
        r = client.get(
            "https://news.google.com/rss/search",
            params={"q": query, "hl": "zh-CN", "gl": "CN", "ceid": "CN:zh-Hans"},
            timeout=4.5,
        )
        if r.status_code != 200 or not r.text:
            return out
        root = ET.fromstring(r.text)
        for item in root.findall(".//item")[:limit]:
            title = _clean_snippet(item.findtext("title") or "", 120)
            pub = _clean_snippet(item.findtext("pubDate") or "", 32)
            if title:
                out.append({"title": title, "snippet": "", "date": pub, "source": "Google News"})
    except Exception:
        pass
    return out


def _fetch_wikipedia_search(client: httpx.Client, query: str, lang: str = "zh", limit: int = 3) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    try:
        r = client.get(
            f"https://{lang}.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "list": "search",
                "srsearch": query,
                "format": "json",
                "srlimit": limit,
                "utf8": 1,
            },
            timeout=4.0,
        )
        if r.status_code != 200:
            return out
        items = ((r.json() or {}).get("query") or {}).get("search") or []
        src_lbl = "维基百科" if lang == "zh" else "Wikipedia"
        for it in items[:limit]:
            title = _clean_snippet(str(it.get("title") or ""), 90)
            snip = _clean_snippet(str(it.get("snippet") or ""), 180)
            if title and snip:
                out.append({"title": title, "snippet": snip, "date": "", "source": src_lbl})
    except Exception:
        pass
    return out


def search_web_context(
    query: str,
    proxy: str | None = None,
    max_results: int = 6,
) -> dict[str, Any]:
    """Run concurrent CAPTCHA-free public searches and return formatted prompt context + source titles."""
    q = _clean_query(query)
    if len(q) < 2:
        return {"context_text": "", "sources": [], "items": []}

    cache_key = f"{q.lower()}|{proxy or ''}|{max_results}"
    now = time.monotonic()
    with _CACHE_LOCK:
        hit = _CACHE.get(cache_key)
        if hit:
            ttl = _CACHE_TTL_SEC if hit[1].get("items") else _EMPTY_CACHE_TTL_SEC
            if (now - hit[0]) < ttl:
                return hit[1]

    kw: dict[str, Any] = {
        "timeout": 4.8,
        "follow_redirects": True,
        "headers": {"User-Agent": _UA},
    }
    if proxy:
        kw["proxy"] = proxy

    # Decide Wikipedia language priority based on CJK presence
    has_cjk = bool(re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", q))
    all_items: list[dict[str, str]] = []
    try:
        def _run_with_client(fn):
            with httpx.Client(**kw) as cli:
                return fn(cli)

        tasks = [
            ("bing", lambda: _run_with_client(lambda cli: _fetch_bing_news_rss(cli, q, limit=5))),
            ("wiki1", lambda: _run_with_client(lambda cli: _fetch_wikipedia_search(cli, q, lang="zh" if has_cjk else "en", limit=3))),
            ("gnews", lambda: _run_with_client(lambda cli: _fetch_google_news_rss(cli, q, limit=4))),
        ]
        if not has_cjk:
            tasks.append(("wiki2", lambda: _run_with_client(lambda cli: _fetch_wikipedia_search(cli, q, lang="zh", limit=2))))
        bucket: dict[str, list[dict[str, str]]] = {}
        ex = ThreadPoolExecutor(max_workers=len(tasks), thread_name_prefix="gc-websearch")
        timed_out = False
        try:
            futs = {ex.submit(fn): name for name, fn in tasks}
            try:
                for fut in as_completed(futs, timeout=5.2):
                    name = futs[fut]
                    try:
                        bucket[name] = fut.result() or []
                    except Exception:
                        bucket[name] = []
            except TimeoutError:
                timed_out = True
                for f in futs:
                    f.cancel()
        finally:
            ex.shutdown(wait=not timed_out, cancel_futures=timed_out)
        # Interleave completed news + encyclopedia results even if one slow source timed out
        ordered = (
            bucket.get("bing", [])[:3]
            + bucket.get("wiki1", [])[:2]
            + bucket.get("gnews", [])[:3]
            + bucket.get("bing", [])[3:]
            + bucket.get("wiki2", [])[:2]
        )
        seen_t: set[str] = set()
        for it in ordered:
            tk = re.sub(r"[\W_]+", "", (it.get("title") or "").lower())[:36]
            if not tk or tk in seen_t:
                continue
            seen_t.add(tk)
            all_items.append(it)
            if len(all_items) >= max_results:
                break
    except Exception:
        pass

    lines: list[str] = []
    sources: list[str] = []
    for idx, it in enumerate(all_items, 1):
        title = it["title"]
        snip = it.get("snippet") or ""
        dt = f" [{it['date']}]" if it.get("date") else ""
        src = it.get("source") or "Web"
        if snip:
            lines.append(f"{idx}. [{src}]{dt} {title} —— {snip}")
        else:
            lines.append(f"{idx}. [{src}]{dt} {title}")
        lbl = f"{src}: {title[:42]}"
        if lbl not in sources:
            sources.append(lbl)

    ctx_text = ""
    if lines:
        ctx_text = (
            "【实时联网检索参考信息（自动检索，供核实时效事实，请用自然口吻消化后回答，不要生硬照念来源格式）】\n"
            + "\n".join(lines)
        )

    res = {"context_text": ctx_text, "sources": sources[:8], "items": all_items}
    with _CACHE_LOCK:
        if len(_CACHE) > 96:
            oldest = sorted(_CACHE.items(), key=lambda kv: kv[1][0])[:32]
            for k, _ in oldest:
                _CACHE.pop(k, None)
        _CACHE[cache_key] = (now, res)
    return res
