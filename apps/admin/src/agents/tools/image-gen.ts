/**
 * agent 可自主调用的文生图工具。
 *
 * 每次生成需单独创建工具实例（预算计数器在闭包内），避免跨请求串额度。
 * 失败一律返回文本而非抛错：模型看到错误后改用纯 CSS / 文字收尾，主流程不被阻断。
 */

import { tool } from "@langchain/core/tools"
import { z } from "zod"
import { saveUpload } from "@smart-blog/core/lib/uploads"
import { generateImage, SLOT_SPECS, type ImageSlot } from "@/lib/llm/image-gen"
import { isImageGenConfigured } from "@/lib/llm/image-client"
import { analyzeImageColors } from "@/lib/image-colors"

const MAX_PROMPT_CHARS = 1200

export interface GenerateImageToolOptions {
  /** 本次生成最多出图数量（主题建议 6，文章建议 3）。 */
  maxImages?: number
  /** 工具被调用时回调，供 SSE 下发进度。 */
  onCall?: (name: string, args: Record<string, unknown>) => void
  /** 出图成功后回调，携带站内图片地址（供 SSE 下发 image 事件）。 */
  onImage?: (url: string, slot: ImageSlot) => void
}

export function createGenerateImageTool(options: GenerateImageToolOptions = {}) {
  const maxImages = Math.max(1, options.maxImages ?? 6)
  let used = 0

  async function run(input: { prompt: string; slot: ImageSlot }): Promise<string> {
    if (used >= maxImages) {
      return `本次配图额度已用完（上限 ${maxImages} 张）。请勿继续调用 generate_image，用现有图片或纯 CSS 完成剩余设计。`
    }
    used++

    const prompt = input.prompt.trim().slice(0, MAX_PROMPT_CHARS)
    options.onCall?.("generate_image", { prompt, slot: input.slot })
    if (!prompt) return "生图失败：提示词为空。请改用纯 CSS 表现，不要重试。"

    try {
      if (!(await isImageGenConfigured())) {
        return "生图模型未配置。请改用纯 CSS / 文字表现，不要重试。"
      }

      const image = await generateImage({ prompt, slot: input.slot })
      const ext = image.mimeType === "image/jpeg" ? "jpg" : "png"
      const upload = await saveUpload(
        `ai-gen-${input.slot}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`,
        image.mimeType,
        image.base64
      )
      const url = `/api/uploads/${upload.id}`
      options.onImage?.(url, input.slot)
      const buffer = Buffer.from(image.base64, "base64")
      const colors = analyzeImageColors(buffer, image.mimeType)
      const spec = SLOT_SPECS[input.slot]

      const result = {
        url,
        width: spec.width,
        height: spec.height,
        dominantColors: colors.dominantColors,
        brightness: colors.brightness,
        slot: input.slot,
      }
      return (
        `成功生成 1 张「${input.slot}」配图（已保存到本站，可直接用于 <img src> 或 CSS background-image）：\n` +
        `${JSON.stringify(result)}\n` +
        `请按 brightness 决定是否叠加暗色遮罩以保证文字可读；剩余额度 ${maxImages - used} 张。`
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return `生图失败：${msg}。请改用纯 CSS / 文字表现，不要反复重试。`
    }
  }

  return tool(run, {
    name: "generate_image",
    description:
      "文生图。当设计需要真实图片（Hero/横幅背景、关于页插画、空状态图、装饰纹理）或文章需要插图时调用。" +
      "图片会自动保存到本站，返回 /api/uploads/ 开头的站内地址以及尺寸、主色、明暗度；" +
      "可直接把 url 写入 <img src>、CSS background-image 或 markdown 图片。画面中不要包含文字。",
    schema: z.object({
      prompt: z
        .string()
        .describe("文生图提示词：描述主体、风格、构图、色调，明确说明画面中不要出现文字"),
      slot: z
        .enum(["hero", "illustration", "texture", "article"])
        .describe("用途槽位：hero=首页大图，illustration=插画/头像，texture=装饰纹理，article=正文插图"),
    }),
  })
}

/** 默认实例（无预算上限场景；主题与文章生成请各自 createGenerateImageTool）。 */
export const generateImageTool = createGenerateImageTool()
