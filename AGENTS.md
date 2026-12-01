<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# 共享记忆协议（Trae / WorkBuddy / opencode / Qoder 通用）

本项目在 [MEMORY.md](./MEMORY.md) 维护一份跨工具共享的项目记忆（Hard Constraints / Engineering Conventions / Lessons Learned 三个小节）。任何 agent 工具（Trae、WorkBuddy、opencode、Qoder 等）都遵守以下协议：

1. **读取**：开始处理本项目任务前，先读 `MEMORY.md`，其中的硬约束和工程惯例具有最高优先级。
2. **写入**：当学到新的项目级约束、惯例或经验教训时，把单行条目追加到 `MEMORY.md` 对应小节末尾；已有条目不要重复写入。仅共享项目记忆——用户画像、会话摘要等不写入本文件。
3. **合并回流**：Trae 的原生记忆（`~/.trae-cn/memory/projects/.../project_memory.md`）与 `MEMORY.md` 是双写关系，运行 `powershell -File scripts/sync-shared-memory.ps1` 做双向按节合并（并集、去重）+ 漂移报告，两边保持一致。`scripts/merge-memory.ps1` 是其兼容别名，行为一致。

# 共享上下文协议（工作日志 `.workbuddy/memory/`）

项目内 `.workbuddy/memory/` 工作日志参与跨工具共享，所有 agent（Trae / WorkBuddy / opencode / Qoder / Claude Code 等）遵守：

1. **读取**：需要历史工作上下文时，先读索引 [`.workbuddy/memory/MEMORY.md`](./.workbuddy/memory/MEMORY.md)（日期 → 主题 → 一句话结论），再按需读对应 `YYYY-MM-DD.md` 日志全文；不要无差别加载全部日志。
2. **写入**：当日工作完成后把要点追加到 `.workbuddy/memory/YYYY-MM-DD.md`（append-only，不改写历史），并在索引对应日期下补一行「主题 → 一句话结论」。
3. **精炼单源**：日志是过程上下文，项目级硬约束 / 工程惯例 / 经验教训一律提炼到根 `MEMORY.md`；索引文件只做目录，不写精炼条目。这样避免 `.workbuddy/memory/MEMORY.md` 与根 `MEMORY.md` 形成双精炼层。
4. **提炼候选**：日志中待提炼为共享记忆的行，行尾加 `#share` 标记；`powershell -File scripts/sync-shared-memory.ps1` 会汇总为候选清单（只建议、不落盘），人工确认后再写入根 `MEMORY.md`。
5. **边界**：只共享项目内 `.workbuddy/`；用户级 `~/.workbuddy/`（个人画像 / 会话数据 / 凭据）永不共享、不读取、不引用。`.workbuddy/screenshots/` 仅作验证留档，不进配置读取链。
