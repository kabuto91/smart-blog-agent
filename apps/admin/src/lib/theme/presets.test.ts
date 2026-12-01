import { describe, it, expect } from "vitest"
import path from "node:path"
import { PRESET_THEMES } from "@smart-blog/core/lib/theme/presets/index"
import { loadPresetTheme } from "@smart-blog/core/lib/theme/presets/load"
import { extractContentConfig } from "@smart-blog/core/lib/theme/content-extractor"
import { findUnusedConfigKeys } from "@smart-blog/core/lib/theme/unused-config"
import { checkThemeIntegrity } from "./theme-selfcheck"
import { assertThemeActivatable } from "@smart-blog/core/lib/theme/theme"

/**
 * 预设主题闸门：三份 HTML 源必须与生成管线同契约（见方案 §1/§3.2）。
 * 契约升级时这里会先红，提示预设需同批修订。
 */
describe("预设主题 HTML 契约", () => {
  it("元数据齐全且 id 唯一", () => {
    expect(PRESET_THEMES).toHaveLength(3)
    expect(new Set(PRESET_THEMES.map((p) => p.id)).size).toBe(3)
    for (const p of PRESET_THEMES) {
      expect(p.name).toBeTruthy()
      expect(p.description).toBeTruthy()
      expect(p.tags.length).toBeGreaterThan(0)
    }
  })

  for (const meta of PRESET_THEMES) {
    describe(meta.name, () => {
      it("四份 HTML 文件存在且非空", async () => {
        const preset = await loadPresetTheme(meta.id)
        expect(preset).not.toBeNull()
        expect(preset!.layoutHtml.trim().length).toBeGreaterThan(0)
        expect(preset!.pages.map((p) => p.type)).toEqual(["home", "list", "detail"])
        for (const p of preset!.pages) expect(p.html.trim().length).toBeGreaterThan(0)
      })

      it("骨架含 <style> 且提取出的配置无孤儿字段", async () => {
        const preset = (await loadPresetTheme(meta.id))!
        const extracted = extractContentConfig(preset.layoutHtml, undefined, {
          fragment: true,
        })
        expect(preset.layoutHtml).toMatch(/<style[\s>]/)
        expect(Object.keys(extracted.contentConfig).length).toBeGreaterThan(0)
        expect(findUnusedConfigKeys(extracted.htmlTemplate, extracted.contentConfig)).toEqual([])
      })

      it("三页 + 骨架通过渲染后自检闸门", async () => {
        const preset = (await loadPresetTheme(meta.id))!
        const pages: Record<string, string> = {}
        for (const p of preset.pages) pages[p.type] = p.html
        const report = checkThemeIntegrity(preset.layoutHtml, pages)
        expect(report.blockers.map((b) => `${b.scope}: ${b.message}`)).toEqual([])
        expect(report.ok).toBe(true)
        expect(() => assertThemeActivatable(preset.pages)).not.toThrow()
      })

      it("静态契约：无旧式多列/auto-fill、无外链图、页面片段无根包裹", async () => {
        const preset = (await loadPresetTheme(meta.id))!
        const all = [preset.layoutHtml, ...preset.pages.map((p) => p.html)]
        for (const html of all) {
          // 动态列表必须是 auto-fit 网格；grids 里的 grid-template-columns 不受限
          expect(html).not.toMatch(/(?:^|[;{\s])columns\s*:/)
          expect(html).not.toMatch(/auto-fill/)
          expect(html).not.toMatch(/<img[^>]+src\s*=\s*["']https?:\/\//i)
        }
        for (const p of preset.pages) {
          expect(p.html).not.toMatch(/^\s*<(div|main|section)[^>]*data-page-host/i)
        }
      })

      it("列表卡片若有封面容器则必须有 data-map=cover 插槽", async () => {
        const preset = (await loadPresetTheme(meta.id))!
        for (const p of preset.pages.filter((p) => p.type !== "detail")) {
          const hasCoverContainer = /class\s*=\s*["'][^"']*(?:card-cover|post-cover|thumb)["']/.test(p.html)
          if (hasCoverContainer) {
            expect(p.html).toMatch(/data-map\s*=\s*["']cover["']/)
          }
        }
      })
    })
  }

  it("未知 id 返回 null", async () => {
    expect(await loadPresetTheme("does-not-exist")).toBeNull()
  })
})
