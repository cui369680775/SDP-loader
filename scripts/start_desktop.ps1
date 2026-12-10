$ErrorActionPreference = "Stop"
$rootDir = Split-Path -Parent $PSScriptRoot

. (Join-Path $PSScriptRoot "desktop_env.ps1") -RootDir $rootDir

Write-Host "[INFO] Desktop DEV launcher. This starts Tauri dev mode, not a release installer."
Assert-DesktopEntry -GuiDir (Join-Path $rootDir "gui-modern")
Clear-DesktopFrontendCache -GuiDir (Join-Path $rootDir "gui-modern")
Start-QuicManager -RootDir $rootDir
Assert-PortFree -Port 5178

$guiDir = Join-Path $rootDir "gui-modern"
Push-Location $guiDir
try {
  Write-Host "[INFO] Checking TypeScript..."
  npm run typecheck
  if ($LASTEXITCODE -ne 0) {
    throw "Frontend typecheck failed."
  }

  Write-Host "[INFO] Starting Tauri desktop app..."
  Write-Host "[INFO] If you need a release EXE/installer, run build_desktop.bat."
  npm run tauri dev
  if ($LASTEXITCODE -ne 0) {
    throw "Tauri desktop app exited with an error."
  }
} finally {
  Pop-Location
  Stop-QuicLocalRuntime
}
