param(
    [string]$AppDirectory = (Split-Path $PSScriptRoot -Parent),
    [string]$SavedTokenFile = (Join-Path $PSScriptRoot '..\.secrets\telemetry-token.dpapi'),
    [string]$ProcessFile
)
$ErrorActionPreference = 'Stop'
$AppDirectory = (Resolve-Path -LiteralPath $AppDirectory).Path
$SavedTokenFile = (Resolve-Path -LiteralPath $SavedTokenFile).Path
Set-Location $AppDirectory
$port = if ([string]::IsNullOrWhiteSpace($env:PORT)) { '3001' } else { $env:PORT }

$names = @(
    'PORT', 'HOST', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS',
    'OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_TRACES_EXPORTER',
    'OTEL_METRICS_EXPORTER', 'OTEL_LOGS_EXPORTER', 'OTEL_METRIC_EXPORT_INTERVAL'
)
$names = @($names + @(Get-ChildItem Env: | Where-Object Name -Like 'OTEL_*' | Select-Object -ExpandProperty Name) | Select-Object -Unique)
$previous = @{}
foreach ($name in $names) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

Write-Host 'Connect Grafana Bank to breezychinchilla635.grafana.net'
Write-Host 'Use a dedicated telemetry-write token from that stack, not a login password.'
$token = ConvertTo-SecureString -String (Get-Content -LiteralPath $SavedTokenFile -Raw).Trim()
Write-Host 'Using the existing Windows-encrypted ingestion token; no new token is requested.'
if ($token.Length -eq 0) {
    throw 'An ingestion token is required. No connection was started.'
}

$pointer = [IntPtr]::Zero
$exitCode = 1
try {
    foreach ($name in $names) {
        if ($name.StartsWith('OTEL_')) {
            [Environment]::SetEnvironmentVariable($name, $null, 'Process')
        }
    }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($token)
    $plainToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("1961114:$plainToken"))
    $plainToken = $null
    $env:PORT = $port
    $env:HOST = '127.0.0.1'
    $env:OTEL_EXPORTER_OTLP_ENDPOINT = 'https://otlp-gateway-prod-ap-south-1.grafana.net/otlp'
    $env:OTEL_EXPORTER_OTLP_HEADERS = "Authorization=Basic $basic"
    $env:OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf'
    $env:OTEL_TRACES_EXPORTER = 'otlp'
    $env:OTEL_METRICS_EXPORTER = 'otlp'
    $env:OTEL_LOGS_EXPORTER = 'otlp'
    $env:OTEL_METRIC_EXPORT_INTERVAL = '15000'
    $basic = $null
    Write-Host "Starting http://localhost:$port. Keep this terminal open; Ctrl+C stops the app."
    $node = (Get-Command node -ErrorAction Stop).Source
    $child = Start-Process -FilePath $node -ArgumentList 'dist/server.js' -WorkingDirectory $AppDirectory -NoNewWindow -PassThru
    try {
        if ($ProcessFile) {
            @{ pid = $child.Id; startTicks = $child.StartTime.ToUniversalTime().Ticks.ToString(); executable = $node } |
                ConvertTo-Json | Set-Content -LiteralPath $ProcessFile
        }
        $child.WaitForExit()
        $exitCode = $child.ExitCode
    } finally {
        if (-not $child.HasExited) { Stop-Process -Id $child.Id -ErrorAction Stop }
        if ($ProcessFile -and (Test-Path -LiteralPath $ProcessFile)) {
            Remove-Item -LiteralPath $ProcessFile -ErrorAction Stop
        }
    }
}
finally {
    if ($pointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
    $plainToken = $null
    $basic = $null
    $token.Dispose()
    foreach ($name in $names) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
}
exit $exitCode
