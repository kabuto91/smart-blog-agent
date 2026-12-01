import { beforeEach, describe, expect, it, vi } from "vitest"

const { hasActiveApiKeyMock, getActiveConfigMock, invalidateCacheMock } = vi.hoisted(() => ({
  hasActiveApiKeyMock: vi.fn(),
  getActiveConfigMock: vi.fn(),
  invalidateCacheMock: vi.fn(),
}))

vi.mock("./model-config", () => ({
  hasActiveApiKey: hasActiveApiKeyMock,
  getActiveConfig: getActiveConfigMock,
  invalidateCache: invalidateCacheMock,
}))

import {
  invalidateImageConfigCache,
  isImageGenConfigured,
  resolveImageConfig,
} from "./image-client"

describe("image-client 严格门控", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.LLM_API_KEY = "env-llm-key"
    process.env.QWEN_API_KEY = "env-qwen-key"
  })

  it("未配置生图模型时返回 false，即使存在文本模型密钥", async () => {
    hasActiveApiKeyMock.mockResolvedValue(false)
    await expect(isImageGenConfigured()).resolves.toBe(false)
    expect(hasActiveApiKeyMock).toHaveBeenCalledWith("image")
  })

  it("image_config 生效且有密钥时返回 true", async () => {
    hasActiveApiKeyMock.mockResolvedValue(true)
    await expect(isImageGenConfigured()).resolves.toBe(true)
  })

  it("连接参数不借用环境变量密钥", async () => {
    getActiveConfigMock.mockResolvedValue(null)
    const config = await resolveImageConfig()
    expect(config.apiKey).toBe("")
    expect(config.baseUrl).toContain("dashscope")
    expect(config.model).toBe("qwen-image")
  })

  it("缓存失效只作用于 image 类别", () => {
    invalidateImageConfigCache()
    expect(invalidateCacheMock).toHaveBeenCalledWith("image")
  })
})
