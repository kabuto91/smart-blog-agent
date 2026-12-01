import { beforeEach, describe, expect, it, vi } from "vitest"

const { resolveImageConfigMock } = vi.hoisted(() => ({
  resolveImageConfigMock: vi.fn(),
}))

vi.mock("./image-client", () => ({
  resolveImageConfig: resolveImageConfigMock,
}))

import { generateImage, resolveImageGenConfig, SLOT_SPECS } from "./image-gen"

const CFG = {
  baseUrl: "https://api.example.com/v1/",
  model: "test-image",
  apiKey: "sk-test",
}

const fetchMock = vi.fn()

function jsonResponse(json: unknown, status = 200) {
  return new Response(JSON.stringify(json), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  resolveImageConfigMock.mockReset()
  resolveImageConfigMock.mockResolvedValue(CFG)
})

describe("image-gen 通用生图服务", () => {
  it("未显式传配置时从 image_config 解析（不借环境变量）", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] }))
    await generateImage({ prompt: "测试", slot: "article" })
    expect(resolveImageConfigMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.example.com/v1/images/generations")
    expect(JSON.parse(String((init as RequestInit).body)).size).toBe("1280x720")
  })

  it("不同槽位使用不同画幅", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] }))
    await generateImage({ prompt: "横幅", slot: "hero", config: CFG })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.size).toBe(SLOT_SPECS.hero.openaiSize)
    expect(body.size).toBe("1536x1024")
  })

  it("默认槽位保持封面 1280x720", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] }))
    await generateImage({ prompt: "封面", config: CFG })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.size).toBe("1280x720")
  })

  it("resolveImageGenConfig 委托给严格门控的配置解析", async () => {
    await expect(resolveImageGenConfig()).resolves.toEqual(CFG)
    expect(resolveImageConfigMock).toHaveBeenCalledTimes(1)
  })

  it("硅基流动走 image_size / batch_size，不使用 OpenAI 的 size / n", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: "aGVsbG8=" }] }))
    await generateImage({
      prompt: "横幅",
      slot: "cover",
      config: {
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "Qwen/Qwen-Image",
        apiKey: "sk-test",
      },
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.siliconflow.cn/v1/images/generations")
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body).toEqual({
      model: "Qwen/Qwen-Image",
      prompt: "横幅",
      image_size: "1664x928",
      batch_size: 1,
    })
    expect(body.size).toBeUndefined()
    expect(body.n).toBeUndefined()
  })

  it("硅基流动 square 槽位使用官方推荐尺寸 1328x1328", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ url: "https://img.example/x.png" }] }))
    fetchMock.mockResolvedValueOnce(
      new Response(Buffer.from("png"), { headers: { "Content-Type": "image/png" } })
    )
    await generateImage({
      prompt: "插图",
      slot: "illustration",
      config: {
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "Qwen/Qwen-Image",
        apiKey: "sk-test",
      },
    })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image_size).toBe("1328x1328")
    expect(fetchMock.mock.calls[1][0]).toBe("https://img.example/x.png")
  })

  it("硅基流动错误响应透出 message", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 20015, message: "Missing required key: image", data: null }, 400)
    )
    await expect(
      generateImage({
        prompt: "测试",
        config: {
          baseUrl: "https://api.siliconflow.cn/v1",
          model: "Qwen/Qwen-Image",
          apiKey: "sk-test",
        },
      })
    ).rejects.toThrow("Missing required key: image")
  })
})
