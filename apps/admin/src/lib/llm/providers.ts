/**
 * 供应商预设元数据。
 *
 * 这里只提供「便利默认值」——选中供应商时自动填充 Base URL 与候选模型名，
 * 模型候选不是白名单：UI 用可自由输入的 list 控件，用户可填任意 OpenAI 兼容模型。
 *
 * 判断能否接入的唯一标准：文本模型看 OpenAI 兼容的 /chat/completions 接口，
 * 生图模型看 /images/generations 接口；底层 ChatOpenAI / fetch 不关心具体供应商。
 *
 * 三类配置互斥：llm=文本生成，vision=参考图视觉理解，image=文生图。
 */

/** 配置类别：文本大模型 / 参考图视觉模型 / 生图模型。 */
export type ModelConfigKind = "llm" | "vision" | "image"

export interface ProviderPreset {
  /** 供应商标识，写入配置记录，仅用于 UI 展示与回显预设。 */
  id: string
  /** 展示名称。 */
  label: string
  /** 默认 Base URL；custom 为空，要求用户填写。 */
  baseUrl: string
  /** 候选模型名（可自由编辑）。 */
  models: string[]
  /** 是否支持 function calling / 工具调用。主题、URL 生成等节点依赖此能力。 */
  supportsTools: boolean
  /** 是否为多模态（图像理解）模型。 */
  supportsVision: boolean
  /** 该供应商 API Key 的常见前缀，用于 UI 提示（非校验）。 */
  keyHint?: string
}

/** 文本大模型供应商预设。 */
export const LLM_PROVIDERS: ProviderPreset[] = [
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-max", "qwen3-max", "qwen3-235b-a22b"],
    supportsTools: true,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    models: ["deepseek-chat", "deepseek-reasoner"],
    supportsTools: true,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "moonshot",
    label: "Kimi (Moonshot)",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["moonshot-v1-8k", "moonshot-v1-32k", "kimi-k2"],
    supportsTools: true,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4-plus", "glm-4.6", "glm-4.5-air"],
    supportsTools: true,
    supportsVision: false,
  },
  {
    id: "minimax",
    label: "MiniMax",
    baseUrl: "https://api.minimaxi.com/v1",
    models: ["MiniMax-M2", "MiniMax-Text-01"],
    supportsTools: true,
    supportsVision: false,
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: [],
    supportsTools: true,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o", "gpt-4o-mini", "gpt-5"],
    supportsTools: true,
    supportsVision: true,
    keyHint: "sk-",
  },
  {
    id: "custom",
    label: "自定义 (OpenAI 兼容)",
    baseUrl: "",
    models: [],
    supportsTools: true,
    supportsVision: false,
  },
]

/** 参考图视觉模型预设：仅多模态理解模型（chat/completions），不含文生图模型。 */
export const VISION_PROVIDERS: ProviderPreset[] = [
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-vl-max", "qwen3-vl-plus"],
    supportsTools: false,
    supportsVision: true,
    keyHint: "sk-",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4.5v", "glm-4v-plus"],
    supportsTools: false,
    supportsVision: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o", "gpt-4o-mini"],
    supportsTools: true,
    supportsVision: true,
    keyHint: "sk-",
  },
  {
    id: "custom",
    label: "自定义 (OpenAI 兼容)",
    baseUrl: "",
    models: [],
    supportsTools: false,
    supportsVision: true,
  },
]

/** 生图模型预设：仅文生图模型（/images/generations 或厂商原生生图接口）。 */
export const IMAGE_PROVIDERS: ProviderPreset[] = [
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-image", "wanx2.1-t2i-turbo"],
    supportsTools: false,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["Qwen/Qwen-Image", "Kwai-Kolors/Kolors"],
    supportsTools: false,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["cogview-4"],
    supportsTools: false,
    supportsVision: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-image-1", "dall-e-3"],
    supportsTools: false,
    supportsVision: false,
    keyHint: "sk-",
  },
  {
    id: "custom",
    label: "自定义 (OpenAI 兼容)",
    baseUrl: "",
    models: [],
    supportsTools: false,
    supportsVision: false,
  },
]

/** 按类别取对应预设列表。 */
export function getProviders(kind: ModelConfigKind): ProviderPreset[] {
  return kind === "llm"
    ? LLM_PROVIDERS
    : kind === "vision"
      ? VISION_PROVIDERS
      : IMAGE_PROVIDERS
}

/** 在预设中按 id 查找；找不到返回 undefined（自定义或历史遗留值）。 */
export function findProvider(
  kind: ModelConfigKind,
  id: string
): ProviderPreset | undefined {
  return getProviders(kind).find((p) => p.id === id)
}

/** 供应商展示名；未知 id 原样返回，空值回退为「自定义」。 */
export function providerLabel(kind: ModelConfigKind, id: string): string {
  if (!id) return "自定义"
  return findProvider(kind, id)?.label ?? id
}
