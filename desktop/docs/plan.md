# GameChronicle Tauri v2 Portable Wrapper Implementation Plan

**Goal:** Build a zero-invasion Tauri v2 Windows desktop shell (`GameChronicle.exe`) bundled with a standalone relocatable CPython 3.12 runtime and preinstalled dependencies, plus automated upstream sync and Windows build CI on the `abcdshiwo/GameChronicle` fork.

**Architecture:** All additions live exclusively under `desktop/` and `.github/workflows/` with zero edits to upstream files. Tauri v2 manages the native window, single-instance lock, Windows Job Object lifecycle, and system tray while running unmodified `main.py --headless --no-browser --port <port>` via the bundled `runtime/python/python.exe`. Closing the window destroys the WebView2 instance so gaming uses ~3-6 MB shell RAM and 0 MB GPU VRAM.

**Tech Stack:** Rust + Tauri v2 (`tauri`, `tauri-plugin-single-instance`, `tauri-plugin-opener`, `windows-sys`, `webview2-com`, `reqwest` or lightweight `std::net` HTTP), Windows Edge WebView2, Astral standalone CPython 3.12 (`uv`), PowerShell 5.1/7+, GitHub Actions.

---

## File Map

- Create `desktop/.gitignore` — Ignore `target/`, `dist/`, `stage/`, `runtime/` build artifacts without touching root `.gitignore`
- Create `desktop/Cargo.toml` & `desktop/build.rs` & `desktop/tauri.conf.json` — Tauri v2 crate metadata and window/bundle settings
- Create `desktop/capabilities/default.json` — Minimal Tauri v2 capability permissions
- Create `desktop/icons/icon.ico` & `desktop/icons/icon.png` — App & tray icons generated from upstream `app/gamechronicle.ico` / tray badge
- Create `desktop/splash/index.html` — Instant lightweight dark-themed loading/error splash screen
- Create `desktop/src/runtime.rs` — App root discovery, Python runtime priority resolution, port probing/allocation, URL classification, env sanitization + unit tests
- Create `desktop/src/job_object.rs` — Win32 Job Object (`KILL_ON_JOB_CLOSE`) wrapper for leak-proof child process cleanup
- Create `desktop/src/backend.rs` — Headless FastAPI process supervisor (spawn, health check, restart tolerance, graceful shutdown, local HTTP control client)
- Create `desktop/src/window.rs` — WebView2 window creation/destruction, portable `data/webview2` profile, external link interception to system browser, microphone permission auto-grant
- Create `desktop/src/tray.rs` — Native Windows system tray mirroring upstream `app/tray.py` actions via FastAPI endpoints
- Create `desktop/src/lib.rs` & `desktop/src/main.rs` — Application wiring, single-instance plugin, lifecycle coordination
- Create `desktop/scripts/build-portable.ps1` — Builds Tauri release binary, materializes standalone Python 3.12 + preinstalled `requirements.txt`, assembles `desktop/dist/GameChronicle/`, packages portable ZIP
- Create `desktop/scripts/sync-upstream.ps1` — Local one-command merge from `upstream/main`
- Create `.github/workflows/upstream-sync.yml` — Automated daily + manual upstream sync preserving fork additions
- Create `.github/workflows/build-windows-exe.yml` — Automated Windows portable EXE ZIP build CI

## Execution Tasks

1. **Task 1: Scaffold Tauri v2 crate & icons** — Create `desktop/.gitignore`, `desktop/Cargo.toml`, `desktop/build.rs`, `desktop/tauri.conf.json`, `desktop/capabilities/default.json`, `desktop/splash/index.html`, and high-res RGBA icons in `desktop/icons/`.
2. **Task 2: Implement core Rust modules with TDD** — Implement `runtime.rs` (with unit tests for path discovery, URL external-link routing, port selection, env sanitization), `job_object.rs`, `backend.rs`, `window.rs`, `tray.rs`, `lib.rs`, `main.rs`. Run `cargo test` and `cargo build --release`.
3. **Task 3: Create portable runtime bundler & upstream sync scripts** — Implement `desktop/scripts/build-portable.ps1` (uses `uv python install 3.12` + `uv pip install -r requirements.txt` + pywin32 post-install check + `__pycache__` pruning + ZIP archive) and `desktop/scripts/sync-upstream.ps1`.
4. **Task 4: Add GitHub Actions workflows** — Create `.github/workflows/upstream-sync.yml` and `.github/workflows/build-windows-exe.yml`.
5. **Task 5: Full end-to-end build & live verification** — Run `desktop/scripts/build-portable.ps1`, smoke-test bundled Python (`win_dialogs` dry-run, `fastapi`/`win32`/`mss`/`imageio_ffmpeg` imports), launch `GameChronicle.exe` from the assembled portable directory, verify `/api/status` HTTP 200, verify single-instance & clean process termination (zero orphan `python.exe`), and confirm `git diff` has zero modified upstream files.
6. **Task 6: Commit & push to `abcdshiwo/GameChronicle`** — Clean commits, push to `origin/main`, verify remote state.
