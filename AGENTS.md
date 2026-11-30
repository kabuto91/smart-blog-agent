<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# 共享记忆协议（Trae / WorkBuddy / opencode / Qoder 通用）

本项目在 [MEMORY.md](./MEMORY.md) 维护一份跨工具共享的项目记忆（Hard Constraints / Engineering Conventions / Lessons Learned 三个小节）。任何 agent 工具（Trae、WorkBuddy、opencode、Qoder 等）都遵守以下协议：

1. **读取**：开始处理本项目任务前，先读 `MEMORY.md`，其中的硬约束和工程惯例具有最高优先级。
2. **写入**：当学到新的项目级约束、惯例或经验教训时，把单行条目追加到 `MEMORY.md` 对应小节末尾；已有条目不要重复写入。仅共享项目记忆——用户画像、会话摘要等不写入本文件。
3. **合并回流**：Trae 的原生记忆（`~/.trae-cn/memory/projects/.../project_memory.md`）与 `MEMORY.md` 是双写关系，运行 `powershell -File scripts/merge-memory.ps1` 做双向按节合并（并集、去重），两边保持一致。
