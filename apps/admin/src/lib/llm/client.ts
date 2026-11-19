import { ChatOpenAI } from "@langchain/openai"
import { prisma } from "@smart-blog/core/lib/db/client"
import { decrypt } from "@smart-blog/core/lib/crypto"

let cachedConfig: { baseUrl: string; model: string; apiKey: string } | null = null

async function getLLMConfig() {
  if (cachedConfig) {
    return cachedConfig
  }

  try {
    const config = await prisma.lLMConfig.findUnique({ where: { id: 1 } })
    if (config) {
      cachedConfig = {
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey ? decrypt(config.apiKey) : "",
      }
      return cachedConfig
    }
  } catch {
    // table may not exist yet
  }

  return null
}

export function invalidateLLMConfigCache() {
  cachedConfig = null
}

export async function createLLM(streaming = false) {
  const dbConfig = await getLLMConfig()

  const modelName = dbConfig?.model || process.env.QWEN_MODEL || "qwen-plus"
  const baseURL = dbConfig?.baseUrl || process.env.QWEN_BASE_URL || "https://dashscope.aliyuncs.com/compatible-mode/v1"
  const apiKey = dbConfig?.apiKey || process.env.QWEN_API_KEY

  return new ChatOpenAI({
    modelName,
    configuration: { baseURL },
    apiKey,
    temperature: 0.7,
    streaming,
    // 生成节点本身可能跑数分钟，SDK 层重试叠加上图节点的 retryPolicy 会把
    // 一次超时放大成 3 倍尾延迟；这里把 SDK 重试收到 1 次、并给显式超时。
    maxRetries: 1,
    timeout: 300_000,
  })
}
