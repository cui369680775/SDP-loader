param(
  [switch]$CleanFrontend
)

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

function Invoke-BuildStep {
  param(
    [string]$Name,
    [scriptblock]$Action
  )
  Write-Host "[STEP] $Name..."
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    & $Action
  } finally {
    $sw.Stop()
    Write-Host ("[TIME] {0}: {1:n1}s" -f $Name, $sw.Elapsed.TotalSeconds)
  }
}

function Write-FrontendBuildInfo {
  param([string]$RootDir, [string]$GuiDir)

  $publicDir = Join-Path $GuiDir "public"
  if (-not (Test-Path $publicDir)) {
    New-Item -ItemType Directory -Path $publicDir -Force | Out-Null
  }

  $gitCommit = ""
  try {
    $gitCommit = (git -C $RootDir rev-parse --short HEAD 2>$null)
  } catch {
    $gitCommit = ""
  }

  $sourceHash = Get-DirectoryInputHash -BaseDir $GuiDir -RelativeInputs @(
    "index.html",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.node.json",
    "vite.config.ts",
    "src"
  )
  $shortHash = $sourceHash.Substring(0, 8)
  $buildInfoPath = Join-Path $publicDir "build-info.json"
  $previous = $null
  if (Test-Path $buildInfoPath) {
    try {
      $previous = Get-Content -Raw -LiteralPath $buildInfoPath | ConvertFrom-Json
    } catch {
      # A malformed generated file is replaced below.
    }
  }
  if ($previous -and $previous.source_hash -eq $sourceHash -and $previous.git_commit -eq $gitCommit) {
    Write-Host "[OK] Frontend build info is up to date."
    return
  }
  $buildInfo = [ordered]@{
    generated_at = (Get-Date).ToUniversalTime().ToString("o")
    git_commit = $gitCommit
    source_hash = $sourceHash
    build_id = $shortHash
  }
  $buildInfo | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $buildInfoPath -Encoding UTF8
}

function Get-FrontendInputHash {
  param([string]$GuiDir)

  return Get-DirectoryInputHash -BaseDir $GuiDir -RelativeInputs @(
    "index.html",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.node.json",
    "vite.config.ts",
    "src",
    "public"
  )
}

function Get-DirectoryInputHash {
  param(
    [string]$BaseDir,
    [string[]]$RelativeInputs
  )
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $files = New-Object System.Collections.Generic.List[string]
    foreach ($relative in $RelativeInputs) {
      $path = Join-Path $BaseDir $relative
      if (-not (Test-Path $path)) { continue }
      $item = Get-Item -LiteralPath $path
      if ($item.PSIsContainer) {
        Get-ChildItem -LiteralPath $path -Recurse -File | ForEach-Object { [void]$files.Add($_.FullName) }
      } else {
        [void]$files.Add($item.FullName)
      }
    }
    $ordered = $files | Sort-Object
    foreach ($file in $ordered) {
      $relativePath = [System.IO.Path]::GetRelativePath($BaseDir, $file).Replace("\", "/")
      $pathBytes = [System.Text.Encoding]::UTF8.GetBytes($relativePath + "`n")
      [void]$sha.TransformBlock($pathBytes, 0, $pathBytes.Length, $null, 0)
      $bytes = [System.IO.File]::ReadAllBytes($file)
      [void]$sha.TransformBlock($bytes, 0, $bytes.Length, $null, 0)
      $sep = [System.Text.Encoding]::UTF8.GetBytes("`n")
      [void]$sha.TransformBlock($sep, 0, $sep.Length, $null, 0)
    }
    [void]$sha.TransformFinalBlock([byte[]]::new(0), 0, 0)
    return ([BitConverter]::ToString($sha.Hash) -replace "-", "").ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Ensure-FrontendBuild {
  param(
    [string]$GuiDir,
    [switch]$Force
  )

  $dist = Join-Path $GuiDir "dist"
  $marker = Join-Path $dist ".build-input.sha256"
  $hash = Get-FrontendInputHash -GuiDir $GuiDir
  $current = ""
  if (Test-Path $marker) {
    $current = (Get-Content -Raw -LiteralPath $marker).Trim()
  }
  if (-not $Force -and (Test-Path (Join-Path $dist "index.html")) -and $current -eq $hash) {
    Write-Host "[OK] Frontend dist is up to date."
    return
  }
  Push-Location $GuiDir
  try {
    npm run build
    if ($LASTEXITCODE -ne 0) {
      throw "Frontend release build failed."
    }
  } finally {
    Pop-Location
  }
  if (-not (Test-Path $dist)) {
    throw "Frontend dist not found after build: $dist"
  }
  Set-Content -LiteralPath $marker -Value $hash -Encoding ASCII
  $tauriMarker = Join-Path $GuiDir "src-tauri\target\release\.tauri-input.sha256"
  if (Test-Path $tauriMarker) {
    Remove-Item -LiteralPath $tauriMarker -Force
  }
}

function Get-TauriInputHash {
  param([string]$GuiDir)

  return Get-DirectoryInputHash -BaseDir $GuiDir -RelativeInputs @(
    "dist",
    "src-tauri\Cargo.toml",
    "src-tauri\Cargo.lock",
    "src-tauri\tauri.conf.json",
    "src-tauri\build.rs",
    "src-tauri\src",
    "src-tauri\icons"
  )
}

function Ensure-TauriBuild {
  param(
    [string]$GuiDir,
    [switch]$Force
  )

  $releaseExe = Join-Path $GuiDir "src-tauri\target\release\quic-loader-gui-modern.exe"
  $marker = Join-Path $GuiDir "src-tauri\target\release\.tauri-input.sha256"
  $hash = Get-TauriInputHash -GuiDir $GuiDir
  $current = ""
  if (Test-Path $marker) {
    $current = (Get-Content -Raw -LiteralPath $marker).Trim()
  }
  if (-not $Force -and (Test-Path $releaseExe) -and $current -eq $hash) {
    Write-Host "[OK] Tauri release exe is up to date."
    return
  }
  Push-Location $GuiDir
  try {
    npm run tauri build
    if ($LASTEXITCODE -ne 0) {
      throw "Tauri release build failed."
    }
  } finally {
    Pop-Location
  }
  if (-not (Test-Path $releaseExe)) {
    throw "Desktop EXE not found after Tauri build: $releaseExe"
  }
  Set-Content -LiteralPath $marker -Value $hash -Encoding ASCII
}

function Build-GoRuntime {
  param([string]$RootDir, [string]$RuntimeDir)

  $goExe = Resolve-GoExe
  New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
  $targets = @(
    @{ Name = "quic-loader.exe"; Package = ".\cmd\quic-loader" },
    @{ Name = "business-loader.exe"; Package = ".\cmd\business-loader" },
    @{ Name = "seed-loader.exe"; Package = ".\cmd\seed-loader" },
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

function Build-LinuxRemoteBundle {
  param([string]$RootDir)

  $goExe = Resolve-GoExe
  $script = Join-Path $RootDir "build-linux-bundle.ps1"
  if (-not (Test-Path $script)) {
    throw "Linux remote bundle script not found: $script"
  }
  & $script -GoExe $goExe
  if ($LASTEXITCODE -ne 0) {
    throw "Linux remote bundle build failed with exit code $LASTEXITCODE"
  }
  $bundle = Join-Path $RootDir "dist\quic-remote-bundle-linux-amd64"
  foreach ($required in @("quic-remote-agent", "quic-loader", "business-loader", "seed-loader", "manifest.json")) {
    if (-not (Test-Path (Join-Path $bundle $required))) {
      throw "Linux remote bundle missing required file after build: $required"
    }
  }
}

Write-Host "[INFO] Building release desktop package from current source..."
Invoke-BuildStep "Validate desktop entry" { Assert-DesktopEntry -GuiDir $guiDir }
Invoke-BuildStep "Write frontend build info" { Write-FrontendBuildInfo -RootDir $rootDir -GuiDir $guiDir }
if ($CleanFrontend) {
  Invoke-BuildStep "Clean frontend cache" { Clear-DesktopFrontendCache -GuiDir $guiDir }
} else {
  Write-Host "[INFO] Skipping frontend cache clean. Use -CleanFrontend for a cold build."
}

$runtimeDir = Join-Path $rootDir "dist\windows-amd64"
Invoke-BuildStep "Stop old local runtime" { Stop-PortableRuntimeProcesses -PackageDir "" }
Invoke-BuildStep "Build Go runtime binaries" { Build-GoRuntime -RootDir $rootDir -RuntimeDir $runtimeDir }
Invoke-BuildStep "Build Linux remote bundle" { Build-LinuxRemoteBundle -RootDir $rootDir }
Invoke-BuildStep "Frontend build" { Ensure-FrontendBuild -GuiDir $guiDir -Force:$CleanFrontend }

Invoke-BuildStep "Tauri release build" { Ensure-TauriBuild -GuiDir $guiDir -Force:$CleanFrontend }

$releaseExe = Join-Path $guiDir "src-tauri\target\release\quic-loader-gui-modern.exe"
$portableDir = Join-Path $rootDir "dist\desktop-windows-amd64"
$toolsDir = Join-Path $portableDir "tools"
$resultDir = Join-Path $portableDir "result"
$scriptsDir = Join-Path $portableDir "scripts"
$configDir = Join-Path $portableDir "config"
$logsDir = Join-Path $portableDir "logs"
$samplesDir = Join-Path $portableDir "samples"
$docsDir = Join-Path $portableDir "docs"
$portableBundleDir = Join-Path $portableDir "dist\quic-remote-bundle-linux-amd64"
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
foreach ($name in @("quic-agent-manager.exe", "quic-remote-agent.exe", "quic-loader.exe", "business-loader.exe", "seed-loader.exe", "wg-loader.exe", "iperf3.exe", "msys-2.0.dll", "msys-crypto-3.dll")) {
  $src = Join-Path $runtimeDir $name
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $toolsDir $name) -Force
  }
}
foreach ($required in @("quic-agent-manager.exe", "quic-remote-agent.exe", "quic-loader.exe", "business-loader.exe", "seed-loader.exe", "wg-loader.exe")) {
  if (-not (Test-Path (Join-Path $toolsDir $required))) {
    throw "Portable directory missing required runtime: $required"
  }
}

$sourceBundleDir = Join-Path $rootDir "dist\quic-remote-bundle-linux-amd64"
if (-not (Test-Path $sourceBundleDir)) {
  throw "Linux remote bundle not found: $sourceBundleDir"
}
[void](New-Item -ItemType Directory -Path (Split-Path -Parent $portableBundleDir) -Force)
[void](New-Item -ItemType Directory -Path $portableBundleDir -Force)
Copy-Item -Path (Join-Path $sourceBundleDir "*") -Destination $portableBundleDir -Recurse -Force
foreach ($required in @("quic-remote-agent", "quic-loader", "business-loader", "seed-loader", "manifest.json")) {
  if (-not (Test-Path (Join-Path $portableBundleDir $required))) {
    throw "Portable Linux remote bundle missing required file: $required"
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

foreach ($scriptName in @("verify-desktop-portable.ps1", "acceptance-smoke.ps1", "verify-login-debug.ps1")) {
  $src = Join-Path $PSScriptRoot $scriptName
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $scriptsDir $scriptName) -Force
  }
}

foreach ($sampleName in @("users_base_info.csv", "users-platform-password.csv", "sample-users.csv", "sample-users-password.csv")) {
  $src = Join-Path (Join-Path $rootDir "samples") $sampleName
  if (-not (Test-Path $src)) {
    $src = Join-Path $rootDir $sampleName
  }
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

Main workflow:
  1. Configure Test Environment first.
  2. Create seed data when the target environment needs test users/apps/auth.
  3. Import or edit control interfaces and scenarios.
  4. Select Agents and run control, business, WireGuard client pool, tunnel, or composite tests.
  5. Restore historical runs when needed, set a baseline, and compare new results against it.
  6. Export HTML/Markdown/JSON/CSV reports. Use Print/PDF in the GUI to create a PDF from the HTML report.

Directory layout:
  tools   - internal runtime binaries. Do not delete.
            Includes quic-loader.exe for control-layer tests, business-loader.exe for business-layer traffic,
            seed-loader.exe for pre-test seed data creation,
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
  powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1 -StartRuntime

Optional acceptance smoke:
  powershell -ExecutionPolicy Bypass -File .\scripts\acceptance-smoke.ps1 -SkipLoginSmoke

Real environment login smoke:
  powershell -ExecutionPolicy Bypass -File .\scripts\acceptance-smoke.ps1 -SmokeHost 192.168.91.249 -SmokePort 60001 -SmokeCsv .\samples\users-platform-password.csv

Notes:
  - Remote Linux Agents should be updated from the Agent manual in the GUI when the expected version changes.
  - WireGuard multi-client validation requires iproute2/iproute and wireguard-tools on the Linux Agent; the install script attempts to install them automatically.
  - Keep HTML + Markdown + JSON together for formal reports: HTML for review/PDF, Markdown for conclusions, JSON for re-analysis, CSV for Excel comparison.
'@
Set-Content -LiteralPath (Join-Path $portableDir "README.txt") -Value $readme -Encoding UTF8

$appSourcePath = Join-Path $guiDir "src\AppShellJmxV5.tsx"
$expectedAgentVersion = ""
if (Test-Path $appSourcePath) {
  $appSource = Get-Content -Raw -LiteralPath $appSourcePath
  if ($appSource -match 'EXPECTED_AGENT_VERSION = "([^"]+)"') {
    $expectedAgentVersion = $Matches[1]
  }
}
$gitCommit = ""
try {
  $gitCommit = (git -C $rootDir rev-parse --short HEAD 2>$null)
} catch {
  $gitCommit = ""
}
$manifestFiles = @(
  "sdp_perfload.exe",
  "tools\quic-agent-manager.exe",
  "tools\quic-remote-agent.exe",
  "tools\quic-loader.exe",
  "tools\business-loader.exe",
  "tools\seed-loader.exe",
  "tools\wg-loader.exe",
  "tools\iperf3.exe",
  "dist\quic-remote-bundle-linux-amd64\quic-remote-agent",
  "dist\quic-remote-bundle-linux-amd64\quic-loader",
  "dist\quic-remote-bundle-linux-amd64\business-loader",
  "dist\quic-remote-bundle-linux-amd64\seed-loader",
  "dist\quic-remote-bundle-linux-amd64\wg-loader",
  "dist\quic-remote-bundle-linux-amd64\iperf3",
  "dist\quic-remote-bundle-linux-amd64\manifest.json",
  "scripts\verify-desktop-portable.ps1",
  "scripts\acceptance-smoke.ps1",
  "scripts\verify-login-debug.ps1",
  "README.txt"
)
$manifestEntries = [ordered]@{}
foreach ($relative in $manifestFiles) {
  $path = Join-Path $portableDir $relative
  if (Test-Path $path) {
    $item = Get-Item -LiteralPath $path
    $manifestEntries[$relative] = [ordered]@{
      sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
      size_bytes = $item.Length
    }
  }
}
$manifest = [ordered]@{
  package = "sdp_perfload"
  generated_at = (Get-Date).ToUniversalTime().ToString("o")
  source_root = $rootDir
  git_commit = $gitCommit
  expected_agent_version = $expectedAgentVersion
  files = $manifestEntries
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $portableDir "release-manifest.json") -Encoding UTF8

Write-Host ""
Write-Host "[OK] Release build complete."
Write-Host "[INFO] Check output under:"
Write-Host "       $(Join-Path $guiDir 'src-tauri\target\release')"
Write-Host "       $(Join-Path $guiDir 'src-tauri\target\release\bundle')"
Write-Host "       $portableDir"
