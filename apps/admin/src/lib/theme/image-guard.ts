/**
 * 生成结果的确定性图片守卫。
 *
 * 模型可能违反提示词编造外链图片或超量配图；这里在入库存档前做一次机械清理：
 * - 允许作者头像占位（src 为空）与 data-map="cover" 数据插槽；
 * - 只允许 /api/uploads/ 开头的站内生图地址；
 * - 每页最多 maxImages 张生成图。
 *
 * 用纯字符串处理，不引入 DOM，服务端与测试环境行为一致。
 */

export interface ImageGuardResult {
  html: string
  issues: string[]
}

export function guardGeneratedImages(html: string, maxImages = 2): ImageGuardResult {
  let count = 0
  const issues: string[] = []

  const next = html.replace(/<img\b[^>]*>/gi, (tag) => {
    // 封面数据插槽与空 src 的头像占位保持原样
    if (/data-map\s*=\s*["']cover["']/i.test(tag)) return tag
    const match = tag.match(/\bsrc\s*=\s*["']([^"']*)["']/i)
    const src = match?.[1]?.trim() ?? ""
    if (!src) return tag

    if (!src.startsWith("/api/uploads/")) {
      issues.push(`已移除不符合契约的图片地址：${src.slice(0, 80)}`)
      return tag.replace(/\bsrc\s*=\s*["'][^"']*["']/i, 'src=""')
    }

    count++
    if (count > maxImages) {
      issues.push(`图片数量超过每页上限 ${maxImages} 张，已移除多余图片`)
      return ""
    }
    return tag
  })

  return { html: next, issues }
}
