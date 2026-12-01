import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createLLM: vi.fn(),
  isImageGenConfigured: vi.fn(),
  createGenerateImageTool: vi.fn(),
  runWithTools: vi.fn(),
  getUserProfile: vi.fn(),
}))

vi.mock("@/lib/llm/client", () => ({ createLLM: mocks.createLLM }))
vi.mock("@/lib/llm/image-client", () => ({
  isImageGenConfigured: mocks.isImageGenConfigured,
}))
vi.mock("@/agents/tools/image-gen", () => ({
  createGenerateImageTool: mocks.createGenerateImageTool,
}))
vi.mock("@/agents/tool-loop", () => ({ runWithTools: mocks.runWithTools }))
vi.mock("@smart-blog/core/lib/site-config", () => ({
  getUserProfile: mocks.getUserProfile,
}))

import { POST } from "./route"

function request(body: unknown) {
  return new Request("http://localhost/api/articles/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getUserProfile.mockResolvedValue({ profile: "", enabled: false })
  mocks.isImageGenConfigured.mockResolvedValue(true)
  mocks.createLLM.mockResolvedValue({})
  mocks.createGenerateImageTool.mockImplementation((opts) => ({
    // 模拟 LangChain StructuredTool 的关键字段；路由必须原样传递该实例，
    // 包成普通对象会让 bindTools 序列化时丢失字段并报 400。
    lc_kwargs: { name: "generate_image" },
    name: "generate_image",
    invoke: vi.fn(async () => {
      opts?.onCall?.("generate_image", { prompt: "蓝色插图", slot: "article" })
      opts?.onImage?.("/api/uploads/up-7", "article")
      return "成功生成 /api/uploads/up-7，可直接写入 markdown 图片"
    }),
  }))
  mocks.runWithTools.mockImplementation(async (_llm, _messages, tools, opts) => {
    await tools[0].invoke({ prompt: "蓝色插图", slot: "article" })
    opts?.onText?.("带插图正文")
    return { messages: [], text: "带插图正文", rounds: 2 }
  })
})

describe("POST /api/articles/generate", () => {
  it("勾选且已配置生图模型时走工具循环并下发进度事件", async () => {
    const res = await POST(
      request({ title: "测试标题", mode: "generate", enableImageGen: true })
    )
    const sse = await res.text()

    expect(mocks.isImageGenConfigured).toHaveBeenCalledTimes(1)
    expect(mocks.createGenerateImageTool).toHaveBeenCalledWith({
      maxImages: 3,
      onCall: expect.any(Function),
      onImage: expect.any(Function),
    })
    expect(mocks.runWithTools).toHaveBeenCalledTimes(1)
    const [, , tools] = mocks.runWithTools.mock.calls[0]
    // 传给 runWithTools 的必须是工厂返回的原生工具实例，不能被包装。
    expect(tools[0]).toBe(mocks.createGenerateImageTool.mock.results[0].value)
    expect(tools[0].lc_kwargs).toBeDefined()
    const [, messages] = mocks.runWithTools.mock.calls[0]
    expect(String(messages[0].content)).toContain("AI 配图规则")

    expect(sse).toContain('"type":"tool_call"')
    expect(sse).toContain("/api/uploads/up-7")
    expect(sse).toContain('"type":"image"')
    expect(sse).toContain('"type":"text","content":"带插图正文"')
    expect(sse).toContain('"type":"done"')
  })

  it("未配置生图模型时保持原来的单次流式路径", async () => {
    mocks.isImageGenConfigured.mockResolvedValue(false)
    mocks.createLLM.mockResolvedValue({
      stream: async function* () {
        yield { content: "普通正文" }
      },
    })

    const res = await POST(
      request({ title: "测试标题", mode: "generate", enableImageGen: true })
    )
    const sse = await res.text()

    expect(mocks.runWithTools).not.toHaveBeenCalled()
    expect(mocks.createGenerateImageTool).not.toHaveBeenCalled()
    expect(sse).toContain('"type":"text","content":"普通正文"')
  })

  it("未勾选时即使已配置也不启用工具", async () => {
    mocks.createLLM.mockResolvedValue({
      stream: async function* () {
        yield { content: "普通正文" }
      },
    })

    await POST(request({ title: "测试标题", mode: "generate" }))

    expect(mocks.isImageGenConfigured).not.toHaveBeenCalled()
    expect(mocks.runWithTools).not.toHaveBeenCalled()
  })
})
