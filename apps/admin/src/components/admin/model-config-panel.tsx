"use client"

import { useCallback, useEffect, useState } from "react"
import {
  Bot,
  Eye as EyeIcon,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  Zap,
  Check,
  PlugZap,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  findProvider,
  getProviders,
  providerLabel,
  type ModelConfigKind,
} from "@/lib/llm/providers"
import type { ModelConfigView } from "@/lib/llm/model-config"

interface Props {
  kind: ModelConfigKind
  title: string
  description: string
  testSuccessMessage: string
}

interface FormState {
  name: string
  provider: string
  baseUrl: string
  model: string
  apiKey: string
}

const EMPTY_FORM: FormState = {
  name: "",
  provider: "qwen",
  baseUrl: "",
  model: "",
  apiKey: "",
}

function formFromConfig(config: ModelConfigView): FormState {
  return {
    name: config.name,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    // 编辑时不回填明文：掩码已在 config 中展示，留空即保持原密钥。
    apiKey: "",
  }
}

type TestResult = { success: boolean; message: string } | null

const API_BASE: Record<ModelConfigKind, string> = {
  llm: "/api/llm-config",
  vision: "/api/vision-config",
  image: "/api/image-config",
}

export function ModelConfigPanel({ kind, title, description, testSuccessMessage }: Props) {
  const apiBase = API_BASE[kind]
  const providers = getProviders(kind)
  const Icon = kind === "llm" ? Bot : ImageIcon

  const [configs, setConfigs] = useState<ModelConfigView[]>([])
  const [activeId, setActiveId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState("")

  const [busyId, setBusyId] = useState<number | null>(null)
  const [testResult, setTestResult] = useState<TestResult>(null)
  // 当前表单参数是否已通过「测试连接」；通过后才允许保存
  const [testPassed, setTestPassed] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(apiBase)
      const data = (await res.json()) as {
        configs?: ModelConfigView[]
        activeId?: number | null
        error?: string
      }
      if (!res.ok || data.error) {
        setLoadError(data.error ?? "加载配置失败，请确认数据库迁移已执行")
        setConfigs([])
        setActiveId(null)
        return
      }
      setLoadError("")
      setConfigs(data.configs ?? [])
      setActiveId(data.activeId ?? null)
    } catch {
      setLoadError("加载配置失败，请检查网络或数据库迁移")
      setConfigs([])
    } finally {
      setLoading(false)
    }
  }, [apiBase])

  useEffect(() => {
    void load()
  }, [load])

  function openCreate() {
    const first = providers[0]
    setEditingId(null)
    setForm({ ...EMPTY_FORM, provider: first?.id ?? "custom", baseUrl: first?.baseUrl ?? "" })
    setFormError("")
    setTestResult(null)
    setTestPassed(false)
    setShowApiKey(false)
    setDialogOpen(true)
  }

  function openEdit(config: ModelConfigView) {
    setEditingId(config.id)
    setForm(formFromConfig(config))
    setFormError("")
    setTestResult(null)
    setTestPassed(false)
    setShowApiKey(false)
    setDialogOpen(true)
  }

  function updateForm(key: keyof FormState, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }))
    setTestPassed(false)
  }

  /** 选供应商时联动填充 Base URL 与首个候选模型。 */
  function selectProvider(id: string) {
    const preset = findProvider(kind, id)
    setForm((prev) => ({
      ...prev,
      provider: id,
      baseUrl: preset?.baseUrl ?? prev.baseUrl,
      model: preset?.models[0] ?? prev.model,
    }))
    setTestPassed(false)
  }

  async function handleSave() {
    if (!testPassed) {
      setFormError("请先「测试连接」通过后再保存")
      return
    }
    if (!form.model.trim()) {
      setFormError("模型名称不能为空")
      return
    }
    setSaving(true)
    setFormError("")
    try {
      const payload = {
        name: form.name,
        provider: form.provider,
        baseUrl: form.baseUrl,
        model: form.model,
        apiKey: form.apiKey,
      }
      const url = editingId === null ? apiBase : `${apiBase}/${editingId}`
      const res = await fetch(url, {
        method: editingId === null ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingId === null ? { ...payload, setActive: configs.length === 0 } : payload
        ),
      })
      const data = await res.json()
      if (!res.ok) {
        setFormError(data.error ?? "保存失败")
        return
      }
      await load()
      setDialogOpen(false)
    } catch {
      setFormError("网络请求失败")
    } finally {
      setSaving(false)
    }
  }

  async function handleActivate(id: number) {
    setBusyId(id)
    try {
      const res = await fetch(`${apiBase}/${id}/activate`, { method: "POST" })
      if (res.ok) await load()
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(config: ModelConfigView) {
    if (!window.confirm(`确定删除配置「${config.name || config.model}」吗？此操作不可撤销。`)) return
    setBusyId(config.id)
    try {
      const res = await fetch(`${apiBase}/${config.id}`, { method: "DELETE" })
      if (res.ok) await load()
    } finally {
      setBusyId(null)
    }
  }

  /** 测试用当前表单的临时参数（不落库）；编辑时 apiKey 留空则回退已保存密钥。 */
  async function handleTest() {
    setTestResult(null)
    setTestPassed(false)
    setBusyId(editingId ?? -1)
    try {
      const res = await fetch(`${apiBase}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: form.baseUrl,
          model: form.model,
          apiKey: form.apiKey,
        }),
      })
      const data = (await res.json()) as TestResult
      const passed = Boolean(data?.success)
      setTestResult(passed ? { success: true, message: testSuccessMessage } : data)
      setTestPassed(passed)
    } catch {
      setTestResult({ success: false, message: "网络请求失败" })
    } finally {
      setBusyId(null)
    }
  }

  const preset = findProvider(kind, form.provider)
  const modelCandidates = preset?.models ?? []

  return (
    <div className="rounded-lg border border-black/[0.06] bg-white p-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-full bg-[#E5A83D]/10">
            <Icon className="size-5 text-[#E5A83D]" />
          </div>
          <div>
            <h2 className="font-medium text-[#1C1C1E]">{title}</h2>
            <p className="text-xs text-[#6B7280]">{description}</p>
          </div>
        </div>
        <Button
          onClick={openCreate}
          size="sm"
          className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
        >
          <Plus className="size-3.5" />
          新增配置
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="size-5 animate-spin text-[#6B7280]" />
        </div>
      ) : loadError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4">
          <p className="text-sm text-red-700">{loadError}</p>
          <p className="mt-1 text-xs text-red-500">
            请先执行 <code className="rounded bg-red-100 px-1">pnpm db:migrate</code> 完成数据库迁移。
          </p>
        </div>
      ) : configs.length === 0 ? (
        <div className="rounded-lg bg-[#F5F4F1] p-6 text-center">
          <p className="text-sm text-[#6B7280]">
            还没有配置。点击「新增配置」添加第一个模型供应商。
          </p>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            {kind === "image"
              ? "未配置生图模型时，AI 配图功能不可用；此类别不使用环境变量兜底。"
              : "未配置时将使用环境变量中的默认值。"}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {configs.map((config) => {
            const isActive = config.id === activeId
            const busy = busyId === config.id
            return (
              <div
                key={config.id}
                className={`rounded-lg border p-3.5 transition-colors ${
                  isActive
                    ? "border-[#E5A83D]/60 bg-[#E5A83D]/[0.06]"
                    : "border-black/[0.06] bg-[#FBFAF8]"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-[#1C1C1E]">
                        {config.name || config.model}
                      </span>
                      {isActive && (
                        <span className="shrink-0 rounded bg-[#E5A83D]/20 px-1.5 py-0.5 text-[10px] font-medium text-[#8A6516]">
                          已生效
                        </span>
                      )}
                      <span className="shrink-0 rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-[#6B7280]">
                        {providerLabel(kind, config.provider)}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs text-[#6B7280]">
                      {config.model}
                      {config.apiKeyMasked && ` · ${config.apiKeyMasked}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!isActive && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="设为生效"
                        disabled={busy}
                        onClick={() => handleActivate(config.id)}
                      >
                        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />}
                      </Button>
                    )}
                    {isActive && (
                      <span className="flex size-7 items-center justify-center text-[#3B6D11]" title="当前生效">
                        <Check className="size-4" />
                      </span>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="编辑"
                      onClick={() => openEdit(config)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="删除"
                      disabled={busy}
                      onClick={() => handleDelete(config)}
                    >
                      <Trash2 className="size-3.5 text-red-500" />
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId === null ? "新增模型配置" : "编辑模型配置"}</DialogTitle>
            <DialogDescription>
              支持任意 OpenAI 兼容供应商；选择预设可自动填充地址与模型名。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3.5 py-1">
            <div>
              <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">供应商</label>
              <select
                value={form.provider}
                onChange={(e) => selectProvider(e.target.value)}
                className="h-8 w-full rounded-lg border border-black/[0.08] bg-white px-2 text-sm text-[#1C1C1E] outline-none focus:border-[#E5A83D] focus:ring-2 focus:ring-[#E5A83D]/20"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
                {!preset && <option value={form.provider}>{form.provider}</option>}
              </select>
              {preset && !preset.supportsTools && kind === "llm" && (
                <p className="mt-1 text-xs text-amber-600">
                  该预设未标记工具调用能力，主题 / URL 生成等依赖工具的功能可能不可用。
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">配置名称</label>
              <Input
                value={form.name}
                onChange={(e) => updateForm("name", e.target.value)}
                placeholder="例如：DeepSeek 日常"
              />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">Base URL</label>
              <Input
                value={form.baseUrl}
                onChange={(e) => updateForm("baseUrl", e.target.value)}
                placeholder="https://api.example.com/v1"
              />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">模型名称</label>
              <Input
                list={`${kind}-model-candidates`}
                value={form.model}
                onChange={(e) => updateForm("model", e.target.value)}
                placeholder="例如：deepseek-chat"
              />
              <datalist id={`${kind}-model-candidates`}>
                {modelCandidates.map((m) => <option key={m} value={m} />)}
              </datalist>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">API Key</label>
              <div className="relative">
                <Input
                  type={showApiKey ? "text" : "password"}
                  value={form.apiKey}
                  onChange={(e) => updateForm("apiKey", e.target.value)}
                  className="pr-10"
                  placeholder={editingId === null ? "sk-..." : "留空表示保持原密钥"}
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#1C1C1E]"
                >
                  {showApiKey ? <EyeOff className="size-4" /> : <EyeIcon className="size-4" />}
                </button>
              </div>
            </div>

            {formError && <p className="text-xs text-red-600">{formError}</p>}
            {!testPassed && (
              <p className="text-xs text-[#6B7280]">
                请先「测试连接」通过，之后才能保存；修改任一参数后需重新测试
              </p>
            )}
            {testResult && (
              <p className={`text-xs ${testResult.success ? "text-green-600" : "text-red-600"}`}>
                {testResult.message}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleTest} disabled={busyId !== null}>
              {busyId !== null ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}
              测试连接
            </Button>
            <Button
              onClick={handleSave}
              disabled={saving || !testPassed}
              title={testPassed ? undefined : "请先「测试连接」通过后再保存"}
              className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
