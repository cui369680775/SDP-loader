$ErrorActionPreference = "Stop"

$goExe = "D:\Program Files\Go\bin\go.exe"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outputDir = "..\results\quic-loader-full-aprps-$timestamp"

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
  -output $outputDir

Write-Host "full done: $outputDir"
