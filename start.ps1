# Installs what is missing, builds the interface, and serves Legion at http://localhost:8317
param([int]$Port = 8317, [switch]$Rebuild)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

# Python packages contain deep folders. Windows limits paths to 260 characters by default,
# so a project in a long path keeps its environment in the user profile instead.
$venv = Join-Path $root "backend\.venv"
if ($venv.Length -gt 110) { $venv = Join-Path $HOME ".fallline\venv" }
$python = Join-Path $venv "Scripts\python.exe"

if (-not (Test-Path $python)) {
    Write-Host "Creating the Python environment in $venv"
    python -m venv $venv
    if ($LASTEXITCODE) { throw "Could not create the Python environment. Python 3.12 or newer is needed." }
}
# Windows PowerShell treats error text from a program as a failure of this script, so it is allowed here.
$ErrorActionPreference = "Continue"
& $python -c "import rocketpy, fastapi, uvicorn, pyproj, scipy, numba, contourpy, eccodes, herbie" 2>$null | Out-Null
$missing = $LASTEXITCODE
$ErrorActionPreference = "Stop"
if ($missing) {
    & $python -m pip install --disable-pip-version-check -r (Join-Path $root "backend\requirements.txt")
    if ($LASTEXITCODE) { throw "Python packages could not be installed." }
}

$web = Join-Path $root "frontend"
$needed = "cesium", "satellite.js", "three", "occt-import-js"
if ($needed | Where-Object { -not (Test-Path (Join-Path $web "node_modules\$_")) }) {
    npm --prefix $web ci
    if ($LASTEXITCODE) { throw "Frontend packages could not be installed. Node 22 or newer is needed." }
}
$page = Join-Path $web "dist\index.html"
$newest = Get-ChildItem (Join-Path $web "src") -Recurse -File | Sort-Object LastWriteTime | Select-Object -Last 1
if ($Rebuild -or -not (Test-Path $page) -or $newest.LastWriteTime -gt (Get-Item $page).LastWriteTime) {
    npm --prefix $web run build
    if ($LASTEXITCODE) { throw "The frontend build failed." }
}

Write-Host "Legion is starting at http://localhost:$Port (Ctrl+C stops it)"
Set-Location (Join-Path $root "backend")
& $python -m uvicorn fallline.main:app --port $Port
