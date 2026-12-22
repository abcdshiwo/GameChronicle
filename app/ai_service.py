"""Dual-tier Multimodal AI Service (Google Gemini Native & OpenAI-Compatible).

Supports:
1. Per-session adventure log summarization (with 2x2 contact sheet packing so even
   100+ frames from a 20s-interval session cost pennies!).
2. Full-game review essays ("小作文") across 4 styles combining all sessions + highlights.
3. Steam-Replay-Strip-style period quote & narrative commentary.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import httpx

from app import capture, db, review_research, web_search
from app.config import DATA_DIR, SCREENSHOTS_DIR, STATUS_LABELS

REVIEW_STYLES = {
    "deep": {
        "label": "深度长评",
        "instruction": (
            "写一篇 1000~2000 字的深度游戏评测（类似高质量独立玩家专栏 / 资深编辑深度评测风格）。"
            "要求：有吸引人的标题、清晰的 Markdown 小标题分层（建议覆盖：初见印象与画面美术表现、操作手感与战斗/核心玩法拆解、关卡节奏与演出配乐、游玩高光与遗憾不足、适合人群与总结），"
            "把「本地截图看到的画面与个人历程」和「手感/战斗系统/业界共识」自然融合，言之有物，避免干巴巴的看图说话或空泛官腔。"
        ),
    },
    "short": {
        "label": "群聊安利短评",
        "instruction": (
            "写一篇 250~450 字的短评（适合直接发 QQ/微信群聊、朋友圈或小红书）。"
            "要求：节奏明快、真诚接地气、开头一句定调，既点出画面/氛围亮点，也直击手感、玩法爽点和劝退痛点，结尾给出一句话购买/入坑建议。"
        ),
    },
    "sharp": {
        "label": "毒舌锐评",
        "instruction": (
            "写一篇 550~1000 字的老玩家毒舌锐评。"
            "要求：观点鲜明、辛辣幽默、拒绝端水；夸就夸到设计点子上（画面、手感、机制亮点），骂就直戳核心痛点（数值、镜头、重复度、节奏崩坏等），"
            "语言有网感但不过度玩烂梗，读起来痛快过瘾。"
        ),
    },
    "memoir": {
        "label": "温情回忆录",
        "instruction": (
            "写一篇 750~1450 字的第一人称私人游戏回忆录（类似翻看自己的旅行相册与冒险日记）。"
            "要求：按游玩时间线串起从初见、沉迷、卡关/破防到难忘高光瞬间的真实体验，兼顾画面记忆与操作沉浸感、音乐情绪余韵，温柔细腻。"
        ),
    },
}


def _build_review_synthesis_guidelines(
    include_images: bool,
    include_web_reviews: bool,
    has_dossier: bool,
    using_google_search: bool,
) -> str:
    """Build explicit prompt-injection rules separating visual screenshot evidence from non-visual gameplay critiques."""
    lines = ["【评测信息分工与多维融合原则（重要）】"]
    if include_images:
        lines.append(
            "1. 本地截图与视觉档案的价值定位：静态截图最直观、最可靠地呈现「画面细节、美术风格、光影与色彩构图、场景地貌、角色/Boss 造型、UI 质感，以及玩家真实打到的关卡与高光瞬间」。写美术、氛围与旅程细节时请紧扣画面真实所见。"
        )
    if include_web_reviews:
        src_hint = []
        if has_dossier:
            src_hint.append("下方【网上专业评测与玩家口碑档案】")
        if using_google_search:
            src_hint.append("联网检索 IGN / Famitsu / GameSpot / Edge / Metacritic / OpenCritic / Steam 高赞长评等权威评价")
        src_hint.append("你对该作品的可靠专业认知")
        lines.append(
            "2. 补全截图看不到的隐性维度：静态画面无法直接展现「操作手感与打击反馈、按键响应与动作帧节奏、战斗系统深层循环与 Build 构筑、关卡/探索节奏、难度曲线、音效与配乐表现、后期重复度与长线耐玩度」。"
            f"请务必结合{'、'.join(src_hint)}，专业、具体地补齐这些核心游玩维度，绝不要把评测写成干巴巴的「看图说话」。"
        )
        lines.append(
            "3. 自然融合与底线约束："
            "（a）将专业系统拆解、外界口碑共识与玩家本人的截图/游玩记录融为一体，使用自然的专栏或玩家第一人称口吻，严禁生硬出现「根据维基百科/根据网上资料显示」等百科搬运腔；"
            "（b）若玩家本人的笔记、评分或补充要求与主流网评有分歧，以玩家主观感受为主，可自然做对比点评（例如「虽说外界普遍盛赞……但实际打下来……」）；"
            "（c）不要替玩家编造未在截图/日志中体现的虚假个人奇遇，也不要把网上的别人显卡跑分冒充为玩家本机实测 FPS（引用业界普遍优化口碑时需明确区分）。"
        )
    else:
        lines.append(
            "2. 本次未开启联网评测补充：请重点立足上方玩家的游玩记录、笔记、性能实测与截图画面进行点评。"
        )
    return "\n".join(lines)


def _evenly_sample(items: list[Any], limit: int) -> list[Any]:
    if limit <= 0 or len(items) <= limit:
        return items
    if limit == 1:
        return [items[0]]
    step = (len(items) - 1) / float(limit - 1)
    idxs = sorted({int(round(i * step)) for i in range(limit)})
    return [items[i] for i in idxs]


def _format_perf_lines(perf: dict[str, Any] | None) -> list[str]:
    """Format zero-injection hardware & ETW FPS telemetry into grounded prompt facts."""
    if not isinstance(perf, dict) or not perf:
        return []
    out: list[str] = []
    if perf.get("gpu_name"):
        out.append(f"- 显卡设备：{perf['gpu_name']}")
    if perf.get("sessions_sampled"):
        out.append(f"- 实测覆盖会话：{perf['sessions_sampled']} 次 PC 游玩会话")
    if perf.get("fps_avg"):
        fps_str = f"平均 {perf['fps_avg']} FPS"
        if perf.get("fps_1low"):
            fps_str += f"，1% Low {perf['fps_1low']} FPS"
        if perf.get("fps_01low"):
            fps_str += f"，0.1% Low {perf['fps_01low']} FPS"
        if perf.get("stutter_count") is not None:
            fps_str += f"，累计检测到明显卡顿 {perf['stutter_count']} 次"
        out.append(f"- 帧率实测（Windows ETW 零注入采集）：{fps_str}")
    gpu_parts: list[str] = []
    if perf.get("gpu_util_avg") is not None:
        gpu_parts.append(f"平均占用 {perf['gpu_util_avg']}%")
    if perf.get("gpu_temp_max") is not None:
        gpu_parts.append(f"峰值温度 {perf['gpu_temp_max']}℃")
    if perf.get("gpu_power_avg_w") is not None:
        gpu_parts.append(f"平均功耗 {perf['gpu_power_avg_w']}W")
    if gpu_parts:
        out.append(f"- 显卡负载与温控：{'，'.join(gpu_parts)}")
    if perf.get("gpu_vram_max_mb") is not None:
        tot_vram = perf.get("gpu_vram_total_mb") or 0
        vram_str = f"{perf['gpu_vram_max_mb']} MB / {tot_vram} MB" if tot_vram else f"{perf['gpu_vram_max_mb']} MB"
        out.append(f"- 显存占用峰值：{vram_str}")
    sys_parts: list[str] = []
    if perf.get("cpu_avg_pct") is not None:
        sys_parts.append(f"系统 CPU 平均占用 {perf['cpu_avg_pct']}%")
    if perf.get("ram_max_gb") is not None:
        tot_ram = perf.get("ram_total_gb") or 0
        sys_parts.append(
            f"内存峰值 {perf['ram_max_gb']} / {tot_ram} GB" if tot_ram else f"内存峰值 {perf['ram_max_gb']} GB"
        )
    if sys_parts:
        out.append(f"- 系统资源占用：{'，'.join(sys_parts)}")
    return out


def _run_map_reduce_visual_digest(
    game_name: str,
    shot_items: list[dict[str, Any]],
    settings: dict[str, Any],
    cache_key: str,
    game_id: int | None = None,
    progress_cb: Callable[[int, str], None] | None = None,
    max_frames: int = 288,
    batch_frames: int = 48,
) -> dict[str, Any]:
    """Map phase: scan up to 288 chronological frames in batches via fast Vision model and cache in SQLite."""
    cached = db.get_visual_digest(cache_key)
    if cached and cached.get("digest_text"):
        if progress_cb:
            progress_cb(
                78,
                f"命中深度看图缓存（已提取 {cached.get('shot_count', len(shot_items))} 帧视觉档案），直接进入写作...",
            )
        return {
            "digest_text": str(cached["digest_text"]),
            "frames_analyzed": int(cached.get("shot_count") or len(shot_items)),
            "batches_count": len(cached.get("batches") or []),
            "cached": True,
            "tokens_in": 0,
            "tokens_out": 0,
        }

    vision_cfg = _resolve_provider(settings, tier="vision")
    sampled = _evenly_sample(shot_items, max_frames)
    if not sampled:
        return {
            "digest_text": "",
            "frames_analyzed": 0,
            "batches_count": 0,
            "cached": False,
            "tokens_in": 0,
            "tokens_out": 0,
        }

    num_batches = max(1, math.ceil(len(sampled) / float(batch_frames)))
    per_batch = math.ceil(len(sampled) / float(num_batches))
    chunks = [sampled[i : i + per_batch] for i in range(0, len(sampled), per_batch)]
    num_batches = len(chunks)

    batch_results_map: dict[int, str] = {}
    total_in = 0
    total_out = 0
    frames_read = 0
    all_ok = True
    last_err: Exception | None = None
    eff_workers = max(1, min(4, num_batches))

    def _run_visual_batch(b_idx: int, chunk: list[dict[str, Any]]) -> tuple[int, str, int, int, int]:
        sheet_input = [
            {"id": it["id"], "path": it["path"], "label": it.get("label") or ""}
            for it in chunk
        ]
        sheets = capture.build_contact_sheets(sheet_input, cell_size=(640, 360), jpeg_quality=80)
        if not sheets:
            return b_idx, "", 0, 0, 0

        span_a = (chunk[0].get("captured_at") or chunk[0].get("label") or "")[:16]
        span_b = (chunk[-1].get("captured_at") or chunk[-1].get("label") or "")[:16]
        captions = [f"「{it['caption']}」" for it in chunk if it.get("caption")]
        cap_hint = f"\n玩家本阶段截图备注：{'；'.join(captions[:8])}" if captions else ""

        p_parts: list[dict[str, Any]] = [
            {
                "type": "text",
                "text": (
                    f"你是游戏视觉档案整理员。下面是玩家游玩《{game_name}》按时间顺序的第 {b_idx}/{num_batches} 阶段画面"
                    f"（时间段：{span_a} ~ {span_b}，共 {len(chunk)} 帧，已拼成 {len(sheets)} 组 2×2 拼图）。{cap_hint}\n"
                    "请仔细观察所有格子里的真实画面细节，输出一份 220~380 字的高密度中文观察笔记（纯文本分点，不要 Markdown 标题），涵盖：\n"
                    "1. 场景与美术：本阶段去了哪些具体地图/地貌/建筑、光影与美术风格变化；\n"
                    "2. 玩法与系统：可见的战斗机制、Boss/敌人、装备/技能/UI数值/建造或探索交互；\n"
                    "3. 剧情与高光：过场演出、NPC 对话、明显的情绪高潮、胜负结算或有趣/痛点瞬间。\n"
                    "严禁脑补或编造截图中没有出现的具体细节，只记录画面真实呈现的内容。"
                ),
            }
        ]
        used_in_batch = 0
        for s_idx, (jpg_bytes, used) in enumerate(sheets, 1):
            p_parts.append({"type": "text", "text": f"第 {s_idx}/{len(sheets)} 组 2×2 拼图："})
            p_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})
            used_in_batch += len(used)

        res = _call_llm(vision_cfg, p_parts, expect_json=False, temperature=0.35)
        txt = (res.get("text") or "").strip()
        tin = int(res.get("tokens_in") or 0)
        tout = int(res.get("tokens_out") or 0)
        formatted = f"【第 {b_idx}/{num_batches} 阶段视觉档案（{span_a} ~ {span_b}，{used_in_batch} 帧）】\n{txt}" if txt else ""
        return b_idx, formatted, used_in_batch if txt else 0, tin, tout

    if progress_cb:
        progress_cb(
            10,
            f"深度分批看图（{eff_workers}路并发）：共 {num_batches} 批 / {len(sampled)} 帧...",
        )

    done_b = 0
    with ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-vis-digest") as ex:
        futs = {ex.submit(_run_visual_batch, b_idx, chunk): b_idx for b_idx, chunk in enumerate(chunks, 1)}
        for fut in as_completed(futs):
            done_b += 1
            try:
                b_idx, formatted, used_n, tin, tout = fut.result()
                total_in += tin
                total_out += tout
                if formatted:
                    frames_read += used_n
                    batch_results_map[b_idx] = formatted
            except Exception as exc:
                all_ok = False
                last_err = exc
            if progress_cb:
                pct = 10 + int(done_b * 68 / max(1, num_batches))
                progress_cb(pct, f"深度分批看图（{eff_workers}路并发）已完成 {done_b}/{num_batches} 批...")

    batch_texts = [batch_results_map[i] for i in sorted(batch_results_map)]

    if not batch_texts and last_err is not None:
        raise last_err

    combined = "\n\n".join(batch_texts).strip()
    if combined and all_ok:
        db.set_visual_digest(
            cache_key=cache_key,
            game_id=game_id,
            shot_count=frames_read or len(sampled),
            digest_text=combined,
            batches=batch_texts,
            model_used=vision_cfg["model"],
        )
    if progress_cb:
        progress_cb(
            80,
            f"已完成 {len(batch_texts)}/{num_batches} 批深度读图（共 {frames_read or len(sampled)} 帧），准备撰写评测...",
        )
    return {
        "digest_text": combined,
        "frames_analyzed": frames_read or len(sampled),
        "batches_count": len(batch_texts),
        "cached": False,
        "tokens_in": total_in,
        "tokens_out": total_out,
    }


def _extract_json(text: str) -> dict[str, Any] | None:
    if not text:
        return None
    cleaned = text.strip()
    decoder = json.JSONDecoder()

    # 1. Direct parse
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass

    # 2. Check all fenced markdown blocks (preferring ```json blocks first)
    fences = re.findall(r"```(json)?\s*([\s\S]*?)```", cleaned, re.IGNORECASE)
    fences.sort(key=lambda pair: 0 if pair[0] else 1)
    for _lang, block in fences:
        blk = block.strip()
        try:
            obj = json.loads(blk)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass

    # 3. Fallback: scan `{` positions with raw_decode (handles trailing prose, inner backticks, extra braces)
    pos = cleaned.find("{")
    while pos != -1:
        try:
            obj, _end = decoder.raw_decode(cleaned, pos)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
        pos = cleaned.find("{", pos + 1)
    return None


def _normalize_proxy_url(raw: Any) -> str | None:
    p = str(raw or "").strip()
    if not p:
        return None
    if "://" not in p:
        p = f"http://{p}"
    return p


def _sleep_cancelable(seconds: float, cancel_event: Any = None) -> None:
    if seconds <= 0:
        return
    if cancel_event is not None and hasattr(cancel_event, "wait"):
        if cancel_event.wait(seconds):
            from app.task_manager import TaskCancelledError
            raise TaskCancelledError("AI 任务已撤销")
    else:
        time.sleep(seconds)


def _is_non_retryable_ai_error(exc: Exception) -> bool:
    msg = str(exc or "")
    return any(tok in msg for tok in ("鉴权失败", "(401)", "(403)", "API Key", "尚未配置"))


def _retry_after_seconds(resp: httpx.Response, default_sec: float) -> float:
    try:
        ra = float(resp.headers.get("retry-after") or 0)
        if ra > 0:
            return min(8.0, max(0.5, ra))
    except Exception:
        pass
    return default_sec


AI_PROVIDERS: dict[str, dict[str, Any]] = {
    "gemini": {
        "label": "Google Gemini（原生 API）",
        "protocol": "gemini",
        "default_base_url": "https://generativelanguage.googleapis.com",
        "default_vision_model": "gemini-4-hydrogen",
        "default_writer_model": "gemini-4-neon",
        "default_chat_model": "gemini-2.5-flash",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "https://aistudio.google.com/app/apikey",
        "api_key_label": "Google AI Studio 获取 Key",
        "curated_models": [
            {"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen", "desc": "快速全能多模态，日常看图推荐", "vision": True, "reasoning": True},
            {"id": "gemini-4-neon", "name": "Gemini 4 Neon", "desc": "强跨模态理解与长文写作", "vision": True, "reasoning": True},
            {"id": "gemini-4-carbon", "name": "Gemini 4 Carbon", "desc": "旗舰深度推理写作", "vision": True, "reasoning": True},
            {"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash", "desc": "极速低成本多模态", "vision": True, "reasoning": True},
            {"id": "gemini-2.5-pro", "name": "Gemini 2.5 Pro", "desc": "强推理与长文生成", "vision": True, "reasoning": True},
            {"id": "gemini-2.5-flash", "name": "Gemini 2.5 Flash", "desc": "均衡性价比多模态", "vision": True, "reasoning": True},
        ],
    },
    "openai": {
        "label": "OpenAI / GPT（官方 & 兼容）",
        "protocol": "openai",
        "default_base_url": "https://api.openai.com/v1",
        "default_vision_model": "gpt-4o",
        "default_writer_model": "gpt-5",
        "default_chat_model": "gpt-4.1-mini",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "https://platform.openai.com/api-keys",
        "api_key_label": "OpenAI 控制台获取 Key",
        "curated_models": [
            {"id": "gpt-5", "name": "GPT-5", "desc": "旗舰多模态与深度写作", "vision": True, "reasoning": True},
            {"id": "gpt-5-mini", "name": "GPT-5 mini", "desc": "高性价比多模态", "vision": True, "reasoning": True},
            {"id": "gpt-4.1", "name": "GPT-4.1", "desc": "长上下文稳定精准", "vision": True, "reasoning": False},
            {"id": "gpt-4.1-mini", "name": "GPT-4.1 mini", "desc": "快速低成本", "vision": True, "reasoning": False},
            {"id": "gpt-4o", "name": "GPT-4o", "desc": "经典全能视觉模型", "vision": True, "reasoning": False},
            {"id": "gpt-4o-mini", "name": "GPT-4o mini", "desc": "轻量高性价比视觉", "vision": True, "reasoning": False},
            {"id": "o3", "name": "OpenAI o3", "desc": "强深度推理", "vision": True, "reasoning": True},
            {"id": "o4-mini", "name": "OpenAI o4-mini", "desc": "快速视觉推理", "vision": True, "reasoning": True},
        ],
    },
    "anthropic": {
        "label": "Anthropic Claude（原生 API）",
        "protocol": "anthropic",
        "default_base_url": "https://api.anthropic.com",
        "default_vision_model": "claude-sonnet-4-5",
        "default_writer_model": "claude-opus-4-1",
        "default_chat_model": "claude-sonnet-4-5",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "https://console.anthropic.com/settings/keys",
        "api_key_label": "Anthropic 控制台获取 Key",
        "curated_models": [
            {"id": "claude-opus-4-1", "name": "Claude Opus 4.1", "desc": "顶级文笔与深度长评", "vision": True, "reasoning": True},
            {"id": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5", "desc": "文笔细腻、看图与速度俱佳", "vision": True, "reasoning": True},
            {"id": "claude-sonnet-4-20250514", "name": "Claude Sonnet 4", "desc": "均衡多模态与长文写作", "vision": True, "reasoning": True},
            {"id": "claude-3-7-sonnet-latest", "name": "Claude 3.7 Sonnet", "desc": "混合思考与优质写作", "vision": True, "reasoning": True},
            {"id": "claude-3-5-sonnet-latest", "name": "Claude 3.5 Sonnet", "desc": "经典口碑写作视觉模型", "vision": True, "reasoning": False},
            {"id": "claude-3-5-haiku-latest", "name": "Claude 3.5 Haiku", "desc": "极速低成本", "vision": True, "reasoning": False},
        ],
    },
    "deepseek": {
        "label": "DeepSeek 深度求索",
        "protocol": "openai",
        "default_base_url": "https://api.deepseek.com/v1",
        "default_vision_model": "deepseek-chat",
        "default_writer_model": "deepseek-reasoner",
        "default_chat_model": "deepseek-chat",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://platform.deepseek.com/api_keys",
        "api_key_label": "DeepSeek 开放平台获取 Key",
        "curated_models": [
            {"id": "deepseek-chat", "name": "DeepSeek-V3 (Chat)", "desc": "中文文笔极佳、极低成本（纯文本，写作/分类强推）", "vision": False, "reasoning": False},
            {"id": "deepseek-reasoner", "name": "DeepSeek-R1 (Reasoner)", "desc": "深度推理长评（纯文本）", "vision": False, "reasoning": True},
        ],
    },
    "qwen": {
        "label": "通义千问 Qwen（阿里云 DashScope）",
        "protocol": "openai",
        "default_base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "default_vision_model": "qwen-vl-max",
        "default_writer_model": "qwen-max",
        "default_chat_model": "qwen-plus",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://bailian.console.aliyun.com/?apiKey=1#/api-key",
        "api_key_label": "阿里云百炼获取 Key",
        "curated_models": [
            {"id": "qwen-vl-max", "name": "Qwen-VL-Max", "desc": "旗舰中文视觉理解", "vision": True, "reasoning": False},
            {"id": "qwen-vl-plus", "name": "Qwen-VL-Plus", "desc": "高性价比视觉理解", "vision": True, "reasoning": False},
            {"id": "qwen-max", "name": "Qwen-Max", "desc": "通义旗舰中文写作", "vision": False, "reasoning": False},
            {"id": "qwen-plus", "name": "Qwen-Plus", "desc": "均衡中文长文模型", "vision": False, "reasoning": False},
            {"id": "qwq-plus", "name": "QwQ-Plus", "desc": "通义深度推理模型", "vision": False, "reasoning": True},
        ],
    },
    "moonshot": {
        "label": "月之暗面 Kimi (Moonshot)",
        "protocol": "openai",
        "default_base_url": "https://api.moonshot.cn/v1",
        "default_vision_model": "moonshot-v1-32k-vision-preview",
        "default_writer_model": "kimi-k2-0711-preview",
        "default_chat_model": "kimi-k2-0711-preview",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://platform.moonshot.cn/console/api-keys",
        "api_key_label": "Kimi 开放平台获取 Key",
        "curated_models": [
            {"id": "kimi-k2-0711-preview", "name": "Kimi K2", "desc": "旗舰中文长文与游戏评测", "vision": False, "reasoning": False},
            {"id": "moonshot-v1-32k-vision-preview", "name": "Moonshot Vision 32K", "desc": "多图视觉理解", "vision": True, "reasoning": False},
            {"id": "moonshot-v1-8k-vision-preview", "name": "Moonshot Vision 8K", "desc": "轻量视觉理解", "vision": True, "reasoning": False},
        ],
    },
    "zhipu": {
        "label": "智谱 GLM（BigModel）",
        "protocol": "openai",
        "default_base_url": "https://open.bigmodel.cn/api/paas/v4",
        "default_vision_model": "glm-4v-plus",
        "default_writer_model": "glm-4-plus",
        "default_chat_model": "glm-4-plus",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
        "api_key_label": "智谱 BigModel 获取 Key",
        "curated_models": [
            {"id": "glm-4v-plus", "name": "GLM-4V-Plus", "desc": "多图视觉理解", "vision": True, "reasoning": False},
            {"id": "glm-4v-flash", "name": "GLM-4V-Flash", "desc": "免费/极速视觉模型", "vision": True, "reasoning": False},
            {"id": "glm-4-plus", "name": "GLM-4-Plus", "desc": "旗舰中文写作", "vision": False, "reasoning": False},
            {"id": "glm-z1-air", "name": "GLM-Z1-Air", "desc": "高性价比推理", "vision": False, "reasoning": True},
        ],
    },
    "doubao": {
        "label": "火山方舟 / 豆包（字节跳动）",
        "protocol": "openai",
        "default_base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "default_vision_model": "doubao-1-5-vision-pro-32k-250115",
        "default_writer_model": "doubao-1-5-pro-32k-250115",
        "default_chat_model": "doubao-1-5-pro-32k-250115",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
        "api_key_label": "火山方舟获取 Key",
        "curated_models": [
            {"id": "doubao-1-5-vision-pro-32k-250115", "name": "豆包 1.5 Vision Pro", "desc": "多模态看图", "vision": True, "reasoning": False},
            {"id": "doubao-1-5-pro-32k-250115", "name": "豆包 1.5 Pro", "desc": "高性价比中文长文", "vision": False, "reasoning": False},
            {"id": "deepseek-r1-250120", "name": "方舟 DeepSeek-R1", "desc": "深度推理", "vision": False, "reasoning": True},
        ],
    },
    "siliconflow": {
        "label": "硅基流动 SiliconFlow（多模型聚合）",
        "protocol": "openai",
        "default_base_url": "https://api.siliconflow.cn/v1",
        "default_vision_model": "Qwen/Qwen2.5-VL-72B-Instruct",
        "default_writer_model": "deepseek-ai/DeepSeek-V3",
        "default_chat_model": "deepseek-ai/DeepSeek-V3",
        "requires_key": True,
        "supports_thinking": False,
        "api_key_url": "https://cloud.siliconflow.cn/account/ak",
        "api_key_label": "硅基流动获取 Key",
        "curated_models": [
            {"id": "Qwen/Qwen2.5-VL-72B-Instruct", "name": "Qwen2.5-VL-72B", "desc": "强开源视觉模型", "vision": True, "reasoning": False},
            {"id": "deepseek-ai/DeepSeek-V3", "name": "DeepSeek-V3", "desc": "高性价比中文写作", "vision": False, "reasoning": False},
            {"id": "deepseek-ai/DeepSeek-R1", "name": "DeepSeek-R1", "desc": "深度推理", "vision": False, "reasoning": True},
        ],
    },
    "openrouter": {
        "label": "OpenRouter（聚合 GPT / Claude / Gemini / DeepSeek）",
        "protocol": "openai",
        "default_base_url": "https://openrouter.ai/api/v1",
        "default_vision_model": "google/gemini-2.5-flash",
        "default_writer_model": "anthropic/claude-sonnet-4",
        "default_chat_model": "google/gemini-2.5-flash",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "https://openrouter.ai/settings/keys",
        "api_key_label": "OpenRouter 获取 Key",
        "curated_models": [
            {"id": "anthropic/claude-sonnet-4", "name": "Claude Sonnet 4", "desc": "顶级文笔 + 视觉", "vision": True, "reasoning": True},
            {"id": "openai/gpt-4o", "name": "GPT-4o", "desc": "全能多模态", "vision": True, "reasoning": False},
            {"id": "google/gemini-2.5-flash", "name": "Gemini 2.5 Flash", "desc": "高速性价比视觉", "vision": True, "reasoning": True},
            {"id": "deepseek/deepseek-chat-v3-0324", "name": "DeepSeek V3", "desc": "高性价比中文长文", "vision": False, "reasoning": False},
            {"id": "deepseek/deepseek-r1", "name": "DeepSeek R1", "desc": "深度推理", "vision": False, "reasoning": True},
        ],
    },
    "xai": {
        "label": "xAI Grok",
        "protocol": "openai",
        "default_base_url": "https://api.x.ai/v1",
        "default_vision_model": "grok-2-vision-1212",
        "default_writer_model": "grok-3",
        "default_chat_model": "grok-3-mini",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "https://console.x.ai/",
        "api_key_label": "xAI 控制台获取 Key",
        "curated_models": [
            {"id": "grok-3", "name": "Grok 3", "desc": "旗舰写作与锐评", "vision": False, "reasoning": True},
            {"id": "grok-3-mini", "name": "Grok 3 mini", "desc": "快速低成本推理", "vision": False, "reasoning": True},
            {"id": "grok-2-vision-1212", "name": "Grok 2 Vision", "desc": "多模态看图", "vision": True, "reasoning": False},
        ],
    },
    "ollama": {
        "label": "Ollama / LM Studio（本地模型，免 Key）",
        "protocol": "openai",
        "default_base_url": "http://127.0.0.1:11434/v1",
        "default_vision_model": "qwen2.5vl:7b",
        "default_writer_model": "qwen2.5:14b",
        "default_chat_model": "qwen2.5:14b",
        "requires_key": False,
        "supports_thinking": False,
        "api_key_url": "https://ollama.com/download",
        "api_key_label": "本地免 Key · 下载 Ollama",
        "curated_models": [
            {"id": "qwen2.5vl:7b", "name": "Qwen2.5-VL 7B", "desc": "本地多模态视觉", "vision": True, "reasoning": False},
            {"id": "gemma3:12b", "name": "Gemma 3 12B", "desc": "本地视觉与文本", "vision": True, "reasoning": False},
            {"id": "deepseek-r1:14b", "name": "DeepSeek-R1 14B", "desc": "本地深度推理", "vision": False, "reasoning": True},
            {"id": "qwen2.5:14b", "name": "Qwen2.5 14B", "desc": "本地中文写作", "vision": False, "reasoning": False},
        ],
    },
    "openai_compat": {
        "label": "自定义 OpenAI 兼容中转站",
        "protocol": "openai",
        "default_base_url": "https://api.openai.com/v1",
        "default_vision_model": "gpt-4o",
        "default_writer_model": "claude-sonnet-4-5",
        "default_chat_model": "deepseek-chat",
        "requires_key": True,
        "supports_thinking": True,
        "api_key_url": "",
        "api_key_label": "",
        "curated_models": [
            {"id": "gpt-4o", "name": "GPT-4o", "desc": "通用视觉与对话", "vision": True, "reasoning": False},
            {"id": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5", "desc": "长文评测推荐", "vision": True, "reasoning": True},
            {"id": "deepseek-chat", "name": "DeepSeek-V3", "desc": "中文高性价比", "vision": False, "reasoning": False},
            {"id": "gemini-2.5-flash", "name": "Gemini 2.5 Flash", "desc": "极速多模态", "vision": True, "reasoning": True},
        ],
    },
}


def get_ai_providers_meta() -> dict[str, Any]:
    return {
        k: {
            "id": k,
            "label": v["label"],
            "protocol": v["protocol"],
            "default_base_url": v["default_base_url"],
            "default_vision_model": v["default_vision_model"],
            "default_writer_model": v["default_writer_model"],
            "default_chat_model": v.get("default_chat_model", v["default_vision_model"]),
            "requires_key": v["requires_key"],
            "supports_thinking": v["supports_thinking"],
            "api_key_url": v.get("api_key_url", ""),
            "api_key_label": v.get("api_key_label", ""),
            "curated_models": v["curated_models"],
        }
        for k, v in AI_PROVIDERS.items()
    }


def _openai_endpoint(base_url: str, suffix: str) -> str:
    """Build OpenAI-compatible URL without duplicating /v1 or breaking /v3, /v4, /compatible-mode/v1."""
    b = base_url.rstrip("/")
    suf = suffix.lstrip("/")
    if b.endswith("/chat/completions"):
        b = b[: -len("/chat/completions")]
    elif b.endswith("/models"):
        b = b[: -len("/models")]
    if re.search(r"/v\d+(?:alpha|beta)?$", b, re.IGNORECASE) or "/compatible-mode/" in b.lower():
        return f"{b}/{suf}"
    return f"{b}/v1/{suf}"


def _anthropic_endpoint(base_url: str, suffix: str) -> str:
    b = base_url.rstrip("/")
    suf = suffix.lstrip("/")
    if b.endswith("/messages"):
        b = b[: -len("/messages")]
    if re.search(r"/v\d+$", b, re.IGNORECASE):
        return f"{b}/{suf}"
    return f"{b}/v1/{suf}"


def _infer_model_caps(model_id: str, provider: str = "") -> tuple[bool, bool]:
    ml = model_id.lower()
    is_reasoning = any(k in ml for k in ("reasoner", "deepseek-r1", "-r1", "thinking", "qwq", "o1", "o3", "o4", "gpt-5", "claude-opus-4", "claude-sonnet-4", "claude-3-7", "gemini-4", "gemini-3", "gemini-2.5", "grok-3", "glm-z1"))
    if provider == "deepseek" and not any(k in ml for k in ("vl", "vision")):
        is_vision = False
    elif any(k in ml for k in ("vl", "vision", "4o", "gpt-4.1", "gpt-5", "o3", "o4", "claude-3", "claude-4", "claude-sonnet-4", "claude-opus-4", "gemini", "gemma3", "gemma-3", "llava", "pixtral", "minicpm-v", "internvl", "glm-4v", "doubao-1-5-vision")):
        is_vision = True
    else:
        is_vision = False
    return is_vision, is_reasoning


def _resolve_provider(settings: dict[str, Any], tier: str = "vision") -> dict[str, Any]:
    base_provider = (settings.get("ai_provider_type") or "gemini").strip().lower()
    base_key = (settings.get("ai_api_key") or "").strip()
    base_url = (settings.get("ai_base_url") or "").strip()
    proxy = _normalize_proxy_url(settings.get("ai_proxy"))
    try:
        raw_t = float(settings.get("ai_timeout_seconds") or 180)
        timeout = max(15.0, min(600.0, raw_t))
    except Exception:
        timeout = 180.0

    if tier == "writer":
        explicit_wp = (settings.get("ai_writer_provider_type") or "").strip().lower()
        provider = explicit_wp or base_provider
        pmeta = AI_PROVIDERS.get(provider, AI_PROVIDERS["openai_compat"])
        explicit_wk = (settings.get("ai_writer_api_key") or "").strip()
        if not pmeta.get("requires_key", True):
            api_key = explicit_wk
        elif explicit_wk:
            api_key = explicit_wk
        elif not explicit_wp or explicit_wp == base_provider:
            api_key = base_key
        else:
            api_key = ""
        explicit_wu = (settings.get("ai_writer_base_url") or "").strip()
        url = explicit_wu or (pmeta["default_base_url"] if explicit_wp and explicit_wp != base_provider else base_url)
        explicit_wm = (settings.get("ai_writer_model") or "").strip()
        if explicit_wm:
            model = explicit_wm
        elif explicit_wp and explicit_wp != base_provider:
            model = pmeta["default_writer_model"]
        else:
            model = (settings.get("ai_vision_model") or pmeta["default_writer_model"]).strip()
        thinking = str(settings.get("ai_writer_thinking_level") or "").strip().upper()
    elif tier == "chat":
        explicit_cp = (settings.get("ai_chat_provider_type") or "").strip().lower()
        provider = explicit_cp or base_provider
        pmeta = AI_PROVIDERS.get(provider, AI_PROVIDERS["openai_compat"])
        explicit_ck = (settings.get("ai_chat_api_key") or "").strip()
        if not pmeta.get("requires_key", True):
            api_key = explicit_ck
        elif explicit_ck:
            api_key = explicit_ck
        elif not explicit_cp or explicit_cp == base_provider:
            api_key = base_key
        else:
            api_key = ""
        explicit_cu = (settings.get("ai_chat_base_url") or "").strip()
        url = explicit_cu or (pmeta["default_base_url"] if explicit_cp and explicit_cp != base_provider else base_url)
        explicit_cm = (settings.get("ai_chat_model") or "").strip()
        if explicit_cm:
            model = explicit_cm
        elif explicit_cp and explicit_cp != base_provider:
            model = pmeta.get("default_chat_model") or pmeta["default_vision_model"]
        else:
            model = (settings.get("ai_vision_model") or pmeta.get("default_chat_model") or pmeta["default_vision_model"]).strip()
        raw_chat_think = settings.get("ai_chat_thinking_level")
        thinking = str("LOW" if raw_chat_think is None else raw_chat_think).strip().upper()
    else:
        provider = base_provider
        api_key = base_key
        pmeta = AI_PROVIDERS.get(provider, AI_PROVIDERS["openai_compat"])
        url = base_url
        model = (settings.get("ai_vision_model") or pmeta["default_vision_model"]).strip()
        thinking = str(settings.get("ai_vision_thinking_level") or "").strip().upper()

    if not url:
        url = pmeta["default_base_url"]
    return {
        "provider": provider,
        "protocol": pmeta["protocol"],
        "requires_key": bool(pmeta.get("requires_key", True)),
        "api_key": api_key,
        "base_url": url.rstrip("/"),
        "model": model,
        "thinking_level": thinking,
        "web_search_enabled": bool(settings.get("ai_web_search_enabled", True)),
        "proxy": proxy or None,
        "timeout": timeout,
    }


# Lowest configurable safety guardrails (Gemini 2.0/2.5/3/4 supports `OFF` across all 5 categories;
# automatically degrades to 4-category `BLOCK_NONE` on legacy Gemini 1.5 / strict relays).
_GEMINI_SAFETY_OFF: list[dict[str, str]] = [
    {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "OFF"},
    {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "OFF"},
    {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "OFF"},
    {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "OFF"},
    {"category": "HARM_CATEGORY_CIVIC_INTEGRITY", "threshold": "OFF"},
]
_GEMINI_SAFETY_BLOCK_NONE: list[dict[str, str]] = [
    {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
    {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"},
]
_NATIVE_SEARCH_PROVIDERS = {"gemini", "anthropic", "qwen", "zhipu", "xai", "openrouter"}


def provider_supports_native_search(cfg: dict[str, Any]) -> bool:
    """Return True if the resolved provider/model exposes native server-side web search."""
    prov = str(cfg.get("provider") or "").strip().lower()
    proto = str(cfg.get("protocol") or "").strip().lower()
    ml = str(cfg.get("model") or "").strip().lower()
    if proto in ("gemini", "anthropic") or prov in _NATIVE_SEARCH_PROVIDERS:
        return True
    if prov == "openai" and "search" in ml:
        return True
    return False


_THINKING_RANK = {"MINIMAL": 1, "LOW": 2, "MEDIUM": 3, "HIGH": 4, "XHIGH": 5}


def cap_batch_thinking(cfg: dict[str, Any], max_level: str = "MINIMAL") -> dict[str, Any]:
    """Return a copy of `cfg` whose `thinking_level` is capped at `max_level` (MINIMAL/LOW) to avoid runaway thinking bills on bulk batch jobs."""
    out = dict(cfg)
    target = str(max_level or "MINIMAL").strip().upper()
    if target not in _THINKING_RANK:
        target = "LOW"
    proto = str(out.get("protocol") or "").strip().lower()
    prov = str(out.get("provider") or "").strip().lower()
    cur = str(out.get("thinking_level") or "").strip().upper()
    # Always cap Gemini, Anthropic, OpenAI/OpenRouter/xAI reasoning models when unset or above target
    if proto in ("gemini", "anthropic") or prov in ("gemini", "anthropic", "openai", "openrouter", "xai", "openai_compat"):
        if not cur or _THINKING_RANK.get(cur, 99) > _THINKING_RANK[target]:
            out["thinking_level"] = target
    return out


_USAGE_LEDGER_LOCK = threading.Lock()
_USAGE_LEDGER_PATH = DATA_DIR / "ai_usage_ledger.json"


def _empty_usage_bucket() -> dict[str, int]:
    return {"calls": 0, "tokens_in": 0, "tokens_out": 0, "tokens_thought": 0, "search_calls": 0}


def _load_usage_ledger_locked() -> dict[str, Any]:
    today = datetime.now().strftime("%Y-%m-%d")
    base: dict[str, Any] = {
        "today_date": today,
        "today": _empty_usage_bucket(),
        "total": _empty_usage_bucket(),
        "by_model": {},
        "updated_at": "",
    }
    if not _USAGE_LEDGER_PATH.is_file():
        return base
    try:
        raw = json.loads(_USAGE_LEDGER_PATH.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return base
        total = {**_empty_usage_bucket(), **(raw.get("total") or {})}
        if str(raw.get("today_date") or "") == today:
            tod = {**_empty_usage_bucket(), **(raw.get("today") or {})}
        else:
            tod = _empty_usage_bucket()
        raw_bm = raw.get("by_model") if isinstance(raw.get("by_model"), dict) else {}
        by_model: dict[str, dict[str, int]] = {}
        for mk, mv in raw_bm.items():
            if isinstance(mv, dict) and str(mk or "").strip():
                by_model[str(mk).strip()] = {k: max(0, int(mv.get(k) or 0)) for k in _empty_usage_bucket()}
        return {
            "today_date": today,
            "today": {k: max(0, int(tod.get(k) or 0)) for k in _empty_usage_bucket()},
            "total": {k: max(0, int(total.get(k) or 0)) for k in _empty_usage_bucket()},
            "by_model": by_model,
            "updated_at": str(raw.get("updated_at") or ""),
        }
    except Exception:
        return base


def _save_usage_ledger_locked(data: dict[str, Any]) -> None:
    tmp_path: Path | None = None
    try:
        _USAGE_LEDGER_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = _USAGE_LEDGER_PATH.parent / f".ai_usage_{secrets.token_hex(4)}.tmp"
        tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_path, _USAGE_LEDGER_PATH)
        tmp_path = None
    except Exception:
        pass
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _record_llm_usage(
    *,
    tokens_in: int = 0,
    tokens_out: int = 0,
    tokens_thought: int = 0,
    search_used: bool = False,
    model: str = "",
    cancel_event: Any = None,
) -> None:
    """Record LLM token & search usage to both the active background task and persistent local ledger."""
    ti = max(0, int(tokens_in or 0))
    to = max(0, int(tokens_out or 0))
    tt = max(0, int(tokens_thought or 0))
    su = bool(search_used)
    m_name = str(model or "").strip()
    try:
        from app.task_manager import task_manager
        task_manager.record_ai_usage(
            tokens_in=ti,
            tokens_out=to,
            tokens_thought=tt,
            search_used=su,
            model=m_name,
            cancel_event=cancel_event,
        )
    except Exception:
        pass
    with _USAGE_LEDGER_LOCK:
        ledger = _load_usage_ledger_locked()
        for bucket_key in ("today", "total"):
            b = ledger[bucket_key]
            b["calls"] = int(b.get("calls") or 0) + 1
            b["tokens_in"] = int(b.get("tokens_in") or 0) + ti
            b["tokens_out"] = int(b.get("tokens_out") or 0) + to
            b["tokens_thought"] = int(b.get("tokens_thought") or 0) + tt
            if su:
                b["search_calls"] = int(b.get("search_calls") or 0) + 1
        if m_name:
            bm = ledger["by_model"]
            mb = bm.get(m_name)
            if not isinstance(mb, dict):
                mb = _empty_usage_bucket()
                bm[m_name] = mb
            mb["calls"] = int(mb.get("calls") or 0) + 1
            mb["tokens_in"] = int(mb.get("tokens_in") or 0) + ti
            mb["tokens_out"] = int(mb.get("tokens_out") or 0) + to
            mb["tokens_thought"] = int(mb.get("tokens_thought") or 0) + tt
            if su:
                mb["search_calls"] = int(mb.get("search_calls") or 0) + 1
            if len(bm) > 64:
                keep_keys = {
                    k for k, _ in sorted(
                        bm.items(),
                        key=lambda kv: -(int((kv[1] or {}).get("tokens_out") or 0) + int((kv[1] or {}).get("tokens_in") or 0)),
                    )[:64]
                }
                for drop_k in list(bm.keys()):
                    if drop_k not in keep_keys:
                        bm.pop(drop_k, None)
        ledger["updated_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        _save_usage_ledger_locked(ledger)


def get_ai_usage_summary() -> dict[str, Any]:
    with _USAGE_LEDGER_LOCK:
        ledger = _load_usage_ledger_locked()
        top_models = sorted(
            (
                {"model": m, **{k: int((v or {}).get(k) or 0) for k in _empty_usage_bucket()}}
                for m, v in (ledger.get("by_model") or {}).items()
                if isinstance(v, dict)
            ),
            key=lambda x: -(x["tokens_out"] + x["tokens_in"]),
        )[:8]
        return {
            "ok": True,
            "today_date": ledger["today_date"],
            "today": dict(ledger["today"]),
            "total": dict(ledger["total"]),
            "top_models": top_models,
            "updated_at": ledger.get("updated_at") or "",
        }


def reset_ai_usage_ledger() -> dict[str, Any]:
    with _USAGE_LEDGER_LOCK:
        today = datetime.now().strftime("%Y-%m-%d")
        fresh = {
            "today_date": today,
            "today": _empty_usage_bucket(),
            "total": _empty_usage_bucket(),
            "by_model": {},
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }
        _save_usage_ledger_locked(fresh)
        return {"ok": True, **fresh, "top_models": []}


def _raise_http_error(label: str, status_code: int, body_text: str) -> None:
    """Raise a user-friendly RuntimeError that distinguishes real 429 rate limits from other failures."""
    snippet = (body_text or "").strip()[:400]
    low = snippet.lower()
    if status_code == 429 or "resource_exhausted" in low or "rate limit" in low or "too many requests" in low:
        raise RuntimeError(f"{label} 触发限流 (429)：请稍候重试或检查账单/配额限制。详情：{snippet}")
    if status_code in (401, 403):
        raise RuntimeError(f"{label} 鉴权失败 ({status_code})：请检查 API Key 或模型访问权限。详情：{snippet}")
    raise RuntimeError(f"{label} 错误 ({status_code}): {snippet}")


def _call_llm(
    cfg: dict[str, Any],
    prompt_parts: list[dict[str, Any]],
    expect_json: bool = False,
    temperature: float = 0.65,
    use_google_search: bool = False,
    stream_cb: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: Any = None,
    search_query: str = "",
) -> dict[str, Any]:
    """Unified multimodal caller for Gemini Native, Anthropic Claude Native, and OpenAI-Compatible APIs
    (OpenAI GPT, DeepSeek, Qwen, Kimi, Zhipu GLM, Doubao, SiliconFlow, OpenRouter, xAI Grok, Ollama).

    Supports universal live web search across ALL providers (native server-side tools where available,
    plus automatic zero-key multi-source live retrieval fallback for all other models) and sets the
    lowest permissible safety thresholds everywhere.
    """
    if cfg.get("requires_key", True) and not cfg["api_key"]:
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」页面填写 API Key。")

    def _check_cancel() -> None:
        if cancel_event is not None and cancel_event.is_set():
            from app.task_manager import TaskCancelledError
            raise TaskCancelledError("AI 任务已撤销")

    _check_cancel()

    provider = cfg["provider"]
    protocol = cfg.get("protocol") or ("gemini" if provider == "gemini" else ("anthropic" if provider == "anthropic" else "openai"))
    model = cfg["model"]
    timeout = float(cfg["timeout"])
    proxy = cfg["proxy"]
    eff_search = bool(use_google_search and cfg.get("web_search_enabled", True))
    http_timeout = httpx.Timeout(connect=25.0, read=timeout, write=30.0, pool=25.0)

    def _fetch_universal_search_block() -> tuple[str, list[str]]:
        q = (search_query or "").strip()
        if not q:
            return "", []
        try:
            r_web = web_search.search_web_context(q, proxy=proxy, max_results=6)
            return str(r_web.get("context_text") or ""), list(r_web.get("sources") or [])
        except Exception:
            return "", []

    with httpx.Client(timeout=http_timeout, proxy=proxy, follow_redirects=True) as client:
        if protocol == "gemini":
            model_path = model if model.startswith("models/") else f"models/{model}"
            base = cfg["base_url"]
            use_stream = bool(stream_cb is not None or cancel_event is not None)
            action = "streamGenerateContent" if use_stream else "generateContent"
            if base.endswith("/v1beta") or base.endswith("/v1"):
                endpoint = f"{base}/{model_path}:{action}"
            else:
                endpoint = f"{base}/v1beta/{model_path}:{action}"

            parts: list[dict[str, Any]] = []
            for p in prompt_parts:
                if p["type"] == "text":
                    parts.append({"text": p["text"]})
                elif p["type"] == "image":
                    parts.append(
                        {
                            "inlineData": {
                                "mimeType": p.get("mime", "image/jpeg"),
                                "data": base64.b64encode(p["bytes"]).decode("ascii"),
                            }
                        }
                    )

            fallback_sources: list[str] = []
            payload: dict[str, Any] = {
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": {"temperature": temperature},
                "safetySettings": list(_GEMINI_SAFETY_OFF),
            }
            if eff_search:
                payload["tools"] = [{"google_search": {}}]
            elif expect_json:
                payload["generationConfig"]["responseMimeType"] = "application/json"

            t_lvl = (cfg.get("thinking_level") or "").strip().upper()
            if t_lvl in ("MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"):
                if "2.5" in model.lower():
                    # Gemini 2.5 Pro disallows thinkingBudget=0; use 128 minimum to stay ultra-low cost
                    min_b = 128 if "pro" in model.lower() else 0
                    bmap = {"MINIMAL": min_b, "LOW": 1024, "MEDIUM": 4096, "HIGH": 12288, "XHIGH": 24576}
                    payload["generationConfig"]["thinkingConfig"] = {"thinkingBudget": bmap[t_lvl]}
                else:
                    payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": t_lvl}

            if use_stream:
                # Stream SSE chunks so long generations emit real-time progress and honor cancellation immediately.
                text_chunks: list[str] = []
                grounding_sources: list[str] = []
                search_used = False
                usage: dict[str, Any] = {}
                last_finish = "UNKNOWN"
                prompt_feedback: dict[str, Any] = {}
                thought_chunks = 0
                total_chars = 0
                last_emit_ts = 0.0
                last_emit_chars = 0

                for attempt in range(4):
                    _check_cancel()
                    try:
                        with client.stream(
                            "POST",
                            endpoint,
                            params={"alt": "sse"},
                            headers={"Content-Type": "application/json", "x-goog-api-key": cfg["api_key"]},
                            json=payload,
                        ) as resp:
                            if resp.status_code == 400 and attempt < 3:
                                err_body = resp.read().decode("utf-8", errors="replace")
                                err_l = err_body.lower()
                                retried = False
                                if any(k in err_l for k in ("safety", "harm_category", "civic_integrity", "threshold")):
                                    if payload.get("safetySettings") != _GEMINI_SAFETY_BLOCK_NONE and "safetySettings" in payload:
                                        payload["safetySettings"] = list(_GEMINI_SAFETY_BLOCK_NONE)
                                        retried = True
                                    elif "safetySettings" in payload:
                                        payload.pop("safetySettings", None)
                                        retried = True
                                if "thinking" in err_l and "thinkingConfig" in payload["generationConfig"]:
                                    tc = payload["generationConfig"].get("thinkingConfig") or {}
                                    if tc.get("thinkingLevel") == "MINIMAL":
                                        payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": "LOW"}
                                    elif tc.get("thinkingBudget") == 0:
                                        payload["generationConfig"]["thinkingConfig"] = {"thinkingBudget": 1024}
                                    else:
                                        payload["generationConfig"].pop("thinkingConfig", None)
                                    retried = True
                                if ("tool" in err_l or "search" in err_l or "grounding" in err_l) and "tools" in payload:
                                    payload.pop("tools", None)
                                    if expect_json:
                                        payload["generationConfig"]["responseMimeType"] = "application/json"
                                    fb_ctx, fb_srcs = _fetch_universal_search_block()
                                    if fb_ctx:
                                        payload["contents"][0]["parts"].append({"text": fb_ctx})
                                        fallback_sources.extend(fb_srcs)
                                    retried = True
                                if retried:
                                    continue
                                _raise_http_error("Gemini API", resp.status_code, err_body)
                            if resp.status_code in (429, 500, 502, 503, 504) and attempt < 2 and not text_chunks:
                                wait_s = _retry_after_seconds(resp, 1.4 * (attempt + 1))
                                _sleep_cancelable(wait_s, cancel_event)
                                continue
                            if resp.status_code >= 400:
                                err_body = resp.read().decode("utf-8", errors="replace")
                                _raise_http_error("Gemini API", resp.status_code, err_body)

                            for line in resp.iter_lines():
                                _check_cancel()
                                if not line or not line.startswith("data:"):
                                    continue
                                raw = line[5:].strip()
                                if not raw or raw == "[DONE]":
                                    continue
                                try:
                                    chunk = json.loads(raw)
                                except Exception:
                                    continue
                                if isinstance(chunk.get("usageMetadata"), dict):
                                    usage = chunk["usageMetadata"]
                                if isinstance(chunk.get("promptFeedback"), dict):
                                    prompt_feedback = chunk["promptFeedback"]
                                cands = chunk.get("candidates") or []
                                if cands:
                                    c0 = cands[0]
                                    if c0.get("finishReason"):
                                        last_finish = str(c0["finishReason"])
                                    gm = c0.get("groundingMetadata") or {}
                                    if gm.get("webSearchQueries"):
                                        search_used = True
                                    for ch in (gm.get("groundingChunks") or [])[:8]:
                                        web_c = ch.get("web") if isinstance(ch, dict) else None
                                        if isinstance(web_c, dict) and web_c.get("title"):
                                            t_str = str(web_c["title"]).strip()
                                            if t_str and t_str not in grounding_sources:
                                                grounding_sources.append(t_str)
                                    for part in ((c0.get("content") or {}).get("parts") or []):
                                        if "text" not in part:
                                            continue
                                        ptxt = str(part.get("text") or "")
                                        if part.get("thought"):
                                            thought_chunks += 1
                                        elif ptxt:
                                            text_chunks.append(ptxt)
                                            total_chars += len(ptxt)
                                if stream_cb is not None:
                                    now_m = time.monotonic()
                                    if (now_m - last_emit_ts >= 0.45) or (total_chars - last_emit_chars >= 180):
                                        last_emit_ts = now_m
                                        last_emit_chars = total_chars
                                        try:
                                            stream_cb(
                                                {
                                                    "chars": total_chars,
                                                    "thought_chunks": thought_chunks,
                                                    "search_used": search_used or bool(fallback_sources),
                                                    "text": "".join(text_chunks),
                                                    "grounding_sources": list(grounding_sources or fallback_sources),
                                                }
                                            )
                                        except Exception:
                                            pass
                            break
                    except (httpx.TransportError, httpx.TimeoutException):
                        if attempt < 1 and not text_chunks:
                            _sleep_cancelable(1.2, cancel_event)
                            continue
                        raise

                _check_cancel()
                out_text = "".join(text_chunks).strip()
                if not out_text:
                    br = prompt_feedback.get("blockReason", "")
                    if br:
                        raise RuntimeError(f"Gemini 未返回候选结果（可能触发风控 {br}）")
                    raise RuntimeError(f"Gemini 返回内容为空（finishReason={last_finish}）")
                for fs in fallback_sources:
                    if fs not in grounding_sources:
                        grounding_sources.append(fs)
                tok_in = int(usage.get("promptTokenCount") or 0)
                tok_cand = int(usage.get("candidatesTokenCount") or 0)
                tok_thought = int(usage.get("thoughtsTokenCount") or 0)
                tok_out = tok_cand + tok_thought
                eff_search_used = bool(search_used or grounding_sources)
                _record_llm_usage(
                    tokens_in=tok_in,
                    tokens_out=tok_out,
                    tokens_thought=tok_thought,
                    search_used=eff_search_used,
                    model=model,
                    cancel_event=cancel_event,
                )
                return {
                    "text": out_text,
                    "tokens_in": tok_in,
                    "tokens_out": tok_out,
                    "tokens_thought": tok_thought,
                    "model": model,
                    "grounding_sources": grounding_sources,
                    "search_used": eff_search_used,
                }

            def _post_gemini_once() -> httpx.Response:
                for t_att in range(2):
                    _check_cancel()
                    try:
                        return client.post(
                            endpoint,
                            headers={"Content-Type": "application/json", "x-goog-api-key": cfg["api_key"]},
                            json=payload,
                        )
                    except (httpx.TransportError, httpx.TimeoutException):
                        if t_att == 0:
                            _sleep_cancelable(1.2, cancel_event)
                            continue
                        raise
                raise RuntimeError("Gemini 请求失败")

            resp = _post_gemini_once()
            for attempt_g in range(4):
                if resp.status_code in (429, 500, 502, 503, 504) and attempt_g < 2:
                    _sleep_cancelable(_retry_after_seconds(resp, 1.4 * (attempt_g + 1)), cancel_event)
                    resp = _post_gemini_once()
                    continue
                if resp.status_code != 400:
                    break
                err_l = resp.text.lower()
                retried = False
                if any(k in err_l for k in ("safety", "harm_category", "civic_integrity", "threshold")):
                    if payload.get("safetySettings") != _GEMINI_SAFETY_BLOCK_NONE and "safetySettings" in payload:
                        payload["safetySettings"] = list(_GEMINI_SAFETY_BLOCK_NONE)
                        retried = True
                    elif "safetySettings" in payload:
                        payload.pop("safetySettings", None)
                        retried = True
                if "thinking" in err_l and "thinkingConfig" in payload["generationConfig"]:
                    tc = payload["generationConfig"].get("thinkingConfig") or {}
                    if tc.get("thinkingLevel") == "MINIMAL":
                        payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": "LOW"}
                    elif tc.get("thinkingBudget") == 0:
                        payload["generationConfig"]["thinkingConfig"] = {"thinkingBudget": 1024}
                    else:
                        payload["generationConfig"].pop("thinkingConfig", None)
                    retried = True
                if ("tool" in err_l or "search" in err_l or "grounding" in err_l) and "tools" in payload:
                    payload.pop("tools", None)
                    if expect_json:
                        payload["generationConfig"]["responseMimeType"] = "application/json"
                    fb_ctx, fb_srcs = _fetch_universal_search_block()
                    if fb_ctx:
                        payload["contents"][0]["parts"].append({"text": fb_ctx})
                        fallback_sources.extend(fb_srcs)
                    retried = True
                if not retried:
                    break
                resp = _post_gemini_once()
            if resp.status_code >= 400:
                _raise_http_error("Gemini API", resp.status_code, resp.text)
            data = resp.json()
            cands = data.get("candidates") or []
            if not cands:
                fb = data.get("promptFeedback") or {}
                raise RuntimeError(f"Gemini 未返回候选结果（可能触发风控 {fb.get('blockReason', '')}）: {json.dumps(data, ensure_ascii=False)[:300]}")
            text_chunks = [
                part.get("text", "")
                for part in (cands[0].get("content", {}).get("parts") or [])
                if "text" in part and not part.get("thought")
            ]
            out_text = "\n".join(text_chunks).strip()
            if not out_text:
                fr = cands[0].get("finishReason", "UNKNOWN")
                raise RuntimeError(f"Gemini 返回内容为空（finishReason={fr}）")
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
            for fs in fallback_sources:
                if fs not in grounding_sources:
                    grounding_sources.append(fs)
            usage = data.get("usageMetadata") or {}
            tok_in = int(usage.get("promptTokenCount") or 0)
            tok_cand = int(usage.get("candidatesTokenCount") or 0)
            tok_thought = int(usage.get("thoughtsTokenCount") or 0)
            tok_out = tok_cand + tok_thought
            eff_search_used = bool(grounding_sources or search_queries_g)
            _record_llm_usage(
                tokens_in=tok_in,
                tokens_out=tok_out,
                tokens_thought=tok_thought,
                search_used=eff_search_used,
                model=model,
                cancel_event=cancel_event,
            )
            return {
                "text": out_text,
                "tokens_in": tok_in,
                "tokens_out": tok_out,
                "tokens_thought": tok_thought,
                "model": model,
                "grounding_sources": grounding_sources,
                "search_used": eff_search_used,
            }

        elif protocol == "anthropic":
            endpoint = _anthropic_endpoint(cfg["base_url"], "messages")
            content_blocks: list[dict[str, Any]] = []
            for p in prompt_parts:
                if p["type"] == "text":
                    content_blocks.append({"type": "text", "text": p["text"]})
                elif p["type"] == "image":
                    content_blocks.append(
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": p.get("mime", "image/jpeg"),
                                "data": base64.b64encode(p["bytes"]).decode("ascii"),
                            },
                        }
                    )
            payload = {
                "model": model,
                "max_tokens": 8192,
                "messages": [{"role": "user", "content": content_blocks}],
                "temperature": min(1.0, max(0.0, float(temperature))),
            }
            if expect_json:
                payload["system"] = "You must respond with valid JSON only, without markdown explanations."
            fallback_sources_a: list[str] = []
            if eff_search:
                payload["tools"] = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 3}]
            t_lvl = (cfg.get("thinking_level") or "").strip().upper()
            if t_lvl in ("MEDIUM", "HIGH", "XHIGH") and any(k in model.lower() for k in ("3-7", "sonnet-4", "opus-4", "claude-4")):
                bmap = {"MEDIUM": 2048, "HIGH": 6144, "XHIGH": 10240}
                payload["thinking"] = {"type": "enabled", "budget_tokens": bmap[t_lvl]}
                payload["max_tokens"] = max(8192, bmap[t_lvl] + 4096)
                payload.pop("temperature", None)  # Anthropic requires temperature omitted when thinking enabled

            headers = {
                "x-api-key": cfg["api_key"],
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            }
            resp = client.post(endpoint, headers=headers, json=payload)
            for attempt_a in range(3):
                if resp.status_code in (429, 500, 502, 503, 504) and attempt_a < 2:
                    _sleep_cancelable(_retry_after_seconds(resp, 1.5), cancel_event)
                    resp = client.post(endpoint, headers=headers, json=payload)
                    continue
                if resp.status_code != 400:
                    break
                el = resp.text.lower()
                retried = False
                if "thinking" in payload and "thinking" in el:
                    payload.pop("thinking", None)
                    payload["max_tokens"] = 8192
                    payload["temperature"] = min(1.0, max(0.0, float(temperature)))
                    retried = True
                if "tools" in payload and any(k in el for k in ("tool", "web_search", "search")):
                    payload.pop("tools", None)
                    fb_ctx, fb_srcs = _fetch_universal_search_block()
                    if fb_ctx:
                        content_blocks.append({"type": "text", "text": fb_ctx})
                        fallback_sources_a.extend(fb_srcs)
                    retried = True
                if not retried:
                    break
                resp = client.post(endpoint, headers=headers, json=payload)
            if resp.status_code >= 400:
                _raise_http_error("Claude API", resp.status_code, resp.text)
            data = resp.json()
            blocks = data.get("content") or []
            out_text = "\n".join(str(b.get("text") or "") for b in blocks if isinstance(b, dict) and b.get("type") == "text").strip()
            if not out_text:
                raise RuntimeError(f"Claude 返回内容为空: {json.dumps(data, ensure_ascii=False)[:300]}")
            grounding_a: list[str] = []
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "web_search_tool_result":
                    for item in (b.get("content") or [])[:8]:
                        if isinstance(item, dict) and item.get("title"):
                            t_str = str(item["title"]).strip()
                            if t_str and t_str not in grounding_a:
                                grounding_a.append(t_str)
            for fs in fallback_sources_a:
                if fs not in grounding_a:
                    grounding_a.append(fs)
            usage = data.get("usage") or {}
            tok_in_a = int(usage.get("input_tokens") or 0)
            tok_out_a = int(usage.get("output_tokens") or 0)
            eff_search_a = bool(grounding_a)
            _record_llm_usage(
                tokens_in=tok_in_a,
                tokens_out=tok_out_a,
                tokens_thought=0,
                search_used=eff_search_a,
                model=model,
                cancel_event=cancel_event,
            )
            return {
                "text": out_text,
                "tokens_in": tok_in_a,
                "tokens_out": tok_out_a,
                "tokens_thought": 0,
                "model": model,
                "grounding_sources": grounding_a,
                "search_used": eff_search_a,
            }

        else:
            # OpenAI-compatible Chat Completions API (OpenAI / DeepSeek / Qwen / Kimi / GLM / Doubao / OpenRouter / Grok / Ollama)
            endpoint = _openai_endpoint(cfg["base_url"], "chat/completions")
            is_vis_cap, is_reason_cap = _infer_model_caps(model, provider)
            has_images = any(p["type"] == "image" for p in prompt_parts)
            ml = model.lower()
            # Proactively strip base64 image blocks for known text-only models so relays don't fail on first round-trip
            _known_text_only = (
                provider == "deepseek"
                or any(k in ml for k in ("deepseek-", "qwen-max", "qwen-plus", "qwen-turbo", "moonshot-", "glm-4-plus", "glm-4-air", "glm-4-flash", "glm-z1", "doubao-pro", "doubao-lite", "o1-mini"))
            )
            strip_images = has_images and (not is_vis_cap) and _known_text_only

            effective_parts = list(prompt_parts)
            fallback_sources_o: list[str] = []
            native_search_field = ""
            if eff_search:
                if provider == "qwen":
                    native_search_field = "enable_search"
                elif provider == "zhipu":
                    native_search_field = "tools"
                elif provider == "xai":
                    native_search_field = "search_parameters"
                elif provider == "openrouter":
                    native_search_field = "plugins"
                elif provider == "openai" and "search" in ml:
                    native_search_field = "web_search_options"
                else:
                    # Universal Layer 2 real-time web search for DeepSeek / OpenAI standard / Kimi / Doubao / SiliconFlow / Ollama / Relays!
                    fb_ctx, fb_srcs = _fetch_universal_search_block()
                    if fb_ctx:
                        effective_parts.append({"type": "text", "text": fb_ctx})
                        fallback_sources_o.extend(fb_srcs)

            def _build_content(allow_img: bool) -> Any:
                if not allow_img or not has_images:
                    return "\n\n".join(p["text"] for p in effective_parts if p["type"] == "text")
                blocks: list[dict[str, Any]] = []
                for p in effective_parts:
                    if p["type"] == "text":
                        blocks.append({"type": "text", "text": p["text"]})
                    elif p["type"] == "image":
                        b64 = base64.b64encode(p["bytes"]).decode("ascii")
                        mime = p.get("mime", "image/jpeg")
                        blocks.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}", "detail": "auto"}})
                return blocks

            payload = {
                "model": model,
                "messages": [{"role": "user", "content": _build_content(not strip_images)}],
            }
            if native_search_field == "enable_search":
                payload["enable_search"] = True
            elif native_search_field == "tools":
                payload["tools"] = [{"type": "web_search", "web_search": {"enable": True, "search_result": True}}]
            elif native_search_field == "search_parameters":
                payload["search_parameters"] = {"mode": "auto", "return_citations": True}
            elif native_search_field == "plugins":
                payload["plugins"] = [{"id": "web", "max_results": 4}]
            elif native_search_field == "web_search_options":
                payload["web_search_options"] = {"search_context_size": "medium"}

            no_temp = any(k in ml for k in ("deepseek-reasoner", "o1", "o3", "o4", "gpt-5", "search-preview"))
            if not no_temp:
                payload["temperature"] = temperature
            if expect_json and "deepseek-reasoner" not in ml and not native_search_field:
                payload["response_format"] = {"type": "json_object"}
            t_lvl = (cfg.get("thinking_level") or "").strip().upper()
            if t_lvl in ("MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH") and provider in ("openai", "openrouter", "xai", "openai_compat") and is_reason_cap:
                rmap = {"MINIMAL": "low", "LOW": "low", "MEDIUM": "medium", "HIGH": "high", "XHIGH": "high"}
                payload["reasoning_effort"] = rmap[t_lvl]

            headers = {"Content-Type": "application/json"}
            if cfg["api_key"]:
                headers["Authorization"] = f"Bearer {cfg['api_key']}"
            elif provider == "ollama":
                headers["Authorization"] = "Bearer ollama"
            if provider == "openrouter":
                headers["HTTP-Referer"] = "https://github.com/ZeldaBreath/GameChronicle"
                headers["X-Title"] = "GameChronicle"

            resp = client.post(endpoint, headers=headers, json=payload)
            # Auto-retry transient 429/5xx or strip unsupported params / image blocks (for text-only models)
            for attempt_o in range(4):
                if resp.status_code in (429, 500, 502, 503, 504) and attempt_o < 2:
                    _sleep_cancelable(_retry_after_seconds(resp, 1.5 * (attempt_o + 1)), cancel_event)
                    resp = client.post(endpoint, headers=headers, json=payload)
                    continue
                if resp.status_code not in (400, 422):
                    break
                el = resp.text.lower()
                retried = False
                if native_search_field and native_search_field in payload and any(
                    k in el for k in ("search", "plugin", "tool", "unknown", "unrecognized", "extra_forbidden", "unsupported")
                ):
                    payload.pop(native_search_field, None)
                    native_search_field = ""
                    if not fallback_sources_o:
                        fb_ctx, fb_srcs = _fetch_universal_search_block()
                        if fb_ctx:
                            effective_parts.append({"type": "text", "text": fb_ctx})
                            fallback_sources_o.extend(fb_srcs)
                            payload["messages"][0]["content"] = _build_content(
                                isinstance(payload["messages"][0]["content"], list)
                            )
                    retried = True
                if "response_format" in payload and ("response_format" in el or "json_object" in el):
                    payload.pop("response_format", None)
                    retried = True
                if "reasoning_effort" in payload and ("reasoning" in el or "unknown" in el or "unrecognized" in el):
                    payload.pop("reasoning_effort", None)
                    retried = True
                if "temperature" in payload and "temperature" in el:
                    payload.pop("temperature", None)
                    retried = True
                if isinstance(payload["messages"][0]["content"], list) and any(
                    k in el for k in ("image", "vision", "multimodal", "expected a string", "content must be", "图片", "图像", "视觉", "多模态", "不支持图")
                ):
                    payload["messages"][0]["content"] = _build_content(False)
                    retried = True
                if not retried:
                    break
                resp = client.post(endpoint, headers=headers, json=payload)

            if resp.status_code >= 400:
                _raise_http_error("AI 接口", resp.status_code, resp.text)
            data = resp.json()
            choices = data.get("choices") or []
            if not choices:
                raise RuntimeError(f"模型返回空结果: {json.dumps(data, ensure_ascii=False)[:300]}")
            msg_obj = choices[0].get("message") or {}
            msg = msg_obj.get("content")
            if msg is None:
                msg = ""
            elif isinstance(msg, list):
                msg = "\n".join(str(x.get("text") or "") for x in msg if isinstance(x, dict))
            out_text = str(msg).strip()
            if not out_text:
                raise RuntimeError("模型返回正文为空（content=null 或空文本，请检查模型配额或切换模型）")
            grounding_o: list[str] = []
            for ann in (msg_obj.get("annotations") or [])[:8]:
                if isinstance(ann, dict):
                    uc = ann.get("url_citation") if isinstance(ann.get("url_citation"), dict) else ann
                    t_str = str(uc.get("title") or uc.get("url") or "").strip()
                    if t_str and t_str not in grounding_o:
                        grounding_o.append(t_str)
            for cit in (data.get("citations") or data.get("web_search") or [])[:8]:
                t_str = str(cit.get("title") or cit.get("link") or "").strip() if isinstance(cit, dict) else str(cit).strip()
                if t_str and t_str not in grounding_o:
                    grounding_o.append(t_str)
            for fs in fallback_sources_o:
                if fs not in grounding_o:
                    grounding_o.append(fs)
            usage = data.get("usage") or {}
            tok_in_o = int(usage.get("prompt_tokens") or 0)
            tok_out_o = int(usage.get("completion_tokens") or 0)
            comp_det = usage.get("completion_tokens_details") or {}
            tok_thought_o = int(comp_det.get("reasoning_tokens") or 0) if isinstance(comp_det, dict) else 0
            eff_search_o = bool(grounding_o)
            _record_llm_usage(
                tokens_in=tok_in_o,
                tokens_out=tok_out_o,
                tokens_thought=tok_thought_o,
                search_used=eff_search_o,
                model=model,
                cancel_event=cancel_event,
            )
            return {
                "text": out_text,
                "tokens_in": tok_in_o,
                "tokens_out": tok_out_o,
                "tokens_thought": tok_thought_o,
                "model": model,
                "grounding_sources": grounding_o,
                "search_used": eff_search_o,
            }


_MODEL_NOISE_KW = (
    "embedding", "embed-", "text-embedding", "tts-", "whisper", "dall-e",
    "moderation", "audio-", "realtime", "transcribe", "rerank", "bge-",
    "aqa", "imagen", "veo-", "lyria",
)


def list_available_models(settings_override: dict[str, Any] | None = None, tier: str = "vision") -> dict[str, Any]:
    """Fetch live model catalog from the selected provider (Gemini / Claude / OpenAI / DeepSeek / Qwen / OpenRouter / Ollama / etc.) with curated fallback."""
    settings = db.get_all_settings()
    if settings_override:
        settings.update({k: v for k, v in settings_override.items() if v is not None})
    cfg = _resolve_provider(settings, tier=tier)
    provider = cfg["provider"]
    protocol = cfg["protocol"]
    pmeta = AI_PROVIDERS.get(provider, AI_PROVIDERS["openai_compat"])
    curated = list(pmeta.get("curated_models") or [])

    if cfg.get("requires_key", True) and not cfg["api_key"]:
        return {
            "ok": True,
            "source": "curated",
            "provider": provider,
            "base_url": cfg["base_url"],
            "count": len(curated),
            "models": curated,
            "notice": "填写 API Key 后可实时拉取账号全部可用模型，当前展示常用推荐列表。",
        }

    live: list[dict[str, Any]] = []
    err_msg = ""
    try:
        with httpx.Client(timeout=18.0, proxy=cfg["proxy"], follow_redirects=True) as client:
            if protocol == "gemini":
                base = cfg["base_url"]
                ep = f"{base}/models" if (base.endswith("/v1beta") or base.endswith("/v1")) else f"{base}/v1beta/models"
                resp = client.get(ep, params={"pageSize": 200}, headers={"x-goog-api-key": cfg["api_key"]})
                if resp.status_code >= 400:
                    raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")
                for m in (resp.json().get("models") or []):
                    methods = m.get("supportedGenerationMethods") or []
                    if methods and "generateContent" not in methods:
                        continue
                    mid = str(m.get("name") or "").removeprefix("models/").strip()
                    if not mid or any(bad in mid.lower() for bad in _MODEL_NOISE_KW):
                        continue
                    vis, reas = _infer_model_caps(mid, provider)
                    live.append({
                        "id": mid,
                        "name": str(m.get("displayName") or mid),
                        "desc": str(m.get("description") or "")[:90],
                        "vision": vis,
                        "reasoning": reas,
                    })

            elif protocol == "anthropic":
                ep = _anthropic_endpoint(cfg["base_url"], "models")
                resp = client.get(
                    ep,
                    params={"limit": 100},
                    headers={"x-api-key": cfg["api_key"], "anthropic-version": "2023-06-01"},
                )
                if resp.status_code >= 400:
                    raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")
                for m in (resp.json().get("data") or []):
                    mid = str(m.get("id") or "").strip()
                    if not mid:
                        continue
                    vis, reas = _infer_model_caps(mid, provider)
                    live.append({
                        "id": mid,
                        "name": str(m.get("display_name") or mid),
                        "desc": "",
                        "vision": vis,
                        "reasoning": reas,
                    })

            else:
                ep = _openai_endpoint(cfg["base_url"], "models")
                headers: dict[str, str] = {}
                if cfg["api_key"]:
                    headers["Authorization"] = f"Bearer {cfg['api_key']}"
                resp = client.get(ep, headers=headers)
                raw_list: list[Any] = []
                if resp.status_code < 400:
                    jd = resp.json()
                    raw_list = jd.get("data") if isinstance(jd, dict) else (jd if isinstance(jd, list) else [])
                    if not raw_list and isinstance(jd, dict) and isinstance(jd.get("models"), list):
                        raw_list = jd["models"]
                elif provider == "ollama":
                    # Fallback to Ollama native /api/tags
                    origin = re.sub(r"/v\d+$", "", cfg["base_url"])
                    r2 = client.get(f"{origin}/api/tags")
                    if r2.status_code < 400:
                        raw_list = [{"id": m.get("name"), "name": m.get("name")} for m in (r2.json().get("models") or [])]
                    else:
                        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")
                else:
                    raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")

                for m in raw_list:
                    if isinstance(m, str):
                        mid, mname, mdesc = m.strip(), m.strip(), ""
                        arch_vis = False
                    elif isinstance(m, dict):
                        mid = str(m.get("id") or m.get("name") or "").strip()
                        mname = str(m.get("name") or mid)
                        mdesc = str(m.get("description") or "")[:90]
                        arch = m.get("architecture") or {}
                        inp_mods = arch.get("input_modalities") if isinstance(arch, dict) else []
                        arch_vis = isinstance(inp_mods, list) and "image" in inp_mods
                    else:
                        continue
                    if not mid or any(bad in mid.lower() for bad in _MODEL_NOISE_KW):
                        continue
                    vis, reas = _infer_model_caps(mid, provider)
                    live.append({
                        "id": mid,
                        "name": mname,
                        "desc": mdesc,
                        "vision": vis or arch_vis,
                        "reasoning": reas,
                    })
    except Exception as exc:
        err_msg = str(exc)

    if live:
        # Deduplicate and put curated flagship models first (when present in live list)
        curated_order = {c["id"].lower(): idx for idx, c in enumerate(curated)}
        curated_desc = {c["id"].lower(): c.get("desc", "") for c in curated}
        dedup: dict[str, dict[str, Any]] = {}
        for m in live:
            k = m["id"].lower()
            if k not in dedup:
                if not m.get("desc") and curated_desc.get(k):
                    m["desc"] = curated_desc[k]
                dedup[k] = m
        models_out = list(dedup.values())
        models_out.sort(key=lambda m: (0 if m["id"].lower() in curated_order else 1, curated_order.get(m["id"].lower(), 999), m["id"].lower()))
        return {
            "ok": True,
            "source": "live",
            "provider": provider,
            "base_url": cfg["base_url"],
            "count": len(models_out),
            "models": models_out,
        }

    return {
        "ok": True,
        "source": "curated",
        "provider": provider,
        "base_url": cfg["base_url"],
        "count": len(curated),
        "models": curated,
        "notice": f"在线拉取失败（{err_msg[:120]}），已展示常用推荐列表，也可手动输入模型 ID。" if err_msg else "已展示常用推荐列表。",
    }


def test_ai_connection(settings_override: dict[str, Any] | None = None, tier: str = "vision") -> dict[str, Any]:
    settings = db.get_all_settings()
    if settings_override:
        settings.update({k: v for k, v in settings_override.items() if v is not None})
    cfg = _resolve_provider(settings, tier=tier)
    t0 = time.perf_counter()
    try:
        res = _call_llm(
            cfg,
            [{"type": "text", "text": "请仅回复两个字：联通"}],
            expect_json=False,
            temperature=0.1,
        )
        ms = int((time.perf_counter() - t0) * 1000)
        return {
            "ok": True,
            "provider": cfg["provider"],
            "model": cfg["model"],
            "latency_ms": ms,
            "reply": res["text"][:80],
        }
    except Exception as exc:
        ms = int((time.perf_counter() - t0) * 1000)
        return {
            "ok": False,
            "provider": cfg["provider"],
            "model": cfg["model"],
            "latency_ms": ms,
            "error": str(exc),
        }


def summarize_session(session_id: int) -> dict[str, Any]:
    """Run multimodal AI summarization on a recorded gameplay session."""
    sess = db.get_session(session_id)
    if not sess:
        raise ValueError(f"Session {session_id} not found")
    game = db.get_game(sess["game_id"])
    if not game:
        raise ValueError("Game not found")

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")

    db.update_session(session_id, {"ai_status": "running", "ai_error": ""})

    try:
        shots = sess.get("screenshots") or []
        if not shots and not (sess.get("user_note") or "").strip():
            db.update_session(session_id, {"ai_status": "skipped", "ai_error": ""})
            raise ValueError("该次历程没有任何截图或个人笔记，已跳过 AI 总结（避免无依据编造）")
        highlights = [s for s in shots if s.get("is_highlight")]
        process_shots = [s for s in shots if not s.get("is_highlight")]

        pack_2x2 = bool(settings.get("ai_pack_2x2_grid", True))
        max_grids = max(1, int(settings.get("ai_max_grid_images", 40)))
        max_raw = max(1, int(settings.get("ai_max_raw_images", 40)))

        prompt_parts: list[dict[str, Any]] = []
        valid_ids: set[int] = set()
        frames_sent = 0
        images_sent = 0

        dur_sec = int(sess.get("duration_seconds") or 0)
        dur_text = f"约 {max(1, int(round(dur_sec / 60.0)))} 分钟" if dur_sec > 0 else "未计入时长（单帧历史截图）"
        header = (
            f"你是玩家的专属游戏历程记录官。下面是一次《{game['name']}》（平台：{game['platform']}）的游玩截图记录。\n"
            f"- 开始时间：{sess['started_at']}\n"
            f"- 游玩时长：{dur_text}\n"
            f"- 截屏总数：{len(shots)} 张（其中玩家手动标记高光 {len(highlights)} 张）\n"
        )
        if sess.get("user_note"):
            header += f"- 玩家本次随手备注：{sess['user_note']}\n"
        if game.get("notes"):
            header += f"- 玩家对该游戏的总体备忘：{game['notes']}\n"
        sess_perf_lines = _format_perf_lines(sess.get("perf_stats"))
        if sess_perf_lines:
            header += "- 本次性能实测：" + "；".join(l.lstrip("- ") for l in sess_perf_lines) + "\n"

        header += (
            "\n请仔细观看按时间先后排列的所有画面（2×2 拼图每格左上角标注了 `#截图ID 时间`），"
            "还原这次游玩的真实推进历程，并用自然、生动的中文玩家口吻输出严格 JSON：\n"
            "{\n"
            '  "title": "16字以内的本次游玩标题（有画面感）",\n'
            '  "summary": "200~450字的本次游玩冒险日志，串联经历了哪些场景、剧情、战斗、建造、探索、数值变化或翻车/通关时刻",\n'
            '  "events": [\n'
            '    {"time": "HH:MM", "text": "30字以内的关键节点描述"}\n'
            "  ],\n"
            '  "best_shot_ids": [最值得收藏的 2~5 张截图 ID 数字]\n'
            "}\n"
            "注意：不要编造截图中没有出现的内容；如果截图很少或没有截图，请基于已有信息和玩家备注简洁总结。"
        )
        prompt_parts.append({"type": "text", "text": header})

        # 1. Always attach manual highlights at crisp single-frame quality (up to 16)
        chosen_hl = _evenly_sample(highlights, 16)
        if chosen_hl:
            prompt_parts.append({"type": "text", "text": f"【玩家手动抓拍的高光瞬间（共 {len(chosen_hl)} 张）】"})
            for sh in chosen_hl:
                p = db.resolve_screenshot_path(sh)
                jpg = capture.image_to_jpeg_bytes(p, max_width=1280, quality=86)
                if jpg:
                    t_short = (sh.get("captured_at") or "")[11:19]
                    cap = f" 备注:{sh['caption']}" if sh.get("caption") else ""
                    prompt_parts.append({"type": "text", "text": f"高光截图 #{sh['id']} ({t_short}){cap}"})
                    prompt_parts.append({"type": "image", "bytes": jpg, "mime": "image/jpeg"})
                    valid_ids.add(sh["id"])
                    frames_sent += 1
                    images_sent += 1

        # 2. Attach process frames (2x2 grid packing sends up to 40*4 = 160 frames cheaply!)
        if process_shots:
            if pack_2x2:
                sampled = _evenly_sample(process_shots, max_grids * 4)
                items = [
                    {
                        "id": sh["id"],
                        "path": db.resolve_screenshot_path(sh),
                        "label": f"#{sh['id']} {(sh.get('captured_at') or '')[11:19]}",
                    }
                    for sh in sampled
                ]
                sheets = capture.build_contact_sheets(items, cell_size=(640, 360), jpeg_quality=80)
                if sheets:
                    prompt_parts.append(
                        {
                            "type": "text",
                            "text": f"【按时间顺序排列的过程截图 2×2 拼图（共 {len(sheets)} 组 / {len(sampled)} 帧）】",
                        }
                    )
                    for idx, (jpg_bytes, used) in enumerate(sheets, 1):
                        ids_str = ", ".join(f"#{u['id']}" for u in used)
                        prompt_parts.append({"type": "text", "text": f"第 {idx} 组拼图（包含 {ids_str}）："})
                        prompt_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})
                        for u in used:
                            valid_ids.add(u["id"])
                        frames_sent += len(used)
                        images_sent += 1
            else:
                remaining = max(1, max_raw - images_sent)
                sampled = _evenly_sample(process_shots, remaining)
                prompt_parts.append({"type": "text", "text": f"【按时间顺序排列的过程截图（共 {len(sampled)} 张）】"})
                for sh in sampled:
                    p = db.resolve_screenshot_path(sh)
                    jpg = capture.image_to_jpeg_bytes(p, max_width=1024, quality=80)
                    if jpg:
                        t_short = (sh.get("captured_at") or "")[11:19]
                        prompt_parts.append({"type": "text", "text": f"截图 #{sh['id']} ({t_short})"})
                        prompt_parts.append({"type": "image", "bytes": jpg, "mime": "image/jpeg"})
                        valid_ids.add(sh["id"])
                        frames_sent += 1
                        images_sent += 1

        res = _call_llm(cfg, prompt_parts, expect_json=True, temperature=0.6)
        parsed = _extract_json(res["text"]) or {}

        ai_title = str(parsed.get("title") or "").strip()[:80]
        ai_summary = str(parsed.get("summary") or "").strip() or res["text"].strip()
        raw_events = parsed.get("events") or []
        ai_events = []
        if isinstance(raw_events, list):
            for ev in raw_events[:12]:
                if isinstance(ev, dict):
                    ai_events.append(
                        {
                            "time": str(ev.get("time") or "").strip(),
                            "text": str(ev.get("text") or ev.get("description") or "").strip(),
                        }
                    )
                elif isinstance(ev, str) and ev.strip():
                    ai_events.append({"time": "", "text": ev.strip()})

        best_ids: list[int] = []
        for raw_id in parsed.get("best_shot_ids") or []:
            try:
                sid_int = int(str(raw_id).lstrip("#"))
                if sid_int in valid_ids and sid_int not in best_ids:
                    best_ids.append(sid_int)
            except Exception:
                continue

        # Update AI-picked flags on screenshots
        for sh in shots:
            should_pick = sh["id"] in best_ids[:6]
            if bool(sh.get("is_ai_picked")) != should_pick:
                db.update_screenshot(sh["id"], {"is_ai_picked": should_pick})

        updated = db.update_session(
            session_id,
            {
                "ai_title": ai_title or f"《{game['name']}》游玩记录",
                "ai_summary": ai_summary,
                "ai_events": ai_events,
                "ai_status": "done",
                "ai_error": "",
                "ai_model": res["model"],
                "ai_tokens_in": res["tokens_in"],
                "ai_tokens_out": res["tokens_out"],
            },
        )
        return {
            "ok": True,
            "session": updated,
            "frames_sent": frames_sent,
            "images_sent": images_sent,
            "tokens_in": res["tokens_in"],
            "tokens_out": res["tokens_out"],
        }
    except BaseException as exc:
        from app.task_manager import TaskCancelledError

        if isinstance(exc, TaskCancelledError):
            db.update_session(session_id, {"ai_status": "idle", "ai_error": ""})
            raise
        if isinstance(exc, Exception):
            db.update_session(session_id, {"ai_status": "error", "ai_error": str(exc)[:500]})
        raise


def _pack_session_frames(
    sess: dict[str, Any],
    settings: dict[str, Any],
    max_highlights: int = 16,
) -> tuple[list[dict[str, Any]], set[int], int]:
    """Pack a session's highlight frames + time-ordered 2x2 contact sheets into prompt parts."""
    shots = sess.get("screenshots") or []
    highlights = [s for s in shots if s.get("is_highlight")]
    process_shots = [s for s in shots if not s.get("is_highlight")]
    max_grids = max(1, int(settings.get("ai_max_grid_images", 40)))
    parts: list[dict[str, Any]] = []
    valid_ids: set[int] = set()
    frames = 0

    chosen_hl = _evenly_sample(highlights, max_highlights)
    if chosen_hl:
        parts.append({"type": "text", "text": f"【玩家手动抓拍的关键瞬间（共 {len(chosen_hl)} 张）】"})
        for sh in chosen_hl:
            jpg = capture.image_to_jpeg_bytes(db.resolve_screenshot_path(sh), max_width=1280, quality=86)
            if jpg:
                parts.append({"type": "text", "text": f"截图 #{sh['id']} ({(sh.get('captured_at') or '')[11:19]})"})
                parts.append({"type": "image", "bytes": jpg, "mime": "image/jpeg"})
                valid_ids.add(sh["id"])
                frames += 1

    if process_shots:
        sampled = _evenly_sample(process_shots, max_grids * 4)
        items = [
            {"id": sh["id"], "path": db.resolve_screenshot_path(sh), "label": f"#{sh['id']} {(sh.get('captured_at') or '')[11:19]}"}
            for sh in sampled
        ]
        sheets = capture.build_contact_sheets(items, cell_size=(640, 360), jpeg_quality=80)
        if sheets:
            parts.append({"type": "text", "text": f"【按时间顺序的过程截图 2×2 拼图（{len(sheets)} 组 / {len(sampled)} 帧）】"})
            for idx, (jpg_bytes, used) in enumerate(sheets, 1):
                parts.append({"type": "text", "text": f"第 {idx} 组（{', '.join(f'#{u['id']}' for u in used)}）："})
                parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})
                for u in used:
                    valid_ids.add(u["id"])
                frames += len(used)
    return parts, valid_ids, frames


_REVIEW_FOCUS = {
    "lol": (
        "你是一名经验丰富的英雄联盟职业教练，正在给玩家做深度赛后复盘。",
        "重点分析：1) 对线期与对位曲线（结合10/15分钟补刀/经济/经验差曲线与镀层塔皮，指出从几分钟开始拉开优势或崩盘）；"
        "2) 阵亡点位与风险模式（结合阵亡地图坐标/区域、单杀还是多人围杀、黑屏总时长与真眼视野，诊断站位过深、无视野压线、越塔或入野问题）；"
        "3) 符文、技能加点与出装节奏（结合具体符文页、主副技能顺序、出装时间轴，评估是否契合对局阵容与节奏，成装节点是否偏慢）；"
        "4) 资源控制与宏观运营（小龙/先锋/巢虫/大龙/推塔伤害与分推抱团决策）。"
        "若数据来自 .rofl 离线回放（无分钟级时间线与坐标），请严格依据10人终局全维数据、同分路对位差距、符文出装、黑屏时长与伤害占比做专业诊断，绝不编造不存在的时间点或位置。"
        "云顶之弈对局则分析阵容成型、经济运营、站位与转型时机。",
    ),
    "generic": (
        "你是一名资深电竞教练，正在给玩家做赛后复盘。",
        "重点分析：开局与节奏、关键对拼与阵亡原因、站位与地图意识、资源/经济运营、团队配合、操作细节与决策失误。",
    ),
}


def review_session(
    session_id: int,
    progress_cb: Callable[[str], None] | None = None,
    auto_sync_lcu: bool = True,
    retry_recent_lcu: bool = False,
) -> dict[str, Any]:
    """Esports post-game review (复盘): coaching-style analysis from screenshots + captured match data.

    For League of Legends sessions, automatically tries to pull & match this session's full LCU timeline
    match record from the running lobby before invoking AI coaching.
    Uses the flagship `writer` model settings (model, thinking depth, provider/API key) for deep tactical analysis.
    If the configured writer model is text-only and screenshots exist, falls back to extracting a concise visual
    observation via the `vision` model first so screenshots are never silently lost.
    """
    from app.config import is_lol_game
    from app.lol_live import ensure_lcu_match_for_session, format_matches_for_prompt

    def _step(msg: str) -> None:
        if progress_cb:
            try:
                progress_cb(msg)
            except Exception:
                pass

    sess = db.get_session(session_id)
    if not sess:
        raise ValueError(f"Session {session_id} not found")
    game = db.get_game(sess["game_id"])
    if not game:
        raise ValueError("Game not found")
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="writer")

    profile = "lol" if is_lol_game(game.get("name", ""), game.get("process_names")) else "generic"
    auto_synced_lcu = False
    if profile == "lol" and auto_sync_lcu:
        _step("正在连接《英雄联盟》大厅并自动匹配本局官方战绩...")
        try:
            sync_res = ensure_lcu_match_for_session(
                session_id,
                limit=20,
                retry_if_recent=retry_recent_lcu,
            )
            if sync_res.get("matched", 0) > 0:
                auto_synced_lcu = True
                refreshed = db.get_session(session_id)
                if refreshed:
                    sess = refreshed
                _step("已自动匹配本局 LCU 完整战绩与时间线，正在调用旗舰写作模型深度复盘...")
            else:
                _step("正在整理对局数据与关键帧，调用旗舰写作模型深度复盘...")
        except Exception:
            _step("正在整理对局数据与关键帧，调用旗舰写作模型深度复盘...")
    else:
        _step("正在整理对局数据与关键帧，调用旗舰写作模型深度复盘...")

    shots = sess.get("screenshots") or []
    matches = sess.get("matches") or []
    if not shots and not matches and not (sess.get("user_note") or "").strip():
        raise ValueError("该次对局没有截图、对局数据或笔记，无法复盘")

    db.update_session(session_id, {"ai_review_status": "running"})
    try:
        role, focus = _REVIEW_FOCUS[profile]
        dur_sec = int(sess.get("duration_seconds") or 0)
        header = (
            f"{role}\n下面是玩家一次《{game['name']}》的游玩记录：\n"
            f"- 开始时间：{sess['started_at']}，时长约 {max(1, round(dur_sec / 60))} 分钟，截图 {len(shots)} 张\n"
        )
        if sess.get("user_note"):
            header += f"- 玩家备注：{sess['user_note']}\n"
        match_txt = format_matches_for_prompt(matches)
        if match_txt:
            header += f"\n【游戏客户端官方对局数据（准确，优先采信）】\n{match_txt}\n"
        else:
            header += "\n（本次没有采集到客户端对局数据，请完全依据截图中可见的计分板、KDA、补刀、小地图、经济与提示信息推断，看不清的不要编造。）\n"

        frame_parts, valid_ids, frames_sent = _pack_session_frames(sess, settings, max_highlights=20)
        writer_is_vision, _ = _infer_model_caps(cfg["model"], cfg["provider"])
        attach_frames_to_writer = bool(frame_parts and writer_is_vision)

        # If the user configured a text-only writer model (e.g. DeepSeek-R1/V3) and screenshots are present,
        # extract concise visual evidence with the vision model first so coaching stays grounded in the frames.
        if frame_parts and not writer_is_vision:
            vision_cfg = _resolve_provider(settings, tier="vision")
            vis_ok, _ = _infer_model_caps(vision_cfg["model"], vision_cfg["provider"])
            vis_ready = vis_ok and (not vision_cfg.get("requires_key", True) or bool(vision_cfg.get("api_key")))
            if vis_ready:
                try:
                    vis_prompt: list[dict[str, Any]] = [
                        {
                            "type": "text",
                            "text": (
                                f"你是电竞比赛画面记录员。请严格按截图事实整理本次《{game['name']}》对局截图中的关键画面证据"
                                "（含可见的截图 #ID、计分板/KDA/补刀/经济/小地图站位/关键团战或阵亡瞬间），"
                                "输出 250~500 字中文要点，供教练做赛后复盘；看不清的不要编造。"
                            ),
                        },
                        *frame_parts,
                    ]
                    vis_res = _call_llm(vision_cfg, vis_prompt, expect_json=False, temperature=0.3)
                    vis_notes = str(vis_res.get("text") or "").strip()
                    if vis_notes:
                        header += f"\n【对局截图画面观察笔记（视觉模型提取）】\n{vis_notes}\n"
                except Exception:
                    pass
            elif not match_txt and not (sess.get("user_note") or "").strip():
                attach_frames_to_writer = True

        header += (
            f"\n{focus}\n"
            "要求：像教练一样直接、具体、可执行，指出具体时间点和画面证据（引用截图 #ID 或对局时间）；优点和问题都要讲，不要空泛鼓励。\n"
            "输出严格 JSON：\n"
            "{\n"
            '  "title": "16字以内的本次对局标题",\n'
            '  "grade": "S/A/B/C/D 之一，综合个人表现评级",\n'
            '  "result": "胜利/失败/多局混合/未知",\n'
            '  "one_liner": "40字以内的一句话总评",\n'
            '  "matches": [{"champion": "英雄/角色", "role": "位置", "result": "胜利/失败/未知", "kda": "K/D/A", "note": "30字以内本局要点"}],\n'
            '  "strengths": ["做得好的地方，每条 40 字以内，2~4 条"],\n'
            '  "mistakes": [{"time": "对局时间或截图ID", "issue": "具体问题", "fix": "下次怎么做"}],\n'
            '  "phases": {"early": "前期/对线", "mid": "中期/资源", "teamfight": "团战/关键对拼", "macro": "运营与决策"},\n'
            '  "action_items": ["下一局最该改进的 3 件事，按优先级排序"],\n'
            '  "best_shot_ids": [最能说明问题或最精彩的 2~5 张截图 ID]\n'
            "}"
        )
        prompt_parts: list[dict[str, Any]] = [{"type": "text", "text": header}]
        if attach_frames_to_writer:
            prompt_parts.extend(frame_parts)

        res = _call_llm(cfg, prompt_parts, expect_json=True, temperature=0.4)
        parsed = _extract_json(res["text"]) or {}

        def _s(v: Any, n: int = 400) -> str:
            return str(v or "").strip()[:n]

        grade = _s(parsed.get("grade"), 2).upper()
        data = {
            "grade": grade if grade in ("S", "A", "B", "C", "D") else "",
            "result": _s(parsed.get("result"), 12),
            "one_liner": _s(parsed.get("one_liner"), 120),
            "matches": [
                {k: _s(m.get(k), 80) for k in ("champion", "role", "result", "kda", "note")}
                for m in (parsed.get("matches") or []) if isinstance(m, dict)
            ][:8],
            "strengths": [_s(x, 160) for x in (parsed.get("strengths") or []) if _s(x)][:5],
            "mistakes": [
                {k: _s(m.get(k), 200) for k in ("time", "issue", "fix")}
                for m in (parsed.get("mistakes") or []) if isinstance(m, dict) and m.get("issue")
            ][:8],
            "phases": {k: _s((parsed.get("phases") or {}).get(k), 400) for k in ("early", "mid", "teamfight", "macro")}
            if isinstance(parsed.get("phases"), dict) else {},
            "action_items": [_s(x, 160) for x in (parsed.get("action_items") or []) if _s(x)][:5],
            "has_match_data": bool(matches),
            "profile": profile,
        }
        if not (data["one_liner"] or data["mistakes"] or data["strengths"]):
            raise ValueError("AI 未返回有效的复盘结构，请重试")

        best_ids: list[int] = []
        for raw_id in parsed.get("best_shot_ids") or []:
            try:
                sid_int = int(str(raw_id).lstrip("#"))
                if sid_int in valid_ids and sid_int not in best_ids:
                    best_ids.append(sid_int)
            except Exception:
                continue
        for sh in shots:
            if sh["id"] in best_ids[:6] and not sh.get("is_ai_picked"):
                db.update_screenshot(sh["id"], {"is_ai_picked": True})

        patch: dict[str, Any] = {
            "ai_review_data": data,
            "ai_review": data["one_liner"],
            "ai_review_status": "done",
            "ai_review_model": res["model"],
            "ai_review_at": db.now_iso(),
        }
        # Give un-summarized esports sessions a proper title & summary too, so one AI call covers both
        if sess.get("ai_status") != "done":
            title = _s(parsed.get("title"), 80)
            patch.update(
                {
                    "ai_title": title or f"《{game['name']}》对局复盘",
                    "ai_summary": data["one_liner"],
                    "ai_status": "done",
                    "ai_error": "",
                    "ai_model": res["model"],
                }
            )
        updated = db.update_session(session_id, patch)
        return {
            "ok": True,
            "session": updated,
            "review": data,
            "frames_sent": frames_sent,
            "has_match_data": bool(matches),
            "auto_synced_lcu": auto_synced_lcu,
        }
    except BaseException as exc:
        db.update_session(session_id, {"ai_review_status": "error" if isinstance(exc, Exception) else ""})
        raise


def generate_game_review(
    game_id: int,
    style: str = "deep",
    custom_prompt: str = "",
    include_images: bool = True,
    deep_scan: bool = True,
    include_web_reviews: bool = True,
    progress_cb: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    """Generate a full game review essay ("小作文") combining visual digest, perf telemetry & online critic consensus."""
    game = db.get_game(game_id)
    if not game:
        raise ValueError("Game not found")

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="writer")
    style_key = style if style in REVIEW_STYLES else "deep"
    style_meta = REVIEW_STYLES[style_key]

    if progress_cb:
        progress_cb(4, f"正在整理《{game['name']}》历程日志、截图与性能实测数据...")

    web_dossier = ""
    web_sources: list[str] = []
    use_google_search = bool(include_web_reviews and cfg.get("web_search_enabled", True))
    if include_web_reviews:
        if progress_cb:
            progress_cb(6, f"正在检索《{game['name']}》网上专业评测、核心玩法与媒体口碑...")
        try:
            rr = review_research.fetch_game_review_dossier(
                game_name=game["name"],
                platform=str(game.get("platform") or ""),
                sub_platform=str(game.get("sub_platform") or ""),
                steam_appid=str(game.get("steam_appid") or ""),
                editions=game.get("editions") or [],
            )
            web_dossier = rr.get("dossier_text") or ""
            web_sources = list(rr.get("sources_used") or [])
        except Exception:
            web_dossier = ""
            web_sources = []

    sessions = list(reversed(db.list_sessions(game_id=game_id, limit=200)))  # chronological
    all_shots = db.list_screenshots(game_id=game_id)
    perf_summary = db.get_game_perf_summary(game_id)
    total_hours = round((game.get("total_seconds") or 0) / 3600.0, 1)
    rec_hours = round((game.get("recorded_seconds") or 0) / 3600.0, 1)
    plat_hours = round((game.get("platform_playtime_seconds") or 0) / 3600.0, 1)
    playtime_detail = (
        f"{total_hours} 小时（官方平台「{game.get('playtime_source') or '校准'}」实测 {plat_hours}h / 本机记录 {rec_hours}h）"
        if (game.get("use_platform_playtime") and plat_hours > rec_hours)
        else f"{total_hours} 小时"
    )

    chrono = sorted(all_shots, key=lambda x: x.get("captured_at") or "")
    use_deep_scan = bool(include_images and deep_scan and len(chrono) > 24)
    digest_text = ""
    digest_cached = False
    frames_analyzed = 0
    map_tokens_in = 0
    map_tokens_out = 0

    if use_deep_scan:
        shot_items: list[dict[str, Any]] = []
        for sh in chrono:
            p = db.resolve_screenshot_path(sh)
            if p.exists():
                shot_items.append(
                    {
                        "id": sh["id"],
                        "path": p,
                        "label": f"{(sh.get('captured_at') or '')[5:16]}",
                        "captured_at": sh.get("captured_at") or "",
                        "caption": sh.get("caption") or "",
                    }
                )
        if len(shot_items) > 24:
            cache_key = (
                f"game:{game_id}:n{len(shot_items)}:"
                f"first{shot_items[0]['id']}:last{shot_items[-1]['id']}:"
                f"{(shot_items[-1]['captured_at'] or '')[:16]}"
            )
            digest_res = _run_map_reduce_visual_digest(
                game_name=game["name"],
                shot_items=shot_items,
                settings=settings,
                cache_key=cache_key,
                game_id=game_id,
                progress_cb=progress_cb,
                max_frames=288,
                batch_frames=48,
            )
            digest_text = digest_res["digest_text"]
            digest_cached = digest_res["cached"]
            frames_analyzed = digest_res["frames_analyzed"]
            map_tokens_in = digest_res["tokens_in"]
            map_tokens_out = digest_res["tokens_out"]
        else:
            use_deep_scan = False

    lines = [
        f"请为玩家撰写《{game['name']}》的专属游戏评测小作文。",
        "",
        "【游戏基础档案】",
        f"- 名称：{game['name']}",
        f"- 平台：{game.get('platform') or 'Windows'}",
        f"- 标签：{', '.join(game.get('genres') or []) or '未分类'}",
        f"- 发行年份：{game.get('release_year') or '未知'}",
        f"- 当前状态：{STATUS_LABELS.get(game.get('status', 'playing'), game.get('status', ''))}",
        f"- 累计游玩：{playtime_detail} / 共 {game.get('session_count', 0)} 次游玩会话 / 共 {len(chrono)} 帧截图与录像帧",
    ]
    if game.get("rating") is not None:
        lines.append(f"- 玩家主观打分：{game['rating']} / 10")
    if game.get("achievements_total"):
        rare_txt = f"（含 {game.get('rare_achievements', 0)} 个稀有成就）" if game.get("rare_achievements") else ""
        lines.append(
            f"- 成就/奖杯进度：{game.get('achievements_unlocked', 0)} / {game.get('achievements_total', 0)}{rare_txt}"
        )
    if game.get("notes"):
        lines.append(f"- 玩家整体感受/备忘：{game['notes']}")

    perf_lines = _format_perf_lines(perf_summary)
    lines.append("")
    if perf_lines:
        lines.append("【本机硬件与性能实测数据（零注入遥测）】")
        lines.extend(perf_lines)
        lines.append(
            "→ 请将上述真实硬件与帧率/显存/温控表现自然融入评测中"
            "（若为深度长评建议设立独立小节如「性能表现与优化体验」），严禁捏造未采集到的具体数值。"
        )
    else:
        lines.append("【性能数据说明】本游戏尚未采集到本地实时帧率/硬件性能遥测，请勿在评测中编造具体 FPS 或硬件跑分数字。")

    lines.append("")
    lines.append("【历次游玩历程时间线】")
    if sessions:
        for idx, s in enumerate(sessions, 1):
            dsec = int(s.get("duration_seconds") or 0)
            dur_lbl = f"{max(1, int(round(dsec / 60.0)))}分钟" if dsec > 0 else "未计入时长"
            title = s.get("ai_title") or f"第 {idx} 次游玩"
            lines.append(f"{idx}. [{s['started_at'][:16]}] ({dur_lbl}) {title}")
            if s.get("ai_summary"):
                lines.append(f"   AI日志：{s['ai_summary']}")
            if s.get("user_note"):
                lines.append(f"   玩家笔记：{s['user_note']}")
    else:
        lines.append("（暂无详细分段日志，请结合游戏档案、视觉档案与截图完成评测。）")

    if digest_text:
        lines.append("")
        lines.append(
            f"【全历程多批次深度看图视觉档案（已按时间线分批扫描 {frames_analyzed} 帧真实游戏画面）】"
        )
        lines.append(digest_text)

    if web_dossier:
        lines.append("")
        lines.append("【网上专业评测、核心玩法与业界口碑参考档案（用于补齐手感、战斗系统、节奏配乐等静态截图不可见维度）】")
        lines.append(web_dossier)

    lines.append("")
    lines.append(
        _build_review_synthesis_guidelines(
            include_images=bool(include_images and chrono),
            include_web_reviews=bool(include_web_reviews),
            has_dossier=bool(web_dossier),
            using_google_search=use_google_search,
        )
    )

    lines.append("")
    lines.append(f"【写作风格要求：{style_meta['label']}】")
    lines.append(style_meta["instruction"])
    if custom_prompt.strip():
        lines.append(f"【玩家补充要求】：{custom_prompt.strip()}")

    lines.append(
        "\n请返回严格 JSON：\n"
        "{\n"
        '  "title": "评测文章主标题（简洁有感染力）",\n'
        '  "rating_suggested": 8.5,\n'
        '  "content": "完整的 Markdown 格式评测正文"\n'
        "}"
    )

    prompt_parts: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]

    # Attach direct visual evidence to the writer model:
    # - When Map-Reduce digest already ran: attach up to 16 representative anchor frames (4 x 2x2 sheets)
    #   for direct aesthetic & mood grounding without wasting writer vision tokens.
    # - Otherwise: pack up to 48 frames in 2x2 sheets (or up to 12 full-res frames when <= 12 shots).
    chosen_shot_ids: list[int] = []
    if include_images and chrono:
        pack_2x2 = bool(settings.get("ai_pack_2x2_grid", True))
        if use_deep_scan and digest_text:
            hl = [s for s in chrono if s.get("is_highlight") or s.get("is_ai_picked")]
            anchors: list[dict[str, Any]] = []
            seen_ids: set[int] = set()
            for sh in _evenly_sample(hl, 8):
                anchors.append(sh)
                seen_ids.add(sh["id"])
            rem_pool = [s for s in chrono if s["id"] not in seen_ids]
            for sh in _evenly_sample(rem_pool, max(0, 16 - len(anchors))):
                anchors.append(sh)
                seen_ids.add(sh["id"])
            anchors.sort(key=lambda x: x.get("captured_at") or "")
            items = [
                {
                    "id": sh["id"],
                    "path": db.resolve_screenshot_path(sh),
                    "label": f"{(sh.get('captured_at') or '')[5:16]}",
                }
                for sh in anchors
            ]
            sheets = capture.build_contact_sheets(items, cell_size=(640, 360), jpeg_quality=82)
            if sheets:
                prompt_parts.append(
                    {
                        "type": "text",
                        "text": f"【附：精选代表画面锚点（共 {len(anchors)} 帧 / {len(sheets)} 组 2×2 拼图，配合上方 {frames_analyzed} 帧深度视觉档案把握画面质感）】",
                    }
                )
                for jpg_bytes, used in sheets:
                    prompt_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})
                    chosen_shot_ids.extend(u["id"] for u in used)
        elif pack_2x2 and len(chrono) > 12:
            if progress_cb:
                progress_cb(30, f"正在打包最多 48 帧游戏画面（2×2 拼图）...")
            sampled = _evenly_sample(chrono, 48)
            items = [
                {
                    "id": sh["id"],
                    "path": db.resolve_screenshot_path(sh),
                    "label": f"{(sh.get('captured_at') or '')[5:16]}",
                }
                for sh in sampled
            ]
            sheets = capture.build_contact_sheets(items, cell_size=(640, 360), jpeg_quality=82)
            if sheets:
                prompt_parts.append(
                    {"type": "text", "text": f"【附：贯穿游玩全历程的 {len(sampled)} 张代表性截图（2×2 拼图共 {len(sheets)} 组）】"}
                )
                for jpg_bytes, used in sheets:
                    prompt_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})
                    chosen_shot_ids.extend(u["id"] for u in used)
            frames_analyzed = len(chosen_shot_ids)
        else:
            if progress_cb:
                progress_cb(30, f"正在准备 {min(len(chrono), 12)} 张高清代表截图...")
            ranked = sorted(
                chrono,
                key=lambda x: (
                    -(1 if x.get("is_highlight") else 0),
                    -(1 if x.get("is_ai_picked") else 0),
                    x.get("captured_at") or "",
                ),
            )
            pool = ranked[:24]
            pool.sort(key=lambda x: x.get("captured_at") or "")
            picked = _evenly_sample(pool, 12)
            if picked:
                prompt_parts.append({"type": "text", "text": f"【附：贯穿旅程的 {len(picked)} 张代表性截图供写作参考】"})
                for sh in picked:
                    jpg = capture.image_to_jpeg_bytes(db.resolve_screenshot_path(sh), max_width=1024, quality=82)
                    if jpg:
                        cap = f"（{sh['caption']}）" if sh.get("caption") else ""
                        prompt_parts.append({"type": "text", "text": f"截图 {sh['captured_at'][:16]}{cap}"})
                        prompt_parts.append({"type": "image", "bytes": jpg, "mime": "image/jpeg"})
                        chosen_shot_ids.append(sh["id"])
            frames_analyzed = len(chosen_shot_ids)

    if progress_cb:
        search_hint = "（结合联网专业评测）" if include_web_reviews else ""
        progress_cb(
            85 if use_deep_scan else 55,
            f"正在调用写作模型（{cfg['model']}）撰写《{game['name']}》{style_meta['label']}{search_hint}...",
        )

    res = _call_llm(
        cfg,
        prompt_parts,
        expect_json=True,
        temperature=0.8,
        use_google_search=use_google_search,
        search_query=f"{game['name']} 游戏 评测 口碑 玩法" if use_google_search else "",
    )
    for gs in (res.get("grounding_sources") or []):
        if gs not in web_sources:
            web_sources.append(gs)
    parsed = _extract_json(res["text"])

    if parsed and parsed.get("content"):
        title = str(parsed.get("title") or f"《{game['name']}》游戏评测").strip()
        content = str(parsed.get("content") or "").strip()
        try:
            rating_sug = float(parsed["rating_suggested"]) if parsed.get("rating_suggested") is not None else None
        except Exception:
            rating_sug = None
    else:
        title = f"《{game['name']}》{style_meta['label']}"
        content = res["text"].strip()
        rating_sug = game.get("rating")

    if progress_cb:
        progress_cb(96, "正在保存评测成稿...")

    review = db.create_review(
        game_id=game_id,
        style=style_key,
        title=title,
        content=content,
        rating_suggested=rating_sug,
        highlight_ids=chosen_shot_ids,
        model_used=res["model"],
    )
    return {
        "ok": True,
        "review": review,
        "deep_scan_used": use_deep_scan,
        "digest_cached": digest_cached,
        "frames_analyzed": frames_analyzed,
        "perf_included": bool(perf_summary),
        "web_reviews_used": bool(include_web_reviews and (web_dossier or res.get("grounding_sources"))),
        "web_sources": web_sources,
        "tokens_in": res["tokens_in"] + map_tokens_in,
        "tokens_out": res["tokens_out"] + map_tokens_out,
    }


def generate_review_from_folder(
    folder_path: str,
    game_name: str = "",
    game_id: int | None = None,
    style: str = "deep",
    custom_prompt: str = "",
    include_videos: bool = True,
    deep_scan: bool = True,
    include_web_reviews: bool = True,
    progress_cb: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    """Generate a game review essay directly from any local screenshot/video folder — with Map-Reduce deep scan!"""
    from app import folder_import, video_import

    root = Path(str(folder_path).strip().strip('"'))
    if not root.exists() or not root.is_dir():
        raise ValueError(f"目录不存在或无法访问：{root}")

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="writer")
    style_key = style if style in REVIEW_STYLES else "deep"
    style_meta = REVIEW_STYLES[style_key]

    if progress_cb:
        progress_cb(3, f"正在扫描目录「{root.name}」内的截图与录像...")

    images, videos = folder_import._iter_media(root, recursive=True, include_videos=include_videos)
    if not images and not videos:
        raise ValueError(f"该目录及子目录下未发现任何图片或视频文件：{root}")

    # Resolve or lightly register target game for storing the review in 文集
    target_game = db.get_game(game_id) if game_id else None
    resolved_name = (game_name or "").strip() or (target_game["name"] if target_game else root.name)
    if not target_game:
        existing = next((g for g in db.list_games() if g["name"].strip().lower() == resolved_name.lower()), None)
        if existing:
            target_game = existing
        else:
            target_game = db.create_game(
                {
                    "name": resolved_name,
                    "platform": "Windows",
                    "status": "playing",
                    "auto_capture": False,
                    "notes": f"直接从截图目录「{root}」生成评测",
                }
            )

    dated_imgs = [(folder_import._extract_timestamp(p)[0], p) for p in images]
    dated_imgs.sort(key=lambda x: x[0])

    # Optionally sample keyframes from videos in this folder into temp files
    temp_dir_obj = None
    vid_frames_info: list[tuple[Any, Path]] = []
    if include_videos and videos:
        import tempfile
        from datetime import timedelta

        temp_dir_obj = tempfile.TemporaryDirectory(prefix="gc_rev_vid_")
        td = Path(temp_dir_obj.name)
        sampled_vids = _evenly_sample(sorted(videos), 16)
        per_vid_cap = max(2, 32 // max(1, len(sampled_vids)))
        if progress_cb:
            progress_cb(6, f"正在从 {len(sampled_vids)} 段录像中抽取代表关键帧...")
        for vi, vp in enumerate(sampled_vids):
            try:
                vmeta = video_import.probe_video(vp)
                dur = float(vmeta["duration_seconds"] or 0.0)
                step = max(2, int(dur / per_vid_cap)) if dur > 0 else 5
                vframes = video_import.extract_video_frames(
                    vp, dur, interval_seconds=step, max_width=960, max_frames=per_vid_cap
                )
                for fi, (off, im) in enumerate(vframes):
                    out_f = td / f"v{vi}_{fi}.jpg"
                    im.save(out_f, format="JPEG", quality=82)
                    vid_frames_info.append((vmeta["started_at"] + timedelta(seconds=off), out_f))
            except Exception:
                continue

    map_tokens_in = 0
    map_tokens_out = 0
    digest_cached = False
    use_deep_scan = False
    frames_analyzed = 0

    try:
        all_dated = sorted(dated_imgs + vid_frames_info, key=lambda x: x[0])
        if not all_dated:
            raise ValueError("未能从目录中读取到任何有效画面")

        span_start = all_dated[0][0].strftime("%Y-%m-%d")
        span_end = all_dated[-1][0].strftime("%Y-%m-%d")
        perf_summary = db.get_game_perf_summary(target_game["id"]) if target_game else {}
        perf_lines = _format_perf_lines(perf_summary)

        web_dossier = ""
        web_sources: list[str] = []
        use_google_search = bool(include_web_reviews and cfg.get("web_search_enabled", True))
        if include_web_reviews:
            if progress_cb:
                progress_cb(7, f"正在检索《{resolved_name}》网上专业评测、核心玩法与媒体口碑...")
            try:
                rr = review_research.fetch_game_review_dossier(
                    game_name=resolved_name,
                    platform=str((target_game or {}).get("platform") or ""),
                    sub_platform=str((target_game or {}).get("sub_platform") or ""),
                    steam_appid=str((target_game or {}).get("steam_appid") or ""),
                    editions=(target_game or {}).get("editions") or [],
                )
                web_dossier = rr.get("dossier_text") or ""
                web_sources = list(rr.get("sources_used") or [])
            except Exception:
                web_dossier = ""
                web_sources = []

        use_deep_scan = bool(deep_scan and len(all_dated) > 24)
        digest_text = ""
        if use_deep_scan:
            folder_hash = hashlib.sha1(str(root.resolve()).lower().encode("utf-8")).hexdigest()[:12]
            cache_key = f"folder:{folder_hash}:i{len(images)}:v{len(videos)}:{span_start}:{span_end}"
            shot_items = [
                {
                    "id": idx + 1,
                    "path": fp,
                    "label": dt.strftime("%m-%d %H:%M"),
                    "captured_at": dt.strftime("%Y-%m-%d %H:%M"),
                    "caption": "",
                }
                for idx, (dt, fp) in enumerate(all_dated)
            ]
            digest_res = _run_map_reduce_visual_digest(
                game_name=resolved_name,
                shot_items=shot_items,
                settings=settings,
                cache_key=cache_key,
                game_id=target_game["id"] if target_game else None,
                progress_cb=progress_cb,
                max_frames=288,
                batch_frames=48,
            )
            digest_text = digest_res["digest_text"]
            digest_cached = digest_res["cached"]
            frames_analyzed = digest_res["frames_analyzed"]
            map_tokens_in = digest_res["tokens_in"]
            map_tokens_out = digest_res["tokens_out"]

        sampled = _evenly_sample(all_dated, 16 if (use_deep_scan and digest_text) else 64)
        if not use_deep_scan:
            frames_analyzed = len(sampled)

        lines = [
            f"请根据玩家本地历史目录中的真实游戏画面，为《{resolved_name}》撰写一篇专属游戏评测小作文。",
            "",
            "【目录素材概览】",
            f"- 游戏名称：{resolved_name}",
            f"- 素材来源目录：{root}",
            f"- 画面跨度：{span_start} 至 {span_end}（目录内共发现 {len(images)} 张截图、{len(videos)} 段录像，本次已深度读取 {frames_analyzed} 帧真实画面）",
        ]
        if perf_lines:
            lines.append("")
            lines.append("【关联本机硬件与性能实测数据】")
            lines.extend(perf_lines)
        else:
            lines.append("- 性能实测：无（评测中请勿编造具体帧数或硬件跑分数字）")

        if digest_text:
            lines.append("")
            lines.append(
                f"【全历程多批次深度看图视觉档案（已按时间线分批扫描 {frames_analyzed} 帧画面）】"
            )
            lines.append(digest_text)

        if web_dossier:
            lines.append("")
            lines.append("【网上专业评测、核心玩法与业界口碑参考档案（用于补齐手感、战斗系统、节奏配乐等静态截图不可见维度）】")
            lines.append(web_dossier)

        lines.append("")
        lines.append(
            _build_review_synthesis_guidelines(
                include_images=True,
                include_web_reviews=bool(include_web_reviews),
                has_dossier=bool(web_dossier),
                using_google_search=use_google_search,
            )
        )

        lines.extend(
            [
                "",
                f"【写作风格要求：{style_meta['label']}】",
                style_meta["instruction"],
            ]
        )
        if custom_prompt.strip():
            lines.append(f"【玩家补充感受与要求】：{custom_prompt.strip()}")
        lines.append(
            "\n请仔细融合上方视觉档案、附带画面以及专业评测口碑，从画面美术到操作手感、战斗系统与节奏体验全面展开，返回严格 JSON：\n"
            "{\n"
            '  "title": "评测文章主标题（简洁有感染力）",\n'
            '  "rating_suggested": 8.5,\n'
            '  "content": "完整的 Markdown 格式评测正文"\n'
            "}"
        )

        prompt_parts: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]
        sheet_items = [
            {"id": idx + 1, "path": fp, "label": dt.strftime("%Y-%m-%d %H:%M")}
            for idx, (dt, fp) in enumerate(sampled)
        ]
        sheets = capture.build_contact_sheets(sheet_items, cell_size=(640, 360), jpeg_quality=82)
        if sheets:
            prompt_parts.append(
                {
                    "type": "text",
                    "text": f"【附：按时间先后排列的代表性画面（2×2 拼图共 {len(sheets)} 组 / {len(sampled)} 帧）】",
                }
            )
            for jpg_bytes, _used in sheets:
                prompt_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})

        if progress_cb:
            search_hint = "（结合联网专业评测）" if include_web_reviews else ""
            progress_cb(
                85 if use_deep_scan else 55,
                f"正在调用写作模型（{cfg['model']}）撰写《{resolved_name}》{style_meta['label']}{search_hint}...",
            )
        res = _call_llm(
            cfg,
            prompt_parts,
            expect_json=True,
            temperature=0.8,
            use_google_search=use_google_search,
            search_query=f"{resolved_name} 游戏 评测 口碑 玩法" if use_google_search else "",
        )
        for gs in (res.get("grounding_sources") or []):
            if gs not in web_sources:
                web_sources.append(gs)
    finally:
        if temp_dir_obj is not None:
            temp_dir_obj.cleanup()

    parsed = _extract_json(res["text"])
    if parsed and parsed.get("content"):
        title = str(parsed.get("title") or f"《{resolved_name}》游戏评测").strip()
        content = str(parsed.get("content") or "").strip()
        try:
            rating_sug = float(parsed["rating_suggested"]) if parsed.get("rating_suggested") is not None else None
        except Exception:
            rating_sug = None
    else:
        title = f"《{resolved_name}》{style_meta['label']}"
        content = res["text"].strip()
        rating_sug = None

    if progress_cb:
        progress_cb(96, "正在保存评测成稿...")

    review = db.create_review(
        game_id=target_game["id"],
        style=style_key,
        title=title,
        content=content,
        rating_suggested=rating_sug,
        highlight_ids=[],
        model_used=res["model"],
    )
    return {
        "ok": True,
        "review": review,
        "deep_scan_used": use_deep_scan,
        "digest_cached": digest_cached,
        "frames_sent": len(sampled),
        "frames_analyzed": frames_analyzed,
        "web_reviews_used": bool(include_web_reviews and (web_dossier or res.get("grounding_sources"))),
        "web_sources": web_sources,
        "tokens_in": res["tokens_in"] + map_tokens_in,
        "tokens_out": res["tokens_out"] + map_tokens_out,
    }


RECAP_TONE_PROMPTS: dict[str, tuple[str, str]] = {
    "warm": (
        "温暖手账风",
        "语气温柔治愈、细腻有画面感，像翻开一本贴满拍立得截图的私人游戏手账，既有温度又能精准戳中玩家的珍贵记忆。",
    ),
    "roast": (
        "毒舌锐评风",
        "语气辛辣吐槽、幽默有梗、拒绝端水，像熟识十年的核心游戏损友，精准调侃玩家的囤游执念、深夜熬夜或偏科口味，但骨子里充满对游戏的热爱。",
    ),
    "chuuni": (
        "中二史诗旁白风",
        "语气采用日式轻小说 / JRPG 剧场版终章旁白口吻，把玩家的游玩数据化作「穿越次元的冒险编年史」，热血中二又不失俏皮趣味。",
    ),
    "magazine": (
        "编辑部特刊总评风",
        "语气采用 Fami通 / Edge 年度特刊主笔口吻，专业犀利地剖析本阶段的游戏重心、跨平台口味演化与发行年代纵深，行文凝练高级。",
    ),
}


def generate_recap_commentary(recap_stats: dict[str, Any], tone: str = "warm") -> dict[str, Any]:
    """Generate a multi-tone recap banner quote, narrative summary, 3 keywords, and persona title."""
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="writer")
    tone_key = (tone or "warm").strip().lower()
    if tone_key not in RECAP_TONE_PROMPTS:
        tone_key = "warm"
    tone_name, tone_guide = RECAP_TONE_PROMPTS[tone_key]

    top_games = recap_stats.get("top_games") or []
    top_lines = [
        f"  {idx}. 《{g['name']}》: {g['hours']} 小时 ({g['share_pct']}%, {g['sessions']}次会话, {STATUS_LABELS.get(g['status'], g['status'])})"
        for idx, g in enumerate(top_games[:6], 1)
    ]
    radar_lines = [f"{r['genre']}({r['score']})" for r in (recap_stats.get("genre_radar") or [])]
    era = recap_stats.get("release_eras") or {}
    peak = recap_stats.get("peak_bucket") or {}
    chrono = recap_stats.get("chronotype") or {}
    camps = recap_stats.get("camp_breakdown") or []
    camp_lines = [f"{c['name']} {c['hours']}h ({c['share_pct']}%)" for c in camps[:5]]
    award_lines = [f"{a['badge']}《{a['game_name']}》({a['metric']})" for a in (recap_stats.get("awards") or [])[:5]]
    yoy = recap_stats.get("yoy_comparison") or {}
    yoy_txt = (
        f"上期 {yoy.get('hours_prev', 0)}h / {yoy.get('games_prev', 0)}款 -> 本期 {yoy.get('hours_now', 0)}h / {yoy.get('games_now', 0)}款"
        if yoy.get("available")
        else "全历程汇总"
    )
    moment_lines = [f"- 【{m.get('kicker', '')}】{m.get('headline', '')}" for m in (recap_stats.get("story_moments") or [])[:5]]
    note_lines = [
        f"- 《{n.get('game_name', '')}》{n.get('date', '')}：「{n.get('text', '')}」"
        for n in (recap_stats.get("memory_notes") or [])[:8]
    ]
    review_lines = [
        f"- 《{r.get('game_name', '')}》评测「{r.get('title', '')}」：{str(r.get('excerpt') or '')[:70]}"
        for r in (recap_stats.get("period_reviews") or [])[:3]
    ]
    champ = recap_stats.get("champion") or {}
    champ_name = champ.get("name") or (top_games[0]["name"] if top_games else "")

    prompt = (
        f"请以【{tone_name}】根据玩家在【{recap_stats.get('label', '本阶段')}】（{recap_stats.get('start_date')} 至 {recap_stats.get('end_date')}）"
        f"的游戏历程数据，生成阶段回顾的「个性金句」「阶段总结」「3 个年度关键词」「阶段人设称号」和「年度短片旁白」。\n"
        f"【风格要求】{tone_guide}\n\n"
        "【最重要的写作红线：拒绝公版模板腔】\n"
        "1. 必须抓住下方「私人故事切片」和「玩家亲手写下的笔记/截图备注/评测」里的具体游戏名、日期、时刻和细节来写，像一个真正翻过他相册的老朋友；换成别人的数据就不成立的句子才是好句子。\n"
        "2. 严禁以下套话与近义表达：「在这段时光里」「跨越了 X 个世界」「倾注了心血」「每一帧都是」「书写了属于你的」「精彩的旅程」「无数个日夜」「满满的回忆」「永不止步」「未完待续」「启程」「心灵的港湾」。\n"
        "3. 少用排比和空泛形容词，多用具体数字和画面感的动作细节；允许一点幽默和怀旧，但不要煽情。\n\n"
        f"【核心数据】\n"
        f"- 总时长：约 {recap_stats.get('total_hours', 0)} 小时 / {recap_stats.get('total_sessions', 0)} 次游戏会话\n"
        f"- 玩过的游戏：{recap_stats.get('games_played', 0)} 款（其中 {recap_stats.get('first_time_games', 0)} 款首次游玩，"
        f"{recap_stats.get('completed_count', 0)} 款已通关，{recap_stats.get('perfect_count', 0)} 款全成就）\n"
        f"- 本阶段绝对主角：《{champ_name}》\n"
        f"- 对比上期：{yoy_txt}\n"
        f"- 阵营分布：{', '.join(camp_lines) or '综合平台'}\n"
        f"- 玩家生物钟：{chrono.get('label', '全天候玩家')}（周末占比 {chrono.get('weekend_pct', 0)}%）\n"
        f"- 截图与高光：{recap_stats.get('screenshots_count', 0)} 张截图 / {recap_stats.get('highlights_count', 0)} 个高光瞬间 / "
        f"{recap_stats.get('reviews_count', 0)} 篇评测\n"
        f"- 最活跃时段：{peak.get('label', '-')}（占 {peak.get('share_pct', 0)}%）\n"
        f"- 偏好类型：{', '.join(radar_lines) or '综合玩家'}\n"
        f"- 发行年代分布：新品 {era.get('new_pct', 0)}% / 近年作品 {era.get('recent_pct', 0)}% / 经典之作 {era.get('classic_pct', 0)}%\n"
        f"- 本期趣味奖项：{'; '.join(award_lines) or '暂无'}\n"
        f"- 最爱游戏 TOP：\n" + ("\n".join(top_lines) or "  暂无数据") + "\n\n"
        "【私人故事切片（从真实游玩记录中挖出，请优先引用）】\n"
        + ("\n".join(moment_lines) or "- 暂无") + "\n\n"
        "【玩家亲手写下的笔记与截图备注（可自然化用或呼应，不要生硬照抄）】\n"
        + ("\n".join(note_lines) or "- 暂无") + "\n"
        + (("【同期评测片段】\n" + "\n".join(review_lines) + "\n") if review_lines else "")
        + "\n请返回严格 JSON：\n"
        "{\n"
        f'  "ai_quote": "1~2句符合【{tone_name}】、紧扣上方具体故事切片或主角游戏、有梗且只属于这位玩家的海报顶部金句（总计20~44个汉字）",\n'
        f'  "ai_summary": "240~420字的【{tone_name}】阶段回顾短文，分 2~3 段，至少引用 2 个具体故事切片或玩家笔记里的细节",\n'
        '  "keywords": ["关键词1", "关键词2", "关键词3"],\n'
        '  "persona_title": "4~8个汉字的阶段玩家人设名片称号（不要带书名号或标点）",\n'
        '  "film_lines": {\n'
        '    "opening": "年度短片开场字幕，12~26字，像电影第一行字幕一样抓人",\n'
        '    "champion": "给绝对主角游戏的一句专属旁白，14~30字，必须提到它的名字或具体特点",\n'
        '    "moments": "串联私人故事切片的一句旁白，14~30字",\n'
        '    "awards": "颁奖典礼开场白，10~22字",\n'
        '    "ending": "片尾最后一句字幕，12~28字，要有余味，不要写「未完待续」"\n'
        "  }\n"
        "}"
    )

    prompt_parts: list[dict[str, Any]] = [{"type": "text", "text": prompt}]

    hl_shots = recap_stats.get("highlight_shots") or []
    if hl_shots:
        sheet_items = []
        for sh in hl_shots[:12]:
            p = db.resolve_screenshot_path(sh)
            if p.exists():
                sheet_items.append(
                    {
                        "id": sh["id"],
                        "path": p,
                        "label": f"{(sh.get('game_name') or '')[:10]} {(sh.get('captured_at') or '')[:10]}",
                    }
                )
        sheets = capture.build_contact_sheets(sheet_items, cell_size=(640, 360), jpeg_quality=78)
        if sheets:
            prompt_parts.append(
                {
                    "type": "text",
                    "text": f"【附：本阶段所选截图目录的代表性游戏画面（共 {len(sheet_items)} 帧），请结合画面氛围一起提炼金句与回顾】",
                }
            )
            for jpg_bytes, _used in sheets[:3]:
                prompt_parts.append({"type": "image", "bytes": jpg_bytes, "mime": "image/jpeg"})

    res = _call_llm(cfg, prompt_parts, expect_json=True, temperature=0.88)
    parsed = _extract_json(res["text"]) or {}
    quote = str(parsed.get("ai_quote") or "").strip()
    summary = str(parsed.get("ai_summary") or "").strip() or res["text"].strip()
    raw_kw = parsed.get("keywords")
    keywords: list[str] = []
    if isinstance(raw_kw, list):
        for item in raw_kw:
            s = str(item or "").strip().lstrip("#").strip()
            if s and s not in keywords:
                keywords.append(s[:12])
    if len(keywords) < 3:
        for fk in (recap_stats.get("default_keywords") or []):
            if fk not in keywords:
                keywords.append(fk)
            if len(keywords) >= 3:
                break
    persona_title = str(parsed.get("persona_title") or "").strip()[:16] or str(recap_stats.get("default_persona") or "次元冒险家")
    if not quote:
        quote = _fallback_quote(recap_stats)
    film_lines: dict[str, str] = {}
    raw_fl = parsed.get("film_lines")
    if isinstance(raw_fl, dict):
        for k in ("opening", "champion", "moments", "awards", "ending"):
            v = str(raw_fl.get(k) or "").strip()
            if v:
                film_lines[k] = v[:80]
    return {
        "ai_quote": quote,
        "ai_summary": summary,
        "keywords": keywords[:3],
        "persona_title": persona_title,
        "film_lines": film_lines,
        "tone": tone_key,
        "model": res["model"],
        "tokens_in": res["tokens_in"],
        "tokens_out": res["tokens_out"],
    }


def _fallback_quote(recap_stats: dict[str, Any]) -> str:
    games = recap_stats.get("games_played", 0)
    hours = recap_stats.get("total_hours", 0)
    perfect = recap_stats.get("perfect_count", 0)
    top = (recap_stats.get("top_games") or [None])[0]
    if perfect >= 2:
        return f"别人看片尾就走，我还得把成就点亮，本阶段已有 {perfect} 款游戏达成全成就。"
    if top and top.get("share_pct", 0) >= 35:
        return f"纵使游戏库深似海，{top['share_pct']}% 的时光还是毫不犹豫献给了《{top['name']}》。"
    if games > 0:
        return f"在 {games} 个截然不同的世界里穿梭了 {hours} 小时，每一帧截图都是冒险的证明。"
    return "记录每一段游戏旅程，让每一次通关都有迹可循。"


_GENERIC_WINDOW_KWS = frozenset({
    "retroarch", "dolphin", "pcsx2", "ppsspp", "rpcs3", "yuzu", "ryujinx", "citra", "azahar",
    "cemu", "xenia", "duckstation", "flycast", "mednafen", "melonds", "mgba", "mesen", "bsnes",
    "snes9x", "bizhawk", "mame", "fbneo", "pegasus", "obs", "obs64", "steam", "epic", "ea",
})


def _build_game_identity_clues(g: dict[str, Any], include_en: bool = True, max_note_len: int = 110) -> str:
    """Build compact high-signal disambiguation clues (en_name, ROM stem, Pegasus/user plot notes, score note).

    Prevents AI from guessing wrong identities for Chinese fan-translated retro titles (e.g. '双翼人' -> 'TwinBee'
    instead of Capcom's 'Legendary Wings' / ROM 'lwings').
    """
    bits: list[str] = []
    name_l = str(g.get("name") or "").strip().lower()
    en = str(g.get("en_name") or "").strip()
    if include_en and en and en.lower() != name_l:
        bits.append(f"英文名:{en}")

    # ROM filename / short ASCII window keyword clue (e.g. 'lwings', 'drgnblz', 'xain')
    rom_clues: list[str] = []
    for ed in (g.get("editions") or []):
        rp = str(ed.get("rom_path") or "").strip()
        if rp:
            stem = Path(rp).stem.strip()
            if stem and stem.lower() not in _GENERIC_WINDOW_KWS and stem.lower() != name_l and stem not in rom_clues:
                rom_clues.append(stem[:48])
    for kw in (g.get("window_keywords") or []):
        s = str(kw or "").strip()
        if s and s.isascii() and len(s) >= 3 and s.lower() not in _GENERIC_WINDOW_KWS and s.lower() != name_l and s not in rom_clues:
            rom_clues.append(s[:40])
    if rom_clues:
        bits.append(f"ROM/标识:{'/'.join(rom_clues[:2])}")

    # Meaningful plot/background notes (skip auto-generated import provenance lines)
    raw_notes = str(g.get("notes") or "").strip()
    if raw_notes:
        clean_lines = [
            ln.strip()
            for ln in raw_notes.splitlines()
            if ln.strip() and not ln.strip().startswith(("由模拟器目录扫描导入", "由历史媒体目录", "同步自 ", "来自 "))
        ]
        plot = re.sub(r"\s+", " ", " ".join(clean_lines)).strip()
        if len(plot) >= 12:
            bits.append(f"备注线索:{plot[:max_note_len]}")

    sc_note = str(g.get("gc_score_note") or "").strip()
    if sc_note:
        bits.append(f"口碑:{sc_note[:50]}")
    return (" | " + " | ".join(bits)) if bits else ""


def batch_tag_games(
    game_ids: list[int] | None = None,
    only_untagged: bool = True,
    max_games: int = 0,
    progress_cb: Any = None,
    cancel_event: Any = None,
    workers: int = 6,
) -> dict[str, Any]:
    """AI refines classification tags concurrently, starting from platform / community tags when available.

    max_games <= 0 processes ALL matching games (全量).
    """
    from app.config import GENRE_PRESETS, is_demo_or_trial_game
    from app import game_tags

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」中配置后再运行 AI 自动打标。")

    # Structured batch classification does not need reasoning chains; MINIMAL cuts thinking bills by 80-95%
    tag_cfg = cap_batch_thinking(cfg, "MINIMAL")

    all_games = db.list_games()
    hide_demos = bool(settings.get("hide_demo_games", True))
    if game_ids:
        wanted = {int(x) for x in game_ids}
        pool = [g for g in all_games if int(g["id"]) in wanted]
    else:
        pool = [
            g for g in all_games
            if not (hide_demos and is_demo_or_trial_game(str(g.get("name") or "")))
            and str(g.get("tag_source") or "") != "manual"
        ]
        if only_untagged:
            # Untagged or only auto (platform) tags -> still worth AI refinement; never touch AI / manual curated ones
            pool = [g for g in pool if str(g.get("tag_source") or "") in ("", "auto")
                    and not (not g.get("tag_source") and (g.get("custom_tags") or []))]
        pool.sort(key=lambda g: (-int(g.get("total_seconds") or 0), -int(g.get("screenshot_count") or 0), int(g["id"])))
        if int(max_games or 0) > 0:
            pool = pool[: int(max_games)]

    if not pool:
        return {"ok": True, "tagged": 0, "total_candidates": 0, "summary_text": "当前范围内所有游戏均已拥有标签！"}

    chunk_size = 30
    chunks = [pool[i : i + chunk_size] for i in range(0, len(pool), chunk_size)]
    eff_workers = max(1, min(12, int(workers or 6), len(chunks)))
    preset_genres_str = "、".join(GENRE_PRESETS)
    vocab_str = "、".join(sorted({v for v in game_tags.STEAM_TAG_MAP.values() if v}))

    if progress_cb:
        progress_cb(
            1,
            f"AI 分类（{eff_workers}路并发）：共 {len(pool)} 款，分 {len(chunks)} 批启动...",
        )

    def _is_implausible_remake_backdate(g: dict[str, Any], yr: int) -> bool:
        """口径 B 护栏：防止原生 Switch 2 (0400) 作品或明确完全重制版被 AI 退回老年代原版年份。"""
        eid = str(g.get("external_id") or "").lower()
        nm = (str(g.get("name") or "") + " " + str(g.get("en_name") or "")).lower()
        if eid.startswith("nintendo_bee_0400") and yr < 2015:
            return True
        if any(k in nm for k in ("remake", "reimagined", "reload", "rebirth", "hd-2d", "hd 2d", "重制", "リメイク")) and yr < 2015:
            return True
        return False

    def _run_chunk(batch: list[dict[str, Any]]) -> int:
        if cancel_event and cancel_event.is_set():
            return 0
        lines = []
        for g in batch:
            eid = str(g.get("external_id") or "").lower()
            fp = str(g.get("platform_first_played") or "")[:4]
            ver_hint = ""
            if eid.startswith("nintendo_bee_0400"):
                ver_hint = f" | 版本线索:原生Switch 2(2025+){f',首玩{fp}' if fp.isdigit() else ''}"
            elif str(g.get("sub_platform") or "").upper() == "PS5" and eid.startswith("psn_ppsa"):
                ver_hint = " | 版本线索:PS5原生版"
            clues = _build_game_identity_clues(g, include_en=True, max_note_len=90)
            lines.append(
                f"- id={g['id']} | 《{g['name']}》 | 平台:{g['platform']}{('/' + g['sub_platform']) if g.get('sub_platform') else ''}{ver_hint}{clues} | 已有类型:{','.join(g.get('genres') or []) or '无'} | 发售年:{g.get('release_year') or '未知'} | 平台标签:{game_tags.format_for_prompt(g)}"
            )
        prompt = (
            "你是一位精通全世代主机、掌机与 PC 游戏的资深编辑。请为以下每款游戏确定 3~5 个最能代表它的中文分类标签（2~6 字），按代表性从高到低排列。\n"
            "【平台标签】来自 Steam 玩家投票与 Bangumi 社区，括号内是相对票数，可信度高：请以它为基础，保留准确且票数高的，去掉过泛或不贴切的（如仅「独立游戏」「氛围感」），合并同义词，并补充平台标签漏掉的核心特征；平台标签为「无」时按你对该作品的了解判断，不确定就少给，不要编造。\n"
            f"优先使用以下词表中的标签（便于统一筛选），确有必要才新造：{vocab_str}\n"
            f"如果某款游戏缺少「已有类型」，请从以下标准类型中选 1~2 个补全：{preset_genres_str}；\n"
            "如果缺少「发售年」且你确信年份，请严格区分「原汁移植」与「完全重制」（不确定填 null）：\n"
            "  ① 原汁原味移植 / 怀旧合集 / 模拟器 ROM / PS1·PSP 官方模拟版（如 ACA NEOGEO、生化危机5 Switch 版、Dino Crisis PS5 经典模拟）填「原作首版年份」；\n"
            "  ② 跨世代「完全重制版 / 重构版」（如 Remake / Reimagined / HD-2D 重制 / 原生 Switch 2(0400) 重制版 / PS5《恶魔之魂》2020 / Switch《纸片马力欧RPG》2024 / PS4《古惑狼三部曲》2017 / PS4《圣剑传说2》2018）必须填「该重制版自身的发售年份」，切勿退回原版老年代。\n"
            "同时请附带该游戏 1~3 个其它语言的官方译名或常见简称放入 aliases（如英文游戏补中文/日文名，中文/日文游戏补英文原名），便于多语言搜索；注意部分复古模拟器中文名为民间汉化译名，严禁将其逐字机翻成不存在的假罗马音、假英文或拼音缩写，不确定宁可少给。\n\n"
            "【待识别游戏列表】\n" + "\n".join(lines) + "\n\n"
            "请返回严格 JSON：\n"
            '{"items": [{"id": 123, "tags": ["魂系", "开放世界", "奇幻冒险"], "genres": ["角色扮演", "动作冒险"], "release_year": 2022, "aliases": ["艾尔登法环", "老头环", "エルデンリング"]}]}'
        )
        res = None
        last_exc: Exception | None = None
        for attempt in range(3):
            if cancel_event and cancel_event.is_set():
                return 0
            try:
                res = _call_llm(
                    tag_cfg,
                    [{"type": "text", "text": prompt}],
                    expect_json=True,
                    temperature=0.35,
                    cancel_event=cancel_event,
                )
                break
            except Exception as exc:
                last_exc = exc
                if _is_non_retryable_ai_error(exc):
                    break
                if attempt < 2:
                    _sleep_cancelable(1.6 * (attempt + 1), cancel_event)
        if res is None:
            raise last_exc or RuntimeError("AI 请求失败")
        parsed = _extract_json(res["text"]) or {}
        items = parsed.get("items") if isinstance(parsed, dict) else None
        if not isinstance(items, list):
            return 0
        by_id = {int(g["id"]): g for g in batch}
        ok_n = 0
        for it in items:
            if cancel_event and cancel_event.is_set():
                return ok_n
            if not isinstance(it, dict):
                continue
            try:
                gid = int(it.get("id"))
            except Exception:
                continue
            g = by_id.get(gid)
            if not g:
                continue
            if not game_ids and str(g.get("tag_source") or "") == "manual":
                continue
            raw_tags = it.get("tags") or []
            clean_tags: list[str] = []
            for t in raw_tags:
                s = str(t or "").strip().lstrip("#").strip()
                if s and len(s) <= 12 and s not in clean_tags:
                    clean_tags.append(s)
            if not clean_tags:
                continue
            patch: dict[str, Any] = {"custom_tags": clean_tags[:6], "tag_source": "ai"}
            if not (g.get("genres") or []):
                valid_g = [str(x).strip() for x in (it.get("genres") or []) if str(x).strip() in GENRE_PRESETS]
                if valid_g:
                    patch["genres"] = valid_g[:3]
            if not g.get("release_year") and isinstance(it.get("release_year"), int) and 1975 <= it["release_year"] <= 2030:
                if not _is_implausible_remake_backdate(g, int(it["release_year"])):
                    patch["release_year"] = int(it["release_year"])
            db.update_game_tags(gid, **patch)
            if isinstance(it.get("aliases"), list) and it["aliases"]:
                try:
                    db.add_game_aliases(gid, [str(x) for x in it["aliases"] if x])
                except Exception:
                    pass
            ok_n += 1
        return ok_n

    tagged_count = 0
    done_chunks = 0
    failed_chunks = 0
    last_err: Exception | None = None
    abort_exc: BaseException | None = None

    ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-tag")
    futs = {ex.submit(_run_chunk, batch): b_idx for b_idx, batch in enumerate(chunks, 1)}
    try:
        for fut in as_completed(futs):
            done_chunks += 1
            try:
                tagged_count += int(fut.result() or 0)
            except Exception as exc:
                failed_chunks += 1
                last_err = exc
            try:
                if cancel_event and cancel_event.is_set():
                    from app.task_manager import TaskCancelledError
                    raise TaskCancelledError("任务已被用户撤销")
                if progress_cb:
                    progress_cb(
                        int(done_chunks / max(1, len(chunks)) * 100),
                        f"AI 分类（{eff_workers}路并发）[{done_chunks}/{len(chunks)}批 · 已打标 {tagged_count}/{len(pool)} 款]",
                    )
            except BaseException as exc:
                abort_exc = exc
                for f in futs:
                    f.cancel()
                break
    finally:
        ex.shutdown(wait=(abort_exc is None), cancel_futures=(abort_exc is not None))

    if abort_exc is not None:
        from app.task_manager import TaskCancelledError
        if isinstance(abort_exc, TaskCancelledError) or (cancel_event and cancel_event.is_set()):
            raise abort_exc if isinstance(abort_exc, TaskCancelledError) else TaskCancelledError("任务已被用户撤销")
        raise abort_exc
    if tagged_count == 0 and last_err is not None:
        raise last_err

    summary = f"AI 批量分类完成（{eff_workers}路并发）：已为 {tagged_count}/{len(pool)} 款游戏打标" + (f"（{failed_chunks} 批失败）" if failed_chunks else "")
    if progress_cb:
        progress_cb(100, summary)
    return {
        "ok": True,
        "tagged": tagged_count,
        "total_candidates": len(pool),
        "failed_batches": failed_chunks,
        "workers": eff_workers,
        "summary_text": summary,
    }



_SEARCH_EXPAND_LOCK = threading.Lock()
_SEARCH_EXPAND_CACHE: dict[str, list[str]] = {}


def expand_search_query(query: str) -> list[str]:
    """Use the fast AI model to expand a game search query into CN / EN / JP / nickname variants (cached)."""
    q = str(query or "").strip()
    if not q or len(q) > 80:
        return []
    key = q.lower()
    with _SEARCH_EXPAND_LOCK:
        if key in _SEARCH_EXPAND_CACHE:
            return list(_SEARCH_EXPAND_CACHE[key])
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key")
    fast_cfg = dict(cfg)
    if fast_cfg.get("provider") == "gemini" and str(fast_cfg.get("thinking_level") or "").upper() not in ("MINIMAL", "LOW"):
        fast_cfg["thinking_level"] = "LOW"
    prompt = (
        f"用户在电子游戏库中搜索：「{q}」。\n"
        "请列出该游戏/系列对应的其它语言官方译名、英文原名、日文原名、中文译名及常见简称（最多 8 个短词，不要多余解释）。\n"
        '仅返回严格 JSON：{"terms": ["Batman: Arkham Knight", "Arkham Knight", "バットマン アーカム・ナイト"]}'
    )
    res = _call_llm(fast_cfg, [{"type": "text", "text": prompt}], expect_json=True, temperature=0.1)
    parsed = _extract_json(res.get("text") or "") or {}
    terms = [str(x).strip() for x in (parsed.get("terms") or []) if str(x).strip() and len(str(x).strip()) <= 80][:10]
    with _SEARCH_EXPAND_LOCK:
        if len(_SEARCH_EXPAND_CACHE) > 200:
            _SEARCH_EXPAND_CACHE.clear()
        _SEARCH_EXPAND_CACHE[key] = list(terms)
    return terms


def batch_build_search_aliases(
    game_ids: list[int] | None = None,
    only_missing: bool = True,
    workers: int = 8,
    progress_cb: Any = None,
    cancel_event: Any = None,
) -> dict[str, Any]:
    """Build CN / EN / JP official names & common nicknames for the whole library concurrently."""
    from app.config import is_demo_or_trial_game

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」中配置后再构建跨语言搜索索引。")

    fast_cfg = cap_batch_thinking(cfg, "MINIMAL")

    all_games = db.list_games()
    hide_demos = bool(settings.get("hide_demo_games", True))
    if game_ids:
        wanted = {int(x) for x in game_ids}
        pool = [g for g in all_games if int(g["id"]) in wanted]
    else:
        pool = [g for g in all_games if not (hide_demos and is_demo_or_trial_game(str(g.get("name") or "")))]
        if only_missing:
            pool = [g for g in pool if not (g.get("aliases") or [])]
        pool.sort(key=lambda g: (-int(g.get("total_seconds") or 0), -int(g.get("screenshot_count") or 0), int(g["id"])))

    if not pool:
        if progress_cb:
            progress_cb(100, "所有游戏均已建立跨语言搜索索引")
        return {"ok": True, "indexed": 0, "total_candidates": 0, "summary_text": "所有游戏均已建立跨语言搜索索引"}

    chunk_size = 40
    chunks = [pool[i : i + chunk_size] for i in range(0, len(pool), chunk_size)]
    eff_workers = max(1, min(12, int(workers or 8), len(chunks)))
    if progress_cb:
        progress_cb(1, f"跨语言搜索索引（{eff_workers}路并发）：共 {len(pool)} 款，分 {len(chunks)} 批启动...")

    def _run_chunk(batch: list[dict[str, Any]]) -> int:
        if cancel_event and cancel_event.is_set():
            return 0
        lines = [
            f"- id={g['id']} | 《{g['name']}》"
            + f" | 平台:{g['platform']}{('/' + g['sub_platform']) if g.get('sub_platform') else ''}"
            + _build_game_identity_clues(g, include_en=True, max_note_len=100)
            for g in batch
        ]
        prompt = (
            "你是精通中、英、日全平台电子游戏的数据库编辑。请为以下每款游戏生成跨语言搜索索引（aliases），让玩家无论搜中文名、英文名、日文名还是常见简称都能秒搜到。\n"
            "规则：\n"
            "1. 每款游戏给出 2~6 个最实用的其它语言译名/原名与常见简称（简体中文官译/俗称、英文原名、日文原名、高频缩写如 老头环/野炊/大表哥2/怪猎/阿卡姆骑士/BOTW/MHXX/P5R）。\n"
            "2. 同时在 en 字段给出规范英文名（不确定填空串）。\n"
            "3. 不要把与原名完全一致的词重复放进 aliases；不确定冷门作品时仅给稳妥译名/罗马音，切勿胡编无关系列名。\n\n"
            "【待索引游戏列表】\n" + "\n".join(lines) + "\n\n"
            "仅返回严格 JSON：\n"
            '{"items": [{"id": 123, "en": "Batman: Arkham Knight", "aliases": ["蝙蝠侠：阿卡姆骑士", "阿卡姆骑士", "蝙蝠侠阿甘骑士", "バットマン アーカム・ナイト"]}]}'
        )
        res = None
        last_exc: Exception | None = None
        for attempt in range(3):
            if cancel_event and cancel_event.is_set():
                return 0
            try:
                res = _call_llm(
                    fast_cfg,
                    [{"type": "text", "text": prompt}],
                    expect_json=True,
                    temperature=0.15,
                    cancel_event=cancel_event,
                )
                break
            except Exception as exc:
                last_exc = exc
                if _is_non_retryable_ai_error(exc):
                    break
                if attempt < 2:
                    _sleep_cancelable(1.5 * (attempt + 1), cancel_event)
        if res is None:
            raise last_exc or RuntimeError("AI 请求失败")
        parsed = _extract_json(res.get("text") or "") or {}
        items = parsed.get("items") if isinstance(parsed, dict) else None
        if not isinstance(items, list):
            return 0
        by_id = {int(g["id"]): g for g in batch}
        ok_n = 0
        for it in items:
            if cancel_event and cancel_event.is_set():
                return ok_n
            if not isinstance(it, dict):
                continue
            try:
                gid = int(it.get("id"))
            except Exception:
                continue
            g = by_id.get(gid)
            if not g:
                continue
            en = str(it.get("en") or "").strip()[:120]
            raw_aliases = it.get("aliases") or []
            clean: list[str] = []
            if en:
                clean.append(en)
            for a in raw_aliases:
                s = str(a or "").strip()
                if s and len(s) <= 100 and s not in clean:
                    clean.append(s)
            if en and not g.get("en_name"):
                try:
                    db.update_game_rating_meta(gid, {"en_name": en})
                except Exception:
                    pass
            if clean:
                db.add_game_aliases(gid, clean[:12])
                ok_n += 1
        return ok_n

    indexed_count = 0
    done_chunks = 0
    failed_chunks = 0
    last_err: Exception | None = None
    abort_exc: BaseException | None = None

    ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-alias")
    futs = {ex.submit(_run_chunk, batch): b_idx for b_idx, batch in enumerate(chunks, 1)}
    try:
        for fut in as_completed(futs):
            done_chunks += 1
            try:
                indexed_count += int(fut.result() or 0)
            except Exception as exc:
                failed_chunks += 1
                last_err = exc
            try:
                if cancel_event and cancel_event.is_set():
                    from app.task_manager import TaskCancelledError
                    raise TaskCancelledError("任务已被用户撤销")
                if progress_cb:
                    progress_cb(
                        int(done_chunks / max(1, len(chunks)) * 100),
                        f"跨语言搜索索引（{eff_workers}路并发）[{done_chunks}/{len(chunks)}批 · 已索引 {indexed_count}/{len(pool)} 款]",
                    )
            except BaseException as exc:
                abort_exc = exc
                for f in futs:
                    f.cancel()
                break
    finally:
        ex.shutdown(wait=(abort_exc is None), cancel_futures=(abort_exc is not None))

    if abort_exc is not None:
        from app.task_manager import TaskCancelledError
        if isinstance(abort_exc, TaskCancelledError) or (cancel_event and cancel_event.is_set()):
            raise abort_exc if isinstance(abort_exc, TaskCancelledError) else TaskCancelledError("任务已被用户撤销")
        raise abort_exc
    if indexed_count == 0 and last_err is not None:
        raise last_err

    summary = f"跨语言搜索索引完成（{eff_workers}路并发）：已索引 {indexed_count}/{len(pool)} 款" + (f"（{failed_chunks} 批失败）" if failed_chunks else "")
    if progress_cb:
        progress_cb(100, summary)
    return {
        "ok": True,
        "indexed": indexed_count,
        "total_candidates": len(pool),
        "failed_batches": failed_chunks,
        "workers": eff_workers,
        "summary_text": summary,
    }


def _needs_chinese_translation(text: str) -> bool:
    """Return True if an official store excerpt is primarily English/Japanese/foreign and needs Chinese translation."""
    s = (text or "").strip()
    if len(s) < 20:
        return False
    zh_chars = len(re.findall(r"[\u4e00-\u9fff]", s))
    kana_chars = len(re.findall(r"[\u3040-\u30ff]", s))
    latin_chars = len(re.findall(r"[A-Za-z]", s))
    # Japanese prose (contains noticeable hiragana/katakana)
    if kana_chars >= 6 and kana_chars >= zh_chars * 0.25:
        return True
    # English / European language prose
    if latin_chars >= 28 and latin_chars > zh_chars * 2.2:
        return True
    if zh_chars < 6 and (latin_chars + kana_chars) >= 20:
        return True
    return False


def _clean_store_html(text: str, max_len: int = 4000) -> str:
    import html as _html
    s = _html.unescape(str(text or ""))
    # Preserve real paragraph breaks while cleaning HTML tags
    s = re.sub(r"</p\s*>|</div\s*>|</h[1-6]\s*>", "\n\n", s, flags=re.I)
    s = re.sub(r"<br\s*/?>|</li\s*>", "\n", s, flags=re.I)
    s = re.sub(r"<li\b[^>]*>", "• ", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"[ \t\r]+", " ", s)
    s = re.sub(r" *\n *", "\n", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    out = s.strip()
    if len(out) <= max_len:
        return out
    # Trim cleanly at the nearest paragraph or sentence boundary rather than mid-sentence
    cut = out[:max_len]
    for sep in ("\n\n", "\n", "。", "！", "？", ". ", "! ", "? "):
        pos = cut.rfind(sep)
        if pos >= int(max_len * 0.65):
            return cut[: pos + len(sep)].strip()
    return cut.strip()


def _fetch_official_store_intro(client: Any, g: dict[str, Any]) -> tuple[str, str, str]:
    """Fast platform-routed FULL official store / box-back blurb fetcher. Returns (text, source, err_hint)."""
    from app import ratings as _rt

    name = str(g.get("name") or "").strip()
    aliases = [str(a).strip() for a in (g.get("aliases") or []) if str(a).strip()]
    en_name = str(g.get("en_name") or "").strip() or (
        name if re.search(r"[A-Za-z]", name) and not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", name) else ""
    )
    if not en_name:
        en_name = next((a for a in aliases if re.search(r"[A-Za-z]", a) and not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", a)), "")
    plat = str(g.get("platform") or "")
    sub = str(g.get("sub_platform") or "")
    appid = str(g.get("steam_appid") or "").strip()
    last_err = ""

    # 1. Steam Official Store API (Simplified Chinese, FULL about_the_game) — with 1 fast retry on transient timeout/429
    if appid and appid.isdigit():
        for _att in range(2):
            try:
                r = client.get(
                    "https://store.steampowered.com/api/appdetails",
                    params={"appids": appid, "l": "schinese", "filters": "short_description,about_the_game"},
                    timeout=5.0,
                )
                if r.status_code == 200:
                    d = ((r.json() or {}).get(appid) or {}).get("data") or {}
                    short_d = _clean_store_html(d.get("short_description") or "", 1200)
                    about_d = _clean_store_html(d.get("about_the_game") or "", 3500)
                    chosen = short_d
                    if about_d and len(about_d) > len(short_d) + 30:
                        if short_d and short_d[:30] not in about_d[:160]:
                            chosen = _clean_store_html(short_d + "\n\n" + about_d, 3500)
                        else:
                            chosen = about_d
                    if len(chosen) >= 24:
                        return chosen, "Steam 商店", ""
                    break
                elif r.status_code == 429:
                    last_err = "Steam 限流(429)"
                    if _att == 0:
                        time.sleep(0.8)
                        continue
                break
            except Exception as exc:
                last_err = f"Steam超时({type(exc).__name__})"
                if _att == 0:
                    time.sleep(0.55)
                    continue

    # 2. Nintendo Official eShop Search API (strictly Nintendo platforms!)
    is_nintendo = plat in ("Switch / NS2",) or sub.upper() in ("WII", "WII U", "3DS", "NDS", "GBA", "GB / GBC", "N64", "SFC", "FC", "NGC")
    if is_nintendo and (en_name or name):
        try:
            q_ns = en_name or name
            q_ns_safe = re.sub(r'([+\-!(){}\[\]^"~*?:\\/]|&&|\|\|)', " ", q_ns)
            q_ns_safe = re.sub(r"\s+", " ", q_ns_safe).strip() or q_ns
            r = client.get(
                "https://searching.nintendo-europe.com/en/select",
                params={"q": q_ns_safe, "fq": "type:GAME", "rows": 3, "wt": "json"},
                timeout=3.8,
            )
            if r.status_code == 200:
                for doc in ((r.json() or {}).get("response") or {}).get("docs") or []:
                    if _rt._names_match(q_ns, str(doc.get("title") or "")):
                        ex = _clean_store_html(doc.get("excerpt") or "", 2000)
                        gi = _clean_store_html(doc.get("game_info") or "", 2500)
                        full_ns = gi if len(gi) > len(ex) + 40 else (ex or gi)
                        if ex and gi and ex[:30] not in gi[:160] and len(gi) > len(ex) + 40:
                            full_ns = _clean_store_html(ex + "\n\n" + gi, 2800)
                        if len(full_ns) >= 28:
                            return full_ns, "Nintendo 商店", ""
        except Exception as exc:
            last_err = f"Nintendo超时({type(exc).__name__})"

    # 3. Xbox / Microsoft Official Store DisplayCatalog (prefer FULL ProductDescription over ShortDescription!)
    if en_name and plat in ("Xbox / XGP", "Xbox 主机", "Windows", "Epic Games", "GOG", "EA App", "Ubisoft"):
        try:
            r = client.get(
                "https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest",
                params={"market": "HK", "languages": "zh-CN,zh-TW,en-US", "query": en_name, "productFamilyNames": "Games"},
                timeout=3.8,
            )
            if r.status_code == 200:
                prods = [p for rs in ((r.json() or {}).get("Results") or []) for p in (rs.get("Products") or []) if p.get("ProductId") and _rt._names_match(en_name, str(p.get("Title") or ""))]
                if prods:
                    pid = prods[0]["ProductId"]
                    r2 = client.get(
                        "https://displaycatalog.mp.microsoft.com/v7.0/products",
                        params={"bigIds": pid, "market": "TW", "languages": "zh-CN,zh-TW,en-US"},
                        timeout=3.8,
                    )
                    if r2.status_code == 200:
                        lp = ((((r2.json() or {}).get("Products") or [{}])[0].get("LocalizedProperties")) or [{}])[0]
                        txt = _clean_store_html(lp.get("ProductDescription") or lp.get("ShortDescription") or "", 3500)
                        if len(txt) >= 28:
                            return txt, "Xbox 商店", ""
        except Exception as exc:
            last_err = f"Xbox商店超时({type(exc).__name__})"

    # 4. Bangumi Official Chinese/Japanese Summary (preserve CJK/Kana aliases for English-named JP games!)
    rel_yr = g.get("release_year")
    cjk_aliases = [
        str(a).strip() for a in aliases
        if str(a or "").strip() and re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", str(a))
    ]
    bgm_queries = [name]
    if en_name and en_name.lower() != name.lower():
        bgm_queries.append(en_name)
    if not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", name):
        bgm_queries.extend(cjk_aliases[:2])
    elif not en_name:
        bgm_queries.extend([str(a).strip() for a in aliases[:2] if str(a or "").strip()])
    bgm_queries = list(dict.fromkeys([q for q in bgm_queries if q]))
    try:
        bgm = _rt.fetch_bangumi(
            client,
            bgm_queries,
            min_votes=0,
            platform=plat,
            sub_platform=sub,
            release_year=rel_yr,
        )
        if bgm and bgm.get("_summary") and len(str(bgm["_summary"])) >= 28:
            return _clean_store_html(str(bgm["_summary"]), 3500), "Bangumi 档案", ""
    except Exception as exc:
        last_err = f"Bangumi异常({type(exc).__name__})"

    # 5. LaunchBox GamesDB Official Back-of-Box Overview (strictly platform- and title-validated!)
    if en_name and (plat in ("模拟器", "掌机实机", "PlayStation") or sub):
        try:
            lb = _rt.fetch_launchbox(client, en_name, sub, platform=plat, release_year=rel_yr)
            if lb and lb.get("_overview") and len(str(lb["_overview"])) >= 28:
                return _clean_store_html(str(lb["_overview"]), 3500), "GamesDB 实体盒背", ""
        except Exception as exc:
            last_err = f"GamesDB超时({type(exc).__name__})"

    return "", "", last_err


def batch_generate_game_descriptions(
    game_ids: list[int] | None = None,
    only_missing: bool = True,
    workers: int = 8,
    progress_cb: Any = None,
    cancel_event: Any = None,
    warn_cb: Any = None,
) -> dict[str, Any]:
    """Fetch authentic official store/box-back excerpts (20-way concurrent with live streaming progress!)
    + generate vivid, spoiler-free Chinese game synopses."""
    from app.config import is_demo_or_trial_game
    import threading
    import httpx

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」中配置后再补全游戏简介。")

    fast_cfg = cap_batch_thinking(cfg, "MINIMAL")

    all_games = db.list_games()
    hide_demos = bool(settings.get("hide_demo_games", True))
    if game_ids:
        wanted = {int(x) for x in game_ids}
        pool = [g for g in all_games if int(g["id"]) in wanted]
    else:
        pool = [g for g in all_games if not (hide_demos and is_demo_or_trial_game(str(g.get("name") or "")))]
        if only_missing:
            pool = [
                g for g in pool
                if (
                    not str(g.get("description") or "").strip()
                    or not str(g.get("official_intro") or "").strip()
                    or _needs_chinese_translation(str(g.get("official_intro") or ""))
                )
            ]
        pool.sort(key=lambda g: (-int(g.get("total_seconds") or 0), -int(g.get("screenshot_count") or 0), int(g["id"])))

    if not pool:
        if progress_cb:
            progress_cb(100, "所有游戏均已有游戏简介与官方介绍")
        return {"ok": True, "described": 0, "total_candidates": 0, "summary_text": "所有游戏均已有游戏简介与官方介绍"}

    proxy = _normalize_proxy_url(settings.get("ai_proxy"))
    cli_kw: dict[str, Any] = {
        "timeout": 4.8,
        "follow_redirects": True,
        "headers": {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0"},
    }
    if proxy:
        cli_kw["proxy"] = proxy

    def _emit_warn(msg: str, fid: int | None = None) -> None:
        if not warn_cb:
            return
        try:
            warn_cb(msg, failed_id=fid)
        except TypeError:
            warn_cb(msg)

    # Step A: High-concurrency (up to 20-way) official store / box-back blurb fetch with LIVE progress, incremental DB save & instant cancel!
    raw_official: dict[int, tuple[str, str]] = {}
    need_store = [g for g in pool if not str(g.get("official_intro") or "").strip() or not only_missing]
    store_errs = 0
    store_failed_ids: list[int] = []
    if need_store:
        s_workers = max(1, min(20, max(12, int(workers or 8) * 2), len(need_store)))
        if progress_cb:
            progress_cb(2, f"官方商店 / 盒背介绍（{s_workers}路并发）：0/{len(need_store)} 款...")
        tls = threading.local()
        clients_open: list[Any] = []
        c_lock = threading.Lock()

        def _gcli() -> httpx.Client:
            c = getattr(tls, "cli", None)
            if c is None:
                c = httpx.Client(**cli_kw)
                tls.cli = c
                with c_lock:
                    clients_open.append(c)
            return c

        def _fetch_one(g_item: dict[str, Any]) -> tuple[int, str, str, str, str]:
            if cancel_event and cancel_event.is_set():
                return int(g_item["id"]), "", "", "", str(g_item.get("name") or "")
            txt, src, err_hint = _fetch_official_store_intro(_gcli(), g_item)
            return int(g_item["id"]), txt, src, err_hint, str(g_item.get("name") or "")

        done_store = 0
        last_rep_ts = 0.0
        abort_store = False
        sex = ThreadPoolExecutor(max_workers=s_workers, thread_name_prefix="gc-store-desc")
        futs = [sex.submit(_fetch_one, g_item) for g_item in need_store]
        try:
            for fut in as_completed(futs):
                if cancel_event and cancel_event.is_set():
                    abort_store = True
                    for f in futs:
                        f.cancel()
                    break
                done_store += 1
                try:
                    gid, txt, src, err_hint, gname = fut.result()
                    if txt:
                        # Hold in memory until Step B AI verifies it matches the target game (never blindly write mismatched blurbs!)
                        raw_official[gid] = (txt, src)
                    elif err_hint:
                        store_errs += 1
                        store_failed_ids.append(gid)
                        _emit_warn(f"官方介绍《{gname[:24]}》：{err_hint}", fid=gid)
                except Exception as exc:
                    store_errs += 1
                    _emit_warn(f"官方介绍拉取异常：{type(exc).__name__}")
                now_m = time.monotonic()
                if progress_cb and (now_m - last_rep_ts >= 0.45 or done_store == len(need_store)):
                    last_rep_ts = now_m
                    pct_s = 2 + int(done_store / max(1, len(need_store)) * 26)
                    err_seg = f" · 异常 {store_errs}" if store_errs else ""
                    progress_cb(
                        pct_s,
                        f"官方商店介绍（{s_workers}路并发）：{done_store}/{len(need_store)} · 命中 {len(raw_official)}{err_seg}",
                    )
        except BaseException:
            abort_store = True
            for f in futs:
                f.cancel()
            raise
        finally:
            sex.shutdown(wait=not abort_store, cancel_futures=abort_store)
            with c_lock:
                for c in clients_open:
                    try:
                        c.close()
                    except Exception:
                        pass
        if abort_store:
            from app.task_manager import TaskCancelledError
            raise TaskCancelledError("任务已被用户撤销")

    # Compute effective official blurb per game (newly fetched in Step A or already stored in DB)
    def _effective_off(g_item: dict[str, Any]) -> str:
        gid_e = int(g_item["id"])
        if gid_e in raw_official:
            return raw_official[gid_e][0]
        return str(g_item.get("official_intro") or "")

    # In only_missing mode, skip games that ALREADY have a Chinese `description`, got NO newly fetched
    # official blurb in Step A, and need NO translation — avoids needlessly rewriting 60+ retro descriptions!
    if only_missing:
        ai_pool = [
            g for g in pool
            if (
                not str(g.get("description") or "").strip()
                or int(g["id"]) in raw_official
                or _needs_chinese_translation(str(g.get("official_intro") or ""))
            )
        ]
    else:
        ai_pool = list(pool)

    if not ai_pool:
        if progress_cb:
            progress_cb(100, "所有游戏简介已就绪（无新增可抓取的官方介绍）")
        return {
            "ok": True,
            "described": 0,
            "total_candidates": len(pool),
            "store_fetched": len(raw_official),
            "store_errors": store_errs,
            "ai_errors": 0,
            "failed_ids": sorted(set(store_failed_ids)),
            "summary_text": "所有游戏简介已就绪（无新增待处理的官方介绍）",
        }

    # Bucket by each game's own workload so 1 foreign official blurb NEVER forces 500 other games down to 3/batch!
    foreign_bucket: list[dict[str, Any]] = []
    zh_official_bucket: list[dict[str, Any]] = []
    no_official_bucket: list[dict[str, Any]] = []
    for g in ai_pool:
        eff_t = _effective_off(g)
        if eff_t and _needs_chinese_translation(eff_t):
            foreign_bucket.append(g)
        elif eff_t:
            zh_official_bucket.append(g)
        else:
            no_official_bucket.append(g)

    chunks: list[tuple[list[dict[str, Any]], bool]] = []
    for i in range(0, len(foreign_bucket), 5):
        chunks.append((foreign_bucket[i : i + 5], True))
    for i in range(0, len(zh_official_bucket), 12):
        chunks.append((zh_official_bucket[i : i + 12], False))
    for i in range(0, len(no_official_bucket), 20):
        chunks.append((no_official_bucket[i : i + 20], False))

    eff_workers = max(1, min(12, int(workers or 8), len(chunks)))
    if progress_cb:
        progress_cb(30, f"AI 精修导读 & 完整官方介绍整理（{eff_workers}路并发）：共 {len(ai_pool)} 款，分 {len(chunks)} 批...")

    def _run_chunk(batch: list[dict[str, Any]], chunk_has_foreign: bool) -> int:
        if cancel_event and cancel_event.is_set():
            return 0
        max_raw_in = 3500 if len(batch) == 1 else (3200 if chunk_has_foreign else 2200)
        lines = []
        for g in batch:
            gid = int(g["id"])
            off_txt, off_src = raw_official.get(gid, (str(g.get("official_intro") or ""), str(g.get("official_intro_source") or "")))
            row = (
                f"- id={gid} | 《{g['name']}》"
                + f" | 平台:{g['platform']}{('/' + g['sub_platform']) if g.get('sub_platform') else ''}"
                + (f" | 年份:{g['release_year']}" if g.get("release_year") else "")
                + _build_game_identity_clues(g, include_en=True, max_note_len=120)
            )
            if off_txt:
                trimmed_off = _clean_store_html(off_txt, max_raw_in) if len(off_txt) > max_raw_in else off_txt
                row += f"\n  [官方原文({off_src})]: {trimmed_off}"
            lines.append(row)

        prompt = (
            "你是资深电子游戏商店文案编辑兼专业本地化译者。请为以下每款游戏输出高质量**简体中文**内容：\n"
            "【串台核验红线（最高优先级）】如果上方提供了 [官方原文]，请先结合游戏的名称、英文名、平台、ROM/备注线索判断它是否确为**同一部作品**！\n"
            "  - 若 [官方原文] 明显串台到了另一款不同厂商/不同年代/不同平台的游戏（或错配成了续作、同名教育软件等），**必须**将 `official_mismatch` 设为 `true`，彻底抛弃该错原文：**严禁照搬或翻译错原文，也严禁在 desc 中写“注：官方原文误匹配…”之类括号吐槽**！\n"
            "1. desc（80~150字）：严格依据目标游戏真身撰写有信息量的「核心玩点导读」，点出开发商/历史地位、核心机制与独特魅力；禁止空泛套话，无剧透。\n"
            "2. official_zh（**完整简体中文官方介绍，严禁中途截断或用“……”省略**）：\n"
            "   - 如果上方提供了**核验无误**的外语（英文/日文）或繁体中文 [官方原文]（`official_mismatch: false`）：**必须完整、忠实、逐段直译全文**为自然流畅的简体中文（保留全部段落与玩法细节，绝不可中途截断、绝不可擅自缩写或保留整段外文）；\n"
            "   - 如果上方提供的 [官方原文] 本身已经是流畅的**简体中文**（`official_mismatch: false`）：**直接返回 `\"\"`**（系统将原封不动保留完整简体中文原文，避免改写缩水并节省开销）；\n"
            "   - 如果未提供 [官方原文] 或已判定 `official_mismatch: true`：仅当你确信知道该作真身在官方商店/实体盒背的完整宣传介绍时，写出贴近官方风格的完整简体中文介绍；若不确定或冷门则填 \"\"。\n"
            "3. score_note（15~35字）：一句精炼准确的游戏口碑定位短评（不认识填 \"\"）。\n\n"
            "【待处理游戏列表】\n" + "\n".join(lines) + "\n\n"
            "仅返回严格 JSON：\n"
            '{"items": [{"id": 123, "official_mismatch": false, "desc": "FromSoftware 与乔治·R·R·马丁联手打造的开放世界动作 RPG...", "official_zh": "走进辽阔的场景与地下迷宫探索未知，挑战困难重重的险境...", "score_note": "开放世界魂系巅峰之作"}]}'
        )
        res = None
        last_exc: Exception | None = None
        for attempt in range(3):
            if cancel_event and cancel_event.is_set():
                return 0
            try:
                res = _call_llm(
                    fast_cfg,
                    [{"type": "text", "text": prompt}],
                    expect_json=True,
                    temperature=0.3,
                    cancel_event=cancel_event,
                )
                break
            except Exception as exc:
                last_exc = exc
                if _is_non_retryable_ai_error(exc):
                    break
                if attempt < 2:
                    _sleep_cancelable(1.5 * (attempt + 1), cancel_event)
        if res is None:
            # Never bypass AI mismatch veto with unverified non-Steam scraped blurbs; surface the failure cleanly
            raise last_exc or RuntimeError("AI 请求失败")
        parsed = _extract_json(res.get("text") or "") or {}
        items = parsed.get("items") if isinstance(parsed, dict) else None
        if not isinstance(items, list):
            return 0
        by_id = {int(g["id"]): g for g in batch}
        ok_n = 0
        for it in items:
            if cancel_event and cancel_event.is_set():
                return ok_n
            if not isinstance(it, dict):
                continue
            try:
                gid = int(it.get("id"))
            except Exception:
                continue
            if gid not in by_id:
                continue
            desc = re.sub(r"\s+", " ", str(it.get("desc") or "").strip())[:450]
            off_zh = str(it.get("official_zh") or "").strip()[:5000]
            raw_mm = it.get("official_mismatch")
            is_mismatch = (raw_mm.strip().lower() in ("true", "1", "yes")) if isinstance(raw_mm, str) else bool(raw_mm)
            existing_desc = str(by_id[gid].get("description") or "").strip()
            existing_off = str(by_id[gid].get("official_intro") or "").strip()
            existing_src = str(by_id[gid].get("official_intro_source") or "").strip()
            raw_t, raw_s = raw_official.get(gid, (existing_off, existing_src))

            # If AI vetoed a mismatched scraped blurb, discard raw_t/raw_s completely (clear or replace with authentic summary)
            clear_official = False
            raw_is_zh = bool(raw_t and not _needs_chinese_translation(raw_t))
            raw_zh_floor = int(min(len(raw_t), max_raw_in) * 0.75)
            if is_mismatch:
                if len(off_zh) >= 20 and not _needs_chinese_translation(off_zh):
                    final_off = off_zh
                    final_src = "官方商店风格摘要"
                else:
                    final_off = ""
                    final_src = ""
                    clear_official = True
            elif len(off_zh) >= 20 and not _needs_chinese_translation(off_zh) and (not raw_is_zh or len(off_zh) >= raw_zh_floor):
                # Accept full Simplified Chinese translation (or converted Traditional Chinese) when not severely truncated
                final_off = off_zh
                final_src = (raw_s + " · 中文译制" if (raw_s and _needs_chinese_translation(raw_t) and "译" not in raw_s) else raw_s) or "官方商店风格摘要"
            elif raw_is_zh:
                # Preserve the FULL lossless original Chinese store/Bangumi description instead of an abbreviated version!
                final_off = raw_t
                final_src = raw_s
            else:
                final_off = ""
                final_src = ""

            save_desc = desc if (len(desc) >= 12 and (not only_missing or not existing_desc or is_mismatch)) else (existing_desc or (desc if len(desc) >= 12 else ""))
            if len(save_desc) >= 12 or len(final_off) >= 20 or clear_official:
                db.update_game_description(
                    gid,
                    description=save_desc,
                    official_intro="" if clear_official else (final_off if final_off else None),
                    official_intro_source="" if clear_official else (final_src if final_off else None),
                    bump_updated_at=False,
                )
                ok_n += 1
            # Piggyback concise one-liner `gc_score_note` for free whenever it's still empty (0 extra API calls!)
            score_note = re.sub(r"\s+", " ", str(it.get("score_note") or "").strip())[:120]
            if (
                len(score_note) >= 6
                and not _needs_chinese_translation(score_note)
                and not str(by_id[gid].get("gc_score_note") or "").strip()
            ):
                try:
                    db.update_game_rating_meta(gid, {"gc_score_note": score_note})
                except Exception:
                    pass
        return ok_n

    described_count = 0
    done_chunks = 0
    failed_chunks = 0
    ai_failed_ids: list[int] = []
    last_err: Exception | None = None
    abort_exc: BaseException | None = None

    ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-desc")
    futs = {ex.submit(_run_chunk, batch, is_for): (b_idx, batch) for b_idx, (batch, is_for) in enumerate(chunks, 1)}
    try:
        for fut in as_completed(futs):
            b_idx, batch = futs[fut]
            done_chunks += 1
            try:
                described_count += int(fut.result() or 0)
            except Exception as exc:
                failed_chunks += 1
                last_err = exc
                for g_fail in batch:
                    ai_failed_ids.append(int(g_fail["id"]))
                _emit_warn(f"AI 简介第 {b_idx} 批（{len(batch)} 款）异常：{type(exc).__name__}", fid=int(batch[0]["id"]) if batch else None)
            try:
                if cancel_event and cancel_event.is_set():
                    from app.task_manager import TaskCancelledError
                    raise TaskCancelledError("任务已被用户撤销")
                if progress_cb:
                    pct = 30 + int(done_chunks / max(1, len(chunks)) * 70)
                    progress_cb(
                        pct,
                        f"游戏简介 & 官方介绍整理（{eff_workers}路并发）[{done_chunks}/{len(chunks)}批 · 已补全 {described_count}/{len(ai_pool)} 款]",
                    )
            except BaseException as exc:
                abort_exc = exc
                for f in futs:
                    f.cancel()
                break
    finally:
        ex.shutdown(wait=(abort_exc is None), cancel_futures=(abort_exc is not None))

    if abort_exc is not None:
        from app.task_manager import TaskCancelledError
        if isinstance(abort_exc, TaskCancelledError) or (cancel_event and cancel_event.is_set()):
            raise abort_exc if isinstance(abort_exc, TaskCancelledError) else TaskCancelledError("任务已被用户撤销")
        raise abort_exc
    if described_count == 0 and last_err is not None:
        raise last_err

    off_hits = len(raw_official)
    summary = (
        f"简介补全完成（{eff_workers}路并发）：已整理 {described_count}/{len(pool)} 款"
        + (f"（含 {off_hits} 条官方商店/盒背原文摘录）" if off_hits else "")
        + (f"（{failed_chunks} 批失败）" if failed_chunks else "")
    )
    if progress_cb:
        progress_cb(100, summary)
    all_failed_ids = sorted(set(store_failed_ids + ai_failed_ids))
    return {
        "ok": True,
        "described": described_count,
        "official_fetched": off_hits,
        "total_candidates": len(pool),
        "failed_batches": failed_chunks,
        "failed_ids": all_failed_ids,
        "store_failed_ids": sorted(set(store_failed_ids)),
        "workers": eff_workers,
        "summary_text": summary,
    }


def ai_identify_pc_folders(
    candidates: list[dict[str, Any]],
    workers: int = 6,
) -> dict[int, dict[str, Any]]:
    """Concurrently classify arbitrary PC folders using AI: filter non-games & extract title/exe/aliases/genres."""
    from app.config import GENRE_PRESETS

    if not candidates:
        return {}
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」中配置后再使用 AI 智能扫描。")

    fast_cfg = cap_batch_thinking(cfg, "MINIMAL")

    preset_genres_str = "、".join(GENRE_PRESETS)
    chunk_size = 25
    chunks = [candidates[i : i + chunk_size] for i in range(0, len(candidates), chunk_size)]
    eff_workers = max(1, min(8, int(workers or 6), len(chunks)))

    def _run(batch: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
        lines = []
        for c in batch:
            exe_txt = ", ".join(c.get("exes") or []) or "无"
            lines.append(
                f"- idx={c['idx']} | 文件夹名: {c['folder_name']} | 候选EXE: [{exe_txt}] | 约 {c.get('size_mb', 0)} MB"
            )
        prompt = (
            "你是资深 PC 游戏库识别专家。以下是用户本地硬盘扫描到的文件夹列表，请逐条判断哪些是**真正的 PC 电子游戏**，并提取规范信息。\n"
            "严格过滤规则（is_game=false）：\n"
            "- 游戏启动器/平台客户端（Steam/WeGame/Epic/GOG/Riot/战网/启动器）\n"
            "- 模拟器本体/纯 ROM 整合包/前端（RetroArch/PCSX2/Ryujinx/天马G 等）\n"
            "- 工具软件/修改器/驱动/运行库/存档备份/攻略/相册/视频/下载临时目录\n"
            "对于真正的游戏（is_game=true）：\n"
            "- name：规范中文常用名（无公认中文名则用规范英文名），去掉版本号/破解组/压缩包后缀（如 v1.16 / Build / CHS / Repack）\n"
            "- en_name：官方英文名\n"
            "- aliases：2~4 个中/英/日译名或常见简称\n"
            "- main_exe：从候选EXE中选最像游戏主程序的一个（忽略 crashhandler / unins / setup / config / launcher），若都不像则填空串\n"
            f"- genres：从 [{preset_genres_str}] 中选 1~2 个\n"
            "- release_year：整数发行年份（原汁移植填原作首版年，跨世代完全重制版如 Remake/Reload/Reimagined/HD-2D 填重制版自身发售年；不确定填 null）\n\n"
            "【待识别目录】\n" + "\n".join(lines) + "\n\n"
            "仅返回严格 JSON：\n"
            '{"items": [{"idx": 0, "is_game": true, "name": "艾尔登法环", "en_name": "ELDEN RING", "aliases": ["老头环", "エルデンリング"], "main_exe": "eldenring.exe", "genres": ["角色扮演", "动作冒险"], "release_year": 2022}]}'
        )
        res = None
        last_exc: Exception | None = None
        for attempt in range(3):
            try:
                res = _call_llm(fast_cfg, [{"type": "text", "text": prompt}], expect_json=True, temperature=0.15)
                break
            except Exception as exc:
                last_exc = exc
                if attempt < 2:
                    time.sleep(1.2 * (attempt + 1))
        if res is None:
            raise last_exc or RuntimeError("AI 智能扫描请求失败")
        parsed = _extract_json(res.get("text") or "") or {}
        out: dict[int, dict[str, Any]] = {}
        for it in (parsed.get("items") or []):
            if not isinstance(it, dict):
                continue
            try:
                idx = int(it.get("idx"))
            except Exception:
                continue
            out[idx] = it
        return out

    merged: dict[int, dict[str, Any]] = {}
    last_err: Exception | None = None
    with ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-pcscan") as ex:
        futs = [ex.submit(_run, b) for b in chunks]
        for fut in as_completed(futs):
            try:
                merged.update(fut.result() or {})
            except Exception as exc:
                last_err = exc
    if not merged and last_err is not None:
        raise last_err
    return merged


def ai_clean_emulator_items(
    items: list[dict[str, Any]],
    workers: int = 8,
    progress_cb: Any = None,
    cancel_event: Any = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Concurrently clean messy ROM titles, filter non-games/BIOS, and attach multilingual aliases & metadata."""
    from app.config import GENRE_PRESETS

    if not items:
        return items, {"cleaned": 0, "filtered": 0}
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        return items, {"cleaned": 0, "filtered": 0, "skipped_no_key": 1}

    fast_cfg = cap_batch_thinking(cfg, "MINIMAL")

    preset_genres_str = "、".join(GENRE_PRESETS)
    chunk_size = 35
    indexed = list(enumerate(items))
    chunks = [indexed[i : i + chunk_size] for i in range(0, len(indexed), chunk_size)]
    eff_workers = max(1, min(10, int(workers or 8), len(chunks)))

    def _run_chunk(batch: list[tuple[int, dict[str, Any]]]) -> dict[int, dict[str, Any]]:
        if cancel_event and cancel_event.is_set():
            return {}
        lines = []
        for idx, it in batch:
            rom_name = Path(str(it.get("rom_path") or "")).name if it.get("rom_path") else ""
            lines.append(
                f"- idx={idx} | 标题:{it.get('title', '')} | 平台:{it.get('sub_platform', '')} | ROM:{rom_name or '无'}"
            )
        prompt = (
            "你是精通全世代经典主机与掌机（FC/SFC/MD/GB/GBA/NDS/3DS/PS1/PS2/PSP/DC/SS/N64/NGC/Wii/Switch/街机）的 ROM 档案整理专家。\n"
            "请检查以下扫描到的模拟器游戏条目：\n"
            "1. 过滤非游戏条目（is_game=false）：BIOS、固件、系统工具盘、金手指工具、纯测试 ROM、无意义坏档。\n"
            "2. 若原标题是编号/乱码/缩写/夹杂大量杂乱标签（如 SLUS-20312、0452 - xxx (U)(Trashman)、mhp3hd），在 clean_title 给出规范中文常用名（或原标准名）；若原标题已经清晰准确，clean_title 填空串保持原样。\n"
            "3. 给出 en_name（官方英文名，若原标题为民间汉化中文译名请结合 ROM 文件名辨认官方原名，严禁逐字机翻成假罗马音/假英文/拼音缩写，不确信填空串）、aliases（2~4 个中/英/日译名及简称）、genres（从 [" + preset_genres_str + "] 选 1~2 个）、release_year（整数或 null）。\n\n"
            "【待识别条目】\n" + "\n".join(lines) + "\n\n"
            "仅返回严格 JSON：\n"
            '{"items": [{"idx": 0, "is_game": true, "clean_title": "", "en_name": "Castlevania: Symphony of the Night", "aliases": ["恶魔城：月下夜想曲", "月下夜想曲", "悪魔城ドラキュラX 月下の夜想曲"], "genres": ["动作冒险"], "release_year": 1997}]}'
        )
        res = None
        for attempt in range(3):
            if cancel_event and cancel_event.is_set():
                return {}
            try:
                res = _call_llm(
                    fast_cfg,
                    [{"type": "text", "text": prompt}],
                    expect_json=True,
                    temperature=0.15,
                    cancel_event=cancel_event,
                )
                break
            except Exception as exc:
                if _is_non_retryable_ai_error(exc):
                    break
                if attempt < 2:
                    _sleep_cancelable(1.3 * (attempt + 1), cancel_event)
        if res is None:
            return {}
        parsed = _extract_json(res.get("text") or "") or {}
        out: dict[int, dict[str, Any]] = {}
        for it in (parsed.get("items") or []):
            if not isinstance(it, dict):
                continue
            try:
                out[int(it.get("idx"))] = it
            except Exception:
                continue
        return out

    ai_map: dict[int, dict[str, Any]] = {}
    done = 0
    aborted_emu = False
    ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-emu")
    futs = {ex.submit(_run_chunk, ch): i for i, ch in enumerate(chunks, 1)}
    try:
        for fut in as_completed(futs):
            done += 1
            try:
                ai_map.update(fut.result() or {})
            except Exception:
                pass
            if cancel_event and cancel_event.is_set():
                aborted_emu = True
                for f in futs:
                    f.cancel()
                from app.task_manager import TaskCancelledError
                raise TaskCancelledError("任务已被用户撤销")
            if progress_cb:
                progress_cb(
                    int(done / max(1, len(chunks)) * 100),
                    f"AI 智能识别清洗 ROM（{eff_workers}路并发）[{done}/{len(chunks)}批]",
                )
    except BaseException:
        aborted_emu = True
        for f in futs:
            f.cancel()
        raise
    finally:
        ex.shutdown(wait=not aborted_emu, cancel_futures=aborted_emu)

    kept: list[dict[str, Any]] = []
    cleaned = 0
    filtered = 0
    for idx, orig in indexed:
        info = ai_map.get(idx)
        if info and info.get("is_game") is False:
            filtered += 1
            continue
        it = dict(orig)
        if info:
            ct = str(info.get("clean_title") or "").strip()
            if ct and len(ct) <= 100:
                it["title"] = ct
                cleaned += 1
            en = str(info.get("en_name") or "").strip()[:120]
            if en:
                it["en_name"] = en
            als = [str(a).strip() for a in (info.get("aliases") or []) if str(a).strip()][:10]
            if als:
                it["aliases"] = als
            gs = [str(g).strip() for g in (info.get("genres") or []) if str(g).strip() in GENRE_PRESETS]
            if gs:
                it["genres"] = gs[:3]
            ry = info.get("release_year")
            if isinstance(ry, int) and 1975 <= ry <= 2030:
                it["release_year"] = ry
        kept.append(it)
    return kept, {"cleaned": cleaned, "filtered": filtered}


def ai_match_launch_paths(
    games: list[dict[str, Any]],
    local_candidates: list[dict[str, Any]],
    installed_launchers: list[dict[str, str]],
    workers: int = 6,
    progress_cb: Any = None,
    cancel_event: Any = None,
) -> dict[int, dict[str, Any]]:
    """Use concurrent AI to match unconfigured PC games to real local folders, shortcuts, or platform launchers."""
    if not games or (not local_candidates and not installed_launchers):
        return {}
    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        return {}

    fast_cfg = cap_batch_thinking(cfg, "MINIMAL")

    cand_lines = []
    for c in local_candidates[:160]:
        exes = ", ".join((c.get("exes") or [])[:5])
        cand_lines.append(
            f"- c_idx={c['idx']} | 类型:{c.get('kind', 'dir')} | 名:{c.get('name', '')} | 路径:{c.get('path', '')}"
            + (f" | EXE:[{exes}]" if exes else "")
        )
    cand_block = "\n".join(cand_lines) or "（无本地未匹配目录/快捷方式）"
    lnch_block = ", ".join(f"{l['id']}({l['label']})" for l in installed_launchers) or "无"

    chunk_size = 30
    chunks = [games[i : i + chunk_size] for i in range(0, len(games), chunk_size)]
    eff_workers = max(1, min(8, int(workers or 6), len(chunks)))

    def _run(batch: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
        if cancel_event and cancel_event.is_set():
            return {}
        g_lines = []
        for g in batch:
            als = ", ".join((g.get("aliases") or [])[:4])
            g_lines.append(
                f"- id={g['id']} | 《{g['name']}》"
                + (f" | en:{g['en_name']}" if g.get("en_name") else "")
                + (f" | 别名:{als}" if als else "")
                + f" | 平台:{g.get('platform', '')}"
            )
        prompt = (
            "你是 Windows 游戏启动路径匹配助手。请将【待配置游戏】与【本机候选目录/快捷方式】进行严格精确匹配。\n"
            "严格原则：\n"
            "1. 只有当你**非常确信**某款游戏对应某个本机候选（c_idx）时才输出匹配，绝不硬凑或猜错游戏（续作/不同代不能乱配）。\n"
            "2. 若匹配到的是目录，请从其 EXE 列表中选出最正确的游戏主程序填入 main_exe（避开 crashhandler / unins / setup）；若是快捷方式，main_exe 留空。\n"
            "3. 若某款游戏必须通过本机已安装的专属平台启动器运行（且本机确实装了对应游戏目录或专属网游如战网/米哈游/WeGame/Riot），可在 launcher_id 填入对应启动器 id，server 填区服名（如 国服/国际服）。\n"
            f"【本机已安装平台启动器】{lnch_block}\n\n"
            f"【本机候选目录与快捷方式】\n{cand_block}\n\n"
            f"【待配置游戏】\n" + "\n".join(g_lines) + "\n\n"
            "仅返回确定命中的匹配项（未命中的不要输出），严格 JSON：\n"
            '{"matches": [{"id": 123, "c_idx": 5, "main_exe": "sekiro.exe", "launcher_id": "", "server": ""}]}'
        )
        res = None
        for attempt in range(2):
            if cancel_event and cancel_event.is_set():
                return {}
            try:
                res = _call_llm(
                    fast_cfg,
                    [{"type": "text", "text": prompt}],
                    expect_json=True,
                    temperature=0.1,
                    cancel_event=cancel_event,
                )
                break
            except Exception as exc:
                if _is_non_retryable_ai_error(exc):
                    break
                if attempt == 0:
                    _sleep_cancelable(1.2, cancel_event)
        if res is None:
            return {}
        parsed = _extract_json(res.get("text") or "") or {}
        out: dict[int, dict[str, Any]] = {}
        for m in (parsed.get("matches") or []):
            if not isinstance(m, dict):
                continue
            try:
                gid = int(m.get("id"))
            except Exception:
                continue
            out[gid] = m
        return out

    merged: dict[int, dict[str, Any]] = {}
    done = 0
    aborted_launch = False
    ex = ThreadPoolExecutor(max_workers=eff_workers, thread_name_prefix="gc-ai-launch")
    futs = [ex.submit(_run, b) for b in chunks]
    try:
        for fut in as_completed(futs):
            done += 1
            try:
                merged.update(fut.result() or {})
            except Exception:
                pass
            if cancel_event and cancel_event.is_set():
                aborted_launch = True
                for f in futs:
                    f.cancel()
                from app.task_manager import TaskCancelledError
                raise TaskCancelledError("任务已被用户撤销")
            if progress_cb:
                progress_cb(
                    int(done / max(1, len(chunks)) * 100),
                    f"AI 智能匹配启动路径（{eff_workers}路并发）[{done}/{len(chunks)}批 · 命中 {len(merged)} 款]",
                )
    except BaseException:
        aborted_launch = True
        for f in futs:
            f.cancel()
        raise
    finally:
        ex.shutdown(wait=not aborted_launch, cancel_futures=aborted_launch)
    return merged


# ==============================================================================
# Secret Arcade · AI Inspiration Composer (Unified v3_score Multi-Track Schema)
# ==============================================================================
_NOTE_NAME_PC = {
    "c": 0, "c#": 1, "db": 1, "d": 2, "d#": 3, "eb": 3,
    "e": 4, "fb": 4, "e#": 5, "f": 5, "f#": 6, "gb": 6,
    "g": 7, "g#": 8, "ab": 8, "a": 9, "a#": 10, "bb": 10,
    "b": 11, "cb": 11,
}
_NOTE_RE = re.compile(r"^\s*([A-Ga-g])([#b]?)(-?\d)\s*$")
_CHORD_RE = re.compile(r"^\s*([A-Ga-g])([#b]?)([^/\s]*)(?:/([A-Ga-g][#b]?))?\s*$")

_VALID_AI_INSTS = {"piano", "rhodes", "violin", "guitar", "musicbox", "harpsichord", "flute", "synth"}
_VALID_AI_PRODS = {"mitchie_m", "ryo", "deco27", "wowaka", "kz", "40mp"}
_VALID_AI_SECS = {"intro", "verse", "pre", "chorus", "bridge", "outro"}
_VALID_AI_TEX = {"sparse", "groove", "breakdown", "full", "fill"}


def _parse_midi_token(tok: Any, lo: int = 48, hi: int = 96) -> int:
    if isinstance(tok, (int, float)):
        m = int(round(tok))
        return max(lo, min(hi, m)) if m > 0 else 0
    s = str(tok or "").strip()
    if not s:
        return 0
    if s.isdigit():
        m = int(s)
        return max(lo, min(hi, m)) if m > 0 else 0
    m = _NOTE_RE.match(s)
    if not m:
        return 0
    pc = _NOTE_NAME_PC.get((m.group(1) + m.group(2)).lower())
    if pc is None:
        return 0
    octave = int(m.group(3))
    midi = (octave + 1) * 12 + pc
    while midi < lo:
        midi += 12
    while midi > hi:
        midi -= 12
    return midi


def _parse_chord_spec(spec: Any, fallback_chord: list[int] | None = None) -> tuple[list[int], int, str]:
    """Parse a chord symbol ('Ebmaj7', 'Fm7', 'G7/B', 'C#dim7') or MIDI array into (notes, bass, sym)."""
    if isinstance(spec, list) and spec:
        nums = [int(round(x)) for x in spec if isinstance(x, (int, float)) and 36 <= x <= 84]
        if nums:
            return nums[:4], max(36, nums[0] - 12), "Custom"
    s = str(spec or "").strip()
    m = _CHORD_RE.match(s)
    if not m:
        fb = fallback_chord or [60, 64, 67]
        return list(fb), max(36, fb[0] - 12), s or "C"
    root_pc = _NOTE_NAME_PC.get((m.group(1) + m.group(2)).lower(), 0)
    qual = (m.group(3) or "").strip()
    ql = qual.lower()
    slash = (m.group(4) or "").strip()

    # Keep chord root comfortably around C4..B4 (57..68)
    root = 60 + root_pc
    if root > 68:
        root -= 12
    bass = root - 12
    if slash:
        sp = _NOTE_NAME_PC.get(slash.lower())
        if sp is not None:
            bass = 48 + sp
            if bass > 55:
                bass -= 12

    if "dim7" in ql or "o7" in ql:
        ivs = [0, 3, 6, 9]
    elif "m7b5" in ql or "ø" in ql or "half" in ql:
        ivs = [0, 3, 6, 10]
    elif "dim" in ql:
        ivs = [0, 3, 6]
    elif "aug" in ql or "+" in ql:
        ivs = [0, 4, 8]
    elif "sus4" in ql:
        ivs = [0, 5, 7]
    elif "sus2" in ql:
        ivs = [0, 2, 7]
    elif "maj9" in ql or "△9" in ql:
        ivs = [0, 4, 7, 14]
    elif "maj7" in ql or "△7" in ql or "m7+" in ql:
        ivs = [0, 4, 7, 11]
    elif "add9" in ql:
        ivs = [0, 4, 7, 14]
    elif "m9" in ql or "min9" in ql:
        ivs = [0, 3, 7, 14]
    elif ql.startswith("m7") or "min7" in ql:
        ivs = [0, 3, 7, 10]
    elif ql.startswith("m6") or "min6" in ql:
        ivs = [0, 3, 7, 9]
    elif ql.startswith("m") and not ql.startswith("maj"):
        ivs = [0, 3, 7]
    elif ql == "6" or ql.startswith("maj6"):
        ivs = [0, 4, 7, 9]
    elif "9" in ql:
        ivs = [0, 4, 7, 14]
    elif "7" in ql:
        ivs = [0, 4, 7, 10]
    else:
        ivs = [0, 4, 7]

    notes = [root + iv for iv in ivs]
    return notes, bass, s


def _compile_ai_score_to_v3(raw: dict[str, Any], user_prompt: str = "") -> dict[str, Any]:
    """Validate, sanitize, and compile LLM bar-coordinate score JSON into unified v3_score."""
    title = str(raw.get("title") or "").strip()[:48] or "AI 灵感原创曲"
    subtitle = str(raw.get("subtitle") or user_prompt or "AI 定制原创").strip()[:48]
    try:
        bpm = max(68, min(184, int(round(float(raw.get("bpm") or 120)))))
    except Exception:
        bpm = 120
    key_str = str(raw.get("key") or "C").strip()[:12]
    time_sig = str(raw.get("time_sig") or "4/4").strip()
    if time_sig not in ("4/4", "3/4", "6/8"):
        time_sig = "4/4"
    steps_per_bar = 16 if time_sig == "4/4" else 12
    beats_per_bar = 4 if time_sig == "4/4" else 3
    try:
        swing = max(0.0, min(0.28, float(raw.get("swing") or 0.0)))
    except Exception:
        swing = 0.0
    if time_sig != "4/4":
        swing = 0.0

    lead_inst = str(raw.get("lead_instrument") or "piano").strip().lower()
    if lead_inst not in _VALID_AI_INSTS:
        lead_inst = "piano"
    counter_inst = str(raw.get("counter_instrument") or "musicbox").strip().lower()
    if counter_inst not in _VALID_AI_INSTS:
        counter_inst = "musicbox"
    prod_style = str(raw.get("producer_style") or "mitchie_m").strip().lower()
    if prod_style not in _VALID_AI_PRODS:
        prod_style = "mitchie_m"

    bars_in = raw.get("bars")
    if not isinstance(bars_in, list) or len(bars_in) < 4:
        raise RuntimeError("AI 返回的乐谱小节过少，无法编曲，请重试一次。")
    bars_in = bars_in[:32]

    beat_sec = 60.0 / bpm
    step16_sec = beat_sec / 4.0
    bar_sec = beat_sec * beats_per_bar

    def _swing_off(s16: float) -> float:
        t = s16 * step16_sec
        if time_sig == "4/4" and swing > 0.01:
            r = int(round(s16)) % 4
            if r == 2:
                t += swing * (step16_sec * 2.0)
            elif r == 3:
                t += swing * step16_sec
        return t

    chord_bars: list[dict[str, Any]] = []
    lead_events: list[dict[str, Any]] = []
    counter_events: list[dict[str, Any]] = []
    sec_runs: list[dict[str, Any]] = []
    last_chord = [60, 64, 67]

    sec_labels = {
        "intro": "前奏",
        "verse": "主歌",
        "pre": "蓄力",
        "chorus": "副歌 🔥",
        "bridge": "桥段",
        "outro": "尾声",
    }

    for bi, b in enumerate(bars_in):
        if not isinstance(b, dict):
            continue
        sec_name = str(b.get("section") or ("chorus" if bi >= len(bars_in) // 2 else "verse")).strip().lower()
        if sec_name not in _VALID_AI_SECS:
            sec_name = "verse"
        tex = str(b.get("texture") or ("full" if sec_name == "chorus" else ("sparse" if sec_name in ("intro", "outro") else "groove"))).strip().lower()
        if tex not in _VALID_AI_TEX:
            tex = "full" if sec_name == "chorus" else "groove"

        ch1, bs1, sym1 = _parse_chord_spec(b.get("chord"), last_chord)
        last_chord = ch1
        half_raw = b.get("half_chord")
        ch2, bs2 = None, None
        if half_raw:
            ch2, bs2, _ = _parse_chord_spec(half_raw, ch1)

        bar_t = bi * bar_sec
        is_last_of_sec = (bi == len(bars_in) - 1) or (
            isinstance(bars_in[bi + 1], dict) and str(bars_in[bi + 1].get("section") or "").lower() != sec_name
        )
        chord_bars.append({
            "bar": bi,
            "t": round(bar_t, 4),
            "dur": round(bar_sec, 4),
            "chord": ch1,
            "bass": bs1,
            "sym": sym1,
            "halfChord": ch2,
            "halfBass": bs2,
            "section": sec_name,
            "texture": tex,
            "isFill": bool(tex == "fill" or (is_last_of_sec and sec_name in ("verse", "pre", "bridge"))),
        })

        if not sec_runs or sec_runs[-1]["name"] != sec_name:
            sec_runs.append({
                "name": sec_name,
                "t0": round(bar_t, 4),
                "t1": round(bar_t + bar_sec, 4),
                "bar0": bi,
                "bar1": bi + 1,
                "label": sec_labels.get(sec_name, sec_name),
            })
        else:
            sec_runs[-1]["t1"] = round(bar_t + bar_sec, 4)
            sec_runs[-1]["bar1"] = bi + 1

        # Parse Lead Notes: [step16, dur16, midi_or_name, vel?]
        for ev in (b.get("lead") or []):
            if not isinstance(ev, (list, tuple)) or len(ev) < 3:
                continue
            try:
                s16 = float(ev[0])
                d16 = max(1.0, min(float(steps_per_bar * 2), float(ev[1])))
            except Exception:
                continue
            if s16 < 0 or s16 >= steps_per_bar:
                continue
            midi = _parse_midi_token(ev[2], lo=52, hi=94)
            if midi <= 0:
                continue
            vel = 0.85
            if len(ev) >= 4:
                try:
                    vel = max(0.45, min(1.0, float(ev[3])))
                except Exception:
                    vel = 0.85
            t = max(0.0, bar_t + _swing_off(s16))
            dur_s = max(0.08, d16 * step16_sec * 0.94)
            si = int(round(s16))
            is_beat = (si in (0, 6)) if time_sig == "6/8" else (si % 4 == 0)
            div = 4 if is_beat else (8 if si % 2 == 0 else (12 if time_sig == "6/8" else 16))
            lead_events.append({
                "t": round(t, 4),
                "dur": round(dur_s, 4),
                "midi": midi,
                "vel": round(vel, 2),
                "div": div,
                "isStrong": bool(is_beat or d16 >= 6),
                "isDownbeat": bool(si == 0),
                "section": sec_name,
                "bar": bi,
            })

        # Parse Optional Counter-Melody Notes
        for ev in (b.get("counter") or []):
            if not isinstance(ev, (list, tuple)) or len(ev) < 3:
                continue
            try:
                s16 = float(ev[0])
                d16 = max(1.0, min(float(steps_per_bar), float(ev[1])))
            except Exception:
                continue
            if s16 < 0 or s16 >= steps_per_bar:
                continue
            midi = _parse_midi_token(ev[2], lo=50, hi=94)
            if midi <= 0:
                continue
            vel = 0.54
            if len(ev) >= 4:
                try:
                    vel = max(0.30, min(0.75, float(ev[3])))
                except Exception:
                    vel = 0.54
            counter_events.append({
                "t": round(max(0.0, bar_t + _swing_off(s16)), 4),
                "dur": round(max(0.08, d16 * step16_sec * 0.94), 4),
                "midi": midi,
                "vel": round(vel, 2),
                "inst": counter_inst,
            })

    if len(lead_events) < 10:
        raise RuntimeError("AI 生成的旋律音符过少，请换个灵感关键词重试一次。")

    # Link nextBass for walking bass transitions & clean note overlaps
    for i in range(len(chord_bars)):
        chord_bars[i]["nextBass"] = chord_bars[(i + 1) % len(chord_bars)]["bass"]

    lead_events.sort(key=lambda x: x["t"])
    dedup_lead: list[dict[str, Any]] = []
    for ev in lead_events:
        if dedup_lead and ev["t"] - dedup_lead[-1]["t"] < 0.04:
            continue
        if dedup_lead and dedup_lead[-1]["t"] + dedup_lead[-1]["dur"] > ev["t"] - 0.01:
            dedup_lead[-1]["dur"] = round(max(0.06, (ev["t"] - dedup_lead[-1]["t"]) * 0.94), 4)
        dedup_lead.append(ev)
    lead_events = dedup_lead
    counter_events.sort(key=lambda x: x["t"])

    # If the song is concise (< 34s), cleanly append a triumphant repeat of the second half so gameplay feels rich!
    total_dur = len(chord_bars) * bar_sec
    if total_dur < 34.0 and len(chord_bars) >= 8:
        rep_start = len(chord_bars) // 2
        rep_offset_t = total_dur
        rep_base_t = chord_bars[rep_start]["t"]
        base_bar_n = len(chord_bars)
        orig_bars = list(chord_bars[rep_start:])
        for k, ob in enumerate(orig_bars):
            nb = dict(ob)
            nb["bar"] = base_bar_n + k
            nb["t"] = round(rep_offset_t + (ob["t"] - rep_base_t), 4)
            chord_bars.append(nb)
        for ev in list(lead_events):
            if ev["t"] >= rep_base_t - 0.01:
                ne = dict(ev)
                ne["t"] = round(rep_offset_t + (ev["t"] - rep_base_t), 4)
                ne["bar"] = base_bar_n + (ev["bar"] - rep_start)
                lead_events.append(ne)
        for ev in list(counter_events):
            if ev["t"] >= rep_base_t - 0.01:
                ne = dict(ev)
                ne["t"] = round(rep_offset_t + (ev["t"] - rep_base_t), 4)
                counter_events.append(ne)
        for sr in list(sec_runs):
            if sr["bar0"] >= rep_start:
                ns = dict(sr)
                ns["t0"] = round(rep_offset_t + (sr["t0"] - rep_base_t), 4)
                ns["t1"] = round(rep_offset_t + (sr["t1"] - rep_base_t), 4)
                ns["bar0"] = base_bar_n + (sr["bar0"] - rep_start)
                ns["bar1"] = base_bar_n + (sr["bar1"] - rep_start)
                sec_runs.append(ns)
        for i in range(len(chord_bars)):
            chord_bars[i]["nextBass"] = chord_bars[(i + 1) % len(chord_bars)]["bass"]
        total_dur = len(chord_bars) * bar_sec

    vocal_notes = [
        {
            "time": e["t"],
            "dur": e["dur"],
            "midi": e["midi"],
            "txt": "♪",
            "section": "副歌" if e["section"] == "chorus" else "主歌",
            "art": "inst",
        }
        for e in lead_events
    ]

    return {
        "schema": "v3_score",
        "title": f"✨ {title}",
        "artist": f"AI 灵感作曲 · {subtitle}",
        "bpm": bpm,
        "key": key_str,
        "time_sig": time_sig,
        "beats_per_bar": beats_per_bar,
        "swing": round(swing, 3),
        "duration": round(total_dur, 2),
        "bar_count": len(chord_bars),
        "is_instrumental": True,
        "lead_instrument": lead_inst,
        "counter_instrument": counter_inst,
        "producer_style": prod_style,
        "pad_vol": 0.046,
        "sections": sec_runs,
        "chord_bars": chord_bars,
        "lead_events": lead_events,
        "counter_events": counter_events,
        "vocal_notes": vocal_notes,
        "source_kind": "ai_arrange",
    }


def ai_compose_rhythm_track(
    prompt: str = "",
    style_hint: str = "",
    progress_cb: Callable[[int, str], None] | None = None,
    cancel_event: Any = None,
) -> dict[str, Any]:
    """Use the user's configured LLM to compose an original, unformulaic multi-track v3_score."""
    def _emit(pct: int, msg: str) -> None:
        if progress_cb is None:
            return
        try:
            progress_cb(max(0, min(99, int(pct))), str(msg or ""))
        except Exception:
            pass

    def _check_cancel() -> None:
        if cancel_event is not None and cancel_event.is_set():
            from app.task_manager import TaskCancelledError
            raise TaskCancelledError("AI 谱曲已撤销")

    _check_cancel()
    _emit(8, "正在连接 AI 作曲模型...")

    settings = db.get_all_settings()
    cfg = _resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = _resolve_provider(settings, tier="vision")
    fast_cfg = dict(cfg)
    if fast_cfg.get("protocol") == "gemini" and str(fast_cfg.get("thinking_level") or "").upper() not in ("MINIMAL", "LOW"):
        fast_cfg["thinking_level"] = "LOW"
    user_idea = (prompt or "").strip()[:240]
    hint_txt = (style_hint or "").strip()[:60]
    if not user_idea:
        user_idea = "自由发挥一首令人惊艳、有鲜明记忆点与情绪反差的原创游戏/动漫配乐"

    _emit(18, "正在构思旋律、和声与配器...")

    sys_prompt = f"""你是一位才华横溢的日本动漫与游戏作曲家（擅长久石让、植松伸夫、目黑将司、光田康典、YOASOBI 与爵士 City-Pop 风格）。
请根据用户的灵感描述，创作一首**绝不落俗套、极具旋律记忆点、结构完整**的 16~20 小节原创器乐曲，并严格输出单个 JSON 对象（不要任何多余说明或 Markdown）。

用户灵感：「{user_idea}」
{f"参考风格偏好：{hint_txt}" if hint_txt else ""}

【作曲核心要求（避免机械同质化）】
1. **自由选择最契合意境的拍号与律动**：
   - `"time_sig"` 可选 `"4/4"`（每小节 16 个十六分步 `0..15`）、`"3/4"`（华尔兹，每小节 12 步 `0..11`）、`"6/8"`（凯尔特/史诗摇摆，每小节 12 步 `0..11`）。
   - 若偏爵士 / Lo-Fi / City-Pop，可将 `"swing"` 设为 `0.18~0.25`；直拍设为 `0`。
2. **有血有肉的曲式与动态（共 16~20 小节）**：
   - 可自由设计 `intro`(sparse) → `verse`(groove) → `pre`(breakdown 停鼓蓄力) → `chorus`(full 爆发) → `bridge`(离调变彩) 等动态起伏。
   - 至少在 2~3 个小节使用**色彩借用和弦 / 离调和弦**（如 `IVmaj7 -> Fm7 -> Cmaj7`、`E7 -> Am7`、`Ab -> Bb -> C`、`F#dim7`），或在乐句尾用 `"half_chord"` 做半小节双和弦过门。
3. **抓耳的旋律与呼吸感**：
   - 设计一个极具辨识度的核心动机（例如跨小节弱起、六度/八度飞跃、切分切音、16 分音符装饰跑动或刻意留白呼吸），并在副歌抬高音域实现高潮。
   - **强拍音符必须严格落在当前小节和弦内音上**，不要出现乱按般的刺耳半音冲突；长音（dur16=6~12）与短音（dur16=1~3）交替，节奏生动自然。
   - 在主旋律长音或休止的小节空隙里，用 `"counter"` 写 2~3 个温柔呼应的副旋律音符（Call & Response）。

【严格 JSON 输出格式】
{{
  "title": "富有画面感的中文曲名（4~10字）",
  "subtitle": "一句简短风格标签（如：雨夜涩谷摇摆爵士钢琴）",
  "bpm": 116,
  "key": "Eb",
  "time_sig": "4/4",
  "swing": 0.22,
  "lead_instrument": "piano|rhodes|violin|guitar|musicbox|harpsichord|flute|synth 任选其一",
  "counter_instrument": "piano|rhodes|violin|guitar|musicbox|harpsichord|flute|synth 任选其一",
  "producer_style": "mitchie_m|ryo|deco27|wowaka|kz|40mp 任选其一",
  "bars": [
    {{
      "section": "intro|verse|pre|chorus|bridge|outro",
      "texture": "sparse|groove|breakdown|full|fill",
      "chord": "Ebmaj7",
      "half_chord": "",
      "lead": [[0, 3, "G5", 0.9], [3, 1, "F5", 0.72], [4, 4, "Eb5", 0.88], [10, 2, "C5", 0.78], [12, 4, "D5", 0.86]],
      "counter": [[6, 2, "Bb5", 0.52], [8, 2, "G5", 0.55]]
    }}
  ]
}}
说明：`lead` 和 `counter` 数组的每一项为 `[step16, dur16, 音名(如"G5"/"Eb4"/"F#5"), 力度(0.5~1.0)]`。4/4 拍 `step16` 范围 `0..15`，3/4 和 6/8 拍范围 `0..11`。请输出完整 16~20 个小节。"""

    stream_state = {"pct": 18, "ts": time.monotonic()}

    def _on_stream(info: dict[str, Any]) -> None:
        if not isinstance(info, dict):
            return
        chars = int(info.get("chars") or 0)
        thoughts = int(info.get("thought_chunks") or 0)
        now_m = time.monotonic()
        if chars <= 0:
            pct = min(32, 20 + thoughts * 2)
            msg = "正在构思主旋律与和弦走向..."
        else:
            pct = min(84, 32 + int((chars / 3800.0) * 52))
            if pct < 48:
                msg = "正在谱写主歌与核心旋律..."
            elif pct < 66:
                msg = "正在编排副歌高潮与伴奏..."
            else:
                msg = "正在润色副旋律与收尾..."
        if pct > stream_state["pct"] or (now_m - stream_state["ts"]) >= 2.5:
            stream_state["pct"] = max(stream_state["pct"], pct)
            stream_state["ts"] = now_m
            _emit(stream_state["pct"], msg)

    res = _call_llm(
        fast_cfg,
        [{"type": "text", "text": sys_prompt}],
        expect_json=True,
        temperature=0.88,
        use_google_search=False,
        stream_cb=_on_stream if progress_cb is not None else None,
        cancel_event=cancel_event,
    )
    _check_cancel()
    _emit(88, "正在整理多轨乐谱与节奏...")
    parsed = _extract_json(res.get("text") or "")
    if not isinstance(parsed, dict):
        raise RuntimeError("AI 未返回有效的 JSON 乐谱格式，请重试一次。")
    score = _compile_ai_score_to_v3(parsed, user_prompt=user_idea)
    _emit(94, "乐谱创作完成，准备入库...")
    return {
        "ok": True,
        "score": score,
        "model": fast_cfg.get("model") or "",
        "provider": fast_cfg.get("provider") or "",
    }
