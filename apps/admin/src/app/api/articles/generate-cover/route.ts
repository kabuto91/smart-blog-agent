import { saveUpload } from "@smart-blog/core/lib/uploads"
import { buildCoverPrompt, generateCoverImage } from "@/lib/llm/cover-gen"
import { isImageGenConfigured } from "@/lib/llm/image-client"

export const runtime = "nodejs"

interface GenerateCoverRequest {
  title?: string
  excerpt?: string
  content?: string
}

/**
 * AI 生成文章封面。
 * 用大模型读文章内容提炼生图提示词，再用生图模型出图并落 uploads，
 * 返回稳定的 /api/uploads/{id} 地址供封面字段使用。
 */
export async function POST(request: Request) {
  let body: GenerateCoverRequest
  try {
    body = (await request.json()) as GenerateCoverRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }

  const title = (body.title ?? "").trim()
  const excerpt = (body.excerpt ?? "").trim()
  const content = (body.content ?? "").trim()
  if (!title && !content) {
    return Response.json({ error: "文章内容为空，无法生成封面" }, { status: 400 })
  }
  if (!(await isImageGenConfigured())) {
    return Response.json(
      { error: "未配置生图模型，请先在「个人管理 → 生图模型配置」中配置" },
      { status: 400 }
    )
  }

  try {
    const prompt = await buildCoverPrompt(title, excerpt, content)
    const image = await generateCoverImage(prompt)
    const upload = await saveUpload(
      `ai-cover-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${image.mimeType === "image/jpeg" ? "jpg" : "png"}`,
      image.mimeType,
      image.base64
    )
    return Response.json({ url: `/api/uploads/${upload.id}`, prompt }, { status: 201 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "生成封面失败"
    return Response.json({ error: msg }, { status: 502 })
  }
}
