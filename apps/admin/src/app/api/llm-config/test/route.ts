import { ChatOpenAI } from "@langchain/openai"
import { HumanMessage } from "@langchain/core/messages"
import { getActiveConfig } from "@/lib/llm/model-config"

export const runtime = "nodejs"

interface TestRequest {
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

/**
 * 测试连接。
 * - 无 body / 空 body：测当前生效配置（保持旧行为）。
 * - 传 { baseUrl, model, apiKey }：用临时参数测试，不落库，用于验证未保存的表单。
 *   apiKey 为空时回退生效配置的密钥，方便只改模型名时直接测试。
 */
export async function POST(request: Request) {
  try {
    let body: TestRequest = {}
    try {
      body = (await request.json()) as TestRequest
    } catch {
      // 允许空 body（旧调用方式）
    }

    const active = await getActiveConfig("llm")
    const baseURL = str(body.baseUrl)?.trim() || active?.baseUrl ||
      process.env.LLM_BASE_URL || process.env.QWEN_BASE_URL ||
      "https://dashscope.aliyuncs.com/compatible-mode/v1"
    const modelName = str(body.model)?.trim() || active?.model ||
      process.env.LLM_MODEL || process.env.QWEN_MODEL || "qwen-plus"
    const apiKey = str(body.apiKey)?.trim() || active?.apiKey ||
      process.env.LLM_API_KEY || process.env.QWEN_API_KEY

    const llm = new ChatOpenAI({
      modelName,
      configuration: { baseURL },
      apiKey,
      temperature: 0.7,
      maxRetries: 1,
      timeout: 30_000,
      maxTokens: 16,
    })
    const response = await llm.invoke([new HumanMessage("hi")])

    return Response.json({
      success: true,
      message: "大模型连接正常",
      response: response.content,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ success: false, message: msg }, { status: 500 })
  }
}
