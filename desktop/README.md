# GameChronicle Portable Desktop Shell (Tauri v2)

本目录为 [ZeldaBreath/GameChronicle](https://github.com/ZeldaBreath/GameChronicle) 提供**零侵入** Windows 桌面端封装：

- **零上游文件修改**：不改动任何原仓库文件（`main.py`、`app/*`、`web/*`、`requirements.txt`），持续同步上游永不冲突。
- **开箱即用自带环境**：打包脚本内置独立可移植 CPython 3.12（Astral `python-build-standalone`）与预装全部 `requirements.txt` 依赖（含 `imageio-ffmpeg`），目标 Windows 电脑无需安装 Python。
- **玩游戏时零显存负担**：关闭窗口时销毁 WebView2 实例，仅保留极轻的 Rust 原生托盘与后台追踪引擎（壳子内存 ~3–6 MB、0 MB GPU 显存）；点击托盘图标可瞬间重建窗口。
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
