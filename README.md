# smart-blog-agent

AI 驱动的博客 CMS（pnpm monorepo）：用自然语言描述，让一个 **多节点 LangGraph Agent** 端到端生成整套博客主题（共享骨架 + 首页/列表页/详情页），支持流式预览、逐页迭代修改、质量评估与自动修订；同时内置 **AI 文章生成**（注入个人写作画像）、**AI 配图/封面生成**（agent 自主调用生图工具）、**掘金一键发布**（Playwright 自动化）、可复用文本库与完整的文章/分类/标签/合集管理。

## 仓库结构

拆成三个包，前后台职责与部署边界清晰：

| 包 | 作用 | 部署 |
| --- | --- | --- |
| `apps/web` | 前台博客站点：主题渲染 + 公开 API | **腾讯云轻量服务器（Caddy + PM2）或 Vercel** |
| `apps/admin` | 后台管理、AI 生成、掘金自动发布 | **仅本地运行** |
| `packages/core` | 前后台共享库（内容渲染、主题处理、数据访问） | 源码消费，无需构建 |

- `packages/core` 是纯源码包（无独立构建产物），由 Next 直接编译消费，通过 `exports: { "./*": "./src/*.ts" }` 暴露，如 `import { renderContent } from "@smart-blog/core/lib/theme/content-renderer"`。
- `apps/admin` 独占 AI 生成（LangGraph）、掘金发布（Playwright）、`/admin` 页面与生成类 API；前台路由**只存在于 `apps/web`**，后台不包含。
- 两边共享同一套数据库连接与 Prisma 模型（Prisma schema 保留在**仓库根** `prisma/`，生成物输出到 `packages/core/src/generated/prisma`）。
- 根路径 `/` 直接渲染主题首页；`/blog` 为同内容别名，用于兼容主题内写死的链接。

## 核心特性

### 主题生成（LangGraph 多节点图）

- **Agent 化主题生成**：`planner → skeleton → 并行三页 → validator → judge → revise → commit` 的真实多节点图（LangGraph），非单节点单轮生成。
- **流式体验**：SSE 实时推送 token、阶段进度、工具调用与运行指标。
- **并行页面生成**：首页/列表页/详情页通过 `Send` fan-out 并行执行，共享骨架「视觉契约」。
- **自校验与修订**：每页与骨架做类名重叠率校验（≥15%），失败自动带着反馈重生成；可选 LLM 质量评分（0-100），低于阈值触发一轮修订。
- **修订可追溯**：每次 Send 写入带 `attemptIndex` 与错误摘要的会话记录，配合历史快照可回滚到指定修订轮次。
- **迭代修改**：对话式继续生成，指定「整体 / 首页 / 列表页 / 详情页」局部重做，其余页面保持不变。
- **工具使用**：骨架与页面节点可调用图片搜索工具（Safebooru 主色/亮度分析 + 本地图片上传）；开启「允许 AI 生成配图」后还可调用 `generate_image` 文生图工具（整次运行限额、失败自动回退纯 CSS）。
- **断点持久化**：LangGraph checkpointer 落库 PostgreSQL，服务重启不丢会话状态。

### 动态内容渲染

- **数据插槽机制**：主题 HTML 通过 `data-content`（文本字段）与 `data-map`（动态数据：文章列表、正文、封面图、链接、分类/标签列表）标记，渲染时自动注入真实数据库内容。
- **主题激活即上线**：激活主题后，前台首页/文章详情/分类/标签/归档/合集等页面均由主题 HTML + 布局注入（侧边栏导航）驱动渲染，无主题时回退提示页。前台路由全部 `force-dynamic`，本地激活主题后线上即时生效，无需重新部署。
- **可复用文本库**：将任意文本字段存入复用库，跨主题共享；绑定后修改库内文本即可同步生效。
- **用户画像注入**：基于最近 20 篇已发布文章自动生成个人写作画像，可一键注入文章生成与主题生成的提示词。

### 多供应商模型配置

- **三类配置并存**：后台「个人管理」分别为**文本大模型**（兼参考图视觉分析）、**生图模型**保存多套配置，覆盖通义千问 / DeepSeek / Kimi / 智谱 GLM / MiniMax / 硅基流动 / OpenAI 及任意 OpenAI 兼容供应商；一键切换当前生效项，全局即时生效。
- **供应商预设**：选供应商自动填充 Base URL 与候选模型名；模型名可自由编辑，不做白名单限制。
- **安全与体验**：API Key 加密存储、掩码显示；「测试连接」支持验证未保存的表单；编辑时留空即保持原密钥。
- **门控严谨**：生图相关入口（封面/配图/插图）仅在配置了生图模型后可用，不再借文本模型密钥兜底。
- **兼容性**：底层为 OpenAI 兼容协议，切换供应商无需改代码或环境变量；依赖工具调用的功能请确认所选模型支持 function calling。

### 文章与发布

- **AI 文章生成**：输入主题/要点即可生成完整 Markdown 文章，后台支持实时预览、可视化编辑、标签搜索下拉选择；可选「同时生成封面」「允许 AI 生成正文插图」。
- **AI 生成封面**：配置生图模型后，文章编辑器/合集编辑器一键根据标题/摘要/正文生成封面图（大模型提炼提示词 + 生图模型出图，落 uploads 存储）。
- **编辑器体验**：源码/预览 1:1 分栏、Ctrl+V 粘贴图片自动上传插入、上传按内容哈希去重（同名不同图不再互相覆盖）。
- **掘金自动发布**：Playwright 驱动真实浏览器，把 Markdown 自动发布到掘金；支持 Cookie 登录态维护、已发文章存在性检测（自动更新 or 新增）、分类/标签自动填充（最多 3 个）、专栏自动同步。
- **标签批量迁移**：一键导入掘金官方标签库（700+ 标签），自动处理 slug 冲突。
- **合集管理**：文章归入合集，合集可绑定掘金专栏，支持一键推送（新建/更新专栏）双向同步。

### 完整 CMS

- 文章/分类/标签/合集管理、自定义页面、URL 生成、站点配置（标题/描述/作者等全局字段）、访问统计、图片上传、**LLM/生图多模型配置（多套供应商配置并存、一键切换生效）**。

## 技术栈

- Next.js 16 (App Router) + React 19，TypeScript
- pnpm workspaces（monorepo）
- LangGraph 1.4 + LangChain Core（多节点状态图、`Send`/`Command`、PostgresSaver checkpointer、messages-mode 流、bindTools 工具循环）
- Prisma 7 + PostgreSQL（Supabase），应用运行时走 `@prisma/adapter-pg`
- Playwright（掘金发布自动化）
- SSE 流式渲染、JSDOM 视觉契约校验、Tailwind CSS 4

## 快速开始（初始化步骤）

前置要求：**Node.js ≥ 20**、**pnpm**、一个 **Supabase 项目**（PostgreSQL）。掘金发布另需 Playwright 浏览器（见下文步骤 6）。

### 1. 安装依赖

```bash
pnpm install          # postinstall 会自动执行 prisma generate
```

### 2. 创建数据库（Supabase）

1. 在 [Supabase](https://supabase.com) 创建项目，拿到两个连接串：
   - **`DATABASE_URL`**：**事务模式**池化端口（**6543**）——应用运行时使用；
   - **`DIRECT_URL`**：**会话模式**端口（**5432**）——Prisma 迁移与 LangGraph checkpointer 使用（池化端口不支持迁移所需的会话级语句）。
2. 初始化表结构，二选一：
   - **全新库（推荐）**：在 Supabase SQL Editor 执行根目录 [`supabase-init.sql`](supabase-init.sql)（由 `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` 生成，含全部建表语句）；
   - **或走迁移**：`pnpm db:migrate`（即 `prisma migrate deploy`，见下一步）。

### 3. 配置环境变量

Next 只加载进程 cwd 下的 `.env`，因此三个位置各放一份（内容相同即可）：

| 文件 | 供谁使用 |
| --- | --- |
| 根 `.env.local` | Prisma CLI（`prisma.config.ts` 会加载它） |
| `apps/admin/.env.local` | 后台运行时 |
| `apps/web/.env.local` | 前台运行时 |

变量说明：

```bash
DATABASE_URL=postgres://...:6543/postgres   # 必需，事务模式池化端口
DIRECT_URL=postgres://...:5432/postgres     # 必需，会话模式端口（迁移/checkpointer）
LLM_ENCRYPTION_KEY=<随机串>                 # 必需，API Key 加密密钥——一旦用过不可更换，
                                            # 否则库中已存的密钥无法解密
QWEN_API_KEY / QWEN_MODEL / QWEN_BASE_URL   # 可选，LLM 缺省回退。
                                            # 实际生效配置优先读数据库（后台「个人管理」），
                                            # 也支持 LLM_* 新命名
```

### 4. 执行数据库迁移

```bash
pnpm db:migrate       # = prisma migrate deploy，只应用待应用迁移，安全
# 或全新库快速同步结构：
pnpm db:push
```

> ⚠️ **本项目禁用 `prisma migrate dev`**：数据库中有 LangGraph 运行时的 `checkpoint_*` 表不在迁移历史里，`migrate dev` 会误报 drift 并要求 **reset 全库（丢数据）**。一律用 `migrate deploy` 或 `db push`；新增迁移手写 SQL 目录后同样用 `migrate deploy` 应用。

### 5. 启动

```bash
pnpm dev:admin        # 后台 http://localhost:3000/admin
pnpm dev:web          # 前台 http://localhost:3000
# 两者默认都是 3000，需要同时运行时可指定端口：
# pnpm --filter @smart-blog/web exec next dev -p 3001
```

### 6.（可选）掘金发布准备

```bash
pnpm --filter @smart-blog/admin juejin:login   # 打开浏览器登录掘金，保存登录态
# 浏览器安装：默认 npx playwright install chromium；
# 沙箱/CI 等无法写系统目录的环境可装进项目内：
# PLAYWRIGHT_BROWSERS_PATH=./.browsers npx playwright install chromium
```

### 7. 后台首配

进入后台「个人管理」：

1. **大模型配置**：选供应商（自动填 Base URL / 候选模型名）→ 填 API Key →「测试连接」→ 激活。参考图视觉分析直接复用该文本模型，无需单独配置。
2. **生图模型配置**（可选）：需要 AI 封面 / 主题配图 / 正文插图时配置；未配置时相关入口自动隐藏。
3. **掘金发布配置**（可选）：粘贴掘金 Cookie（F12 → Network → 任意请求 → Request Headers 的 `Cookie` 全值），可先「测试连接」。
4. 生成用户写作画像（可选），一键注入后续 AI 生成。

### 使用流程

1. **选择主题**：后台「主题」页首次打开时，三个**内置预设主题**（晨刊·极简杂志 / 夜航·开发者 / 陶土·手作生活）会自动就位，和其他主题一起出现在列表里（卡片标「内置」），可直接预览、编辑、激活，但不可删除。也可点「新建主题」用一句话让 Agent 生成：**设计总监** 提炼设计简报 → **骨架** 产出共享布局 → **三页并行** 生成正文 → **校验** 一致性 → **评审** 质量打分 → **保存**，之后可继续对话迭代（整体 / 单页）。
2. **激活主题**：激活后前台（`/`、`/blog` 及所有博客路由）由主题渲染，真实文章/分类/标签数据自动注入主题模板。
3. **写作与发布**：后台「文章」可用 AI 生成或手动编辑文章；文章保存后可直接「发布到掘金」。

## 部署

只部署前台 `apps/web`，后台留本地，两边连同一个线上 Supabase。

### 方式 A：腾讯云轻量服务器（Caddy + PM2，当前配置）

服务器配置已入库 `deploy/`：

- `deploy/ecosystem.config.js` —— PM2 托管 `apps/web`（监听 `127.0.0.1:3000`，400M 内存上限自动重启）：
  ```bash
  pnpm build:web
  pm2 start deploy/ecosystem.config.js && pm2 save && pm2 startup
  ```
- `deploy/caddy/Caddyfile` —— Caddy 反代 80 → 3000，含安全响应头、访问日志与双层限流（写接口 10/min、全站 200/min）。
- `deploy/fail2ban/` —— sshd + caddy 写接口滥用双监狱配置。
- `deploy/nginx/blog.conf` —— Nginx 反代备选（含 SSE 与静态资源缓存配置）。

环境变量用 scp 传根与 `apps/web` 各一份 `.env.local`，权限收紧为 600。

### 方式 B：Vercel

1. 在 Vercel 导入本仓库，设置 **Root Directory = `apps/web`**，Framework 选 Next.js（构建命令用默认的 `pnpm build`）。
2. Vercel 会识别 pnpm workspace 并在**仓库根**安装依赖，因此根 `postinstall` 的 `prisma generate` 会正常执行；环境变量需在构建前可用。
3. 配置环境变量：`DATABASE_URL`（6543 池化，必需）、`LLM_ENCRYPTION_KEY`（与现有值一致）、可选 `QWEN_*`。`DIRECT_URL` 仅供本地迁移使用，无需配置到 Vercel。
4. `apps/web/next.config.ts` 已将 `outputFileTracingRoot` 指向仓库根，确保 `@smart-blog/core` 等 workspace 依赖被正确打包。
5. **数据库迁移不放进构建命令**，在本地或 CI 执行 `pnpm db:migrate`。

> ⚠️ 后台依赖 Playwright 子进程的接口（掘金发布、专栏管理、Cookie 测试）**无法运行在 Vercel**（浏览器体积超函数上限、运行时不兼容），因此这些能力必须保留在本地后台。

## 掘金发布

脚本位于 `apps/admin/src/agents/juejin-publisher/`（流程、参数与注意事项见 [SKILL.md](apps/admin/src/agents/juejin-publisher/SKILL.md)）：

```bash
# 在后台目录下执行（或从根目录用 pnpm --filter 调用）
pnpm --filter @smart-blog/admin juejin:test-cookie   # 无浏览器校验 Cookie 登录态
pnpm --filter @smart-blog/admin juejin:login         # 打开浏览器登录掘金，保存登录态
pnpm --filter @smart-blog/admin juejin:publish -- --file ./article.md --tags 前端,工具 --category 前端
```

- Cookie 从数据库读取（后台「个人管理 → 掘金发布配置」维护），后台「发布到掘金」按钮会自动使用。
- 不带 `--article-id` 时直接新增；带上本地维护的掘金 post id 时先探测文章是否存在——存在走**更新流程**，不存在自动回退新增；`--force-new` 强制新增。
- 发布途中出现验证码/滑块时脚本暂停等待人工处理；失败时保存现场截图到 `.tmp/` 供排查。

## 常用脚本

所有脚本在**仓库根**执行：

```bash
pnpm dev:admin        # 启动后台
pnpm dev:web          # 启动前台
pnpm build:admin      # 构建后台
pnpm build:web        # 构建前台
pnpm test             # 运行 core + admin 的 Vitest 测试
pnpm db:generate      # 生成 Prisma Client
pnpm db:migrate       # 应用数据库迁移（= prisma migrate deploy，走 DIRECT_URL）
pnpm db:push          # 直接同步 schema 到数据库
```

## 目录速览

```
prisma/schema.prisma            # 数据模型：SiteConfig/Theme/ThemePage/Article/Category/Tag/Collection/LLMConfig/ImageConfig 等
prisma/migrations/              # 迁移目录（含 image_config、upload content_hash 等增量迁移）
prisma.config.ts                # Prisma CLI 配置（加载根 .env.local，迁移走 DIRECT_URL）
supabase-init.sql               # 全新 Supabase 一键建表脚本

deploy/                         # 腾讯云轻量服务器部署配置
  ecosystem.config.js           #   PM2 托管 apps/web
  caddy/Caddyfile               #   Caddy 反代 + 安全头 + 双层限流
  fail2ban/                     #   sshd / 写接口滥用防护
  nginx/blog.conf               #   Nginx 反代备选

scripts/                        # 共享记忆同步（sync-shared-memory.ps1 / merge-memory.ps1）

apps/web/                       # 前台（部署服务器或 Vercel）
  src/app/
    route.ts                    # 首页（/ 直接渲染主题首页）
    [...path]/route.ts          # 兜底：无匹配路由时按主题自定义页面渲染
    blog/route.ts|archive|category/[slug]|tag/[slug]|[slug]  # 列表/归档/分类/标签/文章详情
    collections/route.ts|collections/[slug]                  # 合集列表/详情
    api/stats|articles/[id]/like|articles/[id]/read|uploads/[id]  # 公开 API
  src/lib/blog-cache.ts         # 前台页面渲染 + HTML 缓存层（unstable_cache）
  next.config.ts                # outputFileTracingRoot 指向仓库根

apps/admin/                     # 后台（本地运行）
  src/agents/
    theme-graph.ts              # 主题生成多节点图（核心）
    theme-agent.ts              # 纯函数库：提示词、页面类型、HTML 提取
    article-agent.ts            # 文章生成 Agent（支持用户画像注入）
    blog-agent.ts               # 博客 URL/内容生成 Agent
    juejin-publisher/           # 掘金自动发布（Playwright 脚本 + SKILL.md）
    tools/image-search.ts       # 图片搜索工具
    tools/image-gen.ts          # generate_image 文生图工具（限额、失败回退纯 CSS）
    tool-loop.ts                # runWithTools 通用工具循环（bindTools → 流式 → 续写）
  src/app/
    admin/                      # 后台页面（主题/文章/分类/标签/合集/个人/设置）
    api/                        # themes|pages 生成 SSE、articles CRUD/AI、juejin、llm-config、image-config 等
  src/lib/
    llm/                        # LLM/Image 客户端（image-gen.ts 多供应商适配）与配置解析
    theme/                      # 会话、检查点、URL 选项、风格分析、image-guard（前台共享部分已移入 core）
    stream/sse.ts               # 统一 SSE helper
    store/app-store.ts          # 后台状态管理
    user-profile.ts|juejin-*.ts # 画像与掘金业务逻辑
  src/components/               # 后台管理组件 + 通用 UI
  scripts/                      # 一次性脚本（上传哈希回填等）

packages/core/src/
  lib/                          # 前后台共享库
    theme/                      # 骨架契约、页面拆分、内容提取/渲染、布局注入
    db/                         # Prisma 客户端、统计
    articles.ts|collections.ts|collections-render.ts|blog.ts
    site-config.ts|reusable-text.ts|article-stats.ts|uploads.ts|markdown.ts|field-registry.ts|crypto.ts|image-colors.ts
    types/content-config.ts
  generated/prisma/             # Prisma Client 生成物（gitignore）
```

## 文档

- [架构说明](docs/architecture.md)：Agent 图的节点划分、状态设计、并行/修订机制、SSE 契约、关键技术决策。
- [多供应商模型配置方案](docs/model-config-multi-provider.md)：LLM/生图多套配置的设计与迁移。
- [AI 生图工具方案](docs/image-generation-tool.md)：`generate_image` 工具链路、供应商适配与门控设计。
- [掘金发布技能说明](apps/admin/src/agents/juejin-publisher/SKILL.md)：发布流程、参数、存在性检测机制与注意事项。
