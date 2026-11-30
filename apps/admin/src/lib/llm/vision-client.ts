import { ChatOpenAI } from "@langchain/openai"
import { getActiveConfig, invalidateCache, hasActiveApiKey } from "./model-config"

export function invalidateVisionConfigCache() {
  invalidateCache("vision")
}

/** 是否已配置生图模型（原视觉模型配置；数据库生效项或环境变量兜底）。 */
export async function isVisionConfigured(): Promise<boolean> {
  const [dbHasKey, envKey] = await Promise.all([
    hasActiveApiKey("vision"),
    Promise.resolve(process.env.LLM_API_KEY || process.env.QWEN_API_KEY),
  ])
  return Boolean(dbHasKey || envKey)
}

/** 构造视觉理解用的多模态对话模型（主题生成的参考图分析）；同一份配置即「生图模型配置」。 */
export async function createVisionLLM(streaming = false) {
  const dbConfig = await getActiveConfig("vision")

  const modelName =
    dbConfig?.model || process.env.VISION_MODEL || "qwen-vl-max"
  const baseURL =
    dbConfig?.baseUrl ||
    process.env.VISION_BASE_URL ||
    "https://dashscope.aliyuncs.com/compatible-mode/v1"
  const apiKey =
    dbConfig?.apiKey || process.env.LLM_API_KEY || process.env.QWEN_API_KEY

  return new ChatOpenAI({
    modelName,
    configuration: { baseURL },
    apiKey,
    temperature: 0.7,
    streaming,
  })
}
