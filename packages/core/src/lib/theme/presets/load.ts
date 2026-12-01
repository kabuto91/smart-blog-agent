/**
 * 从源码目录读取预设主题的 HTML 文件（服务端专用）。
 *
 * 设计契约（见 docs/preset-themes-plan.md §1）：
 * - 读出的字符串就是 Theme.layoutHtml / ThemePage.html 的原样内容，无包装、无转换；
 * - contentConfig 不落盘，由安装侧用 extractContentConfig 从 HTML 推导，与生成管线同源。
 *
 * 【重要】不要用 `new URL('./${id}/${file}', import.meta.url)` 拼路径：
 * Next.js/Turbopack 构建时会把这种动态模板静态分析成单个固定资源引用，
 * 导致运行时无论传什么 id/file 都读到同一份文件（实测三页全变成 detail.html）。
 * 必须用 node:path 显式拼接，并由调用方传入源码根目录（admin 本地运行，源码稳定）。
 */
import { readFile, access } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { findPresetTheme, type PresetThemeMeta } from "./index"

/**
 * 定位预设源码根目录：从 cwd 逐级向上找含 editorial-light/layout.html 的目录。
 * Next.js 打包后 import.meta.url 指向 bundle，不能用来定位源码；admin 本地运行，
 * cwd 一定是项目树内（仓库根或 apps/admin），向上探测即可稳定命中。
 */
let cachedRoot: string | null = null
export async function resolvePresetsRoot(): Promise<string> {
  if (cachedRoot) return cachedRoot
  const marker = path.join("editorial-light", "layout.html")
  let dir = process.cwd()
  for (;;) {
    const candidate = path.join(dir, "packages", "core", "src", "lib", "theme", "presets")
    try {
      await access(path.join(candidate, marker))
      cachedRoot = candidate
      return candidate
    } catch {
      // keep walking up
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  // 兜底：源码直跑时本模块所在目录就是 presets 根
  cachedRoot = path.dirname(fileURLToPath(import.meta.url))
  return cachedRoot
}

/** 三页固定顺序，与生成产物的 PAGE_TABS 一致 */
export const PRESET_PAGES = [
  { type: "home", name: "首页", file: "home.html" },
  { type: "list", name: "文章列表页", file: "list.html" },
  { type: "detail", name: "文章详情页", file: "detail.html" },
] as const

export interface LoadedPresetTheme {
  meta: PresetThemeMeta
  layoutHtml: string
  pages: { type: string; name: string; html: string }[]
}

/**
 * @param id 预设 id
 * @param baseDir 预设根目录（其下有 <id>/ 子目录）。源码直跑/测试可省略（用本模块所在目录）；
 *                Next.js 打包后必须显式传入源码目录，避免 import.meta.url 指向 bundle 产物。
 */
export async function loadPresetTheme(
  id: string,
  baseDir?: string
): Promise<LoadedPresetTheme | null> {
  const meta = findPresetTheme(id)
  if (!meta) return null

  const root = baseDir ?? (await resolvePresetsRoot())
  const read = (file: string) => readFile(path.join(root, id, file), "utf8")

  const [layoutHtml, ...pageHtmls] = await Promise.all([
    read("layout.html"),
    ...PRESET_PAGES.map((p) => read(p.file)),
  ])

  return {
    meta,
    layoutHtml,
    pages: PRESET_PAGES.map((p, i) => ({
      type: p.type,
      name: p.name,
      html: pageHtmls[i],
    })),
  }
}
