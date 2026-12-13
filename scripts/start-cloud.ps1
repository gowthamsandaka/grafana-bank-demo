param(
    [string]$TokenFile
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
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
if ($TokenFile) {
    $tokenText = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
    if ($tokenText -notmatch '^glc_[A-Za-z0-9+/=_-]+$') {
        $tokenText = $null
        throw 'The token file must contain only one Grafana Cloud ingestion token. Its contents were not displayed.'
    }
    $token = ConvertTo-SecureString -String $tokenText -AsPlainText -Force
    $tokenText = $null
} else {
    $token = Read-Host 'Paste the ingestion token (hidden; not saved)' -AsSecureString
}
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
    & node dist/server.js
    $exitCode = $LASTEXITCODE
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
