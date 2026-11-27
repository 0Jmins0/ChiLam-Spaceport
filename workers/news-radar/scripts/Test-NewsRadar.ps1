param([string]$NodePath = 'node')

$ErrorActionPreference = 'Stop'
$workerRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $workerRoot
try {
  & $NodePath '--test' '--test-concurrency=1' 'test/*.test.ts'
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
