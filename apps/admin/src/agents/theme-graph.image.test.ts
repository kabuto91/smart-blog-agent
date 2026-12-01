import { describe, expect, it, vi } from "vitest"

vi.mock("@smart-blog/core/lib/db/client", () => ({ prisma: {} }))
vi.mock("@smart-blog/core/lib/uploads", () => ({
  saveUpload: vi.fn(async () => ({ id: "mock" })),
  getUpload: vi.fn(),
}))
vi.mock("@/lib/theme/theme-session", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/theme/theme-session")>()
  return { ...mod, addMessage: vi.fn(async () => {}) }
})

const toolInvoke = vi.fn(async () => "成功生成 /api/uploads/generated-1")
vi.mock("@/agents/tools/image-gen", () => ({
  createGenerateImageTool: vi.fn(() => ({
    name: "generate_image",
    invoke: toolInvoke,
  })),
}))

import { AIMessage, AIMessageChunk } from "@langchain/core/messages"
import type { BaseChatModel } from "@langchain/core/language_models/chat_models"
import { createThemeGraph } from "./theme-graph"

const SKELETON = `<!DOCTYPE html><html><head><style>
:root { --nav-h: 64px; --bg: #f7f4ef; --main: #1a1a2e; --accent: #e5a83d; --card-bg: #fff; --radius: 8px; --shadow: 0 2px 8px rgba(0,0,0,.08); }
body { background: var(--bg); color: var(--main); font-family: "Noto Serif SC", Georgia, serif; transition: background .3s; }
.container { max-width: 1080px; margin: 0 auto; }
.nav { display: flex; }
.post-card { border: 1px solid #eee; border-radius: var(--radius); box-shadow: var(--shadow); transition: box-shadow .2s, transform .2s; }
.post-card:hover { box-shadow: 0 4px 16px rgba(0,0,0,.12); transform: translateY(-2px); }
.hero { padding: 80px 0; }
.btn { display: inline-block; transition: background .2s; }
.btn:hover { background: var(--accent); }
.section-title { font-size: 28px; font-family: "Noto Serif SC", Georgia, serif; }
.page-title { font-size: 32px; }
.article-body { line-height: 1.8; }
.article-header { margin-bottom: 24px; }
.sidebar { width: 260px; }
.post-title { font-size: 24px; }
.avatar { width: 40px; height: 40px; border-radius: 50%; overflow: hidden; }
.article-list { display: grid; gap: 24px; }
@media (max-width: 768px) { .container { padding: 0 16px; } .hero { padding: 48px 0; } }
</style></head><body>
<nav data-content="main-nav" data-content-type="nav-list"><a href="/blog">首页</a><a href="/blog/archive">全部文章</a></nav>
<div data-page-host=""></div>
<footer><ul data-content="footer-nav" data-content-type="nav-list"><li><a href="/blog">首页</a></li></ul></footer>
</body></html>`

const HOME_WITH_IMAGE = `<section class="hero" data-page-type="home">
  <h1 class="section-title" data-content="blog-title" data-content-type="text">我的博客</h1>
  <img class="hero-image" src="/api/uploads/generated-1" alt="首页配图">
  <img class="avatar" data-content="author-avatar" data-content-type="text" src="" alt="作者头像">
</section>
<section class="container" data-page-type="home">
  <h2 class="section-title">近期文章</h2>
  <div class="article-list" data-content="article-list" data-content-type="dynamic-articles">
    <article class="post-card"><h3 data-map="title">示例</h3></article>
  </div>
</section>`

async function* chunks(items: AIMessageChunk[]) {
  for (const item of items) yield item
}

describe("主题页面节点启用生图工具", () => {
  it("模型调用 generate_image 后继续输出含站内图片地址的 HTML", async () => {
    const stream = vi.fn()
      .mockResolvedValueOnce(
        chunks([
          new AIMessageChunk({
            content: "",
            tool_calls: [
              { name: "generate_image", args: { prompt: "极简横幅", slot: "hero" }, id: "c1" },
            ],
          }),
        ])
      )
      .mockResolvedValueOnce(chunks([new AIMessageChunk({ content: HOME_WITH_IMAGE })]))

    const llm = {
      invoke: async () => new AIMessage({ content: "" }),
      bindTools: () => ({ stream }),
    } as unknown as BaseChatModel

    const toolEvents: string[] = []
    const graph = await createThemeGraph({
      llm,
      checkpointer: undefined,
      judgeEnabled: false,
      maxAttempts: 1,
      enableImageGen: true,
      emitter: {
        stage: () => {},
        tool: (page, name) => toolEvents.push(`${page}:${name}`),
        warn: () => {},
      },
    })

    const result = await graph.invoke({
      userRequest: "做一个极简风格的博客",
      conversationId: "conv-image",
      iteration: true,
      targetPage: "home",
      layoutHtml: SKELETON,
      prevLayout: SKELETON,
      siteConfig: {},
    }, { configurable: { thread_id: "thread-image" } })

    expect(stream).toHaveBeenCalledTimes(2)
    expect(toolInvoke).toHaveBeenCalledTimes(1)
    expect(toolEvents).toContain("home:generate_image")
    expect(String(result.pages.home)).toContain("/api/uploads/generated-1")
  })
})
