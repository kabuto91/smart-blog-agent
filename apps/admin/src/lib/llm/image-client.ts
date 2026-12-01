/**
 * 生图模型的严格门控与连接参数。
 *
 * 与 vision-client 的区别：这里**只认 image_config 的生效配置**，
 * 绝不用 LLM_API_KEY / QWEN_API_KEY 兜底——否则只要配了文本模型密钥，
 * 「AI 配图」就会误判为可用。未配置时工具不绑定，提示词保持原有纯 CSS 规则。
 */

import { getActiveConfig, hasActiveApiKey, invalidateCache } from "./model-config"

export interface ImageModelConfig {
  baseUrl: string
  model: string
  apiKey: string
}

export function invalidateImageConfigCache(): void {
  invalidateCache("image")
}

/** 是否已配置可用的生图模型（数据库生效项且密钥非空）。 */
export async function isImageGenConfigured(): Promise<boolean> {
  return hasActiveApiKey("image")
}

/**
 * 读取生图连接参数：数据库生效项优先；baseUrl/model 有安全默认值，
 * apiKey 不设环境变量兜底（未配置时 isImageGenConfigured 返回 false）。
 */
export async function resolveImageConfig(): Promise<ImageModelConfig> {
  const config = await getActiveConfig("image")
  return {
    baseUrl: config?.baseUrl || "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: config?.model || "qwen-image",
    apiKey: config?.apiKey || "",
  }
}
