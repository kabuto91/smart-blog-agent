import { updateConfig, deleteConfig } from "@/lib/llm/model-config"

export const runtime = "nodejs"

type RouteContext = { params: Promise<{ id: string }> }

interface PatchRequest {
  name?: unknown
  provider?: unknown
  baseUrl?: unknown
  model?: unknown
  apiKey?: unknown
}

function parseId(raw: string): number | null {
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

function parsePatch(body: PatchRequest) {
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : undefined
  return {
    name: str(body.name),
    provider: str(body.provider),
    baseUrl: str(body.baseUrl),
    model: str(body.model),
    apiKey: str(body.apiKey),
  }
}

/** 更新配置。apiKey 省略 / 空串 / 掩码表示保持原值。 */
export async function PUT(request: Request, { params }: RouteContext) {
  const id = parseId((await params).id)
  if (id === null) return Response.json({ error: "无效的配置 id" }, { status: 400 })

  let body: PatchRequest
  try {
    body = (await request.json()) as PatchRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }

  try {
    const config = await updateConfig("vision", id, parsePatch(body))
    return Response.json({ config })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    const status = msg.includes("不存在") ? 404 : 500
    return Response.json({ error: msg }, { status })
  }
}

/** 删除配置；若删的是生效项，自动把剩余第一条设为生效。 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const id = parseId((await params).id)
  if (id === null) return Response.json({ error: "无效的配置 id" }, { status: 400 })

  try {
    await deleteConfig("vision", id)
    return Response.json({ success: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}
