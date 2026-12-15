param(
    [Parameter(Mandatory)][ValidateSet('Prepare', 'Run', 'Stop', 'Deploy', 'Status')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,40}$')][string]$Session,
    [int]$PullRequest,
    [ValidateRange(1024, 65535)][int]$Port = 3001,
    [string]$TelemetryTokenFile = (Join-Path $PSScriptRoot '..\..\grafana-bank-demo\.secrets\telemetry-token.dpapi')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$repository = 'gowthamsandaka/grafana-bank-demo'
$branch = "demo/session-$Session"
$folder = Join-Path (Split-Path $root -Parent) "grafana-bank-session-$Session"
$stateDir = Join-Path $root '.demo-sessions'
$stateFile = Join-Path $stateDir "$Session.json"
$processFile = Join-Path $stateDir "$Session-process.json"

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE." }
}

Set-Location $root
if ($Action -eq 'Prepare') {
    if ((Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $stateFile)) {
        throw 'Session already exists. Use Run or Status, or choose a new audience/session name.'
    }
    Invoke-Checked git @('fetch', 'origin', 'demo/remediation-baseline-v1')
    $baseline = (& git rev-parse FETCH_HEAD).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve baseline.' }
    $existing = & git ls-remote --heads origin "refs/heads/$branch"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot check remote session branch.' }
    if ($existing) { throw 'Remote session branch already exists. Choose a new session name.' }
    Invoke-Checked git @('worktree', 'add', '-b', $branch, $folder, $baseline)
    Set-Location $folder
    Invoke-Checked git @('push', '-u', 'origin', $branch)
    New-Item -ItemType Directory -Force $stateDir | Out-Null
    @{ branch = $branch; folder = $folder; baseline = $baseline; repository = $repository } |
        ConvertTo-Json | Set-Content -LiteralPath $stateFile
    $prompt = @"
Use this investigation's verified evidence to inspect $repository on branch $branch.
Reproduce the POST /api/transfers failure using valid transfer details.
Identify and fix the smallest code defect on a NEW fix branch based on $branch.
Keep the demo traffic controls, telemetry, tests and input validation intact.
Run npm test and npm run build; add a focused regression test if needed.
Open a pull request targeting $branch, citing this investigation and reporting actual test results.
Ask before publishing. Do not merge or deploy. Do not target main or a previous session.
"@
    Set-Content -LiteralPath (Join-Path $stateDir "$Session-prompt.txt") -Value $prompt
    Write-Host "Prepared $branch at $baseline"
    Write-Host "App folder: $folder"
    Write-Host "Paste this into Grafana Assistant AFTER the new investigation:"
    Write-Host $prompt
    exit 0
}

if (-not (Test-Path -LiteralPath $stateFile)) { throw 'Unknown session. Run Prepare first.' }
$state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
if ($state.branch -ne $branch -or $state.folder -ne $folder) { throw 'Session state mismatch.' }
Set-Location $folder
$current = (& git branch --show-current).Trim()
if ($LASTEXITCODE -ne 0 -or $current -ne $branch) { throw 'Session worktree is on the wrong branch.' }
if ($Action -eq 'Status') {
    Invoke-Checked git @('status', '--short')
    Invoke-Checked git @('log', '-1', '--format=%h %s')
    Invoke-Checked gh @('pr', 'list', '--repo', $repository, '--base', $branch, '--state', 'all',
        '--json', 'number,title,state,url,baseRefName')
    exit 0
}
if ($Action -eq 'Stop') {
    if (-not (Test-Path -LiteralPath $processFile)) { throw 'No recorded process for this session. Nothing was stopped.' }
    $record = Get-Content -LiteralPath $processFile -Raw | ConvertFrom-Json
    $running = Get-Process -Id $record.pid -ErrorAction Stop
    if ($running.StartTime.ToUniversalTime().Ticks.ToString() -ne $record.startTicks -or
        $running.Path -ne $record.executable) {
        throw 'Recorded process identity changed. Nothing was stopped.'
    }
    Stop-Process -Id $running.Id -ErrorAction Stop
    Write-Host "Stopped only the recorded application for $Session."
    exit 0
}

if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is occupied. Stop the previous bank with Ctrl+C before running this session. No process was killed."
}
if (& git status --porcelain) { throw 'Session has local edits. Commit/review them before running or deploying.' }
if ($LASTEXITCODE -ne 0) { throw 'Cannot check worktree.' }
if (-not (Test-Path -LiteralPath $TelemetryTokenFile -PathType Leaf)) {
    throw 'Saved encrypted telemetry token not found. Supply -TelemetryTokenFile with its existing path.'
}

if ($Action -eq 'Deploy') {
    if ($PullRequest -lt 1) { throw 'Deploy requires -PullRequest with the PR number you reviewed and merged.' }
    $prJson = & gh pr view $PullRequest --repo $repository --json state,baseRefName,mergeCommit,url
    if ($LASTEXITCODE -ne 0) { throw 'Cannot verify pull request.' }
    $pr = $prJson | ConvertFrom-Json
    if ($pr.state -ne 'MERGED' -or $pr.baseRefName -ne $branch -or -not $pr.mergeCommit.oid) {
        throw 'PR must be merged into this exact session branch. Nothing was deployed.'
    }
    Invoke-Checked git @('fetch', 'origin', $branch)
    Invoke-Checked git @('merge-base', '--is-ancestor', $state.baseline, $pr.mergeCommit.oid)
    Invoke-Checked git @('merge', '--ff-only', $pr.mergeCommit.oid)
}

if (-not (Test-Path 'node_modules')) { Invoke-Checked npm.cmd @('ci') }
if ($Action -eq 'Deploy') { Invoke-Checked npm.cmd @('test') }
Invoke-Checked npm.cmd @('run', 'build')

$previousPort = $env:PORT
try {
    $env:PORT = [string]$Port
    & (Join-Path $root 'scripts\start-cloud.ps1') -AppDirectory $folder -SavedTokenFile $TelemetryTokenFile -ProcessFile $processFile
    if ($LASTEXITCODE -ne 0) { throw 'Demo application stopped with an error.' }
} finally {
    $env:PORT = $previousPort
}
