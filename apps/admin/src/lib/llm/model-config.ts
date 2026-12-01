/**
 * 模型配置共享服务层。
 *
 * 统一 LLMConfig / VisionConfig / ImageConfig 三类配置的 CRUD、激活、缓存与密钥掩码，
 * 供 API 路由与各模型客户端复用，避免多套对称逻辑各写一遍。
 *
 * 安全约定：
 * - 数据库中 apiKey 存密文（见 @smart-blog/core/lib/crypto）。
 * - getActiveConfig 返回明文，仅供构造 ChatOpenAI 使用，不对外暴露。
 * - listConfigs / toConfigView 返回掩码，绝不回传明文。
 */

import { prisma } from "@smart-blog/core/lib/db/client"
import { encrypt, decrypt } from "@smart-blog/core/lib/crypto"
import type { ModelConfigKind } from "./providers"

/** 生效配置的明文形态，供客户端构造 ChatOpenAI。 */
export interface ActiveModelConfig {
  baseUrl: string
  model: string
  apiKey: string
}

/** 对外展示的配置形态（apiKey 为掩码）。 */
export interface ModelConfigView {
  id: number
  name: string
  provider: string
  baseUrl: string
  model: string
  apiKeyMasked: string
  hasApiKey: boolean
  isActive: boolean
  updatedAt: string
}

/** 新增/更新入参。 */
export interface ModelConfigInput {
  name?: string
  provider?: string
  baseUrl?: string
  model?: string
  /** 明文密钥；更新时省略、空串或掩码均表示「保持原值」。 */
  apiKey?: string
}

interface ConfigRow {
  id: number
  name: string
  provider: string
  baseUrl: string
  model: string
  apiKey: string
  isActive: boolean
  updatedAt: Date
}

interface ConfigData {
  name: string
  provider: string
  baseUrl: string
  model: string
  apiKey: string
  isActive?: boolean
}

type ConfigPatch = Partial<ConfigData>

const MASK = "****"

/** 把密钥打码：保留前 4 后 4，中间用 **** 代替；短串只保留首尾各 1 位。 */
export function maskApiKey(key: string): string {
  if (!key) return ""
  if (key.length <= 8) return `${key.slice(0, 1)}${MASK}${key.slice(-1)}`
  return `${key.slice(0, 4)}${MASK}${key.slice(-4)}`
}

function isMasked(value: string): boolean {
  return value.includes(MASK)
}

// ---------------------------------------------------------------------------
// DB 访问辅助：每个函数内部按 kind 走三元分支。
// 不能直接把两个 Prisma delegate 组成联合后调用——它们的方法签名互不兼容。
// ---------------------------------------------------------------------------
function findActiveRow(kind: ModelConfigKind): Promise<ConfigRow | null> {
  return kind === "llm"
    ? prisma.lLMConfig.findFirst({ where: { isActive: true } })
    : kind === "vision"
      ? prisma.visionConfig.findFirst({ where: { isActive: true } })
      : prisma.imageConfig.findFirst({ where: { isActive: true } })
}

function findAllRows(kind: ModelConfigKind): Promise<ConfigRow[]> {
  return kind === "llm"
    ? prisma.lLMConfig.findMany({ orderBy: { id: "asc" } })
    : kind === "vision"
      ? prisma.visionConfig.findMany({ orderBy: { id: "asc" } })
      : prisma.imageConfig.findMany({ orderBy: { id: "asc" } })
}

function findRowById(kind: ModelConfigKind, id: number): Promise<ConfigRow | null> {
  return kind === "llm"
    ? prisma.lLMConfig.findUnique({ where: { id } })
    : kind === "vision"
      ? prisma.visionConfig.findUnique({ where: { id } })
      : prisma.imageConfig.findUnique({ where: { id } })
}

function findFirstRow(kind: ModelConfigKind): Promise<ConfigRow | null> {
  return kind === "llm"
    ? prisma.lLMConfig.findFirst({ orderBy: { id: "asc" } })
    : kind === "vision"
      ? prisma.visionConfig.findFirst({ orderBy: { id: "asc" } })
      : prisma.imageConfig.findFirst({ orderBy: { id: "asc" } })
}

function updateRow(
  kind: ModelConfigKind,
  id: number,
  data: ConfigPatch
): Promise<ConfigRow> {
  return kind === "llm"
    ? prisma.lLMConfig.update({ where: { id }, data })
    : kind === "vision"
      ? prisma.visionConfig.update({ where: { id }, data })
      : prisma.imageConfig.update({ where: { id }, data })
}

// ---------------------------------------------------------------------------
// 缓存：按类别隔离，仅缓存「当前生效配置的明文形态」。
// 任何写操作都会失效对应类别的缓存。
// ---------------------------------------------------------------------------
const activeCache: Partial<Record<ModelConfigKind, ActiveModelConfig>> = {}

export function invalidateCache(kind: ModelConfigKind): void {
  delete activeCache[kind]
}

/** 保留旧函数名，兼容既有调用方的缓存失效语义。 */
export function invalidateAllCache(): void {
  invalidateCache("llm")
  invalidateCache("vision")
  invalidateCache("image")
}

/** 读取当前生效配置的明文；无生效配置返回 null。 */
export async function getActiveConfig(
  kind: ModelConfigKind
): Promise<ActiveModelConfig | null> {
  if (activeCache[kind]) return activeCache[kind]!

  try {
    const config = await findActiveRow(kind)
    if (config) {
      activeCache[kind] = {
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey ? decrypt(config.apiKey) : "",
      }
      return activeCache[kind]!
    }
  } catch {
    // 表可能尚未建好（首次部署未迁移），走环境变量兜底。
  }
  return null
}

/** 是否已配置生效的密钥。 */
export async function hasActiveApiKey(kind: ModelConfigKind): Promise<boolean> {
  const config = await getActiveConfig(kind)
  return Boolean(config?.apiKey)
}

function toConfigView(config: ConfigRow): ModelConfigView {
  const plainKey = config.apiKey ? decrypt(config.apiKey) : ""
  return {
    id: config.id,
    name: config.name,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKeyMasked: maskApiKey(plainKey),
    hasApiKey: Boolean(plainKey),
    isActive: config.isActive,
    updatedAt: config.updatedAt.toISOString(),
  }
}

/** 列出某类别全部配置，按 id 升序，密钥打码。 */
export async function listConfigs(kind: ModelConfigKind): Promise<ModelConfigView[]> {
  const rows = await findAllRows(kind)
  return rows.map(toConfigView)
}

/** 取单条配置的打码视图。 */
export async function getConfigView(
  kind: ModelConfigKind,
  id: number
): Promise<ModelConfigView | null> {
  const row = await findRowById(kind, id)
  return row ? toConfigView(row) : null
}

/** 新增配置。setActive 为 true 时在同一事务内激活它。 */
export async function createConfig(
  kind: ModelConfigKind,
  input: ModelConfigInput,
  setActive = false
): Promise<ModelConfigView> {
  const data: ConfigData = {
    name: input.name?.trim() || "",
    provider: input.provider?.trim() || "custom",
    baseUrl: input.baseUrl?.trim() || "",
    model: input.model?.trim() || "",
    apiKey: input.apiKey ? encrypt(input.apiKey) : "",
  }

  const created = await prisma.$transaction(async (tx) => {
    if (kind === "llm") {
      if (setActive) {
        await tx.lLMConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
      }
      return tx.lLMConfig.create({ data: { ...data, isActive: setActive } })
    }
    if (kind === "vision") {
      if (setActive) {
        await tx.visionConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
      }
      return tx.visionConfig.create({ data: { ...data, isActive: setActive } })
    }
    if (setActive) {
      await tx.imageConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
    }
    return tx.imageConfig.create({ data: { ...data, isActive: setActive } })
  })

  invalidateCache(kind)
  return toConfigView(created)
}

/**
 * 更新配置。apiKey 省略 / 空串 / 掩码 -> 保持原值；传入新明文才覆盖。
 */
export async function updateConfig(
  kind: ModelConfigKind,
  id: number,
  input: ModelConfigInput
): Promise<ModelConfigView> {
  const existing = await findRowById(kind, id)
  if (!existing) throw new Error(`配置 #${id} 不存在`)

  const data: ConfigPatch = {}
  if (input.name !== undefined) data.name = input.name.trim()
  if (input.provider !== undefined) data.provider = input.provider.trim() || "custom"
  if (input.baseUrl !== undefined) data.baseUrl = input.baseUrl.trim()
  if (input.model !== undefined) data.model = input.model.trim()
  if (
    input.apiKey !== undefined &&
    input.apiKey !== "" &&
    !isMasked(input.apiKey)
  ) {
    data.apiKey = encrypt(input.apiKey)
  }

  const updated = await updateRow(kind, id, data)
  invalidateCache(kind)
  return toConfigView(updated)
}

/**
 * 删除配置。若删除的是生效项，自动把剩余第一条设为生效（无剩余则留空，回退环境变量）。
 */
export async function deleteConfig(
  kind: ModelConfigKind,
  id: number
): Promise<void> {
  const target = await findRowById(kind, id)
  if (!target) return

  await prisma.$transaction(async (tx) => {
    if (kind === "llm") {
      await tx.lLMConfig.delete({ where: { id } })
      if (target.isActive) {
        const first = await tx.lLMConfig.findFirst({ orderBy: { id: "asc" } })
        if (first) await tx.lLMConfig.update({ where: { id: first.id }, data: { isActive: true } })
      }
    } else if (kind === "vision") {
      await tx.visionConfig.delete({ where: { id } })
      if (target.isActive) {
        const first = await tx.visionConfig.findFirst({ orderBy: { id: "asc" } })
        if (first) await tx.visionConfig.update({ where: { id: first.id }, data: { isActive: true } })
      }
    } else {
      await tx.imageConfig.delete({ where: { id } })
      if (target.isActive) {
        const first = await tx.imageConfig.findFirst({ orderBy: { id: "asc" } })
        if (first) await tx.imageConfig.update({ where: { id: first.id }, data: { isActive: true } })
      }
    }
  })
  invalidateCache(kind)
}

/** 激活指定配置；事务内先清空其它项的生效标记。 */
export async function activateConfig(
  kind: ModelConfigKind,
  id: number
): Promise<ModelConfigView> {
  const updated = await prisma.$transaction(async (tx) => {
    if (kind === "llm") {
      const target = await tx.lLMConfig.findUnique({ where: { id } })
      if (!target) throw new Error(`配置 #${id} 不存在`)
      await tx.lLMConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
      return tx.lLMConfig.update({ where: { id }, data: { isActive: true } })
    }
    if (kind === "vision") {
      const target = await tx.visionConfig.findUnique({ where: { id } })
      if (!target) throw new Error(`配置 #${id} 不存在`)
      await tx.visionConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
      return tx.visionConfig.update({ where: { id }, data: { isActive: true } })
    }
    const target = await tx.imageConfig.findUnique({ where: { id } })
    if (!target) throw new Error(`配置 #${id} 不存在`)
    await tx.imageConfig.updateMany({ where: { isActive: true }, data: { isActive: false } })
    return tx.imageConfig.update({ where: { id }, data: { isActive: true } })
  })
  invalidateCache(kind)
  return toConfigView(updated)
}
