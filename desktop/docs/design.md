# GameChronicle Tauri v2 Portable Desktop Wrapper Design

## 1. Goal

Wrap [ZeldaBreath/GameChronicle](https://github.com/ZeldaBreath/GameChronicle) into a high-performance Windows desktop executable (`GameChronicle.exe`) with a fully self-contained portable Python runtime so end users can run it out of the box without installing Python or manually setting up dependencies, while maintaining a clean fork (`abcdshiwo/GameChronicle`) that continuously syncs with upstream without merge conflicts.

## 2. Core Principles

1. **Zero Upstream File Modifications**: Never modify any upstream-tracked file (`main.py`, `app/*`, `web/*`, `requirements.txt`, `README.md`, root `.gitignore`). All wrapper code, scripts, docs, and local ignores live under `desktop/` and `.github/workflows/`.
2. **Zero-VRAM Gaming Overhead**: When the user closes the desktop window to the Windows system tray, the WebView2 window is **destroyed** (not merely hidden), dropping shell memory to ~3-6 MB RAM and 0 MB GPU VRAM while gaming. Clicking the tray icon or re-launching `GameChronicle.exe` recreates the window in <0.3s against the running FastAPI backend.
3. **100% Feature Compatibility**: Bundling a full relocatable CPython 3.12 runtime (`python-build-standalone` via `uv`) preserves `pip`, `venv`, `sys.executable -m app.win_dialogs` native file/folder dialogs, in-app GitHub Releases auto-update/rollback (`app/updater.py`), optional local GPU TTS venv (`data/local_tts/venv`), and on-demand local ASR (`sherpa-onnx`).

## 3. Repository & Distribution Layout

### Repository Additions (Zero Upstream Overlap)
- `desktop/` — Tauri v2 Rust workspace (`Cargo.toml`, `tauri.conf.json`, `build.rs`, `src/*`, `splash/index.html`, `icons/`, `.gitignore`)
- `desktop/scripts/build-portable.ps1` — End-to-end reproducible portable bundle builder (Tauri EXE + standalone CPython 3.12 + preinstalled `requirements.txt` + upstream runtime payload + ZIP)
- `desktop/scripts/sync-upstream.ps1` — One-command local upstream sync helper
- `desktop/docs/design.md` & `desktop/docs/plan.md` — Architecture specification and build plan
- `.github/workflows/upstream-sync.yml` — Scheduled + manual GitHub Action merging `ZeldaBreath/GameChronicle:main` into `abcdshiwo/GameChronicle:main`
- `.github/workflows/build-windows-exe.yml` — Windows CI workflow producing the portable EXE ZIP on push / upstream sync / manual dispatch

### Portable Distribution Layout
```text
GameChronicle/
├── GameChronicle.exe        # Tauri v2 native desktop shell (~6-8 MB)
├── runtime/python/          # Relocatable CPython 3.12 + preinstalled requirements.txt
├── main.py                  # Unmodified upstream entry point
├── app/                     # Unmodified upstream backend
├── web/                     # Unmodified upstream frontend
├── requirements.txt         # Unmodified upstream requirements
├── LICENSE / NOTICE.md / README.md
└── data/                    # Created at runtime (chronicle.db, screenshots, covers, exports, webview2)
```

## 4. Tauri v2 Shell Architecture

The Rust crate under `desktop/src/` is split into focused modules with clear boundaries:

1. **`runtime.rs`** — App directory & Python runtime resolution + port selection:
   - Resolves `app_root` (searches executable directory and parent folders for `main.py` so the same binary works in both portable distribution and dev repo).
   - Resolves Python executable in priority order: `<app_root>/runtime/python/python.exe` -> `<app_root>/.venv/Scripts/python.exe` -> `PATH` `python.exe`.
   - Picks port `18765` by default; if already serving GameChronicle (`/api/status` HTTP 200), attaches cleanly; if occupied by another process, binds an ephemeral local port on `127.0.0.1` and passes both `--port <p>` and `GC_PORT=<p>`.
2. **`job_object.rs`** — Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`):
   - Creates an unnamed Win32 Job Object and assigns the spawned Python process to it.
   - Guarantees zero orphaned `python.exe` or child processes even on crash or Task Manager termination.
3. **`backend.rs`** — Python backend process supervisor:
   - Spawns `python.exe main.py --headless --no-browser --port <port>` with `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`, sanitized environment (`PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`, `GC_PORT=<port>`, clears `PYTHONHOME`/`PYTHONPATH`/`VIRTUAL_ENV`), stdout/stderr appended to `data/gamechronicle.log`.
   - Polls `GET http://127.0.0.1:<port>/api/status` until healthy.
   - Handles graceful shutdown (`GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT)` with 3s wait for Uvicorn lifespan + SQLite WAL checkpoint, followed by Job Object termination).
   - Tolerates in-app self-restart triggered by `app/updater.py` (`_restart_headless` exits original PID and spawns replacement inheriting the Job Object): waits up to 25s for `/api/status` recovery before declaring failure.
4. **`window.rs`** — WebView2 window management & Zero-VRAM lifecycle:
   - Loads built-in instant splash page (`desktop/splash/index.html`) until backend is healthy, then navigates directly to `http://127.0.0.1:<port>/` (naturally satisfies `_local_csrf_guard`, Secure Context `getUserMedia`, `importmap`, WebGL2/Three.js).
   - Stores WebView2 user data in `<app_root>/data/webview2` for full portability.
   - Intercepts external navigation / `window.open` / `target="_blank"` outside `127.0.0.1:<port>` and launches them in the system default browser (Steam/PSN/Xbox/Nintendo OAuth, GitHub Releases, AI API keys).
   - Auto-grants WebView2 microphone permission for `http://127.0.0.1:<port>` so Rinne voice chat works out of the box.
   - Lets Tauri natively destroy the WebView window on close while `RunEvent::ExitRequested` keeps the tray + Python tracker alive (`0` WebView2 processes, `0 MB VRAM` during gaming).
5. **`tray.rs`** — Native Windows system tray:
   - Mirrors GameChronicle's tray menu: 打开 GameChronicle 面板, 立即抓拍高光, 暂停/恢复自动追踪, 打开数据与导出目录, 检查软件更新 (`/#settings-update`), 重启后台服务, 退出 GameChronicle.
   - Calls local FastAPI endpoints (`POST /api/tracker/capture`, `POST /api/tracker/toggle`, `POST /api/system/restart`, `GET /api/status`) on background threads so the tray UI never blocks.
6. **`main.rs` / `lib.rs`** — Wiring, single-instance activation (`tauri-plugin-single-instance`), tray setup, and clean exit coordination.

## 5. Error Handling & Testing

- **Startup failures**: Missing Python runtime, backend startup timeout, or crash renders an actionable error directly inside the splash window with log path (`data/gamechronicle.log`) and retry/open-log actions.
- **Automated unit tests**: Rust `cargo test` covering runtime path discovery, port classification, URL external-link routing rules, and environment sanitization.
- **End-to-end verification**: Build real portable bundle -> launch `GameChronicle.exe` -> verify backend `/api/status` responds 200, `win_dialogs` dry-run works with bundled Python, WebView window renders, clean shutdown leaves zero stray `python.exe` / `GameChronicle.exe` processes, and `git status` confirms 0 modified upstream files.
