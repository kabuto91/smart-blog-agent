# 多供应商模型配置改造方案

> 状态：**已实现，待数据库迁移**（实现日期 2026-11-19）
> 范围：个人配置中「大模型 / 视觉模型」从单套写死改为**多套配置 + 随时切换**
> 目标：用户可在后台保存任意 OpenAI 兼容供应商的多套模型配置，一键切换当前生效项，无需改代码或环境变量

> ⚠️ 代码改造已完成，但**上线前必须执行数据库迁移**（见第 7 节），否则配置接口会因为缺少新增字段而报错。

---

## 1. 背景与现状

### 1.1 底层已经具备多供应商能力

`apps/admin/src/lib/llm/client.ts` 与 `vision-client.ts` 均使用 `@langchain/openai` 的 `ChatOpenAI`，即 **OpenAI 兼容协议**。只要供应商提供兼容 `/chat/completions` 的接口，填对 `baseURL / model / apiKey` 即可接入，不需要引入新 SDK。

可接入的供应商包括但不限于：通义千问、DeepSeek、Kimi(Moonshot)、智谱 GLM、MiniMax、硅基流动、OpenAI 官方，以及任何自建 OpenAI 兼容网关。

### 1.2 当前链路与限制

```
个人管理页 (personal/page.tsx)
  ├─ 大模型 3 个输入框  ──PUT──> /api/llm-config   ──upsert id=1──> LLMConfig 表
  └─ 视觉 3 个输入框    ──PUT──> /api/vision-config ──upsert id=1──> VisionConfig 表

业务调用方 createLLM() / createVisionLLM()
  └─ 读 id=1 那条 ──> 回退 QWEN_* 环境变量 ──> new ChatOpenAI()
```

| 限制 | 位置 | 影响 |
| --- | --- | --- |
| 单条记录 | `prisma/schema.prisma` 中 `id @default(1)`，所有查询 `where id:1` | 只能存一套，换供应商要覆盖旧值 |
| 无供应商概念 | 表结构只有 `baseUrl/model/apiKey` | 无法按供应商给预设，URL 和模型名全靠手填 |
| 占位写死通义 | `personal/page.tsx` 的 placeholder 与提示文案 | 误导用户以为只支持通义 |
| API Key 明文回传 | `llm-config/route.ts` GET 返回 `decrypt(apiKey)` | 前端可见明文，有泄露风险 |
| 测试只测已保存项 | `*/test/route.ts` 无参数，直接 `createLLM()` | 无法验证未保存的表单值 |
| 全局单缓存 | `cachedConfig` 单变量 | 需要手动 `invalidate`，多配置后易出错 |

### 1.3 受影响的调用方（改造时保持其签名不变）

- `createLLM()`：`theme-graph.ts`、`blog-agent.ts`、`user-profile.ts`、`articles/generate`、`pages/generate`、`urls/generate`、`llm-config/test`
- `createVisionLLM()`：`vision-analyze.ts`、`vision-config/test`

这些调用点**无需修改**——它们只关心「拿到当前生效的模型」，切换配置对它们透明。

---

## 2. 范围与非目标

**范围内**
- 多套 LLM 配置 + 多套 Vision 配置，各自独立管理
- 每类各有一个「当前生效」配置，一键切换，全局即时生效
- 供应商预设（选供应商自动填 URL / 模型候选），允许完全自定义
- 测试连接支持未保存的表单值
- API Key 掩码显示，不明文回传

**非目标（本次不做）**
- 按用途路由到不同模型（文本 / judge / 规划各用不同供应商）——需单独评审
- 运行时按请求动态选择模型
- 多用户隔离（本项目后台为单用户本地运行）
- 引入非 OpenAI 兼容协议的原生 SDK（如 Anthropic SDK）

> 说明：本次「切换」是**全局切换**——一旦激活某套 LLM 配置，所有调用 `createLLM()` 的功能都使用它。视觉模型同理且独立。

---

## 3. 方案设计

### 3.1 数据模型与迁移

保持 `LLMConfig` 与 `VisionConfig` 两张表独立（职责清晰、调用方无需感知 kind），结构对称改造：

```prisma
model LLMConfig {
  id        Int      @id @default(autoincrement())
  name      String   @default("")              // 配置别名，如 "DeepSeek 日常"
  provider  String   @default("custom")        // 供应商标识，见 3.2
  baseUrl   String   @default("") @map("base_url")
  model     String   @default("")
  apiKey    String   @default("") @map("api_key") // 密文
  isActive  Boolean  @default(false) @map("is_active")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@map("llm_config")
}
```

`VisionConfig` 做同样改动。

**迁移步骤**（`pnpm db:migrate`，Prisma 7 会自动生成 DDL；数据迁移需手写补充）：

```sql
-- 1. 加列（Prisma 自动）
ALTER TABLE llm_config ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE llm_config ADD COLUMN provider TEXT NOT NULL DEFAULT 'custom';
ALTER TABLE llm_config ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT false;
-- vision_config 同理

-- 2. 数据迁移：把旧 id=1 记录保留并设为生效
UPDATE llm_config SET name = '默认配置', provider = 'qwen', is_active = true WHERE id = 1;
UPDATE vision_config SET name = '默认配置', provider = 'qwen', is_active = true WHERE id = 1;

-- 3. id 改为自增（postgres 由 Prisma 生成 setval/sequence 语句，核对生成结果）
```

**不变量约束**：数据库层面用部分唯一索引保证每类最多一个 active，避免并发激活产生多个生效项：

```sql
CREATE UNIQUE INDEX llm_config_single_active ON llm_config ((is_active)) WHERE is_active = true;
CREATE UNIQUE INDEX vision_config_single_active ON vision_config ((is_active)) WHERE is_active = true;
```

> Prisma schema 无法表达部分唯一索引，这两条需放进 migration SQL。应用层「激活」操作写成事务：先 `updateMany isActive=false`，再 `update id=X isActive=true`。
>
> ⚠️ `LLM_ENCRYPTION_KEY` 必须保持与现值一致，否则历史 `apiKey` 无法解密（`packages/core/src/lib/crypto.ts`）。

### 3.2 供应商预设

新建 `apps/admin/src/lib/llm/providers.ts`，集中管理元数据：

```ts
export interface ProviderPreset {
  id: string            // qwen | deepseek | moonshot | zhipu | minimax | siliconflow | openai | custom
  label: string
  baseUrl: string
  models: string[]      // 候选模型名，可自由编辑
  supportsTools: boolean
  supportsVision: boolean
}

export const LLM_PROVIDERS: ProviderPreset[] = [
  { id: "qwen",        label: "通义千问",  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", models: ["qwen-plus", "qwen-max", "qwen3-max"], supportsTools: true,  supportsVision: false },
  { id: "deepseek",    label: "DeepSeek", baseUrl: "https://api.deepseek.com",                          models: ["deepseek-chat", "deepseek-reasoner"],       supportsTools: true,  supportsVision: false },
  { id: "moonshot",    label: "Kimi",     baseUrl: "https://api.moonshot.cn/v1",                        models: ["moonshot-v1-8k", "kimi-k2"],              supportsTools: true,  supportsVision: false },
  { id: "zhipu",       label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4",              models: ["glm-4-plus", "glm-4.6"],                 supportsTools: true,  supportsVision: false },
  { id: "minimax",     label: "MiniMax",  baseUrl: "https://api.minimaxi.com/v1",                       models: ["MiniMax-M2"],                            supportsTools: true,  supportsVision: false },
  { id: "siliconflow", label: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1",                     models: [],                                        supportsTools: true,  supportsVision: false },
  { id: "openai",      label: "OpenAI",   baseUrl: "https://api.openai.com/v1",                         models: ["gpt-4o", "gpt-5"],                       supportsTools: true,  supportsVision: true  },
  { id: "custom",      label: "自定义",   baseUrl: "",                                                  models: [],                                        supportsTools: true,  supportsVision: false },
]

export const VISION_PROVIDERS: ProviderPreset[] = [
  { id: "qwen",        label: "通义千问",  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", models: ["qwen-vl-max", "qwen-vl-plus"] },
  { id: "zhipu",       label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4",              models: ["glm-4.5v", "glm-4v-plus"] },
  { id: "openai",      label: "OpenAI",   baseUrl: "https://api.openai.com/v1",                         models: ["gpt-4o"] },
  { id: "custom",      label: "自定义",   baseUrl: "", models: [] },
]
```

> 预设模型名是**可编辑的默认值**，不是白名单——UI 用 `<input list>` 而非硬下拉，用户可填任意名称。模型迭代快，预设仅作便利，建议在评审时核对一次各供应商当前主推型号。

`supportsTools` 用于 UI 提示：若所选模型不支持 function calling，主题生成 / URL 生成等依赖工具的功能会异常，需在界面显式告警。

### 3.3 配置服务层（新增）

新建 `apps/admin/src/lib/llm/model-config.ts`，抽离两类配置共用的 CRUD 与缓存逻辑，避免 LLM / Vision 两套 API 重复代码：

- `listConfigs(kind)` / `createConfig(kind, input)` / `updateConfig(kind, id, patch)` / `deleteConfig(kind, id)` / `activateConfig(kind, id)`
- `getActiveConfig(kind)`：读 `isActive=true`，供 `client.ts` / `vision-client.ts` 调用
- `getActiveCache(kind)` / `invalidateCache(kind)`：按 kind 隔离的缓存
- `maskApiKey(key)`：`sk-abcd****wxyz`，空 key 返回 ""
- 更新时的 key 语义：`apiKey === undefined || apiKey === "" || apiKey === MASK` → 保持原值不动

### 3.4 客户端改造

`client.ts` 与 `vision-client.ts` 结构对称调整：

```ts
// 之前：读 id=1，单缓存
// 之后：读 isActive=true，按 kind 缓存
async function getLLMConfig() {
  if (cachedConfig) return cachedConfig
  try {
    const config = await prisma.lLMConfig.findFirst({ where: { isActive: true } })
    if (config) {
      cachedConfig = {
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey ? decrypt(config.apiKey) : "",
      }
      return cachedConfig
    }
  } catch { /* 表可能尚未建好 */ }
  return null
}
```

- `createLLM(streaming)` / `createVisionLLM(streaming)` **签名不变**，调用方零改动
- 环境变量兜底保留：无 active 配置时回退 `QWEN_*`（或统一为 `LLM_*`，兼容旧名）
- `invalidateLLMConfigCache()` / `invalidateVisionConfigCache()` 保留，由保存 / 激活 / 删除接口调用

### 3.5 API 契约

目录结构（Next.js App Router）：

```
api/llm-config/
  route.ts              GET 列表 / POST 新增
  [id]/route.ts         PUT 更新 / DELETE 删除
  [id]/activate/route.ts POST 设为生效
  test/route.ts         POST 测试连接（改造）
api/vision-config/      同上
```

**GET /api/llm-config** → 返回列表，不含明文 key：

```json
{
  "configs": [
    {
      "id": 1,
      "name": "通义千问",
      "provider": "qwen",
      "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "model": "qwen-plus",
      "apiKeyMasked": "sk-ab****xyz",
      "hasApiKey": true,
      "isActive": true,
      "updatedAt": "2026-11-19T10:00:00.000Z"
    }
  ],
  "activeId": 1
}
```

**POST /api/llm-config** → body `{ name, provider, baseUrl, model, apiKey, setActive? }`，返回新 config（掩码形式）。新增后使缓存失效；`setActive=true` 时走激活事务。

**PUT /api/llm-config/[id]** → 同 body 字段，`apiKey` 省略 / 空 / 掩码时保持原值。

**DELETE /api/llm-config/[id]** → 若删除的是 active，自动把列表中第一条设为 active（无剩余则清空，回退环境变量）。

**POST /api/llm-config/[id]/activate** → 事务激活，使缓存失效。

**POST /api/llm-config/test**（改造）→ body 可选：

- 不传 body：测当前生效配置（保持旧行为）
- 传 `{ baseUrl, model, apiKey }`：用临时参数构造 `ChatOpenAI` 测试，**不落库**，用于验证未保存的表单
  - `apiKey` 为空时，回退到当前生效配置的 key（方便用户只改模型名测试）

响应沿用现有 `{ success, message, response? }` 格式。

### 3.6 UI 改造

`apps/admin/src/app/admin/personal/page.tsx`：每个板块从「单表单」改为「配置列表 + 编辑弹窗 / 内联表单」：

1. 顶部卡片：当前生效配置摘要（供应商徽标 + 模型名 + 「已生效」标记）
2. 下方列表：每条配置一行卡片，展示名称、供应商、模型、key 掩码；操作为「编辑 / 测试 / 设为生效 / 删除」
3. 新增 / 编辑表单字段：
   - **供应商**（下拉，选后自动填 Base URL 与模型候选，并把 `provider` 写入记录）
   - 配置名称
   - Base URL（可编辑，custom 时必填）
   - Model（`<input list>` 候选 + 自由输入）
   - API Key（密码框 + 显隐切换；编辑时留空表示不修改）
4. 测试按钮传表单明文值调用 `test` 接口，结果就地显示

**视觉约束**（沿用项目既有风格）：亮色卡片、双层描边（外柔光 + 内亮细线）、间距紧凑（页面已有卡片间距 6 / gap-5，保持一致）、圆角与配色沿用 `bg-white` + `#E5A83D` 主色；不引入新的视觉体系。

复用一个 `ModelConfigPanel` 组件，通过 `kind="llm" | "vision"` 和对应 API 前缀参数化，两个板块共用一套实现。

---

## 4. 兼容性风险与验证清单

| 风险 | 说明 | 验证方式 |
| --- | --- | --- |
| **工具调用** | `theme-graph` / `blog-agent` 依赖 `.bindTools()`；部分供应商或模型不支持 function calling | 每接入一个新供应商，跑一次「主题生成」完整流程，确认工具节点不报错 |
| **推理模型** | `deepseek-reasoner` / qwen3 thinking 会返回 `reasoning_content`；`temperature` 可能被忽略或报错 | 单独测试推理模型；检查 SSE 的 `thinking` 事件是否正常推送 |
| **视觉图床格式** | `vision-analyze.ts` 用 `data:<mime>;base64,...` 的 data URL；部分供应商只接受公网 URL | 换视觉供应商后跑一次图片分析，确认接口接受 data URL |
| **baseUrl 路径差异** | 有的需要 `/v1`，有的不需要；有的用独立域名 | 以供应商官方文档为准填写预设，测试连接验证 |
| **测试连接 maxTokens** | 现有 test 设 `llm.maxTokens = 1`；个别供应商对极小值敏感 | 若返回异常，改为 `maxTokens = 16` 或改用短 prompt 的完整调用 |
| **apiKey 加密键** | `LLM_ENCRYPTION_KEY` 变更会导致历史 key 解不开 | 迁移前后确认环境变量一致；保留旧值备份 |
| **并发激活** | 同时激活两条可能产生多个 active | 部分唯一索引 + 事务双保险 |

**验收标准**

1. 新增 2 套以上不同供应商配置，保存后列表正确显示、key 为掩码
2. 一键切换生效配置 → 主题生成 / 文章生成随即使用新模型（从生成内容或日志确认）
3. 未保存的表单可直接「测试连接」并返回成功
4. 切换视觉配置 → 图片分析使用新模型且成功
5. 删除生效配置后自动回退到剩余配置，无生效项时回退环境变量仍可用
6. 重启服务后配置与生效状态保持

---

## 5. 分步实施计划

每步独立可验证，评审通过后从 Step 1 开始：

| Step | 内容 | 产出 / 验证 |
| --- | --- | --- |
| 1 | schema 改造 + migration（含数据迁移与唯一索引） | `pnpm db:migrate` 成功；旧配置仍在且为 active |
| 2 | `providers.ts` 预设 + 类型定义 | 类型检查通过 |
| 3 | `model-config.ts` 服务层（CRUD / 缓存 / 掩码 / 激活事务） | 单元测试覆盖掩码与 key 保持语义 |
| 4 | `client.ts` / `vision-client.ts` 改读 active 配置 | 现有功能回归通过，调用方零改动 |
| 5 | API 契约改造（列表 / 增删改 / 激活 / 测试） | curl 或接口测试覆盖各路径 |
| 6 | UI 改造（`ModelConfigPanel` + 个人配置页） | 手动验收上述 6 条验收标准 |
| 7 | 兼容验证 + 文档更新（README 环境变量说明） | 至少 2 家供应商实测通过 |

---

## 6. 评审要点（需拍板）

1. **表结构**：保持 LLM / Vision 两张表独立（本方案）还是合并成一张 `ModelConfig` 加 `kind` 字段？
   - 本方案选独立：改动小、职责清晰，代价是两套对称代码（已用共享 service 层缓解）。
2. **切换粒度**：确认是全局切换（本方案），还是需要按用途路由到不同模型？
3. **API Key 回传**：改为掩码、编辑留空表示不改（本方案），是否接受？
4. **删除 active 配置**：自动把第一条设为 active（本方案），还是要求用户先指定？
5. **预设模型名**：是否需要评审时逐家核对当前主推型号？

---

## 附：关键文件清单

| 文件 | 动作 |
| --- | --- |
| `prisma/schema.prisma` | 改（两张表加字段、改自增） |
| `prisma/migrations/<new>/migration.sql` | 新增（DDL + 数据迁移 + 部分唯一索引） |
| `apps/admin/src/lib/llm/providers.ts` | 新增 |
| `apps/admin/src/lib/llm/model-config.ts` | 新增 |
| `apps/admin/src/lib/llm/client.ts` | 改（读 active） |
| `apps/admin/src/lib/llm/vision-client.ts` | 改（读 active） |
| `apps/admin/src/app/api/llm-config/route.ts` | 改（列表 / 新增） |
| `apps/admin/src/app/api/llm-config/[id]/route.ts` | 新增 |
| `apps/admin/src/app/api/llm-config/[id]/activate/route.ts` | 新增 |
| `apps/admin/src/app/api/llm-config/test/route.ts` | 改（支持临时参数） |
| `apps/admin/src/app/api/vision-config/**` | 同上改造 |
| `apps/admin/src/app/admin/personal/page.tsx` | 改（配置列表 UI） |
| `apps/admin/src/components/admin/model-config-panel.tsx` | 新增（复用组件） |
| `README.md` | 改（环境变量与配置说明） |

---

## 7. 实施状态与上线操作（2026-11-19）

### 7.1 已完成

Step 1–7 的代码改造全部完成：

- ✅ schema 改造 + 幂等 migration SQL（含数据迁移、序列对齐、部分唯一索引）
- ✅ `providers.ts` 供应商预设（文本 8 家 / 视觉 4 家，模型名可自由编辑）
- ✅ `model-config.ts` 共享服务层（CRUD / 激活事务 / 按 kind 缓存 / 密钥掩码）
- ✅ `client.ts` / `vision-client.ts` 改读生效配置，调用方签名不变、零改动
- ✅ API 契约改造（列表 / 新增 / 更新 / 删除 / 激活 / 测试临时参数）
- ✅ `ModelConfigPanel` 复用组件 + 个人配置页改造
- ✅ README 更新
- ✅ 类型检查通过（`tsc --noEmit`）；全量测试 304 项通过；dev 模式页面 HTTP 200 渲染正常

> 备注：`pnpm build:admin` 生产构建在本机失败，原因是**环境无法访问 Google Fonts**（`layout.tsx` 的 `next/font` 拉取 Geist 超时）与既有的 NFT 追踪警告，均与本次改动无关（已确认未改动相关文件）。联网或配置字体代理后即可正常构建。

### 7.2 数据库迁移：已执行完成（2026-11-27）

**迁移已成功应用，配置接口恢复可用**（HTTP 200）。执行过程记录：

- `pnpm db:migrate`（`prisma migrate dev`）**因 drift 检测失败**：数据库中有 4 张 LangGraph 运行时表（`checkpoint_blobs` / `checkpoint_migrations` / `checkpoint_writes` / `checkpoints`）不在迁移历史里，Prisma 要求 reset 整个 schema。**已中止，未执行 reset，无数据损失**。
- 改用 **`pnpm exec prisma migrate deploy`** 成功：它跳过 drift 检查，只应用待应用迁移，输出 `All migrations have been successfully applied`。
- `prisma migrate status` 确认 `Database schema is up to date!`。
- API 实测：`GET /api/llm-config`、`GET /api/vision-config` 均返回 200，旧配置被保留并正确设为生效、密钥掩码解密正常（见 7.3）。

**后续注意事项**：

1. 以后本地开发**优先用 `migrate deploy` 或 `db push`**，不要用 `migrate dev`——只要 `checkpoint_*` 表还在，`migrate dev` 就会误报 drift 并要求 reset。除非先临时移除这些表，否则不要 reset（会丢全部数据）。
2. 迁移 SQL 本身是幂等的（`ADD COLUMN IF NOT EXISTS` / `CREATE SEQUENCE IF NOT EXISTS` / 部分唯一索引 `IF NOT EXISTS`），重复执行安全。
3. `LLM_ENCRYPTION_KEY` 必须与迁移前一致，否则库中已存的 API Key 无法解密（本次实测解密正常，说明密钥一致）。

### 7.3 迁移后人工验收

按第 4 节 6 条验收标准操作后台「个人管理」页；重点确认：旧配置仍生效、能新增第二套配置并切换、测试连接可用、API Key 显示为掩码。
