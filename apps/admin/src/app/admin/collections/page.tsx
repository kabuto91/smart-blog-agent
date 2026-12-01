"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Plus,
  Pencil,
  Trash2,
  Loader2,
  Library,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Search,
  ExternalLink,
  Download,
  Link,
  Unlink,
  Upload,
  Sparkles,
} from "lucide-react"
import type { ArticleListItem } from "@smart-blog/core/lib/articles"
import { useAppStore } from "@/lib/store/app-store"

interface CollectionItem {
  id: string
  name: string
  slug: string
  description: string | null
  coverImage: string | null
  articleCount: number
  juejinColumnId: string | null
  createdAt: string
}

interface JuejinColumn {
  columnId: string
  title: string
  abstract: string | null
}

interface CollectionArticle extends ArticleListItem {
  position: number
}

export default function CollectionsPage() {
  const imageGenConfigured = useAppStore((s) => s.imageGenConfigured)
  const loadCapabilities = useAppStore((s) => s.loadCapabilities)

  const [collections, setCollections] = useState<CollectionItem[]>([])
  const [allArticles, setAllArticles] = useState<ArticleListItem[]>([])
  const [loading, setLoading] = useState(true)

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<CollectionItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [name, setName] = useState("")
  const [slug, setSlug] = useState("")
  const [description, setDescription] = useState("")
  const [coverImage, setCoverImage] = useState("")
  const [generateCover, setGenerateCover] = useState(false)
  const [coverGenerating, setCoverGenerating] = useState(false)

  const [manageId, setManageId] = useState<string | null>(null)
  const [manageArticles, setManageArticles] = useState<CollectionArticle[]>([])
  const [manageLoading, setManageLoading] = useState(false)
  const [addSearch, setAddSearch] = useState("")
  const [reordering, setReordering] = useState(false)

  // 掘金专栏同步相关状态
  const [juejinAvailable, setJuejinAvailable] = useState(false)
  const [juejinColumns, setJuejinColumns] = useState<JuejinColumn[]>([])
  const [importing, setImporting] = useState(false)
  const [pushToJuejin, setPushToJuejin] = useState(false)
  const [bindTarget, setBindTarget] = useState<CollectionItem | null>(null)
  const [bindBusy, setBindBusy] = useState(false)
  const [pushTarget, setPushTarget] = useState<CollectionItem | null>(null)
  const [pushing, setPushing] = useState(false)

  useEffect(() => {
    void loadCapabilities()
  }, [loadCapabilities])

  useEffect(() => {
    let cancelled = false
    Promise.all([fetch("/api/collections"), fetch("/api/articles")])
      .then(async (res) => {
        const [collectionsData, articlesData] = await Promise.all(
          res.map((r) => r.json())
        )
        if (cancelled) return
        setCollections(collectionsData)
        setAllArticles(articlesData)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 探测掘金 Cookie 是否已配置，并预取本人专栏列表（供绑定用）
  useEffect(() => {
    let cancelled = false
    fetch("/api/juejin/columns")
      .then(async (res) => {
        if (cancelled) return
        if (!res.ok) {
          setJuejinAvailable(false)
          return
        }
        const data = await res.json()
        if (Array.isArray(data)) {
          setJuejinAvailable(true)
          setJuejinColumns(data)
        }
      })
      .catch(() => {
        if (!cancelled) setJuejinAvailable(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 从掘金导入专栏为本地合集
  async function handleImport() {
    setImporting(true)
    setError("")
    try {
      const res = await fetch("/api/juejin/columns/import", { method: "POST" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "导入失败")
      window.alert(data.message)
      const collectionsRes = await fetch("/api/collections")
      if (collectionsRes.ok) setCollections(await collectionsRes.json())
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败")
    } finally {
      setImporting(false)
    }
  }

  // 绑定 / 解绑掘金专栏
  async function handleBind(collectionId: string, columnId: string | null) {
    setBindBusy(true)
    try {
      const res = await fetch(`/api/collections/${collectionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ juejinColumnId: columnId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "操作失败")
      setCollections((prev) =>
        prev.map((c) =>
          c.id === collectionId
            ? { ...c, juejinColumnId: data.juejinColumnId ?? null }
            : c
        )
      )
      if (bindTarget?.id === collectionId) {
        setBindTarget((t) => (t ? { ...t, juejinColumnId: data.juejinColumnId ?? null } : t))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败")
    } finally {
      setBindBusy(false)
    }
  }

  // 推送本地合集信息到掘金专栏（新建 / 绑定同名 / 更新已绑定）
  async function handlePush() {
    if (!pushTarget) return
    setPushing(true)
    setError("")
    try {
      const res = await fetch("/api/juejin/columns/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ collectionId: pushTarget.id }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "推送失败")
      setCollections((prev) =>
        prev.map((c) =>
          c.id === pushTarget.id ? { ...c, juejinColumnId: data.columnId } : c
        )
      )
      const colsRes = await fetch("/api/juejin/columns")
      if (colsRes.ok) setJuejinColumns(await colsRes.json())
      window.alert(data.message || "已推送到掘金专栏")
      setPushTarget(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "推送失败")
    } finally {
      setPushing(false)
    }
  }

  function openCreate() {
    setEditing(null)
    setName("")
    setSlug("")
    setDescription("")
    setCoverImage("")
    setGenerateCover(false)
    setPushToJuejin(false)
    setError("")
    setEditorOpen(true)
  }

  function openEdit(c: CollectionItem) {
    setEditing(c)
    setName(c.name)
    setSlug(c.slug)
    setDescription(c.description ?? "")
    setCoverImage(c.coverImage ?? "")
    setGenerateCover(false)
    setPushToJuejin(false)
    setError("")
    setEditorOpen(true)
  }

  // 勾选后由用户显式点击「生成封面」：成功后回填链接，再由用户决定是否保存。
  async function handleGenerateCover() {
    if (!generateCover || imageGenConfigured !== true || !name.trim()) return
    setCoverGenerating(true)
    setError("")
    try {
      const res = await fetch("/api/collections/generate-cover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "生成封面失败")
      setCoverImage(data.url)
      setGenerateCover(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成封面失败")
    } finally {
      setCoverGenerating(false)
    }
  }

  async function handleSave() {
    const trimmed = name.trim()
    if (!trimmed) return
    setSaving(true)
    setError("")
    try {
      const body = {
        name: trimmed,
        slug: slug.trim() || undefined,
        description: description.trim() || null,
        coverImage: coverImage.trim() || null,
      }
      const res = await fetch(
        editing ? `/api/collections/${editing.id}` : "/api/collections",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "保存失败")

      // 勾选「推送到掘金」时复用统一推送接口：新建专栏 / 同名绑定 / 更新已绑定专栏
      let columnId: string | null = data.juejinColumnId ?? null
      if (pushToJuejin) {
        try {
          const pushRes = await fetch("/api/juejin/columns/push", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ collectionId: data.id }),
          })
          const pushData = await pushRes.json()
          if (pushRes.ok && pushData.columnId) {
            columnId = pushData.columnId
            const colsRes = await fetch("/api/juejin/columns")
            if (colsRes.ok) setJuejinColumns(await colsRes.json())
            window.alert(pushData.message || "已同步到掘金专栏")
          } else {
            window.alert(
              `合集「${trimmed}」已保存，但推送掘金专栏失败：${pushData.error || "未知错误"}`
            )
          }
        } catch (e) {
          window.alert(
            `合集「${trimmed}」已保存，但推送掘金专栏异常：${
              e instanceof Error ? e.message : "未知错误"
            }`
          )
        }
      }

      setCollections((prev) =>
        editing
          ? prev.map((c) =>
              c.id === editing.id ? { ...c, ...data, juejinColumnId: columnId } : c
            )
          : [...prev, { ...data, articleCount: 0, juejinColumnId: columnId }]
      )
      setEditorOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(c: CollectionItem) {
    if (!window.confirm(`确定删除合集「${c.name}」？文章不会被删除。`)) return
    const res = await fetch(`/api/collections/${c.id}`, { method: "DELETE" })
    if (res.ok) {
      setCollections((prev) => prev.filter((x) => x.id !== c.id))
      if (manageId === c.id) setManageId(null)
    }
  }

  async function toggleManage(id: string) {
    if (manageId === id) {
      setManageId(null)
      return
    }
    setManageId(id)
    setManageLoading(true)
    setAddSearch("")
    try {
      const res = await fetch(`/api/collections/${id}/articles`)
      const data = await res.json()
      setManageArticles(data.articles ?? [])
    } finally {
      setManageLoading(false)
    }
  }

  const applyOrder = useCallback(
    (ordered: CollectionArticle[]) => {
      setManageArticles(ordered)
      if (!manageId) return
      setReordering(true)
      fetch(`/api/collections/${manageId}/articles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleIds: ordered.map((a) => a.id) }),
      })
        .then(async (res) => {
          if (res.ok) {
            const data = await res.json()
            setCollections((prev) =>
              prev.map((c) =>
                c.id === manageId ? { ...c, articleCount: data.articleCount } : c
              )
            )
          }
        })
        .finally(() => setReordering(false))
    },
    [manageId]
  )

  function handleMove(index: number, dir: -1 | 1) {
    const target = index + dir
    if (target < 0 || target >= manageArticles.length) return
    const next = [...manageArticles]
    ;[next[index], next[target]] = [next[target], next[index]]
    applyOrder(next)
  }

  function handleRemove(index: number) {
    applyOrder(manageArticles.filter((_, i) => i !== index))
  }

  function handleAdd(articleId: string) {
    const article = allArticles.find((a) => a.id === articleId)
    if (!article) return
    applyOrder([...manageArticles, { ...article, position: manageArticles.length }])
    setAddSearch("")
  }

  const candidates = useMemo(() => {
    const inList = new Set(manageArticles.map((a) => a.id))
    const q = addSearch.trim().toLowerCase()
    return allArticles.filter(
      (a) => !inList.has(a.id) && (!q || `${a.title} ${a.slug}`.toLowerCase().includes(q))
    )
  }, [allArticles, manageArticles, addSearch])

  return (
    <>
      <div className="flex flex-col gap-5">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-[#1C1C1E]">合集管理</h1>
            <p className="mt-1 text-sm text-[#6B7280]">
              将文章组织成有序的系列（类似掘金合集），详情页会展示合集进度
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleImport}
              disabled={importing || !juejinAvailable}
              title={
                juejinAvailable
                  ? "从掘金拉取我的专栏并导入为本地合集"
                  : "先在「个人管理」配置掘金 Cookie"
              }
              className="gap-1.5"
            >
              {importing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              从掘金导入
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.open("/collections", "_blank")}
              className="gap-1.5"
            >
              <ExternalLink className="size-3.5" />
              查看合集页
            </Button>
            <Button
              onClick={openCreate}
              className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
            >
              <Plus className="size-4" />
              新建合集
            </Button>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
            {error}
          </div>
        )}

        {/* Loading */}
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="size-5 animate-spin text-[#6B7280]" />
          </div>
        )}

        {/* Empty */}
        {!loading && collections.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-black/[0.08] bg-white/60 py-20">
            <Library className="size-10 text-[#E5A83D]/60" />
            <p className="mt-4 text-sm font-medium text-[#1C1C1E]">
              还没有任何合集
            </p>
            <p className="mt-1 text-sm text-[#6B7280]">
              创建合集后即可把多篇文章组织成有序系列
            </p>
            <Button
              variant="outline"
              onClick={openCreate}
              className="mt-5 gap-1.5"
            >
              <Plus className="size-3.5" />
              创建第一个合集
            </Button>
          </div>
        )}

        {/* Collection list */}
        {collections.length > 0 && (
          <div className="flex flex-col overflow-hidden rounded-xl border border-black/[0.06] bg-white">
            {collections.map((c, index) => (
              <div
                key={c.id}
                className={index > 0 ? "border-t border-black/[0.04]" : ""}
              >
                <div className="group flex items-center gap-4 px-4 py-3 transition-colors hover:bg-[#F5F4F1]">
                  <button
                    type="button"
                    onClick={() => toggleManage(c.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <ChevronRight
                      className={`size-4 shrink-0 text-[#6B7280] transition-transform ${
                        manageId === c.id ? "rotate-90" : ""
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[#1C1C1E]">
                        {c.name}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#6B7280]">
                        <span className="rounded-full bg-[#E5A83D]/10 px-2 py-0.5 text-[#B08900]">
                          {c.articleCount} 篇文章
                        </span>
                        <span className="max-w-full truncate">
                          /collections/{c.slug}
                        </span>
                        {c.juejinColumnId && (
                          <span className="shrink-0 rounded-full bg-green-600/10 px-2 py-0.5 text-green-700">
                            <span className="flex items-center gap-1">
                              <Link className="size-2.5" />
                              已同步掘金专栏
                            </span>
                          </span>
                        )}
                        {c.description && (
                          <span className="min-w-0 max-w-full truncate text-[#6B7280]/70">
                            {c.description}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => toggleManage(c.id)}
                      title="管理文章"
                    >
                      <Library className="size-3.5" />
                    </Button>
                    {juejinAvailable && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setPushTarget(c)}
                        title={c.juejinColumnId ? "同步到掘金专栏" : "推送到掘金专栏"}
                      >
                        <Upload className="size-3.5" />
                      </Button>
                    )}
                    {juejinAvailable && !c.juejinColumnId && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setBindTarget(c)}
                        title="绑定掘金专栏"
                      >
                        <Link className="size-3.5" />
                      </Button>
                    )}
                    {c.juejinColumnId && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setBindTarget(c)}
                        title="查看/解绑掘金专栏"
                      >
                        <Link className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => openEdit(c)}
                      title="编辑"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => handleDelete(c)}
                      className="text-red-400 hover:text-red-500"
                      title="删除"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Manage articles panel */}
                {manageId === c.id && (
                  <div className="border-t border-black/[0.04] bg-[#FAFAF8] px-4 py-4">
                    {manageLoading ? (
                      <div className="flex items-center justify-center py-8">
                        <Loader2 className="size-4 animate-spin text-[#6B7280]" />
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative">
                            <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[#6B7280]" />
                            <Input
                              value={addSearch}
                              onChange={(e) => setAddSearch(e.target.value)}
                              placeholder="搜索文章添加到合集"
                              className="w-64 pl-8"
                            />
                          </div>
                          {addSearch && (
                            <div className="flex max-h-40 flex-col overflow-y-auto rounded-lg border border-black/[0.06] bg-white shadow-sm">
                              {candidates.length === 0 && (
                                <span className="px-3 py-2 text-xs text-[#6B7280]">
                                  没有可添加的文章
                                </span>
                              )}
                              {candidates.slice(0, 20).map((a) => (
                                <button
                                  key={a.id}
                                  type="button"
                                  onClick={() => handleAdd(a.id)}
                                  className="flex items-center gap-2 px-3 py-2 text-left text-sm text-[#1C1C1E] hover:bg-[#F5F4F1]"
                                >
                                  <Plus className="size-3.5 shrink-0 text-[#E5A83D]" />
                                  <span className="min-w-0 truncate">{a.title}</span>
                                </button>
                              ))}
                            </div>
                          )}
                          {reordering && (
                            <Loader2 className="size-3.5 animate-spin text-[#6B7280]" />
                          )}
                        </div>

                        {manageArticles.length === 0 ? (
                          <p className="py-6 text-center text-sm text-[#6B7280]">
                            该合集还没有文章，搜索上方添加
                          </p>
                        ) : (
                          <div className="flex flex-col overflow-hidden rounded-lg border border-black/[0.06] bg-white">
                            {manageArticles.map((a, i) => (
                              <div
                                key={a.id}
                                className={`flex items-center gap-3 px-3 py-2 ${
                                  i > 0 ? "border-t border-black/[0.04]" : ""
                                }`}
                              >
                                <span className="w-6 shrink-0 text-center text-xs text-[#6B7280]">
                                  {i + 1}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-sm text-[#1C1C1E]">
                                  {a.title}
                                </span>
                                <span className="max-w-[40%] shrink-0 truncate text-xs text-[#6B7280]">
                                  /{a.slug}
                                </span>
                                <div className="flex shrink-0 gap-0.5">
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={i === 0}
                                    onClick={() => handleMove(i, -1)}
                                    title="上移"
                                  >
                                    <ChevronUp className="size-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={i === manageArticles.length - 1}
                                    onClick={() => handleMove(i, 1)}
                                    title="下移"
                                  >
                                    <ChevronDown className="size-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    onClick={() => handleRemove(i)}
                                    className="text-red-400 hover:text-red-500"
                                    title="移除"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create / edit dialog */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogPortal>
          <DialogOverlay />
          <DialogContent>
            <DialogTitle>
              {editing ? "编辑合集" : "新建合集"}
            </DialogTitle>
            <div className="flex flex-col gap-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                  名称（必填）
                </label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如：前端进阶系列"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                  Slug（链接，留空自动生成）
                </label>
                <Input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="frontend-advanced"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                  简介
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简要介绍这个合集的主题"
                  className="h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#6B7280]">
                  封面图链接（可选）
                </label>
                <Input
                  value={coverImage}
                  onChange={(e) => setCoverImage(e.target.value)}
                  placeholder="https://..."
                />
                {coverImage && (
                  <div className="mt-2 flex min-w-0 items-center gap-2 text-xs text-[#6B7280]">
                    {/* eslint-disable-next-line @next/next/no-img-element -- 用户填写的任意外链封面，Next Image 需要额外域名配置 */}
                    <img
                      src={coverImage}
                      alt="合集封面预览"
                      className="size-9 shrink-0 rounded border border-black/[0.06] object-cover"
                      onError={(e) => {
                        e.currentTarget.style.display = "none"
                      }}
                    />
                    <span className="min-w-0 truncate" title={coverImage}>
                      {coverImage}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  className={`flex items-center gap-2 text-sm ${
                    imageGenConfigured === true
                      ? "cursor-pointer text-[#1C1C1E]"
                      : "cursor-not-allowed text-[#9CA3AF]"
                  }`}
                  title={
                    imageGenConfigured === true
                      ? "勾选后点击「生成封面」，用合集名称与简介生成并回填上方链接"
                      : "请先在「个人管理 → 生图模型配置」中配置生图模型"
                  }
                >
                  <input
                    type="checkbox"
                    checked={generateCover && imageGenConfigured === true}
                    onChange={(e) => setGenerateCover(e.target.checked)}
                    disabled={imageGenConfigured !== true || saving || coverGenerating}
                    className="size-4 accent-[#E5A83D]"
                  />
                  <Sparkles className="size-3.5 shrink-0 text-[#E5A83D]" />
                  AI 生成封面
                  {imageGenConfigured !== true && (
                    <span className="text-xs text-[#B08900]">（需配置生图模型）</span>
                  )}
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleGenerateCover}
                  disabled={
                    !generateCover ||
                    imageGenConfigured !== true ||
                    !name.trim() ||
                    saving ||
                    coverGenerating
                  }
                  title={!name.trim() ? "先填写合集名称再生成封面" : "生成后回填链接，确认后再保存"}
                  className="gap-1.5"
                >
                  {coverGenerating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  {coverGenerating ? "生成中…" : "生成封面"}
                </Button>
                {generateCover && (
                  <span className="text-xs text-[#6B7280]">
                    生成后回填上方链接，再点保存
                  </span>
                )}
              </div>
              {juejinAvailable && (
                <label className="flex cursor-pointer items-center gap-2 text-sm text-[#1C1C1E]">
                  <input
                    type="checkbox"
                    checked={pushToJuejin}
                    onChange={(e) => setPushToJuejin(e.target.checked)}
                    className="size-4 accent-[#E5A83D]"
                  />
                  {editing
                    ? "保存后同步掘金专栏（标题/简介/封面）"
                    : "保存后推送到掘金（同名专栏自动绑定）"}
                </label>
              )}
              {error && <p className="text-sm text-red-500">{error}</p>}
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => setEditorOpen(false)}
                >
                  取消
                </Button>
                <Button
                  onClick={handleSave}
                  disabled={saving || !name.trim()}
                  className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
                >
                  {saving && <Loader2 className="size-3.5 animate-spin" />}
                  保存
                </Button>
              </div>
            </div>
          </DialogContent>
        </DialogPortal>
      </Dialog>

      {/* 推送到掘金确认对话框 */}
      <Dialog
        open={!!pushTarget}
        onOpenChange={(open) => {
          if (!open) setPushTarget(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay />
          <DialogContent className="sm:max-w-md">
            <DialogTitle>推送到掘金专栏</DialogTitle>
            {pushTarget && (
              <div className="flex min-w-0 flex-col gap-3">
                <p className="truncate text-sm text-[#1C1C1E]">
                  合集「{pushTarget.name}」
                </p>
                <div className="flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg border border-black/[0.06] bg-[#FAFAF8] px-3 py-2.5 text-xs text-[#6B7280]">
                  <p className="flex gap-1">
                    <span className="shrink-0">目标：</span>
                    <span className="min-w-0 break-words">
                      {pushTarget.juejinColumnId
                        ? "更新已绑定的掘金专栏"
                        : "掘金存在同名专栏则绑定并更新，否则新建"}
                    </span>
                  </p>
                  <p>推送内容：标题、简介、封面</p>
                  {pushTarget.description && (
                    <p className="flex gap-1">
                      <span className="shrink-0">简介：</span>
                      <span className="min-w-0 break-words">
                        {pushTarget.description}
                      </span>
                    </p>
                  )}
                  {pushTarget.coverImage && (
                    <div className="flex items-center gap-2">
                      <span className="shrink-0">封面：</span>
                      {/* eslint-disable-next-line @next/next/no-img-element -- 用户填写的任意外链封面，Next Image 需要额外域名配置 */}
                      <img
                        src={pushTarget.coverImage}
                        alt="合集封面"
                        className="size-10 shrink-0 rounded border border-black/[0.06] object-cover"
                        onError={(e) => {
                          e.currentTarget.style.display = "none"
                        }}
                      />
                      <span
                        className="min-w-0 truncate"
                        title={pushTarget.coverImage}
                      >
                        封面已设置
                      </span>
                    </div>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setPushTarget(null)}
                  >
                    取消
                  </Button>
                  <Button
                    onClick={handlePush}
                    disabled={pushing}
                    className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
                  >
                    {pushing && <Loader2 className="size-3.5 animate-spin" />}
                    确认推送
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>

      {/* 掘金专栏绑定/解绑对话框 */}
      <Dialog
        open={!!bindTarget}
        onOpenChange={(open) => {
          if (!open) setBindTarget(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay />
          <DialogContent>
            <DialogTitle>同步掘金专栏</DialogTitle>
            {bindTarget && (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-[#1C1C1E]">
                  合集「{bindTarget.name}」
                </p>

                {bindTarget.juejinColumnId ? (
                  <div className="flex flex-col gap-3">
                    <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-green-600/10 px-2 py-0.5 text-xs text-green-700">
                      <Link className="size-3" />
                      已同步掘金专栏
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={bindBusy}
                      onClick={() => handleBind(bindTarget.id, null)}
                      className="w-fit gap-1.5 text-red-500"
                    >
                      {bindBusy ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Unlink className="size-3.5" />
                      )}
                      解绑
                    </Button>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-xs text-[#6B7280]">
                      绑定一个掘金专栏：之后该合集下文章发布/更新到掘金时，会自动同步进对应专栏
                    </p>
                    {juejinColumns.length === 0 ? (
                      <p className="text-xs text-[#B08900]">
                        掘金暂无可用专栏，可先在新合集弹窗勾选「推送到掘金」创建
                      </p>
                    ) : (
                      <div className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto rounded-lg border border-black/[0.06] bg-white p-1.5">
                        {juejinColumns.map((col) => {
                          const isBound =
                            col.columnId === bindTarget.juejinColumnId
                          return (
                            <button
                              key={col.columnId}
                              type="button"
                              disabled={bindBusy || isBound}
                              onClick={() => handleBind(bindTarget.id, col.columnId)}
                              className="flex min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm text-[#1C1C1E] hover:bg-[#F5F4F1] disabled:cursor-default disabled:text-[#B3B3B3]"
                            >
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="block truncate">{col.title}</span>
                                {col.abstract && (
                                  <span className="block truncate text-xs text-[#6B7280]/70">
                                    {col.abstract}
                                  </span>
                                )}
                              </span>
                              {isBound && (
                                <span className="shrink-0 text-xs text-green-600">
                                  已绑定
                                </span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </>
  )
}
