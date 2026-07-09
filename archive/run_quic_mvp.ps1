$ErrorActionPreference = "Stop"

$goExe = "D:\Program Files\Go\bin\go.exe"
$baseOutput = "..\results\quic-mvp-" + (Get-Date -Format "yyyyMMdd-HHmmss")
New-Item -ItemType Directory -Path $baseOutput -Force | Out-Null

Write-Host "[1/2] auth_chain baseline..."
& $goExe run .\cmd\quic-loader\main.go `
  -host 192.168.91.249 `
  -port 60001 `
  -csv .\users-platform-password.csv `
  -public-key "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=" `
  -duration 60s `
  -concurrency 20 `
  -timeout 10s `
  -mode reuse_connection `
  -scenario auth_chain `
  -precheck true `
  -precheck-target 500 `
  -precheck-concurrency 20 `
  -insecure true `
  -output (Join-Path $baseOutput "01-auth-chain")

Write-Host "[2/2] full with accessPolicy guard..."
& $goExe run .\cmd\quic-loader\main.go `
  -host 192.168.91.249 `
  -port 60001 `
  -csv .\users-platform-password.csv `
  -public-key "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=" `
  -duration 60s `
  -concurrency 20 `
  -timeout 10s `
  -mode reuse_connection `
  -scenario full `
  -access-policy-rps 10 `
  -precheck true `
  -precheck-target 500 `
  -precheck-concurrency 20 `
  -insecure true `
  -output (Join-Path $baseOutput "02-full-ap-rps10")

Write-Host "MVP QUIC done: $baseOutput"
