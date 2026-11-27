# 开发计划

## 阶段总览

| 阶段 | 内容 | 状态 |
|------|------|------|
| P0 - 项目初始化 | 技术栈搭建、数据库设计、项目骨架 | ✅ 已完成 |
| P1 - 核心页面 | 首页 + 动态模块（最核心的内容展示） | ✅ 已完成 |
| P2 - 作品模块 | 影视 + 演出（作品信息与关联内容） | ✅ 已完成 |
| P3 - 活动与资料 | 活动 + 资料库（代言、访谈、杂志、专辑） | ✅ 已完成 |
| P4 - 互动与管理 | 留言板 + 公告 + 后台管理系统 | ✅ 已完成 |
| UI 调整 | 导航/筛选优化 + 用户系统 + 个人页面 + 全站检索 | ✅ 已完成 |
| P6 - 用户反馈迭代 | 体验修复、访谈重做、瀑布流、留言增强、相册、编辑模式等 | 🔄 进行中 |
| P7 - 管理员工作台与 AI 采编 | 安全加固、草稿审核、Agent API、本地 Worker、Ollama 与媒体链路 | 🔄 代码链路完成，P7.8 环境验收待执行 |
| P5 - 优化上线 | SEO、性能优化、域名部署、上线 | 待开始 |

---

## P7 - 管理员工作台与 AI 自动资讯采编

详细架构、阶段验收门、Local-first AI 方案及风险控制见 `docs/P7_AI_INGESTION_PLAN.md`。P7 使用独立功能开关、保留数据迁移和分阶段提交，不直接操作生产数据库。

---

## P0 - 项目初始化 (详细)

### P0.1 技术环境搭建 ✅ (2026-06-02)
- [x] 初始化 Next.js 16 项目 (App Router + TypeScript + Tailwind CSS v4)
- [x] 配置 pnpm、ESLint、Prettier
- [x] 配置 Prisma + PostgreSQL 连接 (已初始化，Schema 待设计)
- [x] 创建 Git 仓库、.gitignore
- [x] 配置环境变量 (.env.local)

### P0.2 数据库设计 ✅ (2026-06-05)
- [x] 设计核心数据表 Schema (Prisma) — 基于 Database_Design_v1.md
  - 10 个枚举 + 22 张表（含 User + Like），详见 `prisma/schema.prisma`
  - `Category` 栏目树、`Tag` 全站标签、`Media` 统一媒体
  - `Production` 影视、`Performance` 演出、`PerformanceMedia` 官摄、`FanShot` 饭拍
  - `Endorsement` 代言、`Interview` 访谈、`Album` 专辑、`Magazine` 杂志
  - `SocialPost` 社交媒体、`NewsArticle` 新闻、`Sighting` 路透
  - `TimelineEvent` 时间线、`Guestbook` 留言、`Comment` 评论
  - `Announcement` 公告、`Admin` 管理员
  - `ContentRelation` 跨内容关联（多态）
- [x] 配置 Supabase 连接 (Session pooler, ap-northeast-2)
- [x] 创建数据库迁移文件 `20260605164411_init` (20 张表已同步)
- [x] 生成 Prisma Client
- [ ] 编写 Seed 数据 (测试用)

### P0.3 项目骨架 ✅ (2026-06-06)
- [x] 创建基础布局 (Header/Footer/Navigation)
- [x] 创建各栏目空页面路由
- [x] 设计全局样式 (颜色、字体、间距)
- [x] 创建通用组件 (Card、Tag、ImageGallery、Timeline)

### P0.4 基础服务配置
- [x] 注册 Supabase 项目 (已配置, ap-northeast-2)
- [x] 配置 Cloudflare R2 (Bucket: chilam-media, r2.dev 公开访问, AWS SDK v3)
- [ ] 配置 Vercel 部署 (https://chilam-spaceport.vercel.app/)

---

## P1 - 核心页面 ✅ (2026-06-06)

### P1.1 首页 ✅
- [x] 重要节点时间线组件 (最新动态在最上方)
- [x] 大图展示区（保持 Hero 区域）
- [x] 一句话展示（tagline 显示）
- [x] 时间线节点点击跳转到关联内容

### P1.2 动态模块 ✅
- [x] 动态列表页 (`/updates`)
  - 分类筛选 (社交媒体/新闻/路透)
  - 瀑布流/信息流布局
- [x] 社交媒体子页
  - 标签筛选 (微博/小红书/抖音/Instagram/Facebook)
  - 卡片预览 + 链接跳转原文
- [x] 新闻报道子页
- [x] 路透子页
  - 标签筛选 (机场/片场/偶遇)
- [x] 动态详情页（三种类型各自独立路由）
- [x] 动态模块重新开放与维护增强（2026-07-01）
  - 动态整体、社交媒体、新闻、路透大标题开关
  - 社交媒体/新闻/路透单条内容 `isVisible` 开关
  - 普通模式隐藏空 tag/filter，编辑模式显示全部 tag/filter
  - 社交媒体/新闻/路透详情页支持编辑文字和上传图片/GIF/视频
  - 动态内容可通过 `content_relations` 关联影视、演出、活动、访谈、资料库
  - 影视/演出详情页反向展示相关动态

### P1.3 API 开发 (动态模块) ✅
- [x] CRUD API: 动态的增删改查
- [x] 分页、筛选、搜索接口
- [x] 图片上传接口 (对接 R2) — POST /api/upload + /api/upload/presign
- [x] 管理端动态开关 API（栏目开关 + 单条内容开关）
- [x] 管理端通用内容关联 API（动态 ↔ 作品/演出/活动/资料库）

### P1 补充完成项（P0 遗留 + P1 新增）
- [x] Prisma Client 配置 (db.ts 单例 + adapter-pg)
- [x] 种子数据脚本 (seed.ts: 8 标签 + 30 社交帖 + 15 新闻 + 10 路透 + 20 时间线事件)
- [x] 数据查询层 (types.ts + queries/timeline.ts + queries/updates.ts)
- [x] next/image 外部图片域配置

---

## P2 - 作品模块 (框架)

### P2.1 影视 ✅ (2026-06-06)
- [x] 影视列表页 (`/screens`) - 电影/电视剧/综艺分类
- [x] 作品详情页 (作品信息 + 播放平台 + 相关资讯链接)
- [x] 标签: 粤语/普通话
- [x] 综艺特殊标签: 内地/香港/台湾/常驻/飞行

### P2.2 演出 ✅ (2026-06-06)
- [x] 演出列表页 (`/performances`) - 演唱会/舞台/音乐剧分类
- [x] 演唱会详情页 (官摄/饭拍分区)
- [x] 演唱会系列: 我是外星人/Crazy Hour/Miniconcert/在
- [x] 舞台标签: 演唱会嘉宾/其他

---

## P3 - 活动与资料 (框架)

### P3.1 活动 ✅ (2026-06-07, 扩展于 2026-06-08, 访谈独立于 2026-06-15)
- [x] 活动列表页 (`/activities`) - 代言/直播 双分类（访谈已独立为「霖言霖语」模块）
- [x] 代言详情页 (`/activities/endorsements/[slug]`)
- [x] 直播详情页 (`/activities/livestreams/[slug]`) - 平台/回放/时长
- [x] 直播平台筛选: 微博/抖音/Instagram
- [x] 霖言霖语独立模块 (`/interviews`) - 视频/音频/图文三分类筛选
- [x] 访谈详情页 (`/interviews/[slug]`) - 三栏布局: 元信息/文稿/媒体
- [x] 访谈文本整理: 粤语原文 + 国语翻译展示
- [x] CRUD API: 代言 + 访谈 + 直播
- [x] 种子数据: 15 条代言 + 8 条访谈

### P3.2 资料库 ✅ (2026-06-07)
- [x] 资料列表页 (`/archives`) - 专辑/杂志分类
- [x] 专辑详情页 (`/archives/albums/[slug]`) - 封面 + 曲目列表 + 流媒体链接
- [x] 杂志详情页 (`/archives/magazines/[slug]`) - 封面 + 内页图片浏览
- [x] CRUD API: 专辑 + 杂志
- [x] 种子数据: 20 张专辑 + 10 本杂志

---

## P4 - 互动与管理 ✅ (2026-06-07)

### P4.1 留言板 ✅
- [x] 留言板页面 (`/messages`) — 四 Tab: 我想对你说/故事分享/冷知识/建议反馈
- [x] 留言详情页 (`/messages/[id]`) — 完整内容 + 评论区
- [x] 留言提交表单（需登录，nickname 自动填充，发布后直接可见 +5 星光）
- [x] 点赞功能（需登录，Like 表 toggle 精确去重，更新双方互动统计和星光）
- [x] 收藏功能（纯前端 localStorage）
- [x] 评论功能（需登录，多态 Comment 表，内容≤300字，更新双方统计和星光）
- [x] 故事分享 tag 筛选（追星经历/影视回忆/音乐记忆/冷知识/其他）
- [x] CRUD API + 点赞 API + 评论 API
- [x] 种子数据: 13 条留言 + 5 条评论

### P4.2 公告 ✅
- [x] 公告列表页 (`/announcements`) — 三分类: 网站公告/规则说明/更新通知
- [x] 公告详情页 (`/announcements/[id]`)
- [x] 置顶功能（isPinned 优先排序）
- [x] CRUD API
- [x] 种子数据: 8 条公告（含 2 条置顶）

### P4.3 后台管理（API 层）✅
- [x] 管理员登录 API（bcryptjs + jose JWT）
- [x] 留言审核 API（批量/单条 approve/reject）
- [x] 管理员种子账号
- [ ] 后台管理 UI（推迟到 P5）
- [ ] 媒体资源管理（推迟到 P5）

---

## UI 调整 — P4 与 P5 之间的功能补充 ✅ (2026-06-07 ~ 2026-06-10)

> 详细设计文档：`docs/FIX_PLAN_UI_ADJUSTMENTS.md`

### 阶段一：简单 UI 调整 + 审核移除 ✅ (2026-06-07)
- [x] 导航栏新增「主页」入口（精确匹配 `/` 激活逻辑）
- [x] 综艺删除地区 tag 筛选
- [x] 路透新增「其他」tag
- [x] 筛选栏与内容卡片间距统一（mb-8）
- [x] 移除内容审核机制（创建默认 APPROVED，查询排除 REJECTED）

### 阶段二：中等 UI 调整 ✅ (2026-06-08)
- [x] 故事分享新增 tag 分类筛选（追星经历/影视回忆/音乐记忆/冷知识/其他）
- [x] 活动新增「直播」独立 tab（Livestream 模型 + 平台筛选 + 详情页 + CRUD API）
- [x] 访谈删除「直播」媒体类型

### 阶段三：用户系统 ✅ (2026-06-10)
- [x] 数据库：User 模型 + Like 表 + Guestbook/Comment 关联 userId
- [x] 后端：注册/登录/me API + 用户名禁用词校验 + JWT 认证
- [x] 前端：AuthProvider + LoginModal/RegisterModal + UserMenu
- [x] 留言板权限改造：浏览无需登录，发布/点赞/评论需登录，发布后直接可见

### 阶段四：用户个人页面 + 留言管理 ✅ (2026-06-10)
- [x] 后端：用户留言管理 API（编辑/删除自己的，事务清理关联数据）
- [x] 后端：个人信息 API + 修改密码 API
- [x] 前端：/profile 个人中心 + /profile/messages 留言管理 + /profile/settings 设置
- [x] 前端：头像上传（R2 存储）+ 昵称修改
- [x] 留言板卡片内联编辑/删除（仅自己的留言）

### 阶段五：全站检索 ✅ (2026-06-10)
- [x] 后端：搜索查询层（10 表并行模糊搜索）+ 搜索 API（preview/full 模式）
- [x] 前端：SearchModal 全屏弹窗（debounce + 关键词高亮 + 分组预览）
- [x] 前端：/search 搜索结果页（11 类型筛选 + 分页）
- [x] Header 嵌入搜索入口（桌面端 + 移动端 + Cmd/Ctrl+K 快捷键）

---

## P5 - 数据填充与优化上线

> P5 分两大块：先填充真实数据（P5.1），再优化部署上线（P5.2）

### P5.0 海报与封面图片填充（2026-06-08 开始）

> 为所有影视综作品上传高清海报、为所有专辑上传封面，通过 `/api/upload` 一步上传+绑定

#### 数据规模
| 类别 | 数量 | 绑定方式 |
|------|------|----------|
| 电视剧（TVB + 内地 + 网剧 + 其他） | 35 | `target=production, relation=poster` |
| 电影（院线 + 动画配音） | 59 | `target=production, relation=poster` |
| 综艺（娱乐 + 音乐/舞台） | 14 | `target=production, relation=poster`（个人海报优先，节目海报代替） |
| 专辑（粤语 + 国语 + EP + 精选 + 原声） | 27 | `target=album, relation=cover` |
| **合计** | **135** | |

#### 执行批次
| 批次 | 内容 | 数量 | 状态 |
|------|------|------|------|
| 第1批 | 近年热门电影（2015+） | 19/20 | ✅ 完成 |
| 第2批 | 全部电视剧 | 31/35 | ✅ 完成 |
| 第3批 | 综艺节目 | 13/14 | ✅ 完成 |
| 第4批 | 专辑封面 | 17/27 | ✅ 完成 |
| 第5批 | 中期电影（2000-2014） | 17/21 | ✅ 完成 |
| 第6批 | 早期电影（90年代） | 15/16 | ✅ 完成 |
| 合计 | **全部** | **112/135** | ✅ 83% |

#### 执行规范
- 图片要求：高清，优先官方海报
- 综艺：个人海报优先，找不到用节目官方海报代替
- 找不到的作品：跳过
- 下载到 `media/images/`，以 slug 命名
- 通过 `curl POST /api/upload` 上传绑定

### P5.1 数据爬取与填充

#### P5.1.1 影视作品（优先级最高，结构化数据）
- [x] 种子数据已入库：电视剧 35 部、电影 59 部、综艺 14 部（共 108 部）
- [ ] 海报图片：通过 P5.0 批量上传绑定（进行中）
- [ ] 补充字段：导演、演员表、播放平台链接
- [ ] 爬取数据源：豆瓣/维基百科/IMDb（补充详情）

#### P5.1.2 专辑数据
- [x] 种子数据已入库：27 张专辑
- [ ] 封面图片：通过 P5.0 批量上传绑定（进行中）
- [ ] 补充字段：曲目列表、流媒体链接
- [ ] 爬取数据源：QQ音乐/网易云音乐/Apple Music（补充详情）

#### P5.1.3 演出数据
- [ ] 数据源：维基百科/粉丝站/人工整理
- [ ] 目标数据：演唱会 ~30 场、舞台/音乐剧 ~20 场
- [ ] 字段：标题、类型、日期、场馆、城市、歌单、海报URL
- [ ] 方式：以人工整理为主（数据量不大，且信息分散）
- [ ] 脚本：`scripts/import/performances.ts`（JSON 导入脚本）

#### P5.1.4 社交媒体动态
- [ ] 数据源：微博（主阵地）、小红书、Instagram
- [ ] 目标数据：近 2-3 年精选帖文 ~200 条
- [ ] 字段：平台、发布时间、文字内容、图片URL列表、原文链接
- [ ] 脚本：`scripts/crawlers/social.ts`
- [ ] 图片处理：下载图片 → 上传 R2 → 替换 URL
- [ ] 后续：可设置定期同步机制

#### P5.1.5 代言与访谈
- [ ] 数据源：品牌官方/媒体报道/人工整理
- [ ] 目标数据：代言 ~20 条、访谈 ~15 条
- [ ] 方式：人工整理 JSON → 批量导入
- [ ] 脚本：`scripts/import/activities.ts`

#### P5.1.6 杂志资料
- [ ] 数据源：实物扫描 + 网络收集
- [ ] 目标数据：~20 本杂志封面 + 信息
- [ ] 方式：人工录入 + 封面图片上传 R2
- [ ] 脚本：`scripts/import/magazines.ts`

#### P5.1.7 时间线事件
- [ ] 数据源：百科/年表/粉丝整理
- [ ] 目标数据：~80-100 个人生关键节点
- [ ] 字段：日期、标题、描述、关联内容类型+ID
- [ ] 方式：人工整理 JSON → 批量导入
- [ ] 脚本：`scripts/import/timeline.ts`

#### P5.1.8 新闻报道
- [ ] 数据源：各媒体网站
- [ ] 目标数据：精选报道 ~50 条
- [ ] 方式：人工录入为主，按需添加

#### 爬虫基础设施
- [ ] 创建 `scripts/` 目录结构
- [ ] 通用爬虫工具：HTTP 请求、HTML 解析、频率控制
- [ ] 通用导入工具：JSON 读取 → API 调用 → 结果报告
- [ ] 图片处理流程：下载 → 上传 R2 → 获取公开 URL → 写入数据库
- [ ] 数据校验：导入前校验必填字段、去重检查

#### scripts 目录规划
```
scripts/
├── crawlers/              # 爬虫脚本（从网站抓取数据）
│   ├── productions.ts     # 影视作品爬虫
│   ├── albums.ts          # 专辑爬虫
│   └── social.ts          # 社交媒体爬虫
├── import/                # 导入脚本（从 JSON 文件导入）
│   ├── performances.ts    # 演出导入
│   ├── activities.ts      # 代言/访谈导入
│   ├── magazines.ts       # 杂志导入
│   └── timeline.ts        # 时间线导入
├── utils/                 # 通用工具
│   ├── http.ts            # HTTP 请求封装（频率控制）
│   ├── parser.ts          # HTML 解析工具
│   ├── uploader.ts        # R2 图片上传工具
│   └── importer.ts        # API 批量导入工具
└── data/                  # 人工整理的 JSON 数据文件
    ├── performances.json
    ├── endorsements.json
    ├── interviews.json
    ├── magazines.json
    └── timeline.json
```

### P5.2 优化与部署

#### P5.2.1 SEO 优化
- [ ] 各页面 metadata（title, description, og:image）
- [ ] sitemap.xml 自动生成
- [ ] robots.txt 配置
- [ ] JSON-LD 结构化数据（Person, Movie, MusicAlbum 等）

#### P5.2.2 性能优化
- [ ] 图片懒加载 + next/image 优化
- [ ] 关键 CSS 内联
- [ ] 字体加载优化（display: swap）
- [ ] 列表页分页性能

#### P5.2.3 响应式与体验
- [ ] 移动端布局适配检查
- [ ] 触控交互优化
- [ ] 加载状态与骨架屏完善

#### P5.2.4 部署上线
- [ ] 配置 Vercel 项目
- [ ] 环境变量同步（DATABASE_URL, R2 密钥, JWT 密钥）
- [ ] 域名绑定与 SSL
- [ ] R2 自定义域名绑定（media.域名.com）
- [ ] 上线测试与验收

---

## 设计决策记录

### 为什么选 Next.js?
- SSR/SSG 支持好，SEO 友好 (粉丝网站需要搜索引擎收录)
- API Routes 可以前后端一体，减少部署复杂度
- App Router 提供更好的布局嵌套能力

### 渲染策略：全站动态渲染 (SSR)
- 所有数据库驱动的列表页均使用 `export const dynamic = 'force-dynamic'`
- 原因：内容管理型网站，后台随时增删数据，动态渲染确保数据实时生效
- 详情页（`[slug]`）Next.js 自动识别为动态路由，无需额外配置
- 静态页面（404、空占位页）保持 SSG 预渲染
- 涉及页面：首页、动态、影视综、演出、活动、资料库（共 6 个列表页）
- 性能保障：Vercel Fluid Compute + Supabase Session pooler，响应 < 200ms

### 为什么用标签系统而非硬分类?
- 内容之间有大量交叉关联 (一条新闻可能关联某部电影、某个活动)
- 关键词标签可以实现灵活的 "相关内容" 推荐
- 未来可以扩展为更智能的内容关联

### 内容存储策略
- 文本内容存数据库
- 图片/视频存 R2，数据库只存 URL
- 社交媒体内容直接搬运文本+图片 (不做 embed)

### 为什么选全站深色主题？
- 基于参考图确立"时光电影感"(Cinematic Timeless) 设计调性
- 深靛蓝 #1A1A2E 替代纯黑，更有舞台感和胶片质感
- 琥珀金 #C49B63 作为唯一强调色，奢华但不刺眼
- 胶片颗粒噪声 + 超细金线 + 毛玻璃效果，三层视觉质感叠加
- 字体系统：宋体（情感标题）+ 黑体（正文）+ Garamond Italic（年份装饰）

### 组件架构设计
- 配置驱动：导航项(navigation.ts)、站点信息(site.ts) 集中管理，一处修改全站生效
- 设计令牌：所有颜色/字体/间距定义在 globals.css 的 @theme inline 中
- 组件分层：layout（布局）/ ui（通用）/ decorative（装饰），职责清晰
