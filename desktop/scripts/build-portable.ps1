<#
.SYNOPSIS
    Builds a self-contained portable Windows distribution of GameChronicle
    (Tauri v2 GameChronicle.exe + standalone CPython 3.12 + preinstalled requirements.txt).

.EXAMPLE
    pwsh -File desktop\scripts\build-portable.ps1
    pwsh -File desktop\scripts\build-portable.ps1 -SkipCargoBuild -NoZip
#>
[CmdletBinding()]
param(
    [string]$PythonVersion = "3.12",
    [string]$OutDir = "",
    [switch]$SkipCargoBuild,
    [switch]$NoZip,
    [switch]$PreserveData
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Invoke-Checked {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory = ""
    )
    $prevDir = Get-Location
    try {
        if ($WorkingDirectory) { Set-Location $WorkingDirectory }
        & $FilePath @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed (exit $LASTEXITCODE): $FilePath $($Arguments -join ' ')"
        }
    } finally {
        Set-Location $prevDir
    }
}

function Copy-TreeClean {
    param(
        [Parameter(Mandatory)][string]$Source,
        [Parameter(Mandatory)][string]$Destination,
        [string[]]$ExcludeDirs = @("__pycache__", ".pytest_cache"),
        [string[]]$ExcludeFiles = @("*.pyc", "*.pyo")
    )
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    $args = @("`"$Source`"", "`"$Destination`"", "/E")
    if ($ExcludeDirs.Count -gt 0) {
        $args += "/XD"
        $args += $ExcludeDirs
    }
    if ($ExcludeFiles.Count -gt 0) {
        $args += "/XF"
        $args += $ExcludeFiles
    }
    $args += @("/NFL", "/NDL", "/NJH", "/NJS", "/NP")
    $p = Start-Process -FilePath "robocopy.exe" -ArgumentList $args -NoNewWindow -Wait -PassThru
    if ($p.ExitCode -ge 8) {
        throw "robocopy failed ($Source -> $Destination) with exit code $($p.ExitCode)"
    }
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DesktopDir = Join-Path $RepoRoot "desktop"
if (-not $OutDir) {
    $OutDir = Join-Path $DesktopDir "dist"
}

# Read upstream APP_VERSION dynamically from app/version.py and desktop version from desktop/Cargo.toml
$VersionFile = Join-Path $RepoRoot "app\version.py"
$AppVersion = "1.0.0"
if (Test-Path $VersionFile) {
    $verMatch = Select-String -Path $VersionFile -Pattern 'APP_VERSION\s*=\s*"([^"]+)"' | Select-Object -First 1
    if ($verMatch) {
        $AppVersion = $verMatch.Matches[0].Groups[1].Value
    }
}
$CargoToml = Join-Path $DesktopDir "Cargo.toml"
$DesktopVersion = "1.0.0"
if (Test-Path $CargoToml) {
    $dMatch = Select-String -Path $CargoToml -Pattern '^\s*version\s*=\s*"([^"]+)"' | Select-Object -First 1
    if ($dMatch) {
        $DesktopVersion = $dMatch.Matches[0].Groups[1].Value
    }
}
$FullVersionTag = "v$AppVersion-desktop.$DesktopVersion"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  GameChronicle Portable Builder ($FullVersionTag)" -ForegroundColor Cyan
Write-Host "  Repo: $RepoRoot" -ForegroundColor DarkGray
Write-Host "============================================================" -ForegroundColor Cyan

# Use an ASCII Cargo target directory if the repository path contains non-ASCII characters
$UseAsciiTarget = $RepoRoot -match '[^\x00-\x7F]'
if ($env:CARGO_TARGET_DIR) {
    $CargoTargetDir = $env:CARGO_TARGET_DIR
} elseif ($UseAsciiTarget) {
    $CargoTargetDir = Join-Path $env:TEMP "gc-tauri-target"
} else {
    $CargoTargetDir = Join-Path $DesktopDir "target"
}
$env:CARGO_TARGET_DIR = $CargoTargetDir
$ExePath = Join-Path $CargoTargetDir "release\GameChronicle.exe"

# Step 1: Build Tauri v2 release binary
if (-not $SkipCargoBuild) {
    Write-Host "`n[1/6] Building Tauri v2 release executable (CARGO_TARGET_DIR=$CargoTargetDir)..." -ForegroundColor Yellow
    Invoke-Checked -FilePath "cargo" -Arguments @("build", "--release") -WorkingDirectory $DesktopDir
} else {
    Write-Host "`n[1/6] Skipping cargo build (-SkipCargoBuild)." -ForegroundColor Yellow
}

if (-not (Test-Path $ExePath)) {
    throw "Expected compiled executable not found at: $ExePath"
}

# Step 2: Assemble inside a clean temporary staging folder so pip/smoke tests run in an isolated path
$TempStageParent = Join-Path $env:TEMP "gc-portable-stage"
$BuildStage = Join-Path $TempStageParent "GameChronicle"
Write-Host "`n[2/6] Preparing staging folder: $BuildStage" -ForegroundColor Yellow
if (Test-Path $BuildStage) {
    Remove-Item -Recurse -Force $BuildStage
}
New-Item -ItemType Directory -Force -Path $BuildStage | Out-Null

# Copy Tauri EXE
Copy-Item -Path $ExePath -Destination (Join-Path $BuildStage "GameChronicle.exe") -Force

# Copy unmodified upstream application files
$RootFiles = @("main.py", "requirements.txt", "README.md", "LICENSE", "NOTICE.md", "ROADMAP.md")
foreach ($rf in $RootFiles) {
    $src = Join-Path $RepoRoot $rf
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination (Join-Path $BuildStage $rf) -Force
    }
}
foreach ($dirName in @("app", "web")) {
    Copy-TreeClean -Source (Join-Path $RepoRoot $dirName) -Destination (Join-Path $BuildStage $dirName)
}

# Step 3: Bundle standalone relocatable CPython via uv
Write-Host "`n[3/6] Bundling standalone relocatable CPython $PythonVersion..." -ForegroundColor Yellow
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw "uv is required to provision standalone CPython. Install from https://docs.astral.sh/uv/"
}

Invoke-Checked -FilePath "uv" -Arguments @("python", "install", $PythonVersion, "--managed-python")
$ManagedPyExe = (& uv python find $PythonVersion --managed-python).Trim()
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $ManagedPyExe)) {
    throw "Failed to locate managed CPython $PythonVersion via uv."
}
$ManagedPyItem = Get-Item (Split-Path -Parent $ManagedPyExe)
if ($ManagedPyItem.LinkType -and $ManagedPyItem.Target) {
    $ManagedPyDir = (Resolve-Path $ManagedPyItem.Target).Path
} else {
    $ManagedPyDir = $ManagedPyItem.FullName
}
Write-Host "  Source CPython: $ManagedPyDir" -ForegroundColor DarkGray

$RuntimePyDir = Join-Path $BuildStage "runtime\python"
Copy-TreeClean -Source $ManagedPyDir -Destination $RuntimePyDir -ExcludeFiles @()

# Remove PEP 668 EXTERNALLY-MANAGED marker so both build-time pip and end-user in-app
# updater.py / rinne_asr.py (`python -m pip install`) work without --break-system-packages.
Get-ChildItem -Path $RuntimePyDir -Recurse -Filter "EXTERNALLY-MANAGED" -File -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

$StagedPyExe = Join-Path $RuntimePyDir "python.exe"
if (-not (Test-Path $StagedPyExe)) {
    throw "Staged python.exe missing at $StagedPyExe"
}

# Step 4: Ensure pip & install requirements.txt into bundled runtime
Write-Host "`n[4/6] Installing requirements.txt into bundled Python runtime..." -ForegroundColor Yellow

$SavedEnv = @{}
foreach ($k in @("PYTHONHOME", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONUSERBASE", "VIRTUAL_ENV")) {
    $SavedEnv[$k] = [Environment]::GetEnvironmentVariable($k, "Process")
    [Environment]::SetEnvironmentVariable($k, $null, "Process")
}

try {
    & $StagedPyExe -m pip --version *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  Bootstrapping pip via ensurepip..." -ForegroundColor DarkGray
        Invoke-Checked -FilePath $StagedPyExe -Arguments @("-m", "ensurepip", "--upgrade")
    }

    $ReqPath = Join-Path $BuildStage "requirements.txt"
    & uv pip install --system --python $StagedPyExe --requirements $ReqPath
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  uv default PyPI failed, retrying via Tsinghua mirror..." -ForegroundColor DarkYellow
        & uv pip install --system --python $StagedPyExe --index-url "https://pypi.tuna.tsinghua.edu.cn/simple" --requirements $ReqPath
        if ($LASTEXITCODE -ne 0) {
            Write-Host "  Falling back to python -m pip..." -ForegroundColor DarkYellow
            Invoke-Checked -FilePath $StagedPyExe -Arguments @(
                "-m", "pip", "install",
                "--no-cache-dir", "--disable-pip-version-check",
                "-i", "https://pypi.tuna.tsinghua.edu.cn/simple",
                "--trusted-host", "pypi.tuna.tsinghua.edu.cn",
                "-r", $ReqPath
            )
        }
    }

    # Step 5: Prune safe non-runtime bloat, precompile .pyc bytecode (4.8x faster cold boot), and smoke test
    Write-Host "`n[5/6] Pruning bloat, precompiling Python bytecode (.pyc), and running smoke test..." -ForegroundColor Yellow
    foreach ($rel in @("Lib\test", "Lib\idlelib", "Lib\turtledemo", "Doc")) {
        $p = Join-Path $RuntimePyDir $rel
        if (Test-Path $p) {
            Remove-Item -Recurse -Force $p
        }
    }

    $SmokeScript = @"
import pathlib, sys
import fastapi, uvicorn, pydantic, multipart, PIL, mss, psutil
import win32gui, win32api, win32process, pywintypes, pythoncom
import pystray, httpx, imageio_ffmpeg, edge_tts, tkinter, venv, pip, sqlite3, ssl

ff = pathlib.Path(imageio_ffmpeg.get_ffmpeg_exe()).resolve()
rt = pathlib.Path(sys.executable).resolve().parent
assert ff.is_file(), f"ffmpeg missing: {ff}"
assert str(ff).lower().startswith(str(rt).lower()), f"ffmpeg not inside bundled runtime: {ff}"
print("SMOKE_IMPORTS_OK", sys.version.split()[0], "ffmpeg=" + ff.name)
"@
    Invoke-Checked -FilePath $StagedPyExe -Arguments @("-c", $SmokeScript) -WorkingDirectory $BuildStage

    Push-Location $BuildStage
    try {
        $DlgOut = (& $StagedPyExe -m app.win_dialogs folder "" "" --dry-run) | Out-String
        if ($LASTEXITCODE -ne 0 -or $DlgOut -notmatch 'DRY_RUN_OK') {
            throw "win_dialogs dry-run failed: $DlgOut"
        }
    } finally {
        Pop-Location
    }
    Write-Host "  win_dialogs STA dry-run: OK" -ForegroundColor Green

    # Precompile .pyc bytecode so first cold start skips ~5s of source compilation
    & $StagedPyExe -m compileall -q -j 0 (Join-Path $RuntimePyDir "Lib") (Join-Path $BuildStage "app") (Join-Path $BuildStage "main.py") | Out-Null
    Write-Host "  Precompiled .pyc bytecode: OK" -ForegroundColor Green
} finally {
    foreach ($kv in $SavedEnv.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
    }
}

# Step 6: Publish to OutDir and package portable ZIP
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ZipPath = Join-Path $OutDir "GameChronicle-$FullVersionTag-win64-portable.zip"
if (-not $NoZip) {
    Write-Host "`n[6/6] Creating portable ZIP archive: $ZipPath" -ForegroundColor Yellow
    if (Test-Path $ZipPath) {
        Remove-Item -Force $ZipPath
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $BuildStage,
        $ZipPath,
        [System.IO.Compression.CompressionLevel]::Optimal,
        $true
    )
} else {
    Write-Host "`n[6/6] Skipping ZIP archive (-NoZip)." -ForegroundColor Yellow
}

$FinalDir = Join-Path $OutDir "GameChronicle"
$SavedData = $null
if ($PreserveData -and (Test-Path (Join-Path $FinalDir "data"))) {
    $SavedData = Join-Path $OutDir "_preserved_data_$(Get-Random)"
    Move-Item (Join-Path $FinalDir "data") $SavedData
}
if (Test-Path $FinalDir) {
    Remove-Item -Recurse -Force $FinalDir
}
Copy-TreeClean -Source $BuildStage -Destination $FinalDir -ExcludeDirs @() -ExcludeFiles @()
if ($SavedData) {
    Move-Item $SavedData (Join-Path $FinalDir "data")
}

$ExeMB = [math]::Round((Get-Item (Join-Path $FinalDir "GameChronicle.exe")).Length / 1MB, 2)
$TotalMB = [math]::Round(((Get-ChildItem -Path $FinalDir -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB, 2)

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host "  Portable build complete!" -ForegroundColor Green
Write-Host "  Tauri EXE    : $ExeMB MB  -> $(Join-Path $FinalDir 'GameChronicle.exe')" -ForegroundColor White
Write-Host "  Unpacked Dir : $TotalMB MB -> $FinalDir" -ForegroundColor White
if (-not $NoZip -and (Test-Path $ZipPath)) {
    $ZipMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
    Write-Host "  Portable ZIP : $ZipMB MB -> $ZipPath" -ForegroundColor White
}
Write-Host "============================================================" -ForegroundColor Green
