# GameChronicle Portable Desktop Shell (Tauri v2)

本目录为 [ZeldaBreath/GameChronicle](https://github.com/ZeldaBreath/GameChronicle) 提供**零侵入** Windows 桌面端封装：

- **零上游文件修改**：不改动任何原仓库文件（`main.py`、`app/*`、`web/*`、`requirements.txt`），持续同步上游永不冲突。
- **开箱即用自带环境 + `.pyc` 预编译**：打包脚本内置独立可移植 CPython 3.12（Astral `python-build-standalone`）与预装全部 `requirements.txt` 依赖（含 `imageio-ffmpeg`），并预编译 `.pyc` 字节码，冷启动提速近 5 倍，目标 Windows 电脑无需安装 Python。
- **Rust 原生热路径加速（`proxy.rs` / `win_dialogs.rs` / `win_capture.rs` / `boot_cache.rs`）**：
  - 静态资源 `/`、`/static/*` 与 `/media/*` 由 Rust 多线程直出并开启 `ETag` / `immutable` 缓存（解锁 WebView2 V8 字节码缓存）；
  - 首屏快照缓存（`data/desktop_boot_cache/`）：冷启动 <1ms 立即返回总览与游戏库快照，后台 Python 就绪后自动静默刷新；
  - 原生 Win11 COM 文件/文件夹选择框（拦截 `/api/sources/browse`、`/api/videos/browse`、`/api/lol/pick-rofl`、`/api/system/browse-exe`），<10ms 瞬弹，无需拉起子 `python.exe`；
  - 原生 Win32 窗口枚举与反作弊安全预览（`/api/windows`、`/api/windows/{hwnd}/preview`），毫秒级出图、不占 Python GIL。
- **零画质损失 GPU 优化**：解耦全屏粒子画布与 `backdrop-filter` 毛玻璃层叠（消除 4K 144Hz 每秒上千次模糊读回），粒子精准 30 FPS 且失焦自动停帧，100% 保留原有画面效果同时大幅压低 GPU 占用。
- **可选关闭行为与双托盘模式**：关闭窗口可选择「缩小到托盘」或「直接退出」（支持记住选择，配置存 `data/desktop_settings.json`），托盘右键菜单可随时切换「零显存模式（关窗销毁 WebView2）」或「极速瞬开模式（隐藏窗口 + 0% GPU，<30ms 瞬开）」。
- **进程安全与全功能兼容**：Windows Job Object（防僵尸 `python.exe`）、单实例锁、外链交由系统浏览器打开（Steam/PSN/Xbox/Nintendo OAuth 畅通）、自动放行本机麦克风权限（凛音语音对聊）、完整保留原版应用内一键更新与原生文件选择框。

## 本地一键打包绿色便携版

前置条件：Rust (`stable`)、`uv`、Windows 10/11（自带 Edge WebView2）。

```powershell
pwsh -File desktop/scripts/build-portable.ps1
```

产物位于 `desktop/dist/`：
- `desktop/dist/GameChronicle/GameChronicle.exe`（可直接双击运行的绿色便携文件夹）
- `desktop/dist/GameChronicle-v<version>-win64-portable.zip`（可直接分发的压缩包）

## 同步上游更新

自动：`.github/workflows/upstream-sync.yml` 每日定时同步 `ZeldaBreath/GameChronicle:main` 并在有新提交时自动触发 Windows EXE 构建。

手动本地同步：
```powershell
pwsh -File desktop/scripts/sync-upstream.ps1 -Push
```
