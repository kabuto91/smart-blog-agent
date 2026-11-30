import { generateCoverImage, resolveImageGenConfig } from "@/lib/llm/cover-gen"

export const runtime = "nodejs"

interface TestRequest {
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

/**
 * 测试连接（生图握手）。
 * - 无 body / 空 body：测当前生效配置（保持旧行为）。
 * - 传 { baseUrl, model, apiKey }：用临时参数测试，不落库，用于验证未保存的表单。
 *   走 /images/generations 最小生成验证凭证与生图能力，会真实产生一次生图费用。
 */
export async function POST(request: Request) {
  try {
    let body: TestRequest = {}
    try {
      body = (await request.json()) as TestRequest
    } catch {
      // 允许空 body（旧调用方式）
    }

    const fallback = await resolveImageGenConfig()
    await generateCoverImage("一只极简线条风格的对勾测试图标，纯色背景，无文字", {
      baseUrl: str(body.baseUrl)?.trim() || fallback.baseUrl,
      model: str(body.model)?.trim() || fallback.model,
      apiKey: str(body.apiKey)?.trim() || fallback.apiKey,
    })

    return Response.json({
      success: true,
      message: "生图模型连接正常（已成功生成测试图）",
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ success: false, message: msg }, { status: 500 })
  }
}
