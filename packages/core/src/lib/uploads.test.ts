import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
}))

vi.mock("./db/client", () => ({
  prisma: { upload: { findFirst: mocks.findFirst, create: mocks.create } },
}))

import { computeUploadHash, saveUpload } from "./uploads"

const BASE64_ABC = "YWJj" // "abc"
const SHA256_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

beforeEach(() => {
  mocks.findFirst.mockReset()
  mocks.create.mockReset()
})

describe("computeUploadHash", () => {
  it("对解码后的原始字节取 SHA-256", () => {
    expect(computeUploadHash(BASE64_ABC)).toBe(SHA256_ABC)
  })
})

describe("saveUpload", () => {
  it("相同内容不同文件名复用已有记录", async () => {
    const existing = { id: "up-1", filename: "first.png" }
    mocks.findFirst.mockResolvedValue(existing)

    const result = await saveUpload("second.png", "image/png", BASE64_ABC)

    expect(mocks.findFirst).toHaveBeenCalledWith({ where: { contentHash: SHA256_ABC } })
    expect(mocks.create).not.toHaveBeenCalled()
    expect(result).toBe(existing)
  })

  it("不同内容即使同名也创建新记录", async () => {
    mocks.findFirst.mockResolvedValue(null)
    mocks.create.mockImplementation(async ({ data }) => ({ id: "up-2", ...data }))

    const result = await saveUpload("image.png", "image/png", BASE64_ABC)

    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      filename: "image.png",
      data: BASE64_ABC,
      size: 3,
      contentHash: SHA256_ABC,
    })
    expect(result.id).toBe("up-2")
  })
})
