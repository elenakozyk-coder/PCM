param([int]$Port = 8001, [string[]]$Spec = @())
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path $PSScriptRoot -Parent
$taskPython = Join-Path $taskRoot '.venv-server\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) { throw 'Run scripts/start-local.ps1 to install Python dependencies first.' }
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "Port $Port is occupied; choose another -Port." }
$taskRunId = [guid]::NewGuid().ToString('N')
$taskDbPath = Join-Path $taskRoot ".runtime\browser-$taskRunId.db"
New-Item -ItemType Directory -Force -Path (Join-Path $taskRoot '.runtime') | Out-Null
$taskNames = @('DATABASE_URL', 'ENVIRONMENT', 'RUN_WORKERS', 'PUBLIC_URL', 'COOKIE_SECURE', 'PCM_E2E_BASE_URL', 'PATH', 'SECURITY_NOTIFICATIONS_ENABLED', 'BILLING_ENABLED')
$taskPrevious = @{}
foreach ($taskName in $taskNames) { $taskPrevious[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process') }
$taskServer = $null
$taskExit = 1
try {
    $env:DATABASE_URL = 'sqlite:///' + $taskDbPath.Replace('\','/')
    $env:ENVIRONMENT = 'local'
    $env:RUN_WORKERS = 'true'
    $env:PUBLIC_URL = "http://127.0.0.1:$Port"
    $env:COOKIE_SECURE = 'false'
    # Real merchant credentials in .env must never activate payments in browser tests.
    $env:BILLING_ENABLED = 'false'
    # Browser tests exercise the durable outbox without messaging real accounts.
    $env:SECURITY_NOTIFICATIONS_ENABLED = 'false'
    $env:PCM_E2E_BASE_URL = $env:PUBLIC_URL
    $taskPnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
    $taskCorepack = Get-Command corepack.cmd -ErrorAction SilentlyContinue
    $taskNodeDirectory = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin'
    $taskPnpmScript = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules\pnpm\bin\pnpm.cjs'
    if (-not $taskPnpm -and -not $taskCorepack -and (Test-Path -LiteralPath $taskPnpmScript)) { $env:PATH = $taskNodeDirectory + ';' + $env:PATH }
    $taskServer = Start-Process -FilePath $taskPython -ArgumentList '-m','uvicorn','app.main:app','--host','127.0.0.1','--port',"$Port" -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskRoot ".runtime\browser-$taskRunId.stdout.log") -RedirectStandardError (Join-Path $taskRoot ".runtime\browser-$taskRunId.stderr.log") -PassThru
    $taskReady = $false
    for ($taskAttempt = 0; $taskAttempt -lt 40; $taskAttempt++) {
        try { $taskReady = (Invoke-RestMethod "$env:PUBLIC_URL/api/health" -TimeoutSec 2).status -eq 'ok' } catch { }
        if ($taskReady) { break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $taskReady) { throw "Test server did not start; inspect .runtime/browser-$taskRunId.stderr.log" }
    Push-Location (Join-Path $taskRoot 'frontend')
    try {
        if ($taskPnpm) { & $taskPnpm.Source exec playwright test @Spec }
        elseif ($taskCorepack) { & $taskCorepack.Source pnpm exec playwright test @Spec }
        elseif (Test-Path -LiteralPath $taskPnpmScript) { & (Join-Path $taskNodeDirectory 'node.exe') $taskPnpmScript exec playwright test @Spec }
        else { throw 'Install Node.js and pnpm to run browser tests.' }
        $taskExit = $LASTEXITCODE
    } finally { Pop-Location }
} finally {
    if ($taskServer) {
        $taskListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if ($taskListener) {
            $taskChild = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $taskListener.OwningProcess)
            if ($taskChild.ParentProcessId -eq $taskServer.Id -and $taskChild.CommandLine -like ('*' + $taskPython + '*uvicorn app.main:app*')) { Stop-Process -Id $taskChild.ProcessId -ErrorAction SilentlyContinue }
        }
        if (-not $taskServer.HasExited) { Stop-Process -Id $taskServer.Id -ErrorAction SilentlyContinue }
    }
    foreach ($taskName in $taskNames) { [Environment]::SetEnvironmentVariable($taskName, $taskPrevious[$taskName], 'Process') }
}
Write-Output "Browser tests use a separate database retained at .runtime/browser-$taskRunId.db"
exit $taskExit
