@echo off
setlocal
chcp 65001 >nul
set "ROOT_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT_DIR%scripts\build_desktop.ps1" -CleanFrontend %*
if errorlevel 1 (
  echo.
  echo [INFO] Build failed. Press any key to close this window.
  pause >nul
  exit /b 1
)
endlocal
