/**
 * 内置预设主题元数据（纯数据，无任何 Node.js / 数据库依赖，客户端可安全导入）。
 * HTML 源文件在同目录的 <id>/ 下，由 load.ts 在服务端读取。
 */

export interface PresetThemeMeta {
  /** 稳定标识，同时作为目录名与安装记录 key */
  id: string
  /** 对外展示名称（安装后 Theme.name 用此值，重名由 saveTheme 加 #N） */
  name: string
  /** 一句话风格描述 */
  description: string
  /** 风格标签（浅色/深色、单栏/双栏/多列等） */
  tags: string[]
}

export const PRESET_THEMES: PresetThemeMeta[] = [
  {
    id: "editorial-light",
    name: "晨刊 · 极简杂志",
    description: "米白衬线、大留白，像一份安静的独立杂志",
    tags: ["浅色", "单栏", "杂志", "衬线"],
  },
  {
    id: "dev-dark",
    name: "夜航 · 开发者",
    description: "深色面板与荧光青点缀，信息密度高的工程日志",
    tags: ["深色", "双栏", "技术", "高密度"],
  },
  {
    id: "craft-warm",
    name: "陶土 · 手作生活",
    description: "亚麻灰与陶土色、圆角卡片瀑布流，记录日常器物",
    tags: ["暖色", "多列", "生活", "瀑布流"],
  },
]

export const PRESET_THEME_IDS = PRESET_THEMES.map((p) => p.id)

export function findPresetTheme(id: string): PresetThemeMeta | undefined {
  return PRESET_THEMES.find((p) => p.id === id)
}
