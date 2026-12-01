import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  saveUpload: vi.fn(),
  isImageGenConfigured: vi.fn(),
  analyzeImageColors: vi.fn(),
}))

vi.mock("@/lib/llm/image-gen", () => ({
  generateImage: mocks.generateImage,
  SLOT_SPECS: {
    hero: { width: 1536, height: 1024 },
    illustration: { width: 1024, height: 1024 },
    texture: { width: 1024, height: 1024 },
    article: { width: 1280, height: 720 },
  },
}))
vi.mock("@/lib/llm/image-client", () => ({
  isImageGenConfigured: mocks.isImageGenConfigured,
}))
vi.mock("@smart-blog/core/lib/uploads", () => ({ saveUpload: mocks.saveUpload }))
vi.mock("@/lib/image-colors", () => ({ analyzeImageColors: mocks.analyzeImageColors }))

import { createGenerateImageTool } from "./image-gen"

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isImageGenConfigured.mockResolvedValue(true)
  mocks.generateImage.mockResolvedValue({
    base64: Buffer.from("png-bytes").toString("base64"),
    mimeType: "image/png",
  })
  mocks.saveUpload.mockResolvedValue({ id: "up-9" })
  mocks.analyzeImageColors.mockReturnValue({
    dominantColors: ["#336699"],
    brightness: 0.42,
  })
})

describe("generate_image 工具", () => {
  it("出图落 uploads 并把站内 URL 与颜色信息回传给模型", async () => {
    const t = createGenerateImageTool()
    const out = String(await t.invoke({ prompt: "极简蓝色横幅", slot: "hero" }))

    expect(mocks.generateImage).toHaveBeenCalledWith({
      prompt: "极简蓝色横幅",
      slot: "hero",
    })
    expect(mocks.saveUpload).toHaveBeenCalledWith(
      expect.stringMatching(/^ai-gen-hero-.*\.png$/),
      "image/png",
      expect.any(String)
    )
    expect(out).toContain("/api/uploads/up-9")
    expect(out).toContain('"width":1536')
    expect(out).toContain('"brightness":0.42')
  })

  it("预算用尽后拒绝继续出图", async () => {
    const t = createGenerateImageTool({ maxImages: 1 })
    await t.invoke({ prompt: "第一张", slot: "hero" })
    const out = String(await t.invoke({ prompt: "第二张", slot: "hero" }))
    expect(out).toContain("额度已用完")
    expect(mocks.generateImage).toHaveBeenCalledTimes(1)
  })

  it("未配置生图模型时返回文本提示且不调用生成", async () => {
    mocks.isImageGenConfigured.mockResolvedValue(false)
    const t = createGenerateImageTool()
    const out = String(await t.invoke({ prompt: "配图", slot: "article" }))
    expect(out).toContain("未配置")
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it("生图失败时返回可恢复文本而不是抛错", async () => {
    mocks.generateImage.mockRejectedValue(new Error("生图失败（401）：Invalid API key"))
    const t = createGenerateImageTool()
    const out = String(await t.invoke({ prompt: "配图", slot: "article" }))
    expect(out).toContain("生图失败（401）")
    expect(out).toContain("不要反复重试")
  })

  it("提示词为空时不发起生图", async () => {
    const t = createGenerateImageTool()
    const out = String(await t.invoke({ prompt: "   ", slot: "article" }))
    expect(out).toContain("提示词为空")
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it("调用时触发 onCall 回调供 SSE 下发进度", async () => {
    const onCall = vi.fn()
    const t = createGenerateImageTool({ onCall })
    await t.invoke({ prompt: "配图", slot: "texture" })
    expect(onCall).toHaveBeenCalledWith("generate_image", {
      prompt: "配图",
      slot: "texture",
    })
  })
})
