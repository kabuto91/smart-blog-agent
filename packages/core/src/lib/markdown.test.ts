import { describe, expect, it } from "vitest"
import { normalizeArticleImageUrls, renderMarkdown } from "./markdown"

const UUID = "bbde5b12-a1c2-4a23-a190-7d5e8f032849"

describe("normalizeArticleImageUrls", () => {
  it("补全 markdown 里的裸 UUID 图片地址", () => {
    const src = `![一个人坐在书桌前](${UUID})`
    expect(normalizeArticleImageUrls(src)).toBe(
      `![一个人坐在书桌前](/api/uploads/${UUID})`
    )
  })

  it("补全缺少 api 前缀的 uploads 地址", () => {
    expect(normalizeArticleImageUrls(`![图](/uploads/${UUID})`)).toBe(
      `![图](/api/uploads/${UUID})`
    )
    expect(normalizeArticleImageUrls(`![图](uploads/${UUID})`)).toBe(
      `![图](/api/uploads/${UUID})`
    )
    expect(normalizeArticleImageUrls(`![图](api/uploads/${UUID})`)).toBe(
      `![图](/api/uploads/${UUID})`
    )
  })

  it("补全 HTML img 的裸 UUID src", () => {
    const src = `<img src="${UUID}" alt="图" />`
    expect(normalizeArticleImageUrls(src)).toBe(
      `<img src="/api/uploads/${UUID}" alt="图" />`
    )
  })

  it("已是完整地址时保持不变", () => {
    const src = `![图](/api/uploads/${UUID})`
    expect(normalizeArticleImageUrls(src)).toBe(src)
  })

  it("不动外链图片和普通非 UUID 路径", () => {
    expect(normalizeArticleImageUrls("![图](https://x.com/a.png)")).toBe(
      "![图](https://x.com/a.png)"
    )
    expect(normalizeArticleImageUrls("![图](/images/cover.png)")).toBe(
      "![图](/images/cover.png)"
    )
  })

  it("空值直接返回", () => {
    expect(normalizeArticleImageUrls("")).toBe("")
  })
})

describe("renderMarkdown", () => {
  it("渲染时输出站内图片地址", () => {
    const html = renderMarkdown(`![一个人坐在书桌前](${UUID})`)
    expect(html).toContain(`src="/api/uploads/${UUID}"`)
  })
})
