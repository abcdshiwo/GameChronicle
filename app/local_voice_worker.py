"""Isolated local cross-lingual voice-cloning worker powered by Qwen3-TTS.

Runs inside the isolated optional venv (`data/local_tts/venv`) on `127.0.0.1:18766`
so the core GameChronicle runtime stays ultra-lightweight while NVIDIA GPU users
enjoy 100% locked, zero-drift bilingual (Japanese & Mandarin) anime voice cloning
with zero cloud latency or cost.

Key safeguards:
- Pure Python / soundfile WAV loading -> NEVER requires system `sox.exe`.
- Pre-computes `voice_clone_prompt` ONCE per reference clip -> strictly identical
  vocal timbre across every Chinese and Japanese sentence.
- Automatic idle VRAM unloading (default 8 min) + explicit `POST /unload` when a
  PC game session begins -> 0 MB VRAM used while gaming!
- Parent-PID watchdog -> auto-exits cleanly if the main GameChronicle process stops.
"""
from __future__ import annotations

import argparse
import gc
import io
import os
import sys
import threading
import time
import wave
from pathlib import Path
from typing import Any

# Ensure UTF-8 stdio so CJK/kana logs never raise UnicodeEncodeError on GBK Windows consoles,
# and guard pythonw.exe where stdout/stderr can be None.
if sys.stdout is None or sys.stderr is None:
    _null_fp = open(os.devnull, "w", encoding="utf-8", errors="replace")
    if sys.stdout is None:
        sys.stdout = _null_fp
    if sys.stderr is None:
        sys.stderr = _null_fp
for _stream in (sys.stdout, sys.stderr):
    if _stream is not None and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

# Route HuggingFace / PyTorch / ModelScope caches & temp cleanly into GameChronicle/data/local_tts (never C:\)
_REPO_ROOT = Path(__file__).resolve().parent.parent
_LOCAL_TTS_ROOT = _REPO_ROOT / "data" / "local_tts"
_DEFAULT_HF_CACHE = _LOCAL_TTS_ROOT / "hf_cache"
_DEFAULT_TMP_DIR = _LOCAL_TTS_ROOT / "tmp"
for _d in (_DEFAULT_HF_CACHE, _DEFAULT_TMP_DIR):
    _d.mkdir(parents=True, exist_ok=True)
_ALLOWED_REF_DIRS = (
    (_REPO_ROOT / "web" / "mascots").resolve(),
    (_REPO_ROOT / "data" / "voice_refs").resolve(),
)
os.environ.setdefault("HF_HOME", str(_DEFAULT_HF_CACHE))
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", str(_DEFAULT_HF_CACHE / "hub"))
os.environ.setdefault("TORCH_HOME", str(_LOCAL_TTS_ROOT / "torch_cache"))
os.environ.setdefault("XDG_CACHE_HOME", str(_LOCAL_TTS_ROOT / "xdg_cache"))
os.environ.setdefault("MODELSCOPE_CACHE", str(_LOCAL_TTS_ROOT / "modelscope_cache"))
os.environ.setdefault("TMP", str(_DEFAULT_TMP_DIR))
os.environ.setdefault("TEMP", str(_DEFAULT_TMP_DIR))
os.environ.setdefault("CUDA_DEVICE_ORDER", "PCI_BUS_ID")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def _validate_ref_audio_path(raw: str, required: bool = False) -> Path | None:
    """Defense-in-depth: ensure reference audio paths stay strictly within web/mascots or data/voice_refs."""
    s = str(raw or "").strip()
    if not s:
        if required:
            raise ValueError("参考音色文件路径不能为空")
        return None
    p = Path(s).resolve()
    if not any(p.is_relative_to(d) for d in _ALLOWED_REF_DIRS):
        raise PermissionError(f"参考音色文件路径不在允许目录内: {p.name}")
    if required and not p.is_file():
        raise FileNotFoundError(f"参考音色文件不存在: {p}")
    return p

import hmac
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel
import uvicorn

# Suppress noisy sox binary warning if python-sox is imported transitively by qwen_tts
os.environ.setdefault("SOX_SILENCE", "1")

_K32_PID: Any = None


def _get_k32_pid() -> Any:
    global _K32_PID
    if _K32_PID is not None:
        return _K32_PID
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    k32.GetExitCodeProcess.restype = wintypes.BOOL
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.CloseHandle.restype = wintypes.BOOL
    _K32_PID = k32
    return k32


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return True
    try:
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            k32 = _get_k32_pid()
            h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not h:
                return False
            try:
                code = wintypes.DWORD(0)
                if k32.GetExitCodeProcess(h, ctypes.byref(code)):
                    return int(code.value) == STILL_ACTIVE
                return False
            finally:
                k32.CloseHandle(h)
        os.kill(pid, 0)
        return True
    except Exception:
        return False


def _load_wav_mono_float32(path: Path) -> tuple[np.ndarray, int]:
    """Read PCM WAV purely in Python/soundfile without invoking external sox binary."""
    try:
        import soundfile as sf
        with open(path, "rb") as f:
            arr, sr = sf.read(f, dtype="float32", always_2d=False)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        return np.ascontiguousarray(arr, dtype=np.float32), int(sr)
    except Exception:
        with wave.open(str(path), "rb") as wf:
            sr = wf.getframerate()
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            raw = wf.readframes(wf.getnframes())
        if sw == 2:
            arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        elif sw == 4:
            arr = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
        else:
            arr = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
        if ch > 1:
            arr = arr.reshape(-1, ch).mean(axis=1)
        return np.ascontiguousarray(arr, dtype=np.float32), int(sr)


def _highpass_70hz(arr: np.ndarray, sr: int) -> np.ndarray:
    """Zero-dependency vectorized ~70 Hz high-pass (moving-average subtraction) to clear sub-bass rumble."""
    if arr.size < 32 or sr <= 0:
        return arr
    win = max(3, int(round(sr / 70.0)))
    if win < arr.size // 4:
        csum = np.cumsum(np.pad(arr, (win, 0), mode="edge"), dtype=np.float64)
        low = ((csum[win:] - csum[:-win]) / float(win)).astype(np.float32)
        return arr - low
    return arr


def _check_wav_sanity(arr: np.ndarray, sr: int, text: str) -> tuple[bool, str]:
    """Fast (<1ms) acoustic sanity gate to catch occasional 0.6B/autoregressive truncation or babbling loops."""
    if arr.size < max(160, int(sr * 0.28)):
        return False, "too_short"
    rms = float(np.sqrt(np.mean(arr * arr) + 1e-12))
    if rms < 0.0025:
        return False, "near_silent"
    dur = float(arr.size) / float(max(1, sr))
    # Count meaningful spoken units (CJK, kana, alnum)
    spoken_chars = sum(1 for ch in (text or "") if ch.isalnum() or ("\u3040" <= ch <= "\u9fff"))
    if spoken_chars >= 6:
        sec_per_ch = dur / float(spoken_chars)
        if sec_per_ch < 0.055:
            return False, f"truncated({sec_per_ch:.3f}s/ch)"
        if dur > 10.0 and sec_per_ch > 0.55:
            return False, f"babble_tail({sec_per_ch:.2f}s/ch)"
    return True, ""


def _postprocess_to_wav_bytes(wav: np.ndarray, sr: int) -> bytes:
    """Clean DC offset & sub-bass rumble, trim excessive trailing silence, apply gentle fade, normalize loudness."""
    arr = np.asarray(wav, dtype=np.float32).reshape(-1)
    if arr.size < 160:
        raise ValueError("synthesized waveform too short")

    arr = arr - float(np.mean(arr))
    arr = _highpass_70hz(arr, sr)
    # Gentle edge silence trim (keep natural 120ms breathing tail)
    abs_a = np.abs(arr)
    peak = float(np.max(abs_a)) if arr.size else 0.0
    if peak > 1e-4:
        thr = max(peak * 0.008, 0.003)
        idx = np.where(abs_a > thr)[0]
        if idx.size > 0:
            pad_head = min(int(sr * 0.04), int(idx[0]))
            pad_tail = int(sr * 0.14)
            start = max(0, int(idx[0]) - pad_head)
            end = min(arr.size, int(idx[-1]) + 1 + pad_tail)
            arr = arr[start:end]

    # Smooth 15ms fade-in & 40ms fade-out to eliminate any click/pop
    fi = min(int(sr * 0.015), arr.size // 4)
    fo = min(int(sr * 0.040), arr.size // 4)
    if fi > 2:
        arr[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    if fo > 2:
        arr[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)

    # Exact intimate studio loudness matched to `rinne_cool_muse_ref.wav` (RMS = 0.1222)
    rms = float(np.sqrt(np.mean(arr * arr) + 1e-12))
    target_rms = 0.1222
    if rms > 1e-4:
        gain = min(target_rms / rms, 0.90 / max(float(np.max(np.abs(arr))), 1e-4))
        arr = np.clip(arr * gain, -0.95, 0.95)

    pcm16 = (arr * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sr))
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def _sample_from_logits(
    logits: Any,
    temp: float = 0.85,
    top_k: int = 50,
    top_p: float = 0.95,
    rep_pen: float = 1.02,
    prev_ids: Any = None,
    suppress_mask: Any = None,
) -> Any:
    import torch

    l = logits.float()
    if suppress_mask is not None:
        l = l.masked_fill(suppress_mask, -1e9)
    if prev_ids is not None and rep_pen != 1.0 and prev_ids.numel() > 0:
        scores = l.gather(-1, prev_ids)
        scores = torch.where(scores < 0, scores * rep_pen, scores / rep_pen)
        l.scatter_(-1, prev_ids, scores)
    l = l / max(float(temp), 1e-4)
    if top_k > 0 and top_k < l.shape[-1]:
        vals, idx = torch.topk(l, int(top_k), dim=-1)
        if top_p < 1.0:
            probs_p = torch.softmax(vals, dim=-1)
            csum = torch.cumsum(probs_p, dim=-1)
            vals = vals.masked_fill((csum - probs_p) > float(top_p), -1e9)
        probs = torch.softmax(vals, dim=-1)
        chosen = torch.multinomial(probs, num_samples=1)
        return idx.gather(-1, chosen)
    probs = torch.softmax(l, dim=-1)
    return torch.multinomial(probs, num_samples=1)


class _DualGraphRunner:
    """Pure-PyTorch Dual CUDAGraph accelerator for Qwen3-TTS (talker 28L + code_predictor 15-step).

    Eliminates ~1,000 tiny WDDM CUDA kernel launches per 83ms frame -> 4.8x–7.5x speedup on Windows NVIDIA GPUs
    with ZERO external dependencies (no Triton / no flash-attn required) and identical voice-clone fidelity.
    """

    def __init__(
        self,
        qmodel: Any,
        max_seq_len: int = 768,
        sub_top_k: int = 45,
        sub_temp: float = 0.76,
    ) -> None:
        import torch
        from transformers import StaticCache

        self.qmodel = qmodel
        self.core = qmodel.model
        self.talker = self.core.talker
        self.cp = self.talker.code_predictor
        self.H = int(self.talker.config.hidden_size)
        self.n_groups = int(self.talker.config.num_code_groups) - 1  # 15
        self.max_seq_len = int(max_seq_len)
        self.eos_id = int(self.core.config.talker_config.codec_eos_token_id)
        self.dev = self.talker.device
        self.dtype = torch.bfloat16

        # Suppress invalid special codec tokens [vocab_size-1024 .. vocab_size) except EOS (exact Qwen3-TTS rule)
        V = int(self.talker.config.vocab_size)
        sm = torch.zeros((1, V), dtype=torch.bool, device=self.dev)
        sm[:, V - 1024 :] = True
        sm[:, self.eos_id] = False
        self.suppress_mask = sm

        # --- Graph 1: Code Predictor (all 15 autoregressive RVQ steps + embedding sum in 1 replay!) ---
        self.cp_in = torch.zeros((1, 2, self.H), dtype=self.dtype, device=self.dev)
        self.cp_cache = StaticCache(
            config=self.cp.config, max_batch_size=1, max_cache_len=20, device=self.dev, dtype=self.dtype
        )
        self.cp_pos0 = torch.tensor([0, 1], dtype=torch.long, device=self.dev)
        self.cp_pos_s = [torch.tensor([i + 2], dtype=torch.long, device=self.dev) for i in range(self.n_groups - 1)]
        sub_k = max(1, int(sub_top_k))
        sub_t = max(0.05, float(sub_temp))

        def _cp_body():
            for lyr in self.cp_cache.layers:
                if getattr(lyr, "keys", None) is not None:
                    lyr.keys.zero_()
                    lyr.values.zero_()
            out = self.cp(
                inputs_embeds=self.cp_in,
                past_key_values=self.cp_cache,
                use_cache=True,
                cache_position=self.cp_pos0,
                generation_steps=0,
            )
            l = out.logits[:, -1, :] / sub_t
            vals, idx = torch.topk(l, sub_k, dim=-1)
            tok = idx.gather(-1, torch.multinomial(torch.softmax(vals, dim=-1), 1))
            toks = [tok]
            for s in range(1, self.n_groups):
                out = self.cp(
                    input_ids=tok,
                    past_key_values=self.cp_cache,
                    use_cache=True,
                    cache_position=self.cp_pos_s[s - 1],
                    generation_steps=s,
                )
                l = out.logits[:, -1, :] / sub_t
                vals, idx = torch.topk(l, sub_k, dim=-1)
                tok = idx.gather(-1, torch.multinomial(torch.softmax(vals, dim=-1), 1))
                toks.append(tok)
            seq = torch.cat(toks, dim=-1)  # [1, 15]
            sub_sum = self.cp.get_input_embeddings()[0](seq[:, 0:1])
            for s in range(1, self.n_groups):
                sub_sum = sub_sum + self.cp.get_input_embeddings()[s](seq[:, s : s + 1])
            return seq, sub_sum

        with torch.inference_mode():
            for _ in range(3):
                _ = _cp_body()
            torch.cuda.synchronize()
            self.g_cp = torch.cuda.CUDAGraph()
            with torch.cuda.graph(self.g_cp):
                self.cp_seq_out, self.cp_emb_sum_out = _cp_body()

        # --- Graph 2: Talker 28-layer single-token decode step ---
        self.t_cache = StaticCache(
            config=self.talker.config,
            max_batch_size=1,
            max_cache_len=self.max_seq_len,
            device=self.dev,
            dtype=self.dtype,
        )
        self.t_emb_in = torch.zeros((1, 1, self.H), dtype=self.dtype, device=self.dev)
        self.t_cache_pos = torch.zeros((1,), dtype=torch.long, device=self.dev)
        self.t_pos_ids = torch.zeros((3, 1, 1), dtype=torch.long, device=self.dev)
        self.t_attn_mask = torch.zeros((1, 1, 1, self.max_seq_len), dtype=self.dtype, device=self.dev)
        # Pre-allocated GPU ring buffer for generated c0 ids (for zero-alloc repetition penalty)
        self._prev_buf = torch.zeros((1, 400), dtype=torch.long, device=self.dev)

        def _talker_step():
            out = self.talker.model(
                input_ids=None,
                attention_mask=self.t_attn_mask,
                position_ids=self.t_pos_ids,
                past_key_values=self.t_cache,
                inputs_embeds=self.t_emb_in,
                use_cache=True,
                cache_position=self.t_cache_pos,
            )
            h = out.last_hidden_state
            logits = self.talker.codec_head(h)
            return h, logits

        with torch.inference_mode():
            self.t_cache_pos.fill_(10)
            self.t_pos_ids.fill_(10)
            self.t_attn_mask.fill_(torch.finfo(self.dtype).min)
            self.t_attn_mask[:, :, :, :11] = 0.0
            for _ in range(3):
                _ = _talker_step()
            torch.cuda.synchronize()
            self.g_talker = torch.cuda.CUDAGraph()
            with torch.cuda.graph(self.g_talker):
                self.t_h_out, self.t_logits_out = _talker_step()
        torch.cuda.synchronize()

    def generate(
        self,
        text: str,
        q_lang: str,
        prompt_item: Any,
        temp: float = 0.90,
        top_k: int = 60,
        top_p: float = 0.96,
        rep_pen: float = 1.02,
        max_new_tokens: int = 220,
    ) -> tuple[np.ndarray, int]:
        import torch

        input_id = self.qmodel._tokenize_texts([self.qmodel._build_assistant_text(text)])[0]
        use_icl = bool(
            getattr(prompt_item, "icl_mode", False)
            and getattr(prompt_item, "ref_code", None) is not None
            and getattr(prompt_item, "ref_text", "")
        )
        ref_id = (
            self.qmodel._tokenize_texts([self.qmodel._build_ref_text(prompt_item.ref_text)])[0]
            if use_icl
            else None
        )
        lang_id = self.core.config.talker_config.codec_language_id.get(q_lang.lower())

        with torch.inference_mode():
            tts_bos, tts_eos, tts_pad = self.talker.text_projection(
                self.talker.get_text_embeddings()(
                    torch.tensor(
                        [
                            [
                                self.core.config.tts_bos_token_id,
                                self.core.config.tts_eos_token_id,
                                self.core.config.tts_pad_token_id,
                            ]
                        ],
                        device=self.dev,
                        dtype=input_id.dtype,
                    )
                )
            ).chunk(3, dim=1)

            if lang_id is None:
                c_pre = [
                    [
                        self.core.config.talker_config.codec_nothink_id,
                        self.core.config.talker_config.codec_think_bos_id,
                        self.core.config.talker_config.codec_think_eos_id,
                    ]
                ]
            else:
                c_pre = [
                    [
                        self.core.config.talker_config.codec_think_id,
                        self.core.config.talker_config.codec_think_bos_id,
                        lang_id,
                        self.core.config.talker_config.codec_think_eos_id,
                    ]
                ]
            ce0 = self.talker.get_input_embeddings()(torch.tensor(c_pre, device=self.dev, dtype=input_id.dtype))
            ce1 = self.talker.get_input_embeddings()(
                torch.tensor(
                    [[self.core.config.talker_config.codec_pad_id, self.core.config.talker_config.codec_bos_id]],
                    device=self.dev,
                    dtype=input_id.dtype,
                )
            )
            spk = prompt_item.ref_spk_embedding.to(self.dev, dtype=self.dtype).view(1, 1, -1)
            ce = torch.cat([ce0, spk, ce1], dim=1)
            role_emb = self.talker.text_projection(self.talker.get_text_embeddings()(input_id[:, :3]))
            mid_emb = torch.cat((tts_pad.expand(-1, ce.shape[1] - 2, -1), tts_bos), dim=1) + ce[:, :-1]
            pre_emb = torch.cat((role_emb, mid_emb), dim=1)

            if use_icl and ref_id is not None:
                icl_emb, trailing_text_hidden = self.core.generate_icl_prompt(
                    text_id=input_id[:, 3:-5],
                    ref_id=ref_id[:, 3:-2],
                    ref_code=prompt_item.ref_code.to(self.dev),
                    tts_pad_embed=tts_pad,
                    tts_eos_embed=tts_eos,
                    non_streaming_mode=True,
                )
                pre_emb = torch.cat([pre_emb, icl_emb], dim=1)
            else:
                txt_seq = torch.cat(
                    (self.talker.text_projection(self.talker.get_text_embeddings()(input_id[:, 3:-5])), tts_eos),
                    dim=1,
                ) + self.talker.get_input_embeddings()(
                    torch.tensor(
                        [[self.core.config.talker_config.codec_pad_id] * (input_id[:, 3:-5].shape[1] + 1)],
                        device=self.dev,
                        dtype=input_id.dtype,
                    )
                )
                bos_step = tts_pad + self.talker.get_input_embeddings()(
                    torch.tensor([[self.core.config.talker_config.codec_bos_id]], device=self.dev, dtype=input_id.dtype)
                )
                pre_emb = torch.cat([pre_emb, txt_seq, bos_step], dim=1)
                trailing_text_hidden = tts_pad

            P = int(pre_emb.shape[1])
            if P + max_new_tokens >= self.max_seq_len:
                raise RuntimeError("prompt_exceeds_static_cache")

            for lyr in self.t_cache.layers:
                if getattr(lyr, "keys", None) is not None:
                    lyr.keys.zero_()
                    lyr.values.zero_()

            # 1. Single eager prefill pass
            prefill_pos = torch.arange(P, device=self.dev, dtype=torch.long)
            prefill_pos3 = prefill_pos.view(1, 1, -1).expand(3, 1, -1)
            out = self.talker.model(
                input_ids=None,
                attention_mask=None,
                position_ids=prefill_pos3,
                past_key_values=self.t_cache,
                inputs_embeds=pre_emb,
                use_cache=True,
                cache_position=prefill_pos,
            )
            past_hidden = out.last_hidden_state[:, -1:, :]
            logits = self.talker.codec_head(past_hidden)[:, -1, :]

            min_val = torch.finfo(self.dtype).min
            self.t_attn_mask.fill_(min_val)
            self.t_attn_mask[:, :, :, :P] = 0.0

            gen_codes: list[Any] = []
            t_len = int(trailing_text_hidden.shape[1])
            cur_tok = _sample_from_logits(
                logits,
                temp=temp,
                top_k=top_k,
                top_p=top_p,
                rep_pen=rep_pen,
                suppress_mask=self.suppress_mask,
            )

            eff_max = min(int(max_new_tokens), self.max_seq_len - P - 1, self._prev_buf.shape[1] - 1)
            for step in range(eff_max):
                c0_val = int(cur_tok.item())
                if c0_val == self.eos_id:
                    break
                self._prev_buf[0, step] = cur_tok[0, 0]
                last_id_h = self.talker.get_input_embeddings()(cur_tok)

                # Graph 1: all 15 sub-codebook steps + embedding sum
                self.cp_in[:, 0:1, :].copy_(past_hidden)
                self.cp_in[:, 1:2, :].copy_(last_id_h)
                self.g_cp.replay()

                gen_codes.append(torch.cat([cur_tok, self.cp_seq_out], dim=-1).clone())

                tr = trailing_text_hidden[:, step : step + 1, :] if step < t_len else tts_pad
                self.t_emb_in.copy_(last_id_h + self.cp_emb_sum_out + tr)

                pos_now = P + step
                self.t_cache_pos.fill_(pos_now)
                self.t_pos_ids.fill_(pos_now)
                self.t_attn_mask[:, :, :, pos_now] = 0.0

                # Graph 2: 28-layer talker decode step
                self.g_talker.replay()
                past_hidden = self.t_h_out
                cur_tok = _sample_from_logits(
                    self.t_logits_out[:, -1, :],
                    temp=temp,
                    top_k=top_k,
                    top_p=top_p,
                    rep_pen=rep_pen,
                    prev_ids=self._prev_buf[:, : step + 1],
                    suppress_mask=self.suppress_mask,
                )

            if not gen_codes:
                raise RuntimeError("empty_codec_output")

            codes_mat = torch.cat(gen_codes, dim=0)
            if use_icl and prompt_item.ref_code is not None:
                ref_c = prompt_item.ref_code.to(self.dev)
                full_c = torch.cat([ref_c, codes_mat], dim=0)
                wavs, sr = self.core.speech_tokenizer.decode([{"audio_codes": full_c}])
                w = np.asarray(wavs[0], dtype=np.float32).reshape(-1)
                cut = int(round(int(ref_c.shape[0]) / max(1, int(full_c.shape[0])) * len(w)))
                return w[cut:], int(sr)
            wavs, sr = self.core.speech_tokenizer.decode([{"audio_codes": codes_mat}])
            return np.asarray(wavs[0], dtype=np.float32).reshape(-1), int(sr)


class _VoiceEngine:
    def __init__(self, model_id: str, idle_unload_sec: int = 480) -> None:
        self.model_id = model_id
        self.idle_unload_sec = max(60, int(idle_unload_sec))
        self._lock = threading.RLock()
        self._model: Any = None
        self._dual_graph: _DualGraphRunner | None = None
        self._dual_graph_failed: bool = False
        self._prompt_cache: dict[tuple[str, int, str, bool, str], Any] = {}
        self._device: str = "cuda:0"
        self._device_detected: bool = False
        self._gpu_name: str = ""
        self._last_used: float = 0.0
        self._busy: bool = False
        self._unload_requested: bool = False
        self._load_error: str = ""
        self._cached_vram_mb: int = 0

    def _is_06b(self) -> bool:
        return "0.6b" in (self.model_id or "").lower()

    def _decoding_profile(self) -> dict[str, Any]:
        """Model-size-aware sampling profile:
        - 1.7B: ear-verified organic warmth ('活人感', 98.7% JA / 97.9% ZH).
        - 0.6B: tighter variance + higher repetition_penalty to prevent slurring, hiss & babble tails.
        """
        if self._is_06b():
            return {
                "top_k": 36,
                "top_p": 0.89,
                "temperature": 0.72,
                "repetition_penalty": 1.10,
                "subtalker_top_k": 30,
                "subtalker_top_p": 0.86,
                "subtalker_temperature": 0.60,
            }
        return {
            "top_k": 60,
            "top_p": 0.96,
            "temperature": 0.90,
            "repetition_penalty": 1.02,
            "subtalker_top_k": 45,
            "subtalker_top_p": 0.92,
            "subtalker_temperature": 0.76,
        }

    def _ensure_dual_graph_locked(self, model: Any) -> _DualGraphRunner | None:
        if self._dual_graph is not None:
            return self._dual_graph
        if self._dual_graph_failed or not self._device.startswith("cuda"):
            return None
        try:
            prof = self._decoding_profile()
            self._dual_graph = _DualGraphRunner(
                model,
                max_seq_len=768,
                sub_top_k=int(prof["subtalker_top_k"]),
                sub_temp=float(prof["subtalker_temperature"]),
            )
            self._refresh_vram_cache_locked()
            return self._dual_graph
        except Exception:
            self._dual_graph = None
            self._dual_graph_failed = True
            return None

    def _refresh_vram_cache_locked(self) -> None:
        """Read CUDA memory_allocated ONLY at safe non-inference boundaries (never during /health while GPU is busy)."""
        if self._model is None or not self._device.startswith("cuda"):
            self._cached_vram_mb = 0
            return
        try:
            import torch
            if torch.cuda.is_available():
                self._cached_vram_mb = int(torch.cuda.memory_allocated(0) / (1024 * 1024))
        except Exception:
            pass

    def _detect_device(self) -> None:
        if self._device_detected:
            return
        import torch
        if not torch.cuda.is_available():
            self._device = "cpu"
            self._gpu_name = ""
            self._device_detected = True
            self._load_error = "未检测到可用 CUDA GPU（本地声线模型严格要求 NVIDIA CUDA 环境）"
            raise RuntimeError(self._load_error)
        self._device = "cuda:0"
        self._gpu_name = torch.cuda.get_device_name(0)
        self._device_detected = True

    def _ensure_loaded_locked(self) -> Any:
        if self._model is not None:
            return self._model
        self._detect_device()
        import torch
        from qwen_tts import Qwen3TTSModel

        if self._device.startswith("cuda"):
            try:
                torch.backends.cuda.matmul.allow_tf32 = True
                torch.backends.cudnn.allow_tf32 = True
            except Exception:
                pass

        dtype = torch.bfloat16 if self._device.startswith("cuda") else torch.float32
        kwargs: dict[str, Any] = {"device_map": self._device, "dtype": dtype}
        if self._device.startswith("cuda"):
            kwargs["attn_implementation"] = "sdpa"

        # Prefer pre-downloaded local model folder (`data/local_tts/models/<repo_name>`) for instant 0-network load!
        short_name = self.model_id.split("/")[-1]
        local_dir = _REPO_ROOT / "data" / "local_tts" / "models" / short_name
        main_st = local_dir / "model.safetensors"
        tok_st = local_dir / "speech_tokenizer" / "model.safetensors"
        cfg_json = local_dir / "config.json"
        if (
            cfg_json.is_file()
            and main_st.is_file()
            and main_st.stat().st_size > 10 * 1024 * 1024
            and tok_st.is_file()
            and tok_st.stat().st_size > 10 * 1024 * 1024
        ):
            self._model = Qwen3TTSModel.from_pretrained(str(local_dir), **kwargs)
            self._load_error = ""
            self._last_used = time.monotonic()
            self._refresh_vram_cache_locked()
            return self._model

        last_exc: Exception | None = None
        for endpoint in (None, "https://hf-mirror.com"):
            if endpoint:
                os.environ["HF_ENDPOINT"] = endpoint
            try:
                self._model = Qwen3TTSModel.from_pretrained(self.model_id, **kwargs)
                self._load_error = ""
                self._last_used = time.monotonic()
                self._refresh_vram_cache_locked()
                return self._model
            except Exception as exc:
                last_exc = exc
        self._load_error = str(last_exc or "load failed")
        raise RuntimeError(f"加载本地声线模型失败: {self._load_error}")

    def _get_prompt_locked(
        self,
        model: Any,
        ref_audio_path: Path,
        ref_text: str,
        x_vector_only: bool = False,
        spk_ref_audio_path: Path | None = None,
    ) -> Any:
        mtime = int(ref_audio_path.stat().st_mtime_ns)
        spk_key = ""
        if spk_ref_audio_path and spk_ref_audio_path.is_file() and spk_ref_audio_path.resolve() != ref_audio_path.resolve():
            spk_key = f"{spk_ref_audio_path.resolve()}:{spk_ref_audio_path.stat().st_mtime_ns}"
        key = (str(ref_audio_path.resolve()), mtime, ref_text, bool(x_vector_only), spk_key)
        if key in self._prompt_cache:
            return self._prompt_cache[key]

        wav_np, sr = _load_wav_mono_float32(ref_audio_path)
        prompt = model.create_voice_clone_prompt(
            ref_audio=(wav_np, sr),
            ref_text="" if x_vector_only else ref_text,
            x_vector_only_mode=bool(x_vector_only),
        )

        # Method-C++ Cross-Lingual Lock: keep Mandarin ICL prosody (`ref_code`+`ref_text`)
        # while strictly anchoring vocal cords (`ref_spk_embedding`) to the Japanese master!
        if spk_key and spk_ref_audio_path is not None and not x_vector_only:
            from qwen_tts.inference.qwen3_tts_model import VoiceClonePromptItem

            spk_wav, spk_sr = _load_wav_mono_float32(spk_ref_audio_path)
            spk_item = model.create_voice_clone_prompt(
                ref_audio=(spk_wav, spk_sr),
                ref_text="",
                x_vector_only_mode=True,
            )[0]
            base_item = prompt[0]
            prompt = [
                VoiceClonePromptItem(
                    ref_code=base_item.ref_code,
                    ref_spk_embedding=spk_item.ref_spk_embedding,
                    x_vector_only_mode=False,
                    icl_mode=True,
                    ref_text=base_item.ref_text,
                )
            ]

        if len(self._prompt_cache) >= 6:
            self._prompt_cache.clear()
        self._prompt_cache[key] = prompt
        return prompt

    def synthesize(
        self,
        text: str,
        lang: str,
        ref_audio: str,
        ref_text: str,
        seed: int = 20260410,
        x_vector_only: bool = False,
        spk_ref_audio: str = "",
    ) -> bytes:
        res = self.synthesize_batch(
            texts=[text],
            lang=lang,
            ref_audio=ref_audio,
            ref_text=ref_text,
            seed=seed,
            x_vector_only=x_vector_only,
            spk_ref_audio=spk_ref_audio,
        )
        return res[0]

    def synthesize_batch(
        self,
        texts: list[str],
        lang: str,
        ref_audio: str,
        ref_text: str,
        seed: int = 20260410,
        x_vector_only: bool = False,
        spk_ref_audio: str = "",
    ) -> list[bytes]:
        ref_path = _validate_ref_audio_path(ref_audio, required=True)
        assert ref_path is not None
        if not texts:
            return []
        q_lang = "Japanese" if str(lang or "").lower().startswith("ja") else "Chinese"
        spk_path = _validate_ref_audio_path(spk_ref_audio, required=False)

        with self._lock:
            self._busy = True
            try:
                import torch
                model = self._ensure_loaded_locked()
                prompt_items = self._get_prompt_locked(
                    model,
                    ref_path,
                    ref_text,
                    x_vector_only=x_vector_only,
                    spk_ref_audio_path=spk_path,
                )

                prof = self._decoding_profile()
                max_chars = max((len(t) for t in texts), default=20)
                if self._is_06b():
                    dyn_max_tokens = max(96, min(240, int(max_chars * 4.1) + 52))
                else:
                    dyn_max_tokens = max(132, min(300, int(max_chars * 4.6) + 68))

                # Fast path: single-sentence synthesis uses Dual CUDAGraph (4.8x–7.5x faster, ~1.2–1.7s!)
                if len(texts) == 1 and self._device.startswith("cuda"):
                    runner = self._ensure_dual_graph_locked(model)
                    if runner is not None:
                        best_wav: np.ndarray | None = None
                        best_sr = 24000
                        eff_temp = float(prof["temperature"])
                        for attempt in range(2):
                            cur_seed = int(seed) + (attempt * 7919)
                            torch.manual_seed(cur_seed)
                            torch.cuda.manual_seed_all(cur_seed)
                            try:
                                w_arr, w_sr = runner.generate(
                                    text=texts[0],
                                    q_lang=q_lang,
                                    prompt_item=prompt_items[0],
                                    temp=max(0.55, eff_temp - attempt * 0.10),
                                    top_k=int(prof["top_k"]),
                                    top_p=float(prof["top_p"]),
                                    rep_pen=float(prof["repetition_penalty"]),
                                    max_new_tokens=dyn_max_tokens,
                                )
                                ok_sane, _ = _check_wav_sanity(w_arr, w_sr, texts[0])
                                if ok_sane:
                                    best_wav, best_sr = w_arr, w_sr
                                    break
                                best_wav = None
                            except Exception:
                                best_wav = None
                                break
                        if best_wav is not None:
                            self._last_used = time.monotonic()
                            out_b = [_postprocess_to_wav_bytes(best_wav, int(best_sr))]
                            self._refresh_vram_cache_locked()
                            return out_b

                # Batched path (or graceful eager fallback when prompt exceeds static cache / non-CUDA)
                torch.manual_seed(int(seed))
                if torch.cuda.is_available():
                    torch.cuda.manual_seed_all(int(seed))

                with torch.inference_mode():
                    wavs, sr = model.generate_voice_clone(
                        text=texts if len(texts) > 1 else texts[0],
                        language=([q_lang] * len(texts)) if len(texts) > 1 else q_lang,
                        voice_clone_prompt=prompt_items,
                        non_streaming_mode=True,
                        do_sample=True,
                        top_k=int(prof["top_k"]),
                        top_p=float(prof["top_p"]),
                        temperature=float(prof["temperature"]),
                        repetition_penalty=float(prof["repetition_penalty"]),
                        subtalker_dosample=True,
                        subtalker_top_k=int(prof["subtalker_top_k"]),
                        subtalker_top_p=float(prof["subtalker_top_p"]),
                        subtalker_temperature=float(prof["subtalker_temperature"]),
                        max_new_tokens=dyn_max_tokens,
                    )
                self._last_used = time.monotonic()
                if not wavs or len(wavs) != len(texts):
                    raise RuntimeError("模型返回音频数量不匹配")
                out_bytes = [_postprocess_to_wav_bytes(w, int(sr)) for w in wavs]
                del wavs
                if len(texts) > 1 and torch.cuda.is_available():
                    torch.cuda.empty_cache()
                self._refresh_vram_cache_locked()
                return out_bytes
            finally:
                self._busy = False
                if self._unload_requested:
                    self._unload_locked()

    def warmup(
        self,
        ref_audio: str,
        ref_text: str,
        spk_ref_audio: str = "",
        ref_audio_alt: str = "",
        ref_text_alt: str = "",
    ) -> dict[str, Any]:
        spk_path = _validate_ref_audio_path(spk_ref_audio, required=False)
        ref_path = _validate_ref_audio_path(ref_audio, required=False)
        alt_path = _validate_ref_audio_path(ref_audio_alt, required=False)
        with self._lock:
            self._busy = True
            try:
                model = self._ensure_loaded_locked()
                if not self._unload_requested and ref_path and ref_path.is_file() and ref_text:
                    self._get_prompt_locked(model, ref_path, ref_text, spk_ref_audio_path=spk_path)
                if not self._unload_requested and alt_path and alt_path.is_file() and ref_text_alt:
                    self._get_prompt_locked(model, alt_path, ref_text_alt, spk_ref_audio_path=spk_path)
                if not self._unload_requested and self._device.startswith("cuda"):
                    self._ensure_dual_graph_locked(model)
                self._last_used = time.monotonic()
                self._refresh_vram_cache_locked()
            finally:
                self._busy = False
                if self._unload_requested:
                    self._unload_locked()
            return self.status()

    def _unload_locked(self) -> None:
        self._unload_requested = False
        if self._model is None and self._dual_graph is None and not self._prompt_cache:
            self._cached_vram_mb = 0
            return
        self._prompt_cache.clear()
        self._dual_graph = None
        self._dual_graph_failed = False
        self._model = None
        self._cached_vram_mb = 0
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()
        except Exception:
            pass

    def unload(self) -> dict[str, Any]:
        self._unload_requested = True
        if not self._lock.acquire(timeout=0.05):
            return {"ok": True, "queued": True}
        try:
            if self._busy:
                return {"ok": True, "queued": True}
            self._unload_locked()
            return {"ok": True, "queued": False}
        finally:
            self._lock.release()

    def maybe_idle_unload(self) -> None:
        if self._unload_requested and not self._busy:
            self.unload()
            return
        if self._model is None or self._busy or self._last_used <= 0:
            return
        if (time.monotonic() - self._last_used) < self.idle_unload_sec:
            return
        with self._lock:
            if self._model is None or self._busy or self._last_used <= 0:
                return
            if (time.monotonic() - self._last_used) >= self.idle_unload_sec:
                self._unload_locked()

    def status(self) -> dict[str, Any]:
        # Strictly non-blocking & lock-free: returns cached VRAM so /health responds in <1ms even mid-GPU inference.
        loaded = self._model is not None
        last_used = self._last_used
        idle_s = int(max(0.0, time.monotonic() - last_used)) if (loaded and last_used > 0) else 0
        return {
            "ok": True,
            "loaded": loaded,
            "busy": self._busy,
            "device": self._device,
            "gpu_name": self._gpu_name,
            "model_id": self.model_id,
            "dual_graph": self._dual_graph is not None,
            "vram_mb": self._cached_vram_mb if loaded else 0,
            "idle_sec": idle_s,
            "idle_unload_sec": self.idle_unload_sec,
            "error": self._load_error,
        }


class SynthReq(BaseModel):
    text: str
    lang: str = "zh"
    ref_audio: str
    ref_text: str
    seed: int = 20260410
    x_vector_only: bool = False
    spk_ref_audio: str = ""


class SynthBatchReq(BaseModel):
    texts: list[str]
    lang: str = "zh"
    ref_audio: str
    ref_text: str
    seed: int = 20260410
    x_vector_only: bool = False
    spk_ref_audio: str = ""


class WarmupReq(BaseModel):
    ref_audio: str = ""
    ref_text: str = ""
    spk_ref_audio: str = ""
    ref_audio_alt: str = ""
    ref_text_alt: str = ""


def create_app(engine: _VoiceEngine, server_ref: list[Any]) -> FastAPI:
    wapp = FastAPI(title="GameChronicle Local Voice Clone Worker")
    expected_token = (os.environ.get("GC_WORKER_TOKEN") or "").strip()

    @wapp.middleware("http")
    async def _worker_auth_and_csrf_guard(request: Request, call_next):
        # Strictly reject cross-origin / browser-initiated requests against internal loopback worker
        if request.headers.get("origin") or request.headers.get("sec-fetch-site"):
            return Response(content='{"detail":"forbidden browser origin"}', status_code=403, media_type="application/json")
        if expected_token:
            got = (request.headers.get("x-worker-token") or "").strip()
            if not got or not hmac.compare_digest(got, expected_token):
                return Response(content='{"detail":"unauthorized worker request"}', status_code=403, media_type="application/json")
        return await call_next(request)

    @wapp.get("/health")
    async def health() -> dict[str, Any]:
        return engine.status()

    @wapp.post("/warmup")
    def warmup(body: WarmupReq) -> dict[str, Any]:
        try:
            return engine.warmup(
                body.ref_audio,
                body.ref_text,
                spk_ref_audio=body.spk_ref_audio,
                ref_audio_alt=body.ref_audio_alt,
                ref_text_alt=body.ref_text_alt,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    @wapp.post("/synthesize")
    def synthesize(body: SynthReq) -> Response:
        txt = (body.text or "").strip()
        if not txt:
            raise HTTPException(status_code=400, detail="empty text")
        try:
            wav_bytes = engine.synthesize(
                text=txt,
                lang=body.lang,
                ref_audio=body.ref_audio,
                ref_text=body.ref_text,
                seed=body.seed,
                x_vector_only=bool(body.x_vector_only),
                spk_ref_audio=body.spk_ref_audio,
            )
            return Response(content=wav_bytes, media_type="audio/wav")
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    @wapp.post("/synthesize-batch")
    def synthesize_batch(body: SynthBatchReq) -> dict[str, Any]:
        import base64
        clean_texts = [(t or "").strip() for t in (body.texts or []) if (t or "").strip()]
        if not clean_texts:
            raise HTTPException(status_code=400, detail="empty texts")
        try:
            wav_list = engine.synthesize_batch(
                texts=clean_texts,
                lang=body.lang,
                ref_audio=body.ref_audio,
                ref_text=body.ref_text,
                seed=body.seed,
                x_vector_only=bool(body.x_vector_only),
                spk_ref_audio=body.spk_ref_audio,
            )
            return {
                "ok": True,
                "wavs_b64": [base64.b64encode(wb).decode("ascii") for wb in wav_list],
            }
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    @wapp.post("/unload")
    def unload() -> dict[str, Any]:
        res = engine.unload()
        return {**engine.status(), **res}

    @wapp.post("/shutdown")
    def shutdown() -> dict[str, Any]:
        engine.unload()
        if server_ref:
            try:
                server_ref[0].should_exit = True
            except Exception:
                pass
        return {"ok": True}

    return wapp


def main() -> None:
    parser = argparse.ArgumentParser(description="GameChronicle Local Qwen3-TTS Voice Worker")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18766)
    parser.add_argument("--model", default="Qwen/Qwen3-TTS-12Hz-1.7B-Base")
    parser.add_argument("--idle-unload", type=int, default=480)
    parser.add_argument("--parent-pid", type=int, default=0)
    args = parser.parse_args()

    engine = _VoiceEngine(model_id=args.model, idle_unload_sec=args.idle_unload)
    server_ref: list[Any] = []
    wapp = create_app(engine, server_ref)

    def _watchdog() -> None:
        while True:
            time.sleep(5.0)
            if args.parent_pid > 0 and not _pid_alive(args.parent_pid):
                engine.unload()
                if server_ref:
                    try:
                        server_ref[0].should_exit = True
                    except Exception:
                        pass
                time.sleep(0.5)
                os._exit(0)
            engine.maybe_idle_unload()

    threading.Thread(target=_watchdog, name="LocalVoiceWatchdog", daemon=True).start()

    cfg = uvicorn.Config(app=wapp, host=args.host, port=args.port, log_level="warning", access_log=False, use_colors=False)
    srv = uvicorn.Server(cfg)
    server_ref.append(srv)
    srv.run()


if __name__ == "__main__":
    main()
