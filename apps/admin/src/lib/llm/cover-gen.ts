/**
 * AI 封面图生成。
 *
 * 两步流程：
 * 1. 「大模型配置」的文本模型读文章标题/摘要/正文，提炼文生图提示词；
 * 2. 「生图模型配置」（原视觉模型配置）调 OpenAI 兼容 /images/generations 出图。
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages"
import { createLLM } from "./client"
import { getActiveConfig } from "./model-config"

/** 生图模型的连接参数（与 ActiveModelConfig 同形，便于测试注入）。 */
export interface ImageGenConfig {
  baseUrl: string
  model: string
  apiKey: string
}

export interface GeneratedImage {
  base64: string
  mimeType: string
}

const COVER_PROMPT_SYSTEM = `你是资深博客封面插画师。请根据给定的文章信息，输出一段“文生图”提示词，用于生成博客文章封面图。

要求：
- 画面为横版 16:9 博客头图，构图适配横向裁切；
- 与文章主题强相关，用视觉隐喻表达核心概念，不要画文章里没有依据的元素；
- 风格现代、简洁、有质感，适合作为博客封面；
- 画面中不要出现任何文字、字母、水印、logo；
- 直接输出提示词本身（可用中文），不要解释、不要引号、不要 markdown。`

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
  content: string
): Promise<string> {
  const articleInfo = [
    title && `【标题】${title}`,
    excerpt && `【摘要】${excerpt}`,
    content && `【正文节选】${content.slice(0, MAX_CONTENT_CHARS)}`,
  ]
    .filter(Boolean)
    .join("\n")

  const llm = await createLLM()
  const response = await llm.invoke([
    new SystemMessage(COVER_PROMPT_SYSTEM),
    new HumanMessage(articleInfo || "（文章内容为空）"),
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

/**
 * 读取生图模型配置：数据库生效项优先，环境变量兜底，
 * 取值口径与 vision-client 的 createVisionLLM 一致。
 */
export async function resolveImageGenConfig(): Promise<ImageGenConfig> {
  const dbConfig = await getActiveConfig("vision")
  return {
    baseUrl:
      dbConfig?.baseUrl ||
      process.env.VISION_BASE_URL ||
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: dbConfig?.model || process.env.VISION_MODEL || "qwen-image",
    apiKey: dbConfig?.apiKey || process.env.LLM_API_KEY || process.env.QWEN_API_KEY || "",
  }
}

const GEN_TIMEOUT_MS = 120_000
const POLL_INTERVAL_MS = 3_000
const POLL_MAX_ATTEMPTS = 40

async function postJson(url: string, body: unknown, apiKey: string, extraHeaders?: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(GEN_TIMEOUT_MS),
  })
}

/** 从错误响应里提取可读的错误描述（OpenAI 兼容格式有 error.message）。 */
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text()
    try {
      const json = JSON.parse(text) as { error?: { message?: string }; message?: string }
      return json.error?.message ?? json.message ?? text
    } catch {
      return text
    }
  } catch {
    return ""
  }
}

/** 下载生图服务回传的图片 URL，转成 base64，保证封面链接稳定（不依赖临时 URL）。 */
async function downloadImage(url: string): Promise<GeneratedImage> {
  const imgRes = await fetch(url, { signal: AbortSignal.timeout(GEN_TIMEOUT_MS) })
  if (!imgRes.ok) {
    throw new Error(`下载生成的封面图失败（${imgRes.status}）`)
  }
  const rawType = imgRes.headers.get("content-type")?.split(";")[0].trim() ?? ""
  const mimeType = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(rawType)
    ? rawType
    : "image/png"
  return {
    base64: Buffer.from(await imgRes.arrayBuffer()).toString("base64"),
    mimeType,
  }
}

function baseUrlHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return ""
  }
}

function baseUrlOrigin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin
  } catch {
    return baseUrl.replace(/\/+$/, "")
  }
}

/**
 * 第二步：按服务商标注的接口出图，统一返回 base64：
 * - 通义系域名（dashscope / maas）→ DashScope 原生文生图（兼容模式不支持文生图）；
 * - 其它 → OpenAI 兼容 /images/generations。
 */
export async function generateCoverImage(
  prompt: string,
  config?: ImageGenConfig
): Promise<GeneratedImage> {
  const cfg = config ?? (await resolveImageGenConfig())
  const host = baseUrlHost(cfg.baseUrl)
  if (host.endsWith("dashscope.aliyuncs.com")) {
    return dashScopeGenerate(prompt, cfg, "https://dashscope.aliyuncs.com/api/v1")
  }
  if (host.endsWith("maas.aliyuncs.com")) {
    return dashScopeSyncGenerate(prompt, cfg, `${baseUrlOrigin(cfg.baseUrl)}/api/v1`)
  }
  return openAIImagesGenerate(prompt, cfg)
}

/** OpenAI 兼容 /images/generations，兼容 b64_json / url 两种返回形态。 */
async function openAIImagesGenerate(
  prompt: string,
  cfg: ImageGenConfig
): Promise<GeneratedImage> {
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/images/generations`

  let res = await postJson(
    endpoint,
    { model: cfg.model, prompt, n: 1, size: "1280x720" },
    cfg.apiKey
  )
  if (!res.ok) {
    let detail = await readErrorDetail(res)
    // 部分模型不接受自定义尺寸：命中尺寸类报错时去掉 size 重试一次，用模型默认画幅
    if (/size|尺寸/i.test(detail)) {
      res = await postJson(endpoint, { model: cfg.model, prompt, n: 1 }, cfg.apiKey)
      if (!res.ok) detail = await readErrorDetail(res)
    }
    if (!res.ok) {
      const hint =
        res.status === 404
          ? "。该 Base URL 不支持 /images/generations 文生图接口，请核对服务商标注的接口地址（通义系模型请用 https://dashscope.aliyuncs.com/compatible-mode/v1，会自动改走原生文生图）"
          : ""
      throw new Error(`生图失败（${res.status}）：${detail || "请检查生图模型配置与密钥"}${hint}`)
    }
  }

  let json: { data?: { b64_json?: string; url?: string }[] }
  try {
    json = (await res.json()) as typeof json
  } catch {
    throw new Error("生图接口返回了无法解析的响应")
  }

  const item = json.data?.[0]
  if (item?.b64_json) {
    return { base64: item.b64_json, mimeType: "image/png" }
  }
  if (item?.url) {
    return downloadImage(item.url)
  }
  throw new Error("生图接口未返回图片数据")
}

/**
 * DashScope 同步文生图（multimodal-generation/generation）。
 * qwen-image-2.0 等新模型一次请求直接返回图片 URL。
 */
async function dashScopeSyncGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  apiBase: string
): Promise<GeneratedImage> {
  const res = await postJson(
    `${apiBase.replace(/\/+$/, "")}/services/aigc/multimodal-generation/generation`,
    {
      model: cfg.model,
      input: { messages: [{ role: "user", content: [{ text: prompt }] }] },
      parameters: { size: "1280*720", prompt_extend: true, watermark: false },
    },
    cfg.apiKey
  )
  if (!res.ok) {
    throw new Error(
      `生图失败（${res.status}）：${(await readErrorDetail(res)) || "请检查生图模型配置与密钥"}`
    )
  }

  let json: { output?: { choices?: { message?: { content?: { image?: string }[] } }[] } }
  try {
    json = (await res.json()) as typeof json
  } catch {
    throw new Error("生图接口返回了无法解析的响应")
  }
  const items = json.output?.choices?.[0]?.message?.content
  const image = Array.isArray(items) ? items.find((it) => it?.image)?.image : undefined
  if (!image) {
    throw new Error("生图接口未返回图片数据")
  }
  return downloadImage(image)
}

/**
 * DashScope 异步文生图（text2image/image-synthesis + 任务轮询）。
 * wanx 系列、早期 qwen-image 等模型走此通道。
 */
async function dashScopeAsyncGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  apiBase: string
): Promise<GeneratedImage> {
  const base = apiBase.replace(/\/+$/, "")
  const submit = await postJson(
    `${base}/services/aigc/text2image/image-synthesis`,
    {
      model: cfg.model,
      input: { prompt },
      parameters: { size: "1280*720", n: 1, prompt_extend: true, watermark: false },
    },
    cfg.apiKey,
    { "X-DashScope-Async": "enable" }
  )
  if (!submit.ok) {
    throw new Error(
      `生图失败（${submit.status}）：${(await readErrorDetail(submit)) || "请检查生图模型配置与密钥"}`
    )
  }
  const submitted = (await submit.json()) as { output?: { task_id?: string } }
  const taskId = submitted.output?.task_id
  if (!taskId) throw new Error("生图任务未返回 task_id")

  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    const poll = await fetch(`${base}/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: AbortSignal.timeout(GEN_TIMEOUT_MS),
    })
    if (!poll.ok) {
      throw new Error(`查询生图任务失败（${poll.status}）：${await readErrorDetail(poll)}`)
    }
    const task = (await poll.json()) as {
      output?: { task_status?: string; message?: string; results?: { url?: string }[] }
    }
    const status = task.output?.task_status
    if (status === "SUCCEEDED") {
      const url = task.output?.results?.[0]?.url
      if (!url) throw new Error("生图任务未返回图片")
      return downloadImage(url)
    }
    if (status === "FAILED" || status === "CANCELED") {
      throw new Error(
        `生图任务${status === "FAILED" ? "失败" : "已取消"}：${task.output?.message ?? "未知原因"}`
      )
    }
  }
  throw new Error("生图任务超时未完成")
}

/** 通义系：先同步接口，不被支持时回退异步任务通道。 */
async function dashScopeGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  apiBase: string
): Promise<GeneratedImage> {
  try {
    return await dashScopeSyncGenerate(prompt, cfg, apiBase)
  } catch (syncError) {
    try {
      return await dashScopeAsyncGenerate(prompt, cfg, apiBase)
    } catch (asyncError) {
      const syncMsg = syncError instanceof Error ? syncError.message : String(syncError)
      const asyncMsg = asyncError instanceof Error ? asyncError.message : String(asyncError)
      throw new Error(`${asyncMsg}（同步接口：${syncMsg}）`)
    }
  }
}
