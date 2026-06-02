param(
  [string]$ManagerUrl = "http://127.0.0.1:18081",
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

Step "Portable package layout"
$verifyPortable = Join-Path $PSScriptRoot "verify-desktop-portable.ps1"
if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  & $verifyPortable
} else {
  & $verifyPortable -PackageDir $PackageDir
}

Step "Manager health"
$base = $ManagerUrl.TrimEnd("/")
Assert-HttpOk "$base/api/health" | Out-Null
Write-Host "[OK] manager: $base"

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
