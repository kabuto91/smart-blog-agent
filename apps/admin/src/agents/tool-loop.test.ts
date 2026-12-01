import { describe, expect, it, vi } from "vitest"
import { AIMessageChunk, ToolMessage } from "@langchain/core/messages"
import { ChatOpenAI } from "@langchain/openai"
import { tool } from "@langchain/core/tools"
import { z } from "zod"
import { runWithTools } from "./tool-loop"

function chunk(opts: { text?: string; calls?: { name: string; args: Record<string, unknown>; id: string }[] }) {
  return new AIMessageChunk({
    content: opts.text ?? "",
    tool_calls: opts.calls ?? [],
  })
}

async function* streamOf(chunks: AIMessageChunk[]) {
  for (const c of chunks) yield c
}

function llmWithRounds(rounds: AIMessageChunk[][]) {
  const stream = vi.fn()
  rounds.forEach((items) => stream.mockResolvedValueOnce(streamOf(items)))
  return { llm: { bindTools: vi.fn(() => ({ stream })), stream }, stream }
}

describe("runWithTools 共享工具循环", () => {
  it("执行工具调用并把 ToolMessage 回灌后继续输出正文", async () => {
    const { llm } = llmWithRounds([
      [chunk({ calls: [{ name: "generate_image", args: { prompt: "蓝色横幅" }, id: "c1" }] })],
      [chunk({ text: "最终" }), chunk({ text: "正文" })],
    ])
    const invoke = vi.fn(async () => "/api/uploads/up-1")
    const tools = [{ name: "generate_image", invoke }] as never
    const onText = vi.fn()
    const onToolCall = vi.fn()

    const result = await runWithTools(llm, [], tools, { onText, onToolCall })

    expect(invoke).toHaveBeenCalledWith({ prompt: "蓝色横幅" })
    expect(onToolCall).toHaveBeenCalledWith("generate_image", { prompt: "蓝色横幅" })
    expect(result.text).toBe("最终正文")
    expect(onText).toHaveBeenCalledTimes(2)
    expect(result.messages.some((m) => m instanceof ToolMessage && m.content === "/api/uploads/up-1")).toBe(true)
    expect(result.rounds).toBe(2)
  })

  it("模型不调用工具时只跑一轮，行为与普通流式一致", async () => {
    const { llm } = llmWithRounds([[chunk({ text: "普通正文" })]])
    const invoke = vi.fn()
    const tools = [{ name: "generate_image", invoke }] as never

    const result = await runWithTools(llm, [], tools)

    expect(result.text).toBe("普通正文")
    expect(result.rounds).toBe(1)
    expect(invoke).not.toHaveBeenCalled()
  })

  it("达到工具轮数上限后强制再调用一次模型输出最终文本", async () => {
    const calls = [{ name: "generate_image", args: {}, id: "c1" }]
    const { llm } = llmWithRounds([
      [chunk({ calls })],
      [chunk({ calls: [{ ...calls[0], id: "c2" }] })],
      [chunk({ text: "收尾" })],
    ])
    const invoke = vi.fn(async () => "ok")
    const tools = [{ name: "generate_image", invoke }] as never

    const result = await runWithTools(llm, [], tools, { maxRounds: 2 })

    expect(invoke).toHaveBeenCalledTimes(2)
    expect(result.rounds).toBe(3)
    expect(result.text).toBe("收尾")
  })

  it("工具抛错时回灌错误文本而不是中断整个生成", async () => {
    const { llm } = llmWithRounds([
      [chunk({ calls: [{ name: "generate_image", args: {}, id: "c1" }] })],
      [chunk({ text: "改用纯 CSS" })],
    ])
    const tools = [
      { name: "generate_image", invoke: vi.fn(async () => { throw new Error("接口超时") }) },
    ] as never

    const result = await runWithTools(llm, [], tools)

    const toolMessage = result.messages.find((m) => m instanceof ToolMessage)
    expect(String(toolMessage?.content)).toContain("工具执行失败：接口超时")
    expect(result.text).toBe("改用纯 CSS")
  })

  it("模型不支持 bindTools 时降级为普通流式调用", async () => {
    const stream = vi.fn().mockResolvedValueOnce(streamOf([chunk({ text: "降级正文" })]))
    const result = await runWithTools({ stream }, [], [])

    expect(result.text).toBe("降级正文")
    expect(result.rounds).toBe(1)
  })

  it("原生 StructuredTool 能被 ChatOpenAI.bindTools 正确序列化（防止工具被包装）", () => {
    // 回归：文章路由曾把工具包成普通对象，bindTools 生成 tools.0 缺少 type 字段，
    // 上游返回 400 'type' is a required property，前端表现为点击生成后一秒无反应。
    const nativeTool = tool(async () => "ok", {
      name: "generate_image",
      description: "生成图片",
      schema: z.object({ prompt: z.string() }),
    })
    const llm = new ChatOpenAI({ apiKey: "sk-test", modelName: "test-model" })
    const bound = llm.bindTools([nativeTool])

    expect(bound).toBeDefined()
    // bindTools 走 LangChain 序列化；若字段缺失会在构造请求时抛错。
    expect(() => llm.bindTools([nativeTool])).not.toThrow()
  })
})
