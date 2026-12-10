param(
  [string]$HostName = "192.168.91.249",
  [int]$Port = 60001,
  [string]$CsvPath = "users-platform-password.csv",
  [string]$GoExe = "D:\Program Files\Go\bin\go.exe",
  [string]$LoaderExe = "",
  [string]$OutputRoot = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
[void](New-Item -ItemType Directory -Path (Join-Path $root ".gocache") -Force)
$env:GOCACHE = Join-Path $root ".gocache"
if ([string]::IsNullOrWhiteSpace($LoaderExe)) {
  $portableLoader = Join-Path $root "tools\quic-loader.exe"
  if (Test-Path $portableLoader) {
    $LoaderExe = $portableLoader
  } else {
    $LoaderExe = Join-Path $root "bin\quic-loader.exe"
  }
}
if ([string]::IsNullOrWhiteSpace($OutputRoot)) {
  $portableResult = Join-Path $root "result"
  if (Test-Path $portableResult) {
    $OutputRoot = Join-Path $portableResult "smoke-login-debug"
  } else {
    $OutputRoot = Join-Path $root "results\smoke-login-debug"
  }
}

if (-not (Test-Path $CsvPath)) {
  foreach ($candidate in @(
    (Join-Path $root $CsvPath),
    (Join-Path (Join-Path $root "samples") $CsvPath)
  )) {
    if (Test-Path $candidate) {
      $CsvPath = $candidate
      break
    }
  }
}
if (-not (Test-Path $CsvPath)) {
  throw "CSV not found: $CsvPath"
}

if (-not (Test-Path $LoaderExe)) {
  if (-not (Test-Path $GoExe)) {
    throw "quic-loader.exe not found and Go not found: $GoExe"
  }
  Push-Location $root
  try {
    & $GoExe build -buildvcs=false -o $LoaderExe ./cmd/quic-loader
    if ($LASTEXITCODE -ne 0) {
      throw "go build quic-loader failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

[void](New-Item -ItemType Directory -Path $OutputRoot -Force)
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$scenarioPath = Join-Path $OutputRoot "scenario-login-debug-$stamp.json"
$runOutput = Join-Path $OutputRoot "run-$stamp"

$scenario = [ordered]@{
  host = $HostName
  port = $Port
  duration = "1s"
  iterations = 1
  concurrency = 1
  timeout = "10s"
  mode = "reuse_connection"
  scenario = "full"
  insecure = $true
  precheck = $false
  scenarioRef = "login_debug"
  interfaces = @(
    [ordered]@{
      name = "authInfo"
      method = "POST"
      path = "/controller/authn/authInfo"
      body = '{"riskData":{"ipPrivate":"${ipPrivate}","ipController":"${IP}:${ControllerPort}","ipPublic":"${ipPublic}","userId":"${username}","agentVersion":"${agentVersion}","devId":"${devId}"},"extData":{"sessionId":"${sessionId}"}}'
      extract = @{}
    },
    [ordered]@{
      name = "mfa"
      method = "POST"
      path = "/controller/authn/mfa"
      body = '{"riskData":{"ipPrivate":"${ipPrivate}","ipController":"${IP}:${ControllerPort}","ipPublic":"${ipPublic}","userId":"${username}","agentVersion":"${agentVersion}","devId":"${devId}"},"extData":{"authType":"${authType}","sessionId":"${sessionId}","token":"","principal":"${username}"}}'
      extract = @{ preTicket = '$.data.content.preTicket' }
    },
    [ordered]@{
      name = "login"
      method = "POST"
      path = "/controller/authn/login"
      body = '{"extData":{"token":"","isSecondAuth":${isSecondAuth},"authn":{"authType":"${authType}","preTicket":"${preTicket}","credentials":{"code":"${code}"}},"devInfoExt":{"cpuArchitecture":"${cpuArchitecture}","brandName":"${brandName}","brandModel":"${brandModel}"}},"riskData":{"ipPrivate":"${ipPrivate}","ipController":"${IP}:${ControllerPort}","ipPublic":"${ipPublic}","userId":"${username}","agentVersion":"${agentVersion}","devId":"${devId}"}}'
      extract = @{ token = '$.data.token' }
    }
  )
  scenarios = @(
    [ordered]@{
      name = "login_debug"
      steps = @(
        [ordered]@{ interface = "authInfo"; alias = "authInfo_1"; dependsOn = @(); variableBindings = @() },
        [ordered]@{ interface = "mfa"; alias = "mfa_2"; dependsOn = @("authInfo_1"); variableBindings = @() },
        [ordered]@{
          interface = "login"
          alias = "login_3"
          dependsOn = @("mfa_2")
          variableBindings = @(
            [ordered]@{ from = "mfa_2.preTicket"; to = "preTicket" }
          )
        }
      )
    }
  )
}

$scenario | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $scenarioPath -Encoding UTF8

Write-Host "[check] Login debug smoke"
Write-Host "  host=$HostName port=$Port csv=$CsvPath"
Write-Host "  scenario=$scenarioPath"

$args = @(
  "-host=$HostName",
  "-port=$Port",
  "-csv=$CsvPath",
  "-duration=1s",
  "-iterations=1",
  "-concurrency=1",
  "-timeout=10s",
  "-mode=reuse_connection",
  "-scenario=full",
  "-insecure=true",
  "-precheck=false",
  "-scenario-file=$scenarioPath",
  "-output=$runOutput"
)

$combined = & $LoaderExe @args 2>&1
$exitCode = $LASTEXITCODE
$combined | ForEach-Object { Write-Host $_ }
if ($exitCode -ne 0) {
  throw "login debug smoke failed with exit code $exitCode"
}

$text = ($combined | Out-String)
foreach ($marker in @(
  "[debug] step=authInfo_1 ok",
  "[debug] step=mfa_2 ok",
  "[debug] extract preTicket=",
  "[debug] step=login_3 ok",
  "[debug] extract token="
)) {
  if (-not $text.Contains($marker)) {
    throw "login debug smoke missing marker: $marker"
  }
}

$summary = Join-Path $runOutput "summary.json"
if (-not (Test-Path $summary)) {
  throw "summary not found: $summary"
}
Write-Host "[OK] Login debug smoke passed. output=$runOutput"
