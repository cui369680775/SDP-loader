$ErrorActionPreference = "Stop"
$rootDir = Split-Path -Parent $PSScriptRoot
$guiDir = Join-Path $rootDir "gui-modern"

. (Join-Path $PSScriptRoot "desktop_env.ps1") -RootDir $rootDir

function Stop-PortableRuntimeProcesses {
  param([string]$PackageDir)

  Write-Host "[INFO] Stopping old local runtime processes before refreshing portable directory..."
  foreach ($port in @(18080, 18081)) {
    try {
      $lines = netstat -ano | Select-String ":$port .*LISTENING"
      foreach ($line in $lines) {
        $parts = ($line.ToString() -split "\s+") | Where-Object { $_ }
        $pidText = $parts[-1]
        $pidValue = 0
        if ([int]::TryParse($pidText, [ref]$pidValue) -and $pidValue -gt 0) {
          Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue
          Write-Host "[INFO] Stopped process on port $port pid=$pidValue"
        }
      }
    } catch {
      Write-Host "[WARN] Failed to stop process on port ${port}: $($_.Exception.Message)"
    }
  }

  foreach ($name in @("quic-agent-manager", "quic-remote-agent", "quic-loader", "business-loader", "wg-loader", "sdp_perfload")) {
    try {
      Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object {
        $path = ""
        try { $path = $_.Path } catch { $path = "" }
        if ([string]::IsNullOrWhiteSpace($PackageDir) -or [string]::IsNullOrWhiteSpace($path) -or $path.StartsWith($PackageDir, [System.StringComparison]::OrdinalIgnoreCase)) {
          Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
          Write-Host "[INFO] Stopped $name pid=$($_.Id)"
        }
      }
    } catch {
      Write-Host "[WARN] Failed to stop ${name}: $($_.Exception.Message)"
    }
  }
  Start-Sleep -Milliseconds 600
}

function Remove-PortableDirectory {
  param([string]$Path)

  if (-not (Test-Path $Path)) {
    return
  }
  Stop-PortableRuntimeProcesses -PackageDir $Path
  try {
    Remove-Item -LiteralPath $Path -Recurse -Force
  } catch {
    throw "Cannot refresh portable directory: $Path. A runtime file is still locked. Close running sdp_perfload/quic-agent-manager/quic-remote-agent processes or run scripts\\stop-local-runtime.bat, then build again. Original error: $($_.Exception.Message)"
  }
}

function Resolve-GoExe {
  $preferred = "D:\Program Files\Go\bin\go.exe"
  if (Test-Path $preferred) {
    return $preferred
  }
  $cmd = Get-Command go -ErrorAction SilentlyContinue
  if ($cmd) {
    return $cmd.Source
  }
  throw "Go executable not found. Install Go or add go.exe to PATH."
}

function Build-GoRuntime {
  param([string]$RootDir, [string]$RuntimeDir)

  $goExe = Resolve-GoExe
  New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
  $targets = @(
    @{ Name = "quic-loader.exe"; Package = ".\cmd\quic-loader" },
    @{ Name = "business-loader.exe"; Package = ".\cmd\business-loader" },
    @{ Name = "wg-loader.exe"; Package = ".\cmd\wg-loader" },
    @{ Name = "quic-remote-agent.exe"; Package = ".\cmd\quic-remote-agent" },
    @{ Name = "quic-agent-manager.exe"; Package = ".\cmd\quic-agent-manager" }
  )
  Push-Location $RootDir
  try {
    foreach ($target in $targets) {
      $out = Join-Path $RuntimeDir $target.Name
      Write-Host "[INFO] Building $($target.Name)..."
      & $goExe build -buildvcs=false -o $out $target.Package
      if ($LASTEXITCODE -ne 0) {
        throw "go build $($target.Name) failed with exit code $LASTEXITCODE"
      }
    }
  } finally {
    Pop-Location
  }
}

Write-Host "[INFO] Building release desktop package from current source..."
Assert-DesktopEntry -GuiDir $guiDir
Clear-DesktopFrontendCache -GuiDir $guiDir

$runtimeDir = Join-Path $rootDir "dist\windows-amd64"
Stop-PortableRuntimeProcesses -PackageDir ""
Build-GoRuntime -RootDir $rootDir -RuntimeDir $runtimeDir

npm run build
if ($LASTEXITCODE -ne 0) {
  throw "Frontend release build failed."
}

npm run tauri build
if ($LASTEXITCODE -ne 0) {
  throw "Tauri release build failed."
}

$releaseExe = Join-Path $guiDir "src-tauri\target\release\quic-loader-gui-modern.exe"
$portableDir = Join-Path $rootDir "dist\desktop-windows-amd64"
$toolsDir = Join-Path $portableDir "tools"
$resultDir = Join-Path $portableDir "result"
$scriptsDir = Join-Path $portableDir "scripts"
$configDir = Join-Path $portableDir "config"
$logsDir = Join-Path $portableDir "logs"
$samplesDir = Join-Path $portableDir "samples"
$docsDir = Join-Path $portableDir "docs"
if (-not (Test-Path $releaseExe)) {
  throw "Desktop EXE not found: $releaseExe"
}
if (-not (Test-Path $runtimeDir)) {
  throw "Runtime directory not found: $runtimeDir"
}

Write-Host "[INFO] Creating portable desktop directory..."
Remove-PortableDirectory -Path $portableDir
foreach ($dir in @($portableDir, $toolsDir, $resultDir, $scriptsDir, $configDir, $logsDir, $samplesDir, $docsDir)) {
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
Copy-Item -LiteralPath $releaseExe -Destination (Join-Path $portableDir "sdp_perfload.exe") -Force
foreach ($name in @("quic-agent-manager.exe", "quic-remote-agent.exe", "quic-loader.exe", "business-loader.exe", "wg-loader.exe", "iperf3.exe", "msys-2.0.dll", "msys-crypto-3.dll")) {
  $src = Join-Path $runtimeDir $name
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $toolsDir $name) -Force
  }
}
foreach ($required in @("quic-agent-manager.exe", "quic-remote-agent.exe", "quic-loader.exe", "business-loader.exe", "wg-loader.exe")) {
  if (-not (Test-Path (Join-Path $toolsDir $required))) {
    throw "Portable directory missing required runtime: $required"
  }
}

$startScript = @'
@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0.."
start "" "%CD%\sdp_perfload.exe"
'@
Set-Content -LiteralPath (Join-Path $scriptsDir "start.bat") -Value $startScript -Encoding UTF8

$stopScript = @'
@echo off
setlocal
chcp 65001 >nul
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":18080 .*LISTENING"') do taskkill /PID %%p /F >nul 2>nul
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":18081 .*LISTENING"') do taskkill /PID %%p /F >nul 2>nul
echo local agent and manager stop requested.
'@
Set-Content -LiteralPath (Join-Path $scriptsDir "stop-local-runtime.bat") -Value $stopScript -Encoding UTF8

foreach ($scriptName in @("verify-desktop-portable.ps1", "acceptance-smoke.ps1")) {
  $src = Join-Path $PSScriptRoot $scriptName
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $scriptsDir $scriptName) -Force
  }
}

foreach ($sampleName in @("users-platform-password.csv", "sample-users.csv", "sample-users-password.csv")) {
  $src = Join-Path $rootDir $sampleName
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $samplesDir $sampleName) -Force
  }
}

foreach ($docName in @("INTERNAL_ROLLOUT_CHECKLIST.md", "P1_P2_COMPLETION_NOTES.md", "P3_TUNNEL_TOPOLOGY_NOTES.md", "MULTI_WIREGUARD_CLIENT_VALIDATION.md")) {
  $src = Join-Path (Join-Path $rootDir "docs") $docName
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $docsDir $docName) -Force
  }
}

$readme = @'
SDP PerfLoad portable package

Run:
  sdp_perfload.exe

Directory layout:
  tools   - internal runtime binaries. Do not delete.
            Includes quic-loader.exe for control-layer tests, business-loader.exe for business-layer traffic,
            and wg-loader.exe for WireGuard routed traffic validation.
  result  - local jobs, exports and runtime output.
  scripts - helper scripts.
  config  - reserved for project-level config.
  logs    - reserved for local logs.
  samples - sample CSV/project files.
  docs    - internal rollout notes and operation guides.

Copy this whole directory to another Windows machine. Do not copy only sdp_perfload.exe.

Before handoff:
  powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1
'@
Set-Content -LiteralPath (Join-Path $portableDir "README.txt") -Value $readme -Encoding UTF8

Write-Host ""
Write-Host "[OK] Release build complete."
Write-Host "[INFO] Check output under:"
Write-Host "       $(Join-Path $guiDir 'src-tauri\target\release')"
Write-Host "       $(Join-Path $guiDir 'src-tauri\target\release\bundle')"
Write-Host "       $portableDir"
