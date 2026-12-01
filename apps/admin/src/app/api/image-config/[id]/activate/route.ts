import { activateConfig } from "@/lib/llm/model-config"

export const runtime = "nodejs"

type RouteContext = { params: Promise<{ id: string }> }

/** 将指定生图配置设为当前生效项（事务内先清空其它项的生效标记）。 */
export async function POST(_request: Request, { params }: RouteContext) {
  const id = Number((await params).id)
  if (!Number.isInteger(id) || id <= 0) {
    return Response.json({ error: "无效的配置 id" }, { status: 400 })
  }

  try {
    const config = await activateConfig("image", id)
    return Response.json({ config })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    const status = msg.includes("不存在") ? 404 : 500
    return Response.json({ error: msg }, { status })
  }
}
