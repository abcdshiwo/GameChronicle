"""Rinne Persona Engine: 1,095+ Unique Bilingual Lines, Smart Library Recommendations & Silent Grounded AI Mode.

Provides:
- 1,050+ curated bilingual (`zh` + natural anime `ja`) lines across 16 themes + 45+ deep
  data-driven dynamic library recommendation & game-coaching templates (`{backlog_game}`,
  `{backlog_score}`, `{unfinished_game}`, `{unfinished_hours}`, `{fav_game}`, `{fav_hours}`,
  `{fav_genre}`, `{retro_game}`, `{retro_sub}`, `{game}`, `{hours}`, `{count}`, `{platform}`).
- Real-time GameChronicle library intelligence (`get_library_context`) identifying hidden
  high-rated backlog gems, unfinished mid-progress games, all-time favorites & retro classics.
- Optional low-frequency grounded AI Mode (`fetch_ephemeral_ai_lines`): combines real-world
  Google Search news/releases/movies/anime with personalized backlog game introductions &
  actionable gameplay tips — 100% silent & non-blocking on any error.
"""
from __future__ import annotations

import base64
import datetime
import json
import random
import re
import sys
import threading
import time
import urllib.request
from collections import defaultdict
from typing import Any

import httpx

from app import ai_service, db
from app.config import is_demo_or_trial_game
from app.rinne_corpus_a import LINES_PART_A
from app.rinne_corpus_b import LINES_PART_B
from app.rinne_corpus_c import LINES_PART_C

_VALID_MOODS = {
    "smirk", "tease", "smile", "warm", "wink", "laugh",
    "shy", "curious", "surprised", "sleepy", "pout", "cool", "serious",
}

# 35 Deep Data-Driven Dynamic Recommendation & Personalized Library Lines (zh, ja, mood, cat)
_DYNAMIC_RECOMMEND_LINES: list[tuple[str, str, str, str]] = [
    ("我刚才帮你翻了下游戏库，《{backlog_game}》评分都有 {backlog_score} 分了你还没开玩呢，今晚要不先试半小时？", "さっきライブラリを覗いてみたんだけど、『{backlog_game}』って{backlog_score}点もあるのにまだ遊んでないんだね。今夜、三十分だけ試してみない？", "wink", "recommend"),
    ("你平时这么喜欢「{fav_genre}」，一直放着的《{backlog_game}》真该玩玩看了，手感和氛围大概率很合你胃口。", "『{fav_genre}』が好きなんだし、ずっと置きっぱなしの『{backlog_game}』も絶対ハマると思うよ。今夜あたり始めてみない？", "smile", "recommend"),
    ("你《{unfinished_game}》都已经玩了 {unfinished_hours} 小时了，是不是正好停在最精彩的地方？今晚要不要接着打一会儿？", "『{unfinished_game}』、もう{unfinished_hours}時間も遊んでるんだね。ちょうど面白くなるところで止まってない？今夜、続きやってみようか。", "curious", "recommend"),
    ("说起来，你在《{fav_game}》里居然玩了整整 {fav_hours} 小时，看来是真的特别喜欢这款吧。", "それにしても『{fav_game}』を{fav_hours}時間も遊んでるなんて、よっぽどお気に入りなんだね。", "warm", "recommend"),
    ("今晚要是还没想好要玩什么，就听我的吧，打开 {backlog_plat} 上的《{backlog_game}》，我陪你一起把开头玩过去。", "今夜なに遊ぶか迷ってるなら、私に任せてよ。{backlog_plat}の『{backlog_game}』を開いて、とりあえず最初だけ一緒に遊んでみよう。", "smirk", "recommend"),
    ("看你的记录，{fav_genre} 游戏玩得挺多的嘛，偶尔也换换口味？打开 {retro_sub} 玩玩《{retro_game}》也挺不错的。", "{fav_genre}ばっかり遊んでるね。たまには気分転換に、{retro_sub}の『{retro_game}』みたいな懐かしの名作を遊ぶのもいいんじゃない？", "wink", "recommend"),
    ("我在你库里翻到一个放了好久的高分游戏，{backlog_score} 分的《{backlog_game}》。这么好的游戏一直晾在那儿，多可惜呀。", "ライブラリの隅っこに、{backlog_score}点の『{backlog_game}』がずっと置きっぱなしだったよ。そろそろ遊んであげなよ。", "tease", "recommend"),
    ("《{unfinished_game}》都玩到 {unfinished_hours} 小时了，说不定离通关就差那么一点，趁着还记得剧情赶紧打完吧。", "『{unfinished_game}』、もう{unfinished_hours}時間まで進めたならクリアも近そうじゃない？ストーリー覚えてるうちに最後までやっちゃおうよ。", "warm", "recommend"),
    ("你库里居然存着 {count} 款游戏，不过今晚让我只挑一个推荐的话，我选《{backlog_game}》，口碑这么稳肯定不会出错。", "{count}本もある中で今夜一本だけ選ぶなら、『{backlog_game}』かな。みんな評価高いし、外さないと思うよ。", "smile", "recommend"),
    ("我刚才偷偷瞄了眼你的记录，你是真的超爱「{fav_genre}」啊，难怪《{fav_game}》能让你玩上 {fav_hours} 小时。", "さっき履歴ちらっと見ちゃったけど、ほんとに『{fav_genre}』好きなんだね。そりゃ『{fav_game}』も{fav_hours}時間やっちゃうわけだ。", "smirk", "recommend"),
    ("最近连着玩大作有点累了吧？抽空打开 {retro_sub} 玩玩《{retro_game}》，节奏轻快不费脑子，正好放松一下。", "最近大作ばっかりでちょっと疲れた？そういう時は、{retro_sub}の『{retro_game}』でのんびり遊ぶといい息抜きになるよ。", "warm", "recommend"),
    ("《{backlog_game}》可是有 {backlog_score} 分的好评呢，反正都买在库里了，别挑日子了，今晚就打开玩玩看吧。", "『{backlog_game}』って{backlog_score}点もあるんだよ？せっかく持ってるんだし、思い切って今夜始めてみない？", "wink", "recommend"),
    ("你还记得《{unfinished_game}》的按键怎么按吗？都玩了 {unfinished_hours} 小时了，趁着还没忘光，回去打一局找找手感？", "ねえ、『{unfinished_game}』の操作、まだ覚えてる？せっかく{unfinished_hours}時間分覚えたんだし、忘れないうちにちょっと触っとこうよ。", "tease", "recommend"),
    ("要是让我帮你排一下这周的游玩计划，第一个肯定是先开《{backlog_game}》，接着就把《{unfinished_game}》剩下的部分补完。", "今週のゲーム予定を私が決めてあげるなら、まず『{backlog_game}』を始めて、そのあと『{unfinished_game}』の続きを片付けるコースだね。", "laugh", "recommend"),
    ("像《{fav_game}》这样能让你一口气玩 {fav_hours} 小时的游戏，一辈子也碰不上几个吧，要不要写段感想留个纪念？", "『{fav_game}』みたいに{fav_hours}時間も夢中になれるゲームって、そうそう出会えないよね。記念に感想でも書いとく？", "warm", "recommend"),
    ("我猜你把《{backlog_game}》留了这么久，是在等一个没人打扰的安静晚上吧。巧了，今晚就挺安静的。", "『{backlog_game}』をずっと取っておいたのって、ゆっくり遊べる静かな夜を待ってたんでしょ？今夜、ちょうどいい感じに静かだよ。", "smile", "recommend"),
    ("《{retro_game}》在 {retro_sub} 那个年代可是响当当的代表作，哪怕放到现在玩，关卡设计和音乐也照样比不少新游戏耐打。", "『{retro_game}』って{retro_sub}時代を代表する名作だよね。今遊び直してもステージ構成とか音楽とか、全然古臭くないんだよ。", "cool", "recommend"),
    ("别光盯着《{fav_game}》那 {fav_hours} 小时的记录发呆了，你 {backlog_plat} 上还有《{backlog_game}》等着你玩呢。", "『{fav_game}』の思い出に浸るのもいいけど、{backlog_plat}にある『{backlog_game}』もそろそろ遊んであげなよ。", "wink", "recommend"),
    ("最近要是实在不知道玩什么，听我的准没错，先拿《{retro_game}》热热手，然后再去开《{backlog_game}》。", "最近なに遊ぶか迷ってるなら、まずは『{retro_game}』で軽くウォーミングアップして、その流れで『{backlog_game}』いっちゃおうよ。", "smirk", "recommend"),
    ("你最近玩《{game}》挺顺手的嘛，等打完这段可以换换节奏，库里还有 {backlog_score} 分的《{backlog_game}》等着接班呢。", "『{game}』いい調子だね。ひと段落したら、次は{backlog_score}点の『{backlog_game}』にバトンタッチするのも楽しそうだよ。", "smile", "recommend"),
    ("你都玩了整整 {hours} 小时了，「{fav_genre}」这种类型对你来说早就是小菜一碟了吧，改天也教教我呗？", "もう合計{hours}時間も遊んでるんだし、『{fav_genre}』はすっかりベテランだよね。今度私にもコツ教えてよ。", "laugh", "recommend"),
    ("《{unfinished_game}》停在 {unfinished_hours} 小时真的有点可惜，就跟小说刚看到最精彩的地方突然合上一样，你不心痒吗？", "『{unfinished_game}』が{unfinished_hours}時間で止まってるの、小説の一番面白いところで閉じちゃったみたいで気にならない？", "curious", "recommend"),
    ("听说《{backlog_game}》前面有点慢热，撑过去之后就特别好玩，今晚我陪你一起把开头打完怎么样？", "『{backlog_game}』って、序盤を乗り越えると一気に面白くなるらしいよ。今夜とりあえずプロローグだけ一緒にやってみない？", "warm", "recommend"),
    ("要是给你的 {platform} 游戏库挑一个最有代表性的，《{fav_game}》那 {fav_hours} 小时的时长摆在这儿，肯定就是它了。", "君のゲーム歴で一番の代表作を選ぶなら、やっぱり{fav_hours}時間も遊んだ『{fav_game}』で決まりだよね。", "smile", "recommend"),
    ("外面下着雪怪冷的，正适合窝在屋里玩《{backlog_game}》呢，{backlog_score} 分的好评，玩起来肯定不会让你失望。", "外は雪で寒いし、今夜はあったかい部屋で『{backlog_game}』でもやろうよ。{backlog_score}点もあるんだし、ハズレはないって。", "warm", "recommend"),
    ("其实你根本不用想着把 {count} 款游戏全清完，挑个眼下最想玩的，比如《{backlog_game}》，玩得开心比赶着通关重要多了。", "{count}本ぜんぶ消化しようとしなくていいんだよ。今いちばん気になる『{backlog_game}』をマイペースに遊ぶのが一番。", "warm", "recommend"),
    ("我看到你 {retro_sub} 里还存着《{retro_game}》呢，当年多少人熬夜通宵就为了它，今晚要不要开一局重温一下？", "{retro_sub}の中に『{retro_game}』が入ってるんだね。昔みんな夜更かしして遊んだ名作だよ、今夜ちょっとやってみない？", "curious", "recommend"),
    ("你都已经通关过那么多大作了，今晚要不再分一小时给《{unfinished_game}》，把之前漏掉的支线顺手清一清？", "今夜は『{unfinished_game}』を一時間くらい進めて、やり残してた寄り道でものんびり片付けようか。", "wink", "recommend"),
    ("要是《{game}》正好卡关或者玩累了，可以先换《{backlog_game}》透透气，脑子放轻松了，回头说不定一把就过了。", "『{game}』でちょっと詰まったり疲れたりしたら、『{backlog_game}』で気分転換するのもアリだよ。頭が切り替わると意外とあっさり抜けられたりするしね。", "cool", "recommend"),
    ("让我猜猜，你当初买《{backlog_game}》的时候，肯定想着那个周末就开玩，结果一转眼放到现在了吧？", "当ててあげようか。『{backlog_game}』を買ったとき、次の週末に始めようって思ってたのに、気づいたらそのままになっちゃったんでしょ？", "tease", "recommend"),
    ("说起来，《{fav_game}》你都玩了 {fav_hours} 小时了，里面最让你记到现在的是哪个画面啊？", "ねえ、{fav_hours}時間も遊んだ『{fav_game}』の中で、一番覚えてるシーンってどこ？", "curious", "recommend"),
    ("偷偷给你出个主意，就凭你这么喜欢「{fav_genre}」，你先把《{backlog_game}》装好放在最显眼的地方，明天肯定忍不住点开。", "こっそり作戦を教えてあげるね。『{fav_genre}』好きなんだし、『{backlog_game}』を一番目立つとこに置いとけば、明日きっと手が伸びるよ。", "smirk", "recommend"),
    ("在 {backlog_plat} 上能拿到 {backlog_score} 分的游戏可不多见，《{backlog_game}》绝对值得你专门腾出一个周末来好好玩。", "{backlog_plat}で{backlog_score}点ってなかなかないよ。『{backlog_game}』は週末まるごと使う価値ありだね。", "smile", "recommend"),
    ("已经玩了 {unfinished_hours} 小时的《{unfinished_game}》，还是评分 {backlog_score} 分的《{backlog_game}》，今晚二选一的话，你更想玩哪个？", "{unfinished_hours}時間進めた『{unfinished_game}』の続きと、{backlog_score}点の『{backlog_game}』を新しく始めるの、今夜どっちにする？", "curious", "recommend"),
    ("窗外下雪这么安静，正好适合挑个你爱的「{fav_genre}」慢慢玩，比如库里那款《{backlog_game}》，今晚我陪你一起开玩吧。", "外の雪も静かだし、好きな『{fav_genre}』をのんびり遊ぶのにちょうどいい夜だね。ライブラリにある『{backlog_game}』、今夜一緒に始めない？", "smile", "recommend"),
]

_CACHED_LINES: list[dict[str, Any]] | None = None
_LIB_CTX_LOCK = threading.Lock()
_LIB_CTX_CACHE: dict[str, Any] | None = None
_LIB_CTX_TS: float = 0.0
_LIB_CTX_TTL: float = 45.0
_CHAT_GAMES_CACHE: list[dict[str, Any]] | None = None
_CHAT_GAMES_TS: float = 0.0


def invalidate_library_context() -> None:
    """Clear the cached library context (and live voice-expiry DB snapshot) so the next call refreshes immediately."""
    global _LIB_CTX_CACHE, _LIB_CTX_TS, _CHAT_GAMES_CACHE, _CHAT_GAMES_TS
    with _LIB_CTX_LOCK:
        _LIB_CTX_CACHE = None
        _LIB_CTX_TS = 0.0
        _CHAT_GAMES_CACHE = None
        _CHAT_GAMES_TS = 0.0
    baker_mod = sys.modules.get("app.rinne_voice_baker")
    if baker_mod is not None and hasattr(baker_mod, "invalidate_live_db_snapshot"):
        try:
            baker_mod.invalidate_live_db_snapshot()
        except Exception:
            pass


def get_all_lines() -> list[dict[str, Any]]:
    """Return deduplicated 1,085+ bilingual lines (1,050 core + 35 smart library recommendation lines)."""
    global _CACHED_LINES
    if _CACHED_LINES is not None:
        return _CACHED_LINES

    seen_zh: set[str] = set()
    items: list[dict[str, Any]] = []
    for zh, ja, mood, cat in (*LINES_PART_A, *LINES_PART_B, *LINES_PART_C, *_DYNAMIC_RECOMMEND_LINES):
        z = (zh or "").strip()
        j = (ja or "").strip()
        if not z or z in seen_zh:
            continue
        seen_zh.add(z)
        m = mood if mood in _VALID_MOODS else "smile"
        items.append({
            "id": len(items) + 1,
            "zh": z,
            "ja": j or z,
            "mood": m,
            "cat": cat or "general",
        })
    _CACHED_LINES = items
    return items


def get_library_context(force: bool = False) -> dict[str, Any]:
    """Gather rich personalized library intelligence for dynamic game recommendations & AI coaching.

    Cached for 45 seconds under a thread lock so `/api/rinne/state` responds in < 5 ms instead of
    rescanning 1,700+ games from SQLite on every companion open or page reload.
    """
    global _LIB_CTX_CACHE, _LIB_CTX_TS
    now = time.monotonic()
    if not force:
        with _LIB_CTX_LOCK:
            if _LIB_CTX_CACHE is not None and (now - _LIB_CTX_TS) < _LIB_CTX_TTL:
                return dict(_LIB_CTX_CACHE)

    db_ok = True
    try:
        all_games = db.list_games()
        settings = db.get_all_settings()
    except Exception:
        db_ok = False
        all_games = []
        settings = {}

    hide_demos = bool(settings.get("hide_demo_games", True))
    games = [g for g in all_games if not (hide_demos and is_demo_or_trial_game(str(g.get("name") or "")))]

    count = len(games)
    total_sec = 0.0
    plat_hours: dict[str, float] = defaultdict(float)
    genre_hours: dict[str, float] = defaultdict(float)

    recent_pool: list[tuple[str, float, dict[str, Any]]] = []
    backlog_pool: list[tuple[float, dict[str, Any]]] = []
    unfinished_pool: list[tuple[float, dict[str, Any]]] = []
    retro_pool: list[tuple[float, dict[str, Any]]] = []
    fav_pool: list[tuple[float, dict[str, Any]]] = []

    for g in games:
        sec = float(g.get("total_seconds") or 0.0)
        hrs = sec / 3600.0
        total_sec += sec
        plat = str(g.get("platform") or g.get("sub_platform") or "PC").strip() or "PC"
        sub = str(g.get("sub_platform") or "").strip()
        plat_hours[plat] += hrs
        for gn in (g.get("genres") or []):
            if str(gn).strip():
                genre_hours[str(gn).strip()] += max(hrs, 0.25)

        name = str(g.get("name") or "").strip()
        if not name:
            continue
        score = float(g.get("gc_score") or 0.0)
        status = str(g.get("status") or "").lower()
        last_p = str(g.get("last_played_at") or g.get("last_played") or "")
        desc = str(g.get("description") or "").strip()[:120]

        item = {
            "id": int(g.get("id") or 0),
            "name": name,
            "platform": sub or plat,
            "sub_platform": sub,
            "hours": round(hrs, 1),
            "score": int(round(score)) if score > 0 else 0,
            "genres": [str(x) for x in (g.get("genres") or [])[:3]],
            "desc": desc,
        }
        recent_pool.append((last_p, sec, item))
        if hrs >= 2.0:
            fav_pool.append((hrs, item))
        # High-rated untouched/barely-started backlog gems
        if hrs < 1.5 and score >= 80 and status not in ("completed", "perfect", "dropped"):
            backlog_pool.append((score, item))
        # Mid-progress unfinished games (played 3~45h, not completed/dropped)
        if 2.5 <= hrs <= 50.0 and status in ("playing", "paused", ""):
            unfinished_pool.append((hrs, item))
        # Retro / emulator classics (strictly retro emulators/handhelds, NEVER modern PS5/PS4/XSX/NS2 sub-platforms!)
        if plat in ("模拟器", "掌机实机") and (score >= 76 or hrs < 1.0):
            retro_pool.append((score if score > 0 else 75.0, item))

    recent_pool.sort(key=lambda x: (x[0] != "", x[0], x[1]), reverse=True)
    fav_pool.sort(key=lambda x: x[0], reverse=True)
    backlog_pool.sort(key=lambda x: x[0], reverse=True)
    unfinished_pool.sort(key=lambda x: x[0], reverse=True)
    retro_pool.sort(key=lambda x: x[0], reverse=True)

    top_platforms = [p for p, _ in sorted(plat_hours.items(), key=lambda kv: kv[1], reverse=True)[:6]]
    top_genres = [gn for gn, _ in sorted(genre_hours.items(), key=lambda kv: kv[1], reverse=True)[:5]]

    result = {
        "count": count,
        "hours": int(round(total_sec / 3600.0)),
        "recent_games": [x[2] for x in recent_pool[:12]],
        "favorites": [x[1] for x in fav_pool[:8]],
        "backlog_gems": [x[1] for x in backlog_pool[:24]],
        "unfinished": [x[1] for x in unfinished_pool[:16]],
        "retro_gems": [x[1] for x in retro_pool[:18]],
        "platforms": top_platforms or ["Steam", "Switch / NS2", "PlayStation"],
        "top_genres": top_genres or ["角色扮演", "动作冒险"],
    }
    if db_ok:
        with _LIB_CTX_LOCK:
            _LIB_CTX_CACHE = result
            _LIB_CTX_TS = time.monotonic()
    return dict(result)


def fetch_ephemeral_ai_lines(count: int = 6) -> list[dict[str, Any]]:
    """Silently generate 6 grounded, personalized bilingual lines blending:
    - Tailored game recommendations + vivid mini-introductions from the user's real backlog
    - Actionable spoiler-free gameplay advice / tips for games the user is playing or owns
    - Live real-world gaming news, new movies, new anime & cultural tidbits via Google Search.

    STRICT CONTRACT: Never raises, never blocks UI; returns `[]` silently on any error or missing key.
    """
    try:
        settings = db.get_all_settings()
        if not bool(settings.get("rinne_enabled", True)) or not bool(settings.get("rinne_ai_mode", False)):
            return []

        cfg = ai_service._resolve_provider(settings, tier="vision")
        if cfg.get("requires_key", True) and not cfg.get("api_key"):
            cfg = ai_service._resolve_provider(settings, tier="chat")
        if cfg.get("requires_key", True) and not cfg.get("api_key"):
            return []

        fast_cfg = dict(cfg)
        fast_cfg["timeout"] = min(float(cfg.get("timeout") or 30.0), 24.0)
        if fast_cfg.get("protocol") == "gemini":
            fast_cfg["thinking_level"] = "LOW"

        ctx = get_library_context()
        favs = ctx.get("favorites") or []
        backlogs = ctx.get("backlog_gems") or []
        unfin = ctx.get("unfinished") or []
        recents = ctx.get("recent_games") or []

        pick_favs = [f"《{g['name']}》({g['hours']}h, {'/'.join(g['genres'])})" for g in favs[:4]]
        pick_back = random.sample(backlogs[:18], k=min(4, len(backlogs[:18]))) if backlogs else []
        pick_back_txt = [
            f"《{g['name']}》({g['platform']}, {g['score']}分" + (f", {g['desc'][:50]}" if g.get("desc") else "") + ")"
            for g in pick_back
        ]
        pick_unfin = random.sample(unfin[:10], k=min(3, len(unfin[:10]))) if unfin else []
        pick_unfin_txt = [f"《{g['name']}》({g['hours']}h)" for g in pick_unfin]
        pick_recent = [f"《{g['name']}》" for g in recents[:4]]

        today_str = datetime.datetime.now().strftime("%Y年%m月%d日 %H:%M")

        prompt = (
            "你是坐在雪窗边的银灰侧辫大姐姐「凛音」(Rinne)。\n"
            "【核心人设与说话风格】就像关系很好、就坐在你身边随口聊天的大姐姐：平时声音温柔放松，偶尔带点坏笑和轻声调侃，懂游戏也爱聊电影动画，说话完全是自然松弛的日常大白话，绝不端着、不装文艺。\n"
            f"现在现实时间：{today_str}。\n"
            f"对方的游戏库情况：一共 {ctx.get('count', 0)} 款游戏、总共玩了约 {ctx.get('hours', 0)} 小时，"
            f"最常玩的类型：{', '.join(ctx.get('top_genres') or [])}。\n"
            f"- 玩得最久最喜欢的：{', '.join(pick_favs) or '各种单机游戏'}\n"
            f"- 最近在玩的：{', '.join(pick_recent) or '暂无'}\n"
            f"- 库里高分但还没玩的：{', '.join(pick_back_txt) or '暂无'}\n"
            f"- 玩到一半还没通关的：{', '.join(pick_unfin_txt) or '暂无'}\n\n"
            f"请写 {max(5, min(8, count))} 条自然口语化、像朋友当面聊天一样的实时台词，覆盖下面 4 类内容：\n"
            "1. 【游戏库推荐与亮点】(2条)：从「库里高分但还没玩的」里挑具体游戏，结合对方口味随口推荐，用一两句大白话讲清楚它到底好玩在哪；\n"
            "2. 【无剧透实用小贴士】(2条)：针对「最近在玩的」或「玩到一半还没通关的」里的具体游戏，给一条实在又不剧透的建议（比如开荒节奏、前期加点思路或容易错过的支线）；\n"
            "3. 【最近的游戏、电影或动画新鲜事】(1~2条)：结合联网查到的最新游戏消息、新片或新番，像闲聊一样随便聊两句；\n"
            "4. 【现实趣闻或雪窗日常】(1条)：结合当下季节，或者最近有趣的天文、生活、文化新闻自然搭话。\n\n"
            "【严格语言与朗读规范】\n"
            "1. 每条中文 `zh` 控制在 25~72 字，必须是自然松弛的日常口语（像动漫里亲近又带点小调侃的大姐姐在旁边聊天），好读顺口，绝不能像写散文、写评测、客服话术或百科词条。\n"
            "2. 严禁任何半文半白、文艺范或端着的书面语！绝对禁止使用「片刻」「方才」「若是」「便是」「罢了」「着实」「颇为」「悄然」「未免」「静待」「许久」「岂不是」「不妨」「宛如」「细细」「委实」「尚未」「倾注」「启程」「藏书」「佳作」「垂青」「余章」「终章」「心绪」「娓娓」这类文绉绉的字眼。\n"
            "3. 同时严禁油腻或吵闹的网络热梗、低幼口癖以及日系翻译腔拟声词：中文 `zh` 必须符合地道中文日常语境，绝对禁止出现「呼啊」「啊哈」「哼哼」「唔」「欸」「呜哇」「诶嘿」「哈哈」「嘿嘿」「绝绝子」「yyds」「家人们」「绝了」「拉满」「暴击」「神作」「安利」「吃灰」「开坑」「上头」「踩雷」「摸鱼」「吊打」「翻牌」「妥妥」「满血复活」「避坑」「啦！」「喂」「哇」「人家」等生硬词，靠自然口语和标点停顿传递情绪，不要滥用感叹号。\n"
            "4. 严禁打破第四面墙或出戏的词汇：不得提及「AI」「大模型」「搜索结果」「软件」「插件」「设置」「静音」「配音」「字幕」「表情」「窗口」「鼠标」「标签页」「GameChronicle」等。\n"
            "5. 必须方便语音合成朗读：禁止括号注释（如「（）」「()」）、禁止 emoji 表情符号、禁止夹杂英文缩写或生硬符号（如 RPG、Boss、SSR、HP、AR、wink、h、%、0.8x 等，须改写成自然中文或日文读法，游戏原名本身含英文的除外）。\n"
            "6. 每条同时给出地道自然的日常口语日语版 `ja`（亲近放松的タメ口，像动漫里就在身边聊天的大姐姐一样自然随口，如「〜だよ」「〜だね」「〜してみない？」「〜でしょ？」；严禁书面语、翻訳調、过度文艺的詩的表現如「扉を開く」「身を委ねる」「旅立つ」「見届ける」、也严禁吵闹口癖、括号注释与英文缩写）。\n"
            "7. `mood` 必须从以下值选一个：smirk, tease, smile, warm, wink, laugh, shy, curious, surprised, sleepy, pout, cool。\n"
            "8. 只输出严格 JSON 对象：\n"
            '{"lines": [{"zh": "...", "ja": "...", "mood": "warm", "cat": "live_ai"}]}'
        )

        use_search = bool(fast_cfg.get("web_search_enabled", True))
        res = ai_service._call_llm(
            fast_cfg,
            [{"type": "text", "text": prompt}],
            expect_json=not (use_search and fast_cfg.get("protocol") == "gemini"),
            temperature=0.82,
            use_google_search=use_search,
            search_query="近期 单机游戏 新游 发售 新闻 动画" if use_search else "",
        )
        raw_text = str(res.get("text") or "").strip()
        data = ai_service._extract_json(raw_text)
        if not isinstance(data, dict):
            return []

        raw_lines = data.get("lines")
        if not isinstance(raw_lines, list):
            return []

        out: list[dict[str, Any]] = []
        now_ts = time.time()
        today_day = datetime.datetime.now().strftime("%Y-%m-%d")
        realtime_re = re.compile(
            r"(今天|今晚|昨晚|昨天|明天|最近|刚刚|刚出|新番|新片|上映|发售|新闻|热议|这周|本周|周末|本月|天气"
            r"|今日|今夜|昨日|明日|新作|発売|公開|ニュース|今週|今月|最新|話題)"
        )
        for idx, item in enumerate(raw_lines[:8]):
            if not isinstance(item, dict):
                continue
            zh = str(item.get("zh") or "").strip()
            ja = str(item.get("ja") or "").strip()
            mood = str(item.get("mood") or "warm").strip().lower()
            if not zh or len(zh) < 10 or len(zh) > 140:
                continue
            if mood not in _VALID_MOODS:
                mood = "warm"
            ttl_sec = (24 * 3600) if realtime_re.search(f"{zh} {ja}") else (48 * 3600)
            out.append({
                "id": f"ai_{idx}_{random.randint(1000, 9999)}",
                "zh": zh,
                "ja": ja or zh,
                "mood": mood,
                "cat": "live_ai",
                "ephemeral": True,
                "source_type": "ai",
                "created_at": round(now_ts, 1),
                "ttl_sec": ttl_sec,
                "expires_at": round(now_ts + ttl_sec, 1),
                "generated_day": today_day,
            })
        return out
    except Exception:
        return []


_CHAT_TRIVIAL_ONLY_RE = re.compile(
    r"^(你好|嗨|哈喽|早安|早上好|午安|晚上好|晚安|谢谢|辛苦了|在吗|干嘛呢|想你了|摸摸头|亲亲|拜拜|再见|嗯|好的|ok|hi|hello|hey|おはよう|こんにちは|こんばんは|ありがとう|おやすみ)[!！?？。.~～\s]*$",
    re.I,
)
_CHAT_PURE_LIBRARY_RE = re.compile(
    r"^(我(的)?游戏库|我库里|点评(一)?下我的游戏库|今晚(随便)?(给我)?推荐(一款|个)?(玩的|玩什么)|我(库里)?(有|买了)?(几|多少)款游戏|我玩了多久)[?？!！。\s]*$"
)


def _should_fetch_external_web(user_msg: str) -> bool:
    """Decide whether Layer-2 external RSS/Wiki retrieval should run for non-native-search models.

    Always returns True for news, guides, release info, scores, comparisons, external facts, or
    any substantive question; skips only tiny greetings and pure local-library-count prompts.
    """
    m = (user_msg or "").strip()
    if len(m) < 4:
        return False
    if _CHAT_TRIVIAL_ONLY_RE.match(m):
        return False
    if _CHAT_PURE_LIBRARY_RE.match(m):
        return False
    return True


_EN_MATCH_STOPWORDS: set[str] = {
    "the", "and", "for", "new", "one", "two", "war", "day", "red", "dlc", "game", "games",
    "pro", "max", "art", "edition", "remake", "remastered", "part", "vol", "all", "get",
    "play", "with", "from", "that", "this", "into", "over", "out", "not", "but", "you",
    "are", "was", "has", "have", "can", "will", "just", "like", "more", "best", "full",
    "pack", "mode", "plus", "zero", "gold", "deluxe", "complete", "definitive", "ultimate",
    "special", "collection", "anthology", "series", "story", "world", "life", "time",
    "dark", "star", "super", "mini", "mega", "ultra", "free", "demo", "beta", "trial",
    "online", "offline", "coop", "solo", "open", "test", "version", "update", "season",
    "pass", "bundle", "soundtrack", "ost", "book", "guide", "hd",
}


def _ascii_word_in_msg(token: str, msg: str) -> bool:
    if token not in msg:
        return False
    return re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", msg) is not None


def _get_cached_chat_games() -> list[dict[str, Any]]:
    """Lightweight 45s cached game metadata projection for chat matching (no disk os.path.exists scans)."""
    global _CHAT_GAMES_CACHE, _CHAT_GAMES_TS
    now = time.monotonic()
    with _LIB_CTX_LOCK:
        if _CHAT_GAMES_CACHE is not None and (now - _CHAT_GAMES_TS) < _LIB_CTX_TTL:
            return _CHAT_GAMES_CACHE
    rows: list[dict[str, Any]] = []
    try:
        with db.get_db() as conn:
            raw_rows = conn.execute(
                """
                SELECT g.id, g.name, g.platform, g.status, g.rating, g.gc_score,
                       g.aliases_json, g.genres_json, g.platform_playtime_seconds,
                       COALESCE((SELECT SUM(duration_seconds) FROM sessions s WHERE s.game_id = g.id), 0) AS rec_sec,
                       COALESCE((SELECT SUM(playtime_seconds) FROM game_editions e WHERE e.game_id = g.id), 0) AS ed_sec
                FROM games g
                """
            ).fetchall()
        for r in raw_rows:
            try:
                aliases = json.loads(r["aliases_json"] or "[]")
                if not isinstance(aliases, list):
                    aliases = []
            except Exception:
                aliases = []
            try:
                genres = json.loads(r["genres_json"] or "[]")
                if not isinstance(genres, list):
                    genres = []
            except Exception:
                genres = []
            tot_sec = max(int(r["platform_playtime_seconds"] or 0), int(r["rec_sec"] or 0), int(r["ed_sec"] or 0))
            rows.append({
                "id": int(r["id"]),
                "name": str(r["name"] or ""),
                "platform": str(r["platform"] or ""),
                "status": str(r["status"] or ""),
                "rating": r["rating"],
                "gc_score": r["gc_score"],
                "aliases": aliases,
                "genres": genres,
                "total_seconds": tot_sec,
            })
        with _LIB_CTX_LOCK:
            _CHAT_GAMES_CACHE = rows
            _CHAT_GAMES_TS = time.monotonic()
    except Exception:
        return []
    return rows


def _match_mentioned_games(user_msg: str, limit: int = 4) -> list[str]:
    """Find specific games from the user's real DB mentioned in their chat message for grounded answers."""
    msg = (user_msg or "").strip().lower()
    if len(msg) < 2:
        return []
    games = _get_cached_chat_games()
    if not games:
        return []

    hits: list[tuple[int, dict[str, Any]]] = []
    for g in games:
        name = str(g.get("name") or "").strip()
        if len(name) < 2:
            continue
        nl = name.lower()
        score = 0
        if nl.isascii():
            if nl not in _EN_MATCH_STOPWORDS and _ascii_word_in_msg(nl, msg):
                score = len(nl) + 50
        elif nl in msg:
            score = len(nl) + 50

        if score == 0:
            # Match subtitle parts: ASCII requires len >= 4, non-stopword, and word boundaries; CJK requires len >= 3
            for part in re.split(r"[\s()（）《》\[\]：:·\-/]+", nl):
                if not part:
                    continue
                if part.isascii():
                    if len(part) >= 4 and part not in _EN_MATCH_STOPWORDS and _ascii_word_in_msg(part, msg):
                        score = max(score, len(part) + 10)
                elif len(part) >= 3 and part in msg:
                    score = max(score, len(part) + 10)
            for al in (g.get("aliases") or []):
                al_l = str(al or "").strip().lower()
                if not al_l:
                    continue
                if al_l.isascii():
                    if len(al_l) >= 3 and al_l not in _EN_MATCH_STOPWORDS and _ascii_word_in_msg(al_l, msg):
                        score = max(score, len(al_l) + 35)
                elif len(al_l) >= 2 and al_l in msg:
                    score = max(score, len(al_l) + 35)
        if score > 0:
            hits.append((score, g))

    hits.sort(key=lambda pair: (pair[0], float(pair[1].get("total_seconds") or 0)), reverse=True)
    out: list[str] = []
    seen_ids: set[int] = set()
    status_zh = {
        "playing": "游玩中",
        "completed": "已通关",
        "perfect": "全成就/白金",
        "paused": "搁置中",
        "dropped": "已弃坑",
        "wishlist": "想玩/待玩",
        "backlog": "待玩",
    }
    for _, g in hits:
        gid = int(g.get("id") or 0)
        if gid in seen_ids:
            continue
        seen_ids.add(gid)
        hrs = round(float(g.get("total_seconds") or 0.0) / 3600.0, 1)
        plat = str(g.get("sub_platform") or g.get("platform") or "PC")
        st_lbl = status_zh.get(str(g.get("status") or "").lower(), "已入库")
        sc = int(round(float(g.get("gc_score") or 0)))
        ach_u = int(g.get("achievements_unlocked") or 0)
        ach_t = int(g.get("achievements_total") or 0)
        yr = g.get("release_year") or ""
        bits = [plat, st_lbl, f"{hrs}小时"]
        if sc > 0:
            bits.append(f"口碑{sc}分")
        if ach_t > 0:
            bits.append(f"成就{ach_u}/{ach_t}")
        if yr:
            bits.append(f"{yr}年")
        if g.get("genres"):
            bits.append("/".join(str(x) for x in (g.get("genres") or [])[:3]))
        out.append(f"《{g['name']}》（{'，'.join(bits)}）")
        if len(out) >= limit:
            break
    return out


_SILENCE_TRANSCRIPT_RE = re.compile(
    r"^(?:[\s\.,!?;:。，！？；：…~\-—_()（）\[\]【】]*|"
    r"[\(\[（【]?\s*(?:silence|silent|no\s*speech|no\s*audio|inaudible|unintelligible|noise|background\s*noise|music|"
    r"无声|静音|无人说话|没有语音|没有声音|听不清|无法听清|杂音|背景音|空白)\s*[\)\]）】]?)$",
    re.IGNORECASE,
)
_SCRUB_KEY_RE = re.compile(r"(?i)(key=)[^&\s\"']+")
_SCRUB_BEARER_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"']+")
_SCRUB_GOOG_HDR_RE = re.compile(r"(?i)(x-goog-api-key[\"'=:\s]+)[^\s\"',}]+")


def _scrub_persona_error(text: str, secret: str = "") -> str:
    s = str(text or "")
    if secret:
        s = s.replace(secret, "***")
    s = _SCRUB_KEY_RE.sub(r"\1***", s)
    s = _SCRUB_BEARER_RE.sub(r"\1***", s)
    s = _SCRUB_GOOG_HDR_RE.sub(r"\1***", s)
    return s


def _clean_gemini_audio_mime(mime_type: str) -> str:
    clean = str(mime_type or "audio/webm").split(";", 1)[0].strip().lower()
    if clean in ("audio/x-wav", "audio/wave"):
        return "audio/wav"
    if clean in ("audio/m4a", "audio/x-m4a"):
        return "audio/mp4"
    if clean == "audio/mp3":
        return "audio/mpeg"
    if clean == "audio/opus":
        return "audio/ogg"
    if not clean.startswith("audio/"):
        return "audio/webm"
    return clean


def _format_chat_history(history: list[dict[str, str]] | None, max_turns: int = 12) -> str:
    hist_lines: list[str] = []
    for turn in (history or [])[-max_turns:]:
        if not isinstance(turn, dict):
            continue
        role = str(turn.get("role") or "").strip().lower()
        txt = str(turn.get("text") or "").strip()[:600]
        if not txt:
            continue
        speaker = "玩家" if role == "user" else "凛音"
        hist_lines.append(f"{speaker}：{txt}")
    return ("\n".join(hist_lines) + "\n") if hist_lines else "（刚刚开始这段对话）\n"


def _normalize_detail_mode(detail_mode: str | None) -> str:
    dm = str(detail_mode or "auto").strip().lower()
    if dm in ("detailed", "detail", "long", "deep"):
        return "detailed"
    if dm in ("brief", "short", "concise"):
        return "brief"
    return "auto"


def _build_chat_length_and_lang_rules(
    detail_mode: str,
    pref_lang: str,
    is_voice: bool = False,
) -> tuple[str, str, str]:
    """Return `(length_rule, lang_rule, json_hint)` tuned to depth mode, channel, and active voice language."""
    dm = _normalize_detail_mode(detail_mode)
    if dm == "brief":
        length_rule = (
            "3. 篇幅控制（简聊模式）：保持轻快简短的当面闲聊感，控制在 **30~95 字**（2~3 句自然口语，短句为主），不要长篇大论，严禁使用 `*` `#` `-` 序号列表等 Markdown 符号。"
        )
    elif dm == "detailed":
        length_rule = (
            "3. 篇幅与信息深度（详聊模式）：请给出**充实、有干货、有层次**的认真回复，建议 **180~450 字**（可自然分成 2~3 个短段落，段落间用换行分隔）。"
            "聊到游戏推荐、机制攻略、剧情/世界观、对比分析、新游情报或游戏库点评时，把核心亮点、关键细节、优缺点和可落地建议讲透讲扎实；"
            "同时保持朋友聊天般松弛自然的口语语气，不要写成冰冷的百科说明书，也严禁使用 `*` `#` `-` 序号列表等 Markdown 符号。"
        )
    elif is_voice:
        length_rule = (
            "3. 自适应篇幅（实时语音对话）：\n"
            "   - 如果玩家只是随口打招呼、闲聊、撒娇或一句吐槽：轻快自然地接话，控制在 **30~95 字**（2~3 句），开口快、节奏活；\n"
            "   - 如果玩家问到具体问题（攻略技巧、游戏推荐/对比、新游发售与新闻、剧情/机制、游戏库分析或追问细节）：不要一笔带过，请展开讲清楚关键要点与理由，控制在 **100~230 字**（自然口语，可分 2 段）；\n"
            "   - 全程严禁使用 `*` `#` `-` 序号列表等 Markdown 符号。"
        )
    else:
        length_rule = (
            "3. 自适应篇幅（智能匹配话题深度）：\n"
            "   - 如果玩家只是随口打招呼、闲聊、玩笑或简短互动：轻快自然地接话，控制在 **35~100 字**（2~3 句），不要小题大做；\n"
            "   - 如果玩家问到任何实质性问题（如游戏推荐与对比、开荒/配装/打法攻略、剧情/世界观分析、新游情报/发售/评分、游戏库点评、追问细节或讨论看法）：请**充分展开回答**，建议 **140~340 字**（可自然分成 2~3 个短段落），把具体理由、干货细节和个人见解讲透，绝不敷衍或一句话带过；\n"
            "   - 全程保持自然流畅的口语聊天感，严禁使用 `*` `#` `-` 序号列表等 Markdown 符号。"
        )

    if pref_lang == "ja":
        lang_rule = (
            "6. 语言输出：请重点用**地道自然的日常口语日语**（亲近放松的タメ口）写出高质量回复填入 `ja`，并同步给出对应的自然中文翻译填入 `zh`（方便字幕对照）。"
        )
        json_hint = '{"zh": "...", "ja": "...", "mood": "smile"}'
    else:
        lang_rule = (
            "6. 语言输出：本次只需专注把中文 `zh` 写得自然、充实、顺口，无需额外翻译日语（`ja` 可省略或留空字符串）。"
        )
        json_hint = '{"zh": "...", "mood": "smile"}'

    return length_rule, lang_rule, json_hint


def _build_chat_library_block(
    ctx: dict[str, Any],
    matched_games: list[str],
    include_asr_roster: bool = False,
) -> str:
    favs = [f"《{g['name']}》({g['hours']}小时)" for g in (ctx.get("favorites") or [])[:4]]
    recents = [f"《{g['name']}》({g['hours']}小时)" for g in (ctx.get("recent_games") or [])[:4]]
    backlogs = [f"《{g['name']}》({g['platform']},{g['score']}分)" for g in (ctx.get("backlog_gems") or [])[:5]]
    unfins = [f"《{g['name']}》({g['hours']}小时)" for g in (ctx.get("unfinished") or [])[:4]]
    matched_block = (
        f"- 玩家对话涉及的库内具体游戏档案：{'; '.join(matched_games)}\n"
        if matched_games
        else ""
    )
    roster_block = ""
    if include_asr_roster:
        seen_names: set[str] = set()
        roster: list[str] = []
        for pool_key in ("recent_games", "favorites", "unfinished", "backlog_gems"):
            for g in (ctx.get(pool_key) or []):
                nm = str(g.get("name") or "").strip()
                if nm and nm not in seen_names:
                    seen_names.add(nm)
                    roster.append(nm)
                if len(roster) >= 18:
                    break
            if len(roster) >= 18:
                break
        if roster:
            roster_block = f"- 玩家库中常见游戏名参考（帮助准确听写中英日文游戏名）：{' / '.join(roster)}\n"

    return (
        f"玩家游戏库概况：共 {ctx.get('count', 0)} 款游戏、总时长约 {ctx.get('hours', 0)} 小时，常玩类型：{', '.join(ctx.get('top_genres') or [])}。\n"
        f"- 最爱常玩：{', '.join(favs) or '各类单机游戏'}\n"
        f"- 最近在玩：{', '.join(recents) or '暂无'}\n"
        f"- 高分待玩：{', '.join(backlogs) or '暂无'}\n"
        f"- 玩到一半未通关：{', '.join(unfins) or '暂无'}\n"
        f"{matched_block}"
        f"{roster_block}"
    )


def _is_empty_or_silence_transcript(text: str) -> bool:
    t = str(text or "").strip()
    if not t:
        return True
    return _SILENCE_TRANSCRIPT_RE.match(t) is not None


def chat_with_rinne(
    message: str,
    history: list[dict[str, str]] | None = None,
    lang: str = "zh",
    web_search: bool | None = None,
    detail_mode: str = "auto",
    is_voice: bool = False,
) -> dict[str, Any]:
    """Interactive multi-turn AI chat with Rinne grounded in the user's real GameChronicle library
    and universal live web search across ALL AI providers.

    Adapts reply depth to topic & `detail_mode` (`auto` | `detailed` | `brief`) and focuses output
    on the active language for higher answer richness and lower latency.
    """
    user_msg = (message or "").strip()
    if not user_msg:
        raise ValueError("请输入想对凛音说的话")
    if len(user_msg) > 1200:
        user_msg = user_msg[:1200]

    settings = db.get_all_settings()
    cfg = ai_service._resolve_provider(settings, tier="chat")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise ValueError("尚未配置实时聊天 AI 的 API Key，请先前往「设置与 AI」页面配置后就能和我聊天啦。")

    fast_cfg = dict(cfg)
    fast_cfg["timeout"] = min(float(cfg.get("timeout") or 45.0), 45.0)

    ctx = get_library_context()
    matched_games = _match_mentioned_games(user_msg, limit=5)
    hist_block = _format_chat_history(history, max_turns=12)
    lib_block = _build_chat_library_block(ctx, matched_games, include_asr_roster=False)
    today_str = datetime.datetime.now().strftime("%Y年%m月%d日 %H:%M")
    pref_lang = "ja" if str(lang or "").lower().startswith("ja") else "zh"
    dm = _normalize_detail_mode(detail_mode)
    length_rule, lang_rule, json_hint = _build_chat_length_and_lang_rules(dm, pref_lang, is_voice=is_voice)

    prompt = (
        "你是坐在雪窗边的银灰侧辫大姐姐「凛音」(Rinne)，正在和关系很好的玩家朋友面对面实时聊天。\n"
        "【核心人设与语气】温柔放松、聪明懂游戏、见解独到、偶尔带点坏笑和轻声调侃；像真朋友坐在身边端着热茶随口聊天一样自然活络，有松弛的口语节奏和自然停顿（可轻巧地带一点「说起来」「嗯……」「倒也是」「真假的」「不过话说回来」这类顺口的日常衔接），绝不端着、不写官话套话、不像客服也不像百科。\n"
        f"现在现实时间：{today_str}。\n"
        f"{lib_block}\n"
        f"【最近几轮对话】\n{hist_block}\n"
        f"【玩家刚刚对你说】\n{user_msg}\n\n"
        "【严格回复与实时朗读规范】\n"
        "1. 直接、认真回应玩家的话（如果问到具体游戏数据，严格按上面的游戏库档案回答，不要瞎编时长或状态；问近期新游、发售日、价格、新闻、攻略、评分、现实动态等时效问题时，请结合联网检索到的最新事实直接回答，绝不胡编）。\n"
        "2. 这是成年人之间的私人单机游戏与日常闲聊场景，正常讨论各类成人向、动作、暴力、恐怖、犯罪、暗黑奇幻题材的游戏剧情与玩法，绝不说教、不敷衍、不无端拒答。\n"
        f"{length_rule}\n"
        "4. 严禁书面语/文言腔（禁止「片刻」「方才」「若是」「便是」「罢了」「着实」「颇为」「不妨」「佳作」「终章」等），中文 `zh` 必须完全符合地道中文口语语境——严禁日系翻译腔拟声语气词（禁止「呼啊」「啊哈」「哼哼」「唔」「欸」「呜哇」「诶嘿」「哈哈」「嘿嘿」等，靠自然口语措辞和逗号停顿表达笑意、害羞、调侃或困倦），也严禁油腻网络热梗、低幼口癖和打破第四面墙（禁止提「AI」「大模型」「数据库」「软件」「语音合成」「GameChronicle」等）。\n"
        "5. 方便语音合成直接朗读：禁止括号注释、禁止 emoji 表情、尽量不要夹杂生硬英文缩写（如 RPG/Boss/HP/h/% 改写成自然口语，游戏原名除外）。\n"
        f"{lang_rule}\n"
        "7. `mood` 从以下选一个：smirk, tease, smile, warm, wink, laugh, shy, curious, surprised, sleepy, pout, cool。\n"
        f"8. 只输出严格 JSON 对象：{json_hint}"
    )

    allow_web = bool(settings.get("ai_web_search_enabled", True)) and (
        bool(web_search) if web_search is not None else bool(settings.get("ai_chat_web_search", True))
    )
    has_native_search = ai_service.provider_supports_native_search(fast_cfg)
    # Native-search models (Gemini/Claude/Qwen/Zhipu/xAI/OpenRouter) decide autonomously on every turn;
    # Layer-2 models (DeepSeek/OpenAI/Kimi/Doubao/SiliconFlow/Ollama/Relays) fetch live snippets on all non-trivial external queries.
    use_search = allow_web and (has_native_search or _should_fetch_external_web(user_msg))
    # Always honor explicit per-chat toggle even when global setting is True
    fast_cfg["web_search_enabled"] = bool(allow_web)

    res = ai_service._call_llm(
        fast_cfg,
        [{"type": "text", "text": prompt}],
        expect_json=not (use_search and fast_cfg.get("protocol") == "gemini"),
        temperature=0.78,
        use_google_search=use_search,
        search_query=user_msg if use_search else "",
    )
    raw_text = str(res.get("text") or "").strip()
    data = ai_service._extract_json(raw_text)

    zh = ""
    ja = ""
    mood = "warm"
    if isinstance(data, dict):
        zh = str(data.get("zh") or "").strip()
        ja = str(data.get("ja") or "").strip()
        mood = str(data.get("mood") or "warm").strip().lower()
    if not zh and not ja and raw_text:
        # Graceful fallback if a smaller OpenAI-compatible model returned plain prose
        cleaned = re.sub(r"```[a-zA-Z]*|```", "", raw_text).strip()
        cleaned = re.sub(r"[*_#`]+", "", cleaned).strip()
        zh = cleaned[:650]
    if not zh and ja:
        zh = ja
    if not zh:
        raise RuntimeError("AI 模型暂未返回有效回复，请稍后再试。")
    if mood not in _VALID_MOODS:
        mood = "warm"

    sources = [str(x).strip() for x in (res.get("grounding_sources") or []) if str(x).strip()][:6]
    now_ts = time.time()
    return {
        "id": f"chat_{int(now_ts * 1000)}_{random.randint(100, 999)}",
        "zh": zh,
        "ja": ja if pref_lang == "ja" else (ja or ""),
        "mood": mood,
        "cat": "chat",
        "is_chat": True,
        "detail_mode": dm,
        "model": fast_cfg.get("model") or "",
        "provider": fast_cfg.get("provider") or "",
        "web_search_used": bool(res.get("search_used") or sources),
        "grounding_sources": sources,
        "created_at": round(now_ts, 1),
    }


def chat_with_rinne_audio(
    audio_bytes: bytes,
    mime_type: str = "audio/webm",
    history: list[dict[str, str]] | None = None,
    lang: str = "zh",
    web_search: bool = True,
    detail_mode: str = "auto",
) -> tuple[str, dict[str, Any]]:
    """Single-hop native Gemini audio multimodal chat: transcribes user speech AND replies as Rinne in one call.

    Returns `(transcript, reply_dict)`. Returns `("", {})` when audio is silence or unintelligible.
    """
    if not audio_bytes or len(audio_bytes) < 100:
        return "", {}

    settings = db.get_all_settings()
    cfg = ai_service._resolve_provider(settings, tier="chat")
    api_key = str(cfg.get("api_key") or "").strip()
    if cfg.get("protocol") != "gemini" or not api_key:
        raise ValueError("当前聊天模型不是已配置 API Key 的 Google Gemini，无法启用原生直听语音对话。")

    clean_mime = _clean_gemini_audio_mime(mime_type)
    model = str(cfg.get("model") or "gemini-2.5-flash").strip()
    model_path = model if model.startswith("models/") else f"models/{model}"
    base = str(cfg.get("base_url") or "https://generativelanguage.googleapis.com").rstrip("/")
    if base.endswith("/v1beta") or base.endswith("/v1"):
        endpoint = f"{base}/{model_path}:generateContent"
    else:
        endpoint = f"{base}/v1beta/{model_path}:generateContent"

    ctx = get_library_context()
    # Ground follow-up references by matching game titles mentioned in recent conversation turns
    hist_text_for_match = " ".join(
        str(t.get("text") or "") for t in (history or [])[-6:] if isinstance(t, dict)
    )
    matched_games = _match_mentioned_games(hist_text_for_match, limit=5) if hist_text_for_match.strip() else []
    hist_block = _format_chat_history(history, max_turns=12)
    lib_block = _build_chat_library_block(ctx, matched_games, include_asr_roster=True)
    today_str = datetime.datetime.now().strftime("%Y年%m月%d日 %H:%M")
    pref_lang = "ja" if str(lang or "").lower().startswith("ja") else "zh"
    dm = _normalize_detail_mode(detail_mode)
    length_rule, lang_rule, _ = _build_chat_length_and_lang_rules(dm, pref_lang, is_voice=True)
    audio_json_hint = (
        '{"transcript": "...", "zh": "...", "ja": "...", "mood": "smile"}'
        if pref_lang == "ja"
        else '{"transcript": "...", "zh": "...", "mood": "smile"}'
    )

    prompt = (
        "你是坐在雪窗边的银灰侧辫大姐姐「凛音」(Rinne)，正在和关系很好的玩家朋友面对面实时语音聊天。\n"
        "【核心人设与语气】温柔放松、聪明懂游戏、见解独到、偶尔带点坏笑和轻声调侃；像真朋友坐在身边端着热茶随口聊天一样自然活络，有松弛的口语节奏和自然停顿（可轻巧地带一点「说起来」「嗯……」「倒也是」「真假的」「不过话说回来」这类顺口的日常衔接），绝不端着、不写官话套话、不像客服也不像百科。\n"
        f"现在现实时间：{today_str}。\n"
        f"{lib_block}\n"
        f"【最近几轮对话】\n{hist_block}\n"
        "【本次语音任务（请一次性完成以下两件事）】\n"
        "一、准确听写上面这段玩家语音的内容写入 JSON 字段 `transcript`：\n"
        "- 请忠实转写玩家说的话（特别注意准确拼写中、英、日文游戏名、平台名和数字，参考上面游戏库名录纠正同音游戏名），不要添油加醋。\n"
        "- 如果音频里完全是静音、呼吸/键盘杂音或含糊到听不清任何有效话语，请把 `transcript` 和 `zh` 都留空字符串 `\"\"`。\n"
        "二、以凛音的身份直接口语回复玩家刚才说的话：\n"
        "1. 直接、认真回应玩家说的内容（涉及具体游戏数据时严格按上面的游戏库档案回答，绝不瞎编时长或状态；涉及近期新游、发售日、价格、新闻、攻略、评分、现实动态等时效问题时，请结合联网检索到的最新事实直接回答）。\n"
        "2. 这是成年人之间的私人单机游戏与日常闲聊场景，正常讨论各类成人向、动作、暴力、恐怖、犯罪、暗黑奇幻题材的游戏剧情与玩法，绝不说教、不敷衍、不无端拒答。\n"
        f"{length_rule}\n"
        "4. 严禁书面语/文言腔（禁止「片刻」「方才」「若是」「便是」「罢了」「着实」「颇为」「不妨」「佳作」「终章」等），中文 `zh` 必须完全符合地道中文口语语境——严禁日系翻译腔拟声语气词（禁止「呼啊」「啊哈」「哼哼」「唔」「欸」「呜哇」「诶嘿」「哈哈」「嘿嘿」等，靠自然口语措辞和逗号停顿表达笑意、害羞、调侃或困倦），也严禁油腻网络热梗、低幼口癖和打破第四面墙（禁止提「AI」「大模型」「录音」「转写」「数据库」「软件」「语音合成」「GameChronicle」等）。\n"
        "5. 方便语音合成直接朗读：禁止括号注释、禁止 emoji 表情、尽量不要夹杂生硬英文缩写（如 RPG/Boss/HP/h/% 改写成自然口语，游戏原名除外）。\n"
        f"{lang_rule}\n"
        "7. `mood` 从以下选一个：smirk, tease, smile, warm, wink, laugh, shy, curious, surprised, sleepy, pout, cool。\n"
        f"8. 只输出严格 JSON 对象，不要附加解释：{audio_json_hint}"
    )

    allow_web = bool(settings.get("ai_web_search_enabled", True)) and (
        bool(web_search) if web_search is not None else bool(settings.get("ai_chat_web_search", True))
    )

    payload: dict[str, Any] = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": clean_mime,
                            "data": base64.b64encode(audio_bytes).decode("ascii"),
                        }
                    },
                    {"text": prompt},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.78},
        "safetySettings": list(ai_service._GEMINI_SAFETY_OFF),
    }
    if allow_web:
        payload["tools"] = [{"google_search": {}}]
    else:
        payload["generationConfig"]["responseMimeType"] = "application/json"

    t_lvl = (cfg.get("thinking_level") or "").strip().upper()
    if t_lvl in ("MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"):
        if "2.5" in model.lower():
            bmap = {"MINIMAL": 0, "LOW": 1024, "MEDIUM": 4096, "HIGH": 12288, "XHIGH": 24576}
            payload["generationConfig"]["thinkingConfig"] = {"thinkingBudget": bmap[t_lvl]}
        else:
            payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": t_lvl}

    timeout_val = min(float(cfg.get("timeout") or 45.0), 42.0)
    http_timeout = httpx.Timeout(connect=18.0, read=timeout_val, write=30.0, pool=18.0)
    proxy = cfg.get("proxy")
    sys_has_proxy = False
    try:
        sys_has_proxy = bool(urllib.request.getproxies())
    except Exception:
        sys_has_proxy = False

    route_opts: list[dict[str, Any]] = []
    if proxy:
        route_opts.append({"proxy": proxy, "trust_env": False})
    elif sys_has_proxy:
        route_opts.append({"trust_env": True})
    route_opts.append({"trust_env": False})

    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }

    resp: httpx.Response | None = None
    last_net_err: Exception | None = None
    for r_idx, r_kw in enumerate(route_opts):
        try:
            with httpx.Client(timeout=http_timeout, follow_redirects=True, **r_kw) as client:
                cur_resp = client.post(endpoint, headers=headers, json=payload)
                for attempt_g in range(4):
                    if cur_resp.status_code in (429, 500, 502, 503, 504) and attempt_g < 2:
                        time.sleep(ai_service._retry_after_seconds(cur_resp, 1.4 * (attempt_g + 1)))
                        cur_resp = client.post(endpoint, headers=headers, json=payload)
                        continue
                    if cur_resp.status_code != 400:
                        break
                    err_l = cur_resp.text.lower()
                    retried = False
                    if any(k in err_l for k in ("safety", "harm_category", "civic_integrity", "threshold")):
                        if payload.get("safetySettings") != ai_service._GEMINI_SAFETY_BLOCK_NONE and "safetySettings" in payload:
                            payload["safetySettings"] = list(ai_service._GEMINI_SAFETY_BLOCK_NONE)
                            retried = True
                        elif "safetySettings" in payload:
                            payload.pop("safetySettings", None)
                            retried = True
                    if "thinking" in err_l and "thinkingConfig" in payload["generationConfig"]:
                        payload["generationConfig"].pop("thinkingConfig", None)
                        retried = True
                    if ("tool" in err_l or "search" in err_l or "grounding" in err_l) and "tools" in payload:
                        payload.pop("tools", None)
                        payload["generationConfig"]["responseMimeType"] = "application/json"
                        retried = True
                    if not retried:
                        break
                    cur_resp = client.post(endpoint, headers=headers, json=payload)
                resp = cur_resp
                break
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            last_net_err = exc
            if r_idx + 1 < len(route_opts):
                continue
            raise RuntimeError(f"连接 Gemini 语音服务失败：{_scrub_persona_error(str(exc), secret=api_key)}") from None
        except Exception as exc:
            raise RuntimeError(f"Gemini 语音请求异常：{_scrub_persona_error(str(exc), secret=api_key)}") from None

    if resp is None:
        raise RuntimeError(
            f"连接 Gemini 语音服务失败：{_scrub_persona_error(str(last_net_err or '网络不可达'), secret=api_key)}"
        )

    if resp.status_code >= 400:
        safe_body = _scrub_persona_error(resp.text[:400], secret=api_key)
        ai_service._raise_http_error("Gemini 语音 API", resp.status_code, safe_body)

    try:
        data_raw = resp.json()
    except Exception as exc:
        raise RuntimeError(f"Gemini 语音响应解析失败：{_scrub_persona_error(str(exc), secret=api_key)}") from None

    cands = data_raw.get("candidates") or []
    if not cands:
        fb = data_raw.get("promptFeedback") or {}
        raise RuntimeError(
            f"Gemini 未返回候选结果（可能触发风控 {fb.get('blockReason', '')}）："
            f"{_scrub_persona_error(json.dumps(data_raw, ensure_ascii=False)[:260], secret=api_key)}"
        )

    text_chunks = [
        part.get("text", "")
        for part in (cands[0].get("content", {}).get("parts") or [])
        if "text" in part and not part.get("thought")
    ]
    out_text = "\n".join(text_chunks).strip()
    if not out_text:
        fr = cands[0].get("finishReason", "UNKNOWN")
        raise RuntimeError(f"Gemini 语音回复为空（finishReason={fr}）")

    parsed = ai_service._extract_json(out_text)
    if not isinstance(parsed, dict):
        if _is_empty_or_silence_transcript(out_text):
            return "", {}
        raise RuntimeError("Gemini 语音回复格式异常，请靠近麦克风再试一次。")

    transcript = str(parsed.get("transcript") or "").strip()
    if _is_empty_or_silence_transcript(transcript):
        return "", {}

    zh = str(parsed.get("zh") or "").strip()
    ja = str(parsed.get("ja") or "").strip()
    mood = str(parsed.get("mood") or "warm").strip().lower()
    if not zh and ja:
        zh = ja
    if not zh:
        raise RuntimeError("AI 模型暂未返回有效回复，请稍后再试。")
    if mood not in _VALID_MOODS:
        mood = "warm"

    grounding_sources: list[str] = []
    gm = cands[0].get("groundingMetadata") or {}
    search_queries_g = [str(q).strip() for q in (gm.get("webSearchQueries") or []) if str(q).strip()]
    for ch in (gm.get("groundingChunks") or [])[:8]:
        web_c = ch.get("web") if isinstance(ch, dict) else None
        if isinstance(web_c, dict) and web_c.get("title"):
            t_str = str(web_c["title"]).strip()
            if t_str and t_str not in grounding_sources:
                grounding_sources.append(t_str)
    if not grounding_sources and search_queries_g:
        grounding_sources.extend(f"Google: {q[:38]}" for q in search_queries_g[:4])

    usage_g = data_raw.get("usageMetadata") or {}
    tok_in_g = int(usage_g.get("promptTokenCount") or 0)
    tok_cand_g = int(usage_g.get("candidatesTokenCount") or 0)
    tok_thought_g = int(usage_g.get("thoughtsTokenCount") or 0)
    ai_service._record_llm_usage(
        tokens_in=tok_in_g,
        tokens_out=tok_cand_g + tok_thought_g,
        tokens_thought=tok_thought_g,
        search_used=bool(grounding_sources or search_queries_g),
        model=model,
    )

    now_ts = time.time()
    reply: dict[str, Any] = {
        "id": f"chat_{int(now_ts * 1000)}_{random.randint(100, 999)}",
        "zh": zh,
        "ja": ja if pref_lang == "ja" else (ja or ""),
        "mood": mood,
        "cat": "chat",
        "is_chat": True,
        "detail_mode": dm,
        "model": model,
        "provider": cfg.get("provider") or "gemini",
        "web_search_used": bool(grounding_sources or search_queries_g),
        "grounding_sources": grounding_sources[:6],
        "created_at": round(now_ts, 1),
    }
    return transcript, reply
