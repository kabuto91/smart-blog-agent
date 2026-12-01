# AI 生图工具（agent tool 模式）方案

> 状态：**方案已评审通过，步骤 1–6 全部完成，含数据库迁移与真实模型端到端冒烟**（评审日期 2026-12-01）
>
> 补充决策（2026-12-01）：参考图视觉分析改用「大模型配置」（`llm_config`）当前生效的文本模型——千问 Plus/Max/Flash 等主流模型原生支持 `image_url` 输入并以文字回答，无需另配 VL 模型。`vision_config` 保留为历史数据，不再参与分析。
>
> 生图供应商切换（2026-12-01）：当前生效生图配置改为硅基流动 `Qwen/Qwen-Image`。硅基流动的 `Qwen/Qwen-Image-Edit` 属于编辑模型，强制要求 `image` 原图字段（实测无原图返回 `Missing required key: image`），不适合当前纯文生图工具；`image-gen.ts` 已按 host 适配硅基流动的 `image_size` / `batch_size` 参数与官方推荐尺寸档位。
> 范围：新增一个由 agent 自主调用的文生图工具 `generate_image`，服务主题生成与文章生成，且**仅当配置了独立生图模型时才可选**
> 决策：生图配置从「视觉模型配置」中拆出为独立类别；主题配图第一版由模型写进 HTML，不做自动插槽注入；工具通过 LangChain `bindTools` 传入，由模型判断是否调用

---

## 1. 背景与现状

### 1.1 已有生图能力

- `apps/admin/src/lib/llm/cover-gen.ts`：文本模型读文章内容提炼提示词 → 生图模型出图，支持 OpenAI 兼容 `/images/generations` 与 DashScope 原生接口（同步 multimodal-generation / 异步 text2image 轮询）。
- `/api/articles/generate-cover`：文章封面生成并落 `uploads`，返回 `/api/uploads/{id}`。
- `/api/collections/generate-cover`：合集编辑弹窗勾选「AI 生成封面」并点击「生成封面」后，用合集名称与简介按 `collection` 场景提炼提示词，复用同一 cover 槽位生图链路并落 `uploads`；结果回填封面链接，用户确认后再保存。
- 文章生成对话框「同时生成封面」、文章编辑器「AI 生成封面」按钮、合集编辑弹窗「AI 生成封面」勾选（均以 `imageGenConfigured` 门控）。

### 1.2 必须先解决的两个问题

| 问题 | 具体表现 | 后果 |
| --- | --- | --- |
| 一张表塞了两类模型 | 「生图模型配置」复用 `VisionConfig`（kind=`vision`），同一 `model` 字段既给参考图视觉分析用（ChatOpenAI，默认 `qwen-vl-max`），又给文生图用（默认 `qwen-image`），预设把两类模型混在一起 | 用户填任意一个模型名，另一个功能就失效 |
| 门控不准 | `isVisionConfigured()` 只要 `LLM_API_KEY` 或 `QWEN_API_KEY` 环境变量存在就返回 true | 配了文本模型密钥，生图入口即可选，违背「配置了生图模型才可选」 |

### 1.3 工具模式的可复用基础

- `apps/admin/src/agents/tools/image-search.ts` 已有 `searchImageTool`（`tool()` + zod schema）：搜图 → `saveUpload` → 返回 `/api/uploads/` URL + `dominantColors` / `brightness`，让模型把 URL 写进 `<img src>` 或 CSS。目前是死代码，但返回值契约可直接复用。
- `theme-graph.ts` 已无工具循环（只剩 `emitter.tool` 钩子与 `messageText` / `bindMaxTokens` 残留）；但 SSE `tool_call` 事件、`themes/generate/route.ts` 转发、`theme-generate-dialog.tsx` 的「正在搜索图片」状态文案仍在，前端链路无需重建。
- `theme-agent.ts` 的通用图片规则硬约束「除作者头像与 `data-map="cover"` 插槽外一律纯 CSS」，接入时必须按工具是否绑定条件化。
- `articles/generate/route.ts` 是单次 `llm.stream(messages)`，无工具循环，需补。
- `apps/web/src/app/api/uploads/[id]` 已存在，站内 `/api/uploads/` 地址在前台可正常访问；文章正文由 `marked` 渲染，markdown 图片原生支持。

---

## 2. 范围与非目标

**范围内**
- 独立的 `image` 生图模型配置（多套 + 一键切换 + 密钥掩码 + 连接测试）
- `generate_image` LangChain 工具，主题页面节点与文章生成流程可自主调用
- 条件提示词：工具可用时放开配图规则，不可用时保持现有「纯 CSS」规则
- 严格的双层门控：服务端不绑定工具 + 前端开关禁用
- 调用预算与失败回退

**非目标（本次不做）**
- 让 planner / skeleton / judge 等短 JSON / 纯 CSS 节点调用生图
- 主题配图自动注入 `data-map` 插槽（第一版由模型直接把 URL 写进 HTML）
- 图片压缩（暂用 provider 侧尺寸控制，不引入 sharp）
- 接入孤立的 `searchImageTool`（二次元图库源，暂保留但不启用）
- 多用户隔离（后台为单用户本地运行）

---

## 3. 方案设计

### 3.1 配置层：独立 `image` 类别

```prisma
model ImageConfig {
  id        Int      @id @default(autoincrement())
  name      String   @default("")
  provider  String   @default("custom")
  baseUrl   String   @default("") @map("base_url")
  model     String   @default("")
  apiKey    String   @default("") @map("api_key") // 密文
  isActive  Boolean  @default(false) @map("is_active")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@map("image_config")
}
```

- `ModelConfigKind` 扩为 `"llm" | "vision" | "image"`，`model-config.ts` 的 CRUD / 缓存失效 / 激活事务按 kind 增加 `image` 分支，复用现有加密与掩码。
- `providers.ts` 新增 `IMAGE_PROVIDERS`（qwen-image / wanx / cogview / dall-e-3 / gpt-image-1 / custom 等），`vision` 预设剔除文生图模型（该类别最终未参与参考图分析，仅保留数据兼容）。
- 新增 `/api/image-config` 及 `[id]` / `[id]/activate` / `test` 路由。
- 严格门控 `isImageGenConfigured()`：**只认 `image` 类别生效配置的有效密钥**，不再用 `LLM_API_KEY` / `QWEN_API_KEY` 兜底。
- 迁移脚本把 `vision_config` 中模型名含 `image` / `wanx` / `cogview` / `dall` 的行复制到 `image_config` 并激活；**不删除原行**，保证步骤 2 完成前现有封面功能仍可用。

### 3.2 工具定义 `agents/tools/image-gen.ts`

```ts
export const generateImageTool = tool(run, {
  name: "generate_image",
  description: "文生图。需要主题配图（hero 背景、关于页插画、空状态图、装饰纹理）或文章插图时调用。图片自动保存到本站，返回 /api/uploads/ 地址与尺寸、主色、明暗度，可直接写入 <img src>、CSS background-image 或 markdown 图片。",
  schema: z.object({
    prompt: z.string().describe("文生图提示词：主体、风格、构图、色调；画面中不要出现文字"),
    slot: z.enum(["hero", "illustration", "texture", "article"]).describe("用途槽位，决定画幅与提示词增强"),
  }),
})
```

返回值对齐 `searchImageTool`：`{ url, width, height, dominantColors, brightness }` JSON + 一句使用提示（主色/明暗供模型决定遮罩与文字对比度）。颜色分析从 `image-search.ts` 抽到 `lib/image-colors.ts` 共用。

### 3.3 共享工具循环 `agents/tool-loop.ts`

`runWithTools(llm, messages, tools, { maxRounds, signal, onToolCall })`：`bindTools` → 流式调用 → 若有 `tool_calls` 则执行工具、追加 `ToolMessage`、再调用，直到不再调工具或达到轮数上限。token 仍经 callbacks 进入 graph 的 messages 流，现有 SSE 文本转发不变。主题节点与文章路由共用，避免在 theme-graph 内嵌子图。

### 3.4 主题生成接入

- 绑定范围：`page_home` / `page_list` / `page_detail` 与 `revise` 节点（写 HTML 的节点）；planner / skeleton / judge 不绑。
- `ThemeGraphOptions.enableImageGen`：由路由按「已配置生图模型 ∧ 用户勾选」传入。为 true 时绑定工具并把页面提示词的图片规则替换为【AI 配图规则】：允许槽位、每页最多 2 张、URL 必须原样使用、hero 按明暗度叠遮罩保证文字可读；为 false 时提示词原样且工具不绑定。
- 自检放行：`theme-selfcheck` / validator 对 `/api/uploads/` 开头的 `src` 放行，并加确定性检查（图片数不超预算、无外链图片）。
- 修订时 URL 已在 HTML 中自然保留；dispatch 并行多页时预算计数器在建图闭包内共享。

### 3.5 文章生成接入

- 路由改为 `runWithTools`，最多 2 轮；开关开启时系统提示词追加【配图规则】：最多 2 张、放在合适的小节后、alt 描述语义、禁止外链图。
- 模型在 markdown 中写 `![..](/api/uploads/{id})`，`marked` 原生渲染。SSE 新增 `image` 事件驱动「正在生成插图：…」进度。
- 现有「同时生成封面」保留，配置和门控切到 `image` 类别。

### 3.6 服务层 `lib/llm/image-gen.ts`

从 `cover-gen.ts` 抽出 provider 适配（OpenAI / DashScope 同步 / 异步），参数化尺寸；槽位 → 画幅映射：hero 21:9、illustration 1:1、texture 4:3 平铺、article 4:3。`cover-gen.ts` 变薄封装，`/api/articles/generate-cover` 契约不变。

### 3.7 前端与门控

- `app-store` 新增 `imageGenConfigured`，`loadCapabilities` 拉 `/api/image-config`。
- 主题生成对话框新增「允许 AI 生成配图」开关（默认关，未配置禁用 + tooltip + 去配置）；`tool_call` 状态文案按工具名分支。
- 文章生成对话框新增「允许 AI 生成正文插图」勾选，同样门控。
- 个人管理页新增「生图模型」面板；原「视觉模型配置」面板已移除（参考图分析改走大模型配置），`vision_config` 表与路由保留仅作历史兼容。

### 3.8 预算与失败策略

- 每次生成限额：主题 6 张、文章 3 张；工具调用后最多续写 2 轮。
- 工具内部捕获所有错误，**失败返回文本**（「生图失败，请用纯 CSS 表现」）而非抛错，模型照常收尾；`retryPolicy` 不会因生图失败重跑整个节点。
- 单张超时 120s，`signal` 透传，客户端断线即取消。
- 服务端二次校验：即使前端开关被绕过，未配置时也不会绑定工具。

---

## 4. 风险与验证清单

| 风险 | 应对 / 验证 |
| --- | --- |
| 未配置时行为改变 | 未配置 → 工具不绑定 + 提示词原样；回归测试确认主题与文章输出与现状一致 |
| 模型不产出 `tool_calls` | 单测 mock LLM 产出 tool_calls / 不产出两条路径；工具调用最多 2 轮 |
| 生图失败阻塞主流程 | 工具返回错误文本，不抛错；节点不重试；测试失败回退分支 |
| 多页并行超额 | 预算计数器在建图闭包共享；测试并发调用不超限 |
| 图片 URL 被自检拒绝 | `/api/uploads/` 白名单 + 确定性校验 |
| 密钥泄露 | 沿用 `model-config.ts` 的密文存储与掩码返回；明文仅供服务端构造请求 |
| 迁移后现有封面失效 | 迁移只复制不删除；步骤 2 完成后再切换封面到 `image` 配置 |

---

## 5. 分步实施

1. **配置层**：`image` 类别 + Prisma 模型与迁移 + 面板 + store 门控（本次先做）
2. **服务层**：`image-gen.ts` 抽象 + `cover-gen` 切换，回归现有封面（✅ 已完成：provider 适配与槽位画幅映射已抽出，封面契约不变；封面门控切到 `image` 类别；vision-config/test 改为 chat/completions 握手）
3. **工具层**：`generate_image` + `tool-loop.ts` + 单测（✅ 已完成：工具按次建实例、预算闭包隔离、失败回退文本；`runWithTools` 支持多轮工具调用与最终收尾调用）
4. **主题接入**：graph 节点工具循环 + 条件提示词 + 自检放行 + 前端开关（✅ 已完成：页面节点开启时走 runWithTools，未开启保持原 invoke；条件提示词含每页 2 张/整次 6 张约束；图片守卫清理外链与超额图；路由双重门控；对话框开关与续生字段已接入）
5. **文章接入**：路由工具循环 + 前端勾选 + 插图进度（✅ 已完成：条件提示词、双重门控、3 张预算、`tool_call`/`image` SSE 事件、对话框勾选与进度展示）
6. **收尾**：文档更新、`MEMORY.md` 硬约束、端到端验证（✅ 已完成：数据库迁移已执行；真实模型冒烟 4 项全通过——文本模型连通、参考图分析、直接生图 512x512、agent 自主调用 generate_image 并写出站内图片 URL，生成图片已落库 `uploads`）

---

## 6. 关键文件清单

**步骤 1**
- `prisma/schema.prisma`、`prisma/migrations/`
- `apps/admin/src/lib/llm/providers.ts`
- `apps/admin/src/lib/llm/model-config.ts`
- `apps/admin/src/lib/llm/image-client.ts`（新增，严格门控）
- `apps/admin/src/app/api/image-config/**`（新增 4 个路由）
- `apps/admin/src/components/admin/model-config-panel.tsx`
- `apps/admin/src/app/admin/personal/page.tsx`
- `apps/admin/src/lib/store/app-store.ts`

**后续步骤**
- `apps/admin/src/lib/llm/image-gen.ts`、`cover-gen.ts`、`lib/image-colors.ts`
- `apps/admin/src/agents/tools/image-gen.ts`、`agents/tool-loop.ts`
- `apps/admin/src/agents/theme-graph.ts`、`agents/theme-agent.ts`、`lib/theme/theme-selfcheck.ts`
- `apps/admin/src/app/api/themes/generate/route.ts`、`articles/generate/route.ts`
- `apps/admin/src/components/admin/theme-generate-dialog.tsx`、`article-generate-dialog.tsx`

---

## 7. 端到端冒烟记录（2026-12-01，真实模型 / 真实计费）

临时脚本跑完即删，不进常规测试套件。冒烟时的生效配置：文本模型 `deepseek-v4.1-flash`、生图模型 `qwen-image-2.1-pro`（均走 dashscope compatible-mode）。

| 用例 | 结果 | 说明 |
|---|---|---|
| 文本模型连通 | ✅ | `createLLM().invoke` 正常返回 |
| 参考图分析 | ✅ | 当前大模型读取 160x100 测试 PNG，输出风格/配色/布局/排版/元素/氛围六项文字分析，证明 `llm_config` 路径可用 |
| 直接生图（512x512） | ✅ | `generateImage({ slot: "test" })` 返回 PNG base64 约 427 KB |
| agent 自主调用工具 | ✅ | `runWithTools` 2 轮：模型主动调用 `generate_image`，工具出图落库后返回 `/api/uploads/{uuid}`、尺寸、主色与明暗度，模型在最终文本中写出可用的 markdown/HTML 图片引用 |

结论：本方案的核心链路（严格门控 → 条件提示词 → 工具绑定 → 自主调用 → 站内图片落库 → 模型正确使用 URL）已用真实模型验证通过。冒烟产生的测试图片留在 `uploads` 表（`ai-gen-article-*.png`），可按需删除。
