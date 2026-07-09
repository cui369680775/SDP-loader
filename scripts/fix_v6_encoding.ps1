$ErrorActionPreference = "Stop"

$path = Join-Path (Split-Path -Parent $PSScriptRoot) "gui-modern\src\AppShellJmxV6.tsx"
$enc = [System.Text.UTF8Encoding]::new($false)
$text = [System.IO.File]::ReadAllText($path)

# Common broken suffixes introduced by mojibake writebacks.
$text = $text.Replace("?,", """,")
$text = $text.Replace("?;", """;")
$text = $text.Replace("?)", """)")
$text = $text.Replace("?}", """}")
$text = $text.Replace("?]", """]")

[System.IO.File]::WriteAllText($path, $text, $enc)
Write-Host "fixed:" $path
