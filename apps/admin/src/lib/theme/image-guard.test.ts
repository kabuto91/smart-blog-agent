import { describe, expect, it } from "vitest"
import { guardGeneratedImages } from "./image-guard"

describe("guardGeneratedImages", () => {
  it("保留本站生图地址、头像占位与封面数据插槽", () => {
    const html = [
      '<img class="hero-img" src="/api/uploads/up-1">',
      '<img class="avatar" src="" alt="作者头像">',
      '<img data-map="cover" alt="封面">',
    ].join("")
    const result = guardGeneratedImages(html, 2)
    expect(result.issues).toEqual([])
    expect(result.html).toContain('src="/api/uploads/up-1"')
    expect(result.html).toContain('src=""')
    expect(result.html).toContain('data-map="cover"')
  })

  it("外链图片被清空 src 并给出告警", () => {
    const result = guardGeneratedImages('<img src="https://evil.example.com/a.png">')
    expect(result.html).not.toContain("evil.example.com")
    expect(result.issues[0]).toContain("不符合契约")
  })

  it("超出每页额度的生成图被移除", () => {
    const html = [
      '<img src="/api/uploads/one">',
      '<img src="/api/uploads/two">',
      '<img src="/api/uploads/three">',
    ].join("")
    const result = guardGeneratedImages(html, 2)
    expect(result.html.match(/\/api\/uploads\//g)).toHaveLength(2)
    expect(result.issues[0]).toContain("超过每页上限")
  })
})
