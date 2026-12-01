import { PRESET_THEMES } from "@smart-blog/core/lib/theme/presets/index"
import { getThemeById } from "@smart-blog/core/lib/theme/theme"
import { getInstalledPresets } from "@smart-blog/core/lib/site-config"
import { installPreset } from "@/lib/theme/preset-installer"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 预设主题清单：只返回元数据 + 安装状态，不下发 HTML。 */
export async function GET() {
  try {
    const installed = await getInstalledPresets()
    // 交叉校验：映射中的 themeId 若已被删除，视为未安装
    const entries = await Promise.all(
      PRESET_THEMES.map(async (p) => {
        const themeId = installed[p.id]
        const alive = themeId ? await getThemeById(themeId) : null
        return {
          ...p,
          installed: !!alive,
          installedThemeId: alive ? themeId : undefined,
        }
      })
    )
    return Response.json(entries)
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}

/**
 * 手动重装/初始化单个内置预设。
 * 正常情况下主题库列表会自动调用 ensurePresetThemes()，无需前端单独安装。
 * 此接口幂等：已安装时直接返回既有主题（200），否则安装（201）。
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { id?: unknown }
    if (typeof body.id !== "string" || !body.id) {
      return Response.json({ error: "缺少预设主题 id" }, { status: 400 })
    }
    const result = await installPreset(body.id)
    if (!result.ok) {
      return Response.json(
        {
          error: result.error,
          ...(result.blockers ? { blockers: result.blockers } : {}),
        },
        { status: result.status ?? 500 }
      )
    }
    return Response.json(result.theme, { status: result.created ? 201 : 200 })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}
