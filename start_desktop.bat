@echo off
setlocal
chcp 65001 >nul
set "ROOT_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT_DIR%scripts\start_desktop.ps1"
if errorlevel 1 (
  echo.
  echo [INFO] Startup failed. Press any key to close this window.
  pause >nul
  exit /b 1
)
endlocal
