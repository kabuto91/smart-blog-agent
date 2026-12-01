import { describe, expect, it, vi, afterEach } from "vitest"
import {
  buildCoverRequest,
  parseGenerated,
  requestGeneratedCover,
} from "./article-generate-dialog"

describe("parseGenerated", () => {
  it("无 frontmatter 时整段作为正文", () => {
    const result = parseGenerated("## 标题\n\n一段正文")
    expect(result.content).toBe("## 标题\n\n一段正文")
    expect(result.title).toBeUndefined()
    expect(result.excerpt).toBeUndefined()
  })

  it("解析 frontmatter 中的标题与摘要，并剥离出正文", () => {
    const result = parseGenerated(
      "---\ntitle: 我的标题\nexcerpt: 一句话摘要\n---\n\n## 小标题\n\n正文内容"
    )
    expect(result.title).toBe("我的标题")
    expect(result.excerpt).toBe("一句话摘要")
    expect(result.content).toBe("## 小标题\n\n正文内容")
  })

  it("frontmatter 未闭合（流式中）时先原样返回", () => {
    const result = parseGenerated("---\ntitle: 未完")
    expect(result.content).toBe("---\ntitle: 未完")
  })

  it("兼容 description 键作为摘要", () => {
    const result = parseGenerated("---\ndescription: 摘要A\n---\n正文")
    expect(result.excerpt).toBe("摘要A")
    expect(result.content).toBe("正文")
  })

  it("忽略空值字段", () => {
    const result = parseGenerated("---\ntitle: \nexcerpt: 有摘要\n---\n正文")
    expect(result.title).toBeUndefined()
    expect(result.excerpt).toBe("有摘要")
  })

  it("把模型写漏前缀的裸 UUID 图片补全为站内地址", () => {
    const id = "bbde5b12-a1c2-4a23-a190-7d5e8f032849"
    const result = parseGenerated(`![书桌前的笔记本](${id})`)
    expect(result.content).toBe(`![书桌前的笔记本](/api/uploads/${id})`)
  })

  it("已经是完整地址的图片不变", () => {
    const id = "bbde5b12-a1c2-4a23-a190-7d5e8f032849"
    const src = `![书桌前的笔记本](/api/uploads/${id})`
    expect(parseGenerated(src).content).toBe(src)
  })
})

describe("buildCoverRequest", () => {
  it("使用本次生成结果的标题/摘要/正文，缺失字段填空串", () => {
    expect(
      buildCoverRequest({ title: "标题", excerpt: "摘要", content: "正文" })
    ).toEqual({ title: "标题", excerpt: "摘要", content: "正文" })
    expect(buildCoverRequest({ content: "正文" })).toEqual({
      title: "",
      excerpt: "",
      content: "正文",
    })
  })
})

describe("requestGeneratedCover", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("成功时返回封面地址", async () => {
    let calledUrl = ""
    let calledBody = ""
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calledUrl = url
        calledBody = String(init.body)
        return new Response(JSON.stringify({ url: "/api/uploads/up-1" }), { status: 201 })
      })
    )

    const result = await requestGeneratedCover({ content: "正文" })
    expect(result).toEqual({ url: "/api/uploads/up-1" })
    expect(calledUrl).toBe("/api/articles/generate-cover")
    expect(JSON.parse(calledBody)).toEqual({ title: "", excerpt: "", content: "正文" })
  })

  it("接口报错时返回 error 而不抛异常，保证正文仍可插入", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "未配置生图模型" }), { status: 400 })
      )
    )
    const result = await requestGeneratedCover({ content: "正文" })
    expect(result).toEqual({ error: "未配置生图模型" })
  })

  it("网络异常时返回可读错误", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down")
      })
    )
    const result = await requestGeneratedCover({ content: "正文" })
    expect(result.error).toContain("网络错误")
  })
})
