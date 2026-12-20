"""Standardized GameChronicle Release Packager with Bundled Portable Python Runtime.

Builds a 100% self-contained Windows x64 Release ZIP (`GameChronicle-vX.Y.Z.zip`)
that includes:
  - Official Windows Embeddable Python 3.12 runtime under `runtime/`
  - All core dependencies from `requirements.txt` + `pip` pre-installed into
    `runtime/Lib/site-packages/` (excluding heavy optional GPU/AI packs)
  - Relocatable `python312._pth` & portable `pywin32` DLLs next to `python.exe`
  - Clean whitelisted application sources (`app/`, `web/`, `scripts/`, launchers, docs)
  - Zero private data (`data/`, `*.db`, `.env`, logs, shortcuts)

Also performs:
  - Automatic static Rinne voice-pack diff (file count + CRC32) against the previous
    Release voice-pack ZIP (with optional `--build-voice-pack` regeneration)
  - Clean-room isolated smoke test against the ACTUAL extracted Release ZIP in a
    Chinese-character + space path with empty system Python `PATH`, verifying all
    imports, `pip`, `imageio_ffmpeg`, and live FastAPI server `/api/status` boot
  - `SHA256SUMS.txt` generation

All caches and staging directories stay strictly inside `<repo>/tmp/` (never `C:`).

Usage:
    .venv\\Scripts\\python.exe scripts/build_release.py
    .venv\\Scripts\\python.exe scripts/build_release.py --version 1.2.0
    .venv\\Scripts\\python.exe scripts/build_release.py --build-voice-pack
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PYTHON_VERSION = "3.12.10"

# Whitelisted app content included in every Release ZIP
RELEASE_ROOT_FILES = (
    "main.py",
    "requirements.txt",
    "README.md",
    "ROADMAP.md",
    "LICENSE",
    "NOTICE.md",
    "start_gamechronicle.bat",
    "start_debug.bat",
    "start_silent.vbs",
)
RELEASE_DIRS = ("app", "web", "scripts")

# Explicitly forbidden file names / extensions / top-level folders in a Release
FORBIDDEN_TOP_DIRS = {"data", ".venv", "venv", "env", ".git", "tmp", "release", "dist", "build", ".vscode", ".idea"}
FORBIDDEN_SUFFIXES = (".db", ".db-wal", ".db-shm", ".log", ".lnk", ".pyo", ".bak", ".tmp")
SOURCE_COPY_SKIP_SUFFIXES = FORBIDDEN_SUFFIXES + (".pyc",)
FORBIDDEN_NAMES = {".env", "thumbs.db", ".ds_store", "desktop.ini"}

# Bloat safely pruned from `runtime/Lib/site-packages` (docs, demos, unused COM ext; keep `pythonwin/` for `win32ui`)
SITE_PACKAGES_PRUNE_PATHS = (
    "PyWin32.chm",
    "adodbapi",
    "isapi",
    "win32/Demos",
    "win32/test",
    "win32com/Demos",
    "win32com/test",
    "win32comext/axdebug",
    "win32comext/axscript",
    "win32comext/adsi",
    "win32comext/mapi",
    "win32comext/directsound",
    "win32comext/bits",
    "win32comext/ifilter",
    "win32comext/internet",
    "win32comext/taskscheduler",
    "win32comext/authorization",
)

SECRET_SCAN_PATTERNS = (
    re.compile(r"AIzaSy[0-9A-Za-z_-]{20,}"),
    re.compile(r"ghp_[0-9A-Za-z]{20,}"),
    re.compile(r"github_pat_[0-9A-Za-z_]{20,}"),
)

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def _read_app_version() -> str:
    ver_py = REPO_ROOT / "app" / "version.py"
    txt = ver_py.read_text(encoding="utf-8")
    m = re.search(r'^APP_VERSION\s*=\s*["\']([^"\']+)["\']', txt, flags=re.MULTILINE)
    if not m:
        raise RuntimeError(f"Could not parse APP_VERSION from {ver_py}")
    return m.group(1).strip()


def _detect_saved_proxy() -> str:
    db_path = REPO_ROOT / "data" / "chronicle.db"
    if not db_path.is_file():
        return ""
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        try:
            row = conn.execute("SELECT value FROM settings WHERE key = 'ai_proxy'").fetchone()
            if row and row[0]:
                val = str(row[0]).strip().strip('"')
                if val:
                    return val if "://" in val else f"http://{val}"
        finally:
            conn.close()
    except Exception:
        return ""
    return ""


def _normalize_proxy(raw: str) -> str:
    p = str(raw or "").strip()
    if not p:
        return ""
    return p if "://" in p else f"http://{p}"


def _build_f_drive_env(cache_dir: Path, tmp_dir: Path, proxy: str = "", direct: bool = False) -> dict[str, str]:
    """Create a subprocess environment whose temp/pip caches stay strictly inside project tmp/."""
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
    env["PIP_NO_INPUT"] = "1"
    env["PIP_CACHE_DIR"] = str((cache_dir / "pip").resolve())
    env["TMP"] = str(tmp_dir.resolve())
    env["TEMP"] = str(tmp_dir.resolve())
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    if direct:
        for pk in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            env.pop(pk, None)
        env["NO_PROXY"] = "*"
        env["no_proxy"] = "*"
    elif proxy:
        env["HTTP_PROXY"] = proxy
        env["HTTPS_PROXY"] = proxy
        env["http_proxy"] = proxy
        env["https_proxy"] = proxy
        env.pop("NO_PROXY", None)
        env.pop("no_proxy", None)
    return env


def _verify_embed_zip(zip_path: Path) -> bool:
    if not zip_path.is_file() or zip_path.stat().st_size < 5 * 1024 * 1024:
        return False
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = {n.lower() for n in zf.namelist()}
            if "python.exe" not in names or not any(n.startswith("python") and n.endswith(".zip") for n in names):
                return False
            return zf.testzip() is None
    except Exception:
        return False


def _download_embeddable_python(py_ver: str, cache_dir: Path, proxy: str = "") -> Path:
    """Download & cache official Windows x64 Embeddable Python ZIP with mirror & dual-route fallback."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    fname = f"python-{py_ver}-embed-amd64.zip"
    target = cache_dir / fname
    if _verify_embed_zip(target):
        print(f"[1/6] 复用本地缓存的便携 Python 运行时：{target.name} ({target.stat().st_size / 1024 / 1024:.2f} MB)")
        return target

    urls = [
        ("华为云镜像", f"https://mirrors.huaweicloud.com/python/{py_ver}/{fname}", True),
        ("NPMMirror 镜像", f"https://registry.npmmirror.com/-/binary/python/{py_ver}/{fname}", True),
        ("Python 官网", f"https://www.python.org/ftp/python/{py_ver}/{fname}", False),
    ]

    import httpx

    sys_proxies = urllib.request.getproxies()
    last_err = ""
    part_path = cache_dir / f".{fname}.{secrets.token_hex(3)}.part"

    for mirror_name, url, prefer_direct in urls:
        routes: list[tuple[str, dict[str, Any]]] = []
        base_kw: dict[str, Any] = {
            "timeout": httpx.Timeout(120.0, connect=15.0),
            "follow_redirects": True,
            "headers": {"User-Agent": "GameChronicle-ReleaseBuilder/1.0"},
        }
        if prefer_direct:
            routes.append(("直连", {**base_kw, "trust_env": False}))
            if proxy:
                routes.append(("代理", {**base_kw, "trust_env": False, "proxy": proxy}))
            elif sys_proxies:
                routes.append(("系统代理", {**base_kw, "trust_env": True}))
        else:
            if proxy:
                routes.append(("代理", {**base_kw, "trust_env": False, "proxy": proxy}))
            elif sys_proxies:
                routes.append(("系统代理", {**base_kw, "trust_env": True}))
            routes.append(("直连", {**base_kw, "trust_env": False}))

        for route_lbl, kw in routes:
            print(f"[1/6] 正在下载 {fname}（{mirror_name} · {route_lbl}）...")
            try:
                with httpx.Client(**kw) as client:
                    with client.stream("GET", url) as resp:
                        if resp.status_code != 200:
                            last_err = f"{mirror_name} HTTP {resp.status_code}"
                            continue
                        with part_path.open("wb") as fp:
                            for chunk in resp.iter_bytes(65536):
                                fp.write(chunk)
                if _verify_embed_zip(part_path):
                    os.replace(part_path, target)
                    print(f"      下载成功：{target.name} ({target.stat().st_size / 1024 / 1024:.2f} MB)")
                    return target
                last_err = f"{mirror_name} 压缩包校验失败"
            except Exception as exc:
                last_err = f"{mirror_name}({route_lbl}): {exc}"
            finally:
                if part_path.exists():
                    try:
                        part_path.unlink()
                    except OSError:
                        pass

    raise RuntimeError(f"无法下载 {fname}：{last_err}")


def _run_pip_with_fallback(
    cmd_base: list[str],
    cache_dir: Path,
    tmp_dir: Path,
    proxy: str,
    label: str,
) -> None:
    tuna_args = ["-i", "https://pypi.tuna.tsinghua.edu.cn/simple", "--trusted-host", "pypi.tuna.tsinghua.edu.cn"]
    attempts: list[tuple[str, list[str], dict[str, str]]] = [
        ("清华镜像·直连", [*cmd_base, *tuna_args], _build_f_drive_env(cache_dir, tmp_dir, direct=True)),
    ]
    if proxy:
        attempts.append(("PyPI 官方·代理", list(cmd_base), _build_f_drive_env(cache_dir, tmp_dir, proxy=proxy)))
        attempts.append(("清华镜像·代理", [*cmd_base, *tuna_args], _build_f_drive_env(cache_dir, tmp_dir, proxy=proxy)))
    attempts.append(("PyPI 官方·直连", list(cmd_base), _build_f_drive_env(cache_dir, tmp_dir, direct=True)))

    last_out = ""
    for route_lbl, cmd, env in attempts:
        print(f"      {label}（{route_lbl}）...")
        proc = subprocess.run(
            cmd,
            cwd=str(REPO_ROOT),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=600,
        )
        if proc.returncode == 0:
            return
        last_out = ((proc.stderr or "") + "\n" + (proc.stdout or "")).strip()[-600:]
    raise RuntimeError(f"{label}失败：\n{last_out}")


def _build_portable_runtime(
    embed_zip: Path,
    py_ver: str,
    runtime_dir: Path,
    cache_dir: Path,
    tmp_dir: Path,
    proxy: str,
) -> None:
    """Build a fully relocatable `runtime/` folder with Python + pip + all core requirements."""
    print(f"[2/6] 正在构建内置便携运行时：{runtime_dir}")
    runtime_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(embed_zip, "r") as zf:
        zf.extractall(runtime_dir)

    parts = py_ver.split(".")
    major, minor = parts[0], parts[1]
    py_xy = f"{major}.{minor}"
    py_tag = f"{major}{minor}"

    sp_dir = runtime_dir / "Lib" / "site-packages"
    sp_dir.mkdir(parents=True, exist_ok=True)

    # Configure ._pth so `..` (app root), `Lib\site-packages`, and pywin32 subdirs are always on sys.path
    pth_path = runtime_dir / f"python{py_tag}._pth"
    pth_lines = [
        f"python{py_tag}.zip",
        ".",
        "..",
        "Lib",
        r"Lib\site-packages",
        r"Lib\site-packages\win32",
        r"Lib\site-packages\win32\lib",
        r"Lib\site-packages\Pythonwin",
        "import site",
        "",
    ]
    pth_path.write_text("\n".join(pth_lines), encoding="utf-8")

    # Step A: Bootstrap `pip` wheel into runtime/Lib/site-packages using host pip
    _run_pip_with_fallback(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--target",
            str(sp_dir),
            "--only-binary=:all:",
            "--no-compile",
            "--upgrade",
            "--disable-pip-version-check",
            "pip",
        ],
        cache_dir=cache_dir,
        tmp_dir=tmp_dir,
        proxy=proxy,
        label="预装内置 pip 模块",
    )

    # Remove non-relocatable pip console shim .exe files created under site-packages/bin if any
    sp_bin = sp_dir / "bin"
    if sp_bin.is_dir():
        shutil.rmtree(sp_bin, ignore_errors=True)

    # Step B: Use the embedded runtime's OWN python.exe -m pip to install requirements.txt
    # This guarantees 100% ABI match for cp{py_tag}-win_amd64 AND proves in-runtime pip works!
    rt_python = runtime_dir / "python.exe"
    _run_pip_with_fallback(
        [
            str(rt_python),
            "-m",
            "pip",
            "install",
            "--prefer-binary",
            "--no-compile",
            "--no-warn-script-location",
            "--disable-pip-version-check",
            "-r",
            str(REPO_ROOT / "requirements.txt"),
        ],
        cache_dir=cache_dir,
        tmp_dir=tmp_dir,
        proxy=proxy,
        label=f"安装核心依赖到 runtime (Python {py_xy})",
    )

    # Step C: Copy pywin32 core DLLs next to python.exe / pythonw.exe for zero-postinstall portability
    pywin32_sys32 = sp_dir / "pywin32_system32"
    copied_dlls = 0
    if pywin32_sys32.is_dir():
        for dll in pywin32_sys32.glob("*.dll"):
            shutil.copy2(dll, runtime_dir / dll.name)
            copied_dlls += 1
    if copied_dlls < 2:
        raise RuntimeError(f"未在 {pywin32_sys32} 中找到完整的 pywin32 核心 DLL（仅找到 {copied_dlls} 个）")
    print(f"      已配置便携 pywin32 DLL ({copied_dlls} 个)")

    # Step D: Remove non-relocatable console wrapper scripts & prune safe bloat (docs, MFC IDE, __pycache__)
    rt_scripts = runtime_dir / "Scripts"
    if rt_scripts.is_dir():
        shutil.rmtree(rt_scripts, ignore_errors=True)

    pruned_bytes = 0
    for rel_prune in SITE_PACKAGES_PRUNE_PATHS:
        target = sp_dir / rel_prune
        if target.is_dir():
            pruned_bytes += sum(f.stat().st_size for f in target.rglob("*") if f.is_file())
            shutil.rmtree(target, ignore_errors=True)
        elif target.is_file():
            pruned_bytes += target.stat().st_size
            target.unlink(missing_ok=True)

    # Strip build-time __pycache__ / *.pyc / *.pyo before final precompilation with clean relative paths
    for dirpath, dirnames, filenames in os.walk(runtime_dir, topdown=False):
        dp = Path(dirpath)
        for fn in filenames:
            if fn.lower().endswith((".pyc", ".pyo")):
                fp = dp / fn
                try:
                    pruned_bytes += fp.stat().st_size
                    fp.unlink()
                except OSError:
                    pass
        if dp.name == "__pycache__":
            shutil.rmtree(dp, ignore_errors=True)

    rt_total = sum(f.stat().st_size for f in runtime_dir.rglob("*") if f.is_file())
    print(f"      便携运行时构建完成：{rt_total / 1024 / 1024:.1f} MB（已精简无用文档/缓存 {pruned_bytes / 1024 / 1024:.1f} MB）")


def _clean_subprocess_env() -> dict[str, str]:
    """Return a clean environment without PYTHONHOME/PYTHONPATH and with temp redirected inside repo tmp/."""
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    env.pop("VIRTUAL_ENV", None)
    tmp_dir = REPO_ROOT / "tmp" / "release_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    env["TMP"] = str(tmp_dir.resolve())
    env["TEMP"] = str(tmp_dir.resolve())
    return env


def _precompile_stage_bytecode(stage_app: Path) -> int:
    """Precompile portable .pyc bytecode using the bundled runtime Python with stripped relative paths."""
    rt_py = stage_app / "runtime" / "python.exe"
    if not rt_py.is_file():
        return 0
    print("[3.5/6] 正在使用内置 Python 预编译 .pyc 字节码（加速首次冷启动）...")
    env = _clean_subprocess_env()
    compile_script = "\n".join([
        "import compileall, pathlib, sys",
        "root = pathlib.Path(sys.argv[1]).resolve()",
        "targets = [root / 'app', root / 'scripts', root / 'runtime' / 'Lib' / 'site-packages']",
        "compileall.compile_file(str(root / 'main.py'), stripdir=str(root), force=True, quiet=2)",
        "for t in targets:",
        "    if t.is_dir():",
        "        compileall.compile_dir(str(t), stripdir=str(root), force=True, quiet=2, workers=0)",
        "print('PYC_COMPILE_DONE')",
    ])
    res = subprocess.run(
        [str(rt_py), "-I", "-c", compile_script, str(stage_app)],
        cwd=str(stage_app),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=CREATE_NO_WINDOW,
        timeout=240,
    )
    if res.returncode != 0 or "PYC_COMPILE_DONE" not in (res.stdout or ""):
        raise RuntimeError(f".pyc 字节码预编译失败：{res.stderr or res.stdout}")
    pyc_files = list(stage_app.rglob("*.pyc"))
    pyc_mb = sum(f.stat().st_size for f in pyc_files) / (1024 * 1024)
    print(f"      已预编译 {len(pyc_files)} 个 .pyc 文件（+{pyc_mb:.1f} MB，已剥离本机绝对路径）")
    return len(pyc_files)


def _copy_app_files(stage_app: Path) -> int:
    """Copy strictly whitelisted application sources & launchers into stage_app."""
    print("[3/6] 正在拷贝白名单应用文件...")
    copied = 0
    for fname in RELEASE_ROOT_FILES:
        src = REPO_ROOT / fname
        if src.is_file():
            dst = stage_app / fname
            if fname.lower().endswith((".bat", ".vbs")):
                # Enforce CRLF for Windows cmd.exe / wscript.exe compatibility
                raw = src.read_text(encoding="utf-8")
                crlf = raw.replace("\r\n", "\n").replace("\r", "\n").replace("\n", "\r\n")
                dst.write_bytes(crlf.encode("utf-8"))
            else:
                shutil.copy2(src, dst)
            copied += 1

    for dname in RELEASE_DIRS:
        src_dir = REPO_ROOT / dname
        if not src_dir.is_dir():
            continue
        for root, dirs, files in os.walk(src_dir):
            dirs[:] = [
                d for d in dirs
                if d != "__pycache__" and d.lower() not in FORBIDDEN_TOP_DIRS
            ]
            rel_root = Path(root).relative_to(REPO_ROOT)
            dst_root = stage_app / rel_root
            dst_root.mkdir(parents=True, exist_ok=True)
            for fn in files:
                low = fn.lower()
                if low in FORBIDDEN_NAMES or low.endswith(SOURCE_COPY_SKIP_SUFFIXES):
                    continue
                shutil.copy2(Path(root) / fn, dst_root / fn)
                copied += 1

    print(f"      已拷贝 {copied} 个程序文件")
    return copied


def _audit_stage_privacy_and_cleanliness(stage_app: Path, allow_precompiled_pyc: bool = True) -> None:
    """Verify zero user data, databases, secrets, or stray cache files exist in the staged tree."""
    print("[4/6] 正在执行隐私、凭据与纯净度红线审计...")
    violations: list[str] = []
    for item in stage_app.iterdir():
        if item.name.lower() in FORBIDDEN_TOP_DIRS:
            violations.append(f"禁止目录：{item.name}")

    allowed_pyc_prefixes = ("__pycache__/", "app/", "scripts/", "runtime/")
    repo_root_bytes = str(REPO_ROOT).encode("utf-8", errors="ignore")
    for root, dirs, files in os.walk(stage_app):
        rel_root = Path(root).relative_to(stage_app)
        rel_root_posix = rel_root.as_posix()
        if "__pycache__" in dirs:
            if not allow_precompiled_pyc or (rel_root_posix not in (".", "") and not (rel_root_posix + "/").startswith(allowed_pyc_prefixes)):
                violations.append(f"残留 __pycache__：{rel_root}")
        for fn in files:
            low = fn.lower()
            rel_file = (rel_root / fn).as_posix()
            if low.endswith(".pyc"):
                if not allow_precompiled_pyc or "/__pycache__/" not in f"/{rel_file}" or not rel_file.startswith(allowed_pyc_prefixes):
                    violations.append(f"非预编译区 .pyc：{rel_file}")
                elif rel_file.startswith(("__pycache__/", "app/", "scripts/")):
                    try:
                        if repo_root_bytes in (Path(root) / fn).read_bytes():
                            violations.append(f".pyc 含本机路径：{rel_file}")
                    except OSError:
                        pass
                continue
            if low in FORBIDDEN_NAMES or low.endswith(FORBIDDEN_SUFFIXES):
                violations.append(f"禁止文件：{rel_file}")
            # Light secret scan on app/ and scripts/ source files
            if rel_file.startswith(("app/", "scripts/")) and low.endswith((".py", ".json", ".txt", ".md")):
                try:
                    txt = (Path(root) / fn).read_text(encoding="utf-8", errors="ignore")
                    for pat in SECRET_SCAN_PATTERNS:
                        if pat.search(txt):
                            violations.append(f"疑似硬编码凭据：{rel_file}")
                            break
                except OSError:
                    pass

    if violations:
        raise RuntimeError("Release 安全审计未通过：\n  - " + "\n  - ".join(violations[:20]))
    print("      隐私与合规审计通过（0 敏感文件 / 0 本机路径泄漏 / 0 凭据泄漏）")


def _create_release_zip(stage_app: Path, out_zip: Path, top_folder_name: str) -> tuple[int, int]:
    """Pack `stage_app` into `out_zip` with top-level folder `<top_folder_name>/`."""
    print(f"[5/6] 正在压缩生成 Release 包：{out_zip.name} ...")
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    tmp_zip = out_zip.with_name(f".{out_zip.name}.{secrets.token_hex(3)}.tmp")
    file_count = 0
    try:
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            all_files = sorted(p for p in stage_app.rglob("*") if p.is_file())
            for fp in all_files:
                rel = fp.relative_to(stage_app).as_posix()
                arcname = f"{top_folder_name}/{rel}"
                zf.write(fp, arcname)
                file_count += 1
        os.replace(tmp_zip, out_zip)
    finally:
        if tmp_zip.exists():
            try:
                tmp_zip.unlink()
            except OSError:
                pass
    size_bytes = out_zip.stat().st_size
    print(f"      打包完成：{file_count} 个文件，体积 {size_bytes / 1024 / 1024:.2f} MB")
    return file_count, size_bytes


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _run_cleanroom_smoke_test(out_zip: Path, top_folder_name: str, expected_version: str, tmp_root: Path) -> None:
    """Extract the REAL Release ZIP into a Chinese+space path & verify boot with zero system Python."""
    print("[6/6] 正在执行纯净隔离环境 + 中文空格路径冒烟验收...")
    smoke_root = tmp_root / f"测试 解压验证_{secrets.token_hex(3)}"
    try:
        smoke_root.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out_zip, "r") as zf:
            zf.extractall(smoke_root)

        app_dir = smoke_root / top_folder_name
        rt_py = app_dir / "runtime" / "python.exe"
        if not rt_py.is_file():
            raise RuntimeError(f"解压后未找到内置 Python：{rt_py}")

        # Sterile environment: NO system Python on PATH, NO PYTHONHOME/PYTHONPATH/VIRTUAL_ENV
        win_root = os.environ.get("SystemRoot", r"C:\Windows")
        sterile_env = {
            "SystemRoot": win_root,
            "WINDIR": win_root,
            "COMSPEC": os.environ.get("COMSPEC", rf"{win_root}\System32\cmd.exe"),
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            "PATH": rf"{win_root}\System32;{win_root};{win_root}\System32\Wbem",
            "USERPROFILE": os.environ.get("USERPROFILE", ""),
            "LOCALAPPDATA": os.environ.get("LOCALAPPDATA", ""),
            "APPDATA": os.environ.get("APPDATA", ""),
            "TEMP": str(smoke_root),
            "TMP": str(smoke_root),
            "PYTHONUTF8": "1",
            "PYTHONIOENCODING": "utf-8",
        }

        # Check 1: Imports + ffmpeg path + pip + isolated embedded venv helper
        check_code = r"""
import os, sys, pathlib
assert "runtime" in pathlib.Path(sys.executable).parts, f"unexpected exe: {sys.executable}"
import sqlite3, ssl, ctypes
import fastapi, uvicorn, pydantic, multipart, PIL, mss, psutil
import win32api, win32gui, win32process, win32con, win32ui, win32com.client, pywintypes, pythoncom
import pystray, httpx, socksio, imageio_ffmpeg, edge_tts, pip, websockets
ff = pathlib.Path(imageio_ffmpeg.get_ffmpeg_exe()).resolve()
assert ff.is_file(), f"ffmpeg missing: {ff}"
assert "runtime" in ff.parts, f"ffmpeg escaped runtime: {ff}"
import app.server, app.updater, app.rinne_voice_baker, app.rinne_asr, app.lol_live
# Verify embedded TTS venv cloning helper produces an isolated working python+pip
test_venv = pathlib.Path(os.environ["TMP"]) / "isolated_tts_venv_test"
ok_venv = app.rinne_voice_baker._create_isolated_venv_from_embedded(pathlib.Path(sys.executable), test_venv)
assert ok_venv and (test_venv / "Scripts" / "python.exe").is_file(), "embedded venv clone failed"
print("IMPORT_OK", sys.version.split()[0], ff.name)
"""
        r1 = subprocess.run(
            [str(rt_py), "-c", check_code],
            cwd=str(app_dir),
            env=sterile_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=45,
        )
        if r1.returncode != 0 or "IMPORT_OK" not in (r1.stdout or ""):
            raise RuntimeError(f"纯净导入检查失败 (rc={r1.returncode}):\nSTDOUT:\n{r1.stdout}\nSTDERR:\n{r1.stderr}")
        print(f"      [OK] 核心依赖与模块导入通过：{r1.stdout.strip().splitlines()[-1]}")

        # Check 2: Embedded `python -m pip --version` works cleanly (and cloned TTS venv pip works too)
        r_pip = subprocess.run(
            [str(rt_py), "-m", "pip", "--version"],
            cwd=str(app_dir),
            env=sterile_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=20,
        )
        if r_pip.returncode != 0 or "pip " not in (r_pip.stdout or "").lower():
            raise RuntimeError(f"内置 pip 校验失败：{r_pip.stdout} {r_pip.stderr}")
        print(f"      [OK] 内置 pip 可用：{r_pip.stdout.strip()}")

        cloned_py = smoke_root / "isolated_tts_venv_test" / "Scripts" / "python.exe"
        r_vpip = subprocess.run(
            [str(cloned_py), "-m", "pip", "--version"],
            cwd=str(app_dir),
            env=sterile_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=20,
        )
        if r_vpip.returncode != 0 or "isolated_tts_venv_test" not in (r_vpip.stdout or ""):
            raise RuntimeError(f"本地语音隔离环境 pip 校验失败：{r_vpip.stdout} {r_vpip.stderr}")
        print("      [OK] 基于内置运行时克隆本地语音隔离环境 + pip 验证通过")

        # Check 3: Real headless server boot on a free port + HTTP health check
        port = _find_free_port()
        srv = subprocess.Popen(
            [str(rt_py), "main.py", "--headless", "--no-browser", "--port", str(port)],
            cwd=str(app_dir),
            env=sterile_env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            creationflags=CREATE_NO_WINDOW,
        )
        try:
            import httpx

            ready = False
            status_payload: dict[str, Any] = {}
            ver_payload: dict[str, Any] = {}
            deadline = time.time() + 25.0
            with httpx.Client(trust_env=False, timeout=2.0) as client:
                while time.time() < deadline:
                    if srv.poll() is not None:
                        out_b = srv.stdout.read() if srv.stdout else b""
                        raise RuntimeError(
                            f"纯净服务提前退出 (rc={srv.returncode}): {out_b.decode('utf-8', errors='replace')[-600:]}"
                        )
                    try:
                        resp = client.get(f"http://127.0.0.1:{port}/api/status")
                        if resp.status_code == 200:
                            status_payload = resp.json()
                            vr = client.get(f"http://127.0.0.1:{port}/api/system/version")
                            if vr.status_code == 200:
                                ver_payload = vr.json()
                            ready = True
                            break
                    except Exception:
                        pass
                    time.sleep(0.35)
            if not ready:
                raise RuntimeError(f"纯净服务在 25 秒内未响应 /api/status (port={port})")
            cur_info = (ver_payload.get("current") or {}) if isinstance(ver_payload, dict) else {}
            got_ver = str(cur_info.get("version") or "")
            got_mode = str(cur_info.get("install_mode") or "")
            got_running = bool(status_payload.get("running"))
            if got_ver != expected_version or got_mode != "release" or not got_running:
                raise RuntimeError(
                    f"纯净服务健康字段异常：version={got_ver!r} (期望 {expected_version!r}), "
                    f"mode={got_mode!r}, running={got_running!r}"
                )
            print(
                f"      [OK] 真实服务启动验收通过：http://127.0.0.1:{port} "
                f"(version={got_ver}, mode={got_mode}, running={got_running})"
            )
        finally:
            if srv.poll() is None:
                srv.terminate()
                try:
                    srv.wait(timeout=5.0)
                except subprocess.TimeoutExpired:
                    srv.kill()
                    srv.wait(timeout=3.0)
            if srv.stdout is not None:
                try:
                    srv.stdout.close()
                except Exception:
                    pass

        # Check 4: Verify .bat launcher resolves bundled runtime\python.exe directly (zero bootstrap/pip)
        r_bat = subprocess.run(
            ["cmd.exe", "/c", "start_debug.bat", "--help"],
            cwd=str(app_dir),
            env=sterile_env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=25,
        )
        bat_out = (r_bat.stdout or "") + "\n" + (r_bat.stderr or "")
        if "First-Run Setup" in bat_out or "正在安装运行依赖" in bat_out:
            raise RuntimeError(f"启动脚本错误触发了联网初始化：\n{bat_out[-500:]}")
        if "Starting GameChronicle" not in bat_out or "usage: main.py" not in bat_out:
            raise RuntimeError(f"启动脚本未正常通过内置 runtime 拉起 main.py (rc={r_bat.returncode})：\n{bat_out[-500:]}")
        print("      [OK] 启动脚本 (start_debug.bat) 在无系统 Python 环境下零下载直启验收通过")
    finally:
        shutil.rmtree(smoke_root, ignore_errors=True)


def _compare_static_voice_pack(version: str, out_dir: Path, build_voice_pack: bool) -> None:
    """Compare local static Rinne voice pack against latest previous Release voice-pack ZIP (count + CRC32)."""
    static_dir = REPO_ROOT / "data" / "rinne_voice_pack" / "static"
    if not static_dir.is_dir():
        print("[VoicePack] 未检测到本地 data/rinne_voice_pack/static，跳过静态语音包比对。")
        return

    local_files: dict[str, tuple[int, int]] = {}
    for lang in ("zh", "ja"):
        ldir = static_dir / lang
        if not ldir.is_dir():
            continue
        for fp in sorted(ldir.glob("*.ogg")):
            raw = fp.read_bytes()
            crc = zipfile.zlib.crc32(raw) & 0xFFFFFFFF
            local_files[f"static/{lang}/{fp.name}"] = (len(raw), crc)

    if not local_files:
        print("[VoicePack] 本地静态语音目录为空，跳过比对。")
        return

    release_root = REPO_ROOT / "release"
    prev_zips = sorted(release_root.glob("v*/*rinne-voice-pack*.zip")) if release_root.is_dir() else []
    if not prev_zips:
        print(f"[VoicePack] 本地共有 {len(local_files)} 条静态语音，未找到上一版语音压缩包。")
        return

    prev_zip = prev_zips[-1]
    prev_files: dict[str, tuple[int, int]] = {}
    with zipfile.ZipFile(prev_zip, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            norm = info.filename.replace("\\", "/")
            idx = norm.find("static/")
            if idx >= 0 and norm.lower().endswith(".ogg"):
                prev_files[norm[idx:]] = (info.file_size, info.CRC)

    added = sorted(set(local_files) - set(prev_files))
    removed = sorted(set(prev_files) - set(local_files))
    changed = sorted(k for k in (set(local_files) & set(prev_files)) if local_files[k] != prev_files[k])

    if not added and not removed and not changed:
        print(
            f"[VoicePack] 与上一版 {prev_zip.name} 逐文件 CRC32 比对 0 差异（共 {len(local_files)} 条语音），"
            "无需重复上传语音包（发版说明请注明沿用上一含包版本）。"
        )
        return

    print(
        f"[VoicePack] 检测到静态语音包变化（对比 {prev_zip.name}）："
        f"新增 {len(added)} / 修改 {len(changed)} / 删除 {len(removed)} 条！"
    )
    if build_voice_pack:
        vp_zip = out_dir / f"GameChronicle-v{version}-rinne-voice-pack.zip"
        print(f"[VoicePack] 正在生成新版语音包：{vp_zip.name} ...")
        with zipfile.ZipFile(vp_zip, "w", compression=zipfile.ZIP_STORED) as zf:
            for rel in sorted(local_files):
                src = static_dir / rel.removeprefix("static/")
                zf.write(src, f"rinne_voice_pack/{rel}")
        print(f"[VoicePack] 已生成：{vp_zip.name} ({vp_zip.stat().st_size / 1024 / 1024:.2f} MB)")
    else:
        print("[VoicePack] 提示：请加 `--build-voice-pack` 参数同步重新打包语音压缩包随本次 Release 发布。")


def _write_sha256sums(out_dir: Path) -> Path:
    sums_path = out_dir / "SHA256SUMS.txt"
    lines: list[str] = []
    for zf in sorted(out_dir.glob("*.zip")):
        h = hashlib.sha256()
        with zf.open("rb") as fp:
            for chunk in iter(lambda: fp.read(65536), b""):
                h.update(chunk)
        lines.append(f"{h.hexdigest()}  {zf.name}")
    sums_path.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8")
    print(f"[SHA256] 已更新：{sums_path}")
    for ln in lines:
        print(f"         {ln}")
    return sums_path


def main() -> int:
    _configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="Build GameChronicle Windows Release ZIP with bundled portable runtime")
    parser.add_argument("--version", default="", help="Release version (default: app/version.py APP_VERSION)")
    parser.add_argument("--output-dir", default="", help="Output directory (default: release/v<version>)")
    parser.add_argument("--python-version", default=DEFAULT_PYTHON_VERSION, help=f"Embeddable Python version (default: {DEFAULT_PYTHON_VERSION})")
    parser.add_argument("--cache-dir", default="", help="Download & wheel cache directory (default: tmp/release_cache)")
    parser.add_argument("--proxy", default="", help="Optional HTTP proxy (auto-reads data/chronicle.db ai_proxy if unset)")
    parser.add_argument("--build-voice-pack", action="store_true", help="Also build updated voice pack ZIP if CRC32 differs")
    parser.add_argument("--skip-voice-check", action="store_true", help="Skip static voice-pack CRC32 comparison")
    parser.add_argument("--no-smoke-test", action="store_true", help="Skip clean-room extracted ZIP smoke test")
    parser.add_argument("--no-precompile", action="store_true", help="Skip .pyc bytecode precompilation for smaller ZIP")
    args = parser.parse_args()

    version = (args.version or _read_app_version()).lstrip("vV")
    top_folder_name = f"GameChronicle-v{version}"
    out_dir = Path(args.output_dir).resolve() if args.output_dir else (REPO_ROOT / "release" / f"v{version}")
    out_zip = out_dir / f"{top_folder_name}.zip"
    cache_dir = Path(args.cache_dir).resolve() if args.cache_dir else (REPO_ROOT / "tmp" / "release_cache")
    tmp_dir = REPO_ROOT / "tmp" / "release_tmp"
    stage_root = REPO_ROOT / "tmp" / f"release_stage_{secrets.token_hex(3)}"
    stage_app = stage_root / top_folder_name
    proxy = _normalize_proxy(args.proxy) or _detect_saved_proxy()

    print("=" * 64)
    print(f"  GameChronicle Release Builder  |  v{version}  |  Python {args.python_version}")
    print(f"  Output: {out_zip}")
    print(f"  Cache : {cache_dir}")
    print("=" * 64)

    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    try:
        embed_zip = _download_embeddable_python(args.python_version, cache_dir, proxy=proxy)
        stage_app.mkdir(parents=True, exist_ok=True)
        _build_portable_runtime(
            embed_zip=embed_zip,
            py_ver=args.python_version,
            runtime_dir=stage_app / "runtime",
            cache_dir=cache_dir,
            tmp_dir=tmp_dir,
            proxy=proxy,
        )
        _copy_app_files(stage_app)
        precompiled = not bool(args.no_precompile)
        if precompiled:
            _precompile_stage_bytecode(stage_app)
        _audit_stage_privacy_and_cleanliness(stage_app, allow_precompiled_pyc=precompiled)
        _create_release_zip(stage_app, out_zip, top_folder_name)

        if not args.no_smoke_test:
            _run_cleanroom_smoke_test(out_zip, top_folder_name, version, REPO_ROOT / "tmp")
        else:
            print("[6/6] 已跳过纯净冒烟校验（--no-smoke-test）")

        if not args.skip_voice_check:
            _compare_static_voice_pack(version, out_dir, build_voice_pack=bool(args.build_voice_pack))

        _write_sha256sums(out_dir)
        elapsed = time.time() - t0
        print("=" * 64)
        print(f"  ALL DONE in {elapsed:.1f}s -> {out_zip}")
        print("=" * 64)
        return 0
    finally:
        shutil.rmtree(stage_root, ignore_errors=True)
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
