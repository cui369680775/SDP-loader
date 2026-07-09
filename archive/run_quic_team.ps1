$ErrorActionPreference = "Stop"

$goExe = "D:\Program Files\Go\bin\go.exe"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outputDir = "..\results\quic-team-$timestamp"

& $goExe run .\cmd\quic-loader\main.go `
  -scenario-file .\quic-scenario.sample.json `
  -output $outputDir

Write-Host "done: $outputDir"
