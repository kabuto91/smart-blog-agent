import { describe, it, expect, vi, beforeEach } from "vitest"

/**
 * 安装链路集成测试：验证「读 HTML 源文件 → 提取配置 → 共用入库 → 记录映射」。
 * prisma 用内存 mock，不写真实数据库；重点断言落库内容与源文件一一对应（无转换层）。
 */

const state = {
  siteConfig: { id: 1, config: "{}", textLibrary: "{}" } as Record<string, unknown>,
  createdTheme: null as Record<string, unknown> | null,
}

vi.mock("@smart-blog/core/lib/db/client", () => ({
  prisma: {
    siteConfig: {
      findUnique: async () => state.siteConfig,
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        Object.assign(state.siteConfig, create ?? update)
        return state.siteConfig
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.siteConfig, data)
        return state.siteConfig
      },
    },
    theme: {
      findMany: async () => [],
      findUnique: async () => state.createdTheme,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const input = data as {
          name: string
          layoutHtml: string
          contentConfig: string | null
          pages: { create: Record<string, unknown>[] }
        }
        state.createdTheme = {
          id: "fake-theme-id",
          name: input.name,
          layoutHtml: input.layoutHtml,
          contentConfig: input.contentConfig,
          isActive: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          pages: input.pages.create.map((p, i) => ({
            id: `page-${i}`,
            ...p,
            createdAt: new Date(),
            updatedAt: new Date(),
          })),
        }
        return state.createdTheme
      },
    },
  },
}))

import { GET, POST } from "./route"
import { loadPresetTheme } from "@smart-blog/core/lib/theme/presets/load"

function post(id: string) {
  return POST(
    new Request("http://localhost/api/themes/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    })
  )
}

describe("POST /api/themes/presets", () => {
  beforeEach(() => {
    state.siteConfig = { id: 1, config: "{}", textLibrary: "{}" }
    state.createdTheme = null
  })

  it("缺少 id 返回 400", async () => {
    const res = await POST(
      new Request("http://localhost/api/themes/presets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    )
    expect(res.status).toBe(400)
  })

  it("未知 id 返回 404", async () => {
    const res = await post("not-exist")
    expect(res.status).toBe(404)
  })

  for (const id of ["editorial-light", "dev-dark", "craft-warm"]) {
    it(`安装 ${id}：HTML 原样落库、配置从 HTML 推导、记录映射`, async () => {
      const source = (await loadPresetTheme(id))!
      const res = await post(id)
      expect(res.status).toBe(201)
      const theme = (await res.json()) as {
        id: string
        name: string
        layoutHtml: string
        contentConfig: Record<string, unknown>
        pages: { type: string; html: string; contentConfig: Record<string, unknown> }[]
      }
      expect(theme.name).toBe(source.meta.name)

      // 关键断言：落库 HTML 保留了源文件的全部结构（仅有 data-content 标记补充），
      // 长度量级一致，绝不能出现「三页都变成同一段内容」的回归。
      expect(theme.layoutHtml.length).toBeGreaterThan(source.layoutHtml.length * 0.9)
      for (const p of source.pages) {
        const saved = theme.pages.find((x) => x.type === p.type)!
        expect(saved.html.length).toBeGreaterThan(p.html.length * 0.9)
        expect(saved.html).toContain(p.html.slice(0, 60).trim())
      }

      // 配置从 HTML 推导：每页都有自己的字段，且非空
      expect(Object.keys(theme.contentConfig).length).toBeGreaterThan(0)
      for (const page of theme.pages) {
        expect(Object.keys(page.contentConfig).length).toBeGreaterThan(0)
      }

      // 映射写入 site_config.config.installedPresets
      const cfg = JSON.parse(String(state.siteConfig.config))
      expect(cfg.installedPresets[id]).toBe(theme.id)
    })
  }
})

describe("GET /api/themes/presets", () => {
  it("映射指向已删除主题时 installed 为 false", async () => {
    state.siteConfig = {
      id: 1,
      config: JSON.stringify({ installedPresets: { "editorial-light": "deleted-theme" } }),
      textLibrary: "{}",
    }
    state.createdTheme = null // findUnique 返回 null → 视为已删除
    const res = await GET()
    const list = (await res.json()) as { id: string; installed: boolean }[]
    expect(list).toHaveLength(3)
    expect(list.find((p) => p.id === "editorial-light")!.installed).toBe(false)
  })
})
