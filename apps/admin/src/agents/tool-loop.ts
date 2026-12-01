/**
 * 共享的工具调用循环：模型流式输出 → 执行 tool_calls → 回灌 ToolMessage → 续写。
 *
 * 主题页面节点与文章生成路由共用。最多执行 maxRounds 轮工具，
 * 之后强制再调用一次模型输出最终文本（避免最后一轮调完工具却没有正文）。
 */

import { AIMessageChunk, ToolMessage, type BaseMessage } from "@langchain/core/messages"
import type { StructuredToolInterface } from "@langchain/core/tools"

type StreamLike = {
  stream: (
    input: BaseMessage[],
    config?: { signal?: AbortSignal }
  ) => Promise<AsyncIterable<unknown>>
}

export interface ToolLoopOptions {
  /** 最多允许几轮工具调用（不是模型调用次数）。默认 2。 */
  maxRounds?: number
  signal?: AbortSignal
  /** 逐个文本块回调，供 SSE 转发。 */
  onText?: (text: string) => void
  /** 工具调用发生时回调（在服务侧记录/下发进度）。 */
  onToolCall?: (name: string, args: Record<string, unknown>) => void
}

export interface ToolLoopResult {
  messages: BaseMessage[]
  text: string
  /** 实际模型调用次数。 */
  rounds: number
}

function chunkText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === "string") return block
        if (block && typeof block === "object" && "text" in block) {
          return String((block as { text: unknown }).text ?? "")
        }
        return ""
      })
      .join("")
  }
  return ""
}

function toolResultText(output: unknown): string {
  if (typeof output === "string") return output
  if (output && typeof output === "object" && "content" in output) {
    return String((output as { content: unknown }).content ?? "")
  }
  return JSON.stringify(output ?? "")
}

export async function runWithTools(
  llm: unknown,
  messages: BaseMessage[],
  tools: StructuredToolInterface[],
  options: ToolLoopOptions = {}
): Promise<ToolLoopResult> {
  const maxRounds = Math.max(0, options.maxRounds ?? 2)
  const bindable = llm as {
    bindTools?: (bound: StructuredToolInterface[]) => unknown
    stream?: StreamLike["stream"]
  }

  // 没有可用工具或模型不支持 bindTools 时退化为普通流式调用，行为与现状一致。
  const model = (
    tools.length > 0 && typeof bindable.bindTools === "function"
      ? bindable.bindTools(tools)
      : llm
  ) as StreamLike

  const conversation: BaseMessage[] = [...messages]
  let text = ""
  let rounds = 0

  for (let round = 0; round <= maxRounds; round++) {
    const canUseTools = round < maxRounds
    const stream = await model.stream(
      conversation,
      options.signal ? { signal: options.signal } : undefined
    )

    let accumulated: AIMessageChunk | undefined
    for await (const raw of stream) {
      const chunk = raw as AIMessageChunk
      accumulated = accumulated ? accumulated.concat(chunk) : chunk
      const piece = chunkText(chunk.content)
      if (piece) {
        text += piece
        options.onText?.(piece)
      }
    }
    rounds++
    if (!accumulated) break

    conversation.push(accumulated)
    const toolCalls = accumulated.tool_calls ?? []
    if (!canUseTools || toolCalls.length === 0) break

    for (const call of toolCalls) {
      const matched = tools.find((t) => t.name === call.name)
      let result: string
      if (!matched) {
        result = `工具 ${call.name} 不可用，请改用纯 CSS / 文字表现。`
      } else {
        options.onToolCall?.(call.name, call.args as Record<string, unknown>)
        try {
          result = toolResultText(await matched.invoke(call.args as Record<string, unknown>))
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          result = `工具执行失败：${msg}。请改用纯 CSS / 文字表现，不要重试。`
        }
      }
      conversation.push(
        new ToolMessage({ content: result, tool_call_id: call.id ?? "" })
      )
    }
  }

  return { messages: conversation, text, rounds }
}
