import {
  StateGraph,
  Annotation,
  START,
  END,
  Send,
  Command,
  MemorySaver,
  type BaseCheckpointSaver,
} from "@langchain/langgraph"
import { SystemMessage, HumanMessage } from "@langchain/core/messages"
import type { BaseMessage } from "@langchain/core/messages"
import type { BaseChatModel } from "@langchain/core/language_models/chat_models"
import type { StructuredToolInterface } from "@langchain/core/tools"
import { runWithTools } from "@/agents/tool-loop"
import { createGenerateImageTool } from "@/agents/tools/image-gen"
import { guardGeneratedImages } from "@/lib/theme/image-guard"
import { createLLM } from "@/lib/llm/client"
import { extractContentConfig } from "@smart-blog/core/lib/theme/content-extractor"
import { ensureAvatarOverflow } from "@smart-blog/core/lib/theme/content-renderer"
import {
  sanitizePageFragment,
  createSanitizeReport,
  ensureLayoutContract,
  collectThemeClasses,
  validatePageFragment,
  type PageFragmentIssue,
} from "@smart-blog/core/lib/theme/theme-splitter"
import {
  analyzeSkeletonStyles,
  extractCssFromLayout,
  stripStyleTags,
  collectElementClasses,
  patchSkeletonCssDefects,
  type StyleAuditReport,
} from "@/lib/theme/style-analyzer"
import {
  checkThemeIntegrity,
  formatIntegrityIssues,
  type ThemeIntegrityReport,
} from "@/lib/theme/theme-selfcheck"
import { runVisualCheck } from "@/lib/theme/theme-visual-check"
import { addMessage } from "@/lib/theme/theme-session"
import {
  PAGE_TYPES,
  SKELETON_SYSTEM_PROMPT,
  buildPageSystemPrompt,
  buildPagePromptContext,
  extractHtmlFromContent,
  minifyCss,
  truncateCssRules,
  pageTypeLabel,
  rollDesignSeeds,
  RHYTHM_LABELS,
  type DesignSeeds,
  type ThemePageType,
} from "@/agents/theme-agent"

/** SSE 事件里下发的阶段名。 */
export type ThemeStage =
  | "planner"
  | "skeleton"
  | "pages"
  | "page_home"
  | "page_list"
  | "page_detail"
  | "validator"
  | "audit"
  | "judge"
  | "gate"
  | "revise"
  | "reject"
  | "commit"

/** 单次生成的运行指标（各阶段耗时/轮次/质量分）。 */
export interface ThemeMetrics {
  /** 各阶段累计耗时（ms），跨多轮修订会累加。 */
  stages: Record<string, number>
  /** 整个生成流程总耗时（ms）。 */
  totalMs: number
  reviseCount: number
  pageCount: number
  qualityScore: number
  iteration: boolean
}

export interface ThemeGraphEmitter {
  stage: (
    stage: ThemeStage,
    label?: string,
    status?: "start" | "done",
    detail?: string
  ) => void
  tool: (page: string, name: string, args: unknown) => void
  warn: (message: string) => void
  /** 生成结束时下发运行指标。 */
  metrics?: (metrics: ThemeMetrics) => void
}

export interface ThemeGraphOptions {
  /** 传入 LLM 以便测试注入；默认 createLLM(true)。 */
  llm?: BaseChatModel
  emitter?: ThemeGraphEmitter
  /** 是否运行 LLM 质量评估节点。 */
  judgeEnabled?: boolean
  /** 质量分阈值，低于则触发一次修订。 */
  scoreThreshold?: number
  /** 最多修订轮数（默认 1）。 */
  maxAttempts?: number
  /**
   * 中止信号：客户端断线时中止图执行（与"服务端断线"一致——停在当前 superstep，
   * 已完成的步骤保留在检查点里，可后续续生）。
   */
  signal?: AbortSignal
  /**
   * 检查点存储。生产传入持久化 SqliteSaver 以支持断点续生；
   * 默认 MemorySaver（仅进程内，测试用）。
   */
  checkpointer?: BaseCheckpointSaver
  /**
   * 是否允许页面节点调用 generate_image。
   * 调用方必须先做 isImageGenConfigured 严格门控；false 时提示词与调用路径完全不变。
   */
  enableImageGen?: boolean
}

export interface ThemeGraphInput {
  userRequest: string
  conversationId: string
  /** 是否迭代模式（已有骨架，仅重生成 targetPage）。 */
  iteration?: boolean
  targetPage?: string
  /** 已有布局快照（迭代/整体重生成时的上下文）。 */
  layoutHtml?: string
  prevLayout?: string
  pages?: Record<string, string>
  contentConfig?: string
  siteConfig?: Record<string, string>
  /** 作者画像：博客内容方向与写作风格，供设计取向与占位内容参考 */
  userProfile?: string
}

export type PageValidation = PageFragmentIssue

/** 单个评分维度的结论。 */
export interface DimensionVerdict {
  /** 0-100 */
  score: number
  /** 具体可执行的修改建议（直接用于指导修订） */
  issues: string[]
}

/** judge 六维评分权重（权重合计为 1）。 */
const JUDGE_DIMENSIONS: { key: string; label: string; weight: number }[] = [
  { key: "briefMatch", label: "需求契合", weight: 0.2 },
  { key: "visualPolish", label: "视觉精致度", weight: 0.25 },
  { key: "typography", label: "排版字体", weight: 0.15 },
  { key: "color", label: "配色体系", weight: 0.15 },
  { key: "layout", label: "布局层次", weight: 0.1 },
  { key: "editability", label: "可编辑性", weight: 0.15 },
]

/** 归属骨架设计系统（而非单个页面）的维度：低分触发骨架级修订。 */
const SKELETON_DIMENSION_KEYS = ["visualPolish", "typography", "color"]

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const last = <T>(defaultValue: () => T) =>
  Annotation<T>({ reducer: (_left, right: T) => right, default: defaultValue })

const ThemeStateAnnotation = Annotation.Root({
  userRequest: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  conversationId: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  iteration: last<boolean>(() => false),
  targetPage: last<string>(() => "skeleton"),
  prevLayout: last<string>(() => ""),
  siteConfig: last<Record<string, string>>(() => ({})),
  userProfile: last<string>(() => ""),

  designBrief: last<string>(() => ""),
  layoutHtml: last<string>(() => ""),
  contentConfig: last<string>(() => ""),

  /** 本次参与生成的页面类型集合（由 dispatch/revise 下发）。 */
  activePages: last<ThemePageType[]>(() => []),

  pages: Annotation<Record<string, string>>({
    reducer: (left, right) => ({ ...left, ...right }),
    default: () => ({}),
  }),
  pageConfigs: Annotation<Record<string, string>>({
    reducer: (left, right) => ({ ...left, ...right }),
    default: () => ({}),
  }),
  // 校验结果与修订反馈按「本轮整体覆盖」而不是增量合并：
  // 旧一轮的失败页面/旧反馈若跨轮残留，会让 computeRevisePlan 在本轮已通过时
  // 仍判定需要修订，形成「改了也白改」的连续重生成。
  validation: last<Record<string, PageValidation>>(() => ({})),
  feedback: last<Record<string, string>>(() => ({})),
  reviseCount: last<number>(() => 0),
  qualityScore: last<number>(() => 0),
  qualityReason: last<string>(() => ""),
  /** 静态样式审计结果（audit 节点产出）。 */
  styleAudit: last<StyleAuditReport>(() => ({
    skeletonIssues: [],
    warnings: [],
    pageIssues: {},
  })),
  /** 渲染后自检结果（gate 节点产出，对合并后的产物做确定性检查）。 */
  integrity: last<ThemeIntegrityReport>(() => ({
    issues: [],
    blockers: [],
    ok: true,
  })),
  /** 自检存在 blocker 且修订机会用尽 → 拒绝保存。 */
  rejected: last<boolean>(() => false),
  /** judge 的分维度评分。 */
  qualityDimensions: last<Record<string, DimensionVerdict>>(() => ({})),
  /** 骨架级修订反馈（样式体系不达标时下发给 skeleton 节点）。 */
  skeletonFeedback: last<string>(() => ""),
})

type GraphState = typeof ThemeStateAnnotation.State

// ---------------------------------------------------------------------------
// 工具 loop：模型调用 + 工具回流，token 经 callbacks 进入 graph 的 messages 流
// ---------------------------------------------------------------------------

function messageText(msg: BaseMessage | undefined): string {
  if (!msg) return ""
  const content = msg.content
  if (typeof content === "string") return content
  return Array.isArray(content)
    ? content
        .map((b) => (typeof b === "string" ? b : "text" in b ? b.text : ""))
        .join("")
    : ""
}

/**
 * 给只输出短 JSON 的调用（planner 设计简报、judge 评分）绑定 maxTokens：
 * 限住输出长度可明显缩短这类调用的耗时；模型没跑飞时行为不变。
 * 测试里的 mock LLM 可能没有 bind，缺失时原样返回。
 */
function bindMaxTokens(llm: BaseChatModel, maxTokens: number): BaseChatModel {
  const withBind = llm as unknown as {
    bind?: (kwargs: Record<string, unknown>) => unknown
  }
  return typeof withBind.bind === "function"
    ? (withBind.bind({ maxTokens }) as BaseChatModel)
    : llm
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

interface NodeContext {
  llm: BaseChatModel
  emitter?: ThemeGraphEmitter
  /** 中止信号：透传给各节点的 LLM 调用，断线时立即取消在途请求。 */
  signal?: AbortSignal
  judgeEnabled: boolean
  scoreThreshold: number
  maxAttempts: number
  /** 本次运行的起始时间戳。 */
  runStartedAt: number
  /** 各阶段累计耗时（ms）。 */
  stageDurations: Record<string, number>
  /** 在 commit 结束时上报运行指标。 */
  emitMetrics: (metrics: ThemeMetrics) => void
  /** 本次运行是否启用生图工具。 */
  enableImageGen: boolean
  /** 共享预算的生图工具实例（每次运行独立创建）。 */
  imageTools: StructuredToolInterface[]
}

/** planner：从用户需求提炼简短设计简报，统一指导骨架与各页，保证视觉一致。 */
function makePlannerNode(ctx: NodeContext) {
  return async function plannerNode(state: GraphState) {
    if (state.iteration) return {}
    ctx.emitter?.stage("planner", "规划设计方向", "start")
    const seeds = rollDesignSeeds()
    const brief = await generateDesignBrief(
      ctx.llm,
      state.userRequest,
      seeds,
      state.userProfile,
      ctx.signal
    )
    ctx.emitter?.stage("planner", "规划设计方向", "done", brief)
    return { designBrief: brief }
  }
}

async function generateDesignBrief(
  llm: BaseChatModel,
  userRequest: string,
  seeds: DesignSeeds,
  userProfile = "",
  signal?: AbortSignal
): Promise<string> {
  const profileSection = userProfile.trim()
    ? `\n\n【作者画像（博客内容方向与写作风格，供设计取向参考）】\n${userProfile.trim()}`
    : ""
  const messages = [
    new SystemMessage(
      `你是一个博客主题设计总监。从用户需求中提炼一份简短的设计简报，用于统一指导后续的主题骨架与三个页面生成，保证风格一致。
只输出一个 JSON 对象，不要其它内容，格式：
{"style":"美学方向（如：极简杂志风/复古未来/日式侘寂/工业实用）","palette":"主色+点缀色（用中文描述，不输出色值）","typography":"标题与正文字体风格","layout":"页面布局倾向（如：左导航右内容/居中单栏）","image":"是否需要图片素材及用途（如：hero背景/文章缩略图，不需要则写 none）","notes":"其它要点（50字内）"}
如果用户已给出明确风格，直接提炼；否则以【随机设计方向种子】为基准展开细化。

【色彩意图优先规则】当用户需求中明显表达了明暗/色彩倾向时，style 与 palette 必以用户意图为准，一律不得套用随机的深色/暗色调种子：
- 浅色倾向词（如 雪、雪白、白、亮、浅色、明亮、清新、洁净 等）→ palette/style 必须采用浅色/明亮设计，即便随机种子是「暗色极客终端/赛博霓虹/深色底+荧光」等深色方向也要覆盖为浅色；
- 深色倾向词（如 暗、黑、夜、深色、暗黑、赛博朋克 等）→ 才允许采用深色设计，并以种子为基础展开。
若用户同时给出更具体的色彩描述（如「雪白底、冰蓝点缀」），严格遵循该描述。`
    ),
    new HumanMessage(
      `用户需求：${userRequest}${profileSection}

【随机设计方向种子】
本次必须以此组合为基础展开细化（仅当用户需求中已明确指定某维度的方向时，才用用户的覆盖对应维度，其余维度必须遵循种子；其中「明暗/色彩」为用户可控维度——若用户需求含明确浅色或深色倾向，palette 与 style 必须覆盖为用户的色调，不得沿用种子的深色或浅色方向）：
美学方向：${seeds.aesthetic}
布局原型：${seeds.layout}
配色策略：${seeds.palette}
标题排版：${seeds.typography}
节奏档位：${RHYTHM_LABELS[seeds.rhythm]}`
    ),
  ]
  try {
    // 设计简报只输出一段 JSON：限住输出长度可显著缩短 planner 阶段耗时
    const response = await bindMaxTokens(llm, 2048).invoke(messages, { signal })
    const text = messageText(response).trim()
    const fenced = text.match(/\{[\s\S]*\}/)
    const raw = fenced ? fenced[0] : text
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const brief = [
      parsed.style && `风格：${parsed.style}`,
      parsed.palette && `配色：${parsed.palette}`,
      parsed.typography && `字体：${parsed.typography}`,
      parsed.layout && `布局：${parsed.layout}`,
      `节奏：${RHYTHM_LABELS[seeds.rhythm]}`,
      parsed.image && parsed.image !== "none" && `配图：${parsed.image}`,
      parsed.notes && `要点：${parsed.notes}`,
    ]
      .filter(Boolean)
      .join("\n")
    return brief || ""
  } catch {
    return ""
  }
}

/** skeleton：产出共享布局（head 样式 + 导航 + 页脚 + data-page-host）。 */
function makeSkeletonNode(ctx: NodeContext) {
  return async function skeletonNode(state: GraphState) {
    ctx.emitter?.stage("skeleton", "生成主题骨架", "start")

    let userContent = state.userRequest
    if (state.designBrief) userContent += `\n\n【设计简报】\n${state.designBrief}`
    if (state.userProfile.trim()) {
      userContent += `\n\n【作者画像（博客内容方向与写作风格，供占位内容与设计取向参考）】\n${state.userProfile.trim()}`
    }
    if (state.prevLayout) {
      userContent += `\n\n【之前的骨架（保持其风格，按新需求调整）】\n\`\`\`html\n${state.prevLayout}\n\`\`\``
    }
    if (state.skeletonFeedback) {
      userContent += `\n\n【上一轮样式审计/评审反馈，必须修复】\n${state.skeletonFeedback}`
    }

    const response = await ctx.llm.invoke(
      [
        new SystemMessage(SKELETON_SYSTEM_PROMPT),
        new HumanMessage(userContent),
      ],
      { signal: ctx.signal }
    )
    const html = extractHtmlFromContent(messageText(response))
    if (!html) throw new Error("骨架生成失败：未能提取 HTML")
    const contracted = ensureAvatarOverflow(ensureLayoutContract(html))
    // 必须写回 extractContentConfig 补过 data-content 标记的 htmlTemplate：
    // 只取 contentConfig 会留下「配置有 key、HTML 无节点」的孤儿字段（页脚文字
    // 写死时尤其常见），后台改了也永远不显示。fragment 选项避免套 <html> 外壳。
    const extracted = extractContentConfig(contracted, state.siteConfig, {
      fragment: true,
    })
    ctx.emitter?.stage("skeleton", "生成主题骨架", "done")
    return {
      layoutHtml: extracted.htmlTemplate,
      contentConfig: JSON.stringify(extracted.contentConfig),
    }
  }
}

/** 骨架级修订时下发给 skeleton 节点的完整上下文（Send 的 args 即节点输入）。 */
function buildSkeletonPayload(
  state: GraphState,
  overrides?: { prevLayout?: string; skeletonFeedback?: string }
): Record<string, unknown> {
  return {
    userRequest: state.userRequest,
    conversationId: state.conversationId,
    siteConfig: state.siteConfig,
    userProfile: state.userProfile,
    designBrief: state.designBrief,
    prevLayout: overrides?.prevLayout ?? state.prevLayout,
    skeletonFeedback: overrides?.skeletonFeedback ?? state.skeletonFeedback,
  }
}

/**
 * Send 的 payload 就是子节点的完整 state 视图（task.input = packet.args）。
 * 因此必须把 page 节点需要的上下文一并下发，否则子节点读不到父状态。
 */
function buildPagePayload(
  state: GraphState,
  feedback?: Record<string, string>
): Record<string, unknown> {
  return {
    userRequest: state.userRequest,
    conversationId: state.conversationId,
    siteConfig: state.siteConfig,
    userProfile: state.userProfile,
    designBrief: state.designBrief,
    layoutHtml: state.layoutHtml,
    pages: state.pages,
    feedback: feedback ?? state.feedback,
  }
}

/** dispatch：把要生成的页面类型 fan-out 到各 page_* 子节点（LangGraph Send）。 */
function makeDispatchNode(ctx: NodeContext) {
  return async function dispatchPagesNode(state: GraphState) {
    const pageTypes: ThemePageType[] =
      state.iteration && state.targetPage !== "skeleton"
        ? ([state.targetPage] as ThemePageType[])
        : PAGE_TYPES
    ctx.emitter?.stage("pages", "并行生成页面正文", "start")
    for (const pt of pageTypes) {
      ctx.emitter?.stage(`page_${pt}`, `生成${pageTypeLabel(pt)}`, "start")
    }
    return pageTypes.map((pt) =>
      new Command({
        update: { activePages: pageTypes },
        goto: new Send(`page_${pt}`, buildPagePayload(state)),
      })
    )
  }
}

/** 生成单个页面正文（带工具 + 校验回退上下文）。 */
function makePageNode(pageType: ThemePageType, ctx: NodeContext) {
  return async function pageNode(state: GraphState) {
    const context = buildPagePromptContext(
      ensureLayoutContract(state.layoutHtml),
      pageType
    )
    let userContent = state.userRequest
    if (state.designBrief) userContent += `\n\n【设计简报】\n${state.designBrief}`
    if (state.userProfile.trim()) {
      userContent += `\n\n【作者画像（博客内容方向与写作风格，供占位内容与设计取向参考）】\n${state.userProfile.trim()}`
    }
    const prevHtml = state.pages[pageType]
    if (prevHtml) {
      userContent += `\n\n当前「${pageTypeLabel(pageType)}」正文状态：\n\`\`\`html\n${prevHtml}\n\`\`\``
    }
    const feedback = state.feedback[pageType]
    if (feedback) {
      userContent += `\n\n【上一轮校验反馈，必须修复】\n${feedback}`
    }

    const pageMessages = [
      new SystemMessage(buildPageSystemPrompt(pageType, context, ctx.enableImageGen)),
      new HumanMessage(userContent),
    ]

    let rawText: string
    if (ctx.enableImageGen && ctx.imageTools.length > 0) {
      // 工具循环：模型可自行调用 generate_image，工具返回站内 URL 后继续写 HTML。
      const result = await runWithTools(ctx.llm, pageMessages, ctx.imageTools, {
        maxRounds: 2,
        signal: ctx.signal,
        onToolCall: (name, args) => ctx.emitter?.tool(pageType, name, args),
      })
      rawText = result.text
    } else {
      const response = await ctx.llm.invoke(pageMessages, { signal: ctx.signal })
      rawText = messageText(response)
    }

    let html = extractHtmlFromContent(rawText)
    if (!html) html = rawText
    if (ctx.enableImageGen) {
      const guard = guardGeneratedImages(html, 2)
      html = guard.html
      for (const issue of guard.issues) {
        ctx.emitter?.warn(`「${pageTypeLabel(pageType)}」${issue}`)
      }
    }
    html = ensureAvatarOverflow(html)
    const result = extractContentConfig(html, state.siteConfig)
    // 净化报告用于回传类名桥接的实际命中情况（观察期：统计后再决定是否彻底移除桥接）
    const report = createSanitizeReport()
    const fragment = sanitizePageFragment(
      result.htmlTemplate,
      collectThemeClasses(state.layoutHtml),
      report
    )
    const bridged = Object.entries(report.bridges)
    if (bridged.length > 0) {
      ctx.emitter?.warn(
        `「${pageTypeLabel(pageType)}」命中类名桥接（观察项）：${bridged
          .map(([from, to]) => `${from}→${to}`)
          .join("、")}`
      )
    }

    ctx.emitter?.stage(`page_${pageType}`, `生成${pageTypeLabel(pageType)}`, "done")
    return {
      pages: { [pageType]: fragment },
      pageConfigs: { [pageType]: JSON.stringify(result.contentConfig) },
    }
  }
}

/** validator：对本次生成页面做骨架一致性校验，产出 issues 与类名重叠率。 */
function makeValidatorNode(ctx: NodeContext) {
  return async function validatorNode(state: GraphState) {
    ctx.emitter?.stage("validator", "校验页面与骨架一致性", "start")
    const layoutClasses = collectThemeClasses(state.layoutHtml)
    const validation: Record<string, PageValidation> = {}
    // 校验所有已生成页面，而不只本轮 activePages：修订常常只重生成部分页面，
    // 若只校验 activePages，state.validation 会出现空洞（旧结果被整体覆盖）。
    for (const pt of PAGE_TYPES) {
      const html = state.pages[pt]
      // 空页面是致命缺陷：validatePageFragment 对空串不会报任何问题（没有内容可校验），
      // 过去会让「LLM 输出为空」的页面一路通过校验、保存并激活，前台整页正文空白。
      // 这里显式判失败，交给 computeRevisePlan 定向重生成该页。
      if (!html || !html.trim()) {
        validation[pt] = {
          ok: false,
          overlap: 0,
          issues: ["页面正文为空：生成结果没有任何内容，必须重新生成"],
        }
        ctx.emitter?.warn(
          `「${pageTypeLabel(pt)}」生成结果为空，触发定向重新生成`
        )
        continue
      }
      const issue = validatePageFragment(
        sanitizePageFragment(html, layoutClasses),
        layoutClasses
      )
      validation[pt] = issue
      if (!issue.ok) {
        ctx.emitter?.warn(
          `「${pageTypeLabel(pt)}」存在样式一致性风险（${issue.issues.join("；")}）`
        )
      }
    }
    const invalidCount = Object.values(validation).filter((v) => !v.ok).length
    ctx.emitter?.stage(
      "validator",
      "校验页面与骨架一致性",
      "done",
      invalidCount > 0 ? `${invalidCount} 处风险` : "全部通过"
    )
    return { validation }
  }
}

/**
 * audit：静态样式审计 + 渲染后自检（纯代码规则检查），error/blocker 级问题将驱动修订。
 *
 * 自检放在 audit 里（而不是独立节点）是为了复用同一套修订预算：
 * 问题被发现后要能拿到修订机会修掉，否则只会一路走到「拒绝保存」。
 */
function makeAuditNode(ctx: NodeContext) {
  return async function auditNode(state: GraphState) {
    ctx.emitter?.stage("audit", "静态样式审计", "start")
    const auditedPages: Record<string, string> = {}
    for (const pt of state.activePages) {
      if (state.pages[pt]) auditedPages[pt] = state.pages[pt]
    }
    const report = analyzeSkeletonStyles(state.layoutHtml, auditedPages)

    // 可机械修复的骨架级 CSS 缺陷（缺多列容器/缺 break-inside）直接程序化修补，
    // 不再让 LLM 整树重建骨架 —— 骨架重建会连带重生成三个页面，是修订放大耗时的主因。
    const patched = patchSkeletonCssDefects(state.layoutHtml, auditedPages)
    if (patched.fixed.length > 0) {
      report.skeletonIssues = report.skeletonIssues.filter(
        (s) => !patched.fixed.includes(s)
      )
      ctx.emitter?.warn(
        `已自动修补骨架 CSS（${patched.fixed.length} 处确定性缺陷），跳过骨架重建`
      )
    }

    for (const w of report.warnings) {
      ctx.emitter?.warn(w)
    }
    // 渲染后自检：对合并产物做确定性检查（片段级校验覆盖不到的部分）
    const integrity = checkThemeIntegrity(state.layoutHtml, auditedPages)
    for (const it of integrity.issues) {
      if (it.level === "blocker") {
        ctx.emitter?.warn(`[自检·必须修复] ${it.scope}：${it.message}`)
      }
    }
    const errorCount =
      report.skeletonIssues.length +
      Object.values(report.pageIssues).reduce((n, list) => n + list.length, 0) +
      integrity.issues.filter((i) => i.level !== "warn").length
    ctx.emitter?.stage(
      "audit",
      "静态样式审计",
      "done",
      errorCount > 0 ? `${errorCount} 处问题` : "全部通过"
    )
    return {
      styleAudit: report,
      integrity,
      // 程序化补丁改过的骨架要落回 state，后续 gate/commit/评审读到的是修补版
      ...(patched.layoutHtml !== state.layoutHtml
        ? { layoutHtml: patched.layoutHtml }
        : {}),
    }
  }
}

/** 共享修订计划计算：validate/audit/judge/gate 四个阶段复用同一套判定逻辑。 */
function computeRevisePlan(
  state: GraphState,
  scoreThreshold: number
): { skeletonFix: boolean; pageTargets: ThemePageType[] } {
  const failing = state.activePages.filter(
    (pt) => state.validation[pt] && !state.validation[pt].ok
  )
  const auditPages = state.activePages.filter(
    (pt) => (state.styleAudit.pageIssues[pt]?.length ?? 0) > 0
  )
  // 渲染后自检的问题：骨架级 → 骨架重建；页面级 → 定向重生成该页
  const integritySkeleton = state.integrity.issues.some(
    (i) => i.level === "blocker" && i.scope === "skeleton"
  )
  const integrityPages = state.integrity.issues
    .filter(
      (i) =>
        (i.level === "blocker" || i.level === "error") &&
        i.scope !== "skeleton"
    )
    .map((i) => i.scope as ThemePageType)
    .filter((pt) => state.activePages.includes(pt))
  const lowKeys = Object.entries(state.qualityDimensions)
    .filter(([, dim]) => dim.score > 0 && dim.score < scoreThreshold)
    .map(([k]) => k)
  const pageDimLow = lowKeys.some((k) => !SKELETON_DIMENSION_KEYS.includes(k))
  const totalLow =
    state.qualityScore > 0 && state.qualityScore < scoreThreshold

  // 骨架整树重建代价极高（重生成骨架 + 全部页面），且 judge 是主观打分、抖动大：
  // 只由确定性缺陷（静态样式审计 / 渲染后自检 blocker）触发，不因评分低分触发。
  // 低分改为定向重生成页面，各维度建议由 buildFeedback 下发。
  const skeletonFix =
    !state.iteration &&
    (state.styleAudit.skeletonIssues.length > 0 || integritySkeleton)

  // 已有确定性问题（校验失败 / 页面审计 / 自检 error）就只定向修这些页面；
  // 低分只在「没有任何确定性问题」时才允许全量重生成，避免「1 个页面有问题 +
  // 总分低 → 三页全部重跑」。修订轮次与重跑范围是生成耗时的最大放大器。
  const deterministicTargets = Array.from(
    new Set([...failing, ...auditPages, ...integrityPages])
  )
  const pageTargets = skeletonFix
    ? []  // 骨架重做会连带所有页面重建，无需单独发 page Sends
    : deterministicTargets.length > 0
      ? deterministicTargets
      : pageDimLow || totalLow
        ? [...state.activePages]
        : []

  return { skeletonFix, pageTargets }
}

/**
 * gate：渲染后自检闸门（最终放行/拒绝）。
 *
 * 只做「放行 or 拒绝」，不再触发修订 —— 修订机会已在 audit 阶段用同一套预算发放过，
 * 避免出现「审计修一轮、闸门又修一轮」的预算语义分叉。
 * 这里重新跑一次自检是为了校验**最终状态**（含 judge 可能引发的最后一轮修订结果）。
 *
 * 注意：revise 会清空上一轮 judge 评分与校验/反馈状态，因此 audit 阶段的
 * computeRevisePlan 只看本轮确定性检查结果，不会因陈旧低分二次触发修订。
 */
function makeGateNode(ctx: NodeContext) {
  return async function gateNode(state: GraphState) {
    ctx.emitter?.stage("gate", "渲染后自检", "start")
    const auditedPages: Record<string, string> = {}
    for (const pt of state.activePages) {
      if (state.pages[pt]) auditedPages[pt] = state.pages[pt]
    }
    const report = checkThemeIntegrity(state.layoutHtml, auditedPages)
    ctx.emitter?.stage(
      "gate",
      "渲染后自检",
      "done",
      report.ok ? "通过" : `${report.blockers.length} 处必须修复`
    )

    // 可选的浏览器几何验证（THEME_VISUAL_CHECK=1 开启）。
    // 几何结论只作为提示，不参与拒绝判定 —— 字体/环境影响可能抖动，避免误伤。
    const visual = await runVisualCheck(state.layoutHtml, auditedPages)
    if (visual.ran && visual.issues.length > 0) {
      for (const msg of visual.issues) {
        ctx.emitter?.warn(`[几何验证] ${msg}`)
      }
    }

    return { integrity: report }
  }
}

/** reject：自检仍有 blocker 且修订机会用尽 → 拒绝保存（不落库、不提交成功事件）。 */
function makeRejectNode(ctx: NodeContext) {
  return async function rejectNode(state: GraphState) {
    const detail = formatIntegrityIssues(state.integrity, "blocker")
    ctx.emitter?.stage("reject", "主题未通过自检", "done", "已拒绝保存")
    ctx.emitter?.warn(
      `主题未通过渲染后自检，已拒绝保存（存在必须修复的问题）：\n${detail}`
    )
    // 仍然落一次会话快照，便于用户继续对话迭代（保存接口会再次拦截）
    await persistSnapshot(ctx, state, "主题未通过渲染后自检，已拒绝保存")
    return { rejected: true }
  }
}

/** judge：多维度质量评估，产出结构化评分（替代原单一总分）。 */
function makeJudgeNode(ctx: NodeContext) {
  return async function judgeNode(state: GraphState) {
    if (!ctx.judgeEnabled) return {}
    ctx.emitter?.stage("judge", "评估设计质量", "start")
    const result = await judgeQuality(ctx.llm, state, ctx.signal)
    if (!result) {
      ctx.emitter?.warn("质量评估未能解析结果，本轮跳过评分")
      ctx.emitter?.stage("judge", "评估设计质量", "done", "未评分")
      return {}
    }
    ctx.emitter?.stage("judge", "评估设计质量", "done", `${result.totalScore} 分`)
    return {
      qualityScore: result.totalScore,
      qualityReason: result.reason,
      qualityDimensions: result.dimensions,
    }
  }
}

interface JudgeResult {
  totalScore: number
  reason: string
  dimensions: Record<string, DimensionVerdict>
}

const JUDGE_SYSTEM_PROMPT = `你是资深前端设计师与博客产品评审。请基于用户需求、设计简报与完整样式代码评估主题质量，只输出一个 JSON 对象，格式：
{"dimensions":{"briefMatch":{"score":0到100整数,"issues":["具体问题"]},"visualPolish":{"score":0,"issues":[]},"typography":{"score":0,"issues":[]},"color":{"score":0,"issues":[]},"layout":{"score":0,"issues":[]},"editability":{"score":0,"issues":[]}},"reason":"一句话总评"}
维度说明：briefMatch 是否符合用户需求与设计简报；visualPolish 视觉精致度与"AI 感"程度（背景层次、动效、细节打磨，避免平淡）；typography 排版与字体系统；color 配色体系（主色+点缀色、对比与层次）；layout 布局层次与信息密度；editability 可编辑性（data-content 标记、动态列表模板）。
重点排查（常见低分点，命中请在对应维度 issues 给出可执行的修改建议）：
- 同一区域内重复展示同一视觉元素。作者头像的现行契约是「导航品牌区与页面正文各自最多 1 个」：导航头像由布局统一提供、正文作者头像属于页面内容，两者同时出现是正常设计，**不要**据此扣分；只有同一区域重复（例如正文里 hero 头像 + 作者介绍头像）才算问题，命中请在 visualPolish/layout 给出建议。
- 其它无意义重复的 UI 模块（如两个相同的作者卡、重复的统计区）。
- 同一页出现多个绑定同一批文章/最新文章的动态文章区块（例如既放了「最新文章」article-list，又放了「精选 featured-articles」或「归档/时间线」归档列表，渲染后都展示同一批文章）。每个页面应只有一个文章流区块；命中请在 layout/issues 给出「合并/删减重复文章区块」的建议并拉低 layout 与 visualPolish 分。
- 固定/吸顶导航的留白：现行契约下顶部留白只由运行时写入的 var(--nav-clearance, 0px) 承担，骨架**不应**在 body 上写 padding-top: var(--nav-h)（--nav-h 只是导航自身高度的设计令牌）。若发现骨架仍用 --nav-h 承担顶部留白，请在 layout/issues 给出建议并扣分。
- 重复卡片一致性：同一组文章卡片在**相同交互状态**下必须样式一致。若骨架用 :nth-child / :first-child / 直接子选择器给同类卡片设置不同的 font-size、color、padding、margin，或 :hover / :focus 里改动 font-size、line-height、letter-spacing、padding、margin、width、height、gap、display、position，以及 transform 里整卡 translateY 超过 4px，都会造成文字重排、卡片上浮后与相邻卡片错落（表现为「同组卡片长得不一样」），命中请在 layout/visualPolish 给出具体选择器与修改建议并扣分。等高（align-items:stretch + 卡片 height:100%）与尾部 margin-top:auto 贴底只适用于**没有封面插槽的普通网格**；本项目文章卡片走瀑布流，强求等高属于契约违反，命中请在 layout/issues 指出。标题/摘要仍要用 -webkit-line-clamp 钳制行数。
- 文章卡片封面与瀑布流：卡片封面必须是 <img data-map="cover" alt="封面"> 数据插槽（不写 src、不要编造图片地址）；用纯 CSS 假封面（空 div + 渐变）会让后台上传的封面图永远不显示，命中请在 editability/layout 给出具体修改建议并扣分。列表容器应为 display:block + columns 多列（或 grid auto-fill minmax），卡片 height:auto + break-inside:avoid；有封面与无封面的卡片高低错落是预期效果，不要当作「卡片不一致」扣分。
- 卡片尺寸自然化（禁止一屏一卡）：文章卡片出现 min-height 强制拉伸（含 min(...vh) 视口高）、固定 height、单列全宽纵列流、左图右文横排 hero 大卡，都会让卡片占满整块屏幕——无封面的卡只剩一段文字时更是一大片空白。带封面的卡也只是「封面上、正文下」的小卡（自然高一点）。命中请在 layout/issues 指出具体选择器与修改建议（改多列小卡、height:auto）并扣分。
每个维度的 issues 用具体可执行的修改建议填充（没有问题则为空数组），它们会被直接用于指导修订。`

function buildJudgeInput(state: GraphState): string {
  const css = truncateCssRules(
    minifyCss(extractCssFromLayout(state.layoutHtml)),
    12000
  )
  const structure = stripStyleTags(state.layoutHtml)
    .replace(/\s+/g, " ")
    .slice(0, 1500)
  const auditLines: string[] = []
  for (const s of state.styleAudit.skeletonIssues)
    auditLines.push(`- [骨架][必须修复] ${s}`)
  for (const w of state.styleAudit.warnings)
    auditLines.push(`- [骨架][提示] ${w}`)
  for (const [pt, list] of Object.entries(state.styleAudit.pageIssues)) {
    for (const s of list)
      auditLines.push(`- [${pageTypeLabel(pt as ThemePageType)}][必须修复] ${s}`)
  }

  const pagePreview = PAGE_TYPES.filter((pt) => state.pages[pt])
    .map((pt) => {
      const html = state.pages[pt]
      const classes = Array.from(collectElementClasses(html))
      return `【${pageTypeLabel(pt)}】类名: ${classes.join(", ") || "（无）"}\n正文节选：\n${html
        .replace(/\s+/g, " ")
        .slice(0, 2500)}`
    })
    .join("\n\n")

  const designBriefLine = state.designBrief
    ? `\n【设计简报】\n${state.designBrief}\n`
    : ""

  return [
    `【用户需求】\n${state.userRequest}`,
    designBriefLine,
    auditLines.length > 0
      ? `【静态样式审计结果】\n${auditLines.join("\n")}`
      : "",
    `【骨架样式代码（完整 CSS）】\n\`\`\`css\n${css || "（无 CSS）"}\n\`\`\``,
    `【骨架结构节选（去样式，仅看 HTML 结构）】\n${structure}`,
    `【各页面正文】\n${pagePreview}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

function clampScore(n: number): number {
  return Math.min(100, Math.max(0, Math.round(n)))
}

async function judgeQuality(
  llm: BaseChatModel,
  state: GraphState,
  signal?: AbortSignal
): Promise<JudgeResult | null> {
  const messages = [
    new SystemMessage(JUDGE_SYSTEM_PROMPT),
    new HumanMessage(buildJudgeInput(state)),
  ]
  try {
    // 评分只输出一个 JSON 对象：限住输出长度，避免评审环节无谓拖长
    const response = await bindMaxTokens(llm, 4096).invoke(messages, { signal })
    const text = messageText(response).trim()
    const fenced = text.match(/\{[\s\S]*\}/)
    const raw = fenced ? fenced[0] : text
    const parsed = JSON.parse(raw) as {
      dimensions?: Record<string, { score?: unknown; issues?: unknown }>
      totalScore?: unknown
      score?: unknown
      reason?: unknown
    }

    // 解析六维评分
    const dimensions: Record<string, DimensionVerdict> = {}
    let total = 0
    let weightSum = 0
    for (const { key, weight } of JUDGE_DIMENSIONS) {
      const rawDim = parsed.dimensions?.[key]
      const score = Number(rawDim?.score)
      if (!Number.isFinite(score)) continue
      dimensions[key] = {
        score: clampScore(score),
        issues: Array.isArray(rawDim?.issues)
          ? (rawDim.issues as unknown[])
              .map(String)
              .filter(Boolean)
              .slice(0, 5)
          : [],
      }
      total += dimensions[key].score * weight
      weightSum += weight
    }

    if (weightSum > 0) {
      const totalScore = Math.round((total / weightSum) * (weightSum < 1 ? 1 : 1))
      return {
        totalScore,
        reason: String(parsed.reason ?? ""),
        dimensions,
      }
    }

    // 兼容旧格式 {score, reason}
    const fallbackScore = Number(parsed.totalScore ?? parsed.score)
    if (Number.isFinite(fallbackScore)) {
      return {
        totalScore: clampScore(fallbackScore),
        reason: String(parsed.reason ?? ""),
        dimensions: {},
      }
    }
  } catch {
    // 评估失败返回 null（fail-safe：不阻断流程，也不给满分）
  }
  return null
}

/**
 * 开始一轮修订时必须清掉的跨轮状态。
 *
 * qualityScore / qualityDimensions 只在 judge 节点更新，而 judge 排在 gate 之后；
 * 修订会回到 validator → audit，若不清空，routeAfterAudit 会读到上一轮的低分，
 * 无条件再发一轮修订（甚至整树重建骨架），直到 maxAttempts 耗尽 —— 页面其实没变过。
 * validation / feedback 同理：只保留本轮重新校验、重新生成的结果，避免旧问题
 * 与旧反馈跨轮累积，指令越来越长又互相矛盾。
 */
const REVISE_STATE_RESET = {
  qualityScore: 0,
  qualityReason: "",
  qualityDimensions: {} as Record<string, DimensionVerdict>,
  validation: {} as Record<string, PageValidation>,
  feedback: {} as Record<string, string>,
}

/** revise：对未通过校验/审计/评审的页面或骨架进行修订。 */
function makeReviseNode(ctx: NodeContext) {
  return async function reviseNode(state: GraphState) {
    const plan = computeRevisePlan(state, ctx.scoreThreshold)
    if (!plan.skeletonFix && plan.pageTargets.length === 0) return {}

    const next = state.reviseCount + 1
    const audit = state.styleAudit

    // 骨架级修订：设计系统本身不合格时整树重建
    if (plan.skeletonFix) {
      const dimIssues = SKELETON_DIMENSION_KEYS.flatMap((k) =>
        state.qualityDimensions[k]
          ? state.qualityDimensions[k].issues.map((i) => `[${k}] ${i}`)
          : []
      )
      const skeletonFeedback = [
        ...audit.skeletonIssues.map((s) => `- ${s}`),
        ...state.integrity.issues
          .filter((i) => i.scope === "skeleton")
          .map((i) => `- ${i.message}`),
        ...dimIssues.map((s) => `- ${s}`),
        state.qualityReason ? `总评意见：${state.qualityReason}` : "",
      ]
        .filter(Boolean)
        .join("\n") || "请增强骨架的视觉设计系统（配色层次、动效、字体个性）。"

      ctx.emitter?.stage("revise", "修订主题骨架", "start", "样式体系不达标，整树重建")
      return new Command({
        update: {
          activePages: [...PAGE_TYPES],
          reviseCount: next,
          skeletonFeedback,
          prevLayout: state.layoutHtml,
          ...REVISE_STATE_RESET,
        },
        goto: new Send(
          "skeleton",
          buildSkeletonPayload(state, {
            prevLayout: state.layoutHtml,
            skeletonFeedback,
          })
        ),
      })
    }

    // 页面级修订
    const nextFeedback: Record<string, string> = {}
    for (const pt of plan.pageTargets) {
      nextFeedback[pt] = buildFeedback({
        validation: state.validation[pt],
        auditPageIssues: audit.pageIssues[pt],
        dimensions: state.qualityDimensions,
        qualityReason: state.qualityReason,
        integrityIssues: state.integrity.issues
          .filter(
            (i) =>
              i.scope === pt && (i.level === "blocker" || i.level === "error")
          )
          .map((i) => i.message),
      })
    }
    ctx.emitter?.stage(
      "revise",
      `修订 ${plan.pageTargets.length} 个页面`,
      "start",
      `${plan.pageTargets.map((pt) => pageTypeLabel(pt)).join("、")} 未达标`
    )
    for (const pt of plan.pageTargets) {
      ctx.emitter?.stage(`page_${pt}`, `重新生成${pageTypeLabel(pt)}`, "start")
    }
    return plan.pageTargets.map((pt) =>
      new Command({
        update: {
          activePages: plan.pageTargets,
          reviseCount: next,
          ...REVISE_STATE_RESET,
          feedback: nextFeedback,
        },
        goto: new Send(
          `page_${pt}`,
          buildPagePayload(state, nextFeedback)
        ),
      })
    )
  }
}

function buildFeedback(opts: {
  validation?: PageValidation
  auditPageIssues?: string[]
  dimensions?: Record<string, DimensionVerdict>
  qualityReason?: string
  /** 渲染后自检（合并产物级）的问题描述 */
  integrityIssues?: string[]
}): string {
  const { validation, auditPageIssues, dimensions, qualityReason, integrityIssues } =
    opts
  const parts: string[] = []

  if (validation && validation.issues.length > 0) {
    parts.push("页面与骨架视觉契约不一致：")
    for (const issue of validation.issues) {
      parts.push(`- ${issue}`)
    }
  }
  if (auditPageIssues && auditPageIssues.length > 0) {
    parts.push("静态样式审计问题：")
    for (const issue of auditPageIssues) {
      parts.push(`- ${issue}`)
    }
  }
  if (integrityIssues && integrityIssues.length > 0) {
    parts.push("渲染后自检（合并产物）发现的问题，必须修复：")
    for (const issue of integrityIssues) {
      parts.push(`- ${issue}`)
    }
  }
  // 注入低分维度的具体 issues（每维度最多 3 条）
  if (dimensions) {
    for (const { key, label } of JUDGE_DIMENSIONS) {
      const dim = dimensions[key]
      if (dim && dim.issues.length > 0) {
        parts.push(`${label}维度建议：`)
        for (const issue of dim.issues.slice(0, 3)) {
          parts.push(`- ${issue}`)
        }
      }
    }
  }
  if (qualityReason) {
    parts.push(`总评意见：${qualityReason}`)
  }
  if (parts.length === 0) {
    parts.push("请重新生成，确保与骨架视觉语言完全一致。")
  }
  return parts.join("\n")
}

/** 落库会话快照（commit 与 reject 共用，保证被拒绝的结果仍可继续迭代）。 */
async function persistSnapshot(
  ctx: NodeContext,
  state: GraphState,
  content: string
): Promise<void> {
  const layoutForMerge = ensureAvatarOverflow(
    ensureLayoutContract(state.layoutHtml)
  )
  const layoutConfigJson = JSON.stringify(
    extractContentConfig(layoutForMerge, state.siteConfig).contentConfig
  )
  await addMessage(
    state.conversationId,
    "assistant",
    content,
    layoutForMerge,
    layoutConfigJson,
    JSON.stringify(state.pages),
    JSON.stringify({
      stages: ctx.stageDurations,
      totalMs: Date.now() - ctx.runStartedAt,
      reviseCount: state.reviseCount,
      pageCount: PAGE_TYPES.filter((pt) => state.pages[pt]).length,
      qualityScore: state.qualityScore,
      iteration: state.iteration,
    })
  )
}

/** commit：把最终骨架/页面快照持久化到会话。 */
function makeCommitNode(ctx: NodeContext) {
  return async function commitNode(state: GraphState) {
    ctx.emitter?.stage("commit", "保存会话快照", "start")
    const layoutForMerge = ensureAvatarOverflow(
      ensureLayoutContract(state.layoutHtml)
    )
    const layoutConfigJson = JSON.stringify(
      extractContentConfig(layoutForMerge, state.siteConfig).contentConfig
    )
    await persistSnapshot(
      ctx,
      state,
      state.iteration ? state.userRequest : "已生成主题骨架与三个页面"
    )
    ctx.emitMetrics({
      stages: ctx.stageDurations,
      totalMs: Date.now() - ctx.runStartedAt,
      reviseCount: state.reviseCount,
      pageCount: PAGE_TYPES.filter((pt) => state.pages[pt]).length,
      qualityScore: state.qualityScore,
      iteration: state.iteration,
    })
    ctx.emitter?.stage("commit", "保存会话快照", "done")
    return { layoutHtml: layoutForMerge, contentConfig: layoutConfigJson }
  }
}

// ---------------------------------------------------------------------------
// 图构建
// ---------------------------------------------------------------------------

/**
 * 主题生成的多节点图：
 * START → (迭代? dispatch : planner→skeleton) → dispatch(Send fan-out) → page_* → validator
 *   → 未通过→revise(Send)→page_* → validator …
 *   → 通过→(可选 judge→低于阈值→revise) → commit → END
 */
export async function createThemeGraph(
  options: ThemeGraphOptions = {}
) {
  const llm = options.llm ?? (await createLLM(true))

  // 阶段耗时采集：包装 emitter，start/done 之间累计各阶段耗时。
  const runStartedAt = Date.now()
  const stageDurations: Record<string, number> = {}
  const stageStartedAt: Record<string, number> = {}
  const emitter: ThemeGraphEmitter | undefined = options.emitter
    ? {
        stage: (stage, label, status, detail) => {
          if (status === "start") {
            stageStartedAt[stage] = Date.now()
          } else if (status === "done" && stageStartedAt[stage] !== undefined) {
            stageDurations[stage] =
              (stageDurations[stage] ?? 0) + (Date.now() - stageStartedAt[stage])
          }
          options.emitter?.stage(stage, label, status, detail)
        },
        tool: (page, name, args) => options.emitter?.tool(page, name, args),
        warn: (message) => options.emitter?.warn(message),
        metrics: (metrics) => options.emitter?.metrics?.(metrics),
      }
    : undefined

  const enableImageGen = options.enableImageGen === true
  const ctx: NodeContext = {
    llm,
    emitter,
    signal: options.signal,
    judgeEnabled: options.judgeEnabled ?? true,
    scoreThreshold: options.scoreThreshold ?? 70,
    maxAttempts: options.maxAttempts ?? 2,
    runStartedAt,
    stageDurations,
    emitMetrics: (metrics) => emitter?.metrics?.(metrics),
    enableImageGen,
    // 整次运行共享 6 张额度：页面并行时预算计数器仍在同一个闭包内。
    imageTools: enableImageGen ? [createGenerateImageTool({ maxImages: 6 })] : [],
  }

  const routeFromStart = (state: GraphState): string => {
    if (state.iteration && state.targetPage !== "skeleton") return "dispatch_pages"
    return "planner"
  }

  const routeAfterAudit = (state: GraphState): string => {
    const plan = computeRevisePlan(state, ctx.scoreThreshold)
    if ((plan.skeletonFix || plan.pageTargets.length > 0) && state.reviseCount < ctx.maxAttempts) return "revise"
    return "gate"
  }

  const routeAfterGate = (state: GraphState): string => {
    // 自检仍有 blocker → 拒绝保存
    if (state.integrity.blockers.length > 0) return "reject"
    return ctx.judgeEnabled ? "judge" : "commit"
  }

  const routeAfterJudge = (state: GraphState): string => {
    const plan = computeRevisePlan(state, ctx.scoreThreshold)
    if ((plan.skeletonFix || plan.pageTargets.length > 0) && state.reviseCount < ctx.maxAttempts) return "revise"
    if (state.integrity.blockers.length > 0) return "reject"
    return "commit"
  }

  // LLM 调用节点的重试策略：瞬时网络抖动/超时在节点内自动重试，
  // 避免直接失败走到需要 resume 的程度（指数退避，最多 2 次尝试）。
  // 节点本身可能跑数分钟，重试次数过高会在故障时把尾延迟放大到不可接受。
  const llmRetry = { maxAttempts: 2, initialInterval: 500 } as const

  const graph = new StateGraph(ThemeStateAnnotation)
    .addNode("planner", makePlannerNode(ctx))
    .addNode("skeleton", makeSkeletonNode(ctx), { retryPolicy: llmRetry })
    .addNode("dispatch_pages", makeDispatchNode(ctx), {
      ends: ["page_home", "page_list", "page_detail"],
    })
    .addNode("page_home", makePageNode("home", ctx), { retryPolicy: llmRetry })
    .addNode("page_list", makePageNode("list", ctx), { retryPolicy: llmRetry })
    .addNode("page_detail", makePageNode("detail", ctx), { retryPolicy: llmRetry })
    .addNode("validator", makeValidatorNode(ctx))
    .addNode("audit", makeAuditNode(ctx))
    .addNode("gate", makeGateNode(ctx))
    .addNode("judge", makeJudgeNode(ctx))
    .addNode("revise", makeReviseNode(ctx), {
      ends: ["skeleton", "page_home", "page_list", "page_detail"],
    })
    .addNode("reject", makeRejectNode(ctx))
    .addNode("commit", makeCommitNode(ctx))

  graph
    .addConditionalEdges(START, routeFromStart, {
      planner: "planner",
      dispatch_pages: "dispatch_pages",
    })
    .addEdge("planner", "skeleton")
    .addEdge("skeleton", "dispatch_pages")
    .addEdge("page_home", "validator")
    .addEdge("page_list", "validator")
    .addEdge("page_detail", "validator")
    .addEdge("validator", "audit")
    .addConditionalEdges("audit", routeAfterAudit, {
      revise: "revise",
      gate: "gate",
    })
    .addConditionalEdges("gate", routeAfterGate, {
      judge: "judge",
      commit: "commit",
      reject: "reject",
    })
    .addConditionalEdges("judge", routeAfterJudge, {
      revise: "revise",
      commit: "commit",
      reject: "reject",
    })
    .addEdge("reject", END)
    .addEdge("commit", END)

  return graph.compile({
    checkpointer: options.checkpointer ?? new MemorySaver(),
  })
}

export type ThemeGraph = Awaited<ReturnType<typeof createThemeGraph>>