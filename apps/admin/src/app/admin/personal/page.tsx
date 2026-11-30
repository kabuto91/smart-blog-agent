"use client"

import { useState, useEffect, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { BookMarked, EyeOff, Eye, Loader2, Save } from "lucide-react"
import { ModelConfigPanel } from "@/components/admin/model-config-panel"

export default function PersonalPage() {
  const [juejinToken, setJuejinToken] = useState("")
  const [savingJuejin, setSavingJuejin] = useState(false)
  const [successJuejin, setSuccessJuejin] = useState(false)
  const [showJuejinToken, setShowJuejinToken] = useState(false)
  const [testingJuejin, setTestingJuejin] = useState(false)
  const [testResultJuejin, setTestResultJuejin] = useState<{success: boolean; message: string} | null>(null)

  useEffect(() => {
    fetch("/api/juejin-config")
      .then((res) => res.json())
      .then((data) => setJuejinToken(data.token ?? ""))
      .catch(() => setJuejinToken(""))
  }, [])

  const handleSaveJuejin = useCallback(async () => {
    setSavingJuejin(true)
    setSuccessJuejin(false)
    setTestResultJuejin(null)
    try {
      const res = await fetch("/api/juejin-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: juejinToken }),
      })
      if (res.ok) {
        setSuccessJuejin(true)
        setTimeout(() => setSuccessJuejin(false), 2000)
      }
    } finally {
      setSavingJuejin(false)
    }
  }, [juejinToken])

  const handleTestJuejin = useCallback(async () => {
    setTestingJuejin(true)
    setTestResultJuejin(null)
    try {
      const res = await fetch("/api/juejin-config/test", {
        method: "POST",
      })
      const data = await res.json()
      setTestResultJuejin(data)
      if (data.success) {
        setTimeout(() => setTestResultJuejin(null), 3000)
      }
    } catch {
      setTestResultJuejin({ success: false, message: "网络请求失败" })
    } finally {
      setTestingJuejin(false)
    }
  }, [])

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-[#1C1C1E]">个人管理</h1>
        <p className="mt-1 text-sm text-[#6B7280]">
          配置您的大模型与发布设置，用于博客内容生成
        </p>
      </div>

      <ModelConfigPanel
        kind="llm"
        title="大模型配置"
        description="可保存多套供应商配置，一键切换当前生效项"
        testSuccessMessage="大模型连接正常"
      />

      <div className="mt-6">
        <ModelConfigPanel
          kind="vision"
          title="生图模型配置"
          description="用于根据文章内容 AI 生成封面图，也用于主题生成时的参考图分析，支持多套配置切换"
          testSuccessMessage="生图模型连接正常"
        />
      </div>

      <div className="mt-6 rounded-lg border border-black/[0.06] bg-white p-6">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-full bg-[#E5A83D]/10">
            <BookMarked className="size-5 text-[#E5A83D]" />
          </div>
          <div>
            <h2 className="font-medium text-[#1C1C1E]">掘金发布配置</h2>
            <p className="text-xs text-[#6B7280]">
              配置掘金登录 Cookie，用于「发布到掘金」功能
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-5">
          <div>
            <label className="mb-1 block text-sm font-medium text-[#1C1C1E]">
              掘金登录 Cookie
            </label>
            <p className="mb-1.5 text-xs text-[#6B7280]">
              登录掘金后，在浏览器开发者工具（F12 → Network → 请求头）中复制完整 Cookie 字符串
            </p>
            <div className="relative">
              <textarea
                value={juejinToken}
                onChange={(e) => setJuejinToken(e.target.value)}
                rows={3}
                placeholder="sessionid=xxx; passport_csrf_token=yyy; ..."
                className="w-full resize-y rounded-lg border border-black/[0.08] bg-white px-3 py-2 pr-10 text-sm text-[#1C1C1E] outline-none transition-colors placeholder:text-[#9CA3AF] focus:border-[#E5A83D] focus:ring-2 focus:ring-[#E5A83D]/20"
              />
              <button
                type="button"
                onClick={() => setShowJuejinToken(!showJuejinToken)}
                className="absolute right-3 top-3 text-[#6B7280] hover:text-[#1C1C1E]"
              >
                {showJuejinToken ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
            {!showJuejinToken && juejinToken && (
              <p className="mt-1 text-xs text-[#9CA3AF]">
                {juejinToken.replace(/; /g, "; ").slice(0, 60)}
                {juejinToken.length > 60 ? "…" : ""}
              </p>
            )}
          </div>
        </div>

        <div className="mt-6 flex items-center gap-3">
          <Button
            onClick={handleSaveJuejin}
            disabled={savingJuejin}
            className="bg-[#E5A83D] text-[#181A1E] hover:bg-[#D4A035]"
          >
            {savingJuejin ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            保存配置
          </Button>
          <Button
            onClick={handleTestJuejin}
            disabled={testingJuejin}
            variant="outline"
          >
            {testingJuejin ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <BookMarked className="size-4" />
            )}
            测试连接
          </Button>
          {testResultJuejin && (
            <span className={`text-sm ${testResultJuejin.success ? 'text-green-600' : 'text-red-600'} animate-in fade-in`}>
              {testResultJuejin.message}
            </span>
          )}
          {successJuejin && (
            <span className="text-sm text-green-600 animate-in fade-in">
              已保存
            </span>
          )}
        </div>

        <div className="mt-6 rounded-lg bg-[#F5F4F1] p-4">
          <p className="text-xs text-[#6B7280]">
            <strong>获取方式：</strong>在浏览器中登录掘金 → 按 F12 打开开发者工具 → 切换到
            Network（网络）标签 → 刷新页面并点击任意请求 → 在 Request Headers（请求头）中找到
            <code className="mx-0.5 rounded bg-black/[0.06] px-1">Cookie</code>字段，将其完整值复制到这里。
            Cookie 失效后需重新复制更新。
          </p>
        </div>
      </div>
    </div>
  )
}
