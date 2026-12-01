import { randomUUID } from "crypto"
import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph"
import type { BaseMessage, AIMessageChunk } from "@langchain/core/messages"
import { addMessage, getLatestSnapshot } from "@/lib/theme/theme-session"
import { getThemeCheckpointer, pruneThemeCheckpoints } from "@/lib/theme/checkpoint"
import { getSiteConfig, getUserProfile } from "@smart-blog/core/lib/site-config"
import { getUpload } from "@smart-blog/core/lib/uploads"
import { analyzeImage } from "@/lib/llm/vision-analyze"
import { isImageGenConfigured } from "@/lib/llm/image-client"
import {
  createThemeGraph,
  type ThemeGraphInput,
} from "@/agents/theme-graph"
import { createSSEStream, SSE_HEADERS } from "@/lib/stream/sse"

export const runtime = "nodejs"

interface GenerateRequest {
  conversationId?: string
  message: string
  targetPage?: "skeleton" | "home" | "list" | "detail"
  imageId?: string
  fastMode?: boolean
  /** 断点续生：resume=true 时携带首次生成下发的 runId，从检查点继续。 */
  runId?: string
  resume?: boolean
  /** 用户勾选：允许页面节点自主调用生图工具（服务端仍做严格门控）。 */
  enableImageGen?: boolean
}

const PAGE_TYPES = ["home", "list", "detail"] as const

/** 把 graph 节点名映射为前端 text/tool 事件使用的 page 键。 */
const NODE_TO_PAGE: Record<string, string> = {
  skeleton: "skeleton",
  page_home: "home",
  page_list: "list",
  page_detail: "detail",
}

/**
 * 正在执行的 runId 集合（进程内）：防止客户端断线后服务端仍在跑时，
 * 用户点"继续生成"造成同一检查点双跑。
 */
const activeRuns = new Set<string>()

export async function POST(request: Request) {
  let body: GenerateRequest
  try {
    body = (await request.json()) as GenerateRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }

  const {
    conversationId: providedId,
    message,
    targetPage,
    imageId,
    fastMode,
    runId,
    resume,
    enableImageGen,
  } = body
  const resumeRun = Boolean(resume && runId)
  if (!resumeRun && !message?.trim()) {
    return Response.json({ error: "请输入消息内容" }, { status: 400 })
  }

  try {
    // 双重门控：用户勾选 + image_config 生效项；未配置时工具不绑定、提示词保持纯 CSS 规则。
    const imageGenEnabled = Boolean(enableImageGen && (await isImageGenConfigured()))

    // ── 新生成：图片分析、用户消息落库、读取快照构建 input；resume 全部跳过（原始 input 已在检查点里）──
    let finalMessage = message ?? ""
    /** 参考图分析失败时的可读原因（非空则通过 SSE 告警，但不阻断生成）。 */
    let visionSkipReason = ""
    const conversationId = providedId || randomUUID()
    let input: ThemeGraphInput | null = null

    if (!resumeRun) {
      if (imageId) {
        const upload = await getUpload(imageId)
        if (upload) {
          // 用 llm_config 当前生效的文本模型看图分析（主流千问模型支持 image_url 输入）。
          // 模型不支持图片输入或调用失败时只告警，继续按纯文字需求生成。
          try {
            const analysis = await analyzeImage(upload.data, upload.mimeType)
            finalMessage = `[图片分析结果]\n${analysis}\n\n[用户需求]\n${message}`
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            visionSkipReason = `参考图分析失败，已忽略所选图片：${detail}`
          }
        }
      }

      await addMessage(conversationId, "user", finalMessage)

      const snapshot = await getLatestSnapshot(conversationId)
      const siteConfig = await getSiteConfig()
      const { profile, enabled } = await getUserProfile()

      // 迭代模式：已有骨架，仅重生成目标页面；否则走完整流程（骨架会读取 prevLayout 保持风格）。
      const iteration = Boolean(
        snapshot?.layout && targetPage && targetPage !== "skeleton"
      )
      input = {
        userRequest: finalMessage,
        conversationId,
        iteration,
        targetPage: targetPage ?? "skeleton",
        layoutHtml: snapshot?.layout ?? "",
        prevLayout: snapshot?.layout ?? "",
        pages: snapshot?.pages ?? {},
        siteConfig,
        userProfile: enabled ? profile : "",
      }
    }

    // 客户端断线（刷新/关页/网络中断）→ 中止图执行，与服务端断线一致：
    // 停在当前 superstep，已完成的步骤留在检查点里，可供"继续生成"续跑。
    const runAbort = new AbortController()
    if (request.signal.aborted) runAbort.abort()
    else request.signal.addEventListener("abort", () => runAbort.abort(), { once: true })

    const stream = createSSEStream(async ({ send, close }) => {
      if (visionSkipReason) {
        send({ type: "warn", message: visionSkipReason })
      }
      // 检查点持久化到 Supabase(Postgres)：进程重启/断线后仍可按 thread_id 恢复。
      // DB 不可用不应让整次生成失败 —— 降级为进程内检查点（仅丢失断点续生能力）。
      let checkpointer: BaseCheckpointSaver
      try {
        checkpointer = await getThemeCheckpointer()
      } catch (error) {
        const msg = error instanceof Error ? error.message : "未知错误"
        send({
          type: "warn",
          message: `检查点数据库不可用（${msg}），本次生成改用内存检查点，断点续生暂不可用`,
        })
        checkpointer = new MemorySaver()
      }
      // 旧线程按数量回收（完成态线程需保留，供断线后"继续生成"重放结果）。
      // 不在生成关键路径上等待：历史线程多时全表 GROUP BY + 串行 deleteThread
      // 可能耗时数秒，不值得让每次生成都先付这笔开销。回收保留最近 20 个线程，
      // 本次生成的 thread_id 是最新的，不会被并发回收误删。
      void pruneThemeCheckpoints().catch(() => {})
      const graph = await createThemeGraph({
        checkpointer,
        emitter: {
          stage: (stage, label, status, detail) =>
            send({ type: "stage", stage, label, status, detail }),
          tool: (page, name, args) =>
            send({ type: "tool_call", page, name, args }),
          warn: (warnMessage) => send({ type: "warn", message: warnMessage }),
          metrics: (metrics) => send({ type: "metrics", metrics }),
        },
        // 快速模式：跳过 AI 质量评审、修订上限 1 轮；质量优先走完整流程。
        // （修订轮数直接决定「样式问题能否被修掉」——渲染后自检发现 blocker 时
        //   没有修订机会就只会拒绝保存，所以快速模式也给到 2 轮，
        //   省掉的是 judge 的 LLM 调用，不是 revise 的。）
        // resume 时前端需回传与首次生成一致的 fastMode（影响图路由结构）。
        judgeEnabled: !fastMode,
        maxAttempts: fastMode ? 2 : 3,
        enableImageGen: imageGenEnabled,
        // 断线时中止在途 LLM 请求，让图尽快停在当前 superstep
        signal: runAbort.signal,
      })

      // 新生成用新 runId 并下发给前端持久化；resume 复用原 runId 作为 thread_id。
      const threadId = resumeRun ? runId! : randomUUID()
      if (!resumeRun)
        send({ type: "run", runId: threadId, conversationId })

      if (activeRuns.has(threadId)) {
        send({
          type: "error",
          error: "本次生成仍在后台执行中，请稍候再刷新查看结果",
        })
        close()
        return
      }
      activeRuns.add(threadId)

      try {
        if (resumeRun) {
          let hasProgress = false
          let finished = false
          try {
            const st = await graph.getState({
              configurable: { thread_id: threadId },
            })
            hasProgress =
              (st?.next?.length ?? 0) > 0 || Boolean(st?.values?.layoutHtml)
            // next 为空且已有结果：图已跑完（断线期间服务端已完成），直接重放结果
            finished = hasProgress && (st?.next?.length ?? 0) === 0
          } catch {
            hasProgress = false
          }
          if (!hasProgress) {
            send({
              type: "error",
              error: "无法恢复本次生成（检查点不存在或已过期），请重新生成",
              fatal: true,
            })
            close()
            return
          }
          send({
            type: "warn",
            message: finished
              ? "本次生成已完成，直接恢复结果"
              : "从断点继续生成，已完成的步骤不会重跑",
          })
        }

        // resume：input 传 null，LangGraph 从最后检查点继续（只重跑失败/未执行的节点）。
        // durability=sync：每个 superstep 同步落盘，保证断线后已完成页面不重跑。
        const iterable = await graph.stream(
          (resumeRun ? null : input) as ThemeGraphInput,
          {
            streamMode: "messages",
            durability: "sync",
            // 完整流程含 3 页并行 superstep + 可能的修订轮，默认 25 容易撞
            // LangGraph 的递归上限；留足余量，避免长生成中途抛 GraphRecursionError。
            recursionLimit: 60,
            // 客户端断线时中止执行：图停在当前 superstep，已完成步骤留在检查点
            signal: runAbort.signal,
            configurable: { thread_id: threadId },
          }
        )

        try {
          for await (const event of iterable) {
            const [chunk, metadata] = event as [
              BaseMessage,
              { langgraph_node?: string },
            ]
            if (chunk._getType() !== "ai") continue
            const page = NODE_TO_PAGE[metadata?.langgraph_node ?? ""]
            if (!page) continue

            const aiChunk = chunk as AIMessageChunk
            const content = aiChunk.content

            const sendText = (text: string) =>
              send({ type: "text", page, content: text })

            if (typeof content === "string" && content) {
              sendText(content)
            } else if (Array.isArray(content)) {
              for (const block of content as { type?: string; text?: string }[]) {
                if (block.type === "text" && block.text) sendText(block.text)
              }
            }

            if (aiChunk.tool_calls?.length) {
              for (const tc of aiChunk.tool_calls) {
                send({ type: "tool_call", page, name: tc.name, args: tc.args })
              }
            }
          }
        } catch (error) {
          // 客户端断线触发的主动中止：检查点已保留，等待用户"继续生成"
          if (runAbort.signal.aborted) return
          throw error
        }

        const finalState = await graph.getState({
          configurable: { thread_id: threadId },
        })
        const values = finalState.values as {
          conversationId?: string
          layoutHtml?: string
          contentConfig?: string
          pages?: Record<string, string>
          pageConfigs?: Record<string, string>
          rejected?: boolean
          integrity?: { blockers?: { scope: string; message: string }[] }
        }
        // resume 时前端可能没拿到首次生成的 conversationId，以检查点里的为准。
        const finalConversationId = values.conversationId || conversationId

        // 渲染后自检未通过 → 拒绝保存：不发 done 事件，前端不会出现「使用此主题」。
        if (values.rejected) {
          const detail = (values.integrity?.blockers ?? [])
            .map((b) => `- [${b.scope}] ${b.message}`)
            .join("\n")
          send({
            type: "error",
            error: `主题未通过渲染后自检，已拒绝保存。请按下列问题调整后重新生成：\n${detail}`,
            fatal: true,
          })
          close()
          return
        }

        // 空页面守卫：生成结果里任一页为空就把本次生成判失败，不给前端下发 done/保存入口。
        // 过去空串会原样下发，用户点"使用此主题"后前台整页正文空白。
        const emptyPage = PAGE_TYPES.find((t) => !values.pages?.[t]?.trim())
        if (emptyPage) {
          const label: Record<string, string> = {
            home: "首页",
            list: "文章列表页",
            detail: "文章详情页",
          }
          send({
            type: "error",
            error: `${label[emptyPage] ?? emptyPage}生成结果为空，本次生成失败，请重新生成`,
            fatal: true,
          })
          close()
          return
        }

        for (const t of PAGE_TYPES) {
          send({
            type: "page",
            conversationId: finalConversationId,
            page: {
              type: t,
              html: values.pages?.[t] ?? "",
              contentConfig: values.pageConfigs?.[t] ?? "{}",
            },
          })
        }

        send({
          type: "done",
          conversationId: finalConversationId,
          layoutHtml: values.layoutHtml ?? "",
          contentConfig: values.contentConfig ?? "{}",
        })

        // 检查点不在此删除：保留完成态线程，客户端断线后点"继续生成"
        // 可从这里直接重放结果（不重跑节点）；体积由 pruneThemeCheckpoints 回收。
        close()
      } finally {
        activeRuns.delete(threadId)
      }
    }, () => runAbort.abort())

    return new Response(stream, { headers: SSE_HEADERS })
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: message }, { status: 500 })
  }
}