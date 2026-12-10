param(
  [Parameter(Mandatory = $true)]
  [string]$RootDir
)

$ErrorActionPreference = "Stop"

$guiDir = Join-Path $RootDir "gui-modern"
$vsDevCmd = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\2022\BuildTools\Common7\Tools\VsDevCmd.bat"
$windowsKitsDir = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10"
$windowsSdkIncludeDir = Join-Path $windowsKitsDir "Include"

if (-not (Test-Path (Join-Path $guiDir "package.json"))) {
  throw "gui-modern\package.json not found: $guiDir"
}
if (-not (Test-Path $vsDevCmd)) {
  throw "VsDevCmd.bat not found: $vsDevCmd"
}
if (-not (Test-Path $windowsSdkIncludeDir)) {
  throw "Windows SDK include directory not found: $windowsSdkIncludeDir"
}

$sdkVersion = Get-ChildItem -LiteralPath $windowsSdkIncludeDir -Directory |
  Where-Object { (Test-Path (Join-Path $_.FullName "shared\specstrings_strict.h")) -and (Test-Path (Join-Path $_.FullName "ucrt\stdio.h")) } |
  Sort-Object Name -Descending |
  Select-Object -First 1 -ExpandProperty Name

if (-not $sdkVersion) {
  throw "No complete Windows SDK found. Missing shared\specstrings_strict.h under $windowsSdkIncludeDir. Install or repair Windows 10 SDK."
}

Write-Host "[INFO] Loading Visual Studio C++ environment with Windows SDK $sdkVersion..."
$envDump = cmd /s /c "`"$vsDevCmd`" -arch=x64 -host_arch=x64 -winsdk=$sdkVersion >nul && set"
foreach ($line in $envDump) {
  $idx = $line.IndexOf("=")
  if ($idx -gt 0) {
    $name = $line.Substring(0, $idx)
    $value = $line.Substring($idx + 1)
    [Environment]::SetEnvironmentVariable($name, $value, "Process")
  }
}

$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if ($env:PATH -notlike "*$cargoBin*") {
  $env:PATH = "$cargoBin;$env:PATH"
}

$env:WindowsSDKVersion = "$sdkVersion\"
$env:WindowsSdkDir = "$windowsKitsDir\"
$script:QuicManagerStartedPid = $null

function Assert-DesktopEntry {
  param([string]$GuiDir)

  $main = Join-Path $GuiDir "src\main.tsx"
  $app = Join-Path $GuiDir "src\AppShellJmxV5.tsx"
  if (-not (Select-String -LiteralPath $main -SimpleMatch "AppShellJmxV5" -Quiet)) {
    throw "src\main.tsx is not using AppShellJmxV5."
  }
  $sourcePaths = @(
    $app,
    (Join-Path $GuiDir "src\AppShellJmxV5.split-recovered.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Legacy.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Shared.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Context.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5BaseController.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5SetupController.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5ExecutionController.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5ResultController.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Controller.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Layout.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5ContentA.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5ContentB.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5ContentC.tsx"),
    (Join-Path $GuiDir "src\AppShellJmxV5Overlays.tsx")
  ) | Where-Object { Test-Path $_ }
  $source = ($sourcePaths | ForEach-Object { [System.IO.File]::ReadAllText($_) }) -join "`n"
  if (-not $source.Contains("/api/tunnel/iperf3/start")) {
    throw "Active AppShell source does not contain stage-seven tunnel API marker."
  }
  Write-Host "[OK] Entry is AppShellJmxV5 and stage-seven tunnel marker exists."
}

function Clear-DesktopFrontendCache {
  param([string]$GuiDir)

  Write-Host "[INFO] Cleaning frontend cache..."
  $viteCache = Join-Path $GuiDir "node_modules\.vite"
  $dist = Join-Path $GuiDir "dist"
  if (Test-Path $viteCache) {
    Remove-Item -LiteralPath $viteCache -Recurse -Force
  }
  if (Test-Path $dist) {
    Remove-Item -LiteralPath $dist -Recurse -Force
  }
}

function Find-VersionedBundleDirHelper {
  param([string]$BaseDir)
  $dist = Join-Path $BaseDir "dist"
  $found = Get-ChildItem -LiteralPath $dist -Directory -Filter "sdp-agent-v*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($found) { return $found.FullName }
  $legacy = Join-Path $dist "quic-remote-bundle-linux-amd64"
  if (Test-Path $legacy) { return $legacy }
  return (Join-Path $dist "sdp-agent-v0.6.7-amd64")
}

function Assert-PortFree {
  param([int]$Port)

  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn) {
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    throw "Port $Port is already in use by PID $($conn.OwningProcess) ($($proc.ProcessName)). Close the old dev server/window and retry."
  }
  Write-Host "[OK] Port $Port is free."
}

function Start-QuicManager {
  param([string]$RootDir)

  $managerPort = 60443
  $healthUrl = "http://127.0.0.1:$managerPort/api/health"
  try {
    Invoke-WebRequest -UseBasicParsing $healthUrl -TimeoutSec 2 | Out-Null
    Write-Host "[OK] quic-agent-manager is already listening on port $managerPort."
    return
  } catch {
    # Continue and start a manager.
  }

  $winBinDir = Join-Path $RootDir "dist\windows-amd64"
  $managerExe = Join-Path $winBinDir "quic-agent-manager.exe"
  $agentExe = Join-Path $winBinDir "quic-remote-agent.exe"
  $loaderExe = Join-Path $winBinDir "quic-loader.exe"
  $businessLoaderExe = Join-Path $winBinDir "business-loader.exe"
  $seedLoaderExe = Join-Path $winBinDir "seed-loader.exe"
  if (-not (Test-Path $managerExe)) { $managerExe = Join-Path $RootDir "bin\quic-agent-manager.exe" }
  if (-not (Test-Path $agentExe)) { $agentExe = Join-Path $RootDir "bin\quic-remote-agent.exe" }
  if (-not (Test-Path $loaderExe)) { $loaderExe = Join-Path $RootDir "bin\quic-loader.exe" }
  if (-not (Test-Path $businessLoaderExe)) { $businessLoaderExe = Join-Path $RootDir "bin\business-loader.exe" }
  if (-not (Test-Path $seedLoaderExe)) { $seedLoaderExe = Join-Path $RootDir "bin\seed-loader.exe" }
  foreach ($required in @($managerExe, $agentExe, $loaderExe, $businessLoaderExe, $seedLoaderExe)) {
    if (-not (Test-Path $required)) {
      throw "Required binary not found: $required. Run build_desktop.bat or build the Go binaries first."
    }
  }

  $args = @(
    "-port", "60443",
    "-work-dir", (Join-Path $RootDir "manager-data"),
    "-store", (Join-Path $RootDir "manager-data\agents.json"),
    "-history-store", (Join-Path $RootDir "manager-data\run-history.json"),
    "-local-agent-bin", $agentExe,
    "-local-loader-bin", $loaderExe,
    "-local-business-loader-bin", $businessLoaderExe,
    "-local-seed-loader-bin", $seedLoaderExe,
    "-local-work-dir", (Join-Path $RootDir "remote-jobs"),
    "-bundle-dir", (Find-VersionedBundleDirHelper $RootDir)
  )
  Write-Host "[INFO] Starting quic-agent-manager on port $managerPort..."
  $proc = Start-Process -FilePath $managerExe -ArgumentList $args -WorkingDirectory $RootDir -WindowStyle Hidden -PassThru
  $script:QuicManagerStartedPid = $proc.Id

  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 300
    try {
      Invoke-WebRequest -UseBasicParsing $healthUrl -TimeoutSec 2 | Out-Null
      Write-Host "[OK] quic-agent-manager started."
      return
    } catch {
      # Keep waiting.
    }
  }
  throw "quic-agent-manager did not start on port $managerPort."
}

function Stop-QuicLocalRuntime {
  if (-not $script:QuicManagerStartedPid) {
    Write-Host "[INFO] quic-agent-manager was not started by this launcher; skip runtime shutdown."
    return
  }
  $managerPort = 60443
  $stopUrl = "http://127.0.0.1:$managerPort/api/local-runtime/stop"
  try {
    Invoke-WebRequest -UseBasicParsing -Method Post $stopUrl -TimeoutSec 3 | Out-Null
    Write-Host "[OK] Requested local Agent and manager shutdown."
    return
  } catch {
    Write-Host "[WARN] Failed to request runtime shutdown: $($_.Exception.Message)"
  }

  if ($script:QuicManagerStartedPid) {
    try {
      Stop-Process -Id $script:QuicManagerStartedPid -Force -ErrorAction Stop
      Write-Host "[OK] Stopped quic-agent-manager PID $script:QuicManagerStartedPid."
    } catch {
      Write-Host "[WARN] Failed to stop quic-agent-manager PID $($script:QuicManagerStartedPid): $($_.Exception.Message)"
    }
  }
}

Set-Location $guiDir
