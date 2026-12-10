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
$releaseVersionPath = Join-Path $root "release-version.json"
if (-not (Test-Path $releaseVersionPath)) {
  throw "Release version source not found: $releaseVersionPath"
}
$expectedAgentVersion = [string](([System.IO.File]::ReadAllText($releaseVersionPath) | ConvertFrom-Json).agent_version)
if ($expectedAgentVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw "release-version.json agent_version must be a semantic version, got: $expectedAgentVersion"
}
$guiPackagePath = Join-Path $gui "package.json"
$expectedGuiVersion = [string](([System.IO.File]::ReadAllText($guiPackagePath) | ConvertFrom-Json).version)
if ($expectedGuiVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw "gui-modern/package.json version must be a semantic version, got: $expectedGuiVersion"
}
$goCache = Join-Path $root ".gocache"
[void](New-Item -ItemType Directory -Path $goCache -Force)
$env:GOCACHE = $goCache

function Step($name) {
  Write-Host ""
  Write-Host "== $name =="
}

function Get-FrontendAppSource {
  $paths = @(
    (Join-Path $gui "src\AppShellJmxV5.tsx"),
    (Join-Path $gui "src\AppShellJmxV5.split-recovered.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Legacy.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Shared.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Context.tsx"),
    (Join-Path $gui "src\AppShellJmxV5BaseController.tsx"),
    (Join-Path $gui "src\AppShellJmxV5SetupController.tsx"),
    (Join-Path $gui "src\AppShellJmxV5ExecutionController.tsx"),
    (Join-Path $gui "src\AppShellJmxV5ResultController.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Controller.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Layout.tsx"),
    (Join-Path $gui "src\AppShellJmxV5ContentA.tsx"),
    (Join-Path $gui "src\AppShellJmxV5ContentB.tsx"),
    (Join-Path $gui "src\AppShellJmxV5ContentC.tsx"),
    (Join-Path $gui "src\AppShellJmxV5Overlays.tsx")
  ) | Where-Object { Test-Path $_ }
  return ($paths | ForEach-Object { [System.IO.File]::ReadAllText($_) }) -join "`n"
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
  $appSource = Get-FrontendAppSource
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
    "客户端池内业务执行",
    "agent-summary-grid",
    "agent-table",
    "环境自检",
    "jumpToReadinessTarget",
    "HISTORY_BASELINE_KEY",
    "history-summary-grid",
    "setHistoryBaseline",
    "exportHistoryCompareMarkdown",
    "exportMarkdownReport",
    "copyMarkdownReport",
    "report-summary-grid",
    "打印/PDF"
  )) {
    if (-not $appSource.Contains($marker)) {
      throw "Active AppShell source missing required marker: $marker"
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
  $agentSource = ""
  foreach ($name in @("startup.go", "server.go", "selfupdate.go")) {
    $agentSource += (Get-Content -Raw -LiteralPath (Join-Path $root "cmd\quic-remote-agent\$name")) + "`n"
  }
  foreach ($marker in @(
    '"manager-url"',
    "startManagerRegistrationLoop",
    "/api/agent/register",
    "startReverseSession"
  )) {
    if (-not $agentSource.Contains($marker)) {
      throw "quic-remote-agent missing self-registration marker: $marker"
    }
  }

  $managerSource = ""
  foreach ($path in @(
    (Join-Path $root "cmd\quic-agent-manager\main.go"),
    (Join-Path $root "cmd\quic-agent-manager\routes_agent.go"),
    (Join-Path $root "scripts\install-agent.sh"),
    (Join-Path $root "scripts\install.sh")
  )) {
    $managerSource += (Get-Content -Raw -LiteralPath $path) + "`n"
  }
  foreach ($marker in @(
    'install-agent.sh',
    'agentctl',
    'SDP_AGENT_MODE',
    '/api/agent/session/poll'
  )) {
    if (-not $managerSource.Contains($marker)) {
      throw "quic-agent-manager install script missing auto-register marker: $marker"
    }
  }
  Write-Host "[OK] Agent install script and remote-agent self registration markers exist."
}

function Assert-AgentVersionSource {
  $bindings = @(
    (Join-Path $root "cmd\quic-remote-agent\version_generated.go"),
    (Join-Path $root "cmd\quic-agent-manager\version_generated.go"),
    (Join-Path $gui "src\releaseVersion.generated.ts")
  )
  foreach ($binding in $bindings) {
    if (-not (Test-Path $binding) -or -not ((Get-Content -Raw -LiteralPath $binding) -match [regex]::Escape($expectedAgentVersion))) {
      throw "version binding is missing or stale: $binding (expected $expectedAgentVersion)"
    }
  }
  $appSource = Get-FrontendAppSource
  if (-not $appSource.Contains('from "./releaseVersion.generated"')) {
    throw "frontend does not import the generated release version."
  }
  if (-not (Select-String -LiteralPath (Join-Path $gui "src\releaseVersion.generated.ts") -SimpleMatch "APP_VERSION_LABEL = `"v$expectedGuiVersion`"" -Quiet)) {
    throw "frontend GUI version binding is stale; expected v$expectedGuiVersion."
  }
  Write-Host "[OK] Agent, Manager, and frontend use release-version.json: $expectedAgentVersion."
}

function Assert-LicensePublicKeySource {
  $publicKeyPath = Join-Path $root "license-public-key.txt"
  $bindingPath = Join-Path $root "internal\license\publickey_generated.go"
  if (-not (Test-Path $publicKeyPath)) {
    throw "license-public-key.txt is missing; licenses would be unverifiable."
  }
  $key = (Get-Content -Raw -LiteralPath $publicKeyPath).Trim()
  if (-not $key) {
    throw "license-public-key.txt is empty."
  }
  $expectation = "const EmbeddedPublicKeyBase64 = `"$key`""
  if (-not (Test-Path $bindingPath) -or -not ((Get-Content -Raw -LiteralPath $bindingPath) -match [regex]::Escape($expectation))) {
    throw "license public key binding is missing or stale: $bindingPath (run scripts/build_desktop.ps1)."
  }
  Write-Host "[OK] License public key binding matches license-public-key.txt."
}

# Signing keys under dist are how a staging folder turns into a leaked
# signing capability: whoever receives the release could mint licenses.
function Assert-NoSigningKeyInDist {
  $distDir = Join-Path $root "dist"
  if (-not (Test-Path $distDir)) {
    return
  }
  $leaked = @(Get-ChildItem -Path $distDir -Recurse -File -Filter "license-*.key" -ErrorAction SilentlyContinue)
  if ($leaked.Count -gt 0) {
    $names = ($leaked | ForEach-Object { $_.FullName }) -join "; "
    throw "license signing key found in the release staging area (delete it and keep only the root copy): $names"
  }
  Write-Host "[OK] No license signing key material under dist."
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
  if ([string]$manifest.agent_version -ne $expectedAgentVersion) {
    throw "bundle manifest agent_version is $($manifest.agent_version), expected $expectedAgentVersion"
  }
  $names = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "quic-remote-agent", "quic-agent-manager", "agentctl", "sdp-perf", "install-agent.sh")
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
  $bundleDir = Split-Path -Parent $ManifestPath
  if (-not (Test-Path -LiteralPath (Join-Path $bundleDir "SHA256SUMS"))) {
    throw "bundle SHA256SUMS not found: $bundleDir"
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
  if ([string]$info.bundle_version -ne $expectedAgentVersion -or [string]$info.bundle_manifest.agent_version -ne $expectedAgentVersion) {
    throw "manager bundle version mismatch. bundle_version=$($info.bundle_version), manifest.agent_version=$($info.bundle_manifest.agent_version), expected=$expectedAgentVersion"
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
    "tools\agentctl.exe",
    "tools\sdp-perf.exe",
    "tools\quic-loader.exe",
    "tools\business-loader.exe",
    "tools\seed-loader.exe",
    "tools\wg-loader.exe",
    "result",
    "scripts",
    "config",
    "logs",
    "install-linux.sh",
    "uninstall-linux.sh",
    "release-manifest.json"
  )
  foreach ($item in $required) {
    $path = Join-Path $portableDir $item
    if (-not (Test-Path $path)) {
      throw "portable desktop package missing: $path"
    }
  }
  # One package carries both modes: the Linux web bundle must be inside it.
  $linuxBundles = @(Get-ChildItem -LiteralPath (Join-Path $portableDir "dist") -Directory -Filter "sdp-agent-v*-amd64" -ErrorAction SilentlyContinue)
  if (-not $linuxBundles.Count) {
    throw "portable desktop package has no Linux bundle under dist (expected sdp-agent-v*-amd64)"
  }
  foreach ($bundle in $linuxBundles) {
    foreach ($relative in @("install-manager.sh", "uninstall.sh", "web\index.html", "manifest.json")) {
      if (-not (Test-Path (Join-Path $bundle.FullName $relative))) {
        throw "portable Linux bundle missing: $($bundle.Name)\$relative"
      }
    }
  }
  $releaseManifest = Get-Content -Raw -LiteralPath (Join-Path $portableDir "release-manifest.json") | ConvertFrom-Json
  if ([string]$releaseManifest.expected_agent_version -ne $expectedAgentVersion) {
    throw "portable release manifest expected_agent_version is $($releaseManifest.expected_agent_version), expected $expectedAgentVersion"
  }
  if ([string]$releaseManifest.expected_gui_version -ne $expectedGuiVersion) {
    throw "portable release manifest expected_gui_version is $($releaseManifest.expected_gui_version), expected $expectedGuiVersion"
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
Assert-LicensePublicKeySource
Assert-NoSigningKeyInDist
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
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "quic-loader.exe") ./cmd/quic-loader
  if ($LASTEXITCODE -ne 0) { throw "go build quic-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "business-loader.exe") ./cmd/business-loader
  if ($LASTEXITCODE -ne 0) { throw "go build business-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "seed-loader.exe") ./cmd/seed-loader
  if ($LASTEXITCODE -ne 0) { throw "go build seed-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "wg-loader.exe") ./cmd/wg-loader
  if ($LASTEXITCODE -ne 0) { throw "go build wg-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "quic-remote-agent.exe") ./cmd/quic-remote-agent
  if ($LASTEXITCODE -ne 0) { throw "go build quic-remote-agent failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "quic-agent-manager.exe") ./cmd/quic-agent-manager
  if ($LASTEXITCODE -ne 0) { throw "go build quic-agent-manager failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "agentctl.exe") ./cmd/agentctl
  if ($LASTEXITCODE -ne 0) { throw "go build agentctl failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $winOut "sdp-perf.exe") ./cmd/sdp-perf
  if ($LASTEXITCODE -ne 0) { throw "go build sdp-perf failed with exit code $LASTEXITCODE" }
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
  # The Linux bundle now embeds the web GUI; build it when this checkout has no
  # frontend dist yet. An existing dist is reused so verification does not
  # overwrite the web assets produced by the release build.
  if (-not (Test-Path (Join-Path $gui "dist\index.html"))) {
    Step "Frontend build for web bundle"
    Push-Location $gui
    try {
      & npm run build
      if ($LASTEXITCODE -ne 0) { throw "Frontend build failed with exit code $LASTEXITCODE" }
    } finally {
      Pop-Location
    }
  }
  & (Join-Path $root "scripts\build-linux-bundle.ps1") -GoExe $GoExe
  $bundleLeaf = "sdp-agent-v$expectedAgentVersion-amd64"
  $manifest = Join-Path $root "dist\$bundleLeaf\manifest.json"
  if (-not (Test-Path $manifest)) {
    $manifest = Join-Path $root "dist\quic-remote-bundle-linux-amd64\manifest.json"
  }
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
