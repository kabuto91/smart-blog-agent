"use client"

import { useState, useMemo, useRef, useEffect } from "react"
import { createPortal } from "react-dom"
import Editor from "react-simple-code-editor"
import Prism from "prismjs"
import "prismjs/components/prism-markdown"
import { marked } from "marked"
import { normalizeArticleImageUrls } from "@smart-blog/core/lib/markdown"
import {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import {
  Loader2,
  ImagePlus,
  MoreHorizontal,
  Plus,
  Upload,
  X,
  Sparkles,
  Send,
  ChevronDown,
  ChevronUp,
} from "lucide-react"
import { ArticleGenerateDialog } from "./article-generate-dialog"
import { useAppStore } from "@/lib/store/app-store"
import {
  collectPastedImages,
  imageMarkdown,
  insertTextAtSelection,
  type TextSelection,
} from "@/lib/article-editor-paste"
import { generateArticleSlug } from "@smart-blog/core/lib/article-slug"
import type {
  ArticleListItem,
  CategoryListItem,
  TagListItem,
} from "@smart-blog/core/lib/articles"
import type { CollectionListItem } from "@smart-blog/core/lib/collections"

interface ArticleEditorDialogProps {
  /** true 时以页面内嵌(tab)形式渲染，不弹窗。 */
  inline?: boolean
  /** 内嵌模式下点“取消/返回列表”时回调。 */
  onConfirmClose?: () => void
  /** 仅弹窗模式下使用。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  article: ArticleListItem | null
  categories: CategoryListItem[]
  tags: TagListItem[]
  collections: CollectionListItem[]
  onSaved: (article: ArticleListItem) => void
  onTagCreated?: (tag: TagListItem) => void
  onCollectionCreated?: (collection: CollectionListItem) => void
}

function highlightMarkdown(code: string) {
  return Prism.highlight(code, Prism.languages.markdown, "markdown")
}

const prismStyles = `
.md-editor .token.title.important,
.md-editor .token.heading { color: #dd4a68; font-weight: 600; }
.md-editor .token.code { color: #e90; }
.md-editor .token.list,
.md-editor .token.bullet { color: #905; }
.md-editor .token.url { color: #07a; }
.md-editor .token.string { color: #690; }
.md-editor .token.emphasis,
.md-editor .token.italic { font-style: italic; }
.md-editor .token.strong { font-weight: bold; }
`

const previewStyles = `
.article-preview { line-height: 1.75; color: #1C1C1E; word-break: break-word; }
.article-preview h1, .article-preview h2, .article-preview h3, .article-preview h4 {
  margin: 1.2em 0 0.5em; line-height: 1.4; font-weight: 600; }
.article-preview h1 { font-size: 1.5rem; }
.article-preview h2 { font-size: 1.25rem; }
.article-preview h3 { font-size: 1.1rem; }
.article-preview p { margin: 0.6em 0; }
.article-preview ul, .article-preview ol { margin: 0.6em 0; padding-left: 1.5em; }
.article-preview li { margin: 0.25em 0; }
.article-preview a { color: #E5A83D; text-decoration: underline; }
.article-preview blockquote {
  margin: 0.8em 0; padding: 0.5em 1em; border-left: 3px solid #E5A83D;
  background: #F5F4F1; color: #6B7280; }
.article-preview code { background: #F5F4F1; padding: 0.15em 0.4em; border-radius: 4px; font-size: 0.9em; }
.article-preview pre {
  background: #181A1E; color: #E5E5E5; padding: 1em; border-radius: 8px;
  overflow-x: auto; margin: 0.8em 0; }
.article-preview pre code { background: transparent; padding: 0; color: inherit; }
.article-preview img { max-width: 100%; height: auto; border-radius: 8px; }
.article-preview table { border-collapse: collapse; margin: 0.8em 0; width: 100%; }
.article-preview th, .article-preview td { border: 1px solid rgba(0,0,0,0.1); padding: 0.4em 0.6em; }
.article-preview hr { border: none; border-top: 1px solid rgba(0,0,0,0.1); margin: 1.2em 0; }
`

interface EditorChromeProps {
  inline: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  title: string
  children: React.ReactNode
}

/** 编辑器外壳：弹窗模式渲染 Dialog，内嵌模式渲染带标题栏的页面区块。 */
function EditorChrome({
  inline,
  open,
  onOpenChange,
  title,
  children,
}: EditorChromeProps) {
  if (inline) {
    return (
      <div className="flex h-[calc(100dvh-150px)] min-h-[420px] flex-col overflow-hidden rounded-xl border border-black/[0.06] bg-white">
        {children}
      </div>
    )
  }
  return (
    <Dialog open={open ?? false} onOpenChange={onOpenChange ?? (() => {})}>
      <DialogPortal>
        <DialogOverlay />
        <DialogContent
          className="sm:max-w-6xl lg:max-w-7xl"
          showCloseButton={false}
        >
          <DialogTitle className="pb-3 text-[#1C1C1E]">{title}</DialogTitle>
          {children}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}

export function ArticleEditorDialog({
  open,
  onOpenChange,
  article,
  categories,
  tags,
  collections,
  onSaved,
  onTagCreated,
  onCollectionCreated,
  inline = false,
  onConfirmClose,
}: ArticleEditorDialogProps) {
  const [title, setTitle] = useState(article?.title ?? "")
  const [slug, setSlug] = useState(article?.slug ?? generateArticleSlug())
  const [excerpt, setExcerpt] = useState(article?.excerpt ?? "")
  const [coverImage, setCoverImage] = useState(article?.coverImage ?? "")
  const [content, setContent] = useState(article?.content ?? "")
  const [published, setPublished] = useState(article?.published ?? false)
  const [categoryId, setCategoryId] = useState<string>(article?.category?.id ?? "")
  const [tagIds, setTagIds] = useState<string[]>(article?.tags.map((t) => t.id) ?? [])
  const [collectionIds, setCollectionIds] = useState<string[]>(
    article?.collections.map((c) => c.id) ?? []
  )
  const [uploading, setUploading] = useState(false)
  const [coverUploading, setCoverUploading] = useState(false)
  const [coverGenerating, setCoverGenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [unbinding, setUnbinding] = useState(false)
  const [juejinArticleId, setJuejinArticleId] = useState<string | null>(
    article?.juejinArticleId ?? null
  )
  const [bindInput, setBindInput] = useState("")
  const [binding, setBinding] = useState(false)
  const [publishResult, setPublishResult] = useState<{
    url?: string
    status?: string
    message?: string
    error?: string
  } | null>(null)
  const [error, setError] = useState("")
  const [newTagName, setNewTagName] = useState("")
  const [addingTag, setAddingTag] = useState(false)
  const [tagQuery, setTagQuery] = useState("")
  const [tagOpen, setTagOpen] = useState(false)
  const [settingsExpanded, setSettingsExpanded] = useState(false)
  const [coverUrlOpen, setCoverUrlOpen] = useState(false)
  const [tagDropdownStyle, setTagDropdownStyle] = useState<React.CSSProperties>({})
  const [newCollectionName, setNewCollectionName] = useState("")
  const [addingCollection, setAddingCollection] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const pendingCursorRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const tagInputRef = useRef<HTMLInputElement>(null)
  const editorTouchedRef = useRef(false)
  const [showBindInput, setShowBindInput] = useState(false)
  // 小屏（<lg）用标签页切换 源码/预览；设置始终固定在顶部折叠区
  const [mobileTab, setMobileTab] = useState<"source" | "preview">("source")
  const [generateOpen, setGenerateOpen] = useState(false)

  // 生图模型配置已生效时才展示「AI 生成封面」按钮
  const imageGenConfigured = useAppStore((s) => s.imageGenConfigured)
  const loadCapabilities = useAppStore((s) => s.loadCapabilities)
  useEffect(() => {
    void loadCapabilities()
  }, [loadCapabilities])

  // 标签下拉通过 portal 固定定位，避免被设置浮层的 overflow 裁切
  useEffect(() => {
    if (!tagOpen) return
    function updatePosition() {
      const rect = tagInputRef.current?.getBoundingClientRect()
      if (!rect) return
      const spaceBelow = window.innerHeight - rect.bottom
      if (spaceBelow >= 140) {
        setTagDropdownStyle({
          top: rect.bottom + 4,
          left: rect.left,
          width: rect.width,
          maxHeight: Math.min(176, spaceBelow - 12),
        })
      } else {
        const maxHeight = Math.min(176, Math.max(80, rect.top - 16))
        setTagDropdownStyle({
          top: Math.max(8, rect.top - maxHeight - 4),
          left: rect.left,
          width: rect.width,
          maxHeight,
        })
      }
    }
    updatePosition()
    window.addEventListener("resize", updatePosition)
    window.addEventListener("scroll", updatePosition, true)
    return () => {
      window.removeEventListener("resize", updatePosition)
      window.removeEventListener("scroll", updatePosition, true)
    }
  }, [tagOpen])

  const previewHtml = useMemo(
    () =>
      inline || open
        ? (marked.parse(normalizeArticleImageUrls(content), {
            async: false,
          }) as string)
        : "",
    [content, open, inline]
  )

  // 标签下拉过滤结果：排除已选，按输入匹配，最多展示 50 条
  const filteredTags = useMemo(() => {
    const q = tagQuery.trim().toLowerCase()
    return tags
      .filter((t) => !tagIds.includes(t.id))
      .filter((t) => !q || t.name.toLowerCase().includes(q))
      .slice(0, 50)
  }, [tags, tagIds, tagQuery])

  function handleTitleChange(value: string) {
    setTitle(value)
  }

  function toggleTag(id: string) {
    setTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    )
  }

  function toggleCollection(id: string) {
    setCollectionIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]
    )
  }

  async function handleAddCollection() {
    const name = newCollectionName.trim()
    if (!name) return
    setAddingCollection(true)
    setError("")
    try {
      const res = await fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "创建合集失败")
      setNewCollectionName("")
      setCollectionIds((prev) => [...prev, data.id])
      onCollectionCreated?.(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建合集失败")
    } finally {
      setAddingCollection(false)
    }
  }

  async function handleAddTag() {
    const name = newTagName.trim()
    if (!name) return
    setAddingTag(true)
    setError("")
    try {
      const res = await fetch("/api/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "创建标签失败")
      setNewTagName("")
      setTagIds((prev) => [...prev, data.id])
      onTagCreated?.(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建标签失败")
    } finally {
      setAddingTag(false)
    }
  }

  function handleCodeChange(value: string) {
    setContent(value)
  }

  function trackSelection() {
    editorTouchedRef.current = true
  }

  /** 复用现有 /api/uploads：FormData 上传，成功返回图片 URL */
  async function uploadImageFile(file: File): Promise<string> {
    const formData = new FormData()
    formData.append("file", file)
    const res = await fetch("/api/uploads", { method: "POST", body: formData })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "上传失败")
    return data.url
  }

  /** 上传前同步捕获光标，异步完成后用函数式更新插入，避免覆盖期间的编辑 */
  function captureSelection(): TextSelection | null {
    const ta = containerRef.current?.querySelector("textarea")
    if (!editorTouchedRef.current || !ta) return null
    return { start: ta.selectionStart, end: ta.selectionEnd }
  }

  function insertAtCursor(text: string, selection: TextSelection | null) {
    setContent((prev) => {
      const result = insertTextAtSelection(prev, text, selection)
      pendingCursorRef.current = result.cursor
      return result.content
    })
    requestAnimationFrame(() => {
      const pos = pendingCursorRef.current
      const ta = containerRef.current?.querySelector("textarea")
      if (ta && pos !== null) {
        ta.setSelectionRange(pos, pos)
        ta.focus()
        pendingCursorRef.current = null
      }
    })
  }

  async function handleUpload(file: File) {
    setUploading(true)
    setError("")
    const selection = captureSelection()

    try {
      const url = await uploadImageFile(file)
      insertAtCursor(imageMarkdown(file, url), selection)
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败")
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  /** 剪贴板含图片时拦截默认粘贴，全部上传后按原顺序一次性插入光标处 */
  async function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const files = collectPastedImages(Array.from(e.clipboardData.items))
    if (files.length === 0) return
    e.preventDefault()
    if (uploading) return

    const selection = captureSelection()
    setUploading(true)
    setError("")
    try {
      const results = await Promise.all(
        files.map(async (file) => {
          try {
            return { file, url: await uploadImageFile(file), error: "" }
          } catch (err) {
            return {
              file,
              url: "",
              error: err instanceof Error ? err.message : "上传失败",
            }
          }
        })
      )
      const markdown = results
        .filter((r) => r.url)
        .map((r) => imageMarkdown(r.file, r.url))
        .join("\n")
      if (markdown) insertAtCursor(markdown, selection)

      const failed = results.filter((r) => r.error)
      if (failed.length > 0) {
        const names = failed.map((r) => r.file.name || "image").join("、")
        setError(`图片上传失败：${names}（${failed[0].error}）`)
      }
    } finally {
      setUploading(false)
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) handleUpload(file)
  }

  async function handleCoverUpload(file: File) {
    setCoverUploading(true)
    setError("")
    try {
      setCoverImage(await uploadImageFile(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败")
    } finally {
      setCoverUploading(false)
      if (coverInputRef.current) coverInputRef.current.value = ""
    }
  }

  function handleCoverFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) handleCoverUpload(file)
  }

  async function handleGenerateCover() {
    setCoverGenerating(true)
    setError("")
    try {
      const res = await fetch("/api/articles/generate-cover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          excerpt: excerpt.trim(),
          content,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "生成封面失败")
      setCoverImage(data.url)
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成封面失败")
    } finally {
      setCoverGenerating(false)
    }
  }

  async function handleSave() {
    if (!title.trim()) {
      setError("请填写文章标题")
      return
    }
    if (!slug.trim()) {
      setError("请填写 slug（用于博客链接）")
      return
    }
    setSaving(true)
    setError("")
    try {
      const body = {
        title: title.trim(),
        slug: slug.trim(),
        content,
        excerpt: excerpt.trim() || undefined,
        coverImage: coverImage.trim() || null,
        published,
        categoryId: categoryId || null,
        tagIds,
        collectionIds,
      }
      const url = article ? `/api/articles/${article.id}` : "/api/articles"
      const res = await fetch(url, {
        method: article ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "保存失败")
      onSaved(data)
      onOpenChange?.(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  async function handlePublishToJuejin(forceNew = false) {
    if (!article?.id) {
      setError("请先保存文章后再发布到掘金")
      return
    }
    if (!title.trim()) {
      setError("请填写文章标题")
      return
    }
    setPublishing(true)
    setPublishResult(null)
    setError("")
    try {
      const res = await fetch("/api/juejin/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: article.id,
          forceNew,
          category: categoryId
            ? categories.find((c) => c.id === categoryId)?.name
            : undefined,
          tags: tagIds
            .map((id) => tags.find((t) => t.id === id)?.name)
            .filter((n): n is string => Boolean(n)),
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setPublishResult({ error: data.error || "发布到掘金失败" })
      } else {
        setJuejinArticleId(data.juejinArticleId ?? null)
        // 同步到父级列表，避免关闭重开后回退到旧绑定状态
        if (article) {
          onSaved({ ...article, juejinArticleId: data.juejinArticleId ?? null })
        }
        setPublishResult({
          url: data.url,
          status: data.status,
          message: data.message,
        })
      }
    } catch (e) {
      setPublishResult({
        error: e instanceof Error ? e.message : "发布到掘金失败",
      })
    } finally {
      setPublishing(false)
    }
  }

  function handleForceNewPublish() {
    if (
      !window.confirm(
        "将强制新增一篇掘金文章（原绑定将被新文章覆盖）。确定继续？"
      )
    ) {
      return
    }
    handlePublishToJuejin(true)
  }

  async function handleUnbindJuejin() {
    if (!article?.id) return
    setUnbinding(true)
    setError("")
    try {
      const res = await fetch("/api/juejin/unbind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleId: article.id }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "解除绑定失败")
      setJuejinArticleId(null)
      if (article) onSaved({ ...article, juejinArticleId: null })
      setPublishResult({ message: "已解除掘金绑定，下次发布将走新增流程" })
    } catch (e) {
      setError(e instanceof Error ? e.message : "解除绑定失败")
    } finally {
      setUnbinding(false)
    }
  }

  async function handleBindJuejin() {
    if (!article?.id || !bindInput.trim()) return
    setBinding(true)
    setError("")
    try {
      const res = await fetch("/api/juejin/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: article.id,
          juejinArticleId: bindInput.trim(),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "绑定失败")
      setJuejinArticleId(data.juejinArticleId)
      setBindInput("")
      if (article) onSaved({ ...article, juejinArticleId: data.juejinArticleId })
      setPublishResult({
        message: `已绑定掘金文章 #${data.juejinArticleId}，再次发布将自动更新该文章`,
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : "绑定失败")
    } finally {
      setBinding(false)
    }
  }

  return (
    <>
      <EditorChrome
        inline={inline}
        open={open}
        onOpenChange={onOpenChange}
        title={article ? "编辑文章" : "新建文章"}
      >
        <div
          className={`flex min-h-0 flex-col gap-3 ${
            inline
              ? "min-w-0 flex-1 px-5 pt-3 pb-4"
              : "h-[min(78vh,760px)] min-h-[520px] pt-2"
          }`}
        >
            {/* 标题常驻置顶 */}
            <div className="flex shrink-0 items-center gap-3">
              <Input
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder="输入文章标题…"
                className="h-auto min-w-0 flex-1 border-none bg-transparent px-0 py-1 text-2xl font-semibold shadow-none placeholder:font-normal placeholder:text-[#9CA3AF] focus-visible:ring-0"
              />
              <div className="flex shrink-0 items-center gap-2 pb-1">
                <span className="hidden text-xs text-[#9CA3AF] sm:inline">
                  {published ? "前台可见" : "草稿"}
                </span>
                {inline && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onConfirmClose?.()}
                  >
                    返回列表
                  </Button>
                )}
              </div>
            </div>

            {/* 文章设置：默认折叠为一行摘要，展开时用浮层覆盖编辑区 */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (settingsExpanded) {
                    setTagOpen(false)
                    setCoverUrlOpen(false)
                  }
                  setSettingsExpanded((v) => !v)
                }}
                aria-expanded={settingsExpanded}
                aria-controls="article-settings-panel"
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-black/[0.06] bg-[#FAF9F6] px-3 py-2 text-left transition-colors hover:bg-[#F5F4F1]"
              >
                <span className="shrink-0 text-xs font-medium text-[#6B7280]">
                  文章设置
                </span>
                <span className="h-3.5 w-px shrink-0 bg-black/[0.08]" />
                <span className="max-w-[150px] truncate text-xs text-[#1C1C1E]">
                  分类：
                  {categories.find((c) => c.id === categoryId)?.name ?? "未分类"}
                </span>
                <span className="hidden shrink-0 text-xs text-[#1C1C1E] sm:inline">
                  标签：{tagIds.length}
                </span>
                <span className="hidden shrink-0 text-xs text-[#1C1C1E] md:inline">
                  封面：{coverImage ? "已设置" : "未设置"}
                </span>
                <span className="hidden min-w-0 flex-1 truncate text-xs text-[#9CA3AF] xl:inline">
                  Slug：{slug}
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-[#6B7280]">
                  {settingsExpanded ? "收起" : "展开"}
                  {settingsExpanded ? (
                    <ChevronUp className="size-3.5" />
                  ) : (
                    <ChevronDown className="size-3.5" />
                  )}
                </span>
              </button>
              {settingsExpanded && (
                <div
                  id="article-settings-panel"
                  className="absolute inset-x-0 top-full z-20 mt-2 max-h-[min(52vh,380px)] overflow-y-auto rounded-xl border border-black/[0.08] bg-white p-4 shadow-lg"
                >
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">

                <div>
                  <label
                    className="mb-1 block text-xs font-medium text-[#6B7280]"
                    title="博客链接，自动生成随机 id，需唯一"
                  >
                    Slug
                  </label>
                  <Input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="1760000000-a1b2c"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                    分类
                  </label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <option value="">未分类</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                    摘要
                  </label>
                  <Input
                    value={excerpt}
                    onChange={(e) => setExcerpt(e.target.value)}
                    placeholder="留空时自动从正文生成"
                  />
                </div>
                <div>
                  <label
                    className="mb-1 block text-xs font-medium text-[#6B7280]"
                    title="有封面时列表卡片与详情页顶部展示，无封面时隐藏图片块"
                  >
                    封面图
                  </label>
                  <div className="flex items-start gap-3">
                    <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-black/[0.06] bg-[#F9F9F8]">
                      {coverImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={coverImage}
                          alt="文章封面"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-xs text-[#9CA3AF]">未设置</span>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => coverInputRef.current?.click()}
                        disabled={coverUploading || coverGenerating}
                        className="h-7"
                      >
                        {coverUploading ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Upload className="size-3.5" />
                        )}
                        上传封面
                      </Button>
                      {imageGenConfigured === true && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleGenerateCover}
                          disabled={coverGenerating || coverUploading}
                          className="h-7"
                          title="根据文章标题、摘要与正文自动 AI 生成封面图"
                        >
                          {coverGenerating ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="size-3.5" />
                          )}
                          {coverGenerating
                            ? "生成中…"
                            : coverImage
                              ? "重新生成"
                              : "AI 生成"}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setCoverUrlOpen((v) => !v)}
                        className="h-7 text-[#6B7280]"
                      >
                        手动链接
                      </Button>
                      {coverImage && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setCoverImage("")}
                          className="h-7 text-red-400 hover:text-red-500"
                        >
                          <X className="size-3.5" />
                          移除
                        </Button>
                      )}
                    </div>
                  </div>
                  {coverUrlOpen && (
                    <Input
                      value={coverImage}
                      onChange={(e) => setCoverImage(e.target.value)}
                      className="mt-2 h-8"
                      placeholder="输入封面图片链接"
                    />
                  )}
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                    onChange={handleCoverFileChange}
                    className="hidden"
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label
                      className="text-xs font-medium text-[#6B7280]"
                      title="输入搜索并选择，可多选"
                    >
                      标签
                    </label>
                    {!addingTag ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setAddingTag(true)}
                        className="gap-0.5 text-[#E5A83D] hover:text-[#D4A035]"
                      >
                        <Plus className="size-3" />
                        新建标签
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Input
                          value={newTagName}
                          onChange={(e) => setNewTagName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              handleAddTag()
                            }
                          }}
                          placeholder="标签名称"
                          className="h-6 w-32 px-2 text-xs"
                          autoFocus
                        />
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={handleAddTag}
                          disabled={addingTag}
                          className="text-[#E5A83D] hover:text-[#D4A035]"
                        >
                          {addingTag ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Plus className="size-3" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => {
                            setAddingTag(false)
                            setNewTagName("")
                          }}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    )}
                  </div>

                  {tags.some((t) => tagIds.includes(t.id)) && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {tags
                        .filter((t) => tagIds.includes(t.id))
                        .map((t) => (
                          <span
                            key={t.id}
                            className="flex items-center gap-1 rounded-full border border-[#E5A83D] bg-[#E5A83D] px-2.5 py-0.5 text-xs text-[#181A1E]"
                          >
                            {t.name}
                            <button
                              type="button"
                              onClick={() => toggleTag(t.id)}
                              className="text-[#181A1E]/60 hover:text-[#181A1E]"
                              aria-label={`移除标签 ${t.name}`}
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                        ))}
                    </div>
                  )}

                  <div
                    className="relative"
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node))
                        setTagOpen(false)
                    }}
                  >
                    <Input
                      ref={tagInputRef}
                      value={tagQuery}
                      onChange={(e) => setTagQuery(e.target.value)}
                      onFocus={() => setTagOpen(true)}
                      placeholder={
                        tagIds.length
                          ? `已选 ${tagIds.length} 个，输入标签名筛选…`
                          : "输入标签名搜索选择…"
                      }
                      className="h-8 w-full"
                    />
                    {tagOpen &&
                      typeof document !== "undefined" &&
                      createPortal(
                        <div
                          data-tag-dropdown=""
                          style={tagDropdownStyle}
                          onMouseDown={(e) => e.preventDefault()}
                          className="fixed z-[70] overflow-y-auto rounded-lg border border-black/[0.06] bg-white shadow-lg"
                        >
                          {filteredTags.length > 0 ? (
                            filteredTags.map((t) => (
                              <button
                                key={t.id}
                                type="button"
                                onClick={() => toggleTag(t.id)}
                                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-sm text-[#1C1C1E] hover:bg-[#F5F4F1]"
                              >
                                <span>{t.name}</span>
                              </button>
                            ))
                          ) : (
                            <p className="px-2.5 py-1.5 text-xs text-[#6B7280]/60">
                              {tagQuery.trim()
                                ? "无匹配标签，可点击右上角新建"
                                : "无更多可选的标签"}
                            </p>
                          )}
                        </div>,
                        document.body
                      )}
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label
                      className="text-xs font-medium text-[#6B7280]"
                      title="点击切换，可多选"
                    >
                      合集
                    </label>
                    {!addingCollection ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setAddingCollection(true)}
                        className="gap-0.5 text-[#E5A83D] hover:text-[#D4A035]"
                      >
                        <Plus className="size-3" />
                        新建合集
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <Input
                          value={newCollectionName}
                          onChange={(e) => setNewCollectionName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              handleAddCollection()
                            }
                          }}
                          placeholder="合集名称"
                          className="h-6 w-32 px-2 text-xs"
                          autoFocus
                        />
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={handleAddCollection}
                          disabled={addingCollection}
                          className="text-[#E5A83D] hover:text-[#D4A035]"
                        >
                          {addingCollection ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Plus className="size-3" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => {
                            setAddingCollection(false)
                            setNewCollectionName("")
                          }}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    )}
                  </div>
                  {collections.length > 0 || collectionIds.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {collections.map((c) => {
                        const selected = collectionIds.includes(c.id)
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => toggleCollection(c.id)}
                            className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                              selected
                                ? "border-[#E5A83D] bg-[#E5A83D] text-[#181A1E]"
                                : "border-black/[0.08] bg-white text-[#6B7280] hover:border-[#E5A83D]/40"
                            }`}
                          >
                            {c.name}
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-[#6B7280]/60">
                      暂无合集，可点击右上角新建
                    </p>
                  )}
                </div>
              
                  </div>
                </div>
              )}
            </div>

            {/* 小屏标签切换：<lg 时一次只展示一个区域 */}
            <div className="flex shrink-0 gap-1 rounded-lg bg-[#F5F4F1] p-1 lg:hidden">
              {([
                ["source", "Markdown 源码"],
                ["preview", "实时预览"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMobileTab(key)}
                  className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    mobileTab === key
                      ? "bg-white text-[#1C1C1E] shadow-sm"
                      : "text-[#6B7280] hover:text-[#1C1C1E]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* 主体：源码 | 预览 */}
            <div className="flex min-h-0 flex-1 gap-3 overflow-hidden max-lg:flex-col">
              {/* Left: code editor */}
              <div
                className={`min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-black/[0.06] bg-white ${
                  mobileTab === "source" ? "flex" : "hidden lg:flex"
                }`}
              >
                <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5">
                    <span className="text-xs text-[#6B7280]">Markdown 源码</span>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setGenerateOpen(true)}
                        className="h-6 gap-1 text-xs text-[#E5A83D] hover:text-[#D4A035]"
                        title="根据主题与写作要求生成文章正文"
                      >
                        <Sparkles className="size-3" />
                        AI 生成
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={uploading}
                        className="h-6 gap-1 text-xs text-[#E5A83D] hover:text-[#D4A035]"
                        title="图片会以 markdown 语法插入光标处（编辑器未聚焦时追加到末尾）；也支持直接 Ctrl+V 粘贴图片"
                      >
                        {uploading ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <ImagePlus className="size-3" />
                        )}
                        插图
                      </Button>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </div>
                  <div
                    ref={containerRef}
                    onPaste={handlePaste}
                    className="min-h-0 flex-1 overflow-auto bg-[#FCFCFA]"
                  >
                    <Editor
                      className="md-editor"
                      value={content}
                      onValueChange={handleCodeChange}
                      highlight={highlightMarkdown}
                      onFocus={trackSelection}
                      padding={16}
                      textareaClassName="focus:outline-none"
                      style={{
                        fontFamily:
                          '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace',
                        fontSize: 13,
                        lineHeight: 1.7,
                        minHeight: "100%",
                      }}
                    />
                  </div>
                </div>

                {/* Right: preview */}
                <div
                  className={`min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-black/[0.06] bg-white ${
                    mobileTab === "preview" ? "flex" : "hidden lg:flex"
                  }`}
                >
                <div className="border-b border-black/[0.06] px-3 py-1.5">
                  <span className="text-xs text-[#6B7280]">实时预览</span>
                </div>
                <div className="article-preview min-h-0 flex-1 overflow-auto bg-white p-4">
                  {previewHtml ? (
                    <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
                  ) : (
                    <p className="text-sm text-[#6B7280]/60">
                      在左侧输入 markdown，右侧实时预览渲染效果
                    </p>
                  )}
                </div>
                </div>
            </div>

            {/* 状态提示条 */}
            {error && (
              <div className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-500">
                {error}
              </div>
            )}

            {publishResult && (
              <div className="shrink-0 rounded-lg border border-black/[0.06] bg-white px-3 py-2 text-sm">
                {publishResult.error ? (
                  <p className="text-red-500">{publishResult.error}</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-[#1C1C1E]">
                      {publishResult.message || (
                        <>
                          掘金发布成功
                          {publishResult.status === "auditing" && "（审核中）"}
                        </>
                      )}
                    </p>
                    {publishResult.url && (
                      <a
                        href={publishResult.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#E5A83D] underline"
                      >
                        {publishResult.url}
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}

            {showBindInput && (
              <div className="flex shrink-0 items-center gap-2 rounded-lg border border-black/[0.06] bg-[#FAF9F6] px-3 py-2">
                <Input
                  value={bindInput}
                  onChange={(e) => setBindInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      handleBindJuejin()
                    }
                  }}
                  placeholder="粘贴掘金文章链接或 ID 手动绑定"
                  className="h-7 min-w-0 flex-1 px-2 text-xs"
                  autoFocus
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleBindJuejin}
                  disabled={binding || !bindInput.trim()}
                  className="h-7"
                >
                  {binding ? "绑定中…" : "绑定"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    setShowBindInput(false)
                    setBindInput("")
                  }}
                  aria-label="取消绑定"
                >
                  <X className="size-3" />
                </Button>
              </div>
            )}

            {/* 底部操作栏 */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-black/[0.06] pt-3">
              <div className="flex min-w-0 items-center gap-3">
                <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm text-[#6B7280]">
                  <input
                    type="checkbox"
                    checked={published}
                    onChange={(e) => setPublished(e.target.checked)}
                    className="size-4 accent-[#E5A83D]"
                  />
                  发布到博客
                </label>
                {article?.id && juejinArticleId && (
                  <a
                    href={`https://juejin.cn/post/${juejinArticleId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="hidden max-w-[180px] truncate text-xs text-[#9CA3AF] underline-offset-2 hover:underline sm:inline"
                    title="掘金已绑定，再次发布将更新该文章"
                  >
                    掘金 #{juejinArticleId}
                  </a>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {article?.id && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-input text-[#6B7280] outline-none hover:bg-muted hover:text-[#1C1C1E]"
                          aria-label="掘金操作"
                          title="手动绑定 / 强制新增 / 解除绑定"
                        >
                          <MoreHorizontal className="size-4" />
                        </button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-48">
                      {!juejinArticleId && (
                        <DropdownMenuItem onClick={() => setShowBindInput(true)}>
                          手动绑定掘金文章
                        </DropdownMenuItem>
                      )}
                      {juejinArticleId && (
                        <>
                          <DropdownMenuItem onClick={handleForceNewPublish}>
                            强制新增掘金文章
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={handleUnbindJuejin}
                            disabled={unbinding || publishing}
                          >
                            {unbinding ? "解除中…" : "解除掘金绑定"}
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <Button
                  variant="outline"
                  onClick={() => handlePublishToJuejin(false)}
                  disabled={publishing || unbinding || !article?.id}
                  title={
                    juejinArticleId
                      ? "自动更新已绑定的掘金文章（不存在则自动新增）"
                      : article?.id
                        ? "自动发布到掘金"
                        : "请先保存文章"
                  }
                  className="gap-1.5"
                >
                  {publishing ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Send className="size-4" />
                  )}
                  {publishing
                    ? "发布中…"
                    : juejinArticleId
                      ? "更新到掘金"
                      : "发布到掘金"}
                </Button>
                {!inline && (
                  <Button variant="outline" onClick={() => onOpenChange?.(false)}>
                    取消
                  </Button>
                )}
                <Button
                  onClick={handleSave}
                  disabled={saving}
                  className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
                >
                  {saving ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    "保存"
                  )}
                </Button>
              </div>
            </div>
          </div>

          <style>{prismStyles}</style>
          <style>{previewStyles}</style>
      </EditorChrome>

    <ArticleGenerateDialog
      key={generateOpen ? "generate-open" : "generate-closed"}
      open={generateOpen}
      onOpenChange={setGenerateOpen}
      title={title}
      content={content}
      imageGenConfigured={imageGenConfigured}
      onApply={({ content: nextContent, title: nextTitle, excerpt: nextExcerpt, coverImage }) => {
        setContent(nextContent)
        if (nextTitle) {
          setTitle(nextTitle)
        }
        if (nextExcerpt) setExcerpt(nextExcerpt)
        if (coverImage) setCoverImage(coverImage)
      }}
    />
    </>
  )
}
