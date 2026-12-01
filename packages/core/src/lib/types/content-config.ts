export interface TextField {
  type: "text"
  label: string
  value: string
  source?: "theme" | "global" | "readonly" | "reusable-text"
  globalKey?: string
  textKey?: string
}

export type DynamicFieldType =
  | "dynamic-articles"
  | "dynamic-categories"
  | "dynamic-tags"
  | "article-body"
  | "dynamic-list"

export type CustomListItem = Record<string, string>

export interface DynamicField {
  type: DynamicFieldType
  label: string
  itemTemplate: string
  fieldMapping: Record<string, string>
  items?: CustomListItem[]
}

/** 链接打开方式：缺省或 "_self" 为当前窗口；"_blank" 为新窗口。 */
export type LinkTarget = "_self" | "_blank"

export interface NavItem {
  label: string
  href: string
  /** 打开方式，默认当前窗口。缺省兼容存量配置。 */
  target?: LinkTarget
}

export interface NavField {
  type: "nav-list"
  label: string
  items: NavItem[]
  itemTemplate: string
}

export type ContentField = TextField | DynamicField | NavField

export interface ContentConfig {
  [key: string]: ContentField
}
