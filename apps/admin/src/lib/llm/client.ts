import { ChatOpenAI } from "@langchain/openai"
import { getActiveConfig, invalidateCache } from "./model-config"

/** 保留旧导出名，兼容 llm-config 路由的缓存失效调用。 */
export function invalidateLLMConfigCache() {
  invalidateCache("llm")
}

export async function createLLM(streaming = false) {
  const dbConfig = await getActiveConfig("llm")

  // 数据库生效配置优先；缺省回退环境变量（LLM_* 新名 / QWEN_* 旧名兼容）。
  const modelName =
    dbConfig?.model || process.env.LLM_MODEL || process.env.QWEN_MODEL || "qwen-plus"
  const baseURL =
    dbConfig?.baseUrl ||
    process.env.LLM_BASE_URL ||
    process.env.QWEN_BASE_URL ||
    "https://dashscope.aliyuncs.com/compatible-mode/v1"
  const apiKey =
    dbConfig?.apiKey || process.env.LLM_API_KEY || process.env.QWEN_API_KEY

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
