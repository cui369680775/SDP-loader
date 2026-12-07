<#
.SYNOPSIS
    Agent 反向通道自检：Manager 存活、六端在线状态、公网中转端口可达性。

.DESCRIPTION
    背景：GUI 与被测网段（10.19.174.x / 10.19.214.x）不通，所有压测与诊断只能走
    Agent 反向通道。反向通道的入口是公网中转（历史地址 http://1.203.158.118:10025）。

    中转端口一旦关闭，典型表现是「六端同时 offline，last_seen 全部停在同一个时刻」，
    而不是某一台异常。此时重启 Agent、重装 Agent、清客户端池都不会有用。
    先跑本脚本，可以直接把「Agent 坏了」和「通道断了」区分开。

.PARAMETER ManagerUrl
    Manager 地址，默认本机 60443。

.PARAMETER RelayHost
    公网中转主机，默认 1.203.158.118。

.PARAMETER RelayPort
    公网中转端口，默认 10025。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\check-agent-channel.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\check-agent-channel.ps1 -RelayHost 1.2.3.4 -RelayPort 10025
#>
param(
    [string]$ManagerUrl = 'http://127.0.0.1:60443',
    [string]$RelayHost = '1.203.158.118',
    [int]$RelayPort = 10025,
    [int]$TimeoutMs = 4000
)

$ErrorActionPreference = 'Continue'
$fail = 0

function Test-TcpPort {
    param([string]$HostName, [int]$Port, [int]$Timeout)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($Timeout)) { return 'timeout' }
        $client.EndConnect($async)
        return 'open'
    } catch {
        return 'refused'
    } finally {
        $client.Close()
    }
}

Write-Output '=== 1. Manager ==='
$agents = $null
try {
    $resp = Invoke-RestMethod -Uri ($ManagerUrl + '/api/agent/list') -TimeoutSec 10
    $agents = $resp.agents
    $online = @($agents | Where-Object { $_.status -eq 'online' }).Count
    Write-Output ("Manager OK  agents={0}  online={1}" -f @($agents).Count, $online)
} catch {
    Write-Output ("Manager 不可达: " + $_.Exception.Message)
    $fail++
}

if ($agents) {
    Write-Output ''
    Write-Output '=== 2. Agent 状态 ==='
    $agents |
        Sort-Object display_name |
        Select-Object display_name, status, version, last_seen, last_error |
        Format-Table -AutoSize |
        Out-String -Width 200 |
        Write-Output

    $offline = @($agents | Where-Object { $_.status -ne 'online' })
    if ($offline.Count -eq 0) {
        Write-Output '全部 Agent 在线。'
    } else {
        Write-Output ("离线 {0} 台。" -f $offline.Count)
        $seen = @($offline | ForEach-Object { $_.last_seen } | Where-Object { $_ } | Sort-Object -Unique)
        if ($seen.Count -eq 1) {
            Write-Output ("注意：离线 Agent 的 last_seen 全部相同（{0}），指向通道中断而非单机故障。" -f $seen[0])
        }
        $fail++
    }
}

Write-Output ''
Write-Output '=== 3. 公网中转 ==='
$relay = Test-TcpPort -HostName $RelayHost -Port $RelayPort -Timeout $TimeoutMs
Write-Output ("{0}:{1} => {2}" -f $RelayHost, $RelayPort, $relay)
if ($relay -ne 'open') { $fail++ }

Write-Output ''
Write-Output '=== 结论 ==='
if ($relay -ne 'open') {
    Write-Output '中转端口不可达。Agent 无法建立反向会话，六端离线是必然结果。'
    Write-Output '处置：在承载中转的主机上恢复端口转发（历史为 1.203.158.118:10025 -> Manager 18081），'
    Write-Output '      恢复后 Agent 会在一个心跳周期内自动重连，不需要重装。'
} elseif ($agents -and @($agents | Where-Object { $_.status -ne 'online' }).Count -gt 0) {
    Write-Output '中转可达但 Agent 仍离线。此时才需要看 Agent 侧进程与服务状态：'
    Write-Output '  systemctl status sdp-perf-agent'
    Write-Output '  journalctl -u sdp-perf-agent -n 100 --no-pager'
    Write-Output '若无法远程自救（反向通道本身依赖 Agent），只能人工在主机上重启服务。'
} else {
    Write-Output '通道正常，可以开始压测。'
}

exit ([int]($fail -gt 0))
