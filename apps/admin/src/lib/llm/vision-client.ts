import { ChatOpenAI } from "@langchain/openai"
import {
  getActiveConfig,
  invalidateCache,
  hasActiveApiKey,
  type ActiveModelConfig,
} from "./model-config"

export function invalidateVisionConfigCache() {
  invalidateCache("vision")
}

/** 是否已配置参考图视觉模型（数据库生效项或环境变量兜底）。 */
export async function isVisionConfigured(): Promise<boolean> {
  const [dbHasKey, envKey] = await Promise.all([
    hasActiveApiKey("vision"),
    Promise.resolve(process.env.LLM_API_KEY || process.env.QWEN_API_KEY),
  ])
  return Boolean(dbHasKey || envKey)
}

/**
 * 构造视觉理解用的多模态对话模型（主题生成的参考图分析）。
 * override 用于「测试连接」验证未保存的表单参数，不落库、不影响生效配置。
 */
export async function createVisionLLM(
  streaming = false,
  override?: Partial<ActiveModelConfig>
) {
  const dbConfig = await getActiveConfig("vision")

  const modelName =
    override?.model || dbConfig?.model || process.env.VISION_MODEL || "qwen-vl-max"
  const baseURL =
    override?.baseUrl ||
    dbConfig?.baseUrl ||
    process.env.VISION_BASE_URL ||
    "https://dashscope.aliyuncs.com/compatible-mode/v1"
  const apiKey =
    override?.apiKey ||
    dbConfig?.apiKey ||
    process.env.LLM_API_KEY ||
    process.env.QWEN_API_KEY

  return new ChatOpenAI({
    modelName,
    configuration: { baseURL },
    apiKey,
    temperature: 0.7,
    streaming,
  })
}
