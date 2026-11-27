# P7 Windows + Ollama + Node Worker 无人值守运行手册

## 1. 适用范围与变更边界

本文用于规划 Windows + NVIDIA RTX 4060 + Ollama + `workers/news-radar` 的本地长期运行。当前仓库只提供只读预检、启动入口和维护命令，不代表目标电脑已经完成安装或服务配置。

以下真实操作必须由项目所有者明确批准后执行：

- 安装或升级 Node.js、pnpm、Ollama、NVIDIA 驱动、NSSM 或其他服务包装器；
- 下载或删除模型；
- 创建、修改、启动、停止或删除 Windows 服务及计划任务；
- 修改服务账号、文件 ACL、注册表、环境变量或防火墙规则；
- 重启电脑、执行无人登录验收或接入真实 Agent API；
- 对真实 SQLite、R2、Supabase 或生产环境进行任何写入。

预检脚本 `workers/news-radar/scripts/Test-NewsRadarPreflight.ps1` 不执行上述变更，也不创建临时文件。它只读取系统状态、目录存在性和当前令牌匹配的 NTFS ACL。ACL 结果是只读启发式判断，不等同于真实文件写入成功；真实写入能力只能在用户批准后，由目标服务账号在独立测试目录中验证。

## 2. 推荐运行拓扑

```text
Windows dedicated service account
├─ Ollama service wrapper
│  └─ 127.0.0.1:11434 only
├─ ChiLamNewsRadar Windows service
│  ├─ Node.js 24
│  ├─ local SQLite queue/checkpoints
│  ├─ local backup directory
│  └─ signed Agent API calls only
└─ local logs and model cache
```

推荐使用 Windows Service 运行 Ollama 和 Worker。计划任务可以作为过渡方案，但必须使用 `At startup` 触发器以及可在无人登录时运行的凭据模式；仅在用户登录后触发的任务不满足无人值守要求。

## 3. 低权限服务账号

建议创建专用本地账号，例如 `svc_chilam_radar`：

- 不加入 `Administrators`、`Remote Desktop Users` 或普通交互式办公账号组；
- 仅授予 `Log on as a service`，按组织策略禁止本地和远程交互登录；
- 只允许读 Worker 程序目录，读写本地 `data`、`backups`、`cache`、`logs`；
- 不授予浏览器资料、个人文档或系统目录的写权限；
- Ollama 与 Worker 优先使用同一专用账号，避免模型目录跨用户不可见；
- Agent secret 不写入 Git、`config.json`、命令行、计划任务参数或日志。

Windows 管理员仍可读取服务环境和服务账号可访问的文件，因此服务环境变量不是硬件安全模块。应限制本机管理员数量，记录密钥签发时间，并准备撤销和轮换 Agent 凭证。

## 4. 建议目录与 ACL

以下仅为审批后可采用的示例：

```text
D:\ChiLamNewsRadar\
├─ app\       # Worker 代码，只读
├─ data\      # news-radar.sqlite 与 WAL，读写
├─ backups\   # SQLite 备份、manifest、维护状态，读写
├─ cache\     # 已获准素材的本地私有缓存，读写
├─ logs\      # stdout/stderr，读写
└─ models\    # Ollama 模型
```

不要把 SQLite、备份、缓存、日志或模型放在 Git 工作区、OneDrive 同步目录、公开共享目录或 Web 根目录。预检要求 SQLite 父目录与备份目录已经存在，并只读检查目标服务账号令牌匹配的 NTFS ACL。`LIKELY_WRITABLE` 只表示匹配规则包含写类权限，不代表已执行写入。

## 5. Ollama 安全基线

推荐服务环境：

```text
OLLAMA_HOST=127.0.0.1:11434
OLLAMA_CONTEXT_LENGTH=4096
OLLAMA_MAX_LOADED_MODELS=1
OLLAMA_NUM_PARALLEL=1
OLLAMA_NO_CLOUD=1
OLLAMA_MODELS=D:\ChiLamNewsRadar\models
```

要求：

- `11434` 只能绑定 `127.0.0.1`，不得绑定 `0.0.0.0`、局域网地址或公网地址；
- 不为 Ollama 新增入站放行规则，不使用反向代理向公网发布；
- 默认模型为 `qwen3.5:4b`，复杂文字备选为 `qwen3:8b`；
- 保持单模型、单任务推理，初始上下文为 `4096`；
- 模型下载、升级和删除必须单独审批，并在变更后重新执行质量与显存测试；
- Worker 必须保持 `aiProvider.mode=OLLAMA` 且 `aiProvider.cloud.enabled=false`。

## 6. Worker 环境与启动

Worker 需要 Node.js 24、pnpm、已审核的 `config.json`，以及两个环境变量：

```text
NEWS_RADAR_CONFIG=D:\ChiLamNewsRadar\app\workers\news-radar\config.json
NEWS_RADAR_AGENT_SECRET=<由 Agent 凭证签发流程提供，禁止写入文档>
```

若 `config.json` 的 `agent.secretEnv` 使用其他变量名，以该字段为准。预检只输出变量名和各环境作用域是否存在，绝不输出变量值。为避免误判，应使用目标服务账号并带入服务实际环境运行预检。

服务启动参数：

```text
Application: <absolute path to node.exe>
Working directory: D:\ChiLamNewsRadar\app\workers\news-radar
Arguments: src\index.ts start
```

启动顺序：

1. 启动 Ollama 服务。
2. 确认只有 `127.0.0.1:11434` 正在监听。
3. 确认 `qwen3.5:4b` 和 `qwen3:8b` 已存在。
4. 启动 `ChiLamNewsRadar` 服务。
5. 检查 Worker health、日志、SQLite 队列积压和 Agent heartbeat。

仓库中的 `Nssm-NewsRadar.ps1` 默认只打印计划；任何 `Install`、`Start`、`Stop` 或 `Remove` 都会改变系统状态，只能在用户批准后使用 `-ConfirmSystemChange`。

## 7. 只读预检

在目标服务账号的 PowerShell 会话中执行：

```powershell
Set-Location 'D:\ChiLamNewsRadar\app\workers\news-radar'
$env:NEWS_RADAR_CONFIG = 'D:\ChiLamNewsRadar\app\workers\news-radar\config.json'
.\scripts\Test-NewsRadarPreflight.ps1
$LASTEXITCODE
```

也可以显式传入配置路径。`-ConfigPath` 或 `NEWS_RADAR_CONFIG` 任一可用即可通过配置定位检查；服务正式运行时仍建议使用受控环境变量：

```powershell
.\scripts\Test-NewsRadarPreflight.ps1 -ConfigPath 'D:\ChiLamNewsRadar\app\workers\news-radar\config.json' -CompressJson
```

| 退出码 | 含义             | 处理                                                     |
| ------ | ---------------- | -------------------------------------------------------- |
| `0`    | `READY`          | 必需检查通过；仍需按审批流程完成实际无人登录验收         |
| `10`   | `NOT_READY`      | 至少一个必需检查失败，按 JSON 的 `requiredFailures` 处理 |
| `20`   | `INTERNAL_ERROR` | 预检未完整执行，先修复脚本运行环境再重试                 |

JSON 会报告 Windows、CPU/RAM、磁盘、NVIDIA 驱动/GPU/显存、Node、pnpm、Ollama 命令和监听、模型存在性、Worker 配置策略、secret 变量存在性、目录/ACL 启发式判断以及现有服务/计划任务状态。它不会写文件，也不会输出 Agent secret、完整环境变量值、服务命令行或计划任务 Action 参数。

## 8. 健康检查与维护命令

以下命令在 Worker 目录执行。先使用测试副本验证，再由用户批准真实运行窗口。

```powershell
pnpm health
pnpm database-check
pnpm backup
pnpm verify-backup
pnpm cleanup-plan
```

建议频率：

- `health`：本机监控每 1 至 5 分钟读取，不公开 health 端口；
- `database-check`：每日一次，异常时停止自动采集并人工检查；
- `backup`：每日一次，以及配置或 Worker 发布前后各一次；
- `verify-backup`：每次备份后或至少每日一次；
- `cleanup-plan`：每周生成并人工审阅；
- `cleanup-apply`：会删除超过保留期的成功队列历史、指标、dead letter 和旧备份，必须单独批准，不能作为无审阅默认任务。

## 9. 日志与轮转

Worker 以 JSON Lines 写 stdout/stderr。服务包装器应分别重定向到 `logs`，不得记录 Agent secret、签名、完整带查询参数 URL、环境变量快照或配置全文。

建议策略：

- 单文件达到 `25-50 MiB` 后轮转；
- 保留 `14-30` 天，并设置总容量上限；
- 先关闭句柄、重命名，再创建新文件；
- 日志目录只允许服务账号写、管理员读；
- 删除任务必须限定专用 `logs` 目录并先提供 dry-run 清单；
- NSSM 的 stdout/stderr 和 rotate 参数只能在用户批准后配置。

## 10. 重启与无人登录验收

以下步骤都需要用户批准，并先在不连接生产数据库的环境执行。

1. 在服务账号上下文运行预检并保存 JSON，要求退出码 `0`。
2. 启动 Ollama 和 Worker，确认 health 正常、SQLite 无损、测试任务可处理。
3. 注销交互用户，不重启电脑，等待至少两个采集周期。
4. 管理员重新登录，确认服务未中断、日志无秘密值、heartbeat 持续。
5. 经批准重启 Windows；不要依赖自动登录。
6. 等待服务延迟窗口，验证 Ollama 仅监听 loopback、服务 Running、模型和 health 正常。
7. 注入独立测试环境候选资讯，确认只能进入待审核草稿，不能直接发布。
8. 验证 SQLite 备份及 manifest；恢复演练只能使用备份副本。
9. 连续运行至少 24 小时，观察显存、推理耗时、积压、重试、磁盘和日志轮转。

验收证据应包含时间、预检 JSON、服务状态、health 摘要、备份校验结果和测试草稿 ID；不得包含密钥、签名或生产数据正文。

## 11. 停止、回滚与故障隔离

停止顺序：

1. 暂停新的 Feed 调度或禁用测试来源。
2. 等待当前单任务完成并记录队列状态。
3. 停止 Worker 服务。
4. 完成 SQLite `backup` 和 `verify-backup`。
5. 仅在没有其他本地应用依赖时停止 Ollama。

回滚原则：

- 回滚 Worker 代码时保留 `data`、`backups`、`cache`、`logs` 和模型目录；
- 不用旧程序直接打开更高 schema 版本 SQLite，先检查 `database-check`；
- 配置回滚使用已审核、无秘密值的版本化配置副本；
- Agent secret 异常时先撤销机器凭证，再签发新凭证；
- 若 Ollama 误绑定非 loopback，先停止 Worker 和 Ollama，获批修正后重新预检；
- 若 Worker 反复崩溃，保持停止，复制日志与备份离线分析，不启用无限快速重启；
- 删除服务、任务、目录、数据库、模型或日志不是常规回滚步骤，必须单独确认。

现有模板可在批准后停止 Worker：

```powershell
.\scripts\Nssm-NewsRadar.ps1 -Action Stop -ConfirmSystemChange
```

不要在故障排查时执行 `Remove`，也不要删除活动 SQLite 或备份。恢复运行前再次执行预检、数据库检查和备份校验。

## 12. 当前未执行事项

本手册提交时没有运行本机依赖检查，没有安装软件、下载模型、创建服务或计划任务，没有修改防火墙、注册表、环境变量或 ACL，也没有启动、停止或重启任何服务。真实机器检测和无人登录验收由项目所有者确认窗口后执行。
