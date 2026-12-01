/**
 * AI 封面图生成。
 *
 * 两步流程：
 * 1. 「大模型配置」的文本模型读文章标题/摘要/正文，提炼文生图提示词；
 * 2. 通用生图服务（image-gen.ts）按 cover 槽位出图。
 *
 * 本文件只保留封面场景的提示词提炼与薄封装；provider 适配、画幅映射、
 * 配置解析均已收敛到 image-gen.ts / image-client.ts。
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages"
import { createLLM } from "./client"
import { generateImage, type ImageGenConfig } from "./image-gen"

export type { GeneratedImage, ImageGenConfig } from "./image-gen"
export { resolveImageGenConfig } from "./image-gen"

const COVER_PROMPT_SYSTEM = `你是资深博客封面插画师。请根据给定的文章信息，输出一段“文生图”提示词，用于生成博客文章封面图。

要求：
- 画面为横版 16:9 博客头图，构图适配横向裁切；
- 与文章主题强相关，用视觉隐喻表达核心概念，不要画文章里没有依据的元素；
- 风格现代、简洁、有质感，适合作为博客封面；
- 画面中不要出现任何文字、字母、水印、logo；
- 直接输出提示词本身（可用中文），不要解释、不要引号、不要 markdown。`

const COLLECTION_COVER_PROMPT_SYSTEM = `你是资深博客封面插画师。请根据给定的系列合集信息，输出一段“文生图”提示词，用于生成合集封面图。

要求：
- 画面为横版 16:9 博客头图，构图适配横向裁切；
- 用视觉隐喻表达该系列合集贯穿始终的主题，不要画简介里没有依据的元素；
- 风格现代、简洁、有质感，适合作为博客合集封面；
- 画面中不要出现任何文字、字母、水印、logo；
- 直接输出提示词本身（可用中文），不要解释、不要引号、不要 markdown。`

export type CoverSubject = "article" | "collection"

/** 正文太长时只取前缀，封面只需要文章主旨。 */
const MAX_CONTENT_CHARS = 2000

function contentToText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        typeof block === "object" && block && "text" in block
          ? String((block as { text: unknown }).text ?? "")
          : ""
      )
      .join("")
  }
  return String(content ?? "")
}

/** 第一步：大模型读文章内容，提炼封面生图提示词。 */
export async function buildCoverPrompt(
  title: string,
  excerpt: string,
  content: string,
  subject: CoverSubject = "article"
): Promise<string> {
  const isCollection = subject === "collection"
  const sourceInfo = [
    title && `【${isCollection ? "合集名称" : "标题"}】${title}`,
    excerpt && `【${isCollection ? "合集简介" : "摘要"}】${excerpt}`,
    content && `【正文节选】${content.slice(0, MAX_CONTENT_CHARS)}`,
  ]
    .filter(Boolean)
    .join("\n")

  const llm = await createLLM()
  const response = await llm.invoke([
    new SystemMessage(isCollection ? COLLECTION_COVER_PROMPT_SYSTEM : COVER_PROMPT_SYSTEM),
    new HumanMessage(sourceInfo || (isCollection ? "（合集信息为空）" : "（文章内容为空）")),
  ])

  const prompt = contentToText(response.content)
    .replace(/```[a-z]*\n?/gi, "")
    .trim()
    .replace(/^(提示词|prompt)\s*[:：]\s*/i, "")
    .replace(/^["'`「」“”]+|["'`「」“”]+$/g, "")
    .trim()
  if (!prompt) throw new Error("提炼封面提示词失败：模型返回为空")
  return prompt
}

/** 第二步：按封面槽位出图（1280x720），返回 base64。 */
export async function generateCoverImage(prompt: string, config?: ImageGenConfig) {
  return generateImage({ prompt, slot: "cover", config })
}
