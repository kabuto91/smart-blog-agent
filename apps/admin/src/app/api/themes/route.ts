import { getThemes, type ThemePageInput } from "@smart-blog/core/lib/theme/theme"
import { createThemeFromPayload } from "@/lib/theme/create-theme"
import {
  ensurePresetThemes,
  getBuiltinThemeIds,
} from "@/lib/theme/preset-installer"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    // 内置预设主题随主题库首次加载自动就位，与其他主题走同一列表/渲染路径
    await ensurePresetThemes()
    const [themes, builtinIds] = await Promise.all([
      getThemes(),
      getBuiltinThemeIds(),
    ])
    return Response.json(
      themes.map((theme) => ({ ...theme, isBuiltin: builtinIds.has(theme.id) }))
    )
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}

interface CreateRequest {
  name: string
  layoutHtml: string
  pages?: ThemePageInput[]
  contentConfig?: string
}

export async function POST(request: Request) {
  try {
    const body: CreateRequest = await request.json()
    const result = await createThemeFromPayload(body)
    if (!result.ok) {
      return Response.json(
        {
          error: result.error,
          ...(result.blockers ? { blockers: result.blockers } : {}),
        },
        { status: result.status }
      )
    }
    return Response.json(result.theme, { status: 201 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}
