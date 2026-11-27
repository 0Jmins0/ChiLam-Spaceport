param(
  [ValidateSet('Print', 'Install', 'Start', 'Stop', 'Remove')]
  [string]$Action = 'Print',
  [string]$ServiceName = 'ChiLamNewsRadar',
  [string]$NssmPath = 'nssm.exe',
  [string]$NodePath = 'node.exe',
  [string]$ConfigPath = (Join-Path $PSScriptRoot '..\config.json'),
  [switch]$ConfirmSystemChange
)

$ErrorActionPreference = 'Stop'
$workerRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resolvedConfig = (Resolve-Path $ConfigPath).Path

$plan = @(
  "Service: $ServiceName",
  "Application: $NodePath",
  "Working directory: $workerRoot",
  'Arguments: src/index.ts start',
  "Config: $resolvedConfig",
  'Agent secret: read from the pre-existing NEWS_RADAR_AGENT_SECRET service environment'
)

if ($Action -eq 'Print') {
  $plan | ForEach-Object { Write-Output $_ }
  Write-Output 'No system changes were made. Re-run with an action and -ConfirmSystemChange only after review.'
  exit 0
}

if (-not $ConfirmSystemChange) {
  throw 'This action changes Windows service state. Re-run with -ConfirmSystemChange after review.'
}

switch ($Action) {
  'Install' {
    & $NssmPath install $ServiceName $NodePath
    & $NssmPath set $ServiceName AppDirectory $workerRoot
    & $NssmPath set $ServiceName AppParameters 'src/index.ts start'
    & $NssmPath set $ServiceName AppEnvironmentExtra "NEWS_RADAR_CONFIG=$resolvedConfig"
    & $NssmPath set $ServiceName Start SERVICE_AUTO_START
  }
  'Start' { & $NssmPath start $ServiceName }
  'Stop' { & $NssmPath stop $ServiceName }
  'Remove' { & $NssmPath remove $ServiceName confirm }
}

if ($LASTEXITCODE -ne 0) {
  throw "NSSM action failed with exit code $LASTEXITCODE"
}
