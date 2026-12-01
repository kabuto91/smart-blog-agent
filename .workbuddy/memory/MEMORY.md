# 工作日志索引（.workbuddy/memory/MEMORY.md）

> **本文件只做索引，不是精炼记忆。** 项目级硬约束 / 工程惯例 / 经验教训一律写仓库根 [`MEMORY.md`](../../MEMORY.md)（三小节），本文件不承载精炼条目——这是「精炼单源」约定，避免与根 MEMORY.md 形成双精炼层。
> **用法（所有 agent 通用）**：先读本索引定位日期与主题，再按需读对应 `YYYY-MM-DD.md` 日志全文。不要无差别加载全部日志。
> **写入约定**：日志 `YYYY-MM-DD.md` 按日追加（append-only，不改写历史）；每条新日志在本索引对应日期下补一行「主题 → 一句话结论」。待提炼为共享记忆的行在日志中行尾加 `#share`，由 `scripts/sync-shared-memory.ps1` 汇总候选清单，人工确认后才写入根 MEMORY.md。

## 2026-12-02
- 预设主题方案评审 + S1~S5 实施 + 坏数据修复 → 3 主题 HTML 源内置、安装走 createThemeFromPayload 同源入库；关键坑：load.ts 动态 new URL 被 Turbopack 静态分析成单一资源，三页全变 detail，mock 测试漏检，改 node:path + cwd 探测后真实 build 验证通过
- 交互调整：预设主题取消单独安装区 → 列表加载时自动就位、标记「内置」、UI+接口双重禁止删除；core 218/admin 204 全绿，真实 DB 验证 403 守卫

## 2026-12-01
- README 按最新内容重写（初始化 7 步 + 禁用 migrate dev + 腾讯云/Vercel 双部署 + 生图工具链）→ db:migrate 脚本同步改 deploy
- 跨工具共享扩展：.workbuddy/memory 纳入共享配置（方案 A）→ 日志索引 + AGENTS.md 共享上下文协议 + sync-shared-memory.ps1，MEMORY ↔ Trae 漂移拉齐
- 生图工具全链路（image_config 拆分 → image-gen.ts → generate_image 工具 → 主题/文章接入）→ 6 步全部落地，真实模型冒烟通过；后续切换硅基流动 Qwen/Qwen-Image
- 修复工具序列化 400（StructuredTool 被包成普通对象丢字段）→ 工具实例原样传，回调从工厂选项进
- 修复正文插图破图 → normalizeArticleImageUrls 兜底裸 UUID，渲染/预览统一调用
- 掘金文章按项目文章提示词重写 → docs/juejin-article-langgraph-blog-theme.md
- 合集编辑新增 AI 生成封面 → 勾选后点「生成封面」回填链接，用户确认后再保存
- 修复归档页分类/标签胶囊被强制居中 → theme-safety 不再拍板对齐，改脚本跟随标题；三层一致，存量主题重部署即生效
- 修复内容配置保存成功但前台没更新 → 孤儿字段（配置有 key 但 HTML 无 data-content 节点）标"未使用"并禁用；保存失败不再静默
- 页脚硬编码文字改 data-content + 生成侧防复发 → 骨架节点写回 extractContentConfig 的 htmlTemplate(fragment)；存量主题三处页脚已迁移
- 导航链接新增当前窗口/新窗口选项 → NavItem.target 贯穿类型/提取/渲染/后台下拉，默认当前窗口

## 2026-11-30
- 文章编辑器布局改造（顶部折叠设置浮层 + 源码/预览 1:1 + 标签下拉 createPortal）→ 修复裁切/溢出，验证通过
- 粘贴图片上传（onPaste 捕获冒泡 + uploadImageFile）→ 多图并行上传，纯函数配单测
- 上传去重改 content_hash（SHA-256）→ 修复同名不同图复用旧图；回填脚本已执行
- 合集 ↔ 掘金专栏双向同步（/api/juejin/columns/push 统一入口）→ 真机推送 create/update 跑通
- 掘金多标签推送修复（逐胶囊定位 + blur 等 draft 落库）→ 3 标签真实发布验证
- AI 生成文章可选同时生成封面 → 流结束后后置生成，失败不阻塞正文

## 2026-11-19
- 多供应商模型配置方案 + 实现（llm/vision 两表加 name/provider/isActive，providers.ts 预设）→ Step 1~7 完成，key 掩码回传
- 数据库迁移执行（2026-11-27）→ 用 `prisma migrate deploy` 避开 drift reset；约定本项目禁用 `migrate dev`
- 环境坑 → Next 16 同目录只允许一个 dev server；`| head` 管道会杀掉长进程

## 2026-11-16
- 修列表为空（宿主游离 / 无 class `<a>` 模板兜底失效）→ renderListField 容器回退；线上需重部署
- 全宽大卡（.post-flow 一屏一卡）→ 改库 CSS 为多列小卡；生成侧四层防复发机制落地
- token 浪费量化（单轮 ≈50K，CSS 重复注入占近半）→ 提速实施：patchSkeletonCssDefects 程序化 CSS 补丁代替骨架整树重建
- 首页空白（空 html 三重校验全漏过）→ validator/POST/SSE/activateTheme 四处拦截 + 从 list 派生首页恢复数据

## 2026-11-15
- 封面 img 插槽 + CSS 多列瀑布流改造 → 存量主题 + 生成侧契约 + 静态闸门（checkArticleCoverSlots/checkMasonryContract）三层落地
- 主题生成慢诊断 → 瓶颈全在 LLM 生成与修订回环放大，DB/JSDOM 优化无收益

## 2026-11-14
- 统计条 3+1 错乱 + 头像 URL 显示为文本 → fixIncompleteGridRows + isAvatarImageField；线上 CSS 同步修
- hero 区间距追修 → 兜底列数改 repeat(N)，:where() 间距兜底
- 封面图不展示诊断 → 纯 CSS 封面契约与 data-map="cover" 老规则矛盾（次日改造）

## 2026-11-13
- 主题反复修订死循环修复 → REVISE_STATE_RESET 每轮清空陈旧分数/反馈；头像口径与校验阈值统一
- 连接错误（not queryable）→ createLongRunningPgPool 保活 + 失效自愈 + MemorySaver 降级
- 重复卡片排版错落 → CARD_LAYOUT_CONTRACT + checkHover/checkCardConsistency 闸门
- 右侧大片空白 → LAYOUT_WIDTH_CONTRACT + buildWidthFallbackCss 居中兜底（踩坑：正则负向前瞻被回溯绕过）
- 主题 6 列表页空列表 → content-extractor 模板启发式误判修复 + 宿主回退；旧渲染器兼容靠改类名

## 2026-11-11
- 导航头像不一致 → 头像注入/去重限定正文区，nav/header/footer 列为保护区
- 首页不分页 → syncPagination 对 home 硬保护，路由转交 getArchiveHtml
- 主题生成反复修订诊断 → qualityScore 陈旧导致死循环（次日修复）；头像口径冲突

## 2026-10-27
- 分页修复（syncPagination 统一路径）→ 首页接入分页 + 防复发；重新部署腾讯云验证
- 服务器安全加固（SSH/fail2ban/env 权限/Caddy 安全头+双层限流）→ 配置入库 deploy/
- Caddy 踩坑 → 匹配器行内写法吞 path、访问日志要站点块、fail2ban 用 polling backend

## 2026-10-26
- 博客部署腾讯云轻量服务器 → Caddy + PM2 上线 apps/web（仅前台），admin/DB 留本地/Supabase；服务器 2026-11-26 到期需续费
- 本机 SSH 免密 → id_ed25519.pub 推到 authorized_keys
