import { marked } from "marked"

/**
 * 把文章正文里"缺少 /api/uploads/ 前缀"的图片地址补全。
 *
 * 背景：agent 的 generate_image 工具返回完整站内地址 /api/uploads/{uuid}，但模型
 * 有时只把 uuid 写进 markdown，导致浏览器按相对路径解析成 404 破图。这里在渲染
 * 与插入前做确定性兜底，避免依赖模型总是严格遵守提示词。
 *
 * 只处理形如 UUID 的裸地址（含可选 api/uploads 前缀），不动外链、不动已有完整地址。
 */
const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

const PREFIX = "(?:/?(?:api/)?uploads/)?"

const BARE_UUID_IMAGE = new RegExp(
  `(!\\[[^\\]]*\\]\\()${PREFIX}(${UUID})(\\))`,
  "g"
)
const BARE_UUID_HTML_IMG = new RegExp(
  `(<img\\b[^>]*\\bsrc=["'])${PREFIX}(${UUID})(["'])`,
  "gi"
)

export function normalizeArticleImageUrls(markdown: string): string {
  if (!markdown) return markdown
  return markdown
    .replace(BARE_UUID_IMAGE, (_m, open: string, id: string, close: string) =>
      `${open}/api/uploads/${id}${close}`
    )
    .replace(
      BARE_UUID_HTML_IMG,
      (_m, open: string, id: string, close: string) =>
        `${open}/api/uploads/${id}${close}`
    )
}

export function renderMarkdown(markdown: string): string {
  return marked.parse(normalizeArticleImageUrls(markdown), {
    async: false,
  }) as string
}
