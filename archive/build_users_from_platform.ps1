$ErrorActionPreference = "Stop"

$dst = ".\users-platform-password.csv"

$srcFile = Get-ChildItem -LiteralPath "C:\Users\Administrator\Desktop" -Filter "*20260420180514*.csv" |
    Select-Object -First 1
if ($null -eq $srcFile) {
    throw "source csv not found on Desktop with pattern *20260420180514*.csv"
}
$src = $srcFile.FullName

$lines = Get-Content -LiteralPath $src -Encoding Default
if ($lines.Count -lt 2) {
    throw "source csv has no data rows"
}

# Source export may contain duplicate column names, so we parse with fixed synthetic headers.
$headers = @(
    "col1","col2","col3","col4","col5","col6","col7","col8","col9","col10","col11","col12","col13","col14","col15","col16"
)
$rows = $lines | Select-Object -Skip 1 | ConvertFrom-Csv -Header $headers

$out = @()
foreach ($r in $rows) {
    # First column is account in the source export.
    $u = [string]$r.col1
    if ([string]::IsNullOrWhiteSpace($u)) {
        continue
    }

    $devID = "dev-$u"
    $m1 = (Get-Random -Minimum 0 -Maximum 256)
    $m2 = (Get-Random -Minimum 0 -Maximum 256)
    $m3 = (Get-Random -Minimum 0 -Maximum 256)
    $mac = ("02:00:00:{0}:{1}:{2}" -f $m1.ToString("X2"), $m2.ToString("X2"), $m3.ToString("X2"))

    $out += [pscustomobject]@{
        username        = $u
        ipPrivate       = "192.168.1.10"
        ipPublic        = "1.2.3.4"
        agentVersion    = "1.0.0"
        devId           = $devID
        osVersion       = "10"
        osName          = "Windows"
        os              = "windows"
        devType         = "pc"
        devName         = "demo-pc"
        brand           = "demo"
        isRoot          = "0"
        mac             = $mac
        authType        = "PASSWORD"
        isSecondAuth    = "0"
        code            = "Trusfort@20151010"
        cpuArchitecture = "x86_64"
        brandName       = "demo-brand"
        brandModel      = "demo-model"
        osTypeDetails   = "windows"
    }
}

$out = $out | Sort-Object username -Unique
$out | Export-Csv -LiteralPath $dst -NoTypeInformation -Encoding UTF8
Write-Host ("WROTE=" + $out.Count)
Get-Content -LiteralPath $dst -TotalCount 4
