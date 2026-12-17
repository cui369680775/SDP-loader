param(
  [string]$GoExe = "D:\Program Files\Go\bin\go.exe",
  [string]$GoOS = "linux",
  [string]$GoArch = "amd64",
  [string]$OutDir = ".\dist",
  # The bundle is also used for agent-only installs; that path does not need
  # the web GUI. Manager deployments must not skip it.
  [switch]$SkipWeb
)

$ErrorActionPreference = "Stop"

# Linux shell scripts must be LF without BOM. A CRLF shebang fails on Linux as
# bash\r, and "fixing" it after SHA256SUMS is generated breaks bundle verification.
# Normalize every .sh as it enters the bundle so the packaged checksum always
# matches the shipped bytes.
function Write-LinuxShellText {
  param([string]$Text, [string]$Destination)
  $content = $Text -replace "`r`n", "`n"
  [System.IO.File]::WriteAllText($Destination, $content, [System.Text.UTF8Encoding]::new($false))
}
function Write-LinuxShellFile {
  param([string]$Source, [string]$Destination)
  Write-LinuxShellText -Text ([System.IO.File]::ReadAllText($Source)) -Destination $Destination
}

if (-not (Test-Path $GoExe)) {
  throw "go not found: $GoExe"
}

$root = Split-Path -Parent $PSScriptRoot
$releaseVersionPath = Join-Path $root "release-version.json"
if (-not (Test-Path $releaseVersionPath)) {
  throw "Release version source not found: $releaseVersionPath"
}
$agentVersion = [string](([System.IO.File]::ReadAllText($releaseVersionPath) | ConvertFrom-Json).agent_version)
if ($agentVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw "release-version.json agent_version must be a semantic version, got: $agentVersion"
}
foreach ($binding in @(
  (Join-Path $root "cmd\quic-remote-agent\version_generated.go"),
  (Join-Path $root "cmd\quic-agent-manager\version_generated.go"),
  (Join-Path $root "gui-modern\src\releaseVersion.generated.ts")
)) {
  if (-not (Test-Path $binding) -or -not ((Get-Content -Raw -LiteralPath $binding) -match [regex]::Escape($agentVersion))) {
    throw "Version binding is stale or missing: $binding. Run scripts\build_desktop.ps1 to regenerate release bindings."
  }
}
# Bundle naming: sdp-agent-v<agent_version>-<goarch>, e.g. sdp-agent-v0.6.7-amd64.
# The version tracks release-version.json; the arch suffix tracks GoArch so
# arm64 builds produce sdp-agent-vX.Y.Z-arm64 automatically after unpacking.
$bundleLeaf = "sdp-agent-v$agentVersion-$GoArch"
$bundle = Join-Path $OutDir $bundleLeaf
$bundle = Join-Path $root $bundle

[void](New-Item -ItemType Directory -Path $bundle -Force)
[void](New-Item -ItemType Directory -Path (Join-Path $root ".gocache") -Force)

$env:CGO_ENABLED = "0"
$env:GOOS = $GoOS
$env:GOARCH = $GoArch
$env:GOCACHE = Join-Path $root ".gocache"

Push-Location $root
try {
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "quic-loader") .\cmd\quic-loader
  if ($LASTEXITCODE -ne 0) { throw "go build quic-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "business-loader") .\cmd\business-loader
  if ($LASTEXITCODE -ne 0) { throw "go build business-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "seed-loader") .\cmd\seed-loader
  if ($LASTEXITCODE -ne 0) { throw "go build seed-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "wg-loader") .\cmd\wg-loader
  if ($LASTEXITCODE -ne 0) { throw "go build wg-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "quic-remote-agent") .\cmd\quic-remote-agent
  if ($LASTEXITCODE -ne 0) { throw "go build quic-remote-agent failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "quic-agent-manager") .\cmd\quic-agent-manager
  if ($LASTEXITCODE -ne 0) { throw "go build quic-agent-manager failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "agentctl") .\cmd\agentctl
  if ($LASTEXITCODE -ne 0) { throw "go build agentctl failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "sdp-perf") .\cmd\sdp-perf
  if ($LASTEXITCODE -ne 0) { throw "go build sdp-perf failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -trimpath -ldflags="-s -w" -o (Join-Path $bundle "sdp-perf-mcp") .\cmd\sdp-perf-mcp
  if ($LASTEXITCODE -ne 0) { throw "go build sdp-perf-mcp failed with exit code $LASTEXITCODE" }

  # Web 模式的前端产物。Manager 用 -web-dir 指向这个目录，所以它必须和
  # quic-agent-manager 一起发布；只发二进制会得到一个打不开的服务。
  $webSource = Join-Path $root "gui-modern\dist"
  $webDest = Join-Path $bundle "web"
  if (Test-Path -LiteralPath $webDest) {
    Remove-Item -LiteralPath $webDest -Recurse -Force
  }
  if ($SkipWeb) {
    Write-Host "[SKIP] web GUI not bundled (-SkipWeb)"
  } elseif (Test-Path -LiteralPath (Join-Path $webSource "index.html")) {
    Copy-Item -LiteralPath $webSource -Destination $webDest -Recurse -Force
    Write-Host "[OK] Bundled web GUI: $webDest"
  } else {
    throw "web GUI not built: $webSource. Run 'npm run build' in gui-modern, or pass -SkipWeb for an agent-only bundle."
  }
  # 旧版本把 systemd unit 静态放进包里；现在由 install-manager.sh 生成。
  Remove-Item -LiteralPath (Join-Path $bundle "sdp-perf-manager.service") -Force -ErrorAction SilentlyContinue

  $iperfSource = Join-Path $root ("tools\iperf3\" + $GoOS + "-" + $GoArch + "\iperf3")
  $iperfBundled = $false
  if (Test-Path $iperfSource) {
    Copy-Item -LiteralPath $iperfSource -Destination (Join-Path $bundle "iperf3") -Force
    $iperfBundled = $true
  } else {
    Remove-Item -LiteralPath (Join-Path $bundle "iperf3") -Force -ErrorAction SilentlyContinue
  }

  $wireguardGoSource = Join-Path $root "tools\wireguard-go-linux-amd64"
  if (-not (Test-Path $wireguardGoSource)) {
    throw "Linux wireguard-go binary is required: $wireguardGoSource"
  }
  Copy-Item -LiteralPath $wireguardGoSource -Destination (Join-Path $bundle "wireguard-go") -Force

  $wireguardCompatBundleDir = Join-Path $bundle "assets\wireguard-compat"
  $wireguardCompatFiles = @(
    "wireguard-linux-compat-1.0.20220627.tar.xz",
    "build-wireguard-compat.sh",
    "check-wireguard-build-env.sh",
    "WIREGUARD-COMPAT.md"
  )
  [void](New-Item -ItemType Directory -Path $wireguardCompatBundleDir -Force)
  foreach ($compatName in $wireguardCompatFiles) {
    $compatSource = Join-Path $root ("tools\" + $compatName)
    if (-not (Test-Path $compatSource)) {
      throw "Offline WireGuard compat asset is required: $compatSource"
    }
    $compatDest = Join-Path $wireguardCompatBundleDir $compatName
    if ($compatName.EndsWith(".sh")) {
      Write-LinuxShellFile -Source $compatSource -Destination $compatDest
    } else {
      Copy-Item -LiteralPath $compatSource -Destination $compatDest -Force
    }
  }

  $categrafBundleDir = Join-Path $bundle "assets"
  [void](New-Item -ItemType Directory -Path $categrafBundleDir -Force)
  $categrafAssets = @(
    @{ Arch = "amd64"; Name = "categraf-v0.5.17-linux-amd64.tar.gz"; SHA256 = "012513eacc702359ab51352c96e2280be87b1fabe97b9a8ddd30f8b97ce0af03" },
    @{ Arch = "arm64"; Name = "categraf-v0.5.17-linux-arm64.tar.gz"; SHA256 = "3c89456043221020b99e418453e6a287e6e19d507cfa5d9fd84bd741cfb2a08e" }
  )
  foreach ($asset in $categrafAssets) {
    $source = Join-Path $root ("tools\categraf\linux-" + $asset.Arch + "\" + $asset.Name)
    if (-not (Test-Path $source)) {
      throw "Offline Categraf asset is required: $source. Release builds never download it from GitHub."
    }
    $actual = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $asset.SHA256) {
      throw "Offline Categraf asset SHA-256 mismatch for $($asset.Name): got $actual, expected $($asset.SHA256)"
    }
    Copy-Item -LiteralPath $source -Destination (Join-Path $categrafBundleDir $asset.Name) -Force
  }

  $rpmSourceDirs = @(
    (Join-Path $root "tools\linux-rpms"),
    (Join-Path $root "tools")
  )
  $rpmBundleDir = Join-Path $bundle "linux-rpms"
  $rpmBundled = @()
  foreach ($rpmSourceDir in $rpmSourceDirs) {
    if (Test-Path $rpmSourceDir) {
      [void](New-Item -ItemType Directory -Path $rpmBundleDir -Force)
      Get-ChildItem -LiteralPath $rpmSourceDir -Filter *.rpm -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $rpmBundleDir $_.Name) -Force
        if ($rpmBundled -notcontains $_.Name) {
          $rpmBundled += $_.Name
        }
      }
    }
  }
  if (-not $rpmBundled.Count) {
    Remove-Item -LiteralPath $rpmBundleDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  $builtAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss zzz")
  # Ship the sample user pools with the bundle so a freshly installed Agent
  # can serve the default pool straight from disk: the GUI hash-checks the
  # file and only re-pushes the CSV when it actually differs.
  $sampleBundled = @()
  $sampleBundleDir = Join-Path $bundle "samples"
  [void](New-Item -ItemType Directory -Path $sampleBundleDir -Force)
  foreach ($sampleName in @("users_base_info.csv", "users-platform-password.csv", "sample-users.csv", "sample-users-password.csv")) {
    $src = Join-Path (Join-Path $root "samples") $sampleName
    if (Test-Path $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $sampleBundleDir $sampleName) -Force
      $sampleBundled += ("samples\" + $sampleName)
    }
  }
  $manifest = [ordered]@{
    agent_version = $agentVersion
    bundle_revision = ""
    built_at = $builtAt
    goos = $GoOS
    goarch = $GoArch
    files = @{}
  }
  $manifest.iperf3_bundled = $iperfBundled
  $manifest.linux_rpms = $rpmBundled
  $manifest.samples = $sampleBundled
  $manifest.wireguard_compat = $wireguardCompatFiles | ForEach-Object { "assets\wireguard-compat\$_" }
  Write-LinuxShellFile -Source (Join-Path $root "scripts\install-agent.sh") -Destination (Join-Path $bundle "install-agent.sh")
  if (-not (Test-Path (Join-Path $root "scripts\install-manager.sh"))) {
    throw "manager installer missing: scripts\install-manager.sh"
  }
  Write-LinuxShellFile -Source (Join-Path $root "scripts\install-manager.sh") -Destination (Join-Path $bundle "install-manager.sh")
  $primaryLANIP = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.InterfaceAlias -notmatch 'tap|vpn|vmnet|virtual|wsl|loopback' } | Select-Object -First 1 -ExpandProperty IPAddress)
  if (-not $primaryLANIP) {
    $primaryLANIP = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1 -ExpandProperty IPAddress)
  }
  if (-not $primaryLANIP) { $primaryLANIP = "172.11.3.16" }
  # Web 模式默认启用 TLS（自签名证书），因此打包默认地址必须是 https。
  # 使用 -web-insecure 的部署可在安装 Agent 时用 --manager-url 指定 http。
  $defaultManagerUrl = "https://$primaryLANIP`:60443"
  if (Test-Path (Join-Path $root "scripts\install.sh")) {
    # Read as UTF-8 explicitly. Get-Content -Raw falls back to the system ANSI
    # code page under Windows PowerShell 5.1, which turns the Chinese help text
    # into mojibake and can break shell quoting: the packaged installer then
    # dies with "unexpected token (" and self-update exits 2.
    $installShContent = [System.IO.File]::ReadAllText((Join-Path $root "scripts\install.sh"))
    $installShContent = $installShContent -replace 'DEFAULT_MANAGER_URL=".*?"', "DEFAULT_MANAGER_URL=`"$defaultManagerUrl`""
    $installShContent = $installShContent -replace "`r`n", "`n"
    foreach ($marker in @("SDP 性能压测 Agent 离线一键部署", "usage_cn", "DEFAULT_MANAGER_URL=")) {
      if (-not $installShContent.Contains($marker)) {
        throw "Packaged install.sh lost UTF-8 content (missing marker: $marker); check the bundle build encoding"
      }
    }
    [System.IO.File]::WriteAllText((Join-Path $bundle "install.sh"), $installShContent, [System.Text.UTF8Encoding]::new($false))
  }
  if (Test-Path (Join-Path $root "scripts\uninstall.sh")) {
    Write-LinuxShellFile -Source (Join-Path $root "scripts\uninstall.sh") -Destination (Join-Path $bundle "uninstall.sh")
  }
  $runSh = @'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/remote-jobs"
chmod +x "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" "$ROOT/quic-remote-agent" "$ROOT/agentctl" "$ROOT/install-agent.sh"
if [ -f "$ROOT/iperf3" ]; then
  chmod +x "$ROOT/iperf3"
fi
CONFIG="${SDP_AGENT_CONFIG:-$ROOT/agent.yaml}"
if [ ! -f "$CONFIG" ]; then
  echo "Agent config not found: $CONFIG" >&2
  echo "Run: sudo ./install-agent.sh --manager-url <url> --mode reverse" >&2
  exit 4
fi
exec "$ROOT/quic-remote-agent" -config "$CONFIG"
'@
  Write-LinuxShellText -Text $runSh -Destination (Join-Path $bundle "run-agent.sh")

  $runMgr = @'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${SDP_MANAGER_PORT:-60443}"
BIND="${SDP_MANAGER_BIND:-0.0.0.0}"
mkdir -p "$ROOT/manager-data" "$ROOT/remote-jobs"
  chmod +x "$ROOT/quic-agent-manager" "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" "$ROOT/quic-remote-agent" "$ROOT/agentctl" "$ROOT/sdp-perf" "$ROOT/sdp-perf-mcp"
WEB_ARGS=()
if [ -d "$ROOT/web" ]; then
  WEB_ARGS=(-web -web-dir "$ROOT/web")
fi
if [ "${SDP_WEB_INSECURE:-0}" = "1" ]; then
  WEB_ARGS+=(-web-insecure)
fi
exec "$ROOT/quic-agent-manager" \
  -port "$PORT" -bind "$BIND" \
  "${WEB_ARGS[@]}" \
  -bundle-dir "$ROOT" \
  -work-dir "$ROOT/manager-data" \
  -store "$ROOT/manager-data/agents.json" \
  -history-store "$ROOT/manager-data/run-history.json" \
  -local-agent-bin "$ROOT/quic-remote-agent" \
  -local-loader-bin "$ROOT/quic-loader" \
  -local-business-loader-bin "$ROOT/business-loader" \
  -local-seed-loader-bin "$ROOT/seed-loader" \
  -mcp-bin "$ROOT/sdp-perf-mcp" \
  -local-work-dir "$ROOT/remote-jobs"
'@
  Write-LinuxShellText -Text $runMgr -Destination (Join-Path $bundle "run-manager.sh")

  $fileNames = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "quic-remote-agent", "quic-agent-manager", "agentctl", "sdp-perf", "sdp-perf-mcp", "install-agent.sh", "install-manager.sh", "install.sh", "uninstall.sh", "run-agent.sh", "run-manager.sh", "assets\categraf-v0.5.17-linux-amd64.tar.gz", "assets\categraf-v0.5.17-linux-arm64.tar.gz")
  if ($iperfBundled) {
    $fileNames += "iperf3"
  }
  $fileNames += "wireguard-go"
  foreach ($compatName in $wireguardCompatFiles) { $fileNames += ("assets\wireguard-compat\" + $compatName) }
  foreach ($rpmName in $rpmBundled) {
    $fileNames += ("linux-rpms\" + $rpmName)
  }
  # Samples join the manifest/SHA256SUMS so install-agent.sh can verify them,
  # but they stay out of $revisionFileNames: a pool edit must not look like a
  # new Agent release and trigger a self-update round.
  foreach ($sampleName in $sampleBundled) {
    $fileNames += $sampleName
  }
  foreach ($name in $fileNames) {
    $file = Join-Path $bundle $name
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    $item = Get-Item -LiteralPath $file
    $manifest.files[$name] = [ordered]@{
      size = $item.Length
      sha256 = $hash
    }
  }
  $assetFiles = Get-ChildItem -LiteralPath (Join-Path $bundle "assets") -Recurse -File
  $bundleFull = [System.IO.Path]::GetFullPath($bundle).TrimEnd("\", "/")
  $bundlePrefix = $bundleFull + [System.IO.Path]::DirectorySeparatorChar
  foreach ($asset in $assetFiles) {
    if (-not $asset.FullName.StartsWith($bundlePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "Bundle asset is outside bundle directory: $($asset.FullName)"
    }
    $relativePath = $asset.FullName.Substring($bundlePrefix.Length).Replace('\', '/')
    if ($manifest.files.Contains($relativePath)) { continue }
    $fileNames += $relativePath
  }
  $revisionFileNames = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "wireguard-go", "quic-remote-agent", "agentctl", "assets\categraf-v0.5.17-linux-amd64.tar.gz", "assets\categraf-v0.5.17-linux-arm64.tar.gz")
  if ($iperfBundled) {
    $revisionFileNames += "iperf3"
  }
  $fingerprintLines = @("agent_version=$agentVersion", "goos=$GoOS", "goarch=$GoArch")
  foreach ($name in ($revisionFileNames | Sort-Object)) {
    $entry = $manifest.files[$name]
    $fingerprintLines += "$name|$($entry.size)|$($entry.sha256.ToString().ToUpperInvariant())"
  }
  $fingerprintBytes = [System.Text.Encoding]::UTF8.GetBytes(($fingerprintLines -join "`n"))
  $fingerprintSHA = [System.Security.Cryptography.SHA256]::Create()
  try {
    $fingerprintHash = $fingerprintSHA.ComputeHash($fingerprintBytes)
    $manifest.bundle_revision = (([BitConverter]::ToString($fingerprintHash) -replace "-", "").ToLowerInvariant()).Substring(0, 32)
  } finally {
    $fingerprintSHA.Dispose()
  }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $bundle "manifest.json") -Encoding UTF8
	$fileNames = @($fileNames | Select-Object -Unique)
  $sumLines = @()
  foreach ($name in ($fileNames | Sort-Object)) {
    $sum = (Get-FileHash -LiteralPath (Join-Path $bundle $name) -Algorithm SHA256).Hash.ToLowerInvariant()
    $sumLines += "$sum  $($name.Replace('\', '/'))"
  }
  $manifestHash = (Get-FileHash -LiteralPath (Join-Path $bundle "manifest.json") -Algorithm SHA256).Hash.ToLowerInvariant()
  $sumLines += "$manifestHash  manifest.json"
  [System.IO.File]::WriteAllText((Join-Path $bundle "SHA256SUMS"), (($sumLines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
  Set-Content -LiteralPath (Join-Path $bundle "VERSION.txt") -Value "agent_version=$agentVersion`nbundle_revision=$($manifest.bundle_revision)`nbuilt_at=$builtAt`ngoos=$GoOS`ngoarch=$GoArch" -Encoding UTF8
  Set-Content -LiteralPath (Join-Path $bundle "README-AGENT.txt") -Value @"
QUIC Remote Agent Bundle

Required for QUIC control-layer pressure testing:
- quic-loader
- business-loader
- seed-loader
- wg-loader
- quic-remote-agent
- agentctl

Install without GUI after copying this directory:
sudo ./install-agent.sh --manager-url https://manager.example.com --mode reverse

The installer creates and enables this systemd service:
sdp-perf-agent.service

Service status and logs:
sudo systemctl status sdp-perf-agent --no-pager
sudo journalctl -u sdp-perf-agent -n 100 --no-pager
curl -fsS http://127.0.0.1:60442/health

If an interrupted test left old SDP namespaces behind, list them before deletion:
sudo ip netns list | awk '`$1 ~ /^sdp-client-/ {print `$1}'
Only after confirming no active client-pool task needs them, delete the listed namespaces:
sudo ip netns list | awk '`$1 ~ /^sdp-client-/ {print `$1}' | while read -r namespace; do sudo ip netns delete "`$namespace"; done

Change Manager later without reinstalling:
sudo agentctl manager set https://new-manager.example.com
sudo agentctl service restart

Required for WireGuard tunnel traffic testing:
- iperf3 is used by quic-remote-agent.
- If this bundle contains ./iperf3, it will be used automatically.
- Otherwise iperf3 must be installed and available in PATH on the Linux Agent.

Install iperf3 examples:
- CentOS/RHEL: yum install -y iperf3
- Ubuntu/Debian: apt-get update && apt-get install -y iperf3

Optional bundled iperf3 source path on Windows before packaging:
tools\iperf3\$GoOS-$GoArch\iperf3

Required bundled offline Categraf assets:
tools\categraf\linux-amd64\categraf-v0.5.17-linux-amd64.tar.gz
tools\categraf\linux-arm64\categraf-v0.5.17-linux-arm64.tar.gz
The release build verifies their SHA-256 values and copies them to assets/. Categraf deployment never downloads from GitHub at runtime.

Optional bundled offline RPMs before packaging:
tools\linux-rpms\*.rpm
tools\*.rpm
If wireguard-tools cannot be installed from yum/dnf, install.sh will try:
tools\linux-rpms\wireguard-tools-1.0.20210914-1.el8.x86_64.rpm

Start an iperf3 server on the tunnel peer:
iperf3 -s -p 5201

Manual UDP smoke:
iperf3 -J -u -b 100M -c <iperf3-server-ip> -p 5201 -t 30
"@ -Encoding UTF8


  $archiveName = "$bundleLeaf.tar.gz"
  $outArchive = Join-Path $OutDir $archiveName
  Remove-Item -LiteralPath (Join-Path $bundle $archiveName) -Force -ErrorAction SilentlyContinue
  Write-Host "Packaging offline tar.gz bundle: $outArchive"
  if (Test-Path $outArchive) {
    Remove-Item -LiteralPath $outArchive -Force -ErrorAction SilentlyContinue
  }
  & tar.exe -czf $outArchive -C $OutDir (Split-Path $bundle -Leaf)
  if (Test-Path $outArchive) {
    Write-Host "[OK] Packaged $archiveName ($([math]::Round((Get-Item $outArchive).Length/1MB, 2)) MB)"
  }
}
finally {
  Pop-Location
  Remove-Item Env:\GOOS -ErrorAction SilentlyContinue
  Remove-Item Env:\GOARCH -ErrorAction SilentlyContinue
  Remove-Item Env:\CGO_ENABLED -ErrorAction SilentlyContinue
  Remove-Item Env:\GOCACHE -ErrorAction SilentlyContinue
}

Write-Host "bundle ready: $bundle"

# 桌面版 Manager 用 -bundle-dir 指向 dist\desktop-windows-amd64\dist\<bundleLeaf>，
# 而不是这里刚生成的 dist\<bundleLeaf>。只跑本脚本时那份副本不会更新，页面就会
# 把已经升级过的 Agent 判成"构建过旧/安装包不一致"（实际是 Manager 端包旧）。
# 所以每次构建后同步一份过去，保证"谁在跑"和"谁在发"是同一个包。
$portableDist = Join-Path $root "dist\desktop-windows-amd64\dist"
if (Test-Path $portableDist) {
  $portableBundle = Join-Path $portableDist $bundleLeaf
  # Compare full paths, never the possibly relative $bundle: with
  # "-OutDir .\dist" the string carries a ".\" segment that
  # FileInfo.FullName does not, so the old Substring($bundle.Length) ate the
  # first character of every entry (install-agent.sh -> nstall-agent.sh).
  # The Manager then could not find the installer and silently served the
  # generated fallback, which drops --listen on re-install.
  $bundleFull = [System.IO.Path]::GetFullPath($bundle).TrimEnd("\", "/")
  $bundlePrefix = $bundleFull + [System.IO.Path]::DirectorySeparatorChar
  $portableFull = [System.IO.Path]::GetFullPath($portableBundle).TrimEnd("\", "/")
  $portablePrefix = $portableFull + [System.IO.Path]::DirectorySeparatorChar
  # Start from an empty copy: names mangled by the old bug would otherwise
  # survive beside the correct ones and keep being served.
  if (Test-Path -LiteralPath $portableFull) {
    Remove-Item -LiteralPath $portableFull -Recurse -Force
  }
  [void](New-Item -ItemType Directory -Path $portableBundle -Force)
  $sourceNames = @{}
  foreach ($file in (Get-ChildItem -LiteralPath $bundleFull -Recurse -File)) {
    if (-not $file.FullName.StartsWith($bundlePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "Bundle file is outside bundle directory: $($file.FullName)"
    }
    $relative = $file.FullName.Substring($bundlePrefix.Length)
    $sourceNames[$relative] = $true
    $target = Join-Path $portableBundle $relative
    [void](New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force)
    Copy-Item -LiteralPath $file.FullName -Destination $target -Force
  }
  foreach ($file in (Get-ChildItem -LiteralPath $portableFull -Recurse -File)) {
    $relative = $file.FullName.Substring($portablePrefix.Length)
    if (-not $sourceNames.ContainsKey($relative)) { Remove-Item -LiteralPath $file.FullName -Force }
  }
  if (Test-Path $outArchive) {
    Copy-Item -LiteralPath $outArchive -Destination (Join-Path $portableDist "$bundleLeaf.tar.gz") -Force
  }
  Write-Host "[OK] Synced portable desktop bundle: $portableBundle"
}
