import { prisma } from "./db/client"
import { encrypt, decrypt } from "./crypto"
import { readSiteStats } from "./db/stats"
import { EDITABLE_KEYS, STAT_KEYS, STAT_FIELDS } from "./field-registry"

/** 归一化可复用文本库（仅保留字符串值）。 */
export function normalizeLib(raw: unknown): Record<string, string> {
  const lib: Record<string, string> = {}
  if (!raw || typeof raw !== "object") return lib
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") lib[key] = value
  }
  return lib
}

export interface SiteConfigBundle {
  /** 全局可编辑字段 + 统计字段 */
  config: Record<string, string>
  /** 站点级可复用文本库 */
  reusableTexts: Record<string, string>
}

/**
 * 一次性读取前台渲染所需的站点配置：`site_config` 行（全局字段 + 可复用文本库）
 * 与 `site_stats` 行（统计字段）。只读、不写库，供渲染路径复用，
 * 避免 getSiteConfig 与 getReusableTexts 分别重复查询同一行。
 */
export async function getSiteConfigBundle(): Promise<SiteConfigBundle> {
  const config: Record<string, string> = {}
  for (const key of EDITABLE_KEYS) {
    config[key] = ""
  }
  let reusableTexts: Record<string, string> = {}

  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    if (row?.config) {
      const saved = JSON.parse(row.config)
      for (const key of Object.keys(saved)) {
        if (EDITABLE_KEYS.has(key)) {
          config[key] = saved[key]
        }
      }
    }
    if (row?.textLibrary) {
      reusableTexts = normalizeLib(JSON.parse(row.textLibrary))
    }
  } catch {
    // table may not exist yet
  }

  const stats = await readSiteStats()
  for (const key of STAT_KEYS) {
    config[key] = String(stats[STAT_FIELDS[key].statKey])
  }

  return { config, reusableTexts }
}

export async function getSiteConfig(): Promise<Record<string, string>> {
  return (await getSiteConfigBundle()).config
}

/**
 * 保存可编辑站点字段。只覆盖 EDITABLE_KEYS 范围内的键，
 * 其余键（featuredArticleIds / userProfile / juejinToken / installedPresets 等
 * 由各自 save* 函数管理的元数据）原样保留——否则保存一次站点设置就会把它们清空。
 */
export async function updateSiteConfig(
  config: Record<string, string>
): Promise<void> {
  let merged: Record<string, unknown> = {}
  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    if (row?.config) merged = JSON.parse(row.config) as Record<string, unknown>
  } catch {
    // table may not exist yet
  }
  for (const key of EDITABLE_KEYS) {
    if (config[key] !== undefined) merged[key] = config[key]
  }
  await prisma.siteConfig.upsert({
    where: { id: 1 },
    create: { id: 1, config: JSON.stringify(merged) },
    update: { config: JSON.stringify(merged) },
  })
}

/** site_config.config 中精选文章 ID 列表（string[]）的键。刻意不进 EDITABLE_KEYS，避免污染站点设置文本表单。 */
export const FEATURED_ARTICLES_KEY = "featuredArticleIds"

/** 读取后台配置的精选文章 ID 列表（按保存顺序）。 */
export async function getFeaturedArticleIds(): Promise<string[]> {
  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    const raw = row?.config
      ? (JSON.parse(row.config)[FEATURED_ARTICLES_KEY] as unknown)
      : undefined
    if (Array.isArray(raw)) return [...new Set(raw)].filter((x) => typeof x === "string")
  } catch {
    // table may not exist yet
  }
  return []
}

/** 保存精选文章 ID 列表（合并写入 site_config.config，不影响其它字段）。 */
export async function saveFeaturedArticleIds(ids: string[]): Promise<void> {
  const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
  const current = row?.config ? (JSON.parse(row.config) as Record<string, unknown>) : {}
  current[FEATURED_ARTICLES_KEY] = [...new Set(ids)]
  await prisma.siteConfig.upsert({
    where: { id: 1 },
    create: { id: 1, config: JSON.stringify(current) },
    update: { config: JSON.stringify(current) },
  })
}

/**
 * site_config.config 中已安装预设主题的映射（presetId → themeId）。
 * 存 themeId 而非布尔：删除主题后 GET 时查不到该 id，角标自动失效。
 * 刻意不进 EDITABLE_KEYS，避免污染站点设置文本表单。
 */
export const INSTALLED_PRESETS_KEY = "installedPresets"

export type InstalledPresets = Record<string, string>

/** 读取已安装预设主题映射（presetId → themeId）。 */
export async function getInstalledPresets(): Promise<InstalledPresets> {
  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    const raw = row?.config
      ? (JSON.parse(row.config)[INSTALLED_PRESETS_KEY] as unknown)
      : undefined
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const result: InstalledPresets = {}
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "string") result[k] = v
      }
      return result
    }
  } catch {
    // table may not exist yet
  }
  return {}
}

/** 记录一个预设主题已安装（合并写入，不影响其它字段）。 */
export async function saveInstalledPreset(
  presetId: string,
  themeId: string
): Promise<void> {
  const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
  const current = row?.config
    ? (JSON.parse(row.config) as Record<string, unknown>)
    : {}
  const presets = current[INSTALLED_PRESETS_KEY]
  const mapping: InstalledPresets =
    presets && typeof presets === "object" && !Array.isArray(presets)
      ? Object.fromEntries(
          Object.entries(presets).filter(([, v]) => typeof v === "string")
        )
      : {}
  mapping[presetId] = themeId
  current[INSTALLED_PRESETS_KEY] = mapping
  await prisma.siteConfig.upsert({
    where: { id: 1 },
    create: { id: 1, config: JSON.stringify(current) },
    update: { config: JSON.stringify(current) },
  })
}

/** site_config.config 中用户画像文本的键。刻意不进 EDITABLE_KEYS，避免污染站点设置文本表单。 */
export const USER_PROFILE_KEY = "userProfile"

/** site_config.config 中「生成时注入用户画像」开关的键。 */
export const USER_PROFILE_ENABLED_KEY = "userProfileEnabled"

/** 读取用户画像文本与注入开关。 */
export async function getUserProfile(): Promise<{
  profile: string
  enabled: boolean
}> {
  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    const raw = row?.config
      ? (JSON.parse(row.config) as Record<string, unknown>)
      : {}
    return {
      profile: typeof raw[USER_PROFILE_KEY] === "string" ? raw[USER_PROFILE_KEY] : "",
      enabled: raw[USER_PROFILE_ENABLED_KEY] !== false,
    }
  } catch {
    // table may not exist yet
  }
  return { profile: "", enabled: true }
}

/** 保存用户画像文本与注入开关（合并写入 site_config.config，不影响其它字段）。 */
export async function saveUserProfile(
  profile: string,
  enabled: boolean
): Promise<void> {
  const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
  const current = row?.config ? (JSON.parse(row.config) as Record<string, unknown>) : {}
  current[USER_PROFILE_KEY] = profile
  current[USER_PROFILE_ENABLED_KEY] = enabled
  await prisma.siteConfig.upsert({
    where: { id: 1 },
    create: { id: 1, config: JSON.stringify(current) },
    update: { config: JSON.stringify(current) },
  })
}

export { EDITABLE_KEYS }

/** site_config.config 中掘金登录 Cookie 字符串的键。刻意不进 EDITABLE_KEYS，避免污染站点设置文本表单。 */
export const JUJIN_TOKEN_KEY = "juejinToken"

/** 读取掘金登录 Cookie 字符串（解密）。 */
export async function getJuejinToken(): Promise<string> {
  try {
    const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
    const raw = row?.config
      ? (JSON.parse(row.config) as Record<string, unknown>)
      : {}
    const stored = raw[JUJIN_TOKEN_KEY]
    if (typeof stored === "string" && stored) {
      try {
        return decrypt(stored)
      } catch {
        return ""
      }
    }
  } catch {
    // table may not exist yet
  }
  return ""
}

/** 保存掘金登录 Cookie 字符串（加密写入 site_config.config，不影响其它字段）。传空串则清除。 */
export async function saveJuejinToken(token: string): Promise<void> {
  const row = await prisma.siteConfig.findUnique({ where: { id: 1 } })
  const current = row?.config ? (JSON.parse(row.config) as Record<string, unknown>) : {}
  if (token) {
    current[JUJIN_TOKEN_KEY] = encrypt(token)
  } else {
    delete current[JUJIN_TOKEN_KEY]
  }
  await prisma.siteConfig.upsert({
    where: { id: 1 },
    create: { id: 1, config: JSON.stringify(current) },
    update: { config: JSON.stringify(current) },
  })
}
