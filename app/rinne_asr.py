"""Scheme C Multi-Route ASR Engine for Rinne Voice Conversation Mode (语音对话模式).

Zero-download default with optional CPU-only offline ASR (0 VRAM):
1. `gemini_direct`  — Single-hop native Gemini audio multimodal understanding (handled by `rinne_persona.chat_with_rinne_audio`).
2. `offline_asr`    — Optional CPU-only local SenseVoiceSmall int8 ONNX via `sherpa-onnx` (~230 MB, 0 VRAM).
3. `openai_whisper` — Cloud transcription via OpenAI / Groq / SiliconFlow `/audio/transcriptions`.
4. `browser_speech` — Zero-install browser Web Speech API fallback (transcript passed directly by client).
"""
from __future__ import annotations

import array
import importlib
import importlib.util
import io
import os
import re
import secrets
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request
import wave
from pathlib import Path
from typing import Any, Callable

import httpx

from app import ai_service, db, rinne_voice_baker
from app.config import DATA_DIR
from app.task_manager import TaskCancelledError

LOCAL_ASR_DIR = DATA_DIR / "local_asr"
SENSEVOICE_DIR = LOCAL_ASR_DIR / "sensevoice"
SENSEVOICE_MODEL_PATH = SENSEVOICE_DIR / "model.int8.onnx"
SENSEVOICE_TOKENS_PATH = SENSEVOICE_DIR / "tokens.txt"

OFFLINE_ASR_SIZE_MB = 230
_MIN_MODEL_BYTES = 50_000_000
_MAX_MODEL_EXTRACT_BYTES = 600 * 1024 * 1024
_MAX_TOKENS_EXTRACT_BYTES = 16 * 1024 * 1024
_MIN_PCM_SAMPLES = 800  # ~50 ms at 16 kHz

# Ordered mirrors for SenseVoiceSmall int8 ONNX archive (~230 MB) & direct-file fallback
_SENSEVOICE_ARCHIVE_SOURCES: tuple[tuple[str, bool, str], ...] = (
    (
        "ModelScope 镜像",
        True,
        "https://www.modelscope.cn/models/zhaochaoqun/sherpa-onnx-asr-models/resolve/master/"
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
    ),
    (
        "GitHub 官方",
        False,
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
    ),
    (
        "GitHub 官方 (int8)",
        False,
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
    ),
)

_SENSEVOICE_DIRECT_BASES: tuple[tuple[str, bool, str], ...] = (
    (
        "HF-Mirror 镜像",
        True,
        "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    ),
    (
        "HuggingFace 官方",
        False,
        "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    ),
)

_SENSEVOICE_TAG_RE = re.compile(r"<\|[^|>]+\|>")
_SECRET_QUERY_RE = re.compile(r"(?i)(key=)[^&\s\"']+")
_SECRET_BEARER_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"']+")

_INSTALL_LOCK = threading.Lock()
_RECOGNIZER_LOCK = threading.Lock()
_RECOGNIZER: Any = None
_RECOGNIZER_LAST_USED: float = 0.0


def _scrub_error(text: str, secret: str = "") -> str:
    s = str(text or "")
    if secret:
        s = s.replace(secret, "***")
    s = _SECRET_QUERY_RE.sub(r"\1***", s)
    s = _SECRET_BEARER_RE.sub(r"\1***", s)
    return s


def _normalize_proxy_url(raw: Any) -> str | None:
    p = str(raw or "").strip()
    if not p:
        return None
    if "://" not in p:
        p = f"http://{p}"
    return p


def _system_has_proxy() -> bool:
    try:
        return bool(urllib.request.getproxies())
    except Exception:
        return False


def _make_route_configs(
    prefer_direct: bool,
    proxy: str | None = None,
    timeout: httpx.Timeout | None = None,
) -> list[tuple[str, dict[str, Any]]]:
    base_kw: dict[str, Any] = {
        "follow_redirects": True,
        "headers": {"User-Agent": "GameChronicle-ASR/1.0"},
    }
    if timeout is not None:
        base_kw["timeout"] = timeout

    direct_cfg = ("直连", {**base_kw, "trust_env": False})
    proxy_cfgs: list[tuple[str, dict[str, Any]]] = []
    if proxy:
        proxy_cfgs.append(("应用代理", {**base_kw, "trust_env": False, "proxy": proxy}))
    if _system_has_proxy():
        proxy_cfgs.append(("系统代理", {**base_kw, "trust_env": True}))
    return ([direct_cfg] + proxy_cfgs) if prefer_direct else (proxy_cfgs + [direct_cfg])


def _is_sherpa_onnx_importable() -> bool:
    try:
        return importlib.util.find_spec("sherpa_onnx") is not None
    except Exception:
        return False


def _is_sensevoice_model_ready() -> bool:
    try:
        return bool(
            SENSEVOICE_MODEL_PATH.is_file()
            and SENSEVOICE_TOKENS_PATH.is_file()
            and SENSEVOICE_MODEL_PATH.stat().st_size > _MIN_MODEL_BYTES
            and SENSEVOICE_TOKENS_PATH.stat().st_size > 100
        )
    except OSError:
        return False


def _check_cancel(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise TaskCancelledError("已取消离线语音识别安装")


def get_voice_chat_status(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Inspect active chat provider & local CPU SenseVoice status and select Scheme C route."""
    s = settings if settings is not None else db.get_all_settings()
    cfg = ai_service._resolve_provider(s, tier="chat")

    gemini_audio_supported = bool(cfg.get("protocol") == "gemini" and cfg.get("api_key"))
    openai_whisper_supported = bool(
        cfg.get("protocol") == "openai"
        and cfg.get("api_key")
        and cfg.get("provider") in ("openai", "groq", "siliconflow")
    )

    pkg_ok = _is_sherpa_onnx_importable()
    model_ok = _is_sensevoice_model_ready()
    offline_asr_installed = bool(pkg_ok and model_ok)
    offline_asr_ready = bool(pkg_ok and model_ok)

    if gemini_audio_supported:
        active_route = "gemini_direct"
    elif offline_asr_ready:
        active_route = "offline_asr"
    elif openai_whisper_supported:
        active_route = "openai_whisper"
    else:
        active_route = "browser_speech"

    return {
        "ok": True,
        "active_route": active_route,
        "gemini_audio_supported": gemini_audio_supported,
        "openai_whisper_supported": openai_whisper_supported,
        "offline_asr_installed": offline_asr_installed,
        "offline_asr_ready": offline_asr_ready,
        "offline_asr_size_mb": OFFLINE_ASR_SIZE_MB,
        "voice_enabled": bool(s.get("rinne_voice_enabled", True)),
        "voice_mode": rinne_voice_baker.get_voice_mode(s),
    }


def unload_offline_asr() -> None:
    """Release the cached CPU SenseVoice recognizer instance (~250-350 MB RAM)."""
    global _RECOGNIZER, _RECOGNIZER_LAST_USED
    with _RECOGNIZER_LOCK:
        _RECOGNIZER = None
        _RECOGNIZER_LAST_USED = 0.0


def maybe_idle_unload(idle_seconds: float = 300.0) -> bool:
    """Unload idle offline SenseVoice recognizer after `idle_seconds` of inactivity."""
    global _RECOGNIZER, _RECOGNIZER_LAST_USED
    if _RECOGNIZER is None or _RECOGNIZER_LAST_USED <= 0.0:
        return False
    if (time.monotonic() - _RECOGNIZER_LAST_USED) < max(60.0, float(idle_seconds)):
        return False
    with _RECOGNIZER_LOCK:
        if _RECOGNIZER is not None and _RECOGNIZER_LAST_USED > 0.0 and (time.monotonic() - _RECOGNIZER_LAST_USED) >= max(60.0, float(idle_seconds)):
            _RECOGNIZER = None
            _RECOGNIZER_LAST_USED = 0.0
            return True
    return False


def _pcm16_bytes_to_float32(pcm_bytes: bytes) -> Any:
    """Convert little-endian signed 16-bit mono PCM bytes to float32 samples in [-1.0, 1.0]."""
    if not pcm_bytes:
        return []
    usable = len(pcm_bytes) - (len(pcm_bytes) % 2)
    if usable <= 0:
        return []
    raw = pcm_bytes[:usable]
    try:
        import numpy as np  # type: ignore[import-not-found]

        return (np.frombuffer(raw, dtype="<i2").astype(np.float32)) / 32768.0
    except Exception:
        arr = array.array("h")
        arr.frombytes(raw)
        if sys.byteorder != "little":
            arr.byteswap()
        return [sample / 32768.0 for sample in arr]


def _resample_linear(samples: list[float], src_rate: int, dst_rate: int = 16000) -> list[float]:
    if not samples or src_rate <= 0 or src_rate == dst_rate:
        return samples
    n_src = len(samples)
    n_dst = max(1, int(round(n_src * (dst_rate / float(src_rate)))))
    if n_dst == 1:
        return [samples[0]]
    ratio = (n_src - 1) / float(n_dst - 1)
    out: list[float] = []
    for i in range(n_dst):
        pos = i * ratio
        lo = int(pos)
        hi = min(n_src - 1, lo + 1)
        frac = pos - lo
        out.append(samples[lo] * (1.0 - frac) + samples[hi] * frac)
    return out


def _try_decode_wav_stdlib(audio_bytes: bytes) -> Any | None:
    """Fast-path stdlib WAV decode (returns float32 16 kHz mono samples or None if unsupported/non-WAV)."""
    if len(audio_bytes) < 44 or audio_bytes[:4] != b"RIFF" or audio_bytes[8:12] != b"WAVE":
        return None
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
            nch = wf.getnchannels()
            sw = wf.getsampwidth()
            sr = wf.getframerate()
            nframes = wf.getnframes()
            if nch <= 0 or sr <= 0 or nframes <= 0 or sw != 2:
                return None
            frames = wf.readframes(nframes)
        if nch == 1 and sr == 16000:
            return _pcm16_bytes_to_float32(frames)
        # If ffmpeg isn't installed, handle multi-channel / non-16kHz 16-bit WAV purely in Python
        if not rinne_voice_baker._find_ffmpeg_exe():
            arr = array.array("h")
            arr.frombytes(frames[: len(frames) - (len(frames) % 2)])
            if sys.byteorder != "little":
                arr.byteswap()
            if nch > 1:
                mono = [
                    sum(arr[i : i + nch]) / float(nch * 32768.0)
                    for i in range(0, len(arr) - (len(arr) % nch), nch)
                ]
            else:
                mono = [x / 32768.0 for x in arr]
            return _resample_linear(mono, sr, 16000)
        return None
    except Exception:
        return None


def _decode_via_ffmpeg(audio_bytes: bytes, mime_type: str, ff_exe: str) -> bytes:
    """Decode any audio container to 16 kHz mono s16le PCM via ffmpeg (with temp-file fallback for MP4/M4A)."""
    clean_mime = str(mime_type or "").split(";", 1)[0].strip().lower()
    needs_seek = clean_mime in ("audio/mp4", "audio/m4a", "audio/x-m4a", "video/mp4", "audio/quicktime")
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    if not needs_seek:
        proc = subprocess.run(
            [
                ff_exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                "pipe:0",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "s16le",
                "pipe:1",
            ],
            input=audio_bytes,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20.0,
            creationflags=creationflags,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout

    # Seekable temp-file fallback (handles MP4/M4A moov-at-end & tricky WebM/OGG headers)
    ext = _mime_to_ext(clean_mime)
    tmp_dir = DATA_DIR / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_in = tmp_dir / f"asr_in_{secrets.token_hex(6)}{ext}"
    try:
        tmp_in.write_bytes(audio_bytes)
        proc = subprocess.run(
            [
                ff_exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(tmp_in),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "s16le",
                "pipe:1",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20.0,
            creationflags=creationflags,
        )
        if proc.returncode != 0:
            err = (proc.stderr or b"").decode("utf-8", errors="replace").strip()[:220]
            raise RuntimeError(f"音频解码失败：{err or f'ffmpeg exit {proc.returncode}'}")
        return proc.stdout or b""
    finally:
        try:
            tmp_in.unlink(missing_ok=True)
        except OSError:
            pass


def _decode_via_pyav(audio_bytes: bytes) -> Any:
    import av  # type: ignore[import-not-found]
    import numpy as np  # type: ignore[import-not-found]

    chunks: list[Any] = []
    with av.open(io.BytesIO(audio_bytes)) as container:
        audio_streams = [s for s in container.streams if s.type == "audio"]
        if not audio_streams:
            return []
        resampler = av.audio.resampler.AudioResampler(format="flt", layout="mono", rate=16000)
        for frame in container.decode(audio_streams[0]):
            for out_f in resampler.resample(frame):
                arr = out_f.to_ndarray()
                if arr.ndim > 1:
                    arr = arr[0]
                chunks.append(arr.astype(np.float32, copy=False))
        for out_f in resampler.resample(None):
            arr = out_f.to_ndarray()
            if arr.ndim > 1:
                arr = arr[0]
            chunks.append(arr.astype(np.float32, copy=False))
    if not chunks:
        return []
    return np.concatenate(chunks)


def _decode_audio_to_16k_float32(audio_bytes: bytes, mime_type: str = "audio/webm") -> Any:
    if not audio_bytes:
        return []

    wav_samples = _try_decode_wav_stdlib(audio_bytes)
    if wav_samples is not None:
        return wav_samples

    ff_exe = rinne_voice_baker._find_ffmpeg_exe()
    if ff_exe:
        pcm = _decode_via_ffmpeg(audio_bytes, mime_type, ff_exe)
        return _pcm16_bytes_to_float32(pcm)

    if importlib.util.find_spec("av") is not None:
        return _decode_via_pyav(audio_bytes)

    raise RuntimeError("未检测到可用的音频解码器（ffmpeg / imageio-ffmpeg / av），无法解码录音数据")


def _clean_sensevoice_text(raw: str) -> str:
    txt = _SENSEVOICE_TAG_RE.sub("", str(raw or "")).strip()
    return " ".join(txt.split())


def transcribe_offline_sensevoice(
    audio_bytes: bytes,
    mime_type: str = "audio/webm",
    lang_hint: str = "auto",
) -> str:
    """Transcribe audio bytes locally on CPU using SenseVoiceSmall int8 ONNX (0 VRAM)."""
    global _RECOGNIZER, _RECOGNIZER_LAST_USED
    if not audio_bytes:
        return ""
    if not _is_sensevoice_model_ready():
        raise RuntimeError("离线语音识别模型尚未安装，请先在雪窗设置中一键安装离线语音识别包")
    if not _is_sherpa_onnx_importable():
        raise RuntimeError("离线语音识别引擎 (sherpa-onnx) 尚未安装，请先在雪窗设置中一键安装")

    samples = _decode_audio_to_16k_float32(audio_bytes, mime_type=mime_type)
    if len(samples) < _MIN_PCM_SAMPLES:
        return ""

    import sherpa_onnx  # type: ignore[import-not-found]

    with _RECOGNIZER_LOCK:
        if _RECOGNIZER is None:
            _RECOGNIZER = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=str(SENSEVOICE_MODEL_PATH),
                tokens=str(SENSEVOICE_TOKENS_PATH),
                num_threads=4,
                use_itn=True,
                provider="cpu",
            )
        _RECOGNIZER_LAST_USED = time.monotonic()
        stream = _RECOGNIZER.create_stream()
        stream.accept_waveform(16000, samples)
        _RECOGNIZER.decode_stream(stream)
        raw_text = str(getattr(stream.result, "text", "") or "")
        _RECOGNIZER_LAST_USED = time.monotonic()
    return _clean_sensevoice_text(raw_text)


def _mime_to_ext(clean_mime: str) -> str:
    mapping = {
        "audio/webm": ".webm",
        "audio/ogg": ".ogg",
        "audio/opus": ".ogg",
        "audio/mp4": ".m4a",
        "audio/m4a": ".m4a",
        "audio/x-m4a": ".m4a",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/wave": ".wav",
        "audio/flac": ".flac",
    }
    return mapping.get(clean_mime, ".webm")


def _clean_audio_mime(mime_type: str) -> tuple[str, str]:
    clean = str(mime_type or "audio/webm").split(";", 1)[0].strip().lower()
    if clean in ("audio/x-wav", "audio/wave"):
        clean = "audio/wav"
    elif clean in ("audio/m4a", "audio/x-m4a"):
        clean = "audio/mp4"
    elif clean == "audio/mp3":
        clean = "audio/mpeg"
    elif not clean.startswith("audio/"):
        clean = "audio/webm"
    ext = _mime_to_ext(clean)
    return f"voice{ext}", clean


def transcribe_openai_whisper(
    audio_bytes: bytes,
    mime_type: str,
    cfg: dict[str, Any],
    lang_hint: str = "zh",
) -> str:
    """Transcribe audio via OpenAI / Groq / SiliconFlow `/audio/transcriptions` endpoint."""
    if not audio_bytes:
        return ""
    api_key = str(cfg.get("api_key") or "").strip()
    if not api_key:
        raise ValueError("尚未配置语音识别所需的 API Key")

    provider = str(cfg.get("provider") or "openai").strip().lower()
    base_url = str(cfg.get("base_url") or "https://api.openai.com/v1").strip()
    endpoint = ai_service._openai_endpoint(base_url, "audio/transcriptions")

    if provider == "groq":
        model_name = "whisper-large-v3-turbo"
    elif provider == "siliconflow":
        model_name = "FunAudioLLM/SenseVoiceSmall"
    else:
        model_name = "whisper-1"

    filename, clean_mime = _clean_audio_mime(mime_type)
    form_data: dict[str, str] = {"model": model_name}
    lh = str(lang_hint or "").strip().lower()
    if provider != "siliconflow" and lh and lh != "auto":
        if lh.startswith("ja"):
            form_data["language"] = "ja"
        elif lh.startswith("zh"):
            form_data["language"] = "zh"
        elif lh.startswith("en"):
            form_data["language"] = "en"

    proxy = _normalize_proxy_url(cfg.get("proxy"))
    if not proxy:
        try:
            proxy = _normalize_proxy_url(db.get_all_settings().get("ai_proxy"))
        except Exception:
            proxy = None

    timeout = httpx.Timeout(connect=15.0, read=30.0, write=30.0, pool=15.0)
    prefer_direct = provider == "siliconflow"
    routes = _make_route_configs(prefer_direct=prefer_direct, proxy=proxy, timeout=timeout)
    headers = {"Authorization": f"Bearer {api_key}"}

    last_transport_err: Exception | None = None
    for r_lbl, r_kw in routes:
        req_kw = dict(r_kw)
        req_kw["headers"] = headers
        try:
            with httpx.Client(**req_kw) as client:
                resp = client.post(
                    endpoint,
                    data=form_data,
                    files={"file": (filename, audio_bytes, clean_mime)},
                )
                if resp.status_code in (429, 500, 502, 503, 504):
                    time.sleep(1.2)
                    resp = client.post(
                        endpoint,
                        data=form_data,
                        files={"file": (filename, audio_bytes, clean_mime)},
                    )
                if resp.status_code >= 400:
                    snippet = _scrub_error(resp.text[:300], secret=api_key)
                    if resp.status_code in (401, 403):
                        raise RuntimeError(f"语音识别鉴权失败 ({resp.status_code})：请检查 API Key 或权限。详情：{snippet}")
                    if resp.status_code == 429:
                        raise RuntimeError(f"语音识别触发限流 (429)：请稍后重试。详情：{snippet}")
                    raise RuntimeError(f"语音识别接口错误 ({resp.status_code})：{snippet}")

                try:
                    payload = resp.json()
                    if isinstance(payload, dict):
                        txt = str(payload.get("text") or "").strip()
                    else:
                        txt = str(payload or "").strip()
                except Exception:
                    txt = (resp.text or "").strip()
                return _clean_sensevoice_text(txt)
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            last_transport_err = exc
            continue
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"云端语音识别失败（{r_lbl}）：{_scrub_error(str(exc), secret=api_key)}") from None

    raise RuntimeError(
        f"连接云端语音识别服务失败：{_scrub_error(str(last_transport_err or '网络不可达'), secret=api_key)}"
    )


def _run_cancelable_pip(
    cmd: list[str],
    env: dict[str, str],
    progress_cb: Callable[[int, str], None] | None,
    cancel_event: threading.Event | None,
    start_pct: int,
    end_pct: int,
    status_prefix: str,
    timeout_sec: float = 360.0,
) -> tuple[int, str]:
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    out_lines: list[str] = []
    line_lock = threading.Lock()
    last_hint = ""

    def _reader() -> None:
        nonlocal last_hint
        assert proc.stdout is not None
        for raw in proc.stdout:
            txt = raw.decode("utf-8", errors="replace").strip()
            if not txt:
                continue
            with line_lock:
                out_lines.append(txt)
                if len(out_lines) > 80:
                    del out_lines[:40]
                if any(k in txt for k in ("Collecting ", "Downloading ", "Installing ", "Successfully installed")):
                    last_hint = txt[:90]

    t_reader = threading.Thread(target=_reader, daemon=True)
    t_reader.start()
    t0 = time.monotonic()
    last_cb_ts = 0.0
    span = max(1, end_pct - start_pct)
    try:
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                try:
                    proc.terminate()
                    proc.wait(timeout=4.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                raise TaskCancelledError("已取消离线语音识别安装")
            elapsed = time.monotonic() - t0
            if elapsed > timeout_sec:
                try:
                    proc.kill()
                except Exception:
                    pass
                raise RuntimeError(f"执行超时（>{int(timeout_sec)}s）：{status_prefix}")
            now_m = time.monotonic()
            if progress_cb and (now_m - last_cb_ts) >= 1.2:
                last_cb_ts = now_m
                frac = min(0.95, 1.0 - (1.0 / (1.0 + elapsed / 20.0)))
                pct = min(end_pct - 1, start_pct + int(span * frac))
                with line_lock:
                    hint = last_hint
                progress_cb(pct, f"{status_prefix}（{hint}）" if hint else status_prefix)
            time.sleep(0.35)
    finally:
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2.0)
                except Exception:
                    pass
        t_reader.join(timeout=2.0)
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except Exception:
                pass
    with line_lock:
        tail = "\n".join(out_lines[-20:])
    return int(proc.returncode or 0), tail


def _ensure_sherpa_onnx_package(
    proxy: str | None,
    progress_cb: Callable[[int, str], None] | None,
    cancel_event: threading.Event | None,
) -> None:
    _check_cancel(cancel_event)
    if _is_sherpa_onnx_importable():
        if progress_cb:
            progress_cb(20, "已检测到 sherpa-onnx 离线识别引擎，跳过依赖安装...")
        return

    py_exe = Path(sys.executable)
    if py_exe.name.lower() == "pythonw.exe":
        cand = py_exe.with_name("python.exe")
        if cand.is_file():
            py_exe = cand

    tmp_dir = DATA_DIR / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    pip_env = os.environ.copy()
    pip_env["PYTHONUTF8"] = "1"
    pip_env["PYTHONIOENCODING"] = "utf-8"
    pip_env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
    pip_env["PIP_NO_INPUT"] = "1"
    pip_env["TMP"] = str(tmp_dir)
    pip_env["TEMP"] = str(tmp_dir)

    pip_env_proxy = dict(pip_env)
    if proxy:
        pip_env_proxy["HTTP_PROXY"] = proxy
        pip_env_proxy["HTTPS_PROXY"] = proxy
        pip_env_proxy["http_proxy"] = proxy
        pip_env_proxy["https_proxy"] = proxy

    pip_env_direct = dict(pip_env)
    for pk in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        pip_env_direct.pop(pk, None)
    pip_env_direct["NO_PROXY"] = "*"
    pip_env_direct["no_proxy"] = "*"

    has_proxy = bool(proxy) or _system_has_proxy()
    pypi_cmd = [str(py_exe), "-m", "pip", "install", "--no-cache-dir", "--prefer-binary", "sherpa-onnx"]
    tuna_cmd = [
        str(py_exe),
        "-m",
        "pip",
        "install",
        "--no-cache-dir",
        "--prefer-binary",
        "-i",
        "https://pypi.tuna.tsinghua.edu.cn/simple",
        "--trusted-host",
        "pypi.tuna.tsinghua.edu.cn",
        "sherpa-onnx",
    ]

    attempts: list[tuple[str, list[str], dict[str, str]]] = [
        ("清华镜像·直连", tuna_cmd, pip_env_direct),
    ]
    if has_proxy:
        attempts.append(("PyPI 官方·代理", pypi_cmd, pip_env_proxy))
        attempts.append(("清华镜像·代理", tuna_cmd, pip_env_proxy))
    attempts.append(("PyPI 官方·直连", pypi_cmd, pip_env_direct))

    rc, tail = -1, ""
    for idx, (lbl, cmd, env_use) in enumerate(attempts):
        _check_cancel(cancel_event)
        if progress_cb:
            msg = (
                f"[1/2 引擎] 正在安装 sherpa-onnx 纯 CPU 识别引擎（{lbl}）..."
                if idx == 0
                else f"[1/2 引擎] 自动切换 {lbl} 重试安装 sherpa-onnx..."
            )
            progress_cb(min(18, 4 + idx * 4), msg)
        rc, tail = _run_cancelable_pip(
            cmd,
            env=env_use,
            progress_cb=progress_cb,
            cancel_event=cancel_event,
            start_pct=min(18, 4 + idx * 4),
            end_pct=22,
            status_prefix=f"[1/2 引擎] 安装 sherpa-onnx（{lbl}）",
            timeout_sec=360.0,
        )
        if rc == 0:
            break

    if rc != 0:
        raise RuntimeError(f"安装 sherpa-onnx 失败（已尝试直连/代理与镜像）：{_scrub_error(tail[-320:])}")

    importlib.invalidate_caches()
    if not _is_sherpa_onnx_importable():
        raise RuntimeError("sherpa-onnx 安装完成后未能导入，请重试或检查 Python 环境")
    if progress_cb:
        progress_cb(24, "[1/2 引擎] sherpa-onnx 纯 CPU 识别引擎安装完成")


def _stream_download_file(
    url: str,
    dest: Path,
    routes: list[tuple[str, dict[str, Any]]],
    source_label: str,
    progress_cb: Callable[[int, str], None] | None,
    cancel_event: threading.Event | None,
    pct_start: int,
    pct_end: int,
    max_bytes: int = 800 * 1024 * 1024,
) -> bool:
    last_err: Exception | None = None
    span = max(1, pct_end - pct_start)
    dl_timeout = httpx.Timeout(connect=12.0, read=60.0, write=30.0, pool=15.0)

    for r_lbl, r_kw in routes:
        _check_cancel(cancel_event)
        if progress_cb:
            progress_cb(pct_start, f"[2/2 模型] 正在通过 {source_label}（{r_lbl}）下载 SenseVoiceSmall...")
        try:
            kw = dict(r_kw)
            kw["timeout"] = dl_timeout
            with httpx.Client(**kw) as cli:
                with cli.stream("GET", url) as resp:
                    resp.raise_for_status()
                    total_b = int(resp.headers.get("Content-Length") or 0)
                    if total_b > max_bytes:
                        raise RuntimeError("远端模型文件大小超出安全上限")
                    got = 0
                    t0 = time.monotonic()
                    last_tick = 0.0
                    with dest.open("wb") as fp:
                        for chunk in resp.iter_bytes(chunk_size=262144):
                            _check_cancel(cancel_event)
                            got += len(chunk)
                            if got > max_bytes:
                                raise RuntimeError("下载数据超过安全上限")
                            fp.write(chunk)
                            now_t = time.monotonic()
                            if progress_cb and (now_t - last_tick >= 0.5 or (total_b > 0 and got >= total_b)):
                                last_tick = now_t
                                spd = (got / max(0.1, now_t - t0)) / 1048576.0
                                if total_b > 0:
                                    pct = pct_start + int((got / float(total_b)) * span)
                                    tot_s = f"/{total_b / 1048576.0:.0f} MB"
                                else:
                                    pct = pct_start + min(span - 1, int(got / (240 * 1048576.0) * span))
                                    tot_s = ""
                                progress_cb(
                                    min(pct_end, pct),
                                    f"[2/2 模型] {source_label}（{r_lbl}）下载中 · {got / 1048576.0:.1f}{tot_s} · {spd:.1f} MB/s",
                                )
            if total_b > 0 and got != total_b:
                raise RuntimeError(f"下载不完整（仅收到 {got}/{total_b} 字节）")
            if dest.is_file() and dest.stat().st_size > 0:
                return True
        except TaskCancelledError:
            try:
                dest.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        except Exception as exc:
            last_err = exc
            try:
                dest.unlink(missing_ok=True)
            except OSError:
                pass
            continue

    if last_err is not None:
        return False
    return False


def _extract_sensevoice_archive(
    archive_path: Path,
    progress_cb: Callable[[int, str], None] | None,
    cancel_event: threading.Event | None,
) -> None:
    """Safely validate paths & sizes and extract `model.int8.onnx` + `tokens.txt` into SENSEVOICE_DIR."""
    SENSEVOICE_DIR.mkdir(parents=True, exist_ok=True)
    dst_root = SENSEVOICE_DIR.resolve()
    wanted = {
        "model.int8.onnx": (SENSEVOICE_MODEL_PATH, _MAX_MODEL_EXTRACT_BYTES),
        "tokens.txt": (SENSEVOICE_TOKENS_PATH, _MAX_TOKENS_EXTRACT_BYTES),
    }
    extracted: set[str] = set()
    part_files: list[Path] = []

    if progress_cb:
        progress_cb(86, "[2/2 模型] 正在校验并解压 SenseVoiceSmall 离线模型...")

    try:
        with tarfile.open(archive_path, "r:bz2") as tf:
            for member in tf.getmembers():
                _check_cancel(cancel_event)
                raw_name = str(member.name or "").replace("\\", "/")
                if not raw_name or raw_name.startswith("/") or Path(raw_name).is_absolute() or ".." in raw_name.split("/"):
                    raise RuntimeError(f"压缩包包含非法路径：{member.name}")
                # Validate normalized relative destination stays inside SENSEVOICE_DIR
                norm_check = (dst_root / raw_name).resolve()
                if not norm_check.is_relative_to(dst_root):
                    raise RuntimeError(f"压缩包路径越界：{member.name}")

                if not member.isfile():
                    continue
                base = Path(raw_name).name
                if base not in wanted or base in extracted:
                    continue

                target_path, max_sz = wanted[base]
                resolved_target = target_path.resolve()
                if not resolved_target.is_relative_to(dst_root):
                    raise RuntimeError(f"目标路径越界：{base}")
                if member.size < 0 or member.size > max_sz:
                    raise RuntimeError(f"压缩包文件大小异常：{base} ({member.size} bytes)")

                src_f = tf.extractfile(member)
                if src_f is None:
                    continue
                part_path = resolved_target.with_suffix(resolved_target.suffix + ".part")
                part_files.append(part_path)
                written = 0
                with src_f, part_path.open("wb") as out_f:
                    while True:
                        _check_cancel(cancel_event)
                        buf = src_f.read(512 * 1024)
                        if not buf:
                            break
                        written += len(buf)
                        if written > max_sz:
                            raise RuntimeError(f"解压文件体积超出安全上限：{base}")
                        out_f.write(buf)
                part_path.replace(resolved_target)
                extracted.add(base)
                if progress_cb and base == "model.int8.onnx":
                    progress_cb(95, "[2/2 模型] 已解压 model.int8.onnx，继续校验词表...")
                if len(extracted) == len(wanted):
                    break
    finally:
        for pf in part_files:
            try:
                pf.unlink(missing_ok=True)
            except OSError:
                pass

    if not _is_sensevoice_model_ready():
        raise RuntimeError("解压完成但未找到完整的 model.int8.onnx (>50 MB) 与 tokens.txt")


def _download_sensevoice_direct_files(
    proxy: str | None,
    progress_cb: Callable[[int, str], None] | None,
    cancel_event: threading.Event | None,
) -> bool:
    """Fallback: download `model.int8.onnx` & `tokens.txt` directly from HF-Mirror / HuggingFace."""
    SENSEVOICE_DIR.mkdir(parents=True, exist_ok=True)
    model_part = SENSEVOICE_MODEL_PATH.with_suffix(".onnx.part")
    tokens_part = SENSEVOICE_TOKENS_PATH.with_suffix(".txt.part")
    try:
        for src_lbl, pref_direct, base_url in _SENSEVOICE_DIRECT_BASES:
            _check_cancel(cancel_event)
            routes = _make_route_configs(prefer_direct=pref_direct, proxy=proxy)
            ok_tok = _stream_download_file(
                f"{base_url}/tokens.txt",
                tokens_part,
                routes,
                src_lbl,
                progress_cb,
                cancel_event,
                pct_start=26,
                pct_end=30,
                max_bytes=_MAX_TOKENS_EXTRACT_BYTES,
            )
            if not ok_tok:
                continue
            ok_mod = _stream_download_file(
                f"{base_url}/model.int8.onnx",
                model_part,
                routes,
                src_lbl,
                progress_cb,
                cancel_event,
                pct_start=30,
                pct_end=95,
                max_bytes=_MAX_MODEL_EXTRACT_BYTES,
            )
            if ok_mod and model_part.is_file() and model_part.stat().st_size > _MIN_MODEL_BYTES:
                tokens_part.replace(SENSEVOICE_TOKENS_PATH)
                model_part.replace(SENSEVOICE_MODEL_PATH)
                return True
        return False
    finally:
        for pf in (model_part, tokens_part):
            try:
                pf.unlink(missing_ok=True)
            except OSError:
                pass


def install_offline_asr(
    progress_cb: Callable[[int, str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """Install CPU-only `sherpa-onnx` + SenseVoiceSmall int8 ONNX (~230 MB, 0 VRAM)."""
    with _INSTALL_LOCK:
        _check_cancel(cancel_event)
        proxy = _normalize_proxy_url(db.get_all_settings().get("ai_proxy"))

        # Step 1: Ensure `sherpa-onnx` Python package in current interpreter (CPU-only, no CUDA bloat)
        _ensure_sherpa_onnx_package(proxy=proxy, progress_cb=progress_cb, cancel_event=cancel_event)
        _check_cancel(cancel_event)

        # Step 2: Download & extract SenseVoiceSmall int8 ONNX into data/local_asr/sensevoice
        if not _is_sensevoice_model_ready():
            tmp_dir = DATA_DIR / "tmp"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            tmp_archive = (tmp_dir / f"sensevoice_{secrets.token_hex(6)}.tar.bz2").resolve()
            if not tmp_archive.is_relative_to(tmp_dir.resolve()):
                raise RuntimeError("临时归档路径校验失败")

            archive_ok = False
            try:
                for src_lbl, pref_direct, url in _SENSEVOICE_ARCHIVE_SOURCES:
                    _check_cancel(cancel_event)
                    routes = _make_route_configs(prefer_direct=pref_direct, proxy=proxy)
                    if _stream_download_file(
                        url=url,
                        dest=tmp_archive,
                        routes=routes,
                        source_label=src_lbl,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                        pct_start=26,
                        pct_end=84,
                    ):
                        try:
                            _extract_sensevoice_archive(
                                tmp_archive,
                                progress_cb=progress_cb,
                                cancel_event=cancel_event,
                            )
                            archive_ok = True
                            break
                        except TaskCancelledError:
                            raise
                        except Exception:
                            try:
                                tmp_archive.unlink(missing_ok=True)
                            except OSError:
                                pass
                            continue

                if not archive_ok:
                    _check_cancel(cancel_event)
                    if not _download_sensevoice_direct_files(
                        proxy=proxy,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                    ):
                        raise RuntimeError(
                            "SenseVoiceSmall 离线模型下载失败（已尝试 ModelScope / GitHub / HF-Mirror 的直连与代理通道），请检查网络或代理后重试"
                        )
            finally:
                try:
                    tmp_archive.unlink(missing_ok=True)
                except OSError:
                    pass

        if not _is_sensevoice_model_ready():
            raise RuntimeError("离线语音模型校验失败：model.int8.onnx 缺失或文件不完整")

        unload_offline_asr()
        status = get_voice_chat_status()
        summary = "离线语音识别已安装就绪（纯 CPU 运行，不占显存）"
        if progress_cb:
            progress_cb(100, summary)
        return {
            "ok": True,
            "summary_text": summary,
            "status": status,
        }
