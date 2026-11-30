/** 剪贴板 DataTransferItem 的最小结构，保证纯函数不依赖 DOM 运行时 */
export interface ClipboardImageItem {
  kind: string
  type: string
  getAsFile: () => File | null
}

export interface TextSelection {
  start: number
  end: number
}

/** 从剪贴板条目中按原顺序取出图片文件；文本条目与非图片文件直接忽略 */
export function collectPastedImages(items: Iterable<ClipboardImageItem>): File[] {
  const files: File[] = []
  for (const item of items) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  return files
}

/** 在光标选区处插入文本；无选区时追加到末尾，返回插入后的光标位置 */
export function insertTextAtSelection(
  content: string,
  insert: string,
  selection: TextSelection | null
): { content: string; cursor: number } {
  const start = selection
    ? Math.min(Math.max(selection.start, 0), content.length)
    : content.length
  const end = selection
    ? Math.min(Math.max(selection.end, start), content.length)
    : content.length
  return {
    content: content.slice(0, start) + insert + content.slice(end),
    cursor: start + insert.length,
  }
}

/** 生成 Markdown 插图语法，清理文件名中破坏语法的字符 */
export function imageMarkdown(file: File, url: string): string {
  const alt = (file.name || "image").replace(/["[\]]/g, "")
  return `![${alt}](${url})`
}
