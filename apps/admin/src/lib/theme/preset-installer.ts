import { PRESET_THEMES } from "@smart-blog/core/lib/theme/presets/index"
import { loadPresetTheme } from "@smart-blog/core/lib/theme/presets/load"
import { extractContentConfig } from "@smart-blog/core/lib/theme/content-extractor"
import {
  getInstalledPresets,
  getSiteConfig,
  saveInstalledPreset,
} from "@smart-blog/core/lib/site-config"
import { getThemeById, type ThemeData } from "@smart-blog/core/lib/theme/theme"
import { createThemeFromPayload } from "./create-theme"

export interface InstallPresetResult {
  ok: boolean
  theme?: ThemeData
  /** false 表示幂等返回既有主题，未新建行 */
  created?: boolean
  status?: 400 | 404 | 422 | 500
  error?: string
  blockers?: { scope: string; message: string }[]
}

/**
 * 安装单个预设主题。
 * - 幂等：`installedPresets` 记录的 themeId 仍在库中时直接返回，不重复建行；
 * - HTML 原样读取 → extractContentConfig 推导配置（与生成管线同源）→
 *   createThemeFromPayload（与 AI 保存同一入库/闸门）→ 记录映射。
 */
export async function installPreset(id: string): Promise<InstallPresetResult> {
  const installed = await getInstalledPresets()
  const existingId = installed[id]
  if (existingId) {
    const existing = await getThemeById(existingId)
    if (existing) return { ok: true, theme: existing, created: false }
  }

  const preset = await loadPresetTheme(id)
  if (!preset) {
    return { ok: false, status: 404, error: `未找到预设主题：${id}` }
  }

  // 传当前站点配置：全局字段初值跟随用户设置，与生成管线口径一致
  const siteConfig = await getSiteConfig()
  const extractedLayout = extractContentConfig(preset.layoutHtml, siteConfig, {
    fragment: true,
  })
  const pageInputs = preset.pages.map((p, i) => {
    const extracted = extractContentConfig(p.html, siteConfig, { fragment: true })
    return {
      type: p.type,
      name: p.name,
      html: extracted.htmlTemplate,
      contentConfig: JSON.stringify(extracted.contentConfig),
      sortOrder: i,
    }
  })

  const result = await createThemeFromPayload({
    name: preset.meta.name,
    layoutHtml: extractedLayout.htmlTemplate,
    pages: pageInputs,
    contentConfig: JSON.stringify(extractedLayout.contentConfig),
  })
  if (!result.ok) return result

  await saveInstalledPreset(id, result.theme.id)
  return { ok: true, theme: result.theme, created: true }
}

/**
 * 确保三个内置预设主题在主题库中存在。
 * 主题库列表加载时调用：用户无需手动安装，预设与其他主题一起展示。
 * 单个预设失败不阻断整个列表（记录日志后继续）。
 */
async function doEnsurePresetThemes(): Promise<void> {
  for (const meta of PRESET_THEMES) {
    try {
      await installPreset(meta.id)
    } catch (error) {
      console.error(`[preset-installer] 内置主题 ${meta.id} 初始化失败：`, error)
    }
  }
}

let ensuring: Promise<void> | null = null

/** 进程内合并并发调用，避免同时打开多个后台标签页重复安装。 */
export function ensurePresetThemes(): Promise<void> {
  if (!ensuring) {
    ensuring = doEnsurePresetThemes().finally(() => {
      ensuring = null
    })
  }
  return ensuring
}

/** 内置主题对应的 themeId 集合（安装映射的值）。 */
export async function getBuiltinThemeIds(): Promise<Set<string>> {
  const installed = await getInstalledPresets()
  return new Set(Object.values(installed))
}

/** 判断主题是否为不可删除的内置主题。 */
export async function isBuiltinTheme(id: string): Promise<boolean> {
  return (await getBuiltinThemeIds()).has(id)
}
