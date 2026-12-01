import { saveTheme, type ThemeData, type ThemePageInput } from "@smart-blog/core/lib/theme/theme"
import { ensureLayoutContract } from "@smart-blog/core/lib/theme/theme-splitter"
import { checkThemeIntegrity } from "./theme-selfcheck"

/**
 * 创建主题的唯一入库入口：AI 生成保存与预设主题安装共用。
 *
 * 契约（见 docs/preset-themes-plan.md §1.2）：
 * - 布局统一经 ensureLayoutContract 补全导航留白/安全兜底；
 * - 三页 HTML 必须非空（否则前台整页空白）；
 * - 合并产物必须过 checkThemeIntegrity 闸门，blocker 拒绝保存；
 * - 所有调用方传入的 layoutHtml/pages 原样落库，不做格式转换。
 */
export interface CreateThemePayload {
  name: string
  layoutHtml: string
  pages?: ThemePageInput[]
  contentConfig?: string
}

export type CreateThemeResult =
  | { ok: true; theme: ThemeData }
  | {
      ok: false
      status: 400 | 422
      error: string
      blockers?: { scope: string; message: string }[]
    }

export async function createThemeFromPayload(
  payload: CreateThemePayload
): Promise<CreateThemeResult> {
  if (!payload.name || !payload.layoutHtml) {
    return { ok: false, status: 400, error: "name 和 layoutHtml 是必填项" }
  }

  const layoutHtml = ensureLayoutContract(payload.layoutHtml)

  // 空页守卫：checkThemeIntegrity 只检查传进来的非空页面，空页会被静默跳过
  for (const type of ["home", "list", "detail"]) {
    const html = payload.pages?.find((p) => p.type === type)?.html
    if (!html?.trim()) {
      return {
        ok: false,
        status: 422,
        error: `${type} 页面内容为空，已拒绝保存`,
      }
    }
  }

  const pages: Record<string, string> = {}
  for (const p of payload.pages ?? []) {
    if (p.html) pages[p.type] = p.html
  }
  const report = checkThemeIntegrity(layoutHtml, pages)
  if (!report.ok) {
    return {
      ok: false,
      status: 422,
      error: "主题未通过渲染后自检，已拒绝保存",
      blockers: report.blockers.map((b) => ({
        scope: b.scope,
        message: b.message,
      })),
    }
  }

  const theme = await saveTheme(
    payload.name,
    layoutHtml,
    payload.pages ?? [],
    payload.contentConfig
  )
  return { ok: true, theme }
}
