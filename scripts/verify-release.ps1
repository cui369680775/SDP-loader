param(
  [string]$GoExe = "D:\Program Files\Go\bin\go.exe",
  [switch]$SkipLinuxBundle,
  [switch]$RunLoginSmoke,
  [string]$SmokeHost = "192.168.91.249",
  [int]$SmokePort = 60001,
  [string]$SmokeCsv = "users-platform-password.csv",
  [string]$ManagerUrl = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$gui = Join-Path $root "gui-modern"
$expectedAgentVersion = "0.4.8"
$goCache = Join-Path $root ".gocache"
[void](New-Item -ItemType Directory -Path $goCache -Force)
$env:GOCACHE = $goCache

function Step($name) {
  Write-Host ""
  Write-Host "== $name =="
}

function Assert-FrontendEntry {
  $main = Join-Path $gui "src\main.tsx"
  $app = Join-Path $gui "src\AppShellJmxV5.tsx"
  if (-not (Test-Path $main)) {
    throw "frontend entry not found: $main"
  }
  if (-not (Test-Path $app)) {
    throw "active AppShell not found: $app"
  }
  if (-not (Select-String -LiteralPath $main -SimpleMatch "AppShellJmxV5" -Quiet)) {
    throw "src\main.tsx is not using AppShellJmxV5. Desktop will start an old UI."
  }
  foreach ($marker in @(
    "/api/tunnel/iperf3/start",
    "/api/tunnel/iperf3/server/start",
    "autoServerEnabled",
    "tunnelServerJobsRef",
    "EXPECTED_AGENT_VERSION",
    "buildDebugScenarioContent",
    'type ViewKey = "seed" | "environment"',
    'const [view, setView] = useState<ViewKey>("environment")',
    "创建客户端池",
    "WireGuard 客户端池业务场景",
    "agent-summary-grid",
    "agent-table",
    "环境自检",
    "jumpToReadinessTarget",
    "HISTORY_BASELINE_KEY",
    "history-summary-grid",
    "设基线",
    "导出对比Markdown",
    "导出Markdown",
    "复制Markdown",
    "report-summary-grid",
    "打印/PDF"
  )) {
    if (-not (Select-String -LiteralPath $app -SimpleMatch $marker -Quiet)) {
      throw "AppShellJmxV5.tsx missing required marker: $marker"
    }
  }
  $reportExport = Join-Path $gui "src\reportExport.ts"
  foreach ($marker in @(
    "buildMarkdownReport",
    "WireGuard 客户端池健康验收",
    "control_trend_time",
    "业务层趋势"
  )) {
    if (-not (Select-String -LiteralPath $reportExport -SimpleMatch $marker -Quiet)) {
      throw "reportExport.ts missing required marker: $marker"
    }
  }
  $viteConfig = Join-Path $gui "vite.config.ts"
  foreach ($marker in @(
    "manualChunks",
    "chunkSizeWarningLimit",
    "charts: [",
    "antd: ["
  )) {
    if (-not (Select-String -LiteralPath $viteConfig -SimpleMatch $marker -Quiet)) {
      throw "vite.config.ts missing build chunk marker: $marker"
    }
  }
  Write-Host "[OK] Frontend entry, page flow, report export, and history baseline markers exist."
}

function Assert-AgentSelfRegistration {
  $agentMain = Join-Path $root "cmd\quic-remote-agent\main.go"
  foreach ($marker in @(
    '"manager-url"',
    "startManagerRegistrationLoop",
    "/api/agent/register"
  )) {
    if (-not (Select-String -LiteralPath $agentMain -SimpleMatch $marker -Quiet)) {
      throw "quic-remote-agent missing self-registration marker: $marker"
    }
  }

  $managerMain = Join-Path $root "cmd\quic-agent-manager\main.go"
  foreach ($marker in @(
    '-manager-url http://%s',
    '-public-url http://${AGENT_HOST}:18080',
    'go s.refreshHealthOnce()'
  )) {
    if (-not (Select-String -LiteralPath $managerMain -SimpleMatch $marker -Quiet)) {
      throw "quic-agent-manager install script missing auto-register marker: $marker"
    }
  }
  Write-Host "[OK] Agent install script and remote-agent self registration markers exist."
}

function Assert-AgentVersionSource {
  $agentMain = Join-Path $root "cmd\quic-remote-agent\main.go"
  if (-not (Select-String -LiteralPath $agentMain -SimpleMatch "const agentVersion = `"$expectedAgentVersion`"" -Quiet)) {
    throw "quic-remote-agent source version is not $expectedAgentVersion."
  }
  $app = Join-Path $gui "src\AppShellJmxV5.tsx"
  if (-not (Select-String -LiteralPath $app -SimpleMatch "EXPECTED_AGENT_VERSION = `"$expectedAgentVersion`"" -Quiet)) {
    throw "frontend EXPECTED_AGENT_VERSION is not $expectedAgentVersion."
  }
  Write-Host "[OK] Agent version source and frontend expected version are aligned: $expectedAgentVersion."
}

function Assert-SeedLoaderSafety {
  $seedMain = Join-Path $root "cmd\seed-loader\main.go"
  $seedTest = Join-Path $root "cmd\seed-loader\main_test.go"
  foreach ($marker in @(
    "redactSummaryForOutput",
    "AdminPassword = redactSecret",
    "Cookie = redactSecret",
    "AppAccountPassword = redactSecret"
  )) {
    if (-not (Select-String -LiteralPath $seedMain -SimpleMatch $marker -Quiet)) {
      throw "seed-loader missing summary secret redaction marker: $marker"
    }
  }
  if (-not (Select-String -LiteralPath $seedTest -SimpleMatch "TestWriteOutputsRedactsManagementSecrets" -Quiet)) {
    throw "seed-loader missing summary redaction test."
  }
  Write-Host "[OK] seed-loader summary redacts management secrets."
}

function Assert-BundleManifest {
  param([string]$ManifestPath)

  if (-not (Test-Path $ManifestPath)) {
    throw "bundle manifest not found: $ManifestPath"
  }
  $manifest = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
  $names = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "quic-remote-agent", "quic-agent-manager")
  if ($manifest.iperf3_bundled -eq $true) {
    $names += "iperf3"
  }
  foreach ($name in $names) {
    $file = Join-Path (Split-Path -Parent $ManifestPath) $name
    if (-not (Test-Path $file)) {
      throw "bundle file missing: $file"
    }
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    $expected = [string]$manifest.files.$name.sha256
    if ([string]::IsNullOrWhiteSpace($expected)) {
      throw "bundle manifest missing hash for $name"
    }
    if ($actual -ne $expected) {
      throw "bundle hash mismatch for $name. manifest=$expected actual=$actual"
    }
  }
  Write-Host "[OK] Linux bundle manifest hashes match bundle binaries."
}

function Assert-ManagerBundleInfo {
  param([string]$Url)

  if ([string]::IsNullOrWhiteSpace($Url)) {
    return
  }
  $base = $Url.TrimEnd("/")
  Write-Host "[check] Manager bundle info: $base/api/bundle/info"
  $resp = Invoke-WebRequest -UseBasicParsing -Uri "$base/api/bundle/info" -TimeoutSec 10
  $info = $resp.Content | ConvertFrom-Json
  if ($info.ok -ne $true) {
    throw "manager bundle info not ok: $($resp.Content)"
  }
  if (-not $info.bundle_manifest -or -not $info.bundle_manifest.files) {
    throw "manager bundle info has empty manifest. Restart manager after rebuilding bundle."
  }
  $agentHash = [string]$info.bundle_manifest.files.'quic-remote-agent'.sha256
  if ([string]::IsNullOrWhiteSpace($agentHash)) {
    throw "manager bundle info missing quic-remote-agent hash."
  }
  Write-Host "[OK] Manager bundle info has non-empty manifest. quic-remote-agent sha256=$agentHash"
}

function Assert-PortableDesktopPackage {
  $portableDir = Join-Path $root "dist\desktop-windows-amd64"
  if (-not (Test-Path $portableDir)) {
    Write-Host "[INFO] Portable desktop package not found yet: $portableDir"
    Write-Host "[INFO] Run scripts\build_desktop.ps1 to generate sdp_perfload.exe portable package."
    return
  }
  $required = @(
    "sdp_perfload.exe",
    "tools\quic-agent-manager.exe",
    "tools\quic-remote-agent.exe",
    "tools\quic-loader.exe",
    "tools\business-loader.exe",
    "tools\seed-loader.exe",
    "tools\wg-loader.exe",
    "result",
    "scripts",
    "config",
    "logs",
    "release-manifest.json"
  )
  foreach ($item in $required) {
    $path = Join-Path $portableDir $item
    if (-not (Test-Path $path)) {
      throw "portable desktop package missing: $path"
    }
  }
  Write-Host "[OK] Portable desktop package layout is valid: $portableDir"
}

function Assert-AcceptanceSmokeScript {
  $script = Join-Path $root "scripts\acceptance-smoke.ps1"
  $loginScript = Join-Path $root "scripts\verify-login-debug.ps1"
  if (-not (Test-Path $script)) {
    throw "acceptance smoke script missing: $script"
  }
  if (-not (Test-Path $loginScript)) {
    throw "login smoke script missing: $loginScript"
  }
  if (-not (Select-String -LiteralPath $script -SimpleMatch "verify-desktop-portable.ps1" -Quiet)) {
    throw "acceptance smoke script does not verify portable package"
  }
  if (-not (Select-String -LiteralPath $script -SimpleMatch "Ensure-ManagerRunning" -Quiet)) {
    throw "acceptance smoke script does not auto-start local manager"
  }
  if (-not (Select-String -LiteralPath $script -SimpleMatch "tools\quic-agent-manager.exe" -Quiet)) {
    throw "acceptance smoke script does not use portable manager binary"
  }
  if (-not (Select-String -LiteralPath $script -SimpleMatch "verify-login-debug.ps1" -Quiet)) {
    throw "acceptance smoke script does not call login smoke"
  }
  if (-not (Select-String -LiteralPath $loginScript -SimpleMatch "tools\quic-loader.exe" -Quiet)) {
    throw "login smoke script does not use portable tools\quic-loader.exe"
  }
  if (-not (Select-String -LiteralPath $loginScript -SimpleMatch "samples" -Quiet)) {
    throw "login smoke script does not resolve portable samples directory"
  }
  if (-not (Select-String -LiteralPath $script -SimpleMatch "/api/local-agent/ensure" -Quiet)) {
    throw "acceptance smoke script does not verify local agent startup"
  }
  Write-Host "[OK] Acceptance smoke script exists and covers package/runtime checks."
}

Step "Release source guards"
Assert-FrontendEntry
Assert-AgentVersionSource
Assert-AgentSelfRegistration
Assert-SeedLoaderSafety

Step "Frontend typecheck"
Push-Location $gui
try {
  & npm run typecheck
} finally {
  Pop-Location
}

Step "Windows Go binaries"
if (-not (Test-Path $GoExe)) {
  throw "Go not found: $GoExe"
}
$winOut = Join-Path $root "dist\windows-amd64"
[void](New-Item -ItemType Directory -Path $winOut -Force)
Push-Location $root
try {
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "quic-loader.exe") ./cmd/quic-loader
  if ($LASTEXITCODE -ne 0) { throw "go build quic-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "business-loader.exe") ./cmd/business-loader
  if ($LASTEXITCODE -ne 0) { throw "go build business-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "seed-loader.exe") ./cmd/seed-loader
  if ($LASTEXITCODE -ne 0) { throw "go build seed-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "wg-loader.exe") ./cmd/wg-loader
  if ($LASTEXITCODE -ne 0) { throw "go build wg-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "quic-remote-agent.exe") ./cmd/quic-remote-agent
  if ($LASTEXITCODE -ne 0) { throw "go build quic-remote-agent failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $winOut "quic-agent-manager.exe") ./cmd/quic-agent-manager
  if ($LASTEXITCODE -ne 0) { throw "go build quic-agent-manager failed with exit code $LASTEXITCODE" }
  $winIperfDir = Join-Path $root "tools\iperf3\windows-amd64"
  $winIperf = Join-Path $winIperfDir "iperf3.exe"
  if (Test-Path $winIperf) {
    Get-ChildItem -LiteralPath $winIperfDir -File | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $winOut $_.Name) -Force
    }
    Write-Host "[OK] Bundled Windows iperf3 runtime copied to $winOut"
  } else {
    Remove-Item -LiteralPath (Join-Path $winOut "iperf3.exe") -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $winOut "msys-2.0.dll") -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $winOut "msys-crypto-3.dll") -Force -ErrorAction SilentlyContinue
    Write-Host "[INFO] No bundled Windows iperf3 found at $winIperf; local tunnel test requires system iperf3 in PATH."
  }
} finally {
  Pop-Location
}
Write-Host "[OK] Windows binaries compiled to $winOut"

if (-not $SkipLinuxBundle) {
  Step "Linux remote bundle"
  & (Join-Path $root "build-linux-bundle.ps1") -GoExe $GoExe
  $manifest = Join-Path $root "dist\quic-remote-bundle-linux-amd64\manifest.json"
  Assert-BundleManifest -ManifestPath $manifest
  Get-Content -LiteralPath $manifest
}

if (-not [string]::IsNullOrWhiteSpace($ManagerUrl)) {
  Step "Manager bundle API"
  Assert-ManagerBundleInfo -Url $ManagerUrl
}

Step "Portable desktop package"
Assert-PortableDesktopPackage

Step "Acceptance smoke script"
Assert-AcceptanceSmokeScript

if ($RunLoginSmoke) {
  Step "Login chain smoke"
  & (Join-Path $PSScriptRoot "verify-login-debug.ps1") -HostName $SmokeHost -Port $SmokePort -CsvPath $SmokeCsv -GoExe $GoExe
}

Step "Release verification complete"
Write-Host "[OK] Frontend typecheck, Go binaries, and bundle verification passed."
