import { listConfigs, createConfig } from "@/lib/llm/model-config"
import { isVisionConfigured } from "@/lib/llm/vision-client"

export const runtime = "nodejs"

interface ConfigRequest {
  name?: unknown
  provider?: unknown
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
  setActive?: unknown
}

function parseInput(body: ConfigRequest) {
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : undefined
  return {
    name: str(body.name),
    provider: str(body.provider),
    baseUrl: str(body.baseUrl),
    model: str(body.model),
    apiKey: str(body.apiKey),
    setActive: body.setActive === true,
  }
}

/** 列出全部生图模型配置（原视觉模型配置；密钥打码）与当前生效 id。 */
export async function GET() {
  try {
    const [configs, configured] = await Promise.all([
      listConfigs("vision"),
      isVisionConfigured(),
    ])
    return Response.json({
      configs,
      activeId: configs.find((c) => c.isActive)?.id ?? null,
      configured,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}

/** 新增配置。 */
export async function POST(request: Request) {
  let body: ConfigRequest
  try {
    body = (await request.json()) as ConfigRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "请求体必须是一个 JSON 对象" }, { status: 400 })
  }

  try {
    const input = parseInput(body)
    if (!input.model?.trim()) {
      return Response.json({ error: "模型名称不能为空" }, { status: 400 })
    }
    const config = await createConfig("vision", input, input.setActive)
    return Response.json({ config }, { status: 201 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}
