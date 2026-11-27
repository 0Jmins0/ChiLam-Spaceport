# ChiLam-Spaceport P7 管理员工作台及 AI 自动资讯采编系统计划

> 状态：核心实现完成，P7.8 独立环境验收待执行
> 制定日期：2026-11-27
> 最近更新：2026-11-28
> 默认时区：Asia/Hong_Kong
> 原则：安全优先、人工审核、增量扩展、可回滚、不得破坏现有数据

## 1. 目标

在现有 Chilam Is Here 网站上增加混合管理体系和 Local-first 自动资讯采编能力：

```text
公开来源
  -> Windows News Radar Worker
  -> 普通程序去重与 Ollama AI 分析
  -> Agent API 提交候选草稿
  -> 管理员工作台人工审核及修改
  -> 批准并发布
  -> 现有 NewsArticle / SocialPost / Interview 等正式模型
```

现有前台 Edit Mode 保留；新增 `/admin` 用于批量审核、来源配置、运行监控、通知和审计。

## 2. 已确认产品决策

| 决策 | 结论 |
| --- | --- |
| 安全修复顺序 | P7.1 必须先于后台和采集功能 |
| 管理员会话 | 浏览器统一使用 HttpOnly Cookie，不再读取或发送脚本可访问 Bearer token |
| 管理员身份 | 停用遗留 `Admin` 登录，统一使用 `User.role = ADMIN` |
| 留言审核 | 不再直接 APPROVED，进入审核流程 |
| 管理角色 | 第一版仅保留 ADMIN |
| 第一版发布目标 | NewsArticle、SocialPost、Interview |
| 审核操作 | UI 使用单一“批准并发布”；内部保留发布状态机 |
| 默认时区 | Asia/Hong_Kong |
| 通知 | 第一版仅站内通知 |
| 正式内容更新建议 | 延后到 P7.8 以后 |
| 来源核实 | 首批账号、RSS、API 权限由项目所有者确认 |
| AI | 本地 Ollama，默认不调用付费云端 Provider |
| Worker 部署 | 现有 Windows 电脑，不开放公网入口 |
| 候选素材私有存储 | 不新增候选素材 Bucket；候选文件优先留在本地 D 盘 |
| 未知图片授权 | 状态为 UNKNOWN，人工确认后才能上传正式 R2 |

安全审查补充：现有管理员 Edit Mode 会先上传临时文件再提交保存，而正式 R2 Bucket 已公开，无法提供对象级私密性。当前实现因此对 Edit Mode 临时文件使用独立 `R2_PRIVATE_BUCKET_NAME` 并 fail closed；这不改变候选素材留在本地的决策。真实私有 Bucket 的创建、费用和环境变量配置仍需项目所有者在部署前确认；未配置时不得回退到公开临时路径。

## 3. 当前环境基线

2026-11-27 的只读检测结果：

| 项目 | 结果 |
| --- | --- |
| GPU | NVIDIA GeForce RTX 4060 Ti 16GB |
| NVIDIA Driver | 560.94，驱动报告 CUDA 12.6 |
| CPU | Intel Core i7-14700KF，20 核 28 线程 |
| 内存 | 63.84GB |
| 系统 | Windows 11 专业版 64 位，10.0.26200 |
| C 盘 | 199.06GB，总剩余约 13.91GB，不用于模型或缓存 |
| D 盘 | 881.46GB，总剩余约 294.55GB |
| 电源 | 接通交流电时不自动睡眠或休眠 |
| Ollama | 未安装或未检测到 |
| 独立 Node.js / pnpm | 未安装或未加入系统 PATH |
| FFmpeg / Python / CUDA Toolkit | 未检测到有效安装 |

计划数据目录：

```text
D:\ChiLamNewsRadar\
  models\
  data\radar.db
  cache\assets\
  logs\
  backups\
```

软件安装、Windows 服务、模型下载及系统配置修改必须在对应阶段单独确认和验证。

## 4. 安全基线

P7.1 必须完成：

1. 所有正式内容 POST、PUT、PATCH、DELETE 进行服务端权限验证。
2. 修复留言和演出关系接口的未鉴权写入及删除。
3. 将头像、留言图片、管理员媒体和候选素材拆分为不同上传用途。
4. JWT 密钥缺失时 fail closed，管理员验证同时检查 `isActive`。
5. 管理员使用 HttpOnly、Secure、SameSite Cookie；退出和密码修改可撤销会话。
6. 所有公开列表、详情、搜索、相册和关系使用统一可见性规则。
7. 关闭 Next Image 的本地 IP 访问能力。
8. 增加请求 Schema、字段长度、文件类型、大小和频率限制。
9. 候选素材不得在审核前创建正式 `Media`。
10. 浏览器不再读取、保存或发送脚本可访问 JWT；登录、注册和改密只轮换 HttpOnly Cookie。
11. Edit Mode 临时对象只允许写入私有 R2，保存成功后才复制到公开正式路径。

## 5. 管理员工作台

```text
/admin                    概览和待办
/admin/review             AI 待审核收件箱
/admin/review/[id]        草稿编辑、素材和发布
/admin/operations         来源、采集运行及错误
/admin/content            现有内容与待办入口
/admin/import             JSON 导入和预检
/admin/audit              操作审计
/admin/notifications      站内通知
```

工作台由服务端管理员会话保护。桌面端使用高密度侧栏和分栏编辑，移动端使用抽屉导航及固定操作栏。所有指标来自数据库聚合，不使用长期模拟值。

## 6. 审核与发布状态机

```text
PENDING -> IN_REVIEW -> NEEDS_REVISION -> APPROVED
APPROVED -> PUBLISHING -> PUBLISHED
审核节点可进入 REJECTED
发布失败进入 PUBLISH_FAILED，可幂等重试
```

后台只显示“批准并发布”一个主操作。服务端仍区分审核通过、资产晋升、数据库发布和发布失败。

发布要求：

- 乐观锁 `version` 防止覆盖他人修改。
- `IngestionPublication.draftId` 唯一约束防止重复发布。
- 数据库事务创建正式内容、Tag、Media、ContentRelation 和发布记录。
- R2 使用确定性对象 key 和持久化状态处理跨系统补偿。
- 已有正式条目不得被 AI 自动覆盖。

## 7. 数据模型

计划新增：

- `IngestionSource`：来源、平台、方法、关键词、间隔、验证及运行状态。
- `IngestionRun`：执行时间、游标、成功/重复/失败数量和错误。
- `IngestionDraft`：原始内容、AI 建议、人工内容、状态、版本和去重信息。
- `IngestionDraftRevision`：AI 和管理员每次修改的完整快照。
- `IngestionAsset`：来源 URL、本地/暂存状态、哈希、尺寸、版权和排序。
- `IngestionPublication`：草稿与正式内容的一对一发布记录。
- `IngestionAudit`：审核、修改、发布、拒绝和重试操作。
- `AgentCredential`：可撤销、可轮换的机器凭证。
- `AgentRequest`：幂等键、nonce、body hash 和请求状态。
- `AdminNotification`：站内提醒。

候选内容仅存在于 Ingestion 模型；审核前不进入正式内容表。

## 8. Agent API

```text
GET  /api/agent/v1/config
POST /api/agent/v1/ingest        草稿或仅运行记录
POST /api/agent/v1/heartbeat
GET  /api/agent/v1/commands
POST /api/agent/v1/assets/{id}/acquire
POST /api/agent/v1/assets/{id}/complete
POST /api/admin/ingestion/import
```

Agent 只能提交候选草稿、运行记录、心跳和已批准素材的晋升结果。不得发布、删除、修改正式内容或管理用户。

协议必须包含 `schemaVersion`、专用凭证、时间戳、nonce、幂等键、请求限制、日志脱敏和防重放。外部 URL 不在 API 请求期间同步抓取。

## 9. Windows News Radar Worker

```text
workers/news-radar/
  src/adapters/
  src/fetch/
  src/normalize/
  src/dedupe/
  src/ai/
  src/queue/
  src/submission/
  src/monitoring/
  src/service/
contracts/ingestion-v1.schema.json
```

SQLite 表：`source_state`、`fetch_job`、`ai_job`、`asset_job`、`dedupe_record`、`outbox`、`checkpoint`、`run_metric`、`dead_letter`。

采用 WAL、事务领取任务、唯一约束和定期备份。Worker 只进行出站 HTTPS 请求。维护命令提供数据库完整性检查、在线备份、SHA-256 manifest、备份复核、只读清理计划和显式清理执行；清理永不触碰候选素材缓存。

## 10. 本地 AI

默认模型：`qwen3.5:4b`，处理文字和图片。  
复杂文字备选：`qwen3:8b`。  
初始上下文：4096 tokens。  
执行方式：单模型、单任务推理。

```text
OLLAMA_HOST=127.0.0.1:11434
OLLAMA_MODELS=D:\ChiLamNewsRadar\models
OLLAMA_CONTEXT_LENGTH=4096
OLLAMA_MAX_LOADED_MODELS=1
OLLAMA_NUM_PARALLEL=1
OLLAMA_NO_CLOUD=1
```

AI 负责相关性、摘要、分类、标签、独家识别、关联建议、事实不确定性和图片分类。

普通程序负责 URL、external ID、日期格式、来源域名、SHA-256、SimHash、pHash 及基础去重。简体中文摘要由 Ollama 结构化任务生成，并通过人工审核及 P7.8 `simplifiedChinese` 质量标签验收；当前未引入或宣称已部署 OpenCC。

AI 输出必须使用 JSON Schema，并经过 Zod/Ajv 和业务规则校验。失败时最多重试两次，再按规则切换 `qwen3:8b` 或进入人工处理。AI 不得生成输入中不存在的来源、日期、采访内容或授权状态。

云端 AI Provider 只保留关闭状态的接口，不自动回退或产生费用。

## 11. 候选素材与 R2

由于不新增私有 Bucket，候选文件默认留在本地 D 盘：

1. RSS/Atom 只发现候选素材 URL、MIME 和来源页面，不自动下载。
2. 网站以 `UNKNOWN` 授权状态保存候选元数据，管理员通过来源 URL 或原文页面核实。
3. 管理员将素材标记为 `APPROVED + ALLOWED` 后，显式创建下载分析任务。
4. Worker 在租约内安全下载，验证魔数、大小和尺寸，写入本地内容寻址私有缓存。
5. Ollama 仅分析图片内容和相关性，不推断摄影师、版权或授权状态。
6. 管理员确认最终素材后创建独立晋升任务，Worker 获取短时 R2 presigned PUT 并上传。
7. 网站通过 R2 HEAD 校验对象后创建正式 `Media`，再由发布事务关联正式内容。

`UNKNOWN` 素材不能自动晋升；管理员必须确认可用授权状态或选择合法嵌入。

## 12. Windows 无人值守

安装阶段必须验证 Ollama 和 Node Worker 在重启且无人登录时运行：

- 以 Windows Service 或等效启动任务运行。
- 使用低权限专用账号和受限目录 ACL。
- Ollama 仅监听 loopback，不创建入站防火墙规则。
- Worker 等待 Ollama health，使用指数退避。
- 异常退出自动恢复，断网任务保留在 Outbox。
- 重启后不重复提交或发布。

必须通过真实重启测试，不以“已配置启动项”代替验收。

## 13. 监控

采集并上报：

- GPU 显存、利用率、温度和功耗。
- 模型加载、prompt/output token 和推理耗时。
- 队列长度、最老任务年龄和 dead letter 数量。
- 来源成功率、连续失败和访问受限状态。
- Agent API 延迟、Outbox、Worker/Ollama 心跳。
- C/D 盘剩余空间。

初始警戒：D 盘低于 50GB 警告、20GB 暂停媒体下载；GPU 显存超过 90% 暂停新推理；来源连续失败三次报警；Worker 五分钟无心跳报警。

## 14. faster-whisper 预留

```text
获准音视频
  -> FFmpeg 提取音频
  -> faster-whisper 粤语转录及时间戳
  -> AI 标点和繁简转换
  -> 人工校对
  -> IngestionDraft
  -> Interview
```

转录草稿不得直接覆盖正式 Interview。CUDA、cuDNN、Python 和模型版本在实施时单独验证。

## 15. 阶段计划与验收门

### P7.0 规划与环境

- [x] 本地架构和安全审查
- [x] 硬件及运行环境只读检测
- [x] 产品决策确认
- [x] P7 计划文档
- [ ] 安装及模型基准方案审批

### P7.1 安全修复

- [x] 正式写接口权限封闭
- [x] 上传用途隔离
- [x] 管理员 HttpOnly 会话
- [x] 停用遗留 Admin 登录
- [x] 公开可见性统一
- [x] SSRF、字段限制和限流基础
- [x] 安全回归测试
- [x] 浏览器 Cookie-only 会话和遗留 localStorage JWT 清理
- [x] 管理员 Edit Mode 私有暂存及保存后公开晋升

验收门：游客和 USER 无法创建正式内容；隐藏内容不从任何公开入口泄露。

当前验收记录（2026-11-28）：安全回归测试 17/17、根项目全部回归测试 101/101、TypeScript 类型检查及本次变更定向 ESLint 均通过。使用不可达的本地虚拟 `DATABASE_URL` 完成 `pnpm build`，包括 Prisma Client 生成、Next.js 编译、类型检查、页面数据收集和 42 个静态页面生成；未读取生产数据库，也未执行数据库迁移。真实 `R2_PRIVATE_BUCKET_NAME` 尚未创建或联调。

### P7.2 管理员工作台

- [x] `/admin` 服务端权限保护
- [x] 后台布局和导航入口
- [x] 真实 Dashboard 指标
- [x] 桌面和移动端响应式骨架
- [x] 采集、审核、素材和发布集中审计时间线

### P7.3 草稿审核

- [x] Ingestion Schema 和保留数据迁移文件
- [x] Inbox、筛选、分页和批量操作
- [x] 草稿编辑器、乐观锁、版本快照和审计
- [x] 候选素材元数据、授权及人工审核
- [x] 列表/卡片视图、平台筛选、AI 目标回退和发布前私有预览
- [x] 草稿只保存人工实际修改字段，避免覆盖 AI 建议或既有人工值
- [x] 结构化现有内容关联选择器、Interview 人工元数据和独立人工核实状态
- [x] 素材来源、作者、版权说明和授权说明分字段编辑与审计

### P7.4 幂等发布

- [x] NewsArticle / SocialPost / Interview 发布
- [x] Tag、ContentRelation 和已晋升 Media 关联
- [x] 并发保护、失败状态、超时认领恢复和幂等重试
- [x] 管理员批准后的候选文件正式 R2 晋升、租约绑定及失败补偿
- [x] Agent 请求全端点 CAS 租约恢复和已持久化草稿对账
- [x] R2 晋升提交失败后的来源证明、引用复核和并发安全补偿

当前验收记录（2026-11-28）：P7 自动测试已并入根项目 101 项回归测试并全部通过，TypeScript 与 P7 定向 ESLint 通过。完整 ESLint 仍只有既有脚本 9 个 `no-explicit-any` 错误和 3 个旧警告；全量 Prettier 基线仍有 196 个历史文件未格式化，本次 P7 目标文件均通过。生产构建已使用不可达的本地虚拟数据库地址完整通过。未执行迁移或生产数据库操作。

### P7.5 Agent 与本地 Worker

- [x] Agent API、机器凭证和管理员 JSON 导入
- [x] 共享 ingestion v1 JSON Schema 和 AI 来源字段
- [x] SQLite WAL 队列、幂等 Outbox、重试和 dead letter
- [x] Ollama Provider、4096 context、结构化输出和单任务串行推理
- [x] 服务端心跳模型/API、后台健康展示和 Worker 本地指标
- [x] Worker 定时心跳发送、远程已验证来源同步及失效配置保留
- [x] Ollama 默认模型 readiness 门禁，缺少模型时 AI 队列不领取且其他队列继续
- [x] SQLite 在线备份、完整性复核、保留策略和显式清理命令
- [x] GPU、磁盘、最老待处理任务、维护状态和积压健康上报
- [x] 只读 Windows 预检脚本和无人值守运行、回滚及验收手册

### P7.6 自动采集

- [ ] 经确认的 RSS/API 来源
- [x] RSS/Atom SSRF、DNS 固定、重定向复核和 XML 安全
- [x] 可配置检查间隔、七天回溯窗口和断点去重
- [x] RSS/Atom -> Ollama -> ingestion Outbox 闭环
- [x] 来源成功、无更新、失败和访问受限结果通过 Outbox 上报后台

### P7.7 媒体和通知

- [x] 本地候选媒体安全缓存边界和串行晋升执行器
- [x] RSS/Atom 候选媒体元数据发现、去重和数量上限
- [x] 管理员授权后的安全下载、内容寻址缓存和 Ollama 图片分类
- [x] 授权确认、短时签名上传、R2 HEAD 校验和正式 Media 创建
- [x] S 级、官方、失败、积压及发布失败站内通知与八分组真实数据日报
- [x] 私有 Edit Mode 孤立临时对象预览、精确确认和限量清理
- [ ] 经项目所有者确认的真实来源媒体联调和授权流程验收

### P7.8 回溯验收

- [x] 离线评估协议和 CLI：覆盖率、分类、独家识别、摘要质量、素材分类及重复检测
- [x] 合成数据集、严格输入上限、失败原因聚合和输出脱敏测试
- [ ] 完整自然周和滚动七天测试
- [ ] 覆盖率、分类、摘要和图片识别评估
- [ ] Windows 重启及无人登录测试
- [ ] 性能、清理、备份和恢复演练

当前实施记录（2026-11-28）：根项目回归测试 101 项、Worker 回归测试 90 项全部通过；根项目与 Worker TypeScript、P7 定向 ESLint、目标文件 Prettier、diff check、Prisma validate/generate 和 `pnpm build` 均通过。所有 Prisma 变更仅生成 additive migration 文件，未连接或迁移生产数据库。Worker 已具备审批后图片下载、20MiB 硬上限、逐跳 SSRF 校验、JPEG/PNG/GIF/WebP 魔数及尺寸验证、内容寻址私有缓存、单任务 Ollama 图片分析、租约幂等回调、在线备份、保留清理命令和完全离线的 P7.8 评估 CLI。真实来源、真实 Ollama、私有 R2、Windows Service、重启无人登录、备份恢复演练和完整自然周回溯仍未执行。

## 16. 测试策略

- 单元测试：JWT、状态机、URL、去重、Schema、SSRF、字段锁定。
- API 集成：游客、USER、ADMIN、Agent 权限矩阵。
- 并发：重复发布、双人审核、失败重试和唯一约束。
- 可见性：首页、列表、详情、搜索、相册、关系和时间线。
- 媒体：类型欺骗、大小、对象归属、一次性上传和重复完成。
- Worker：断网、崩溃、SQLite 恢复、Ollama 不可用和重启。
- E2E：桌面与移动端审核和发布。
- 每阶段运行最小测试；阶段合并运行 lint、format、类型检查、业务测试和 build。

## 17. Git 策略

- 文档、安全、Schema、后台、发布、Worker 和测试分别提交。
- 提交前运行 `git status` 并检查 diff。
- 阶段验收失败时不进入下一阶段。
- 不 force push、不重写历史、不自动部署生产。
- migration 只新增或保留数据，不运行 `prisma db seed`。

建议提交节奏：

```text
docs: add P7 AI ingestion implementation plan
fix(security): enforce admin write authorization
fix(security): isolate upload purposes and visibility
feat(admin): add protected admin workspace
feat(ingestion): add draft review schema and inbox
feat(ingestion): add idempotent publication workflow
feat(agent): add versioned ingestion API and JSON import
feat(radar): add local SQLite and Ollama worker
feat(media): add approved asset promotion
test(p7): add security and ingestion regression coverage
```

## 18. 回滚原则

- 使用 `ADMIN_WORKBENCH_ENABLED`、`INGESTION_AGENT_ENABLED`、`INGESTION_PUBLISH_ENABLED` 功能开关。
- 数据库采用 expand-contract；应用可回退但不删除草稿和审计表。
- 发布失败保留状态和重试信息，不回滚为未审核。
- R2 孤立对象经过宽限期和引用检查后再清理。
- 保留现有 Edit Mode，P7 故障时仍可维护正式内容。

## 19. 禁止事项

- 不执行 `prisma db seed`。
- 不清空、批量删除或重建现有数据库。
- 不把生产密钥或 Agent secret 写入 Git。
- 不让 Worker 直接连接生产数据库或持有管理员 JWT。
- 不自动发布、删除或覆盖正式内容。
- 不绕过登录、验证码、付费墙或平台访问控制。
- 不自动搬运未确认授权的图片、视频、全文或杂志扫描。
- 不公开 Ollama 端口。
- 不将未经测试的阶段标记为完成。
