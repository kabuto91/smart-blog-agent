import { describe, it, expect } from "vitest"
import { findUnusedConfigKeys } from "./unused-config"
import type { ContentConfig } from "../types/content-config"

const textField = (value: string) => ({
  type: "text" as const,
  label: "",
  value,
  source: "theme" as const,
})

describe("findUnusedConfigKeys", () => {
  it("精确匹配 data-content 节点的字段不算孤儿", () => {
    const html = `<footer><p data-content="copyright">x</p>
      <nav data-content="main-nav"><ul><li><a href="/">首页</a></li></ul></nav></footer>`
    const config: ContentConfig = {
      copyright: textField("版权"),
      "main-nav": { type: "nav-list", label: "", items: [] },
    }
    expect(findUnusedConfigKeys(html, config)).toEqual([])
  })

  it("派生 key（key-数字）也算命中，不误判为孤儿", () => {
    const html = `<div data-content="total-articles">1</div>
      <div data-content="author-avatar-2">img</div>`
    const config: ContentConfig = {
      "total-articles": textField("1"),
      "author-avatar": textField("avatar"),
    }
    // total-articles 精确命中；author-avatar 通过 author-avatar-2 派生命中
    expect(findUnusedConfigKeys(html, config)).toEqual([])
  })

  it("HTML 中硬编码为静态文本、没有 data-content 的字段判为孤儿", () => {
    // 真实场景：p/p-2/footer-mark 硬编码在 HTML 里，配置里有但渲染器不消费
    const html = `<footer><div class="footer-note">
      <p>POWERED BY RAIN &amp; MONO</p><p>湿度友好 · 无伞勿扰</p>
      <p class="footer-mark">▮▮▯ RAINING</p></div></footer>`
    const config: ContentConfig = {
      p: textField("POWERED BY RAIN & XT"),
      "p-2": textField("湿度友好 · 无伞勿扰"),
      "footer-mark": textField("▮▮▯ RAINING"),
    }
    expect(findUnusedConfigKeys(html, config)).toEqual(["p", "p-2", "footer-mark"])
  })

  it("空配置或异常 HTML 不误判", () => {
    expect(findUnusedConfigKeys("<p>x</p>", null)).toEqual([])
    expect(findUnusedConfigKeys("<p>x</p>", {})).toEqual([])
  })
})
