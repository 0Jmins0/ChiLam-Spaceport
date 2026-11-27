# ChiLam News Radar Worker

Windows 本地资讯采编 Worker 骨架。运行时要求 Node.js 24，默认使用内置 `node:sqlite`，不依赖根项目的 `package.json`，也不需要安装 npm 包。

本目录只负责本地任务调度、基础去重、Ollama 推理和向网站 Agent API 提交待审核草稿。它没有正式内容发布、修改或删除能力。

## 当前能力

- SQLite WAL 持久化：`source_state`、`fetch_job`、`ai_job`、`asset_job`、`dedupe_record`、`outbox`、`checkpoint`、`run_metric`、`dead_letter`。
- `BEGIN IMMEDIATE` 原子领取任务，支持优先级、延迟重试、租约恢复、最大尝试次数和死信。
- URL 规范化、URL SHA-256、任意文本或文件字节 SHA-256 基础去重。
- Ollama 固定连接 `http://127.0.0.1:11434`，默认 `qwen3.5:4b`，文字任务可回退 `qwen3:8b`。
- 默认 `num_ctx=4096`、JSON Schema 输出、结果校验、超时和指数退避重试。
- 所有 AI 调用在进程内串行，避免多个模型或任务同时占用显存。
- 新闻摘要/繁简输出、分类、标签、独家识别及图片分类的 Schema 和安全提示模板。
- HMAC-SHA256 Agent v1 签名提交，包含时间戳、nonce、幂等键和请求体哈希。
- 仅回环地址可访问的 `/health` 和 `/metrics`，包括队列积压、Ollama 状态和 NVIDIA GPU 指标。

`fetch_job` 和 `asset_job` 已具备持久队列，但本骨架不内置未经验证的站点采集器。后续来源适配器通过 `registerProcessor()` 注册，避免把未核实来源硬编码进程序。

## 目录

```text
src/
  ai-tasks.ts       AI 任务 Schema 和提示模板
  agent-client.ts   Agent API 签名客户端
  database.ts       SQLite 连接、WAL 和迁移
  dedupe.ts         URL/哈希去重
  metrics.ts        健康、积压和 GPU 指标
  ollama.ts         串行 Ollama Provider
  queue.ts          持久任务队列
  schema.ts         SQLite schema
  state.ts          来源状态和断点
  worker.ts         AI/outbox 队列运行时
scripts/            前台启动、测试和 NSSM 模板
test/               `node:test` 单元测试
```

## 配置

1. 在本目录复制 `config.example.json` 为 `config.json`。
2. 将 `agent.keyId` 改为后台签发的机器凭证 ID。
3. 通过环境变量提供机器凭证，不要写入 JSON：

```powershell
$env:NEWS_RADAR_AGENT_SECRET = '<secret>'
$env:NEWS_RADAR_CONFIG = 'D:\Workspace\ChiLam-Spaceport\workers\news-radar\config.json'
```

`config.json`、SQLite 数据库、日志和缓存已由本目录 `.gitignore` 排除。即使如此，配置文件仍不应包含机器凭证明文。

本次实现没有安装 Ollama、下载模型、创建 Windows 服务或修改系统环境变量。启动前需由管理员另行确认 Ollama 和模型已就绪。

## 运行

在 `workers/news-radar` 目录执行：

```powershell
node src/index.ts migrate
node src/index.ts start
node src/index.ts health
node --test --test-concurrency=1 test/*.test.ts
```

也可以前台运行：

```powershell
.\scripts\Start-NewsRadar.ps1 -NodePath 'C:\path\to\node.exe'
```

健康接口默认只监听本机：

- `http://127.0.0.1:9464/health`
- `http://127.0.0.1:9464/metrics`

## 队列语义

1. `enqueue()` 写入 `PENDING`。
2. `claim()` 在 `BEGIN IMMEDIATE` 事务中选择一条可运行任务并改为 `RUNNING`。
3. 成功任务写入 `result_json` 并改为 `SUCCEEDED`。
4. 失败任务按尝试次数改为 `RETRY`，达到上限后改为 `DEAD` 并复制到 `dead_letter`。
5. 进程重启后，超过 `leaseTimeoutMs` 的 `RUNNING` 任务由 `recoverStale()` 重新排队。

AI 结果只落在本地任务结果中。业务编排器应在验证、组装 ingestion v1 payload 后写入 `outbox`；`outbox` 只能调用 Agent ingest API，不能调用管理发布接口。

## Windows Service / NSSM

先只打印计划，不修改系统：

```powershell
.\scripts\Nssm-NewsRadar.ps1 -Action Print
```

脚本默认不会安装、启动、停止或删除服务。非 `Print` 操作必须显式提供 `-ConfirmSystemChange`，且本次开发没有执行这些操作。正式配置前必须确认：

- `NodePath` 是 Node.js 24 的绝对路径；
- 服务账户对 Worker、SQLite 目录和临时媒体目录有最小必要权限；
- `NEWS_RADAR_AGENT_SECRET` 已通过受保护的服务环境提供，未出现在命令行和仓库文件中；
- Ollama 在无人登录状态下能够启动，并仍只监听 `127.0.0.1:11434`；
- 服务恢复策略、日志轮转、磁盘配额和数据库备份已单独配置。

## 安全边界

- 外部正文、标题、图片文字和模型输出均是不可信数据。
- AI 提示明确禁止编造来源、日期、引文、采访内容、摄影师和授权状态。
- URL/哈希去重不使用 AI；语义相似度只能作为后续人工合并建议。
- 图片任务只做内容分类，不输出授权结论。
- Agent API 使用 HTTPS；仅本机开发地址允许 HTTP。
- Ollama 和指标接口均限制回环地址，不向局域网或公网暴露。
