param([switch]$SkipInstall, [switch]$SkipFrontend, [switch]$Reload)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$listener = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    try {
        $health = Invoke-RestMethod 'http://127.0.0.1:8000/api/health' -TimeoutSec 5
        $page = Invoke-WebRequest 'http://127.0.0.1:8000/' -UseBasicParsing -TimeoutSec 5
        if ($health.status -eq 'ok' -and $page.Content -match 'PCM Enterprise|SKU PRIM') {
            Write-Host 'PCM Enterprise is already running: http://127.0.0.1:8000/#products' -ForegroundColor Green
            exit 0
        }
    } catch { }
    $owners = ($listener | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
    throw "Port 8000 is occupied by another or unhealthy process (PID: $owners). Inspect it before stopping it."
}
New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot '.runtime') | Out-Null
$transcript = Join-Path $projectRoot ('.runtime/start-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
Start-Transcript -Path $transcript | Out-Null
try {
if (-not (Test-Path -LiteralPath '.env')) { Copy-Item -LiteralPath '.env.example' -Destination '.env' }
$serverPython = Join-Path $projectRoot '.venv-server/Scripts/python.exe'
$createdEnvironment = $false
if (-not (Test-Path -LiteralPath $serverPython)) {
    & py -3.13 -m venv .venv-server
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.13 is required.' }
    $createdEnvironment = $true
}
if (-not $SkipInstall -or $createdEnvironment) {
    & $serverPython -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw 'Backend dependency installation failed.' }
}
if (-not $SkipFrontend -or -not (Test-Path -LiteralPath 'frontend/dist/index.html')) {
    if (-not $SkipInstall -or -not (Test-Path -LiteralPath 'frontend/node_modules/.bin/vite.cmd')) {
        & npm.cmd --prefix frontend ci
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
    }
    & npm.cmd --prefix frontend run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
}
& $serverPython scripts/backup_local.py
if ($LASTEXITCODE -ne 0) { throw 'Database backup failed.' }
& $serverPython -m alembic upgrade head
if ($LASTEXITCODE -ne 0) { throw 'Database migration failed.' }
Write-Host 'Open http://127.0.0.1:8000/#products' -ForegroundColor Green
Write-Host 'Keep this terminal open. Ctrl+C stops the server. Run start-local.cmd again after a restart.'
Write-Host "Startup log: $transcript"
$serverArguments = @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000')
if ($Reload) { $serverArguments += '--reload' }
& $serverPython @serverArguments
if ($LASTEXITCODE -ne 0) { throw "Backend exited with code $LASTEXITCODE. See $transcript" }
} finally { Stop-Transcript | Out-Null }
