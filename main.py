"""GameChronicle entry point — local FastAPI server + auto game tracker + Windows system tray."""
from __future__ import annotations

import argparse
import io
import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Fix pythonw.exe (windowless mode) where sys.stdout / sys.stderr are None,
# which otherwise crashes uvicorn's logging formatter (`sys.stdout.isatty()`),
# and enforce UTF-8 stdio on Windows GBK consoles so CJK/kana/symbols never crash.
_LOG_DIR = Path(__file__).resolve().parent / "data"
_LOG_DIR.mkdir(parents=True, exist_ok=True)
_LOG_PATH = _LOG_DIR / "gamechronicle.log"
try:
    if _LOG_PATH.is_file() and _LOG_PATH.stat().st_size > 5 * 1024 * 1024:
        _rot = _LOG_DIR / "gamechronicle.log.1"
        try:
            os.replace(_LOG_PATH, _rot)
        except OSError:
            pass
except OSError:
    pass
if sys.stdout is None or sys.stderr is None:
    _log_fp = open(_LOG_PATH, "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = _log_fp
    if sys.stderr is None:
        sys.stderr = _log_fp
for _stream in (sys.stdout, sys.stderr):
    if _stream is not None and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

import uvicorn

from app import db
from app.config import HOST, PORT
from app.server import app, tracker


def _is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        return s.connect_ex((host, port)) == 0


def _wait_and_open_browser(url: str, port: int) -> None:
    for _ in range(40):
        if _is_port_in_use(HOST, port):
            webbrowser.open(url)
            return
        time.sleep(0.25)


def _spawn_restarted_self(port: int, headless: bool) -> None:
    """Spawn a completely detached replacement GameChronicle process with valid log handles."""
    exe = Path(sys.executable)
    if not headless and exe.name.lower() == "python.exe":
        pyw = exe.with_name("pythonw.exe")
        if pyw.is_file():
            exe = pyw
    cmd = [
        str(exe),
        str(Path(__file__).resolve()),
        "--port",
        str(port),
        "--no-browser",
        "--wait-port",
        "25",
    ]
    if headless:
        cmd.append("--headless")
    # Avoid combining mutually-exclusive DETACHED_PROCESS and CREATE_NO_WINDOW on Windows
    if exe.name.lower() == "pythonw.exe":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    with open(_LOG_PATH, "ab") as log_fp:
        subprocess.Popen(
            cmd,
            cwd=str(Path(__file__).resolve().parent),
            stdin=subprocess.DEVNULL,
            stdout=log_fp,
            stderr=subprocess.STDOUT,
            env=env,
            creationflags=flags,
            close_fds=True,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="GameChronicle — Windows Game Chronicle & AI Reviewer")
    parser.add_argument("--port", type=int, default=PORT, help=f"Local HTTP port (default {PORT})")
    parser.add_argument("--headless", action="store_true", help="Run without Windows system tray icon")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open browser on start")
    parser.add_argument("--wait-port", type=float, default=0.0, help="Wait up to N seconds for port release on restart")
    args = parser.parse_args()
    os.environ["GC_PORT"] = str(args.port)
    os.environ["GC_HEADLESS"] = "1" if args.headless else "0"

    url = f"http://{HOST}:{args.port}"
    if args.wait_port > 0:
        deadline = time.time() + float(args.wait_port)
        while time.time() < deadline and _is_port_in_use(HOST, args.port):
            time.sleep(0.2)
    if _is_port_in_use(HOST, args.port):
        print(f"GameChronicle is already running at {url}")
        if not args.no_browser:
            webbrowser.open(url)
        return

    db.init_db()
    tracker.start()
    try:
        from app import rinne_voice_baker
        rinne_voice_baker.baker.attach_game_running_check(tracker.is_game_running)
        rinne_voice_baker.baker.start_idle_daemon()
    except Exception:
        pass

    config = uvicorn.Config(
        app=app,
        host=HOST,
        port=args.port,
        log_level="warning",
        access_log=False,
        use_colors=False,
    )
    server = uvicorn.Server(config)

    if not args.no_browser:
        threading.Thread(target=_wait_and_open_browser, args=(url, args.port), daemon=True).start()

    if args.headless:
        def _restart_headless() -> None:
            server.should_exit = True
            tracker.stop()
            try:
                from app import rinne_voice_baker
                rinne_voice_baker.baker.stop()
            except Exception:
                pass
            try:
                db.close_connection()
            except Exception:
                pass
            try:
                _spawn_restarted_self(args.port, headless=True)
            finally:
                time.sleep(0.15)
                os._exit(0)

        def _shutdown_headless_only() -> None:
            server.should_exit = True
            tracker.stop()
            try:
                from app import rinne_voice_baker
                rinne_voice_baker.baker.stop()
            except Exception:
                pass
            try:
                db.close_connection()
            except Exception:
                pass
            time.sleep(0.15)
            os._exit(0)

        from app import updater
        updater.register_restart_handler(_restart_headless)
        updater.register_shutdown_handler(_shutdown_headless_only)
        print(f"GameChronicle running at {url} (Press Ctrl+C to stop)")
        try:
            server.run()
        finally:
            tracker.stop()
            try:
                from app import rinne_voice_baker
                rinne_voice_baker.baker.stop()
            except Exception:
                pass
            try:
                db.close_connection()
            except Exception:
                pass
    else:
        srv_thread = threading.Thread(target=server.run, name="UvicornServer", daemon=True)
        srv_thread.start()

        restarting = threading.Event()
        shutdown_done = threading.Event()
        tray_stop_ref: list[object] = []

        def _shutdown() -> None:
            if shutdown_done.is_set():
                return
            shutdown_done.set()
            # Signal uvicorn exit & cancel background tasks FIRST so port releases immediately
            server.should_exit = True
            try:
                from app.task_manager import task_manager
                task_manager.shutdown()
            except Exception:
                pass
            tracker.stop()
            try:
                from app import rinne_voice_baker
                rinne_voice_baker.baker.stop()
            except Exception:
                pass

        def _request_restart() -> None:
            # Set restart flag FIRST, then stop tray so the MAIN thread spawns the replacement
            # cleanly AFTER port shutdown — zero race condition with os._exit!
            if restarting.is_set():
                return
            restarting.set()
            # Wait briefly in case restart was triggered right as the tray was still registering
            for _ in range(20):
                if tray_stop_ref:
                    break
                time.sleep(0.05)
            if tray_stop_ref:
                try:
                    tray_stop_ref[0]()  # type: ignore[operator]
                except Exception:
                    pass

        def _request_shutdown_only() -> None:
            # Stop tray cleanly WITHOUT setting `restarting`, so the elevated replacement can claim the port
            if restarting.is_set():
                return
            for _ in range(20):
                if tray_stop_ref:
                    break
                time.sleep(0.05)
            if tray_stop_ref:
                try:
                    tray_stop_ref[0]()  # type: ignore[operator]
                except Exception:
                    pass

        from app import updater
        from app.tray import run_tray

        updater.register_restart_handler(_request_restart)
        updater.register_shutdown_handler(_request_shutdown_only)
        try:
            run_tray(port=args.port, on_exit=_shutdown, on_restart=_request_restart, stop_ref=tray_stop_ref)
        finally:
            # Hard-exit safety watchdog so no stuck HTTP keep-alive or worker thread can EVER leave a zombie tray process
            _wd = threading.Timer(5.0, lambda: os._exit(0))
            _wd.daemon = True
            _wd.start()
            _shutdown()
            try:
                srv_thread.join(timeout=1.8)
                if srv_thread.is_alive():
                    server.force_exit = True
                    srv_thread.join(timeout=1.2)
            except Exception:
                pass
            try:
                db.close_connection()
            except Exception:
                pass
            try:
                if sys.stdout:
                    sys.stdout.flush()
                if sys.stderr:
                    sys.stderr.flush()
            except Exception:
                pass
            if restarting.is_set():
                try:
                    _spawn_restarted_self(args.port, headless=False)
                except Exception as exc:
                    print(f"Restart failed: {exc}")
                time.sleep(0.15)
            # Always terminate cleanly via os._exit(0) after DB/tracker/server cleanup so non-daemon
            # ThreadPoolExecutor / httpx threads never hang process teardown on Exit!
            os._exit(0)


if __name__ == "__main__":
    main()
