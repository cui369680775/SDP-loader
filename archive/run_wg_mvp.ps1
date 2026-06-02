$ErrorActionPreference = "Stop"

$goExe = "D:\Program Files\Go\bin\go.exe"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outputDir = "..\results\wg-mvp-$timestamp"

# Replace URL with a real business endpoint reachable through WireGuard route.
& $goExe run .\cmd\wg-loader\main.go `
  -url "https://10.0.0.10/health" `
  -method GET `
  -headers "Accept=application/json" `
  -duration 60s `
  -concurrency 50 `
  -timeout 10s `
  -insecure true `
  -output $outputDir

Write-Host "MVP WG done: $outputDir"
