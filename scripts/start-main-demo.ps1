param(
    [string]$SavedTokenFile = (Join-Path $PSScriptRoot '..\..\grafana-bank-demo\.secrets\telemetry-token.dpapi')
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$SavedTokenFile = (Resolve-Path -LiteralPath $SavedTokenFile).Path
$token = ConvertTo-SecureString -String (Get-Content -LiteralPath $SavedTokenFile -Raw).Trim()
if ($token.Length -eq 0) { throw 'Saved telemetry token is empty. Nothing was started.' }
$names = @('OTEL_EXPORTER_OTLP_ENDPOINT','OTEL_EXPORTER_OTLP_HEADERS','OTEL_EXPORTER_OTLP_PROTOCOL',
    'OTEL_TRACES_EXPORTER','OTEL_METRICS_EXPORTER','OTEL_LOGS_EXPORTER',
    'OTEL_METRIC_EXPORT_INTERVAL','OTEL_METRIC_EXPORT_TIMEOUT')
$names = @($names + @(Get-ChildItem Env: | Where-Object Name -Like 'OTEL_*' | Select-Object -ExpandProperty Name) | Select-Object -Unique)
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$pointer = [IntPtr]::Zero
try {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($token)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("1961114:$plain"))
    $plain = $null
    $env:OTEL_EXPORTER_OTLP_ENDPOINT = 'https://otlp-gateway-prod-ap-south-1.grafana.net/otlp'
    $env:OTEL_EXPORTER_OTLP_HEADERS = "Authorization=Basic $basic"
    $basic = $null
    $env:OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf'
    $env:OTEL_TRACES_EXPORTER = 'otlp'
    $env:OTEL_METRICS_EXPORTER = 'otlp'
    $env:OTEL_LOGS_EXPORTER = 'otlp'
    $env:OTEL_METRIC_EXPORT_INTERVAL = '15000'
    $env:OTEL_METRIC_EXPORT_TIMEOUT = '10000'
    Write-Host 'Using the existing encrypted telemetry connection. No new token is required.'
    Write-Host 'Presenter controls: http://localhost:3003 | Bank: http://localhost:3001'
    & node scripts/demo-control.mjs
    $result = $LASTEXITCODE
} finally {
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    $plain = $null
    $basic = $null
    $token.Dispose()
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
}
exit $result
