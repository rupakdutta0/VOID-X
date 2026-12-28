# VOID-X v3.3 (Option B Lightweight) — Windows --onedir Packaging Script
# Generates: dist\VOID-X\VOID-X.exe (+ _internal\, orb.qml, assets\, Playwright Chromium, config.json)
# Excludes heavy faster-whisper weights and NVIDIA CUDA DLLs.

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Write-Host "==> [1/6] Setting up Python virtual environment..." -ForegroundColor Cyan
if (-not (Test-Path "venv")) {
    python -m venv venv
}
& "venv\Scripts\Activate.ps1"

Write-Host "==> [2/6] Upgrading pip and installing lightweight dependencies..." -ForegroundColor Cyan
python -m pip install --upgrade pip
python -m pip install -r requirements.txt

Write-Host "==> [3/6] Installing isolated Playwright Chromium binary..." -ForegroundColor Cyan
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $ProjectRoot "build\ms-playwright"
python -m playwright install chromium

Write-Host "==> [4/6] Running automated pytest suite..." -ForegroundColor Cyan
python -m pytest -q
if ($LASTEXITCODE -ne 0) {
    throw "Automated tests failed — aborting EXE packaging."
}

Write-Host "==> [5/6] Packaging VOID-X.exe via PyInstaller (--noconsole --onedir)..." -ForegroundColor Cyan
if (Test-Path "dist\VOID-X") { Remove-Item -Recurse -Force "dist\VOID-X" }
if (Test-Path "build\VOID-X") { Remove-Item -Recurse -Force "build\VOID-X" }

pyinstaller `
    --noconfirm `
    --clean `
    --noconsole `
    --onedir `
    --name VOID-X `
    --icon "assets\voidx_icon.ico" `
    --add-data "orb.qml;." `
    --add-data "assets;assets" `
    --add-data "config.example.json;." `
    --hidden-import "PySide6.QtQuick" `
    --hidden-import "PySide6.QtQuickWidgets" `
    --hidden-import "PySide6.QtQml" `
    --hidden-import "PySide6.QtNetwork" `
    --hidden-import "keyring.backends.Windows" `
    --collect-data "playwright" `
    --exclude-module "torch" `
    --exclude-module "cuda" `
    --exclude-module "faster_whisper" `
    --exclude-module "ctranslate2" `
    main.py

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller failed with exit code $LASTEXITCODE"
}

Write-Host "==> [6/6] Bundling config.json & Playwright Chromium into dist\VOID-X\..." -ForegroundColor Cyan
Copy-Item "config.example.json" "dist\VOID-X\config.json" -Force
if (Test-Path "build\ms-playwright") {
    $TargetBrowsers = "dist\VOID-X\ms-playwright"
    Copy-Item "build\ms-playwright" $TargetBrowsers -Recurse -Force
}

Write-Host "==> Smoke-testing VOID-X.exe --self-test..." -ForegroundColor Cyan
$SelfTestLog = Join-Path $env:TEMP "voidx_selftest.txt"
if (Test-Path $SelfTestLog) { Remove-Item -Force $SelfTestLog }
$Proc = Start-Process -FilePath "dist\VOID-X\VOID-X.exe" -ArgumentList "--self-test" -Wait -PassThru -NoNewWindow
if ($Proc.ExitCode -ne 0) {
    throw "VOID-X.exe --self-test failed with exit code $($Proc.ExitCode)"
}
if (Test-Path $SelfTestLog) {
    Get-Content $SelfTestLog
}

$FolderSizeMB = [math]::Round(((Get-ChildItem "dist\VOID-X" -Recurse | Measure-Object -Property Length -Sum).Sum / 1MB), 1)
Write-Host ""
Write-Host "BUILD COMPLETE: dist\VOID-X\VOID-X.exe ($FolderSizeMB MB total)" -ForegroundColor Green
Write-Host "Keep the entire dist\VOID-X\ folder together when distributing." -ForegroundColor Yellow
