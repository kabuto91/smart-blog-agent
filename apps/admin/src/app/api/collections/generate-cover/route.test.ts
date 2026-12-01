import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/llm/image-client", () => ({ isImageGenConfigured: vi.fn(async () => true) }))
vi.mock("@/lib/llm/cover-gen", () => ({
  buildCoverPrompt: vi.fn(async () => "横版合集封面，蓝色调，无文字"),
  generateCoverImage: vi.fn(async () => ({ base64: "aGVsbG8=", mimeType: "image/png" })),
}))
vi.mock("@smart-blog/core/lib/uploads", () => ({
  saveUpload: vi.fn(async () => ({ id: "up-1" })),
}))

import { isImageGenConfigured } from "@/lib/llm/image-client"
import { buildCoverPrompt, generateCoverImage } from "@/lib/llm/cover-gen"
import { saveUpload } from "@smart-blog/core/lib/uploads"
import { POST } from "./route"

function request(body: unknown) {
  return new Request("http://localhost/api/collections/generate-cover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.mocked(isImageGenConfigured).mockResolvedValue(true)
  vi.mocked(buildCoverPrompt).mockResolvedValue("横版合集封面，蓝色调，无文字")
  vi.mocked(generateCoverImage).mockResolvedValue({
    base64: "aGVsbG8=",
    mimeType: "image/png",
  })
  vi.mocked(saveUpload).mockResolvedValue({ id: "up-1" } as never)
})

describe("POST /api/collections/generate-cover", () => {
  it("未配置生图模型时返回 400", async () => {
    vi.mocked(isImageGenConfigured).mockResolvedValue(false)
    const res = await POST(request({ name: "合集" }))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain("未配置生图模型")
    expect(generateCoverImage).not.toHaveBeenCalled()
  })

  it("合集名称为空时返回 400", async () => {
    const res = await POST(request({ name: "  ", description: "简介" }))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain("无法生成封面")
    expect(buildCoverPrompt).not.toHaveBeenCalled()
  })

  it("生成成功返回 uploads 地址与提示词，按合集场景提炼提示词", async () => {
    const res = await POST(
      request({ name: "  前端进阶  ", description: "  从入门到实战  " })
    )
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.url).toBe("/api/uploads/up-1")
    expect(data.prompt).toBe("横版合集封面，蓝色调，无文字")
    expect(buildCoverPrompt).toHaveBeenCalledWith(
      "前端进阶",
      "从入门到实战",
      "",
      "collection"
    )
    expect(saveUpload).toHaveBeenCalledWith(
      expect.stringMatching(/^ai-collection-cover-.*\.png$/),
      "image/png",
      "aGVsbG8="
    )
  })

  it("生图失败时透传错误并返回 502", async () => {
    vi.mocked(generateCoverImage).mockRejectedValue(new Error("生图失败（401）"))
    const res = await POST(request({ name: "合集" }))
    expect(res.status).toBe(502)
    const data = await res.json()
    expect(data.error).toContain("生图失败")
  })
})
