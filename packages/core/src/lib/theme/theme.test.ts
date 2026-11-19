import { describe, it, expect } from "vitest"
import { assertThemeActivatable } from "./theme"

const full = [
  { type: "home", html: "<section>首页</section>" },
  { type: "list", html: "<section>列表</section>" },
  { type: "detail", html: "<article>详情</article>" },
]

describe("assertThemeActivatable", () => {
  it("三页都非空时放行", () => {
    expect(() => assertThemeActivatable(full)).not.toThrow()
  })

  it("缺页面时拒绝激活", () => {
    expect(() => assertThemeActivatable(full.filter((p) => p.type !== "home"))).toThrow(
      /home/
    )
  })

  it("页面 HTML 为空串时拒绝激活", () => {
    const pages = full.map((p) =>
      p.type === "home" ? { ...p, html: "" } : p
    )
    expect(() => assertThemeActivatable(pages)).toThrow(/home/)
  })

  it("页面 HTML 只有空白时拒绝激活", () => {
    const pages = full.map((p) =>
      p.type === "detail" ? { ...p, html: "  \n " } : p
    )
    expect(() => assertThemeActivatable(pages)).toThrow(/detail/)
  })

  it("自定义页面不参与必需页校验", () => {
    expect(() =>
      assertThemeActivatable([...full, { type: "about", html: "" }])
    ).not.toThrow()
  })
})
