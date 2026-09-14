[CmdletBinding()]
param(
    [switch]$SkipFrontend
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

Push-Location $repoRoot
try {
    Write-Host "[1/3] Go workload, Agent and assessment contracts"
    go test ./internal/workload ./internal/agentcapacity ./internal/clientruntime ./internal/assessment ./cmd/quic-remote-agent ./cmd/quic-agent-manager -count=1

    if (-not $SkipFrontend) {
        Write-Host "[2/3] Frontend contract tests"
        Push-Location (Join-Path $repoRoot "gui-modern")
        try {
            npm test -- --run src/workloadPlan.test.ts src/storage.test.ts src/resultFixtures.test.ts src/reportExport.test.ts
            npm run typecheck
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[2/3] Frontend checks skipped"
    }

    Write-Host "[3/3] Contract artifacts"
    $fixtures = @(
        "testdata/workload/online-users-v1.json",
        "testdata/workload/active-users-v1.json",
        "testdata/workload/custom-flow-v1.json",
        "testdata/workload/runtime-active-v1.json",
        "testdata/result-fixtures/single-agent-summary-v1.json",
        "testdata/result-fixtures/multi-agent-summaries-v1.json",
        "testdata/result-fixtures/partial-failure-summary-v1.json",
        "testdata/result-fixtures/invalid-agent-jobs-v1.json"
    )
    foreach ($fixture in $fixtures) {
        if (-not (Test-Path (Join-Path $repoRoot $fixture))) {
            throw "Missing contract fixture: $fixture"
        }
    }
    Write-Host "Workload contract validation passed."
} finally {
    Pop-Location
}
