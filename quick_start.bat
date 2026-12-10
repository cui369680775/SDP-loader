@echo off
setlocal
chcp 65001 >nul

echo ========================================
echo QUIC Loader Quick Start (Windows)
echo ========================================

set "GO_EXE=D:\Program Files\Go\bin\go.exe"
set "BIN_DIR=%~dp0bin"
if not exist "%GO_EXE%" (
  echo [ERROR] Go not found: %GO_EXE%
  pause
  exit /b 1
)
if not exist "%BIN_DIR%" mkdir "%BIN_DIR%"

echo [1/3] Building binaries...
"%GO_EXE%" build -o "%BIN_DIR%\quic-loader.exe" ./cmd/quic-loader
if errorlevel 1 (
  echo [ERROR] Failed to build quic-loader.exe
  pause
  exit /b 1
)

"%GO_EXE%" build -o "%BIN_DIR%\business-loader.exe" ./cmd/business-loader
if errorlevel 1 (
  echo [ERROR] Failed to build business-loader.exe
  pause
  exit /b 1
)

"%GO_EXE%" build -o "%BIN_DIR%\seed-loader.exe" ./cmd/seed-loader
if errorlevel 1 (
  echo [ERROR] Failed to build seed-loader.exe
  pause
  exit /b 1
)

"%GO_EXE%" build -o "%BIN_DIR%\quic-remote-agent.exe" ./cmd/quic-remote-agent
if errorlevel 1 (
  echo [ERROR] Failed to build quic-remote-agent.exe
  pause
  exit /b 1
)

"%GO_EXE%" build -o "%BIN_DIR%\quic-agent-manager.exe" ./cmd/quic-agent-manager
if errorlevel 1 (
  echo [ERROR] Failed to build quic-agent-manager.exe
  pause
  exit /b 1
)
echo [OK] Build complete.

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"

echo [2/3] Checking manager and local agent...
call :ensure_service "QUIC-Agent-Manager" 60443 "quic-agent-manager.exe" "bin\quic-agent-manager.exe -port 60443"
call :ensure_service "QUIC-Remote-Agent" 60442 "quic-remote-agent.exe" "bin\quic-remote-agent.exe -listen :60442 -loader-bin ./bin/quic-loader.exe -business-loader-bin ./bin/business-loader.exe -seed-loader-bin ./bin/seed-loader.exe"

echo [3/3] Starting frontend dev server...
start "QUIC-Frontend" cmd /k "cd /d %~dp0gui-modern && npm run dev"

echo.
echo ========================================
echo Services started:
echo - Manager: http://127.0.0.1:60443
echo - Local Agent: http://127.0.0.1:60442
echo - Frontend: http://127.0.0.1:5178
echo ========================================
echo.
pause
exit /b 0

:ensure_service
set "SVC_TITLE=%~1"
set "SVC_PORT=%~2"
set "SVC_EXE=%~3"
set "SVC_CMD=%~4"
set "SVC_LOCAL=%ROOT%\bin\%SVC_EXE%"

set "SVC_PID="
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$c=Get-NetTCPConnection -LocalPort %SVC_PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if($c){$c.OwningProcess}"`) do set "SVC_PID=%%p"

if not defined SVC_PID (
  echo [INFO] %SVC_TITLE% not running, starting...
  start "%SVC_TITLE%" cmd /k "cd /d %ROOT% && %SVC_CMD%"
  goto :eof
)

set "SVC_PATH="
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$p=Get-Process -Id %SVC_PID% -ErrorAction SilentlyContinue; if($p){$p.Path}"`) do set "SVC_PATH=%%p"

if not defined SVC_PATH (
  echo [WARN] Port %SVC_PORT% is used by PID %SVC_PID%, unable to detect image path.
  goto :eof
)

for %%f in ("%SVC_PATH%") do set "SVC_RUNNING_NAME=%%~nxf"
if /I not "%SVC_RUNNING_NAME%"=="%SVC_EXE%" (
  echo [ERROR] Port %SVC_PORT% is occupied by another process:
  echo         PID=%SVC_PID% Path=%SVC_PATH%
  goto :eof
)

set "RUN_HASH="
for /f "usebackq delims=" %%h in (`powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 '%SVC_PATH%').Hash"`) do set "RUN_HASH=%%h"
set "LOCAL_HASH="
for /f "usebackq delims=" %%h in (`powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 '%SVC_LOCAL%').Hash"`) do set "LOCAL_HASH=%%h"

if /I "%RUN_HASH%"=="%LOCAL_HASH%" (
  echo [OK] %SVC_TITLE% is running and version matches local binary.
  goto :eof
)

echo [WARN] %SVC_TITLE% is running but version differs from local build.
echo        Running: %SVC_PATH%
echo        Local  : %SVC_LOCAL%
choice /c YN /m "Restart %SVC_TITLE% now to apply new version?"
if errorlevel 2 (
  echo [INFO] Keep existing %SVC_TITLE%.
  goto :eof
)

taskkill /PID %SVC_PID% /F >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Failed to stop PID %SVC_PID%. Please stop it manually.
  goto :eof
)
echo [INFO] %SVC_TITLE% restarted.
start "%SVC_TITLE%" cmd /k "cd /d %ROOT% && %SVC_CMD%"
goto :eof
