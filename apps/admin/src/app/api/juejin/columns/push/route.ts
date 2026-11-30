import { spawn } from "node:child_process"
import path from "node:path"
import { bindCollectionJuejinColumn, getCollectionById } from "@smart-blog/core/lib/collections"
import { getUpload, MAX_UPLOAD_SIZE } from "@smart-blog/core/lib/uploads"
import { fetchOwnColumns } from "@/lib/juejin-columns"
import { getJuejinToken } from "@smart-blog/core/lib/site-config"

export const runtime = "nodejs"

const SKILL_DIR = path.join(process.cwd(), "src", "agents", "juejin-publisher")
const CREATE_SCRIPT = path.join(SKILL_DIR, "scripts", "create-column.mjs")
const PUSH_TIMEOUT = 2 * 60 * 1000
const COVER_FETCH_TIMEOUT = 15 * 1000

interface ScriptResult {
  ok?: boolean
  columnId?: string
  title?: string
  mode?: "create" | "update"
  coverUploaded?: boolean | null
  message?: string
}

interface ImagePayload {
  name: string
  mimeType: string
  data: string
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
}

function runScript(
  args: string[],
  stdinPayload?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const stdio: ["pipe" | "ignore", "pipe", "pipe"] = stdinPayload
      ? ["pipe", "pipe", "pipe"]
      : ["ignore", "pipe", "pipe"]
    const child = spawn("node", [CREATE_SCRIPT, "--headless", ...args], {
      cwd: SKILL_DIR,
      env: { ...process.env },
      stdio,
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error("推送掘金专栏超时（2 分钟）"))
    }, PUSH_TIMEOUT)
    const out = child.stdout
    const err = child.stderr
    if (out) out.on("data", (d) => (stdout += d))
    if (err) err.on("data", (d) => (stderr += d))
    if (stdinPayload) {
      const stdin = child.stdin
      if (stdin) {
        stdin.on("error", () => {})
        stdin.write(stdinPayload)
        stdin.end()
      }
    }
    child.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(stderr.trim() || stdout.trim() || `脚本退出码 ${code}`))
    })
  })
}

/** 从脚本输出中提取最后一行 JSON 结果。 */
function parseResult(stdout: string): ScriptResult | null {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i])
      if (parsed && typeof parsed === "object" && "ok" in parsed) return parsed as ScriptResult
    } catch {
      // 不是 JSON 行，继续向上找
    }
  }
  return null
}

/** 把本地合集封面解析成可上传给掘金的 base64；失败返回 null，不阻断推送。 */
async function resolveCover(imageUrl: string | null): Promise<ImagePayload | null> {
  if (!imageUrl) return null
  try {
    const uploadMatch = imageUrl.match(/\/api\/uploads\/([^/?#]+)/)
    if (uploadMatch) {
      const upload = await getUpload(decodeURIComponent(uploadMatch[1]))
      if (!upload?.data) return null
      return {
        name: upload.filename || `cover.${EXT_BY_MIME[upload.mimeType] ?? "jpg"}`,
        mimeType: upload.mimeType || "image/jpeg",
        data: upload.data,
      }
    }
    if (/^https?:\/\//i.test(imageUrl)) {
      const res = await fetch(imageUrl, { signal: AbortSignal.timeout(COVER_FETCH_TIMEOUT) })
      if (!res.ok) return null
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()
      const mimeType = contentType.startsWith("image/") ? contentType : "image/jpeg"
      const buffer = Buffer.from(await res.arrayBuffer())
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_UPLOAD_SIZE) return null
      return { name: `cover.${EXT_BY_MIME[mimeType] ?? "jpg"}`, mimeType, data: buffer.toString("base64") }
    }
  } catch {
    // 封面获取失败不影响专栏推送
  }
  return null
}

/**
 * 把本地合集推送到掘金专栏：
 *  - 已绑定专栏 → 更新标题/简介/封面；
 *  - 未绑定但掘金存在同名专栏 → 绑定并更新，避免重复创建；
 *  - 都不存在 → 新建专栏并回写绑定。
 * 本地数据为推送来源，推送失败不改动本地合集。
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { collectionId?: string }
    if (!body.collectionId) {
      return Response.json({ error: "缺少 collectionId" }, { status: 400 })
    }
    const collection = await getCollectionById(body.collectionId)
    if (!collection) {
      return Response.json({ error: "合集不存在" }, { status: 404 })
    }

    const cookie = await getJuejinToken()
    if (!cookie) {
      return Response.json(
        { error: "未配置掘金 Cookie，请先在「个人管理」中配置掘金登录 Cookie" },
        { status: 400 }
      )
    }

    const ownColumns = await fetchOwnColumns(cookie)
    let mode: "create" | "update" = "create"
    let columnId: string | null = null

    if (collection.juejinColumnId) {
      const bound = ownColumns.find((c) => c.columnId === collection.juejinColumnId)
      if (!bound) {
        return Response.json(
          { error: "已绑定的掘金专栏不存在或无权访问，请先解绑后重试" },
          { status: 409 }
        )
      }
      mode = "update"
      columnId = bound.columnId
    } else {
      const sameName = ownColumns.find((c) => c.title === collection.name)
      if (sameName) {
        mode = "update"
        columnId = sameName.columnId
      }
    }

    const scriptArgs = [
      "--mode", mode,
      "--name", collection.name,
      "--cookie", cookie,
    ]
    if (collection.description?.trim()) scriptArgs.push("--summary", collection.description.trim())
    if (mode === "update" && columnId) scriptArgs.push("--column-id", columnId)

    const cover = await resolveCover(collection.coverImage)
    const stdinPayload = cover ? JSON.stringify({ cover }) : undefined
    if (cover) scriptArgs.push("--assets-stdin")

    let result: ScriptResult | null
    try {
      const { stdout } = await runScript(scriptArgs, stdinPayload)
      result = parseResult(stdout)
    } catch (error) {
      const msg = error instanceof Error ? error.message : "未知错误"
      return Response.json({ error: msg }, { status: 500 })
    }

    if (!result?.ok || !result.columnId) {
      return Response.json({ error: result?.message || "推送掘金专栏失败" }, { status: 400 })
    }

    await bindCollectionJuejinColumn(collection.id, result.columnId)

    return Response.json({
      success: true,
      mode: result.mode ?? mode,
      columnId: result.columnId,
      title: result.title ?? collection.name,
      coverUploaded: result.coverUploaded ?? null,
      message: result.message || `已${mode === "update" ? "更新" : "创建"}掘金专栏「${collection.name}」`,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误"
    return Response.json({ error: msg }, { status: 500 })
  }
}
