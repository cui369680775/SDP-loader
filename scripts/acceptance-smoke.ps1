param(
  [string]$ManagerUrl = "http://127.0.0.1:60443",
  [string]$PackageDir = "",
  [switch]$SkipLocalAgent,
  [switch]$SkipLoginSmoke,
  [string]$SmokeHost = "192.168.91.249",
  [int]$SmokePort = 60001,
  [string]$SmokeCsv = "users-platform-password.csv",
  [string]$GoExe = "D:\Program Files\Go\bin\go.exe"
)

$ErrorActionPreference = "Stop"

function Step($name) {
  Write-Host ""
  Write-Host "== $name =="
}

function Assert-HttpOk($url, $method = "GET") {
  $resp = Invoke-WebRequest -UseBasicParsing -Method $method -Uri $url -TimeoutSec 8
  if ($resp.StatusCode -lt 200 -or $resp.StatusCode -ge 300) {
    throw "$url returned HTTP $($resp.StatusCode)"
  }
  return $resp
}

function Find-VersionedBundleDirHelper {
  param([string]$BaseDir)
  $dist = Join-Path $BaseDir "dist"
  $found = Get-ChildItem -LiteralPath $dist -Directory -Filter "sdp-agent-v*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($found) { return $found.FullName }
  $legacy = Join-Path $dist "quic-remote-bundle-linux-amd64"
  if (Test-Path $legacy) { return $legacy }
  return $null
}

function Resolve-PackageDir {
  if (-not [string]::IsNullOrWhiteSpace($PackageDir)) {
    return (Resolve-Path -LiteralPath $PackageDir).Path
  }
  $root = Split-Path -Parent $PSScriptRoot
  if (Test-Path (Join-Path $root "sdp_perfload.exe")) {
    return $root
  }
  return (Resolve-Path -LiteralPath (Join-Path $root "dist\desktop-windows-amd64")).Path
}

function Ensure-ManagerRunning($packageRoot, $base) {
  try {
    Assert-HttpOk "$base/api/health" | Out-Null
    Write-Host "[OK] manager already running: $base"
    return $null
  } catch {
    if ($base -notmatch "127\.0\.0\.1|localhost|\[::1\]") {
      throw
    }
  }

  $uri = [Uri]$base
  $port = if ($uri.Port -gt 0) { $uri.Port } else { 60443 }
  $manager = Join-Path $packageRoot "tools\quic-agent-manager.exe"
  $agent = Join-Path $packageRoot "tools\quic-remote-agent.exe"
  $loader = Join-Path $packageRoot "tools\quic-loader.exe"
  $businessLoader = Join-Path $packageRoot "tools\business-loader.exe"
  $seedLoader = Join-Path $packageRoot "tools\seed-loader.exe"
  $workDir = Join-Path $packageRoot "result\remote-jobs"
  [void](New-Item -ItemType Directory -Path $workDir -Force)
  $args = @(
    "-port", [string]$port,
    "-local-agent-bin", $agent,
    "-local-loader-bin", $loader,
    "-local-business-loader-bin", $businessLoader,
    "-local-seed-loader-bin", $seedLoader,
    "-local-work-dir", $workDir,
    "-bundle-dir", (Find-VersionedBundleDirHelper $packageRoot)
  )
  $proc = Start-Process -FilePath $manager -ArgumentList $args -WorkingDirectory $packageRoot -WindowStyle Hidden -PassThru
  for ($i = 0; $i -lt 10; $i += 1) {
    Start-Sleep -Milliseconds 700
    try {
      Assert-HttpOk "$base/api/health" | Out-Null
      Write-Host "[OK] manager started: $base"
      return $proc
    } catch {
      if ($i -eq 9) {
        throw
      }
    }
  }
  return $proc
}

Step "Portable package layout"
$resolvedPackageDir = Resolve-PackageDir
$verifyPortable = Join-Path $PSScriptRoot "verify-desktop-portable.ps1"
& $verifyPortable -PackageDir $resolvedPackageDir

Step "Manager health"
$base = $ManagerUrl.TrimEnd("/")
$startedManager = Ensure-ManagerRunning $resolvedPackageDir $base
try {
  Step "Agent refresh"
  Assert-HttpOk "$base/api/agent/refresh" | Out-Null
  $agentsResp = Assert-HttpOk "$base/api/agent/list"
  $agents = ($agentsResp.Content | ConvertFrom-Json).agents
  $online = @($agents | Where-Object { $_.status -eq "online" })
  Write-Host "[OK] agents total=$(@($agents).Count), online=$($online.Count)"

  if (-not $SkipLocalAgent) {
    Step "Local agent auto start"
    $ensure = Assert-HttpOk "$base/api/local-agent/ensure" "POST"
    $local = $ensure.Content | ConvertFrom-Json
    if (-not $local.base_url) {
      throw "local-agent ensure did not return base_url"
    }
    Write-Host "[OK] local agent: $($local.base_url)"
  }

  if (-not $SkipLoginSmoke) {
    Step "Login chain smoke"
    $verifyLogin = Join-Path $PSScriptRoot "verify-login-debug.ps1"
    & $verifyLogin -HostName $SmokeHost -Port $SmokePort -CsvPath $SmokeCsv -GoExe $GoExe
  }

  Step "Acceptance result"
  Write-Host "[OK] acceptance smoke completed."
} finally {
  if ($startedManager -and -not $startedManager.HasExited) {
    Stop-Process -Id $startedManager.Id -Force
    Write-Host "[OK] stopped smoke manager process: $($startedManager.Id)"
  }
}
