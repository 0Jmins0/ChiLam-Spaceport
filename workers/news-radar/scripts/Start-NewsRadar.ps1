param(
  [string]$ConfigPath = (Join-Path $PSScriptRoot '..\config.json'),
  [string]$NodePath = 'node'
)

$ErrorActionPreference = 'Stop'
$workerRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resolvedConfig = (Resolve-Path $ConfigPath).Path
$env:NEWS_RADAR_CONFIG = $resolvedConfig

Push-Location $workerRoot
try {
  & $NodePath 'src/index.ts' 'start'
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
