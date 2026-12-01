import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (_messages: unknown) => ({
    content: '提示词：「横版博客封面，蓝色调」',
  })),
}))

vi.mock("./client", () => ({
  createLLM: vi.fn(async () => ({ invoke: invokeMock })),
}))
vi.mock("./model-config", () => ({ getActiveConfig: vi.fn(async () => null) }))

import { buildCoverPrompt, generateCoverImage, type ImageGenConfig } from "./cover-gen"

const CFG: ImageGenConfig = {
  baseUrl: "https://api.example.com/v1/",
  model: "test-image",
  apiKey: "sk-test",
}

function jsonResponse(json: unknown, status = 200) {
  return new Response(JSON.stringify(json), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("buildCoverPrompt", () => {
  it("清理 markdown 围栏、引号与「提示词：」前缀", async () => {
    const prompt = await buildCoverPrompt("标题", "摘要", "正文")
    expect(prompt).toBe("横版博客封面，蓝色调")
  })

  it("合集场景使用合集标签与专属提示词", async () => {
    invokeMock.mockClear()
    await buildCoverPrompt("前端进阶", "从入门到实战", "", "collection")
    const messages = invokeMock.mock.calls[0][0] as Array<{ content: string }>
    expect(messages[0].content).toContain("系列合集信息")
    expect(messages[1].content).toContain("【合集名称】前端进阶")
    expect(messages[1].content).toContain("【合集简介】从入门到实战")
    expect(messages[1].content).not.toContain("正文节选")
  })
})

describe("generateCoverImage", () => {
  it("b64_json 形态直接返回 base64", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] })
    )
    const image = await generateCoverImage("封面提示词", CFG)
    expect(image).toEqual({ base64: "aGVsbG8=", mimeType: "image/png" })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.example.com/v1/images/generations")
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe("test-image")
    expect(body.prompt).toBe("封面提示词")
    expect(body.size).toBe("1280x720")
  })

  it("url 形态下载图片后转 base64", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: [{ url: "https://cdn.example.com/a.png" }] }))
      .mockResolvedValueOnce(
        new Response(Buffer.from("png-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        })
      )
    const image = await generateCoverImage("封面提示词", CFG)
    expect(image.mimeType).toBe("image/png")
    expect(image.base64).toBe(Buffer.from("png-bytes").toString("base64"))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe("https://cdn.example.com/a.png")
  })

  it("尺寸被拒时去掉 size 重试一次", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: "size parameter is not supported" } }, 400)
      )
      .mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] }))
    const image = await generateCoverImage("封面提示词", CFG)
    expect(image.base64).toBe("aGVsbG8=")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(retryBody.size).toBeUndefined()
    expect(retryBody.prompt).toBe("封面提示词")
  })

  it("生图接口报错时抛出可读错误", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { message: "Invalid API key" } }, 401)
    )
    await expect(generateCoverImage("封面提示词", CFG)).rejects.toThrow(
      /生图失败（401）：Invalid API key/
    )
  })

  it("通义系域名走 DashScope 同步文生图接口", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          output: {
            choices: [{ message: { content: [{ text: "ok" }, { image: "https://cdn.example.com/a.png" }] } }],
          },
        })
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from("png-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        })
      )
    const image = await generateCoverImage("封面提示词", {
      ...CFG,
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    })
    expect(image.base64).toBe(Buffer.from("png-bytes").toString("base64"))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    )
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe("test-image")
    expect(body.input.messages[0].content[0].text).toBe("封面提示词")
  })

  it("同步接口不可用时回退异步文生图并轮询任务", { timeout: 15000 }, async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { message: "model not supported" } }, 400))
      .mockResolvedValueOnce(jsonResponse({ output: { task_id: "t-1", task_status: "PENDING" } }))
      .mockResolvedValueOnce(
        jsonResponse({
          output: {
            task_id: "t-1",
            task_status: "SUCCEEDED",
            results: [{ url: "https://cdn.example.com/a.png" }],
          },
        })
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from("png-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        })
      )
    const image = await generateCoverImage("封面提示词", {
      ...CFG,
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    })
    expect(image.mimeType).toBe("image/png")
    expect(fetchMock).toHaveBeenCalledTimes(4)
    const [submitUrl, submitInit] = fetchMock.mock.calls[1]
    expect(submitUrl).toBe(
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis"
    )
    expect((submitInit as RequestInit).headers).toMatchObject({ "X-DashScope-Async": "enable" })
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://dashscope.aliyuncs.com/api/v1/tasks/t-1"
    )
  })
})
