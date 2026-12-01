import type { ContentConfig } from "../types/content-config"

/**
 * 找出「孤儿配置字段」：contentConfig 里存在、但 htmlTemplate 里没有对应
 * data-content 节点可消费的 key。
 *
 * 背景：早期主题生成会把一些文本字段（如 p / p-2 / footer-mark）写进
 * contentConfig，但主题 HTML 其实把它们**硬编码成静态文本**（没有 data-content
 * 标记）。渲染器 renderTextField 只替换 `[data-content="${key}"]`，找不到节点
 * 就直接 return —— 于是这类字段在「内容配置」对话框里可编辑、能保存成功，
 * 但前台和预览都不显示编辑后的值，用户误以为「保存没生效」。
 *
 * 【必须是纯字符串实现，不能 import jsdom】
 * 本函数由 admin 的客户端组件（content-editor-dialog.tsx）直接导入，
 * jsdom 依赖 Node 内建模块（child_process 等），打包进浏览器会报
 * "Can't resolve 'child_process'" 导致整个 admin 页面崩溃。
 *
 * 匹配规则与 content-renderer 保持一致：
 * - 精确节点 `[data-content="${key}"]`（text / nav-list / dynamic-* 都用它）
 * - 派生 key `[data-content="${key}-..."]`（如 author-avatar-2 / total-articles-2）
 *
 * @returns 在 HTML 中找不到消费节点的配置 key 列表（保持原顺序）
 */
export function findUnusedConfigKeys(
  htmlTemplate: string,
  config: ContentConfig | null | undefined
): string[] {
  if (!config) return []

  // 从 HTML 里抽出所有 data-content 的取值（单/双引号均兼容）。
  const used = new Set<string>()
  const re = /data-content\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(htmlTemplate)) !== null) {
    const value = m[1] ?? m[2] ?? ""
    if (value) used.add(value)
  }

  const unused: string[] = []
  for (const key of Object.keys(config)) {
    let found = false
    for (const value of used) {
      if (value === key || value.startsWith(`${key}-`)) {
        found = true
        break
      }
    }
    if (!found) unused.push(key)
  }
  return unused
}
