import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function readProjectFile(relativePath: string): string {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

const scriptPath = 'workers/news-radar/scripts/Test-NewsRadarPreflight.ps1';
const runbookPath = 'docs/P7_WINDOWS_SERVICE_RUNBOOK.md';

test('Windows preflight does not install software or mutate Windows state', () => {
  const script = readProjectFile(scriptPath);
  const forbidden = [
    /\b(?:Start|Stop|Restart|New|Set|Remove)-Service\b/i,
    /\bsc(?:\.exe)?\s+(?:create|delete|config|start|stop)\b/i,
    /\bschtasks(?:\.exe)?\s+\/(?:create|delete|change|run|end)\b/i,
    /\b(?:Register|Unregister|Set|New|Enable|Disable)-ScheduledTask\b/i,
    /\b(?:New|Set|Remove)-NetFirewallRule\b/i,
    /\bnetsh\s+advfirewall\b/i,
    /\b(?:New|Set|Remove)-ItemProperty\b/i,
    /\breg(?:\.exe)?\s+(?:add|delete|import|restore)\b/i,
    /\b(?:winget|choco|msiexec)(?:\.exe)?\b/i,
    /\b(?:Install-Package|Install-Module|Start-Process)\b/i,
    /\bollama(?:\.exe)?\s+(?:pull|rm|create|copy|run|serve)\b/i,
    /\b(?:npm|pnpm)\s+(?:install|add|remove|update)\b/i,
    /\bsetx(?:\.exe)?\b/i,
    /\[Environment\]::SetEnvironmentVariable\b/i,
    /\b(?:Set-Content|Add-Content|Out-File|Remove-Item|New-Item)\b/i,
    /\b(?:Invoke-WebRequest|Invoke-RestMethod)\b/i,
  ];

  for (const pattern of forbidden) {
    assert.doesNotMatch(script, pattern, `${scriptPath} contains a system-changing command`);
  }

  assert.match(script, /Get-CimInstance\s+-ClassName\s+Win32_OperatingSystem/);
  assert.match(script, /Get-NetTCPConnection\s+-State\s+Listen\s+-LocalPort\s+11434/);
  assert.match(script, /Get-ScheduledTask\s+-ErrorAction\s+Stop/);
  assert.match(script, /Get-Acl\s+-LiteralPath/);
  assert.doesNotMatch(script, /Invoke-ReadOnlyCommand\s+\$pnpm\.Source/);
});

test('Windows preflight directory checks are strictly non-writing ACL inspection', () => {
  const script = readProjectFile(scriptPath);

  assert.match(script, /Get-DirectoryAclAssessment/);
  assert.match(script, /LIKELY_WRITABLE/);
  assert.match(script, /no write was attempted/i);
  assert.match(script, /writeAttempted\s*=\s*\$false/);
  assert.doesNotMatch(script, /\[System\.IO\.File\]::(?:Open|Create|WriteAll)/);
  assert.doesNotMatch(script, /\[System\.IO\.File\]::Delete/);
  assert.doesNotMatch(script, /FileMode|WriteByte|Flush\(/);
});

test('explicit ConfigPath or NEWS_RADAR_CONFIG can satisfy config location', () => {
  const script = readProjectFile(scriptPath);

  assert.match(
    script,
    /\$configParameterProvided\s*=\s*-not\s+\[string\]::IsNullOrWhiteSpace\(\$ConfigPath\)/,
  );
  assert.match(
    script,
    /\$configLocatorReady\s*=\s*\$configParameterProvided\s+-or\s+\(Test-EnvironmentPresence\s+\$configPresence\)/,
  );
  assert.match(script, /Worker config path was supplied by parameter or environment/);
  assert.doesNotMatch(script, /worker\.config_environment/);
});

test('Windows preflight enforces local AI policy and stable JSON exit codes', () => {
  const script = readProjectFile(scriptPath);

  assert.match(script, /\$ExitReady\s*=\s*0/);
  assert.match(script, /\$ExitNotReady\s*=\s*10/);
  assert.match(script, /\$ExitInternalError\s*=\s*20/);
  assert.match(script, /ConvertTo-Json\s+-Depth\s+12/);
  assert.match(script, /http:\/\/127\.0\.0\.1:11434/);
  assert.match(script, /'qwen3\.5:4b'/);
  assert.match(script, /'qwen3:8b'/);
  assert.match(script, /Node\.js major version must be 24/);
  assert.match(script, /cloudAiDisabled/);
  assert.match(script, /valueExposed\s*=\s*\$false/);
  assert.doesNotMatch(script, /secretValue/i);
  assert.doesNotMatch(script, /Write-(?:Host|Verbose|Debug)/i);
});

test('runbook documents approval, least privilege, read-only checks, and rollback', () => {
  const runbook = readProjectFile(runbookPath);

  assert.match(runbook, /真实操作必须由项目所有者明确批准后执行/);
  assert.match(runbook, /低权限服务账号/);
  assert.match(runbook, /OLLAMA_HOST=127\.0\.0\.1:11434/);
  assert.match(runbook, /Node\.js 24/);
  assert.match(runbook, /-ConfigPath.*NEWS_RADAR_CONFIG.*任一可用/);
  assert.match(runbook, /不会写文件/);
  assert.match(runbook, /ACL.*启发式/);
  assert.match(runbook, /pnpm database-check/);
  assert.match(runbook, /pnpm backup/);
  assert.match(runbook, /pnpm verify-backup/);
  assert.match(runbook, /pnpm cleanup-plan/);
  assert.match(runbook, /日志与轮转/);
  assert.match(runbook, /重启与无人登录验收/);
  assert.match(runbook, /停止、回滚与故障隔离/);
  assert.match(runbook, /没有运行本机依赖检查/);
});
