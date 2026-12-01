/** 图片主色与明暗分析（供图片工具把视觉信息回传给模型，便于配图与主题色协调）。 */

import { PNG } from "pngjs"
import { decode as decodeJpeg } from "jpeg-js"

export interface ColorStats {
  dominantColors: string[]
  brightness: number
}

/** 对 RGBA 像素做降位量化，取占比最高的主色 + 整体明暗。 */
function colorsFromRgba(
  rgba: Buffer,
  width: number,
  height: number
): ColorStats {
  const buckets = new Map<number, number>()
  let total = 0
  let brightnessSum = 0

  // 隔行隔列降采样，避免超大图逐个像素计算
  const step = Math.max(1, Math.ceil(width / 220))
  for (let y = 0; y < height; y += step) {
    const rowOffset = y * width * 4
    for (let x = 0; x < width; x += step) {
      const i = rowOffset + x * 4
      const r = rgba[i]
      const g = rgba[i + 1]
      const b = rgba[i + 2]
      const a = rgba[i + 3]
      if (r === undefined || g === undefined || b === undefined) continue
      if (a < 128) continue // 跳过透明像素

      // 降到 3bit/通道 的量化桶
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)
      buckets.set(key, (buckets.get(key) ?? 0) + 1)
      brightnessSum += (r + g + b) / 3
      total++
    }
  }

  if (total === 0) return { dominantColors: [], brightness: 0 }

  const sorted = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
  const dominantColors = sorted.map(([key]) => {
    const r = ((key >> 6) & 0x7) * 32 + 16
    const g = ((key >> 3) & 0x7) * 32 + 16
    const b = (key & 0x7) * 32 + 16
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`
  })

  return {
    dominantColors,
    brightness: Number((brightnessSum / total / 255).toFixed(2)),
  }
}

/** 解析失败时返回空统计，绝不让图片分析影响主流程。 */
export function analyzeImageColors(
  buffer: Buffer,
  mimeType: string
): ColorStats {
  try {
    if (mimeType === "image/png") {
      const png = PNG.sync.read(buffer)
      return colorsFromRgba(png.data, png.width, png.height)
    }
    if (mimeType === "image/jpeg" || mimeType === "image/jpg") {
      const { data, width, height } = decodeJpeg(buffer, {
        useTArray: true,
        maxMemoryUsageInMB: 512,
        formatAsRGBA: true,
      })
      return colorsFromRgba(Buffer.from(data), width, height)
    }
    return { dominantColors: [], brightness: 0 }
  } catch {
    return { dominantColors: [], brightness: 0 }
  }
}
