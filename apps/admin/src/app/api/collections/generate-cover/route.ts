import { saveUpload } from "@smart-blog/core/lib/uploads"
import { buildCoverPrompt, generateCoverImage } from "@/lib/llm/cover-gen"
import { isImageGenConfigured } from "@/lib/llm/image-client"

export const runtime = "nodejs"

interface GenerateCollectionCoverRequest {
  name?: string
  description?: string | null
}

/**
 * AI 生成合集封面：复用文章封面的提示词提炼 + cover 槽位生图链路，
 * 用合集名称与简介生成提示词，出图落 uploads 后返回站内地址。
 */
export async function POST(request: Request) {
  let body: GenerateCollectionCoverRequest
  try {
    body = (await request.json()) as GenerateCollectionCoverRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }

  const name = (body.name ?? "").trim()
  const description = (body.description ?? "").trim()
  if (!name) {
    return Response.json({ error: "合集名称为空，无法生成封面" }, { status: 400 })
  }
  if (!(await isImageGenConfigured())) {
    return Response.json(
      { error: "未配置生图模型，请先在「个人管理 → 生图模型配置」中配置" },
      { status: 400 }
    )
  }

  try {
    const prompt = await buildCoverPrompt(name, description, "", "collection")
    const image = await generateCoverImage(prompt)
    const upload = await saveUpload(
      `ai-collection-cover-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${image.mimeType === "image/jpeg" ? "jpg" : "png"}`,
      image.mimeType,
      image.base64
    )
    return Response.json({ url: `/api/uploads/${upload.id}`, prompt }, { status: 201 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "生成封面失败"
    return Response.json({ error: msg }, { status: 502 })
  }
}
