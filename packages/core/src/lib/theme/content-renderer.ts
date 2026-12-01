import { JSDOM } from "jsdom"
import type { ContentConfig, DynamicField, NavField, TextField, LinkTarget } from "../types/content-config"
import { FIELD_DEFINITIONS } from "../field-registry"
import { isBrandElement } from "./content-extractor"

export interface ArticleData {
  id: string | number
  title: string
  excerpt: string
  date: string
  category?: string
  slug: string
  contentHtml?: string
  tags?: string[]
  /** 带 slug 的标签列表（详情页渲染「文章标签区」用，需要真实链接） */
  tagList?: TagData[]
  /** 封面图 URL，无封面时为空字符串 */
  cover?: string
}

export interface CategoryData {
  id: string | number
  name: string
  slug: string
  count?: number
}

export interface TagData {
  id: string | number
  name: string
  slug: string
}

export interface PaginationData {
  page: number
  totalPages: number
  basePath: string
}

export interface DynamicData {
  articles?: ArticleData[]
  /** 后台精选文章（data-content="featured-articles" 区块专用），按配置顺序。 */
  featuredArticles?: ArticleData[]
  categories?: CategoryData[]
  tags?: TagData[]
  pagination?: PaginationData
  /**
   * 显式页面类型提示。首页也可能携带 pagination（文章流翻页），
   * 仅凭 pagination 推断会误判成 list，因此允许调用方声明真实页面类型。
   */
  pageType?: PageType
}

/** 「精选文章」区块对应的 data-content key。 */
export const FEATURED_LIST_KEY = "featured-articles"

export interface RenderOptions {
  /**
   * 拆分式主题渲染：页面正文已按类型独立成片段（由生成管线负责剪枝），
   * 渲染时不再运行按 data-page-type / hero 正则猜测的启发式剪枝，
   * 避免误删正文内容造成与骨架样式冲突。
   */
  pageSpecific?: boolean
}

export function renderContent(
  htmlTemplate: string,
  contentConfig: ContentConfig,
  dynamicData?: DynamicData,
  siteConfig?: Record<string, string>,
  options?: RenderOptions,
  reusableTexts?: Record<string, string>
): string {
  const dom = new JSDOM(htmlTemplate)
  const doc = dom.window.document

  const fields = { ...contentConfig }
  augmentGlobalFields(doc, fields, siteConfig)
  // 兼容旧模板语法（{blog-title} 之类），让存量主题的导航品牌区也能显示真实站名
  renderLegacyPlaceholders(doc, siteConfig)

  for (const [key, field] of Object.entries(fields)) {
    // 分页容器统一由 syncPagination 按真实页码数据渲染，
    // 不能走 nav-list/静态字段路径（会把模板里的当前页 span 覆盖成死链样本项）
    if (isPaginationKey(key)) continue
    if (field.type === "text") {
      const value = resolveTextValue(field, siteConfig, reusableTexts)
      // 统计字段（只读）：只替换数字、保留「收录文章 42 篇」这类文案
      renderTextField(doc, key, value, {
        keepLabel: field.source === "readonly",
      })
    } else if (
      field.type.startsWith("dynamic-") ||
      field.type === "article-body"
    ) {
      renderDynamicField(doc, key, field as DynamicField, dynamicData)
    } else if (field.type === "nav-list") {
      renderNavField(doc, key, field as NavField)
    }
  }

  const pageType = resolvePageType(dynamicData)

  for (const el of Array.from(doc.querySelectorAll("[data-route]"))) {
    el.remove()
  }

  if (!options?.pageSpecific) {
    prunePageRegions(doc, pageType)

    if (pageType === "detail") {
      pruneDetailPage(doc)
    }

    if (pageType === "list" || pageType === "detail") {
      pruneHomeSections(doc)
    }
  }

  ensureMultipleAvatarPlaces(doc, siteConfig?.["author-avatar"])
  applyAvatarOverflow(doc, siteConfig?.["author-avatar"])
  fillGradientAvatarPlaceholders(doc, siteConfig?.["author-avatar"])
  ensureSingleAuthorAvatar(doc)

  renderStaticTaxonomyLists(doc, dynamicData)
  renderStaticArchiveList(doc, dynamicData)
  // 详情页「文章标签区」兜底：静态文本形态的标签组改用文章真实标签
  normalizeDetailArticleTags(doc, dynamicData?.articles?.[0])

  // 分页统一在所有动态区渲染完成后应用（替换模板静态占位 / 去重 / 补齐）
  syncPagination(doc, dynamicData, pageType)

  return dom.serialize()
}

export type PageType = "home" | "list" | "detail"

export function resolvePageType(dynamicData?: DynamicData): PageType {
  // 调用方可显式声明页面类型（首页也可能带分页，不能只看 pagination 猜）
  if (dynamicData?.pageType) return dynamicData.pageType
  if (dynamicData?.articles?.[0]?.contentHtml) return "detail"
  if (dynamicData?.pagination) return "list"
  return "home"
}

function pageTypesOf(el: Element): string[] {
  return (el.getAttribute("data-page-type") ?? "")
    .split(/\s+/)
    .filter(Boolean)
}

export function prunePageRegions(doc: Document, pageType: PageType): void {  for (const el of Array.from(doc.querySelectorAll("[data-page-type]"))) {
    const types = pageTypesOf(el)
    if (types.length > 0 && !types.includes(pageType)) {
      el.remove()
    }
  }

  if (pageType !== "home") {
    for (const el of Array.from(doc.querySelectorAll("[data-home-only]"))) {
      el.remove()
    }
  }
}

const HOME_SECTION_CLASS_RE = /(^|[\s_\-])(hero|banner|intro)([\s_\-])?/i
const ARCHIVE_CTA_RE = /(更多文章|查看全部|查看所有|全部文章|全部博文|查看更多)/
const RECENT_HEADING_RE = /(近期文章|最新文章|最近文章|最新发布)/

export function pruneHomeSections(doc: Document): void {
  for (const el of Array.from(
    doc.querySelectorAll("section, div, aside, header")
  )) {
    if (el.hasAttribute("data-page-type")) continue
    const tag = el.tagName.toLowerCase()
    if (tag === "header") continue
    const cls = el.getAttribute("class") ?? ""
    const id = el.getAttribute("id") ?? ""
    if (!HOME_SECTION_CLASS_RE.test(cls) && !HOME_SECTION_CLASS_RE.test(id)) {
      continue
    }
    if (isInside(el, "nav") || isInside(el, "footer")) continue
    if (el.querySelector('[data-content-type="dynamic-articles"]')) continue
    if (el.querySelector("[data-content]")) continue
    el.remove()
  }

  for (const a of Array.from(doc.querySelectorAll("a"))) {
    const href = a.getAttribute("href") ?? ""
    const isArchiveLink =
      href === "/blog/archive" ||
      href === "/archive" ||
      href.endsWith("/blog/archive") ||
      href.endsWith("/archive")
    if (!isArchiveLink) continue
    if (!ARCHIVE_CTA_RE.test(a.textContent ?? "")) continue
    if (isInside(a, "nav") || isInside(a, "footer")) continue
    removeWithEmptyWrapper(a)
  }

  const listContainer = doc.querySelector(
    '[data-content-type="dynamic-articles"]'
  )
  if (listContainer) {
    let parent = listContainer.parentElement
    while (
      parent &&
      parent.tagName.toLowerCase() !== "body" &&
      parent.tagName.toLowerCase() !== "html"
    ) {
      const heading = findRecentHeading(parent)
      if (heading) removeWithEmptyWrapper(heading)
      parent = parent.parentElement
    }
  }
}

function findRecentHeading(parent: Element): Element | null {
  for (const child of Array.from(parent.children) as Element[]) {
    if (child.hasAttribute("data-page-type")) continue
    if (child.querySelector("[data-content]")) continue
    const text = child.textContent ?? ""
    if (!RECENT_HEADING_RE.test(text)) continue
    const heading = findHeadingLike(child)
    if (heading) return heading
  }
  return null
}

function findHeadingLike(root: Element): Element | null {
  const tag = root.tagName.toLowerCase()
  const cls = root.getAttribute("class") ?? ""
  const id = root.getAttribute("id") ?? ""
  const selfLike =
    /^h[1-6]$/.test(tag) ||
    /(label|title|heading)/i.test(cls) ||
    /(label|title|heading)/i.test(id)
  if (selfLike) return root
  return (
    root.querySelector(
      "h1,h2,h3,h4,h5,h6,[class*='label'],[class*='title'],[class*='heading']"
    ) ?? null
  )
}

function isInside(el: Element, selector: string): boolean {
  return !!el.closest(selector)
}

function removeWithEmptyWrapper(el: Element): void {
  let node: Element | null = el
  while (node) {
    const parent: Element | null = node.parentElement
    node.remove()
    if (!parent) break
    if (parent.hasAttribute("data-content")) break
    const tag = parent.tagName.toLowerCase()
    if (tag === "body" || tag === "html") break
    if (parent.children.length > 0) break
    if ((parent.textContent ?? "").trim() !== "") break
    node = parent
  }
}

/**
 * 移除封面图块：删除 img，若其父容器已无其他元素与文字（纯包裹），
 * 则连同空容器一并移除，避免留下高度占位；a/ul/ol 等结构容器不删除。
 */
function removeCoverBlock(el: Element): void {
  let node: Element | null =
    el.tagName.toLowerCase() === "img" ? el : el.querySelector("img")
  while (node) {
    const parent: Element | null = node.parentElement
    node.remove()
    if (!parent) break
    const tag = parent.tagName.toLowerCase()
    if (tag === "body" || tag === "html") break
    if (tag === "a" || tag === "ul" || tag === "ol") break
    if (parent.hasAttribute("data-content")) break
    if (parent.children.length > 0) break
    if ((parent.textContent ?? "").trim() !== "") break
    node = parent
  }
}

function isChromeElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag === "header" || tag === "footer" || tag === "nav") return true
  return pageTypesOf(el).includes("detail")
}

export function pruneDetailPage(doc: Document): void {
  const bodyEl = doc.querySelector('[data-content="article-body"]')
  if (!bodyEl) return

  for (const aside of Array.from(doc.querySelectorAll("aside"))) {
    if (!isChromeElement(aside)) aside.remove()
  }

  let node: Element | null = bodyEl
  while (node && node.parentElement) {
    const parent: Element = node.parentElement as Element
    const tag = parent.tagName.toLowerCase()
    if (tag === "body" || tag === "html") break
    for (const child of Array.from(parent.children) as Element[]) {
      if (child !== node && !isChromeElement(child) && !child.hasAttribute("data-content")) child.remove()
    }
    node = parent
  }
}

export function ensureAvatarOverflow(html: string): string {
  const dom = new JSDOM(html)
  applyAvatarOverflow(dom.window.document)
  return dom.serialize()
}

/**
 * 兜底：确保页面正文区域（[data-page-host]）中至少有一处头像显示。
 * 导航栏的头像由骨架/SKELETON_SYSTEM_PROMPT 保证，但页面正文区域（hero/作者简介/文章底部）
 * 的头像依赖 LLM 生成，不一定存在。此函数在渲染完成后检测正文区域，
 * 若无任何头像标记则自动注入，保证所有页面都至少显示作者头像。
 *
 * 只负责「正文区补一个头像」，绝不改动 nav/header/footer 里的站点级头像：
 * 布局是全站共用的，页面正文的内容不能反过来决定导航栏长什么样。
 */
export function ensureMultipleAvatarPlaces(doc: Document, avatarUrl?: string): void {
  if (!avatarUrl) return

  const host = doc.querySelector<HTMLElement>("[data-page-host]")
  if (!host) return

  // 与 ensureSingleAuthorAvatar 共用同一套头像识别口径，避免出现
  // 「宽口径判定已有头像、窄口径却不参与去重」的中间态。
  if (collectAvatarUnits(host).length > 0) return

  // 按优先级寻找注入位置：<aside> > 含 author/bio/sidebar 的容器 > 正文首部
  // 注意用 querySelectorAll 遍历全部候选：querySelector 只取第一个匹配，
  // 若首个匹配是 .grid-sidebar 等布局容器被过滤后，需要能回退到真正的 .sidebar。
  const aside = host.querySelector("aside")
  const authorContainers = Array.from(
    host.querySelectorAll<HTMLElement>(
      "[class*='author'], [class*='bio'], [class*='sidebar'], [class*='widget'], [class*='about']"
    )
  )
  const target = (
    [aside, ...authorContainers].filter(
      (el): el is HTMLElement => !!el
    ) as HTMLElement[]
  )
    // 布局包装容器（如 .grid-sidebar / .content-with-sidebar）承载文章列表，
    // 不是作者信息容器；[class*='sidebar'] 子串会误匹配它们，注入头像会破坏双栏布局
    .filter((el) => !isArticleListHost(el))
    .find((el) => containerHasTextBesidesAvatar(el))

  const avatarHtml = `<img class="avatar" src="${avatarUrl}" alt="作者头像" style="width:64px;height:64px;border-radius:50%;object-fit:cover;overflow:hidden;">`

  // 仅当作者信息容器内已有可读文字（姓名/简介）时才注入头像，
  // 避免出现「只有头像、没有文字」的孤立区块。
  // 若正文没有任何可承载作者信息的容器，则不再强行在正文顶部插入裸头像。
  if (target) {
    target.insertAdjacentHTML("afterbegin", avatarHtml)
  }
}

/** 判定元素是否为承载文章列表的布局包装容器（如 .grid-sidebar / .content-with-sidebar）。 */
function isArticleListHost(el: Element): boolean {
  return !!el.querySelector('[data-content-type="dynamic-articles"]')
}

/**
 * 判断容器内（除头像元素外）是否还有可读文字，
 * 避免把头像注入到空容器后形成孤立头像块。
 */
function containerHasTextBesidesAvatar(el: Element): boolean {
  const clone = el.cloneNode(true) as Element
  for (const avatar of Array.from(
    clone.querySelectorAll(
      "img.avatar, img[class*='avatar'], [class*='avatar']"
    )
  )) {
    avatar.remove()
  }
  return (clone.textContent ?? "").replace(/\s/g, "").length > 0
}

const AUTHOR_AREA_RE = /(author|bio|about|sidebar|widget|intro|profile)/i

/** 判断元素是否位于作者/简介相关容器内（用于挑选应保留的头像）。 */
function hasAuthorAncestor(el: Element): boolean {
  let node: Element | null = el
  while (node) {
    const cls = node.getAttribute("class") ?? ""
    const id = node.getAttribute("id") ?? ""
    if (AUTHOR_AREA_RE.test(cls) || AUTHOR_AREA_RE.test(id)) return true
    node = node.parentElement
  }
  return false
}

/**
 * 站点级 chrome：由布局统一提供，全站所有页面共用同一份。
 * 任何以页面正文为依据的头像处理都不得改动这些区域，否则同一份布局
 * 会因为各页面正文里有没有头像而渲染出不同的导航栏。
 */
const SITE_CHROME_SELECTOR = "nav, header, footer"

/**
 * 头像识别口径（唯一来源）——「正文是否已有头像」与「去重」共用。
 *
 * LLM 生成的写法不统一：显式 data-content 标记、img.avatar、
 * .avatar 容器包 img、data-map="author-avatar" 的图片，都必须归为同一类。
 * 旧实现两处口径不同（检测宽松、去重只认 img.avatar / data-content），
 * 导致 <div class="avatar"><img data-map="author-avatar"></div> 这类写法
 * 被判定为「已有头像」却不参与去重，页面之间导航表现分叉。
 */
const AVATAR_MARKER_SELECTOR = [
  '[data-content="author-avatar"]',
  '[data-map="author-avatar"]',
  "img.avatar",
  'img[class*="avatar"]',
  '[class*="avatar"]',
].join(",")

/**
 * 收集作用域内的「头像单元」：每个视觉头像只返回一个可删除的承载元素。
 * - img / 带显式标记的元素 → 自身；
 * - .avatar 容器 → 内部 img（保留容器本身的圆角/边框样式，只摘多余图片）；
 * - 容器与其内部 img 同时命中时只计一次。
 */
function collectAvatarUnits(root: ParentNode): Element[] {
  const units: Element[] = []
  for (const el of Array.from(
    root.querySelectorAll<HTMLElement>(AVATAR_MARKER_SELECTOR)
  )) {
    if (units.some((u) => u !== el && u.contains(el))) continue
    const isImage = el.tagName.toLowerCase() === "img"
    const isMarked =
      el.hasAttribute("data-content") || el.hasAttribute("data-map")
    const unit = isImage || isMarked ? el : el.querySelector("img") ?? el
    if (!units.includes(unit)) units.push(unit)
  }
  return units
}

/**
 * 渲染兜底：保证「正文区」的作者头像只出现 1 个，消除 hero/作者区多处重复。
 *
 * 【作用域契约】导航/页头/页脚是布局提供的站点级 chrome，绝不参与去重：
 * 旧实现在整篇文档范围内只保留一个头像，且优先保留正文作者区，于是正文
 * 有作者卡的首页会把导航头像删掉、没有作者卡的列表页却保留 —— 同一份
 * 导航栏在不同页面长得不一样。现在只在 [data-page-host] 内去重（无 host
 * 的旧模板退化为排除 chrome 的文档范围），并对 chrome 再做一次硬保护。
 */
export function ensureSingleAuthorAvatar(doc: Document): void {
  const scope: ParentNode =
    doc.querySelector<HTMLElement>("[data-page-host]") ?? doc.body
  const avatars = collectAvatarUnits(scope).filter(
    (el) => el.closest(SITE_CHROME_SELECTOR) === null
  )
  if (avatars.length <= 1) return

  const keeper = avatars.find((el) => hasAuthorAncestor(el)) ?? avatars[0]
  for (const el of avatars) {
    if (el !== keeper) el.remove()
  }
}

/**
 * 静态分类/标签列表兜底：LLM 生成的主题常在同一个容器（如 <ul class="tag-list">）
 * 里硬编码混合的标签与分类链接（<a href="/blog/tag/xxx">、<a href="/blog/category/xxx">），
 * 且未标记 data-content-type="dynamic-tags"/"dynamic-categories"，导致后台维护的分类/标签无法注入。
 * 此处识别这类"未标记的分类/标签链接列表"，用数据库分类/标签逐项重建列表数据
 * （保留如 ALL 等非分类/标签项，并移除无数据的冗余坑位），保证展示的即后台维护的数据。
 */
function renderStaticTaxonomyLists(doc: Document, data?: DynamicData): void {
  const tags = data?.tags ?? []
  const categories = data?.categories ?? []
  if (tags.length === 0 && categories.length === 0) return

  // 跳过由正规动态渲染/导航维护的容器（其内的分类/标签链接不属硬编码列表）
  const inManagedContainer = (a: Element): boolean =>
    !!a.closest(
      '[data-content-type="dynamic-tags"],' +
        '[data-content-type="dynamic-categories"],' +
        '[data-content-type="nav-list"],' +
        "nav, footer"
    )

  const taxonomySelector = 'a[href*="/blog/tag/"], a[href*="/blog/category/"]'
  const anchors = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(taxonomySelector)
  )

  const processed = new Set<Element>()
  for (const anchor of anchors) {
    if (inManagedContainer(anchor)) continue
    // 从链接向祖先找分类/标签列表容器，要求容器内分类/标签链接总数 ≥2
    let anc: Element | null = anchor.parentElement
    while (anc && !isStructuralTaxonomyStop(anc)) {
      const children = Array.from(anc.children).filter((c) =>
        isTaxonomyLink(c, taxonomySelector)
      )
      if (children.length >= 2 && !processed.has(anc)) {
        processed.add(anc)
        rebuildTaxonomyList(anc, tags, categories)
        break
      }
      anc = anc.parentElement
    }
  }
}

/**
 * 判定元素自身是否为（或包含）分类/标签链接。
 * 列表项可能是容器（li/div 内嵌 <a>），也可能是链接自身（<a class="tag"> 直接平铺），
 * 二者都算一个分类/标签坑位。
 */
function isTaxonomyLink(el: Element, selector: string): boolean {
  return el.matches?.(selector) || !!el.querySelector?.(selector)
}

/**
 * 分类/标签列表探测的「结构性容器」边界：到达这些容器就停止向上冒泡，
 * 绝不把它们整体当成分类/标签列表重建（如页面宿主 data-page-host、main 等
 * 承载整页区块的容器——其子区块各自含分类链接时会被误判并整块重写/删除）。
 */
function isStructuralTaxonomyStop(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  return (
    tag === "body" ||
    tag === "html" ||
    tag === "main" ||
    tag === "header" ||
    tag === "footer" ||
    tag === "nav" ||
    el.hasAttribute("data-page-host")
  )
}

/** 用数据库分类/标签按序重建容器内的列表项；保留非分类/标签项（如 ALL）。
 * 一个容器按"是否含分类链接"整体判定为分类列表或标签列表，避免分类区混入标签。 */
function rebuildTaxonomyList(
  container: Element,
  tags: TagData[],
  categories: CategoryData[]
): void {
  const items = Array.from(container.children) as Element[]
  const catSelector = 'a[href*="/blog/category/"]'
  const tagSelector = 'a[href*="/blog/tag/"]'
  const taxonomySelector = `${catSelector}, ${tagSelector}`
  // 列表项可能是容器（li/div 内嵌 <a>），也可能是链接自身（<a class="tag"> 直接平铺）
  const isCat = (el: Element): boolean => isTaxonomyLink(el, catSelector)
  const isTax = (el: Element): boolean => isTaxonomyLink(el, taxonomySelector)

  const hasCategory = items.some(isCat)
  const template = items.find(isCat) ?? items.find((i) => isTaxonomyLink(i, tagSelector)) ?? null
  const data = (hasCategory ? categories : tags) as (TagData | CategoryData)[]
  const hrefPrefix = hasCategory ? "/blog/category/" : "/blog/tag/"

  // 用模板项克隆出单个列表项，并替换分类/标签链接为维护数据
  const makeItem = (template: Element, href: string, name: string): Element => {
    const li = template.cloneNode(true) as Element
    for (const node of li.querySelectorAll<HTMLElement>("[data-content], [data-map]")) {
      node.removeAttribute("data-content")
      node.removeAttribute("data-content-type")
      node.removeAttribute("data-map")
    }
    // 模板自身就是链接项时直接改写自身（querySelector 不匹配自身）
    const a = li.matches("a[href]")
      ? (li as HTMLAnchorElement)
      : li.querySelector<HTMLAnchorElement>("a[href]")
    if (a) {
      a.setAttribute("href", href)
      a.textContent = name
    }
    return li
  }

  let index = 0
  for (const li of items) {
    if (!isTax(li)) continue
    if (index < data.length) {
      li.replaceWith(
        makeItem(
          template as Element,
          `${hrefPrefix}${data[index].slug}`,
          data[index].name
        )
      )
      index++
    } else {
      // 无数据可填的坑位：整项移除，避免残留空 <li>
      li.remove()
    }
  }
}

/**
 * 静态日期归档列表的兜底替换。
 *
 * 背景：LLM 生成主题时可能把侧边栏「时间锚点 / 归档」这类
 * 「日期 + 标题」的紧凑列表错误建模成静态文本（data-content="archive-date-N" /
 * archive-title-N，data-content-type="text"），导致一直展示主题的样例日期。
 * 与 renderStaticTaxonomyLists 类似，这里对静态归档列表做兜底：
 * 一旦检测到，就用最新文章（dynamicData.articles）的日期、标题、链接重建，
 * 使这类区块自动跟随真实文章数据，无需重新生成主题。
 */
function renderStaticArchiveList(doc: Document, data?: DynamicData): void {
  const articles = data?.articles ?? []
  if (articles.length === 0) return

  const isArchiveItem = (el: Element): boolean => {
    const cls = (el.className ?? "").toString()
    if (/\barchive-(item|date|title)\b/.test(cls)) return true
    return !!el.querySelector(
      '[data-content^="archive-date-"], [data-content^="archive-title-"]'
    )
  }

  // 归档列表容器探测的上浮边界：到达结构性容器或已由动态渲染管理的区域即停止
  const boundary = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase()
    return (
      tag === "body" ||
      tag === "html" ||
      tag === "main" ||
      tag === "header" ||
      tag === "footer" ||
      tag === "nav" ||
      el.hasAttribute("data-page-host") ||
      !!el.closest('[data-content-type="dynamic-articles"]')
    )
  }

  const candidates = Array.from(doc.querySelectorAll("li, div, span")).filter(
    isArchiveItem
  )
  const processed = new Set<Element>()
  for (const item of candidates) {
    let anc: Element | null = item.parentElement
    while (anc && !boundary(anc)) {
      const children = Array.from(anc.children).filter(isArchiveItem)
      if (children.length >= 2 && !processed.has(anc)) {
        processed.add(anc)
        rebuildArchiveList(anc, articles)
        break
      }
      anc = anc.parentElement
    }
  }
}

/** 用最新文章按序重建静态归档列表；项数不超过原模板的坑位数。 */
function rebuildArchiveList(
  container: Element,
  articles: ArticleData[]
): void {
  const isArchiveItem = (el: Element): boolean => {
    const cls = (el.className ?? "").toString()
    if (/\barchive-(item|date|title)\b/.test(cls)) return true
    return !!el.querySelector(
      '[data-content^="archive-date-"], [data-content^="archive-title-"]'
    )
  }
  const items = Array.from(container.children).filter(isArchiveItem)
  const template = items[0]
  if (!template) return

  const limit = Math.min(articles.length, items.length)
  const newItems: Element[] = []
  for (let i = 0; i < limit; i++) {
    const a = articles[i]
    const li = template.cloneNode(true) as Element
    // 去掉模板的静态文本标记，避免渲染时被当作文本字段再次处理
    for (const node of li.querySelectorAll("[data-content]")) {
      node.removeAttribute("data-content")
      node.removeAttribute("data-content-type")
    }
    const dateEl =
      li.querySelector(".archive-date, [data-content^='archive-date-']") ??
      li.querySelector("span")
    const titleLink = li.matches("a[href]")
      ? (li as HTMLAnchorElement)
      : li.querySelector<HTMLAnchorElement>("a[href], .archive-title")
    if (dateEl) dateEl.textContent = a.date
    if (titleLink) {
      titleLink.setAttribute("href", `/blog/${a.slug}`)
      titleLink.textContent = a.title
    }
    newItems.push(li)
  }
  for (const it of items) it.remove()
  for (const it of newItems) container.appendChild(it)
}

/** 判断元素是否为「纯 CSS 圆形渐变头像占位」（无 data-content、无 img、无文字）。 */
function isGradientAvatarEl(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag !== "div" && tag !== "span") return false
  if (el.hasAttribute("data-content")) return false
  if (el.querySelector("img")) return false
  if ((el.textContent ?? "").trim() !== "") return false
  const style = (el.getAttribute("style") ?? "")
    .replace(/\s/g, "")
    .toLowerCase()
  if (!style) return false
  const isRound =
    /(?:^|;)border-radius:\s*(?:var\(--radius-full\)|50%|100%|9999px)(?:;|$)/.test(
      style
    )
  if (!isRound) return false
  if (!/(linear|radial)-gradient/.test(style)) return false
  const w = /(?:^|;)width:(\d+(?:\.\d+)?)px(?:;|$)/.exec(style)
  const h = /(?:^|;)height:(\d+(?:\.\d+)?)px(?:;|$)/.exec(style)
  if (!w || !h) return false
  const width = Number(w[1])
  const height = Number(h[1])
  if (Math.abs(width - height) > 1) return false
  if (width < 24 || width > 200) return false
  return true
}

/**
 * 兜底：把「圆形 + 渐变背景」的纯 CSS 头像占位（无 <img>、无 data-content）
 * 用上传的作者头像填充，覆盖生成器只愿用渐变圆圈的情况。
 */
function fillGradientAvatarPlaceholders(
  doc: Document,
  avatarUrl?: string
): void {
  if (!avatarUrl) return
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("div, span"))) {
    if (el.closest('[data-content="article-body"]')) continue
    if (!isGradientAvatarEl(el)) continue
    el.style.backgroundImage = `url("${avatarUrl}")`
    el.style.backgroundSize = "cover"
    el.style.backgroundPosition = "center"
    el.style.backgroundRepeat = "no-repeat"
  }
}

function applyAvatarOverflow(doc: Document, avatarUrl?: string): void {
  const elements = Array.from(doc.querySelectorAll<HTMLElement>("[class]")).filter((el) =>
    (el.getAttribute("class") || "").toLowerCase().includes("avatar")
  )

  for (const el of elements) {
    const isImgEl = el.tagName.toLowerCase() === "img"
    el.style.overflow = "hidden"
    const img = isImgEl
      ? null
      : el.querySelector<HTMLImageElement>("img")
    if (isImgEl) {
      const self = el as HTMLImageElement
      self.style.objectFit = "cover"
      self.style.display = "block"
      if (avatarUrl && !el.hasAttribute("data-content")) {
        self.setAttribute("src", avatarUrl)
      }
    } else if (img) {
      img.style.width = "100%"
      img.style.height = "100%"
      img.style.objectFit = "cover"
      img.style.display = "block"
      if (avatarUrl && !el.hasAttribute("data-content")) {
        img.setAttribute("src", avatarUrl)
      }
    }
  }
}

/**
 * 收集元素下的全部文本节点（不依赖 NodeFilter/createTreeWalker，
 * 后者在 jsdom 环境下不是全局对象）。
 */
function collectTextNodes(root: Node, out: Text[]): void {
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === 3) {
      out.push(node as Text)
    } else if (node.nodeType === 1) {
      collectTextNodes(node, out)
    }
  }
}

/**
 * 兼容旧模板语法：把文本节点里**独立占位**的 `{字段名}` 替换为站点配置值。
 *
 * 早期版本的骨架提示词让 LLM 直接写 {blog-title} 这类占位符（没有 data-content 标记），
 * 这类主题的导航品牌区至今仍是字面量，站名永远显示成 "{blog-title}"。
 * 只替换「整个文本节点就是 {key}」的情况，避免误伤正文里正常的大括号。
 */
function renderLegacyPlaceholders(
  doc: Document,
  siteConfig?: Record<string, string>
): void {
  if (!siteConfig || !doc.body) return
  const nodes: Text[] = []
  collectTextNodes(doc.body, nodes)
  for (const node of nodes) {
    const text = node.textContent ?? ""
    const m = text.trim().match(/^\{([a-zA-Z][\w-]*)\}$/)
    if (!m) continue
    const key = m[1]
    if (!(key in FIELD_DEFINITIONS)) continue
    const value = siteConfig[key]
    if (!value) continue
    node.textContent = value
  }
}

function augmentGlobalFields(
  doc: Document,
  contentConfig: ContentConfig,
  siteConfig?: Record<string, string>
): void {
  if (!siteConfig) return
  for (const [key, value] of Object.entries(siteConfig)) {
    if (!value) continue
    const el = doc.querySelector(`[data-content="${key}"]`)
    if (!el) continue
    const def = FIELD_DEFINITIONS[key]
    contentConfig[key] = {
      type: "text",
      label: def?.label ?? key,
      value,
      source: def?.readonly ? "readonly" : "global",
      globalKey: key,
    }
  }

  // 兜底：处理全局字段的衍生 key（如 author-avatar-2），
  // 使其继承主 key 的值，避免 LLM 生成的重复占位无法被填充
  for (const [baseKey, value] of Object.entries(siteConfig)) {
    if (!value) continue
    if (!FIELD_DEFINITIONS[baseKey]) continue
    const els = doc.querySelectorAll(`[data-content^="${baseKey}-"]`)
    for (const el of Array.from(els)) {
      const key = el.getAttribute("data-content")!
      const existing = contentConfig[key] as TextField | undefined
      // 已有非空值则保留，否则用主 key 的值覆盖
      if (existing && existing.type === "text" && existing.value) continue
      contentConfig[key] = {
        type: "text",
        label: key,
        value,
        source: "global",
        globalKey: baseKey,
      }
    }
  }
}

function resolveTextValue(
  field: TextField,
  siteConfig?: Record<string, string>,
  reusableTexts?: Record<string, string>
): string {
  if (field.source === "global" && field.globalKey && siteConfig?.[field.globalKey] !== undefined) {
    return siteConfig[field.globalKey]
  }
  if (
    field.source === "reusable-text" &&
    reusableTexts &&
    Object.prototype.hasOwnProperty.call(reusableTexts, field.textKey ?? "")
  ) {
    const v = reusableTexts[field.textKey ?? ""]
    if (v !== undefined) return v
  }
  return field.value
}

/**
 * 渲染期由导航项模板克隆出的元素集合。
 * 用 WeakSet 而非 DOM 属性标记，避免往最终输出的 HTML 里塞内部属性。
 */
const renderedNavItems = new WeakSet<Element>()

/** 元素是否位于某个已渲染的导航项内部（导航项文字由导航数据驱动，不可被全局字段覆盖）。 */
function isInsideRenderedNavItem(el: Element): boolean {
  let node: Element | null = el
  while (node) {
    if (renderedNavItems.has(node)) return true
    node = node.parentElement
  }
  return false
}

/**
 * 判定文本元素是否属于「导航项标签」——这类文字由导航项数据驱动，
 * 不能被全局字段（blog-title 等）覆盖，否则导航每一项都会变成站名。
 *
 * 【为什么不能简单地跳过整个 nav-list 容器】
 * 导航容器里除了导航项，还常常放着**品牌区**（logo / 站名 / 头像），
 * 品牌区承载的正是 `blog-title` 这类全局字段 —— 早期实现跳过整个容器，
 * 导致站名永远填不进去（页面上一直显示主题生成时的占位文案）。
 *
 * 判定顺序：
 * 1. 渲染期由导航项模板克隆出的元素 → 是导航项标签；
 * 2. 尚未被 renderNavField 替换的原始导航项：位于导航的链接列表宿主内 → 是导航项标签；
 * 3. 品牌元素（.nav-brand / .logo）承载全局字段 → 不是导航项标签，照常填充。
 */
function isNavItemLabel(el: Element): boolean {
  // 1) 渲染期克隆出的导航项
  if (isInsideRenderedNavItem(el)) return true
  // 2) 原始导航项（尚未被替换）
  const navContainer = el.closest('[data-content-type="nav-list"]')
  if (!navContainer) return false
  // 品牌区承载全局字段，不能当作导航项标签跳过
  if (isBrandElement(el)) return false
  if (navContainer.matches("ul, ol")) return true
  const listHost = findNavListHost(navContainer)
  return !!listHost && listHost.contains(el)
}

/** 标签形态元素判定：class 含 tag/chip/badge 词根。 */
function isTagLikeElement(el: Element): boolean {
  if (!TAG_LIKE_CLASS_RE.test(el.getAttribute("class") ?? "")) return false
  const tag = el.tagName.toLowerCase()
  return tag === "span" || tag === "a" || tag === "li" || tag === "div"
}

/**
 * 详情页「文章标签区」兜底修复。
 *
 * LLM 常把文章标签做成**静态文本字段**（<span class="tag" data-content="tag-rain">雨天</span>），
 * 显示的是它编造的标签、而且不是链接 —— 与文章真实标签毫无关系。
 * 这里把这类「未标记为动态区块的标签组」用文章的真实标签重建：
 *   - 有真实标签 → 保留原 chip 结构与 class，文本换成真实标签名，外面套一层 <a> 使其可点击；
 *   - 文章没有标签 → 整组移除（不该显示一个空标签区）。
 */
function normalizeDetailArticleTags(
  doc: Document,
  article: ArticleData | undefined
): void {
  if (!article) return
  const bodyEl = doc.querySelector('[data-content="article-body"]')
  if (!bodyEl) return
  const realTags = article.tagList ?? []

  // 候选：标签形态 + 是文本字段 + 不在动态标签块内 + 不在文章正文内 + 取最外层
  const candidates = Array.from(
    doc.querySelectorAll("span, a, li, div")
  ).filter((el) => {
    if (!isTagLikeElement(el)) return false
    if (!el.hasAttribute("data-content")) return false
    if (el.getAttribute("data-content-type") !== "text") return false
    if (el.closest('[data-content-type="dynamic-tags"]')) return false
    if (bodyEl.contains(el)) return false
    // 同一组里只取最外层：父元素**自己也是候选**（有 content 标记）时才排除子元素
    const parent = el.parentElement
    if (
      parent &&
      parent.hasAttribute("data-content") &&
      isTagLikeElement(parent)
    ) {
      return false
    }
    return true
  })
  if (candidates.length === 0) return

  // 按父容器分组
  const groups = new Map<Element, Element[]>()
  for (const el of candidates) {
    const parent = el.parentElement
    if (!parent) continue
    const arr = groups.get(parent) ?? []
    arr.push(el)
    groups.set(parent, arr)
  }

  for (const [parent, els] of groups) {
    const template = els[0]
    for (const el of els) el.remove()
    if (realTags.length === 0) {
      // 文章没有标签 → 标签区整体移除
      if (!parent.textContent?.trim()) parent.remove()
      continue
    }
    const frag = doc.createDocumentFragment()
    for (const t of realTags) {
      const chip = template.cloneNode(true) as Element
      // 去掉内容标记：它已由真实标签接管，不应再作为可编辑文本字段
      chip.removeAttribute("data-content")
      chip.removeAttribute("data-content-type")
      chip.textContent = t.name
      // 外层套链接（保留原 chip 结构，主题 CSS 完全不受影响）
      const anchor = doc.createElement("a")
      anchor.setAttribute("href", `/blog/tag/${t.slug}`)
      anchor.appendChild(chip)
      frag.appendChild(anchor)
    }
    parent.appendChild(frag)
  }
}

/**
 * 找出统计字段的「数字位」——紧邻其后、且**没有 content 标记**的纯数字兄弟元素。
 *
 * LLM 写统计项时有两种习惯：
 *   <span data-content="total-articles">收录文章 42 篇</span>   ← 文案+数字同元素
 *   <span data-content="total-articles">已发布文章</span><span>0</span>  ← 标签在标记元素、数字在无标记兄弟
 * 第二种写法下若只替换标记元素，数字位会保持 LLM 写的占位（"0"），
 * 页面就显示成「17 0」。这里把真实值填到数字位，标签原文保留。
 */
function findUnlabeledNumberSibling(el: Element): Element | null {
  let node: ChildNode | null = el.nextSibling
  while (node) {
    if (node.nodeType === 3) {
      // 纯空白文本节点 → 跳过；实义文本 → 不是数字位
      if ((node.textContent ?? "").trim() === "") {
        node = node.nextSibling
        continue
      }
      return null
    }
    if (node.nodeType === 1) {
      const cand = node as Element
      // 有标记的元素由它自己的字段负责，不动
      if (cand.hasAttribute("data-content") || cand.hasAttribute("data-map")) {
        return null
      }
      const text = (cand.textContent ?? "").trim()
      if (text === "") return null
      // 纯数字/单位（0、42、1.2w、3k+）→ 这是数字位
      if (/^[\d\s.,%+]+(?:[KkWw万千亿])?$/.test(text)) return cand
      return null
    }
    return null
  }
  return null
}

/**
 * 统计字段的赋值：**只替换数字、保留文案**。
 *
 * LLM 常把「标签 + 数字」拆开或合在一起，三种写法都要能正确渲染：
 *   1. <span data-content="total-articles">收录文章 42 篇</span>
 *      → 「收录文章 17 篇」（只换数字段）
 *   2. <span data-content="total-articles">已发布文章</span><span>0</span>
 *      → 「已发布文章 17」（把真实值填进无标记的数字位，标签原文保留）
 *   3. <span data-content="total-articles">42</span>
 *      → 「17」（纯数字，整体替换）
 */
function renderStatField(el: Element, value: string): void {
  const text = el.textContent ?? ""
  // 1) 元素内含数字 → 只替换数字部分
  const m = text.match(/^(\D*)([\d][\d.,]*)(\s*[A-Za-z]+)?(\D*)$/)
  if (m) {
    const [, prefix, , , suffix] = m
    el.textContent = `${prefix}${value}${suffix}`
    return
  }
  // 2) 元素内是纯标签 → 数字在紧邻的无标记兄弟元素里
  const numberSlot = findUnlabeledNumberSibling(el)
  if (numberSlot) {
    numberSlot.textContent = value
    return
  }
  // 3) 兜底：整段替换
  el.textContent = value
}

/** 头像类站点字段：值是图片 URL，不能按普通文本字段写进容器。 */
function isAvatarImageField(key: string): boolean {
  return /(?:^|[-_])avatar(?:[-_]|$)/i.test(key)
}

/** 只认站内路径 / http(s) / data:image，避免把作者名之类文本误判为图片。 */
function isImageUrlValue(value: string): boolean {
  return /^(?:\/|https?:\/\/|data:image\/)/i.test(value.trim())
}

function renderTextField(
  doc: Document,
  key: string,
  value: string,
  options?: { keepLabel?: boolean }
): void {
  const els = Array.from(doc.querySelectorAll(`[data-content="${key}"]`))
  if (els.length === 0) return

  for (let idx = 0; idx < els.length; idx++) {
    const el = els[idx]

    // 判断是否为 img 元素（或包含 img 子元素）
    let img: HTMLImageElement | null = null
    if (el.tagName.toLowerCase() === "img") {
      img = el as HTMLImageElement
    } else {
      const first = el.firstElementChild
      if (first && first.tagName.toLowerCase() === "img") {
        img = first as HTMLImageElement
      }
    }

    // 跳过导航「项标签」文字，避免被全局标题覆盖；
    // 导航品牌区（列表之外）仍需被全局字段填充；img 元素（如头像）不受影响
    if (!img && isNavItemLabel(el)) {
      continue
    }

    // data-map 元素由动态字段渲染填充真实值（如文章标题/分类/日期），
    // 文本字段再用样本占位值覆盖会冲掉真实数据
    if (!img && el.hasAttribute("data-map")) {
      continue
    }

    if (img) {
      if (value) img.setAttribute("src", value)
      continue
    }

    // 头像占位被写成 CSS 圆形容器（div/span）而非 <img> 时，绝不能把
    // 头像 URL 当普通文本写进容器 —— 页面会直接显示 "/api/uploads/..." 字符串。
    // 统一补一个 img，让后续的 applyAvatarOverflow / ensureSingleAuthorAvatar
    // 仍按既有 img 口径处理。
    if (!img && isAvatarImageField(key) && isImageUrlValue(value)) {
      const avatar = doc.createElement("img")
      avatar.setAttribute("class", "avatar")
      avatar.setAttribute("src", value)
      avatar.setAttribute("alt", "作者头像")
      avatar.setAttribute(
        "style",
        "width:100%;height:100%;object-fit:cover;display:block;border-radius:inherit;"
      )
      el.textContent = ""
      // 消费掉这个文本字段标记：保留它会让 collectAvatarUnits 把「容器」
      // 和「内部 img」算成两个头像，随后被 ensureSingleAuthorAvatar 去重删掉
      // 整个容器（连同刚插入的图片）。
      el.removeAttribute("data-content")
      el.removeAttribute("data-content-type")
      el.appendChild(avatar)
      continue
    }

    // 配置值为空（未配置）时保留主题生成的占位文本，不清空页面
    if (!value) continue
    if (options?.keepLabel) {
      renderStatField(el, value)
      continue
    }
    el.textContent = value
  }
}

function renderDynamicField(
  doc: Document,
  key: string,
  field: DynamicField,
  dynamicData?: DynamicData
): void {
  const container = doc.querySelector(`[data-content="${key}"]`)
  if (!container) return

  if (field.type === "dynamic-list") {
    renderCustomListField(container, field)
    return
  }

  if (!dynamicData) return

  let data: { [key: string]: string }[]
  switch (field.type) {
    case "dynamic-articles": {
      const isDetail = !!dynamicData.articles?.[0]?.contentHtml
      if (isDetail) {
        removeListRegion(container)
        return
      }
      // 精选区块（data-content="featured-articles"）用后台精选配置填充，否则用文章列表
      const source =
        key === FEATURED_LIST_KEY
          ? (dynamicData.featuredArticles ?? dynamicData.articles ?? [])
          : (dynamicData.articles ?? [])
      data = source.map((a) => ({
        title: a.title,
        excerpt: a.excerpt,
        date: a.date,
        category: a.category ?? "",
        link: `/blog/${a.slug}`,
        cover: a.cover ?? "",
        tags: a.tags ? a.tags.join(" · ") : "",
      }))
      break
    }
    case "article-body": {
      const article = dynamicData.articles?.[0]
      if (!article?.contentHtml) {
        container.remove()
        return
      }
      for (const el of container.querySelectorAll("[data-map]")) {
        const name = el.getAttribute("data-map")
        const value =
          name === "title"
            ? article.title
            : name === "date"
              ? article.date
              : name === "category"
                ? article.category ?? ""
                : name === "tags"
                  ? (article.tags ?? []).join(" · ")
                  : name === "meta"
                    ? [article.date, article.category, (article.tags ?? []).join(" · ")]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined
        if (value !== undefined) el.textContent = value
      }
      const bodyTarget =
        container.querySelector('[data-map="body"]') ??
        doc.querySelector('[data-map="body"]') ?? // 容器外查找（LLM 可能把正文区放在容器外）
        container
      bodyTarget.innerHTML = article.contentHtml

      // 封面图：容器内有占位则填充 src；无封面时移除占位块；
      // 有封面但容器无占位时，在正文顶部注入封面图作为兜底。
      const coverValue = article.cover ?? ""
      const coverPlaceholders = Array.from(
        container.querySelectorAll('[data-map="cover"]')
      )
      if (coverPlaceholders.length > 0) {
        for (const coverEl of coverPlaceholders) {
          if (coverValue) {
            const img =
              coverEl.tagName.toLowerCase() === "img"
                ? coverEl
                : coverEl.querySelector("img")
            if (img) img.setAttribute("src", coverValue)
          } else {
            removeCoverBlock(coverEl)
          }
        }
      } else if (coverValue) {
        const coverImg = doc.createElement("img")
        coverImg.setAttribute("src", coverValue)
        coverImg.setAttribute("alt", article.title)
        coverImg.setAttribute(
          "style",
          "width:100%;max-width:800px;height:auto;object-fit:cover;border-radius:12px;margin:0 0 24px;"
        )
        bodyTarget.insertBefore(coverImg, bodyTarget.firstChild)
      }
      return
    }
    case "dynamic-categories":
      data = (dynamicData.categories ?? []).map((c) => ({
        name: c.name,
        link: `/blog/category/${c.slug}`,
        count: String(c.count ?? 0),
      }))
      break
    case "dynamic-tags": {
      const article = dynamicData.articles?.[0]
      const isDetail = !!article?.contentHtml
      // 详情页里 dynamic-tags 可能表示两种东西：
      //   · 文章正文下方的「文章标签区」→ 应显示**本文**的标签
      //   · 侧栏的「标签云」→ 应显示全站热门标签
      // 用 data-content-scope 显式声明；未声明时按位置启发式
      // （在 aside / sidebar / widget 之外 → 视为文章标签区）。
      const scope = container.getAttribute("data-content-scope")
      const inSidebar = !!container.closest(
        "aside, [class*='sidebar'], [class*='widget']"
      )
      const useArticleTags =
        isDetail &&
        !!article?.tagList?.length &&
        (scope === "article" || (scope !== "site" && !inSidebar))
      data = useArticleTags
        ? article!.tagList!.map((t) => ({
            name: t.name,
            link: `/blog/tag/${t.slug}`,
          }))
        : (dynamicData.tags ?? []).map((t) => ({
            name: t.name,
            link: `/blog/tag/${t.slug}`,
          }))
      break
    }
    default:
      return
  }

  if (data.length === 0) return

  const labelKey = field.type === "dynamic-articles" ? "title" : "name"
  renderListField(container, field, data, { labelKey })
}

function renderCustomListField(container: Element, field: DynamicField): void {
  const items = field.items ?? []
  if (items.length === 0) return
  renderListField(container, field, items, {
    labelKey: Object.keys(field.fieldMapping)[0] ?? "name",
  })
}

/**
 * 渲染动态列表：把数据项填入容器内已有的列表宿主（ul/ol 或平铺卡片容器），
 * 保留「近期文章」标题、按钮等静态结构，避免把整块面板当成列表项逐条复制。
 */
function renderListField(
  container: Element,
  field: DynamicField,
  data: Record<string, string>[],
  options: { labelKey: string }
): void {
  const resolved = resolveListItemTemplate(container, field)
  if (!resolved) return
  const { host, template } = resolved

  removeSampleItems(host, template)
  if (host !== container) {
    // 宿主是容器内部的包装（如网格 div）时，容器直接子级可能残留被提取为
    // 模板的样例卡片（在包装外），需一并清除避免样例内容漏到线上
    removeSampleItems(container, template, host)
  }

  const mappings: [string, string][] =
    Object.keys(field.fieldMapping).length > 0
      ? Object.entries(field.fieldMapping)
      : Array.from(mappedElements(template)).map((el) => {
          const name = el.getAttribute("data-map")!
          return [name, name]
        })

  const labelKey = options.labelKey

  const clones: Element[] = []
  for (const item of data) {
    let clone = template.cloneNode(true) as Element

    let linkApplied = false
    for (const [mapKey, dataKey] of mappings) {
      const targets = mappedElements(clone, mapKey)
      if (targets.length === 0) continue
      // 标签芯片模板若用 data-map="tag" 而非 "name"（如详情页文章标签区），
      // 其 data-key 与动态数据键不一致，回退到 item.name 避免芯片保留样例文本。
      const value = item[dataKey] ?? (dataKey === "tag" ? item.name : undefined)
      if (value === undefined) continue
      if (mapKey === "link") {
        linkApplied = true
        for (const target of targets) {
          if (target.tagName.toLowerCase() === "a") {
            target.setAttribute("href", value)
          } else {
            // 容器型链接目标（如整张卡片 <article data-map="link">）：
            // setAttribute("href") 对非 <a> 无效，需用 display:contents 的 <a> 包裹——
            // 包裹层不产生盒子、不影响 grid/布局，且整卡可点击跳转。
            const anchor = container.ownerDocument.createElement("a")
            anchor.setAttribute("href", value)
            anchor.setAttribute("style", "display:contents")
            target.replaceWith(anchor)
            anchor.appendChild(target)
            if (target === clone) clone = anchor
          }
        }
      } else if (mapKey === "cover") {
        // 封面图：目标是 img（或含 img）时填充 src；无封面时移除图片块
        for (const target of targets) {
          if (value) {
            const img =
              target.tagName.toLowerCase() === "img"
                ? target
                : target.querySelector("img")
            if (img) img.setAttribute("src", value)
          } else {
            removeCoverBlock(target)
          }
        }
      } else if (mapKey === "tags") {
        // 文章标签：目标容器内已有的 tag 芯片逐个填充真实标签，
        // 标签数多于芯片时克隆补齐，少于时移除多余芯片；
        // 无芯片结构（纯文本容器）时退化为「·」分隔的文本。
        const tagNames = String(value)
          .split(" · ")
          .map((s) => s.trim())
          .filter(Boolean)
        for (const target of targets) {
          const chips = Array.from(target.children).filter(
            (c) => c.tagName.toLowerCase() === "span"
          )
          if (chips.length > 0) {
            for (let i = 0; i < chips.length; i++) {
              if (i < tagNames.length) chips[i].textContent = tagNames[i]
              else chips[i].remove()
            }
            while (chips.length < tagNames.length) {
              const last = chips[chips.length - 1]
              const chip = last.cloneNode(true) as Element
              chip.textContent = tagNames[chips.length]
              last.after(chip)
              chips.push(chip)
            }
          } else {
            target.textContent = tagNames.join(" · ")
          }
        }
      } else {
        for (const target of targets) {
          target.textContent = value
        }
      }
    }

    // 芯片式列表项（标签/分类）整体未声明任何 data-map 时字段无处映射，
    // 克隆项会一直保留模板样例文本（同一文本被复制成多条）。此时把名称
    // 直接写进叶子克隆项自身；含子元素的克隆项不动，避免破坏卡片结构。
    if (mappings.length === 0 && clone.childElementCount === 0) {
      const label = item[labelKey]
      if (label) clone.textContent = label
    }

    if (!linkApplied && item.link) {
      if (clone.tagName.toLowerCase() === "a") {
        clone.setAttribute("href", item.link)
      } else {
        const anchors = clone.querySelectorAll("a[href]")
        if (anchors.length === 1) {
          anchors[0].setAttribute("href", item.link)
        } else if (anchors.length === 0 && clone.matches('[data-map="link"]')) {
          // 容器型卡片（data-map="link" 标在卡片根上）且无内链时：
          // 用 display:contents 的 <a> 包裹整卡，使其可点击且不破坏布局
          const anchor = container.ownerDocument.createElement("a")
          anchor.setAttribute("href", item.link)
          anchor.setAttribute("style", "display:contents")
          clone.replaceWith(anchor)
          anchor.appendChild(clone)
          clone = anchor
        }
      }
    }

    const labelEl = mappedElements(clone, labelKey)[0]
    if (!labelEl && item[labelKey]) {
      const linkEl = mappedElements(clone, "link")[0]
      if (linkEl) linkEl.textContent = item[labelKey]
    }

    fillTagAnchorText(clone, item)

    // 整卡可点：LLM 常把 data-map="link" 放在卡片内部的小按钮（如 READ/ACCESS）上，
    // 导致只有按钮可点、标题/摘要/封面点不动。这里对动态文章卡片统一处理：
    // 用 display:contents 的 <a> 包裹整卡（不影响布局），并把卡内原有 <a> 降级为
    // <span>，避免 <a> 嵌套产生非法链接。根节点本身就是 <a>（如侧栏归档项）或
    // 无内链的卡片（如归档页 data-map="link" 在 article 根上）不受影响。
    if (
      field.type === "dynamic-articles" &&
      item.link &&
      clone.tagName.toLowerCase() !== "a" &&
      clone.querySelector("a")
    ) {
      const anchor = container.ownerDocument.createElement("a")
      anchor.setAttribute("href", item.link)
      anchor.setAttribute("style", "display:contents")
      clone.replaceWith(anchor)
      anchor.appendChild(clone)
      clone = anchor
      for (const inner of Array.from(
        anchor.querySelectorAll("a")
      ) as HTMLAnchorElement[]) {
        const span = container.ownerDocument.createElement("span")
        for (const attr of Array.from(inner.attributes)) {
          span.setAttribute(attr.name, attr.value)
        }
        // 保留按钮原有文案/图标（如 READ/ACCESS），避免降级后按钮变空
        while (inner.firstChild) span.appendChild(inner.firstChild)
        inner.replaceWith(span)
      }
    }

    clones.push(clone)
  }

  template.remove()
  // 兜底：removeSampleItems 会清掉容器里的样例卡片。若宿主恰好位于样例卡片
  // 内部（如 `<a data-map="link"> > <article class="post-card">` 这种无 class 的
  // 整卡链接模板），宿主会随样例卡片一起脱离文档；继续把克隆项追加到游离宿主
  // 会让线上的整块文章列表变空。此时退回容器本身，保证文章始终可见。
  const target = container.contains(host) ? host : container
  for (const clone of clones) target.appendChild(clone)
}

const ITEM_TEMPLATE_TAGS = new Set([
  "li",
  "a",
  "article",
  "div",
  "span",
  "time",
  "p",
  "tr",
  "option",
  "img",
  "button",
  "figure",
])

/** 判断配置里的 itemTemplate 是否是"单个列表项"而非整块面板（含标题/列表/按钮）。 */
function looksLikeItemTemplate(html: string): boolean {
  if (!html) return false
  const dom = new JSDOM(html).window.document
  const root = dom.body.firstElementChild
  if (!root) return false
  const tag = root.tagName.toLowerCase()
  if (tag === "ul" || tag === "ol" || tag === "table" || tag === "section") {
    return false
  }
  if (!ITEM_TEMPLATE_TAGS.has(tag)) return false
  if (root.querySelector("ul, ol")) {
    // 模板内嵌列表（如卡片内的分类标签组）时：列表项字段是模板字段的
    // 真子集说明主字段在列表外，模板本身仍是合法项模板（如含标签组的卡片）
    const list = root.querySelector<Element>("ul, ol")
    const first = list?.firstElementChild ?? null
    const liKeys = first ? mapKeysOf(first) : []
    const rootKeys = mapKeysOf(root)
    const isProperSubset =
      liKeys.length > 0 &&
      liKeys.every((k) => rootKeys.includes(k)) &&
      rootKeys.some((k) => !liKeys.includes(k))
    if (!isProperSubset) return false
  }
  if (!(root.matches("[data-map]") || root.querySelector("[data-map]"))) {
    return false
  }
  return true
}

/** 收集元素内（含自身）的全部 data-map 字段名，排序后用于结构比对。 */
function mapKeysOf(el: Element): string[] {
  const keys = new Set<string>()
  if (el.matches("[data-map]")) {
    const name = el.getAttribute("data-map")
    if (name) keys.add(name)
  }
  for (const mapped of Array.from(el.querySelectorAll("[data-map]"))) {
    const name = mapped.getAttribute("data-map")
    if (name) keys.add(name)
  }
  return Array.from(keys).sort()
}

/** 找到容器内承载动态列表项的宿主：优先含 [data-map] 的 ul/ol，否则退回容器本身。 */
function findDynamicListHost(container: Element): Element | null {
  if (container.matches("ul, ol")) return container
  for (const list of Array.from(container.querySelectorAll("ul, ol"))) {
    if (!list.querySelector("[data-map]")) continue
    // 跳过嵌在列表项内部的标签组 ul（如卡片内的分类标签组）：
    // ul 的 li 字段是其容器内某个祖先（卡片）字段的真子集时，
    // 说明它是卡片内部的嵌套列表，仅把承载列表主字段的 ul 视为宿主
    const liKeys = mapKeysOf(list.firstElementChild ?? list)
    if (liKeys.length > 0 && isNestedItemList(list, container, liKeys)) {
      continue
    }
    return list
  }
  // 支持更多容器类型（div/section/article）。优先选择类名含 grid/list/row/feed
  // 的包装宿主（如 .post-grid / .magazine-grid），避免误把上层 .container 这类
  // 含标题的面板当成列表宿主——否则会把整块面板逐条克隆，导致重复区块。
  let firstDataMap: Element | null = null
  let gridHost: Element | null = null
  for (const list of Array.from(container.querySelectorAll("div, section, article"))) {
    if (!list.querySelector("[data-map]")) continue
    if (!firstDataMap) firstDataMap = list
    if (LIST_HOST_CLASS_RE.test(list.className || "")) gridHost = list
  }
  return gridHost ?? firstDataMap
}

/** 判断 ul 是否嵌在容器内的卡片形祖先里（li 字段是祖先字段的真子集）。 */
function isNestedItemList(
  list: Element,
  container: Element,
  liKeys: string[]
): boolean {
  for (
    let anc: Element | null = list.parentElement;
    anc && anc !== container;
    anc = anc.parentElement
  ) {
    const ancKeys = mapKeysOf(anc)
    if (ancKeys.length > liKeys.length && liKeys.every((k) => ancKeys.includes(k))) {
      return true
    }
  }
  return false
}

/**
 * 容器内寻找承载多个同构样本项的包装容器（如 .magazine-grid）：
 * 返回包含 ≥2 个与样本项同标签且共享类名的子元素的首个（最浅）容器。
 * 用于样本项被误判为宿主时找回真正的列表包装容器。
 */
function findRepeatedItemWrapper(container: Element, sample: Element): Element | null {
  const tag = sample.tagName
  const sampleClasses = Array.from(sample.classList)
  if (sampleClasses.length === 0) return null

  for (const el of Array.from(
    container.querySelectorAll<Element>("div, section, ul, ol")
  )) {
    if (el === sample || sample.contains(el)) continue
    let count = 0
    for (const child of Array.from(el.children)) {
      if (
        child.tagName === tag &&
        sampleClasses.some((c) => child.classList.contains(c))
      ) {
        count++
      }
    }
    if (count >= 2) return el
  }
  return null
}

/** 在宿主内找到列表项模板：第一个带 [data-map] 的子元素，否则退回首个子元素。 */
function findItemTemplate(host: Element): Element | null {
  for (const child of Array.from(host.children) as Element[]) {
    if (child.matches("[data-map]") || child.querySelector("[data-map]")) {
      return child
    }
  }
  return host.firstElementChild
}

/** 解析渲染用的列表宿主与列表项模板：优先使用合法 itemTemplate，否则从 DOM 推导。 */
function resolveListItemTemplate(
  container: Element,
  field: DynamicField
): { host: Element; template: Element } | null {
  let template: Element | null = null
  if (looksLikeItemTemplate(field.itemTemplate)) {
    const dom = new JSDOM(field.itemTemplate).window.document
    template = dom.body.firstElementChild
  }

  // 配置 itemTemplate 若含有"区块级" data-content 字段（自身没有 data-map 的纯文本
  // 单位，如「最新文章」标题/描述），说明它被记录为整块面板（标题 + 列表容器 + 卡片）
  // 而非单个列表项。保留它会被逐条克隆复制，导致同一批文章渲染成多个重复区块。
  // 注意：列表项内部的字段通常同时带 data-map（如 <a data-map="link" data-content=…>），
  // 不能仅因出现 data-content 就弃用合法模板（否则模板被误弃后只能从样本卡片内部
  // 推导，会挑出封面 img 之类子元素当模板）。动态列表集类型除外，避免误伤品牌模板。
  if (
    field.type !== "dynamic-list" &&
    template &&
    hasPanelLevelContentField(field.itemTemplate)
  ) {
    template = null
  }

  let host = findDynamicListHost(container) ?? container

  // 宿主与模板同构（同标签 + 同类名集合）说明 findDynamicListHost 把唯一样本项
  // 误认成了宿主：优先找回承载多个同构样本项的包装容器（如网格 div），让
  // 真实数据渲染进包装内；找不到时才退回容器自身，避免克隆项被嵌套进样本项
  // （样本项多为 flex 行布局，嵌套会导致列表横向排列）。
  if (template && host !== container && isSameElementShape(host, template)) {
    host = findRepeatedItemWrapper(container, host) ?? container
  }

  if (!template) {
    // 无可用的配置模板（未记录 / 被判为整块面板）时从宿主推导。宿主本身即容器内
    // 唯一样本项（如只含一张 <article class="post-card">）时，它就是要克隆的列表项：
    // 把它当模板、宿主退回容器，避免 findItemTemplate 从样本卡片内部挑出子元素
    // （如封面 <img data-map="cover">）当模板，导致封面被逐条复制进同一张卡片、
    // 样例文章永不替换。
    if (isSampleItemHost(host, container)) {
      template = host
      host = findRepeatedItemWrapper(container, host) ?? container
    } else {
      template = findItemTemplate(host)
    }
  }
  if (!template) return null

  // 宿主落在「与模板同构的样例卡片」内部时，容器本身才是列表宿主。
  // 典型：卡片内部的行容器 <div class="archive-row"> 命中 LIST_HOST_CLASS_RE
  // 的 row 词根被 findDynamicListHost 选中；随后 removeSampleItems 删除样例
  // 卡片时会把位于其内部的 host 一并删掉，克隆项被追加到已脱离文档的节点，
  // 结果整个列表变空。宿主就是样例卡片本身时（host === child）不处理，
  // 避免改动既有主题的平铺行为。
  if (host !== container) {
    for (const child of Array.from(container.children) as Element[]) {
      if (child === host || !child.contains(host)) continue
      if (!isSameElementShape(child, template)) continue
      host = container
      break
    }
  }

  return { host, template }
}

/** 同构判定：标签相同且类名集合一致（要求双方类名非空，避免误伤无类包装容器）。 */
function isSameElementShape(a: Element, b: Element): boolean {
  if (a.tagName !== b.tagName) return false
  if (a.classList.length === 0 || b.classList.length === 0) return false
  return (
    Array.from(a.classList).sort().join(" ") ===
    Array.from(b.classList).sort().join(" ")
  )
}

/** 列表包装容器的类名特征（与 findDynamicListHost 选用 gridHost 的判定保持一致）。 */
const LIST_HOST_CLASS_RE = /grid|list|row|feed/i

/**
 * 判定配置 itemTemplate 是否为"整块面板"：内部存在带 data-content 但没有 data-map
 * 的纯文本单位（如区块标题「最新文章」）。列表项内部字段一般同时带 data-map，
 * 因此只有这类"只归属全局/区块字段"的元素才能证明记录到的是面板而非列表项。
 */
function hasPanelLevelContentField(html: string): boolean {
  const doc = new JSDOM(html).window.document
  return Array.from(doc.querySelectorAll("[data-content]")).some(
    (el) => !el.hasAttribute("data-map")
  )
}

/**
 * 判定 findDynamicListHost 返回的宿主其实是容器里的"唯一样本项"（而非列表宿主）。
 * 典型场景：列表容器只含一张 <article class="post-card"> 样本卡片时，
 * findDynamicListHost 会把它当作宿主，若再从它内部挑模板就会挑出封面等子元素。
 * 判据：非容器自身、非 ul/ol、类名不形似列表包装、内部不存在 ≥2 个同构子项。
 */
function isSampleItemHost(host: Element, container: Element): boolean {
  if (host === container) return false
  if (host.matches("ul, ol")) return false
  if (LIST_HOST_CLASS_RE.test(host.getAttribute("class") ?? "")) return false
  if (!(host.matches("[data-map]") || host.querySelector("[data-map]"))) {
    return false
  }
  const kids = Array.from(host.children)
  for (let i = 0; i < kids.length; i++) {
    for (let j = i + 1; j < kids.length; j++) {
      if (isSameElementShape(kids[i], kids[j])) return false
    }
  }
  return true
}

const TAG_LIKE_CLASS_RE = /(^|[\s_-])(tags?|chips?|badges?)([\s_-]|$)/i

/** 判断锚点是否形似标签 chips（自身或最近列表带 tag/chip/badge 类）。 */
function isTagLikeAnchor(anchor: Element): boolean {
  if (TAG_LIKE_CLASS_RE.test(anchor.getAttribute("class") ?? "")) return true
  const list = anchor.closest("ul, ol")
  return TAG_LIKE_CLASS_RE.test(list?.getAttribute("class") ?? "")
}

/**
 * 标签残留兜底：data-map="link" 的标签形锚点（无嵌套字段、文本未被映射覆盖）
 * 会一直显示模板样例文本（如 SYNTHWAVE），用分类填充避免样例标签漏到线上。
 * 首个 link 锚点（通常是标题链接，由 labelKey 兜底负责）跳过。
 */
function fillTagAnchorText(clone: Element, item: Record<string, string>): void {
  if (!item.category) return
  const anchors = Array.from(
    clone.querySelectorAll<Element>('a[data-map="link"]')
  )
  for (const anchor of anchors.slice(1)) {
    if (anchor.querySelector("[data-map]")) continue
    if ((anchor.textContent ?? "").trim() === "") continue
    if (!isTagLikeAnchor(anchor)) continue
    anchor.textContent = item.category
  }
}

/** 清掉宿主中不属于模板的示例项（保留标题/按钮等静态结构）。 */
function removeSampleItems(host: Element, template: Element, protect?: Element): void {
  const isListHost = host.matches("ul, ol")
  const tag = template.tagName
  for (const child of Array.from(host.children) as Element[]) {
    if (child === template) continue
    if (child === protect) continue
    if (isListHost) {
      child.remove()
      continue
    }
    if (child.tagName !== tag) continue
    const sameClass =
      template.classList.length > 0 &&
      Array.from(child.classList).some((c) => template.classList.contains(c))
    if (
      sameClass ||
      child.matches("[data-map]") ||
      child.querySelector("[data-map]")
    ) {
      child.remove()
    }
  }
}

/** 分页键识别：模板里可能标成 pagination-nav / pagination 等，均不走普通字段渲染。 */
function isPaginationKey(key: string): boolean {
  return /pagination/i.test(key)
}

/** 模板中的分页容器选择器（主题生成的静态占位或已渲染分页）。 */
const PAGINATION_CONTAINER_SELECTOR =
  '[data-content="pagination-nav"], [data-content*="pagination"], [data-pagination], .pagination'

/**
 * 找出页面上最外层的分页容器（去掉嵌套命中，避免重复处理）。
 */
function findPaginationContainers(doc: Document): Element[] {
  const all = Array.from(doc.querySelectorAll(PAGINATION_CONTAINER_SELECTOR))
  return all.filter(
    (el) => !el.parentElement?.closest(PAGINATION_CONTAINER_SELECTOR)
  )
}

/**
 * 统一分页应用：列表页/归档页按真实页数渲染，首页不渲染分页。
 *
 * 根因回顾：
 * - 首页模板里的分页是静态占位（href="#"），无数据源、无事件绑定 → 点击无响应；
 * - 列表页模板里的分页被当成 nav-list 渲染出错误样本项，同时又自动追加
 *   buildPaginationNav → 两套分页叠在一起，多出多余页码/按钮。
 *
 * 【首页不分页】首页的「最新文章 / 近期文章」只是最新若干篇的预览区块，
 * 完整列表与翻页属于 /blog/archive 等列表页。旧实现让首页也跟着文章总数
 * 分页，于是一个只该展示几篇文章的区块下面挂了「1 2 3 下一页」。
 * 这里对 pageType=home 做硬保护：即使调用方仍误传 pagination（存量代码、
 * 自定义页、后台预览），也只清理静态占位，绝不填充或追加分页。
 *
 * 修复策略：
 * - 非首页且有分页数据且 totalPages > 1：填充模板内已有分页容器（保留主题
 *   class/样式），没有容器则在主文章列表后追加一个；多余容器删除，保证只有一套。
 * - 首页 / 无分页数据 / 只有一页：移除模板里的静态分页占位，避免死链按钮。
 */
function syncPagination(
  doc: Document,
  dynamicData?: DynamicData,
  pageType?: PageType
): void {
  const containers = findPaginationContainers(doc)
  const pagination = dynamicData?.pagination
  const resolvedPageType = pageType ?? resolvePageType(dynamicData)
  const visible =
    resolvedPageType !== "home" && !!pagination && pagination.totalPages > 1

  if (!visible) {
    for (const el of containers) el.remove()
    return
  }

  const itemsHtml = buildPaginationItems(pagination!, { inlineStyles: false })

  if (containers.length > 0) {
    const primary = containers[0]
    primary.setAttribute("data-pagination", "true")
    // 保留主题 class（.pagination 等），仅替换内部页码结构
    primary.innerHTML = itemsHtml
    for (const extra of containers.slice(1)) extra.remove()
    return
  }

  // 模板没有分页容器：在主文章列表（article-list）后追加一套
  const host =
    doc.querySelector('[data-content="article-list"]') ??
    doc.querySelector('[data-content-type="dynamic-articles"]')
  const nav = doc.createElement("nav")
  nav.className = "pagination"
  nav.setAttribute("data-pagination", "true")
  nav.setAttribute(
    "style",
    "display:flex;gap:0.375rem;flex-wrap:wrap;justify-content:center;align-items:center;margin-top:1.5rem;"
  )
  nav.innerHTML = buildPaginationItems(pagination!, { inlineStyles: true })
  if (host) host.insertAdjacentElement("afterend", nav)
  else doc.body.appendChild(nav)
}

/**
 * 构建分页项（上一页 / 页码 / 下一页）。
 * - 当前页用 <span class="active"> 高亮；
 * - 边界页（首页/末页）的上一页/下一页用 <span class="disabled" aria-disabled> 禁用；
 * - 链接 href 为真实路由（page<=1 时指向 basePath，否则 basePath?page=N）。
 */
function buildPaginationItems(
  pagination: PaginationData,
  options: { inlineStyles: boolean }
): string {
  const { page, totalPages, basePath } = pagination
  const hrefFor = (p: number) => (p <= 1 ? basePath : `${basePath}?page=${p}`)
  const inline = options.inlineStyles

  const linkStyle = inline
    ? 'style="display:inline-flex;align-items:center;justify-content:center;min-width:2rem;height:2rem;padding:0 0.5rem;border:1px solid rgba(0,0,0,0.12);border-radius:0.375rem;color:#1C1C1E;text-decoration:none;font-size:0.875rem;box-sizing:border-box;"'
    : ""
  const activeStyle = inline
    ? 'style="display:inline-flex;align-items:center;justify-content:center;min-width:2rem;height:2rem;padding:0 0.5rem;border:1px solid rgba(0,0,0,0.12);border-radius:0.375rem;box-sizing:border-box;background:#E5A83D;border-color:#E5A83D;color:#181A1E;font-weight:600;"'
    : ""
  const disabledStyle = inline
    ? 'style="display:inline-flex;align-items:center;justify-content:center;min-width:2rem;height:2rem;padding:0 0.5rem;border:1px solid rgba(0,0,0,0.12);border-radius:0.375rem;box-sizing:border-box;color:#9CA3AF;pointer-events:none;cursor:not-allowed;"'
    : 'style="opacity:0.45;cursor:not-allowed;"'

  const links: string[] = []

  // 上一页：首页时禁用
  if (page <= 1) {
    links.push(
      `<span class="disabled" aria-disabled="true" ${disabledStyle}>上一页</span>`
    )
  } else {
    links.push(`<a href="${hrefFor(page - 1)}" ${linkStyle}>上一页</a>`)
  }

  for (let p = 1; p <= totalPages; p++) {
    if (p === page) {
      links.push(`<span class="active" ${activeStyle}>${p}</span>`)
    } else {
      links.push(`<a href="${hrefFor(p)}" ${linkStyle}>${p}</a>`)
    }
  }

  // 下一页：末页时禁用
  if (page >= totalPages) {
    links.push(
      `<span class="disabled" aria-disabled="true" ${disabledStyle}>下一页</span>`
    )
  } else {
    links.push(`<a href="${hrefFor(page + 1)}" ${linkStyle}>下一页</a>`)
  }

  return links.join("")
}

function mappedElements(root: Element, mapKey?: string): Element[] {
  const selector = mapKey ? `[data-map="${mapKey}"]` : "[data-map]"
  if (root.matches(selector)) return [root]
  return Array.from(root.querySelectorAll(selector))
}

function removeListRegion(container: Element): void {
  const parent = container.parentElement
  container.remove()
  if (!parent) return
  const tag = parent.tagName.toLowerCase()
  if (tag === "main" || tag === "body" || tag === "html") return
  const hasContentChild = Array.from(parent.children).some((child) =>
    child.hasAttribute("data-content")
  )
  if (!hasContentChild) parent.remove()
}

/** 按导航项的 target 设置链接打开方式；默认当前窗口，并清理模板可能残留的 target/rel。 */
function applyLinkTarget(linkEl: Element, target?: LinkTarget): void {
  if (target === "_blank") {
    linkEl.setAttribute("target", "_blank")
    const rel = (linkEl.getAttribute("rel") ?? "")
      .split(/\s+/)
      .filter((token) => token && token !== "noopener" && token !== "noreferrer")
    linkEl.setAttribute("rel", [...rel, "noopener", "noreferrer"].join(" "))
  } else {
    linkEl.removeAttribute("target")
  }
}

function renderNavField(doc: Document, key: string, field: NavField): void {
  const navs = doc.querySelectorAll(`[data-content="${key}"]`)
  if (navs.length === 0 || field.items.length === 0) return

  const tempDoc = new JSDOM(field.itemTemplate).window.document
  const templateEl = tempDoc.body.firstElementChild

  const renderedItems = (item: { label: string; href: string; target?: LinkTarget }): string => {
    const base = field.itemTemplate
      .replace("{href}", item.href)
      .replace("{label}", item.label)
    // 字符串兜底路径没有 DOM 可操作，用正则同步 target 与 rel，保持与 DOM 路径一致。
    const withoutTarget = base
      .replace(/\s+target=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s+rel=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    if (item.target !== "_blank") return withoutTarget
    return withoutTarget.replace(/^(\s*<a\b)/i, '$1 target="_blank" rel="noopener noreferrer"')
  }

  for (const nav of navs) {
    const host = findNavListHost(nav)
    const isListHost = host && host.matches("ul, ol")

    const target = host ?? nav
    target.innerHTML = ""

    if (!templateEl) {
      target.innerHTML = field.items.map(renderedItems).join("")
      continue
    }

    const templateTag = templateEl.tagName.toLowerCase()
    const wrapInLi =
      isListHost && templateTag !== "li" && templateTag !== "ul" && templateTag !== "ol"

    for (const item of field.items) {
      const clone = templateEl.cloneNode(true) as Element
      // 登记为导航项：其文字由导航项数据驱动，
      // 后续的文本字段渲染（blog-title 等）不得覆盖它。
      renderedNavItems.add(clone)
      const linkEl =
        clone.matches("a, [data-href]")
          ? clone
          : clone.querySelector<Element>("a[href], [data-href]")
      if (linkEl) {
        if (linkEl.hasAttribute("href")) linkEl.setAttribute("href", item.href)
        else if (linkEl.hasAttribute("data-href")) linkEl.setAttribute("data-href", item.href)
        applyLinkTarget(linkEl, item.target)
        linkEl.textContent = item.label
      } else {
        clone.textContent = `${item.label}`
      }
      if (wrapInLi) {
        const li = doc.createElement("li")
        renderedNavItems.add(li)
        li.appendChild(clone)
        target.appendChild(li)
      } else {
        target.appendChild(clone)
      }
    }
  }
}

/** 找到导航里的"链接列表容器"：优先匹配 class 语义（nav-links/nav-menu/menu），再退回 ul/ol */
function findNavListHost(nav: Element): Element | null {
  const lists = Array.from(nav.querySelectorAll("ul, ol"))
  const byClass = lists.find((l) =>
    /(^|[-_\s])(nav-links|nav-menu|nav_list|menu|links|list)([-_\s]|$)/i.test(
      (l.getAttribute("class") ?? "") + " " + (l.id ?? "")
    )
  )
  if (byClass) return byClass
  const byLinks = lists.find((l) => l.querySelector("[href], [data-href]"))
  return byLinks ?? null
}
