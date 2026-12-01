/**
 * 通用文生图服务。
 *
 * 从 cover-gen.ts 抽出的 provider 适配层：OpenAI 兼容 /images/generations、
 * DashScope 同步 multimodal-generation 与异步 text2image 轮询。
 * 上游（封面生成、agent 的 generate_image 工具）只提供提示词与用途槽位，
 * 本模块负责选画幅、调接口、统一返回 base64。
 *
 * 配置严格来自 image_config（见 image-client），不再借文本模型的环境变量密钥。
 */

import { resolveImageConfig, type ImageModelConfig } from "./image-client"

/** 连接参数（与 ActiveModelConfig 同形，便于测试注入）。 */
export type ImageGenConfig = ImageModelConfig

export interface GeneratedImage {
  base64: string
  mimeType: string
}

/** 用途槽位：决定请求画幅；构图语义由提示词承担，尺寸取供应商通用支持值。 */
export type ImageSlot = "cover" | "hero" | "illustration" | "texture" | "article" | "test"

export interface SlotSpec {
  /** OpenAI 兼容接口用 x 分隔。 */
  openaiSize: string
  /** DashScope 用 * 分隔。 */
  dashScopeSize: string
  /** 硅基流动 Qwen-Image 只接受官方推荐档位（非任意宽高）。 */
  siliconFlowSize: string
  width: number
  height: number
}

export const SLOT_SPECS: Record<ImageSlot, SlotSpec> = {
  cover: {
    openaiSize: "1280x720", dashScopeSize: "1280*720", siliconFlowSize: "1664x928",
    width: 1280, height: 720,
  },
  article: {
    openaiSize: "1280x720", dashScopeSize: "1280*720", siliconFlowSize: "1664x928",
    width: 1280, height: 720,
  },
  hero: {
    openaiSize: "1536x1024", dashScopeSize: "1536*1024", siliconFlowSize: "1584x1056",
    width: 1536, height: 1024,
  },
  illustration: {
    openaiSize: "1024x1024", dashScopeSize: "1024*1024", siliconFlowSize: "1328x1328",
    width: 1024, height: 1024,
  },
  texture: {
    openaiSize: "1024x1024", dashScopeSize: "1024*1024", siliconFlowSize: "1328x1328",
    width: 1024, height: 1024,
  },
  test: {
    openaiSize: "512x512", dashScopeSize: "512*512", siliconFlowSize: "1328x1328",
    width: 512, height: 512,
  },
}

/** 读取生图模型配置：只认 image_config 生效项（环境变量不兜底）。 */
export async function resolveImageGenConfig(): Promise<ImageGenConfig> {
  return resolveImageConfig()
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

/** 下载生图服务回传的图片 URL，转成 base64，保证链接稳定（不依赖临时 URL）。 */
async function downloadImage(url: string): Promise<GeneratedImage> {
  const imgRes = await fetch(url, { signal: AbortSignal.timeout(GEN_TIMEOUT_MS) })
  if (!imgRes.ok) {
    throw new Error(`下载生成的图片失败（${imgRes.status}）`)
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

/** 按供应商接口出图，统一返回 base64。 */
export async function generateImage(input: {
  prompt: string
  slot?: ImageSlot
  config?: ImageGenConfig
}): Promise<GeneratedImage> {
  const cfg = input.config ?? (await resolveImageGenConfig())
  const spec = SLOT_SPECS[input.slot ?? "cover"]
  const host = baseUrlHost(cfg.baseUrl)
  if (host.endsWith("dashscope.aliyuncs.com")) {
    return dashScopeGenerate(input.prompt, cfg, "https://dashscope.aliyuncs.com/api/v1", spec)
  }
  if (host.endsWith("maas.aliyuncs.com")) {
    return dashScopeSyncGenerate(input.prompt, cfg, `${baseUrlOrigin(cfg.baseUrl)}/api/v1`, spec)
  }
  if (host.endsWith("api.siliconflow.cn")) {
    return siliconFlowGenerate(input.prompt, cfg, spec)
  }
  return openAIImagesGenerate(input.prompt, cfg, spec)
}

/**
 * 硅基流动 /images/generations：
 * 参数名是 image_size / batch_size（不是 OpenAI 的 size / n），
 * 且 Qwen-Image 只接受官方推荐档位，任意宽高会被拒绝。
 */
async function siliconFlowGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  spec: SlotSpec
): Promise<GeneratedImage> {
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/images/generations`
  const res = await postJson(
    endpoint,
    { model: cfg.model, prompt, image_size: spec.siliconFlowSize, batch_size: 1 },
    cfg.apiKey
  )
  if (!res.ok) {
    throw new Error(
      `生图失败（${res.status}）：${(await readErrorDetail(res)) || "请检查生图模型配置与密钥"}`
    )
  }

  let json: { data?: { b64_json?: string; url?: string }[] }
  try {
    json = (await res.json()) as typeof json
  } catch {
    throw new Error("生图接口返回了无法解析的响应")
  }

  const item = json.data?.[0]
  if (item?.b64_json) return { base64: item.b64_json, mimeType: "image/png" }
  if (item?.url) return downloadImage(item.url)
  throw new Error("生图接口未返回图片数据")
}

/** OpenAI 兼容 /images/generations，兼容 b64_json / url 两种返回形态。 */
async function openAIImagesGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  spec: SlotSpec
): Promise<GeneratedImage> {
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, "")}/images/generations`

  let res = await postJson(
    endpoint,
    { model: cfg.model, prompt, n: 1, size: spec.openaiSize },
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

/** DashScope 同步文生图（multimodal-generation/generation）。 */
async function dashScopeSyncGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  apiBase: string,
  spec: SlotSpec
): Promise<GeneratedImage> {
  const res = await postJson(
    `${apiBase.replace(/\/+$/, "")}/services/aigc/multimodal-generation/generation`,
    {
      model: cfg.model,
      input: { messages: [{ role: "user", content: [{ text: prompt }] }] },
      parameters: { size: spec.dashScopeSize, prompt_extend: true, watermark: false },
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

/** DashScope 异步文生图（text2image/image-synthesis + 任务轮询）。 */
async function dashScopeAsyncGenerate(
  prompt: string,
  cfg: ImageGenConfig,
  apiBase: string,
  spec: SlotSpec
): Promise<GeneratedImage> {
  const base = apiBase.replace(/\/+$/, "")
  const submit = await postJson(
    `${base}/services/aigc/text2image/image-synthesis`,
    {
      model: cfg.model,
      input: { prompt },
      parameters: { size: spec.dashScopeSize, n: 1, prompt_extend: true, watermark: false },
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
  apiBase: string,
  spec: SlotSpec
): Promise<GeneratedImage> {
  try {
    return await dashScopeSyncGenerate(prompt, cfg, apiBase, spec)
  } catch (syncError) {
    try {
      return await dashScopeAsyncGenerate(prompt, cfg, apiBase, spec)
    } catch (asyncError) {
      const syncMsg = syncError instanceof Error ? syncError.message : String(syncError)
      const asyncMsg = asyncError instanceof Error ? asyncError.message : String(asyncError)
      throw new Error(`${asyncMsg}（同步接口：${syncMsg}）`)
    }
  }
}
