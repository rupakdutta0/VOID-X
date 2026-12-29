# VOID-X v4.0.1 (OpenSky-Hybrid Edition) — Windows --onedir Packaging Script
# Generates: dist\VOID-X\VOID-X.exe (+ _internal\, orb.qml, overlay.qml, assets\, Playwright Chromium, config.json)
# Excludes heavy faster-whisper weights, NVIDIA CUDA DLLs, unused Qt modules, and duplicate headless_shell.
# Bundles sounddevice PortAudio DLLs + certifi CA bundle for reliable Windows STT & HTTPS APIs.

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

# Remove duplicate chromium_headless_shell (saves ~250-300 MB; browser_engine uses full Chromium --headless=new)
Get-ChildItem "build\ms-playwright" -Directory -Filter "chromium_headless_shell*" -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host "    Removing duplicate binary folder: $($_.Name)" -ForegroundColor DarkYellow
    Remove-Item -Recurse -Force $_.FullName
}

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
    --add-data "overlay.qml;." `
    --add-data "assets;assets" `
    --add-data "config.example.json;." `
    --hidden-import "PySide6.QtQuick" `
    --hidden-import "PySide6.QtQuickWidgets" `
    --hidden-import "PySide6.QtQml" `
    --hidden-import "PySide6.QtNetwork" `
    --hidden-import "keyring.backends.Windows" `
    --hidden-import "uiautomation" `
    --hidden-import "comtypes" `
    --hidden-import "scipy.io.wavfile" `
    --collect-all "sounddevice" `
    --collect-data "certifi" `
    --collect-data "playwright" `
    --exclude-module "torch" `
    --exclude-module "cuda" `
    --exclude-module "faster_whisper" `
    --exclude-module "ctranslate2" `
    --exclude-module "PySide6.QtWebEngineCore" `
    --exclude-module "PySide6.QtWebEngineWidgets" `
    --exclude-module "PySide6.QtWebEngineQuick" `
    --exclude-module "PySide6.QtPdf" `
    --exclude-module "PySide6.QtPdfWidgets" `
    --exclude-module "PySide6.Qt3DCore" `
    --exclude-module "PySide6.Qt3DRender" `
    --exclude-module "PySide6.Qt3DInput" `
    --exclude-module "PySide6.Qt3DExtras" `
    --exclude-module "PySide6.QtCharts" `
    --exclude-module "PySide6.QtDataVisualization" `
    --exclude-module "PySide6.QtDesigner" `
    --exclude-module "PySide6.QtMultimedia" `
    --exclude-module "PySide6.QtMultimediaWidgets" `
    --exclude-module "PySide6.QtSql" `
    --exclude-module "PySide6.QtTest" `
    --exclude-module "PySide6.QtBluetooth" `
    --exclude-module "PySide6.QtNfc" `
    --exclude-module "PySide6.QtLocation" `
    --exclude-module "PySide6.QtPositioning" `
    --exclude-module "PySide6.QtSensors" `
    --exclude-module "PySide6.QtSerialPort" `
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

$FolderBytes = (Get-ChildItem "dist\VOID-X" -Recurse -File | Measure-Object -Property Length -Sum).Sum
$FolderSizeMB = [math]::Round(($FolderBytes / 1MB), 1)
$InternalBytes = (Get-ChildItem "dist\VOID-X\_internal" -Recurse -File | Measure-Object -Property Length -Sum).Sum
$PlaywrightBytes = if (Test-Path "dist\VOID-X\ms-playwright") {
    (Get-ChildItem "dist\VOID-X\ms-playwright" -Recurse -File | Measure-Object -Property Length -Sum).Sum
} else { 0 }

Write-Host ""
Write-Host ("BUILD COMPLETE: dist\VOID-X\VOID-X.exe ({0:N1} MB unzipped total)" -f $FolderSizeMB) -ForegroundColor Green
Write-Host ("  - _internal\     : {0:N1} MB" -f ($InternalBytes / 1MB)) -ForegroundColor Cyan
Write-Host ("  - ms-playwright\ : {0:N1} MB" -f ($PlaywrightBytes / 1MB)) -ForegroundColor Cyan
Write-Host "Keep the entire dist\VOID-X\ folder together when distributing." -ForegroundColor Yellow
