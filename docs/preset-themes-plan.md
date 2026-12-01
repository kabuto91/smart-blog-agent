# 方案：内置预设主题包（3 个）

> 状态：方案已按评审意见修订（2026-12-02，含后续交互调整）。
> **评审结论**：三个风格定稿；对外称「预设主题」；预设源为 `.html` 文件，`contentConfig` 由现有提取器自动推导，入库走与 AI 主题**同一条函数**。
> **交互调整（最终）**：三个预设主题不再单独展示安装卡片——主题库列表首次加载时自动就位，与其他主题一样出现在同一列表里；标记为「内置」，可编辑/预览/激活，但**不可删除**。

## 0. 名词与边界

- **预设主题包（Preset）**：随产品内置的完整主题源 = 骨架 HTML + 三页（home/list/detail）HTML 片段。文件形态与主题入库前的原始产物**完全一致**，不另设打包格式。
- **内置（Built-in）**：随产品发布的主题。首次加载主题库时自动读 HTML → `ensureLayoutContract` → `checkThemeIntegrity` → `saveTheme`，与 `POST /api/themes`（AI 主题保存）**同一个函数、同一套闸门**；就位后就是普通 Theme 行，可编辑 / 预览 / 激活，但服务端禁止删除。
- **不做**：
  - 不动生成对话框现有的「快速开始」提示词 chips。
  - 不做主题市场 / 远程下载 / 自动更新。
  - 不改数据库 schema（内置身份记在 `SiteConfig.config.installedPresets` JSON，与用户画像/注入开关同一模式）。

## 1. 关于「不一致」的处理（本次修订核心）

### 1.1 两层「存储」要分清

| 层面 | AI 生成主题 | 预设主题（修订后） | 是否一致 |
| --- | --- | --- | --- |
| **入库后** | `themes.layout_html` + `theme_pages.html` 字符串 | 同左（同一 `saveTheme` 写入） | ✅ 完全一致 |
| **源码形态（git）** | 无（产物只存在数据库） | `.html` 文件，与 `layoutHtml`/`pages[].html` 一字不差 | ✅ 就是同一格式，无转换层 |

> 初稿用 JSON 打包是**多余的一层中间形状**：需要人工保证 JSON 结构与生成产物对齐，一旦漂移就只有预设会出问题。修订后直接存 HTML，从源头消除这个不一致。

### 1.2 一致性由三处「同源」保证

1. **形状同源**：预设 `.html` 文件就是 `ThemePageInput.html` / `layoutHtml` 的原样内容，没有字段包装/重命名。
2. **配置同源**：`contentConfig` 不在预设里手写，安装时用 `extractContentConfig(html, siteConfig, { fragment: true })` 从 HTML 自动推导——与 theme-graph 骨架/页面节点写回配置用的是**同一个函数**（含 `markUnmarkedTextUnits` 兜底，天然不会出孤儿字段）。
3. **入库同源**：安装 API 与 `POST /api/themes` 共用抽出的 `createThemeFromPayload()`，共用 `ensureLayoutContract` + 空页守卫 + `checkThemeIntegrity` 闸门。预设走任何捷径都不可能绕过自检。

## 2. 三个预设风格（已定稿）

三者在布局结构上刻意拉开差异，避免「只是换色」：

| ID | 名称 | 风格定位 | 布局特征 |
| --- | --- | --- | --- |
| `editorial-light` | 晨刊 · 极简杂志 | 米白底、衬线大标题、大留白、黑金点缀 | 居中单栏 + 顶部细导航 + 文章大卡纵向流 |
| `dev-dark` | 夜航 · 开发者 | 深色底、等宽点缀、荧光青强调、信息密度高 | 左侧固定导航 + 双栏列表（主内容 + 侧栏分类/标签云） |
| `craft-warm` | 陶土 · 手作生活 | 亚麻灰/陶土色、圆角卡片、粗粝质感、不对称 | 瀑布流多列小卡 + 轻量顶栏 + 页脚三栏 |

审美对齐：卡片式、间距紧凑、避免夸张装饰；纯 CSS 质感，不依赖外链图片。

## 3. 技术方案

### 3.1 存储形态：HTML 源文件（修订）

```
packages/core/src/lib/theme/presets/
  index.ts                 # 清单元数据（id/name/description/tags）+ 文件读取器
  editorial-light/
    layout.html            # 骨架：与 themes.layout_html 同格式
    home.html              # 三页片段：与 theme_pages.html 同格式
    list.html
    detail.html
  dev-dark/ ...
  craft-warm/ ...
```

- **为什么是 HTML 文件**：可 diff、可直接用现有 HTML 编辑器调试、与生成产物同构——没有任何「预设专有格式」。
- **读取路径的坑（已踩并修）**：`load.ts` 绝不能用 `new URL('./${id}/${file}', import.meta.url)` 动态拼路径——Next.js/Turbopack 构建时会把这种模板字符串**静态分析成单个固定资源引用**，运行时无论传什么 id/file 都读到同一份文件（实测三页全变成 detail.html，前台表现为 CSS 丢失+详情页当首页）。必须用 `node:path` 拼接，且 Next 打包后 `import.meta.url` 指向 bundle，需由 `resolvePresetsRoot()` 从 cwd 向上探测源码目录。
- **为什么不是 DB seed**：预设内容是产品资产，跟代码一起版本化才能随契约升级同步修订（与存量主题迁移同节奏）；DB seed 会脱离代码版本，且多环境各自写一遍容易漂移。
- **为什么内置且不可删除**：预设是产品资产、随代码版本走；若允许删除，列表会自动重装，用户改动会丢失且容易留下重复行。因此服务端拦截删除，UI 只显示「内置」标记，编辑/激活能力照常开放。

### 3.2 数据契约（每个预设的 HTML 必须满足）

与生成管线硬约束完全一致，**无任何豁免**：

1. 全部文本单元（h1–h6、p）带 `data-content`；骨架经 `extractContentConfig(..., { fragment: true })` 写回带标记的 HTML（防孤儿配置，见 2026-12-02 教训）。
2. `data-map="body"` 在容器内部且不带 `data-content`。
3. 文章列表：`dynamic-articles` + 单模板项 + `data-map=title/excerpt/date/category/link` + 封面插槽 `<img data-map="cover">`（无 src 占位）。
4. 动态列表网格用 `repeat(auto-fit,minmax(280px,1fr))`，禁 `columns`/`auto-fill`。
5. 标签/分类云（`dynamic-tags`/`dynamic-categories`）不写死 `justify-content:center`，由 `data-theme-taxonomy-align` 脚本跟随标题对齐。
6. 导航只放核心路由（`/blog`、`/blog/archive`），不硬编码分类/标签/文章链接。
7. 三页均为**片段**（无 `data-page-host`/`page-content` 根包裹），由 `mergeThemePage` 合入布局。
8. 图片策略：**零外链图**。只用 CSS 质感 + 封面插槽 + 头像空 src 占位（与 image-guard 口径一致）。
9. 通过 `extractContentConfig` 后，`contentConfig` 键与 HTML 中 `data-content` 节点一一对应（`findUnusedConfigKeys` 为空）。
10. 通过 `checkThemeIntegrity(layoutHtml, pages)` 且 blocker=0；三页 HTML 非空（`assertThemeActivatable`）。

### 3.3 素材来源：生成一次 → 人工冻结（推荐路径）

为 3 个风格各写一条**强化版**生成提示词（比快速开始 chips 更具体：版式、组件清单、色彩令牌）→ 跑生成 → 在后台预览挑/改 → 把最终 `layoutHtml` 与三页 `html` **原样落盘**为 `.html` 文件（不手改、不转格式）→ 进单测闸门。

> 关键：导出时只写 HTML，`contentConfig` 由安装时提取器重新推导，不落盘。这样即使后续提取规则升级，预设也跟着同一套规则走。

### 3.4 API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/themes` | 先 `ensurePresetThemes()` 自动补齐缺失的内置主题，再返回主题列表；每条附加 `isBuiltin` 布尔（映射中的 themeId） |
| GET | `/api/themes/presets` | 返回元数据 + `installed` 状态（诊断/兼容用，UI 不再依赖） |
| POST | `/api/themes/presets` | 手动初始化单个预设，**幂等**：已就位直接返回既有主题（200），否则安装（201） |
| DELETE | `/api/themes/[id]` | `isBuiltinTheme(id)` 为真时返回 403，内置主题不可删除 |

- `ensurePresetThemes()` 在 `apps/admin/src/lib/theme/preset-installer.ts`，进程内合并并发调用，避免多标签页同时打开时重复安装；单个预设失败只记日志，不阻断列表。
- `installPreset()` 是唯一安装实现：读 HTML → `extractContentConfig(...,{fragment:true})` → `createThemeFromPayload()` → 写 `installedPresets[id] = themeId`。`createThemeFromPayload()` 与 AI 保存共用，含 `ensureLayoutContract`、空页守卫、`checkThemeIntegrity`、`saveTheme`。
- 内置身份：`SiteConfig.config.installedPresets: Record<presetId, themeId>`。存 themeId 而非布尔，可交叉校验主题是否还在库里；映射丢失/主题被外部删除时，下次列表加载自动重建。

### 3.5 UI（主题库页）

主题库页**不做任何预设专有区块**。三个内置主题与其他主题混在同一个网格里，按创建时间排序；卡片上多一个「内置」小标记（带锁图标，hover 提示不可删除），删除按钮对其隐藏。

```
┌──────────────────────────────────────────────┐
│  主题管理                [查看博客] [新建主题]│
│  ┌──────────┐ ┌──────────┐ ┌──────────┐      │
│  │ 我的主题 │ │ 晨刊 [内置]│ │ 夜航 [内置]│      │
│  │  [删除]  │ │  [预览/编辑]│ │ [预览/编辑]│     │
│  └──────────┘ └──────────┘ └──────────┘      │
└──────────────────────────────────────────────┘
```

- 用户无需安装、无需额外入口：列表加载即自动就位。
- 预览、内容编辑、HTML 编辑、激活全部复用既有能力，**无新增 UI 路径**。
- 删除：UI 对内置主题隐藏删除按钮；服务端 DELETE 亦返回 403，双重防线。

### 3.6 与既有体系的关系

| 体系 | 关系 |
| --- | --- |
| 生成对话框 `PRESETS` chips | 不动，与预设主题并存 |
| `createThemeFromPayload` / `POST /api/themes` | 安装共用同一函数，同套守卫 |
| `extractContentConfig` | 配置同源，避免孤儿字段 |
| `checkThemeIntegrity` / `assertThemeActivatable` | 安装必经闸门，与 AI 主题同标准 |
| 内容编辑器 / HTML 编辑器 / 预览弹窗 | 内置主题与普通主题能力一致，无新增 UI 路径 |
| web 前台 | 无感知改动；激活哪个主题就渲染哪个 |

## 4. 测试与质量闸门

1. **单测（核心）**：`presets.test.ts`——直接读 `.html` 源文件：
   - 3 个预设均存在且 4 个 HTML 文件非空。
   - 对每份 HTML 跑 `extractContentConfig(...,{fragment:true})`：提取无异常，`findUnusedConfigKeys(html, config)` 为空（无孤儿配置）。
   - `checkThemeIntegrity(layoutHtml, {home,list,detail})` → `ok === true`。
   - 静态断言：无 `columns:` / `auto-fill` / 外链 `<img src="http…">`；三页无 `data-page-host` 根包裹。
2. **安装链路测试**：`presets/route.test.ts` 验证读文件 → 提取 → 入库链路；断言 `layoutHtml`/`pages` 与源文件一一对应（证明无转换层），POST 幂等。
3. **内置网关测试**：`themes/route.test.ts`——首次 GET 自动补齐 3 个内置主题且 `isBuiltin=true`；重复 GET 不重复建行；DELETE 内置主题返回 403 且数据保留；普通主题可正常删除。
4. **手动验收**：打开主题库（无需安装，三个内置主题已在列表）→ 预览三页 → 激活 → 前台首页/列表/详情/归档各看一遍 → 确认内置主题无删除按钮且接口返回 403。

## 5. 分步实施计划

| 步骤 | 内容 | 产出 |
| --- | --- | --- |
| S1 | 定稿风格 → 写 3 条强化生成提示词 → 跑生成并人工修订 | 3 份可用主题产物（DB 临时行） |
| S2 | 把产物 HTML **原样落盘**为 `.html` 文件 + 写 `index.ts` 元数据 | 预设源文件 |
| S3 | 抽 `createThemeFromPayload` + 新增 presets list/install API + SiteConfig 已安装记录 | 后端可用 |
| S4 | 主题库页移除安装卡片区；内置主题直接进统一列表 + 「内置」标记 + 隐藏删除 | 前端可用 |
| S4'（后续调整） | `ensurePresetThemes()` 自动就位 + DELETE 服务端守卫 + 幂等安装 | 交互定稿 |
| S5 | 单测闸门 + 手动验收 + README 增补 | 可合入 |

S1 的生成/修订工作量最大，可与 S3 后端并行（先用占位 HTML 打通 API 与 UI）。

## 6. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 冻结的 HTML 与后续契约升级脱节 | 单测闸门常驻 `npm run test`；契约变更时预设同批修订（与存量主题迁移同节奏） |
| 预设视觉达不到预期 | S1 先出 1 个包评审定调，再复制方法做另外 2 个 |
| 提取器产出与生成时不一致 | 同源函数 + 单测断言配置键与 data-content 节点一一对应 |
| 多标签页并发触发重复安装 | `ensurePresetThemes()` 进程内 Promise 合并；`installPreset()` 幂等校验映射 |
| 内置主题被删导致用户改动丢失 | UI 隐藏删除按钮 + 服务端 DELETE 403 双重防线 |
| 映射残留/主题被外部删除 | `installedPresets` 存 themeId，GET 时交叉校验，缺失自动重建 |

## 7. 评审决策记录

| 项 | 结论 |
| --- | --- |
| 三个风格 | 晨刊 · 极简杂志 / 夜航 · 开发者 / 陶土 · 手作生活，定稿 |
| 预览 | 不新增预览路径——内置主题直接在主题列表里复用现有预览 |
| 安装交互 | **取消单独安装区**——列表加载时自动就位（后续调整） |
| 可删除性 | **内置主题不可删除**：UI 隐藏删除按钮 + DELETE 接口 403；身份记在 `installedPresets`（presetId → themeId），不动 schema |
| 命名 | 对外称「预设主题」，列表卡片标「内置」 |
| 存储形态 | `.html` 源文件 + 提取器推导配置 + 共用入库函数（见 §1） |
