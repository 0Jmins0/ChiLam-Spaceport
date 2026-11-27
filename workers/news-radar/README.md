# ChiLam News Radar Worker

Windows 本地资讯采编 Worker 骨架。运行时要求 Node.js 24，默认使用内置 `node:sqlite`，不依赖根项目的 `package.json`，也不需要安装 npm 包。

本目录只负责本地任务调度、基础去重、Ollama 推理和向网站 Agent API 提交待审核草稿。它没有正式内容发布、修改或删除能力。

## 当前能力

- SQLite WAL 持久化：`source_state`、`fetch_job`、`ai_job`、`asset_job`、`dedupe_record`、`outbox`、`checkpoint`、`run_metric`、`dead_letter`。
- `BEGIN IMMEDIATE` 原子领取任务，支持优先级、延迟重试、租约恢复、最大尝试次数和死信。
- URL 规范化、URL SHA-256、任意文本或文件字节 SHA-256 基础去重。
- Ollama 固定连接 `http://127.0.0.1:11434`，默认 `qwen3.5:4b`，文字任务可回退 `qwen3:8b`。
- AI Provider 默认且仅允许 `OLLAMA`；云端 Provider 只是关闭状态的配置预留，启用或切换时 Worker 会 fail closed，不会自动产生 API 费用。
- 默认 `num_ctx=4096`、JSON Schema 输出、结果校验、超时和指数退避重试。
- 所有 AI 调用在进程内串行，避免多个模型或任务同时占用显存。
- 新闻摘要/繁简输出、分类、标签、独家识别及图片分类的 Schema 和安全提示模板。
- HMAC-SHA256 Agent v1 签名提交，包含时间戳、nonce、幂等键和请求体哈希。
- 仅回环地址可访问的 `/health` 和 `/metrics`，包括队列积压、Ollama 状态和 NVIDIA GPU 指标。
- 可配置 RSS 2.0 / Atom 采集，支持 ETag、Last-Modified、304、来源断点、最近 7 天滚动补查和规范化 `ai_job`。
- 从 `media:content`、`media:thumbnail`、RSS `enclosure` 和 Atom `link rel=enclosure` 发现候选媒体元数据；单条最多 20 个，只记录公开 URL、类型和 Feed 声明的 MIME，不下载媒体文件。
- RSS AI 编排在 `relevant=true` 时生成 ingestion v1 单草稿并持久化到 `outbox`；稳定指纹同时约束本地 dedupe key 与服务端 idempotency key。
- RSS 请求执行 URL 初筛、A/AAAA 全量检查、重定向逐跳复核、连接地址固定和 `remoteAddress` 校验。
- 串行媒体晋升执行器：签名轮询命令、私有缓存复核、流式 PUT 和签名完成回报。
- 可选远程运行配置：签名读取后台已启用且已验证的 RSS/Atom 来源，本地来源按 `key` 合并，远程配置覆盖同名来源。
- 可选后台心跳：立即并按配置周期上报 Ollama、GPU、队列、进程内存和数据库所在磁盘剩余空间，不上报数据库路径或机器凭证。
- SQLite 在线运维：使用 Node.js `node:sqlite` 原生 `backup()` 写入 `.partial`，通过 `integrity_check`、`foreign_key_check`、`user_version` 后原子重命名，并生成 SHA-256 manifest。
- 本机健康监控包含各队列最老待处理任务年龄、数据库磁盘剩余空间和维护状态；`/health` 不返回数据库或备份目录的本地路径。
- 每次 RSS/Atom 抓取尝试都会经现有 `outbox` 提交 run-only ingestion v1 运行记录；成功、访问受限和失败分别记录，且不具备发布能力。
- P7.8 离线回溯评估 CLI：只读取本地规范化 JSON，不加载运行配置、不打开 SQLite、不调用 Ollama、不访问 Agent API 或网络，输出可机器读取的聚合 JSON。

RSS/Atom 来源只从 `config.json` 或 SQLite `source_state.metadata_json` 读取，代码不包含媒体名称、账号或 Feed 地址。配置示例默认禁用占位来源，管理员验证真实来源后才能启用。

## 目录

```text
src/
  ai-tasks.ts       AI 任务 Schema 和提示模板
  agent-client.ts   Agent API 签名客户端
  asset-promotion.ts 媒体晋升命令轮询、持久任务和完成回报
  database.ts       SQLite 连接、WAL 和迁移
  dedupe.ts         URL/哈希去重
  feed-parser.ts     零依赖 RSS 2.0 / Atom 常见字段解析
  evaluation.ts      P7.8 离线数据校验、指标计算和脱敏报告
  maintenance.ts     SQLite 检查、在线备份、校验和保留策略
  metrics.ts        健康、积压和 GPU 指标
  ollama.ts         串行 Ollama Provider
  presigned-upload.ts 严格 requiredHeaders 的无重定向 PUT
  queue.ts          持久任务队列
  rss-atom.ts        Feed 来源同步、调度、断点和 AI 入队
  safe-http.ts       DNS/重定向/连接固定 SSRF 防护
  secure-cache.ts    cacheRoot 路径约束、文件/MIME/大小/哈希复核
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

`feeds.sources` 是可审查的来源清单，每项支持：

- `key`、`name`、`url`：稳定来源标识、显示名和已验证 Feed 地址；
- `enabled`：未核实来源保持 `false`；
- `intervalMs`：检查间隔，不能依赖 Worker 轮询频率代替来源节流；
- `priority`：生成的 `fetch_job` 和 `ai_job` 优先级；
- `feeds.lookbackDays`：首次及滚动补查窗口，默认 7 天，允许 1-30 天；有来源日期且早于窗口的条目只写 checkpoint，不生成 AI 任务；
- `requestTimeoutMs`、`maxItemsPerPoll`：单次网络与入队边界。

`remoteConfig.enabled` 默认关闭。启用后，Worker 在 Feed scheduler 启动前先签名读取 `agent.configPath`，之后按 `remoteConfig.refreshIntervalMs` 刷新。远程来源只接受 `config-v1`、ingestion `1.0`、本地 Ollama 且禁止直接发布的策略；任一字段非法时保留上一份有效配置。远程删除的纯远程来源会在下一次有效刷新后标记为 `DISABLED`，不会继续调度。Feed URL 在实际抓取时仍执行 DNS 固定和 SSRF 校验。

`heartbeat.enabled` 默认关闭。启用后，Worker 启动时立即向 `agent.heartbeatPath` 发送 `heartbeat-v1`，之后按 `heartbeat.intervalMs` 重复。心跳失败只记录脱敏且有长度上限的错误，不停止 fetch、AI、outbox 或 asset 队列；进程停止时会清理定时器。

`maintenance` 控制本地 SQLite 运维和健康阈值：

- `backupDirectory`：备份、manifest 和无路径维护状态文件的目录，默认 `./data/backups`；
- `successfulQueueRetentionDays`：仅清理 `SUCCEEDED` 队列历史，默认 30 天；`PENDING`、`RUNNING`、`RETRY` 和 `DEAD` 不会被该策略删除；
- `metricsRetentionDays`：`run_metric` 保留天数，默认 30 天；
- `deadLetterRetentionDays`：`dead_letter` 保留天数，默认 90 天；
- `backupRetentionDays`：已完成且带有效 manifest 的旧备份保留天数，默认 30 天，并始终保留最新一份；
- `backupOverdueHours`：最近成功备份超过该时间后，健康状态降级，默认 48 小时；
- `minimumFreeDiskMb`：数据库所在磁盘低于该值时健康状态降级，默认 2048 MiB；
- `pendingAgeWarningSeconds`：任一队列最老 `PENDING`/`RETRY` 任务超过该年龄时健康状态降级，默认 3600 秒。

清理策略从不自动删除 `assetPromotion.cacheRoot` 下的候选素材。素材缓存只能在服务端最终状态得到确认后，由独立、可审计的流程处理。

启动时配置会同步到 `source_state`。也可以由受控管理流程直接写入 `source_state`，但 `metadata_json` 必须包含 `adapter: "RSS_ATOM"`、URL、启用状态、间隔、超时和单次条目上限。`nextCheckAt`、最近结果、HTTP 状态、ETag、Last-Modified 和 checkpoint 由 Worker 维护，不应由采集内容覆盖。

采集器只下载 Feed 本身，不自动抓取条目正文，不提交 Cookie、登录凭证，不绕过验证码、付费墙或访问控制。HTTP `401`、`403`、`407`、`451` 以及返回 HTML 的 Feed 入口记录为 `ACCESS_RESTRICTED`；HTTP `204`、空增量和 `304` 记录为无更新，不与访问受限混淆。ingestion v1 暂无 `NO_UPDATE` outcome，因此 `204`/`304` 的 run-only 记录使用 `SUCCESS` 且三个计数均为 0；来源已禁用时，残留 fetch job 只在本地结束，不提交运行记录，避免把服务端来源状态重新标记为成功。

Feed 媒体发现只解析条目内公开声明的元数据，不请求候选 URL、不探测文件大小或哈希，也不推断版权、摄影师或授权状态。相关资讯提交的候选资产固定为 `rightsStatus: UNKNOWN`，必须由管理员核验授权后才能进入后续私有缓存和正式媒体流程；AI 判定为不相关的条目不会提交候选资产。

### 媒体晋升

`assetPromotion.enabled` 默认关闭。启用前必须创建一个仅供 Worker 服务账户访问的物理目录，并将 `cacheRoot` 指向该目录；`cacheRoot` 自身、父路径及候选文件路径不能经过 symlink、junction 或其他 reparse point。

执行流程：

1. 使用 fresh nonce 和幂等键签名轮询 `GET /api/agent/v1/commands`。
2. 同一时间最多保留一个活跃 `asset_job`，避免并行读取或上传多个候选文件。
3. 将 `localCacheKey` 作为 opaque relative key 解析到 `cacheRoot`，重新验证 regular file、MIME、精确大小和 SHA-256。
4. 使用命令中的全部 `upload.requiredHeaders` 流式 PUT；客户端使用 `redirect: "manual"` 并拒绝任何 3xx。
5. 成功时签名回报 `POST /api/agent/v1/assets/{id}/complete`。临时失败保留指数退避；最终失败回报截断错误并进入本地 `dead_letter`。

执行器不会删除或移动本地候选文件。成功只记录在 `asset_job` 结果及服务端晋升状态中，缓存清理由后续独立、可审计的保留策略负责。

本次实现没有安装 Ollama、下载模型、创建 Windows 服务或修改系统环境变量。启动前需由管理员另行确认 Ollama 和模型已就绪。

## 运行

在 `workers/news-radar` 目录执行：

```powershell
node src/index.ts migrate
node src/index.ts start
node src/index.ts health
node src/index.ts database-check
node src/index.ts backup
node src/index.ts verify-backup
node src/index.ts cleanup-plan
node src/index.ts cleanup-apply
node src/index.ts evaluate test/fixtures/evaluation-synthetic.json
node --test --test-concurrency=1 test/*.test.ts
```

### P7.8 离线回溯评估

输入协议版本为 `p7.8-evaluation-v1`。数据集根对象只允许 `schemaVersion`、`datasetId` 和 `records`；每条记录只保存 benchmark 标签、聚合所需的摘要输出、素材标签和安全原因码，不接受正文、URL 或文件路径字段。仓库中的 `test/fixtures/evaluation-synthetic.json` 仅用于自动测试，后续最近一周真实资讯数据集不得提交到仓库。

最小输入示例：

```json
{
  "schemaVersion": "p7.8-evaluation-v1",
  "datasetId": "local-week-001",
  "records": [
    {
      "id": "record-001",
      "status": "EVALUATED",
      "expected": {
        "discovered": true,
        "relevant": true,
        "targetType": "NEWS_ARTICLE",
        "exclusive": false,
        "duplicate": false
      },
      "actual": {
        "discovered": true,
        "relevant": true,
        "targetType": "NEWS_ARTICLE",
        "exclusive": false,
        "summary": "用于评估的模型摘要。",
        "summaryAssessment": {
          "faithful": true,
          "concise": true,
          "simplifiedChinese": true,
          "noFabrication": true
        },
        "duplicate": false
      },
      "assets": [
        {
          "id": "asset-001",
          "status": "EVALUATED",
          "expectedRelevant": true,
          "actualRelevant": true
        }
      ]
    }
  ]
}
```

`status` 仅允许 `EVALUATED`、`FAILED`、`SKIPPED`。失败或跳过项必须提供大写下划线原因码，例如 `ACCESS_RESTRICTED`；原因码会按记录和素材分别聚合。目标类型仅允许 `NEWS_ARTICLE`、`SOCIAL_POST`、`INTERVIEW`。

报告协议版本为 `p7.8-evaluation-report-v1`，包含：

- 有成对 `expected.discovered` / `actual.discovered` 标记时的采集覆盖率；
- 相关性和目标分类准确率；
- 独家识别 precision、recall、F1；
- 摘要存在率以及字符长度 min、max、mean、median、p95；
- 不含原文的摘要质量标签聚合：忠实、简洁、简体中文、无编造四个维度分别输出 `evaluated`、`pass`、`rate`，并输出四项同时通过的 overall pass rate；
- 素材相关性分类准确率；
- 重复检测命中、误报、漏报、命中率和误报率；
- 记录及素材的失败、跳过数量与原因码计数。

输入文件上限为 5 MiB、记录上限为 10000 条、每条记录素材上限为 100 个、摘要上限为 5000 个 Unicode 字符。CLI 只向 stdout 输出成功报告，失败时向 stderr 输出脱敏错误 JSON；两者都不包含正文或本地输入路径。

`actual.summaryAssessment` 是人工或离线规则给出的 benchmark 标签，不是模型自评。该对象可省略；一旦提供，四个布尔字段必须完整且 `actual.summary` 必须非空。只有 `EVALUATED` 记录进入质量分母，`FAILED` 和 `SKIPPED` 即使带有部分结果也不会计入。

### SQLite 运维命令

- `database-check`：检查当前数据库完整性、外键和 schema 版本，失败时设置非零退出码。
- `backup`：在线备份当前 WAL 数据库。只有 `.partial` 通过完整性、外键和 schema 版本检查后才会成为正式 `.sqlite`，随后写入包含文件名、字节数、SHA-256、版本和时间的 manifest。
- `verify-backup [manifest-file]`：重新验证指定 manifest；省略文件名时验证最新备份。参数只接受配置备份目录内的 basename，不能读取任意路径。
- `cleanup-plan`：只输出将清理的成功队列行数、旧指标、旧死信和旧备份文件名，不删除数据。
- `cleanup-apply`：显式执行与最新计算结果相同边界的清理。建议先人工审阅 `cleanup-plan`，并避免与另一维护命令并发运行。

计划任务建议按以下顺序执行：每天 `database-check`，每天或每次重要配置变更后 `backup`，定期 `verify-backup`，先审阅 `cleanup-plan` 后再单独安排 `cleanup-apply`。这些命令不访问 Ollama、Agent API 或外部网络。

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

通用 AI 任务只保存结构化结果。`rss_atom_analyze` 使用专用编排器：不相关条目正常完成且不生成 outbox；相关条目把来源字段和 AI 建议分开组装为 ingestion v1。原始 URL、标题、时间和摘要只取自 feed，缺失 URL 时拒绝提交，缺失日期时写入人工核实 uncertainty。`outbox` 只能调用 Agent ingest API，不能调用管理发布接口。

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
- Windows 任务计划程序或服务包装器只调用上述独立运维命令；不要把 `cleanup-apply` 与 Worker 启动参数混在同一条无人审核的命令中。

## 安全边界

- 外部正文、标题、图片文字和模型输出均是不可信数据。
- AI 提示明确禁止编造来源、日期、引文、采访内容、摄影师和授权状态。
- URL/哈希去重不使用 AI；语义相似度只能作为后续人工合并建议。
- 图片任务只做内容分类，不输出授权结论。
- Agent API 使用 HTTPS；仅本机开发地址允许 HTTP。
- Ollama 和指标接口均限制回环地址，不向局域网或公网暴露。
- Feed 仅允许标准端口 HTTP/HTTPS，禁止 URL 凭证；DNS 任一 A/AAAA 结果属于本机、内网、链路本地、保留或文档地址时整次请求失败。
- 每次重定向重新执行 URL 与 DNS 检查；实际连接使用已检查地址，并验证 socket `remoteAddress` 与固定地址一致。
- Feed XML 禁止 DTD/ENTITY，响应解压后受大小限制；当前零依赖解析器只接受 UTF-8/ASCII RSS 2.0 与 Atom。
- `localCacheKey` 不被当作任意路径；绝对路径、驱动器、反斜杠、空段、`.`、`..`、symlink、junction 和 cacheRoot 逃逸全部拒绝。
- 上传前文件句柄保持打开并重复检查文件状态；R2 服务端仍会在创建正式 `Media` 前再次 HEAD 校验大小、MIME 和 SHA-256。
- Presigned PUT 只允许 HTTPS，不跟随重定向，不记录签名 URL，也不删除本地文件。
