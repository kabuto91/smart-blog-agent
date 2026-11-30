import { describe, expect, it } from "vitest"
import {
  collectPastedImages,
  imageMarkdown,
  insertTextAtSelection,
  type ClipboardImageItem,
} from "./article-editor-paste"

function item(
  kind: string,
  type: string,
  file: File | null = { name: "shot.png" } as File
): ClipboardImageItem {
  return { kind, type, getAsFile: () => file }
}

describe("collectPastedImages", () => {
  it("只取图片文件条目并保持剪贴板顺序", () => {
    const images = collectPastedImages([
      item("string", "text/plain", null),
      item("file", "text/plain", { name: "note.txt" } as File),
      item("file", "image/png", { name: "a.png" } as File),
      item("file", "image/jpeg", { name: "b.jpg" } as File),
    ])
    expect(images.map((f) => f.name)).toEqual(["a.png", "b.jpg"])
  })

  it("跳过无法取到文件的图片条目", () => {
    expect(collectPastedImages([item("file", "image/webp", null)])).toEqual([])
  })
})

describe("insertTextAtSelection", () => {
  it("在选区处插入并返回插入后的光标位置", () => {
    const result = insertTextAtSelection(
      "hello world",
      "![img](/api/uploads/1)",
      { start: 6, end: 11 }
    )
    expect(result.content).toBe("hello ![img](/api/uploads/1)")
    expect(result.cursor).toBe(6 + "![img](/api/uploads/1)".length)
  })

  it("无选区时追加到末尾", () => {
    const result = insertTextAtSelection("正文", "![](url)", null)
    expect(result.content).toBe("正文![](url)")
    expect(result.cursor).toBe("正文![](url)".length)
  })

  it("越界选区被收敛到内容范围内", () => {
    expect(insertTextAtSelection("abc", "X", { start: 99, end: 120 }).content).toBe("abcX")
    expect(insertTextAtSelection("abc", "X", { start: -5, end: 2 }).content).toBe("Xc")
  })
})

describe("imageMarkdown", () => {
  it("生成 markdown 插图并清理文件名", () => {
    expect(imageMarkdown({ name: 'a"[b].png' } as File, "/api/uploads/1")).toBe(
      '![ab.png](/api/uploads/1)'
    )
  })

  it("无文件名时使用 image 占位", () => {
    expect(imageMarkdown({ name: "" } as File, "/api/uploads/2")).toBe(
      "![image](/api/uploads/2)"
    )
  })
})
