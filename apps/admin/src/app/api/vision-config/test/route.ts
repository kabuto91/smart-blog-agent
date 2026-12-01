import { HumanMessage } from "@langchain/core/messages"
import { createVisionLLM } from "@/lib/llm/vision-client"

export const runtime = "nodejs"

interface TestRequest {
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

/**
 * 测试视觉模型连接（chat/completions 握手，不产生生图费用）。
 * - 空 body：测当前生效的 vision_config。
 * - 传 { baseUrl, model, apiKey }：临时参数，不落库，用于验证未保存的表单。
 *   该测试验证接口连通与模型可用，不上传真实图片。
 */
export async function POST(request: Request) {
  try {
    let body: TestRequest = {}
    try {
      body = (await request.json()) as TestRequest
    } catch {
      // 允许空 body（测试已保存的生效配置）
    }

    const override = {
      baseUrl: str(body.baseUrl)?.trim() || "",
      model: str(body.model)?.trim() || "",
      apiKey: str(body.apiKey)?.trim() || "",
    }
    const llm = await createVisionLLM(false, override)
    const response = await llm.invoke([new HumanMessage("请只回复 OK")])
    const content =
      typeof response.content === "string"
        ? response.content
        : JSON.stringify(response.content)
    if (!content.trim()) throw new Error("视觉模型返回为空")

    return Response.json({
      success: true,
      message: "视觉模型连接正常",
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ success: false, message: msg }, { status: 500 })
  }
}
