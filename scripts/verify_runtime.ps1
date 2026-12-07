param(
  [string]$Manager = "http://127.0.0.1:60443"
)

$ErrorActionPreference = "Stop"

function Invoke-Json {
  param(
    [string]$Url,
    [string]$Method = "GET",
    [object]$Body = $null
  )
  $params = @{
    UseBasicParsing = $true
    Uri = $Url
    Method = $Method
    TimeoutSec = 10
  }
  if ($null -ne $Body) {
    $params.ContentType = "application/json"
    $params.Body = ($Body | ConvertTo-Json -Depth 20)
  }
  $resp = Invoke-WebRequest @params
  return $resp.Content | ConvertFrom-Json
}

$managerBase = $Manager.TrimEnd("/")
Write-Host "[check] Manager health: $managerBase/api/health"
$health = Invoke-Json "$managerBase/api/health"
if ($health.status -ne "ok") {
  throw "Manager health failed: $($health | ConvertTo-Json -Compress)"
}

Write-Host "[check] Refresh Agent status"
Invoke-Json "$managerBase/api/agent/refresh" | Out-Null

Write-Host "[check] Agent list"
$list = Invoke-Json "$managerBase/api/agent/list"
$agents = @($list.agents)
$baseUrls = @{}
foreach ($agent in $agents) {
  $base = [string]$agent.base_url
  if ([string]::IsNullOrWhiteSpace($base)) {
    throw "Agent has empty base_url: $($agent | ConvertTo-Json -Compress)"
  }
  if ($baseUrls.ContainsKey($base)) {
    throw "Duplicate Agent base_url found: $base"
  }
  $baseUrls[$base] = $true
  Write-Host ("  - {0} {1} {2}" -f $agent.id, $agent.status, $agent.base_url)
}

Write-Host "[check] Ensure local Agent"
$local = Invoke-Json "$managerBase/api/local-agent/ensure" "POST"
if (-not $local.base_url) {
  throw "Local Agent ensure did not return base_url"
}

Write-Host "[check] Local Agent health through Manager proxy"
$proxy = Invoke-Json "$managerBase/api/agent/proxy" "POST" @{
  target_url = "$($local.base_url.TrimEnd('/'))/health"
  method = "GET"
  headers = @{}
  body = ""
}
if ($proxy.ok -ne $true) {
  throw "Local Agent proxy health failed: $($proxy | ConvertTo-Json -Compress)"
}

Write-Host "[OK] Runtime verification passed."
