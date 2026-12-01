import { describe, it, expect, vi, beforeEach } from "vitest"

/**
 * 内置预设主题「自动就位 + 不可删除」网关测试。
 * prisma 内存 mock，不写真实数据库。
 */

interface MockTheme {
  id: string
  name: string
  layoutHtml: string
  contentConfig: string | null
  isActive: boolean
  createdAt: Date
  updatedAt: Date
  pages: Record<string, unknown>[]
}

const state = {
  siteConfig: { id: 1, config: "{}", textLibrary: "{}" } as Record<string, unknown>,
  themes: [] as MockTheme[],
}

vi.mock("@smart-blog/core/lib/db/client", () => ({
  prisma: {
    siteConfig: {
      findUnique: async () => state.siteConfig,
      upsert: async ({
        create,
        update,
      }: {
        create?: Record<string, unknown>
        update?: Record<string, unknown>
      }) => {
        Object.assign(state.siteConfig, create ?? update)
        return state.siteConfig
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.siteConfig, data)
        return state.siteConfig
      },
    },
    theme: {
      findMany: async (args?: { where?: { name?: string } }) => {
        if (args?.where?.name) {
          return state.themes.filter((t) => t.name === args.where!.name)
        }
        return [...state.themes].sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
        )
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        state.themes.find((t) => t.id === where.id) ?? null,
      create: async ({
        data,
      }: {
        data: {
          name: string
          layoutHtml: string
          contentConfig: string | null
          pages: { create: Record<string, unknown>[] }
        }
      }) => {
        const theme: MockTheme = {
          id: `theme-${state.themes.length + 1}`,
          name: data.name,
          layoutHtml: data.layoutHtml,
          contentConfig: data.contentConfig,
          isActive: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          pages: data.pages.create.map((p, i) => ({ id: `page-${i}`, ...p })),
        }
        state.themes.push(theme)
        return theme
      },
      delete: async ({ where }: { where: { id: string } }) => {
        state.themes = state.themes.filter((t) => t.id !== where.id)
      },
      updateMany: async () => ({ count: 0 }),
    },
  },
}))

import { GET } from "./route"
import { DELETE } from "./[id]/route"

function del(id: string) {
  return DELETE(new Request("http://localhost/api/themes", { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  })
}

describe("GET /api/themes（内置预设主题自动就位）", () => {
  beforeEach(() => {
    state.siteConfig = { id: 1, config: "{}", textLibrary: "{}" }
    state.themes = []
  })

  it("首次加载自动补齐三个内置主题，并标记 isBuiltin", async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const list = (await res.json()) as {
      id: string
      name: string
      isBuiltin: boolean
      pages: unknown[]
    }[]
    expect(list).toHaveLength(3)
    expect(list.every((t) => t.isBuiltin)).toBe(true)
    expect(list.map((t) => t.name).sort()).toEqual(
      ["晨刊 · 极简杂志", "夜航 · 开发者", "陶土 · 手作生活"].sort()
    )
    expect(list.every((t) => t.pages.length === 3)).toBe(true)
  }, 20000)

  it("重复加载幂等，不会重复建行", async () => {
    await GET()
    await GET()
    expect(state.themes).toHaveLength(3)
    const cfg = JSON.parse(String(state.siteConfig.config))
    expect(Object.keys(cfg.installedPresets)).toHaveLength(3)
  }, 20000)
})

describe("DELETE /api/themes/[id]（内置主题不可删除）", () => {
  beforeEach(async () => {
    state.siteConfig = { id: 1, config: "{}", textLibrary: "{}" }
    state.themes = []
    await GET()
  })

  it("内置主题返回 403 且数据保留", async () => {
    const builtin = state.themes[0]
    const res = await del(builtin.id)
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain("不可删除")
    expect(state.themes.some((t) => t.id === builtin.id)).toBe(true)
  }, 20000)

  it("普通主题仍可正常删除", async () => {
    const custom: MockTheme = {
      id: "custom-theme",
      name: "我的主题",
      layoutHtml: "<html><body></body></html>",
      contentConfig: null,
      isActive: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      pages: [],
    }
    state.themes.push(custom)
    const res = await del(custom.id)
    expect(res.status).toBe(204)
    expect(state.themes.some((t) => t.id === custom.id)).toBe(false)
  }, 20000)
})
