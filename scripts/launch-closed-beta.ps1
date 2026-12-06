$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot

New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot "backups") | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$databaseCandidates = @(
    (Join-Path $projectRoot "ai_product_processor.db"),
    (Join-Path $projectRoot "pcm.db")
)
$databaseFile = $databaseCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($databaseFile) {
    $backupFile = Join-Path $projectRoot ("backups/pcm_beta_backup_" + $timestamp + ".db")
    Copy-Item -LiteralPath $databaseFile -Destination $backupFile -Force
}
Get-ChildItem -LiteralPath (Join-Path $projectRoot "backups") -Filter "pcm_beta_backup_*.db" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 20 |
    Remove-Item -Force

$frontendDist = Join-Path $projectRoot "frontend/dist/index.html"
if (-not (Test-Path -LiteralPath $frontendDist)) {
    npm.cmd --prefix frontend run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
}

$serverPython = Join-Path $projectRoot ".venv-server/Scripts/python.exe"
if (-not (Test-Path -LiteralPath $serverPython)) {
    $serverPython = "python"
}
$server = Start-Process -FilePath $serverPython -ArgumentList "-m uvicorn app.main:app --host 0.0.0.0 --port 8000" -WorkingDirectory $projectRoot -WindowStyle Normal -PassThru

$healthy = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    Start-Sleep -Seconds 1
    try {
        $response = Invoke-WebRequest "http://127.0.0.1:8000/health" -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200) {
            $healthy = $true
            break
        }
    } catch {}
}
if (-not $healthy) {
    throw "FastAPI did not become healthy at http://127.0.0.1:8000/health"
}
Write-Host "PCM backend is healthy on http://0.0.0.0:8000" -ForegroundColor Green

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($cloudflared) {
    $tunnelLog = Join-Path $projectRoot ".runtime/closed-beta-tunnel.log"
    New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot ".runtime") | Out-Null
    Remove-Item -LiteralPath $tunnelLog -Force -ErrorAction SilentlyContinue
    Start-Process -FilePath $cloudflared.Source -ArgumentList "tunnel --url http://localhost:8000" -WorkingDirectory $projectRoot -RedirectStandardError $tunnelLog -RedirectStandardOutput $tunnelLog -WindowStyle Hidden

    $publicUrl = $null
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Seconds 1
        if (Test-Path -LiteralPath $tunnelLog) {
            $text = Get-Content -LiteralPath $tunnelLog -Raw
            if ($text -match "https://[a-zA-Z0-9-]+\.trycloudflare\.com") {
                $publicUrl = $Matches[0]
                break
            }
        }
    }
    if ($publicUrl) {
        Set-Clipboard -Value $publicUrl
        Write-Host ""
        Write-Host $publicUrl -ForegroundColor Green
        Write-Host "Скопійовано в буфер обміну." -ForegroundColor Green
    } else {
        Write-Host "Cloudflare tunnel запущено, але публічне посилання ще не з'явилось. Перевірте $tunnelLog" -ForegroundColor Yellow
    }
} else {
    Write-Host "winget install Cloudflare.cloudflared" -ForegroundColor Cyan
    $lanAddress = Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
        Select-Object -First 1 -ExpandProperty IPAddress
    if ($lanAddress) {
        Write-Host "LAN: http://$lanAddress:8000" -ForegroundColor Green
    }
}
