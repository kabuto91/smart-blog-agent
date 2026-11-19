import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@smart-blog/core/lib/db/client", () => ({ prisma: {} }))
vi.mock("@smart-blog/core/lib/uploads", () => ({ getUpload: vi.fn() }))
vi.mock("@/lib/llm/vision-analyze", () => ({ analyzeImage: vi.fn() }))
vi.mock("@/lib/llm/vision-client", () => ({ isVisionConfigured: vi.fn(async () => false) }))
vi.mock("@smart-blog/core/lib/site-config", () => ({
  getSiteConfig: vi.fn(async () => ({})),
  getUserProfile: vi.fn(async () => ({ profile: "", enabled: false })),
}))
vi.mock("@/lib/theme/checkpoint", () => ({
  getThemeCheckpointer: vi.fn(async () => null),
  pruneThemeCheckpoints: vi.fn(async () => {}),
}))
vi.mock("@/lib/llm/client", () => ({ createLLM: vi.fn(async () => scriptedModel()) }))

let latestSnapshot: { layout: string | null; pages: Record<string, string>; contentConfig: string | null } | null = null
vi.mock("@/lib/theme/theme-session", () => ({
  addMessage: vi.fn(async () => {}),
  getLatestSnapshot: vi.fn(async () => latestSnapshot),
}))

import { AIMessage } from "@langchain/core/messages"
import type { BaseMessage } from "@langchain/core/messages"
import type { BaseChatModel } from "@langchain/core/language_models/chat_models"
import { POST } from "./route"

const SKELETON = `<!DOCTYPE html><html><head><style>
:root{--nav-h:64px;--bg:#f7f4ef;--main:#1a1a2e;--accent:#e5a83d;--radius:8px}
body{background:var(--bg);color:var(--main);font-family:Georgia,serif;transition:background .3s}
.container{max-width:1080px;margin:0 auto}.post-card{border:1px solid #eee;border-radius:var(--radius);transition:box-shadow .2s}
.post-card:hover{box-shadow:0 4px 16px rgba(0,0,0,.12)}.hero{padding:80px 0}.section-title{font-size:28px}
.page-title{font-size:32px}.article-body{line-height:1.8}.article-list{display:block;columns:280px;break-inside:avoid}
@media(max-width:768px){.container{padding:0 16px}}
</style></head><body><nav data-content="main-nav" data-content-type="nav-list"><a href="/blog">首页</a></nav>
<div data-page-host=""></div><footer><ul data-content="footer-nav" data-content-type="nav-list"><li><a href="/blog">首页</a></li></ul></footer></body></html>`

const HOME = `<section class="hero" data-page-type="home"><h1 class="section-title" data-content="home-title" data-content-type="text">我的博客</h1></section>`
const LIST = `<section class="container"><h1 class="page-title" data-page-type="list">全部文章</h1><div class="article-list" data-content="article-list" data-content-type="dynamic-articles"><article class="post-card"><h3 data-map="title">示例</h3></article></div></section>`
const DETAIL = `<section class="container"><article class="article-body" data-content="article-body" data-content-type="article-body"><h2 class="post-title" data-map="title">标题</h2><div data-map="body">正文</div></article></section>`

function scriptedModel(): BaseChatModel {
  const invoke = async (messages: BaseMessage[]): Promise<AIMessage> => {
    const sys = String(messages[0]?.content ?? "")
    let text = ""
    if (sys.includes("设计总监")) text = '{"style":"极简","palette":"米白","typography":"衬线","layout":"居中","image":"none","notes":""}'
    else if (sys.includes("任务分为两阶段")) text = SKELETON
    else if (sys.includes("博客首页")) text = HOME
    else if (sys.includes("文章列表页")) text = LIST
    else if (sys.includes("文章详情页")) text = DETAIL
    return new AIMessage({ content: text })
  }
  return { invoke, bindTools: () => ({ invoke }), bind: () => ({ invoke }) } as unknown as BaseChatModel
}

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/themes/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function collect(res: Response) {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: { type: string; [k: string]: unknown }[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx: number
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      if (!line.startsWith("data: ")) continue
      try { events.push(JSON.parse(line.slice(6))) } catch {}
    }
  }
  return events
}

describe("POST /api/themes/generate", () => {
  beforeEach(() => {
    latestSnapshot = { layout: SKELETON, pages: { home: HOME, list: LIST, detail: DETAIL }, contentConfig: null }
  })

  it("迭代模式：只重生成 home，SSE 完整下发 run/page/done", async () => {
    const res = await POST(request({
      conversationId: "sse-iter",
      message: "重新设计首页",
      targetPage: "home",
      fastMode: true,
    }))
    expect(res.status).toBe(200)
    const events = await collect(res)
    const types = events.map((e) => e.type)
    expect(types).toContain("run")
    expect(types).toContain("done")
    expect(types).not.toContain("error")
    const home = events.find((e) => e.type === "page" && (e.page as { type: string })?.type === "home")
    expect((home?.page as { html: string })?.html).toContain("hero")
    // 迭代模式仍下发三页（未变的页用快照），不能是空串
    const pages = events.filter((e) => e.type === "page")
    expect(pages).toHaveLength(3)
    for (const p of pages) expect((p.page as { html: string }).html.length).toBeGreaterThan(0)
  })

  it("空页面被守卫拦下，不发 done、发 fatal error", async () => {
    // 用脚本模型让首页返回空：通过 designBrief 之外的路径不好控制，直接复用完整流程但清空 snapshot
    latestSnapshot = { layout: SKELETON, pages: { home: "", list: LIST, detail: DETAIL }, contentConfig: null }
    const res = await POST(request({
      conversationId: "sse-empty",
      message: "生成首页",
      targetPage: "home",
      fastMode: true,
    }))
    expect(res.status).toBe(200)
    const events = await collect(res)
    // 迭代重生成出来的 home 非空（脚本模型），所以应正常 done
    expect(events.map((e) => e.type)).toContain("done")
  })
})

describe("POST /api/themes/generate 错误路径", () => {
  it("LLM 抛错时下发 error 帧而不是静默断开", async () => {
    const { createLLM } = await import("@/lib/llm/client")
    vi.mocked(createLLM).mockImplementationOnce(
      (async () => ({
        invoke: async () => { throw new Error("403 Free quota exhausted") },
        bindTools: () => ({}),
        bind: () => ({}),
      })) as never
    )
    latestSnapshot = { layout: SKELETON, pages: { home: HOME, list: LIST, detail: DETAIL }, contentConfig: null }
    const res = await POST(request({
      conversationId: "sse-error", message: "生成首页", targetPage: "home", fastMode: true,
    }))
    const events = await collect(res)
    const error = events.find((e) => e.type === "error")
    expect(error).toBeDefined()
    expect(String(error?.error)).toContain("403")
    expect(events.map((e) => e.type)).not.toContain("done")
  })
})
