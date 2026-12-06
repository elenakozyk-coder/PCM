@echo off
setlocal
cd /d "%~dp0"
title SKU PRIM - local server
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-local.ps1" -SkipInstall -SkipFrontend %*
if errorlevel 1 (
  echo.
  echo Startup failed. Read the error above and .runtime\start-*.log.
  pause
)
endlocal
