import type { AIMessageChunk } from "@langchain/core/messages"
import {
  buildArticleMessages,
  type ArticleGenMode,
} from "@/agents/article-agent"
import { runWithTools } from "@/agents/tool-loop"
import { createGenerateImageTool } from "@/agents/tools/image-gen"
import { createLLM } from "@/lib/llm/client"
import { isImageGenConfigured } from "@/lib/llm/image-client"
import { createSSEStream, SSE_HEADERS } from "@/lib/stream/sse"
import { getUserProfile } from "@smart-blog/core/lib/site-config"

export const runtime = "nodejs"

interface GenerateArticleRequest {
  title?: string
  excerpt?: string
  content?: string
  instruction?: string
  mode?: ArticleGenMode
  includeMeta?: boolean
  /** 用户勾选：允许模型自主生成正文插图（服务端仍做严格门控）。 */
  enableImageGen?: boolean
}

export async function POST(request: Request) {
  let body: GenerateArticleRequest
  try {
    body = (await request.json()) as GenerateArticleRequest
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 })
  }

  const title = (body.title ?? "").trim()
  const instruction = (body.instruction ?? "").trim()
  if (!title && !instruction) {
    return Response.json(
      { error: "请填写文章标题或写作要求" },
      { status: 400 }
    )
  }
  const mode: ArticleGenMode = body.mode === "generate" ? "generate" : "continue"

  const { profile, enabled } = await getUserProfile()

  const stream = createSSEStream(async ({ send, close }) => {
    // 双重门控：用户勾选 + image_config 生效项；未配置时走原来的单次流式路径。
    const enableImageGen = Boolean(
      body.enableImageGen && (await isImageGenConfigured())
    )
    const llm = await createLLM(true)
    const messages = buildArticleMessages({
      title,
      excerpt: body.excerpt,
      content: body.content,
      instruction,
      mode,
      includeMeta: body.includeMeta,
      authorProfile: enabled ? profile : "",
      enableImageGen,
    })

    if (enableImageGen) {
      // 必须把 LangChain 原生的 StructuredTool 实例直接传给 bindTools；
      // 若包装成普通对象会丢失序列化所需字段，上游返回 400 tools.0.type required。
      const tool = createGenerateImageTool({
        maxImages: 3,
        onCall: (name, args) => send({ type: "tool_call", name, args }),
        onImage: (url) => send({ type: "image", url }),
      })

      await runWithTools(llm, messages, [tool], {
        maxRounds: 2,
        onText: (content) => send({ type: "text", content }),
      })
    } else {
      for await (const chunk of await llm.stream(messages)) {
        const aiChunk = chunk as AIMessageChunk
        const content = aiChunk.content

        if (typeof content === "string" && content) {
          send({ type: "text", content })
        } else if (Array.isArray(content)) {
          for (const block of content as { type?: string; text?: string }[]) {
            if (block.type === "text" && block.text) {
              send({ type: "text", content: block.text })
            }
          }
        }
      }
    }

    send({ type: "done" })
    close()
  })

  return new Response(stream, { headers: SSE_HEADERS })
}
