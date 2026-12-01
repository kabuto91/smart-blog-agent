import { generateCoverImage } from "@/lib/llm/cover-gen"
import { resolveImageConfig } from "@/lib/llm/image-client"

export const runtime = "nodejs"

interface TestRequest {
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

/**
 * 测试生图连接（会产生一次真实生图费用）。
 * - 空 body：测当前生效的 image_config。
 * - { baseUrl, model, apiKey }：临时参数，不落库，用于验证未保存的表单。
 */
export async function POST(request: Request) {
  try {
    let body: TestRequest = {}
    try {
      body = (await request.json()) as TestRequest
    } catch {
      // 允许空 body（测试已保存的生效配置）
    }

    const fallback = await resolveImageConfig()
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
