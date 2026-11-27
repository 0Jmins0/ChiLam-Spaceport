#requires -Version 5.1

[CmdletBinding()]
param(
  [string]$ConfigPath,
  [string]$WorkerServiceName = 'ChiLamNewsRadar',
  [switch]$CompressJson
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$ExitReady = 0
$ExitNotReady = 10
$ExitInternalError = 20
$workerRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$checks = New-Object System.Collections.Generic.List[object]

function Add-Check {
  param(
    [string]$Id,
    [ValidateSet('PASS', 'WARN', 'FAIL')][string]$Status,
    [bool]$Required,
    [string]$Message,
    [object]$Details = $null
  )
  $checks.Add([pscustomobject][ordered]@{
      id = $Id
      status = $Status
      required = $Required
      message = $Message
      details = $Details
    })
}

function Find-Command {
  param([string[]]$Names)
  foreach ($name in $Names) {
    $command = Get-Command -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $command) { return $command }
  }
  return $null
}

function Invoke-ReadOnlyCommand {
  param([string]$CommandPath, [string[]]$Arguments)
  $output = & $CommandPath @Arguments 2>$null
  if ($LASTEXITCODE -ne 0) { throw "Read-only command failed: $LASTEXITCODE" }
  return @($output)
}

function Get-EnvironmentPresence {
  param([string]$Name)
  $result = [ordered]@{}
  foreach ($scope in @('Process', 'User', 'Machine')) {
    try {
      $value = [Environment]::GetEnvironmentVariable($Name, $scope)
      $result[$scope.ToLowerInvariant()] = -not [string]::IsNullOrWhiteSpace($value)
    } catch {
      $result[$scope.ToLowerInvariant()] = $false
    }
  }
  return [pscustomobject]$result
}

function Test-EnvironmentPresence {
  param([object]$Presence)
  return [bool]($Presence.process -or $Presence.user -or $Presence.machine)
}

function Resolve-WorkerPath {
  param([string]$PathValue)
  if ([System.IO.Path]::IsPathRooted($PathValue)) {
    return [System.IO.Path]::GetFullPath($PathValue)
  }
  return [System.IO.Path]::GetFullPath((Join-Path $workerRoot $PathValue))
}

function Get-DirectoryAclAssessment {
  param([string]$DirectoryPath)
  $fullPath = [System.IO.Path]::GetFullPath($DirectoryPath)
  if (-not [System.IO.Directory]::Exists($fullPath)) {
    return [pscustomobject]@{
      ready = $false
      directoryExists = $false
      assessment = 'MISSING'
      message = 'Directory does not exist.'
    }
  }

  try {
    $acl = Get-Acl -LiteralPath $fullPath -ErrorAction Stop
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $tokenSids = @($identity.User.Value)
    $tokenSids += @($identity.Groups | ForEach-Object { $_.Value })
    $writeMask =
      [int][Security.AccessControl.FileSystemRights]::Write -bor
      [int][Security.AccessControl.FileSystemRights]::Modify -bor
      [int][Security.AccessControl.FileSystemRights]::FullControl
    $matchingAllow = $false
    $matchingDeny = $false
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
      if ($tokenSids -notcontains $rule.IdentityReference.Value) { continue }
      if (([int]$rule.FileSystemRights -band $writeMask) -eq 0) { continue }
      if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Deny) {
        $matchingDeny = $true
      } else {
        $matchingAllow = $true
      }
    }
    $assessment = if ($matchingDeny) {
      'DENIED_BY_MATCHING_ACL'
    } elseif ($matchingAllow) {
      'LIKELY_WRITABLE'
    } else {
      'UNKNOWN_NO_MATCHING_WRITE_RULE'
    }
    return [pscustomobject]@{
      ready = $assessment -eq 'LIKELY_WRITABLE'
      directoryExists = $true
      assessment = $assessment
      identity = $identity.Name
      owner = $acl.Owner
      accessProtected = $acl.AreAccessRulesProtected
      message = if ($assessment -eq 'LIKELY_WRITABLE') {
        'Directory exists and matching ACL entries allow write-like rights; no write was attempted.'
      } elseif ($assessment -eq 'DENIED_BY_MATCHING_ACL') {
        'Directory exists, but a matching ACL entry denies write-like rights.'
      } else {
        'Directory exists, but write-like rights could not be established from matching ACL entries.'
      }
    }
  } catch {
    return [pscustomobject]@{
      ready = $false
      directoryExists = $true
      assessment = 'ACL_UNREADABLE'
      message = 'Directory exists, but its ACL could not be read.'
    }
  }
}

function Get-TaskSummary {
  param([string]$Pattern)
  if ($null -eq (Find-Command -Names @('Get-ScheduledTask'))) {
    return [pscustomobject]@{ available = $false; tasks = @() }
  }
  $tasks = @(Get-ScheduledTask -ErrorAction Stop | Where-Object {
      $_.TaskName -like $Pattern -or $_.TaskPath -like $Pattern
    } | ForEach-Object {
      $task = $_
      $info = $null
      try {
        $info = Get-ScheduledTaskInfo -TaskName $task.TaskName -TaskPath $task.TaskPath -ErrorAction Stop
      } catch { $info = $null }
      [pscustomobject]@{
        taskName = $task.TaskName
        taskPath = $task.TaskPath
        state = [string]$task.State
        enabled = [bool]$task.Settings.Enabled
        userId = $task.Principal.UserId
        logonType = [string]$task.Principal.LogonType
        triggerTypes = @($task.Triggers | ForEach-Object { $_.CimClass.CimClassName })
        lastRunTime = if ($null -ne $info) { $info.LastRunTime.ToString('o') } else { $null }
        nextRunTime = if ($null -ne $info) { $info.NextRunTime.ToString('o') } else { $null }
        lastTaskResult = if ($null -ne $info) { $info.LastTaskResult } else { $null }
      }
    })
  return [pscustomobject]@{ available = $true; tasks = $tasks }
}

function Test-UnattendedTask {
  param([object]$Task)
  $logonReady = @('Password', 'S4U', 'ServiceAccount') -contains $Task.logonType
  $bootTrigger = @($Task.triggerTypes | Where-Object { $_ -eq 'MSFT_TaskBootTrigger' }).Count -gt 0
  return [bool]($Task.enabled -and $Task.state -eq 'Running' -and $logonReady -and $bootTrigger)
}

function Write-ResultAndExit {
  param([int]$ExitCode, [string]$Meaning, [object]$ErrorInfo = $null)
  $failures = @($checks | Where-Object { $_.required -and $_.status -ne 'PASS' })
  $warnings = @($checks | Where-Object { $_.status -eq 'WARN' })
  $result = [pscustomobject][ordered]@{
    schemaVersion = 1
    generatedAt = [DateTimeOffset]::UtcNow.ToString('o')
    mode = 'read-only-preflight'
    ready = $ExitCode -eq $ExitReady
    exitCode = $ExitCode
    exitCodeMeaning = $Meaning
    summary = [pscustomobject]@{
      totalChecks = $checks.Count
      requiredFailures = $failures.Count
      warnings = $warnings.Count
    }
    checks = @($checks)
    error = $ErrorInfo
  }
  if ($CompressJson) { $result | ConvertTo-Json -Depth 12 -Compress }
  else { $result | ConvertTo-Json -Depth 12 }
  exit $ExitCode
}

try {
  try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    Add-Check 'windows.os' 'PASS' $true 'Windows detected.' ([pscustomobject]@{
        caption = $os.Caption
        version = $os.Version
        buildNumber = $os.BuildNumber
        architecture = $os.OSArchitecture
        lastBootUpTime = $os.LastBootUpTime.ToString('o')
      })
  } catch {
    Add-Check 'windows.os' 'FAIL' $true 'Windows details could not be read.'
  }

  try {
    $processors = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)
    $memory = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $cpu = @($processors | ForEach-Object {
        [pscustomobject]@{
          name = $_.Name.Trim()
          physicalCores = $_.NumberOfCores
          logicalProcessors = $_.NumberOfLogicalProcessors
          maxClockMhz = $_.MaxClockSpeed
        }
      })
    Add-Check 'hardware.cpu_memory' 'PASS' $true 'CPU and memory detected.' ([pscustomobject]@{
        cpu = $cpu
        totalMemoryGiB = [math]::Round(([double]$memory.TotalVisibleMemorySize * 1KB) / 1GB, 2)
        freeMemoryGiB = [math]::Round(([double]$memory.FreePhysicalMemory * 1KB) / 1GB, 2)
      })
  } catch {
    Add-Check 'hardware.cpu_memory' 'FAIL' $true 'CPU or memory details could not be read.'
  }

  try {
    $disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop | ForEach-Object {
        $size = [double]$_.Size
        $free = [double]$_.FreeSpace
        [pscustomobject]@{
          drive = $_.DeviceID
          sizeGiB = [math]::Round($size / 1GB, 2)
          freeGiB = [math]::Round($free / 1GB, 2)
          freePercent = if ($size -gt 0) { [math]::Round(($free / $size) * 100, 2) } else { 0 }
        }
      })
    Add-Check 'hardware.disk' 'PASS' $true 'Fixed disk capacity detected.' $disks
  } catch {
    Add-Check 'hardware.disk' 'FAIL' $true 'Fixed disk capacity could not be read.'
  }

  $nvidiaSmi = Find-Command -Names @('nvidia-smi.exe', 'nvidia-smi')
  if ($null -eq $nvidiaSmi) {
    Add-Check 'hardware.nvidia' 'FAIL' $true 'nvidia-smi was not found.'
  } else {
    try {
      $gpuLines = Invoke-ReadOnlyCommand $nvidiaSmi.Source @(
        '--query-gpu=name,driver_version,memory.total,memory.free',
        '--format=csv,noheader,nounits'
      )
      $gpus = @($gpuLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object {
          $parts = $_ -split ',\s*', 4
          [pscustomobject]@{
            name = $parts[0]
            driverVersion = $parts[1]
            memoryTotalMiB = [int]$parts[2]
            memoryFreeMiB = [int]$parts[3]
          }
        })
      if ($gpus.Count -eq 0) { throw 'No GPU rows returned.' }
      Add-Check 'hardware.nvidia' 'PASS' $true 'NVIDIA GPU, driver, and VRAM detected.' $gpus
    } catch {
      Add-Check 'hardware.nvidia' 'FAIL' $true 'NVIDIA GPU details could not be read.'
    }
  }

  $node = Find-Command -Names @('node.exe', 'node')
  if ($null -eq $node) {
    Add-Check 'runtime.node' 'FAIL' $true 'Node.js was not found.'
  } else {
    try {
      $nodeVersion = [string](Invoke-ReadOnlyCommand $node.Source @('--version') | Select-Object -First 1)
      $nodeMajor = if ($nodeVersion -match '^v(?<major>\d+)\.') { [int]$Matches.major } else { 0 }
      $nodeReady = $nodeMajor -eq 24
      Add-Check 'runtime.node' $(if ($nodeReady) { 'PASS' } else { 'FAIL' }) $true $(if ($nodeReady) { 'Node.js 24 detected.' } else { 'Node.js major version must be 24.' }) ([pscustomobject]@{
          version = $nodeVersion
          executable = $node.Source
        })
    } catch {
      Add-Check 'runtime.node' 'FAIL' $true 'Node.js version could not be read.'
    }
  }

  $pnpm = Find-Command -Names @('pnpm.cmd', 'pnpm.exe', 'pnpm')
  if ($null -eq $pnpm) {
    Add-Check 'runtime.pnpm' 'FAIL' $true 'pnpm was not found.'
  } else {
    Add-Check 'runtime.pnpm' 'PASS' $true 'pnpm command detected without invoking its Corepack shim.' ([pscustomobject]@{
        executable = $pnpm.Source
      })
  }

  $ollama = Find-Command -Names @('ollama.exe', 'ollama')
  if ($null -eq $ollama) {
    Add-Check 'ollama.command' 'FAIL' $true 'Ollama command was not found.'
  } else {
    try {
      $ollamaVersion = [string](Invoke-ReadOnlyCommand $ollama.Source @('--version') | Select-Object -First 1)
      Add-Check 'ollama.command' 'PASS' $true 'Ollama command detected.' ([pscustomobject]@{
          version = $ollamaVersion
          executable = $ollama.Source
        })
    } catch {
      Add-Check 'ollama.command' 'FAIL' $true 'Ollama version could not be read.'
    }
  }

  $ollamaLoopbackReady = $false
  try {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction Stop)
    $hasIpv4Loopback = @($listeners | Where-Object { $_.LocalAddress -eq '127.0.0.1' }).Count -gt 0
    $hasUnsafeBinding = @($listeners | Where-Object {
        $_.LocalAddress -notin @('127.0.0.1', '::1')
      }).Count -gt 0
    $ollamaLoopbackReady = $hasIpv4Loopback -and -not $hasUnsafeBinding
    $listenerDetails = @($listeners | ForEach-Object {
        [pscustomobject]@{
          localAddress = $_.LocalAddress
          localPort = $_.LocalPort
          owningProcess = $_.OwningProcess
        }
      })
    Add-Check 'ollama.listener' $(if ($ollamaLoopbackReady) { 'PASS' } else { 'FAIL' }) $true $(if ($ollamaLoopbackReady) { 'Ollama is listening on IPv4 loopback only.' } else { 'Ollama must listen on 127.0.0.1:11434 only.' }) $listenerDetails
  } catch {
    Add-Check 'ollama.listener' 'FAIL' $true '127.0.0.1:11434 listener state could not be read.'
  }

  if ($null -eq $ollama -or -not $ollamaLoopbackReady) {
    Add-Check 'ollama.models' 'FAIL' $true 'Model inventory was skipped.' ([pscustomobject]@{
        'qwen3.5:4b' = $false
        'qwen3:8b' = $false
      })
  } else {
    try {
      $modelLines = Invoke-ReadOnlyCommand $ollama.Source @('list')
      $modelNames = @($modelLines | Select-Object -Skip 1 | ForEach-Object {
          (([string]$_).Trim() -split '\s+')[0]
        } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      $defaultModel = $modelNames -contains 'qwen3.5:4b'
      $fallbackModel = $modelNames -contains 'qwen3:8b'
      $modelsReady = $defaultModel -and $fallbackModel
      Add-Check 'ollama.models' $(if ($modelsReady) { 'PASS' } else { 'FAIL' }) $true $(if ($modelsReady) { 'Required Ollama models are installed.' } else { 'Required Ollama models are missing.' }) ([pscustomobject]@{
          'qwen3.5:4b' = $defaultModel
          'qwen3:8b' = $fallbackModel
        })
    } catch {
      Add-Check 'ollama.models' 'FAIL' $true 'Ollama model inventory could not be read.'
    }
  }

  $configPresence = Get-EnvironmentPresence 'NEWS_RADAR_CONFIG'
  $configParameterProvided = -not [string]::IsNullOrWhiteSpace($ConfigPath)
  $configLocatorReady = $configParameterProvided -or (Test-EnvironmentPresence $configPresence)
  Add-Check 'worker.config_locator' $(if ($configLocatorReady) { 'PASS' } else { 'FAIL' }) $true $(if ($configLocatorReady) { 'Worker config path was supplied by parameter or environment.' } else { 'Neither -ConfigPath nor NEWS_RADAR_CONFIG is available.' }) ([pscustomobject]@{
      parameterProvided = $configParameterProvided
      environment = $configPresence
    })

  $selectedConfig = $ConfigPath
  foreach ($scope in @('Process', 'User', 'Machine')) {
    if ([string]::IsNullOrWhiteSpace($selectedConfig)) {
      $selectedConfig = [Environment]::GetEnvironmentVariable('NEWS_RADAR_CONFIG', $scope)
    }
  }
  if ([string]::IsNullOrWhiteSpace($selectedConfig)) {
    $selectedConfig = Join-Path $workerRoot 'config.json'
  }
  $resolvedConfig = Resolve-WorkerPath $selectedConfig
  $config = $null
  if (-not [System.IO.File]::Exists($resolvedConfig)) {
    Add-Check 'worker.config_file' 'FAIL' $true 'Worker config file does not exist.' ([pscustomobject]@{ path = $resolvedConfig })
  } else {
    try {
      $config = Get-Content -LiteralPath $resolvedConfig -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
      $configReady =
        $config.ollama.baseUrl -eq 'http://127.0.0.1:11434' -and
        $config.ollama.defaultModel -eq 'qwen3.5:4b' -and
        $config.ollama.fallbackModel -eq 'qwen3:8b' -and
        [int]$config.ollama.contextTokens -eq 4096 -and
        $config.aiProvider.mode -eq 'OLLAMA' -and
        $config.aiProvider.cloud.enabled -eq $false
      Add-Check 'worker.config_file' $(if ($configReady) { 'PASS' } else { 'FAIL' }) $true $(if ($configReady) { 'Worker config matches the local-only AI policy.' } else { 'Worker config violates the local-only AI policy.' }) ([pscustomobject]@{
          path = $resolvedConfig
          ollamaLoopback = $config.ollama.baseUrl -eq 'http://127.0.0.1:11434'
          defaultModelMatches = $config.ollama.defaultModel -eq 'qwen3.5:4b'
          fallbackModelMatches = $config.ollama.fallbackModel -eq 'qwen3:8b'
          contextTokens = [int]$config.ollama.contextTokens
          cloudAiDisabled = $config.aiProvider.cloud.enabled -eq $false
        })
    } catch {
      Add-Check 'worker.config_file' 'FAIL' $true 'Worker config is not valid JSON or cannot be read.' ([pscustomobject]@{ path = $resolvedConfig })
      $config = $null
    }
  }

  if ($null -eq $config) {
    Add-Check 'worker.secret_environment' 'FAIL' $true 'Secret variable name could not be read from config.'
    Add-Check 'storage.sqlite_directory' 'FAIL' $true 'SQLite directory probe was skipped.'
    Add-Check 'storage.backup_directory' 'FAIL' $true 'Backup directory probe was skipped.'
  } else {
    $secretEnvName = [string]$config.agent.secretEnv
    if ($secretEnvName -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
      Add-Check 'worker.secret_environment' 'FAIL' $true 'agent.secretEnv is missing or invalid.'
    } else {
      $secretPresence = Get-EnvironmentPresence $secretEnvName
      $secretReady = Test-EnvironmentPresence $secretPresence
      Add-Check 'worker.secret_environment' $(if ($secretReady) { 'PASS' } else { 'FAIL' }) $true $(if ($secretReady) { 'Agent secret variable is present; its value is not exposed.' } else { 'Agent secret variable is absent.' }) ([pscustomobject]@{
          variableName = $secretEnvName
          presence = $secretPresence
          valueExposed = $false
        })
    }

    try {
      $databasePath = Resolve-WorkerPath ([string]$config.databasePath)
      $databaseDirectory = [System.IO.Path]::GetDirectoryName($databasePath)
      $databaseProbe = Get-DirectoryAclAssessment $databaseDirectory
      Add-Check 'storage.sqlite_directory' $(if ($databaseProbe.ready) { 'PASS' } else { 'FAIL' }) $true $databaseProbe.message ([pscustomobject]@{
          directory = $databaseDirectory
          directoryExists = $databaseProbe.directoryExists
          assessment = $databaseProbe.assessment
          identity = $databaseProbe.identity
          owner = $databaseProbe.owner
          accessProtected = $databaseProbe.accessProtected
          writeAttempted = $false
        })
    } catch {
      Add-Check 'storage.sqlite_directory' 'FAIL' $true 'SQLite directory probe could not be completed.'
    }

    try {
      $backupDirectory = Resolve-WorkerPath ([string]$config.maintenance.backupDirectory)
      $backupProbe = Get-DirectoryAclAssessment $backupDirectory
      Add-Check 'storage.backup_directory' $(if ($backupProbe.ready) { 'PASS' } else { 'FAIL' }) $true $backupProbe.message ([pscustomobject]@{
          directory = $backupDirectory
          directoryExists = $backupProbe.directoryExists
          assessment = $backupProbe.assessment
          identity = $backupProbe.identity
          owner = $backupProbe.owner
          accessProtected = $backupProbe.accessProtected
          writeAttempted = $false
        })
    } catch {
      Add-Check 'storage.backup_directory' 'FAIL' $true 'Backup directory probe could not be completed.'
    }
  }

  $serviceInventoryAvailable = $true
  $workerServices = @()
  $ollamaServices = @()
  try {
    $services = @(Get-CimInstance -ClassName Win32_Service -ErrorAction Stop)
    $workerServices = @($services | Where-Object {
        $_.Name -eq $WorkerServiceName -or $_.DisplayName -like '*ChiLam*News*Radar*'
      } | ForEach-Object {
        [pscustomobject]@{
          name = $_.Name
          displayName = $_.DisplayName
          state = $_.State
          startMode = $_.StartMode
          startName = $_.StartName
        }
      })
    $ollamaServices = @($services | Where-Object {
        $_.Name -like '*Ollama*' -or $_.DisplayName -like '*Ollama*'
      } | ForEach-Object {
        [pscustomobject]@{
          name = $_.Name
          displayName = $_.DisplayName
          state = $_.State
          startMode = $_.StartMode
          startName = $_.StartName
        }
      })
  } catch {
    $serviceInventoryAvailable = $false
  }

  try { $workerTasks = Get-TaskSummary '*NewsRadar*' }
  catch { $workerTasks = [pscustomobject]@{ available = $false; tasks = @() } }
  try { $ollamaTasks = Get-TaskSummary '*Ollama*' }
  catch { $ollamaTasks = [pscustomobject]@{ available = $false; tasks = @() } }
  $workerServiceReady = @($workerServices | Where-Object { $_.startMode -eq 'Auto' -and $_.state -eq 'Running' }).Count -gt 0
  $ollamaServiceReady = @($ollamaServices | Where-Object { $_.startMode -eq 'Auto' -and $_.state -eq 'Running' }).Count -gt 0
  $workerTaskReady = @($workerTasks.tasks | Where-Object { Test-UnattendedTask $_ }).Count -gt 0
  $ollamaTaskReady = @($ollamaTasks.tasks | Where-Object { Test-UnattendedTask $_ }).Count -gt 0
  $inventoryReady = $serviceInventoryAvailable -and $workerTasks.available -and $ollamaTasks.available
  Add-Check 'unattended.inventory' $(if ($inventoryReady) { 'PASS' } else { 'WARN' }) $false $(if ($inventoryReady) { 'Service and scheduled task state was read.' } else { 'Some service or task state could not be read.' }) ([pscustomobject]@{
      workerServices = $workerServices
      workerTasks = $workerTasks.tasks
      ollamaServices = $ollamaServices
      ollamaTasks = $ollamaTasks.tasks
    })
  Add-Check 'unattended.worker' $(if ($workerServiceReady -or $workerTaskReady) { 'PASS' } else { 'FAIL' }) $true $(if ($workerServiceReady -or $workerTaskReady) { 'Worker unattended startup is ready.' } else { 'No running automatic Worker service or unattended boot task was detected.' })
  Add-Check 'unattended.ollama' $(if ($ollamaServiceReady -or $ollamaTaskReady) { 'PASS' } else { 'FAIL' }) $true $(if ($ollamaServiceReady -or $ollamaTaskReady) { 'Ollama unattended startup is ready.' } else { 'No running automatic Ollama service or unattended boot task was detected.' })

  $requiredFailures = @($checks | Where-Object { $_.required -and $_.status -ne 'PASS' })
  if ($requiredFailures.Count -eq 0) {
    Write-ResultAndExit $ExitReady 'READY'
  }
  Write-ResultAndExit $ExitNotReady 'NOT_READY'
} catch {
  Write-ResultAndExit -ExitCode $ExitInternalError -Meaning 'INTERNAL_ERROR' -ErrorInfo ([pscustomobject]@{
      message = 'Preflight execution failed before all checks completed.'
      type = $_.Exception.GetType().FullName
    })
}
