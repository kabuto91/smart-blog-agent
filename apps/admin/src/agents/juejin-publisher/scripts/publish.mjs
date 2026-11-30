#!/usr/bin/env node
// 自动把本地 Markdown 发布到掘金（juejin.cn）。
import { chromium } from "playwright"
import { promises as fs, existsSync, readdirSync } from "node:fs"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const AUTH_FILE = path.join(ROOT, ".auth", "juejin.json")
const TMP_DIR = path.join(ROOT, ".tmp")
const EDITOR_URL = "https://juejin.cn/editor/drafts/new?v=2"

// 若项目内存在 .browsers（沙箱/CI 本地安装的浏览器），优先使用；否则回退到系统默认安装目录
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const localBrowsers = path.join(ROOT, "..", "..", "..", "..", "..", ".browsers")
  if (existsSync(localBrowsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = localBrowsers
}

// 动态扫描 .browsers 目录定位 chromium 可执行文件（不硬编码版本号，跨平台）
function resolveLocalChrome() {
  const localBrowsers = path.join(ROOT, "..", "..", "..", "..", "..", ".browsers")
  if (!existsSync(localBrowsers)) return null
  let chromiumDir = ""
  try {
    chromiumDir = readdirSync(localBrowsers).find(
      (d) => d.startsWith("chromium-") && !d.includes("headless")
    ) ?? ""
  } catch {
    return null
  }
  if (!chromiumDir) return null
  const base = path.join(localBrowsers, chromiumDir)
  const exe = process.platform === "win32" ? "chrome.exe" : "chrome"
  const subs = ["chrome-win64", "chrome-win", "chrome-linux", "chrome-mac-arm64", "chrome-mac"]
  for (const sub of subs) {
    const p = path.join(base, sub, exe)
    if (existsSync(p)) return p
  }
  return null
}

const DEFAULT_TIMEOUT = 180000

// ---------- 工具 ----------

function parseArgs(argv) {
  const args = { tags: [], columnNames: [], headless: false, timeout: DEFAULT_TIMEOUT }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === "--file") args.file = next()
    else if (a === "--title") args.title = next()
    else if (a === "--tags") args.tags = (next() ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    else if (a === "--column-names") args.columnNames = (next() ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    else if (a === "--category") args.category = next()
    else if (a === "--cookie") args.cookie = next()
    else if (a === "--article-id") args.articleId = next()
    else if (a === "--cover-file") args.coverFile = next()
    else if (a === "--assets-stdin") args.assetsStdin = true
    else if (a === "--force-new") args.forceNew = true
    else if (a === "--headless") args.headless = true
    else if (a === "--dry-run") args.dryRun = true
    else if (a === "--timeout") args.timeout = Number(next()) || DEFAULT_TIMEOUT
  }
  return args
}

// 把掘金 Cookie 字符串（如 "sessionid=xxx; passport_csrf_token=yyy; ..."）解析成 Playwright cookie 数组
function parseCookies(cookieString) {
  return cookieString
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf("=")
      if (idx <= 0) return null
      return {
        name: pair.slice(0, idx).trim(),
        value: pair.slice(idx + 1).trim(),
        domain: ".juejin.cn",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
      }
    })
    .filter(Boolean)
}

// 解析可选 front matter：---\ntitle: ...\ntags: ...\ncategory: ...\n---
function parseFrontMatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { frontMatter: {}, body: content }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+)\s*:\s*(.+)$/)
    if (kv) meta[kv[1].trim()] = kv[2].trim()
  }
  return { frontMatter: meta, body: content.slice(m[0].length) }
}

function extractTitle(body, explicit) {
  if (explicit) return explicit
  const m = body.match(/^#\s+(.+?)\s*$/m)
  return m ? m[1].trim() : ""
}

function stripTitleLine(body) {
  // 移除正文开头的 # 标题行，避免掘金正文重复出现标题
  return body.replace(/^#\s+.+\s*$/m, "").replace(/^\s*\n+/, "").trim()
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
}

// 读取 stdin 全部内容（后台调用时封面/正文图片 base64 从这里传入）
async function readStdin() {
  if (process.stdin.isTTY) return ""
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

function toBufferImage(item, fallbackName = "image") {
  if (!item?.data) return null
  return {
    id: item.id,
    name: item.name || `${fallbackName}.jpg`,
    mimeType: item.mimeType || "image/jpeg",
    buffer: Buffer.from(item.data, "base64"),
  }
}

// 解析图片素材，统一还原成 Chromium 文件上传所需的 Buffer。
// 支持两种来源：
//   --cover-file <本地图片路径>：仅封面（命令行手动调用）
//   --assets-stdin：stdin 传 JSON {cover:{name,mimeType,data}, images:[{id,name,mimeType,data}]}
// 返回 { cover, images }
async function resolveAssets(args) {
  let cover = null
  if (args.coverFile) {
    const buffer = await fs.readFile(args.coverFile)
    const ext = path.extname(args.coverFile).slice(1).toLowerCase()
    cover = {
      name: path.basename(args.coverFile),
      mimeType: MIME_BY_EXT[ext] || "image/jpeg",
      buffer,
    }
  }

  const images = []
  if (args.assetsStdin) {
    const raw = (await readStdin()).trim()
    if (raw) {
      const parsed = JSON.parse(raw)
      // 兼容只传封面本身的旧格式 {name,mimeType,data}
      if (parsed?.data && !parsed.cover && !parsed.images) {
        cover = toBufferImage(parsed, "cover")
      } else {
        if (!cover) cover = toBufferImage(parsed?.cover, "cover")
        for (const item of parsed?.images || []) {
          const img = toBufferImage(item, "body")
          if (img?.id) images.push(img)
        }
      }
    }
  }
  return { cover, images }
}

/**
 * 把正文里的站内图片先上传到掘金图床，再把正文中的相对地址替换成掘金地址。
 * 掘金对粘贴进正文的图片只会走 juejin.cn/image/urlSave「转存」，实测对站内相对地址与
 * 第三方公网地址一律返回“网址不合法”，图片会变成空图；因此改为主动上传。
 * 返回 { content, uploaded, failed: [{id, reason}] }
 */
async function uploadBodyImages(page, images, content) {
  let rewritten = content
  let uploaded = 0
  const failed = []
  for (const image of images) {
    const before = await snapshotEditorImageSrcs(page)
    if (!(await setEditorImageFile(page, image))) {
      failed.push({ id: image.id, reason: "未找到正文图片上传控件" })
      continue
    }
    const url = await waitForNewEditorImage(page, before, 30000)
    if (!url) {
      failed.push({ id: image.id, reason: "上传后未在 30 秒内取得掘金图片地址" })
      continue
    }
    const pattern = `/api/uploads/${image.id}`
    if (!rewritten.includes(pattern)) {
      failed.push({ id: image.id, reason: "正文中未找到该图片地址" })
      continue
    }
    rewritten = rewritten.split(pattern).join(url)
    uploaded++
  }
  return { content: rewritten, uploaded, failed }
}

// 当前编辑器里已存在的掘金图床地址（用于识别新上传的那张）
async function snapshotEditorImageSrcs(page) {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll("img"))
        .map((el) => el.getAttribute("src") || "")
        .filter((s) => /xtjj-private\.juejin\.cn|tos-cn-/.test(s))
    )
    .catch(() => [])
}

// 轮询直到出现新的掘金图床地址（上传为异步过程）；同时兜底从编辑器源码文本里提取
async function waitForNewEditorImage(page, before, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const latest = await page
      .evaluate(() => {
        const srcs = Array.from(document.querySelectorAll("img"))
          .map((el) => el.getAttribute("src") || "")
          .filter((s) => /xtjj-private\.juejin\.cn|tos-cn-/.test(s))
        if (srcs.length) return { srcs, text: "" }
        const editor = document.querySelector(".CodeMirror")
        return { srcs: [], text: (editor?.textContent || "").slice(0, 20000) }
      })
      .catch(() => ({ srcs: [], text: "" }))
    const fresh = latest.srcs.find((s) => !before.includes(s))
    if (fresh) return fresh
    // 兜底：CodeMirror 未渲染 img 时，从文本里找掘金图床地址
    const m = (latest.text || "").match(/https:\/\/[a-z0-9-]+\.juejin\.cn\/tos-cn-i-[^\s")]+/)
    if (m && !before.includes(m[0])) return m[0]
    await delay(1000)
  }
  return ""
}

// 把图片字节喂给编辑器工具栏的图片上传控件（发布弹窗尚未打开，故跳过弹窗内的 file input）
async function setEditorImageFile(page, image) {
  for (const selector of ['input[type="file"][accept*="image"]', 'input[type="file"]']) {
    const loc = page.locator(selector)
    const count = await loc.count().catch(() => 0)
    for (let i = 0; i < count; i++) {
      const item = loc.nth(i)
      const inDialog = await item
        .evaluate((el) =>
          !!el.closest('[class*="dialog"], [class*="modal"], [class*="byte-modal"]')
        )
        .catch(() => true)
      if (inDialog) continue
      try {
        await item.setInputFiles({
          name: image.name,
          mimeType: image.mimeType,
          buffer: image.buffer,
        })
        return true
      } catch {
        // 换下一个候选
      }
    }
  }
  return false
}

// 在发布弹窗中定位「文章封面」的 file input。
// 按祖先节点的文案/类名打分，避免误选中编辑器工具栏里的正文图片上传 input。
// 返回按 DOM 顺序排列的候选数组（只含打分 > 0 的项），用于排查选择器变化。
async function findCoverInputCandidates(page) {
  return page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'))
    return inputs.map((el, index) => {
      let ctx = ""
      let node = el
      for (let depth = 0; depth < 4 && node; depth++) {
        ctx += " " + (node.textContent || "") + " " + String(node.className || "")
        node = node.parentElement
      }
      const inDialog = !!el.closest('[class*="dialog"], [class*="modal"], [class*="byte-modal"]')
      let score = 0
      if (/上传封面|文章封面/.test(ctx)) score += 4
      else if (/封面/.test(ctx)) score += 2
      if (/cover/i.test(String(el.className || "") + ctx)) score += 1
      if (inDialog) score += 1
      return { index, score }
    })
  })
}

// 上传封面：把封面字节以 Buffer 形式喂给掘金的 file input（无需临时文件 / 公网 URL）
// 返回 { uploaded: boolean|null, reason?: string }
async function uploadCover(page, cover) {
  const scored = await findCoverInputCandidates(page)
  const hit = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score)[0]
  const fallback = scored.length === 1 ? scored[0] : null
  const target = hit || fallback
  if (!target) {
    return {
      uploaded: null,
      reason: `未能定位「文章封面」上传控件（页面共 ${scored.length} 个 file input）`,
    }
  }
  try {
    await page
      .locator('input[type="file"]')
      .nth(target.index)
      .setInputFiles({ name: cover.name, mimeType: cover.mimeType, buffer: cover.buffer })
  } catch (error) {
    return {
      uploaded: false,
      reason: `封面注入失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  // 上传为异步过程，轮询封面区域是否出现掘金 CDN 图片预览
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    const src = await readCoverPreviewSrc(page)
    if (src) return { uploaded: true, previewUrl: src }
    await delay(1000)
  }
  // 注入动作成功但未观测到预览：标记为未知（不阻断发布）
  return { uploaded: null, reason: "已注入封面文件，但未在 25 秒内观测到封面预览图" }
}

// 读取封面区域内的预览图地址（用于确认掘金已接管并上传完成）
async function readCoverPreviewSrc(page) {
  return page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'))
    for (const el of inputs) {
      let node = el
      for (let depth = 0; depth < 4 && node; depth++) {
        if (/上传封面|文章封面|封面/.test(node.textContent || "")) {
          const img = node.querySelector("img[src]")
          const src = img?.getAttribute("src") || ""
          if (/^https?:\/\//.test(src)) return src
        }
        node = node.parentElement
      }
    }
    return ""
  })
}

// 图片上传结果的文案（封面 + 正文图片），供各结果消息拼接
function imageSummary(cover, coverResult, body) {
  const parts = []
  if (cover) {
    parts.push(
      coverResult?.uploaded === true ? "封面已上传" : `封面未确认：${coverResult?.reason || "未知"}`
    )
  }
  if (body.uploaded > 0 || body.failed.length > 0) {
    parts.push(
      body.failed.length
        ? `正文图片已上传 ${body.uploaded} 张，${body.failed.length} 张失败（${body.failed
            .map((f) => `${f.id}：${f.reason}`)
            .join("；")}）`
        : `正文图片 ${body.uploaded} 张已全部上传`
    )
  }
  return parts
}

async function saveFailureScreenshot(page, label) {
  try {
    await fs.mkdir(TMP_DIR, { recursive: true })
    const file = path.join(TMP_DIR, `failure-${Date.now()}-${label}.png`)
    await page.screenshot({ path: file, fullPage: true })
    return file
  } catch {
    return null
  }
}

// 命中任意一个可见选择器，返回 Locator；找不到返回 null
async function firstVisible(page, selectors, timeout = 10000) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first()
    try {
      await loc.waitFor({ state: "visible", timeout })
      return loc
    } catch {
      // 继续尝试下一个
    }
  }
  return null
}

// 把文本复制到剪贴板并 Ctrl+V 粘贴到当前聚焦元素
async function pasteText(page, context, text) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "https://juejin.cn",
  })
  await page.evaluate((t) => navigator.clipboard.writeText(t), text)
  await page.keyboard.press("Control+V")
}

// 用浏览器探测 post id 对应文章是否存在，并在存在时点击「编辑」入口获取 draft_id。
// 掘金本人文章页的编辑入口是 <span class="author-info-edit-btn">编辑</span>（非 <a> 链接），
// 点击后会**新开标签页**打开 /editor/drafts/<draft_id>。
// 返回 { exists: boolean, draftId: string }。
async function probePostInBrowser(page, articleId) {
  await page.goto(`https://juejin.cn/post/${articleId}`, { waitUntil: "domcontentloaded", timeout: 60000 })
  // 等待文章内容渲染，或出现“找不到页面”
  await page
    .waitForFunction(() => {
      const text = document.title + " " + (document.body?.innerText || "").slice(0, 2000)
      return (
        !!document.querySelector("#article-root, .article-content, .markdown-body, article h1") ||
        /找不到页面|文章不存在|内容为空/.test(text)
      )
    }, { timeout: 30000 })
    .catch(() => {})
  await delay(3000)

  const state = await page.evaluate(() => {
    const hasArticle = !!document.querySelector("#article-root, .article-content, .markdown-body, article h1")
    const text = document.title + " " + (document.body?.innerText || "").slice(0, 2000)
    const notFound = /找不到页面|文章不存在|内容为空|页面不存在/.test(text)
    const editSel = document.querySelector("span.author-info-edit-btn") ? "span.author-info-edit-btn" : ""
    return { exists: hasArticle && !notFound, editSel }
  })
  if (!state.exists) return { exists: false, draftId: "" }
  if (!state.editSel) return { exists: true, draftId: "" }

  // 点击「编辑」会新开标签页打开 /editor/drafts/<draft_id>，监听 context 的新页面
  const context = page.context()
  const popupPromise = new Promise((resolve) => {
    const handler = (p) => {
      context.off("page", handler)
      resolve(p)
    }
    context.on("page", handler)
  })
  try {
    await page.click(state.editSel, { timeout: 10000 })
  } catch {
    return { exists: true, draftId: "" }
  }
  const popup = await Promise.race([
    popupPromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 15000)),
  ])
  if (popup) {
    try {
      await popup.waitForURL(/\/editor\/drafts\/\d+/, { timeout: 15000 })
      const m = popup.url().match(/\/editor\/drafts\/(\d+)/)
      if (m) {
        await popup.close().catch(() => {})
        return { exists: true, draftId: m[1] }
      }
    } catch {
      // 等待编辑器跳转超时
    }
    await popup.close().catch(() => {})
  }
  return { exists: true, draftId: "" }
}

// 从结果 URL 提取掘金 post id
function extractPostId(url) {
  const m = url.match(/\/(?:post|spost)\/(\d+)/)
  return m ? m[1] : ""
}

// ---------- 主流程 ----------

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (!args.file) {
    console.log(JSON.stringify({ ok: false, message: "缺少必填参数 --file" }))
    process.exitCode = 1
    return
  }

  // 1. 读取并解析 markdown
  let md
  try {
    md = await fs.readFile(args.file, "utf8")
  } catch (error) {
    console.log(JSON.stringify({ ok: false, message: `无法读取文件 ${args.file}：${error instanceof Error ? error.message : error}` }))
    process.exitCode = 1
    return
  }
  const { frontMatter, body: mdBody } = parseFrontMatter(md)
  const title = extractTitle(mdBody, args.title || frontMatter.title) || args.title || ""
  const tags = args.tags.length ? args.tags : (frontMatter.tags ? frontMatter.tags.split(",").map((s) => s.trim()).filter(Boolean) : [])
  const category = args.category || frontMatter.category || ""
  const content = stripTitleLine(mdBody)

  if (!title) {
    console.log(JSON.stringify({ ok: false, message: "无法确定标题：请提供 --title 或让文件首行为 # 标题" }))
    process.exitCode = 1
    return
  }
  if (!content) {
    console.log(JSON.stringify({ ok: false, message: "文章正文为空" }))
    process.exitCode = 1
    return
  }

  // 2. 校验登录态：优先用 --cookie 传入的 Cookie 字符串；否则回退到 login 保存的 storage state
  const cookieString = args.cookie || process.env.JUEJIN_COOKIE || ""
  const hasAuthFile = await fs.access(AUTH_FILE).then(() => true).catch(() => false)
  if (!cookieString && !hasAuthFile) {
    console.log(JSON.stringify({ ok: false, message: "未找到登录态，请在后台「个人管理」配置掘金 Cookie，或先运行 node scripts/login.mjs" }))
    process.exitCode = 1
    return
  }

  // 2.2 解析图片素材（可选）：封面 + 正文内联图片，站内图片由后台以 base64 经 stdin 传入，
  // 命令行可用 --cover-file 单独指定封面
  const assets = await resolveAssets(args).catch((error) => {
    console.log(`图片素材解析失败，跳过图片上传：${error instanceof Error ? error.message : String(error)}`)
    return { cover: null, images: [] }
  })
  const cover = assets.cover
  let coverResult = cover ? null : { uploaded: null, reason: "本次未提供封面" }
  let bodyImagesResult = { uploaded: 0, failed: [] }

  // 2.5 发布模式在浏览器启动后决定（见下方，依赖登录态页面渲染探测）

  const browser = await chromium.launch({ headless: args.headless, executablePath: resolveLocalChrome() ?? undefined })
  const contextOptions = { viewport: { width: 1366, height: 900 } }
  if (cookieString) {
    // 用 Cookie 字符串构造登录态：覆盖原 storageState，避免旧文件干扰
    const cookies = parseCookies(cookieString)
    if (cookies.length === 0) {
      await browser.close()
      console.log(JSON.stringify({ ok: false, message: "Cookie 字符串为空或格式不正确，请检查后台配置" }))
      process.exitCode = 1
      return
    }
    contextOptions.storageState = { cookies, origins: [] }
  } else {
    contextOptions.storageState = AUTH_FILE
  }
  const context = await browser.newContext(contextOptions)
  const page = await context.newPage()

  // 决定发布模式：提供了 --article-id 且未强制新增时，先探测掘金上该文章是否存在
  // 存在 → 更新流程（打开草稿编辑器修改）；不存在 → 回退新增流程
  // 说明：掘金 content_api/v1/article/detail 接口对任何文章（含本人）都返回 err_no:404，
  // 因此统一用浏览器探测存在性并点击「编辑」入口获取 draft_id。
  let targetUrl = EDITOR_URL
  let isUpdate = false
  if (args.articleId && !args.forceNew) {
    const probe = await probePostInBrowser(page, args.articleId)
    if (probe.exists) {
      if (!probe.draftId) {
        await browser.close()
        console.log(JSON.stringify({ ok: false, message: `已绑定的掘金文章（post ${args.articleId}）仍存在，但未能定位其草稿编辑入口，已中止发布，避免重复新增；请到掘金手动编辑该文章，或使用 --force-new 强制新增` }))
        process.exitCode = 1
        return
      }
      isUpdate = true
      targetUrl = `https://juejin.cn/editor/drafts/${probe.draftId}`
      console.log(`检测到已绑定掘金文章（post ${args.articleId}），走更新流程`)
    } else {
      console.log(`已绑定的掘金文章（post ${args.articleId}）在掘金不存在，自动走新增发布`)
    }
  }

  try {
    // 3. 打开编辑器（新增：/editor/drafts/new；更新：/editor/drafts/<draft_id>）
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 })

    // 4. 填写标题
    const titleInput = await firstVisible(page, [
      'input[placeholder="输入文章标题..."]',
      'textarea[placeholder="输入文章标题..."]',
    ], 30000)
    if (!titleInput) {
      const shot = await saveFailureScreenshot(page, "title-not-found")
      console.log(JSON.stringify({ ok: false, message: `未能定位标题输入框（可能未登录或页面结构变化）${shot ? `，截图：${shot}` : ""}` }))
      process.exitCode = 1
      return
    }
    await titleInput.fill(title)

    // 5. 粘贴正文（CodeMirror 编辑器，必须用剪贴板粘贴）
    // 注意：直接点击 .CodeMirror-code 会被父级 .CodeMirror-scroll 拦截（pointer-events），
    // 因此点击可交互的滚动容器 .CodeMirror-scroll（force 强制点击，聚焦编辑器）
    const editor = await firstVisible(page, [
      ".CodeMirror-scroll",
      ".CodeMirror-code",
      ".CodeMirror",
    ], 30000)
    if (!editor) {
      const shot = await saveFailureScreenshot(page, "editor-not-found")
      console.log(JSON.stringify({ ok: false, message: `未能定位正文编辑器${shot ? `，截图：${shot}` : ""}` }))
      process.exitCode = 1
      return
    }
    try {
      await editor.click({ force: true })
    } catch (e) {
      // 某些情况下 force 点击仍失败，尝试点击编辑区域中心
      await editor.click({ position: { x: 60, y: 60 } }).catch(() => {})
    }
    if (isUpdate) {
      // 更新流程：编辑器预填旧正文，先全选删除再粘贴新内容
      await page.keyboard.press("Control+A")
      await page.keyboard.press("Delete")
    }

    // 5.1 正文图片：先逐张上传到掘金图床，拿到掘金地址后替换正文里的站内相对地址。
    // 掘金对粘贴进正文的图片只会走 urlSave「转存」，实测站内相对地址与第三方公网地址
    // 一律被判定“网址不合法”，图片会变成空图；所以必须主动上传。
    let finalContent = content
    if (assets.images.length > 0) {
      const bodyResult = await uploadBodyImages(page, assets.images, content)
      bodyImagesResult = { uploaded: bodyResult.uploaded, failed: bodyResult.failed }
      finalContent = bodyResult.content
      console.log(
        `正文图片：已上传 ${bodyResult.uploaded}/${assets.images.length} 张${
          bodyResult.failed.length ? `，失败 ${bodyResult.failed.map((f) => f.id).join("、")}` : ""
        }`
      )
      // 清空上传过程中插入编辑器正文的图片内容，再粘贴替换后的正文
      await editor.click({ force: true }).catch(() => {})
      await page.keyboard.press("Control+A")
      await page.keyboard.press("Delete")
    }
    await pasteText(page, context, finalContent)
    // 等待掘金解析 markdown 并上传图片（图片较多时耗时较长）
    await delay(12000)

    // 6. 点击「发布/更新」，打开发布设置弹窗
    // 掘金编辑页顶栏按钮：新增流程为「发布」，更新流程为「更新」（草稿箱右侧），点击后弹出发布设置弹窗
    const publishBtn = await firstVisible(page, [
      'button:has-text("发布")',
      '.panel button:has-text("发布")',
      '[class*="editor"] button:has-text("发布")',
      'button:has-text("更新")',
      'text=发布文章',
    ], 30000)
    if (!publishBtn) {
      const shot = await saveFailureScreenshot(page, "publish-btn-not-found")
      console.log(JSON.stringify({ ok: false, message: `未能定位发布按钮${shot ? `，截图：${shot}` : ""}` }))
      process.exitCode = 1
      return
    }
    await publishBtn.click()
    // 等待发布弹窗渲染（新增流程「确定并发布」/ 更新流程「确定并更新」）
    const confirmBtnWait = await firstVisible(page, [
      'button:has-text("确定并发布")',
      '[class*="dialog"] button:has-text("确定并发布")',
      'button:has-text("确定并更新")',
      '[class*="dialog"] button:has-text("确定并更新")',
    ], 15000)

    // 6.5 上传封面（可选，best-effort）：把封面字节直接喂给发布弹窗的「上传封面」file input，
    // 由掘金自己完成上传，失败不阻断发布（仅记录，结果里以 coverUploaded 体现）。
    if (cover && confirmBtnWait) {
      coverResult = await uploadCover(page, cover).catch((error) => ({
        uploaded: false,
        reason: `封面上传异常：${error instanceof Error ? error.message : String(error)}`,
      }))
      if (coverResult.uploaded === true) {
        console.log(`封面：已上传（${coverResult.previewUrl}）`)
      } else {
        console.log(`封面：${coverResult.reason || "上传结果未知"}`)
      }
    }

    // 7. 选择分类
    // 先等分类面板渲染完成再做匹配，避免面板渲染慢导致指定分类匹配不到而误选第一个分类。
    // 更新流程掘金会默认选中原分类（div.item.active）：若未指定分类则保留默认，不额外点击。
    let selectedCategory = ""
    if (confirmBtnWait) {
      const catList = await firstVisible(page, [
        ".form-item-content.category-list",
        '[class*="category-list"]',
      ], 15000)
      if (catList) {
        if (category) {
          const catEl = await firstVisible(page, [
            `.form-item-content.category-list div.item:text-is("${category}")`,
            `[class*="category-list"] div.item:text-is("${category}")`,
            `[class*="category-list"] div:has-text("${category}")`,
          ], 15000)
          if (catEl) {
            await catEl.click()
            selectedCategory = category
            console.log(`分类：请求「${category}」，已选中`)
          } else {
            console.log(`分类：掘金分类面板中没有「${category}」，将回退处理`)
          }
        }
        if (!selectedCategory) {
          const active = await page.$(
            '.form-item-content.category-list div.item.active, [class*="category-list"] div.item.active'
          )
          if (active) {
            // 更新流程默认带原分类，保留
            selectedCategory = "（保留掘金默认分类）"
          } else {
            const firstCat = await firstVisible(page, [
              ".form-item-content.category-list div.item",
              '[class*="category-list"] div.item',
              '[class*="category-list"] div',
            ], 8000)
            if (firstCat) {
              await firstCat.click()
              const txt = (await firstCat.innerText().catch(() => "")) || ""
              selectedCategory = `（自动选择第一个分类：${txt}）`
              console.log(`分类：已自动选择第一个分类「${txt}」`)
            }
          }
        }
      }
    }

    // 8. 添加标签（至少 1 个；掘金要求发布时至少选一个标签，且单个文章最多 3 个）
    // 掘金的标签输入框是 byte-select 多选：选中标签后占位符「请搜索添加标签」会消失、
    // 变成 .byte-select__tag 胶囊，但搜索用的 input.byte-select__input 始终存在。
    // 因此每一轮都要重新定位容器与搜索框，并用 Ctrl+A 覆盖上一轮残留的搜索词。
    // 传入的标签若在掘金不存在则跳过；全部不可用时兜底添加默认标签「前端」，避免发布被拦截。
    const selectedTags = []
    const MAX_JUEJIN_TAGS = 3
    const allTags = Array.from(new Set(tags.length ? tags : ["前端"])).slice(0, MAX_JUEJIN_TAGS)
    if (tags.length > MAX_JUEJIN_TAGS) {
      console.log(`标签：传入 ${tags.length} 个，掘金最多支持 ${MAX_JUEJIN_TAGS} 个，仅尝试前 ${MAX_JUEJIN_TAGS} 个`)
    }
    for (const tag of allTags) {
      // 更新流程可能已带原标签，重复点击 option 反而会取消选中，先跳过
      const alreadySelected = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".tag-input.select .byte-select__tag"))
          .map((el) => (el.textContent || "").trim())
      )
      if (alreadySelected.includes(tag)) {
        selectedTags.push(tag)
        console.log(`标签：「${tag}」已选中，跳过`)
        continue
      }

      const tagSelect = await firstVisible(page, [
        ".tag-input.select .byte-select",
        '.byte-select__placeholder:has-text("请搜索添加标签")',
        'div[class*="byte-select__placeholder"]:has-text("请搜索添加标签")',
        '[class*="byte-select"]:has-text("请搜索添加标签")',
      ], 10000)
      if (!tagSelect) {
        console.log("标签：未能定位标签输入框，停止添加剩余标签")
        break
      }
      await tagSelect.click()
      const searchInput = await firstVisible(page, [
        ".tag-input.select input.byte-select__input",
        "input.byte-select__input",
      ], 5000)
      if (!searchInput) {
        console.log("标签：未能定位搜索输入框，停止添加剩余标签")
        break
      }
      // 注意：不能用 fill("") 清空搜索框——掘金这个 byte-select 会把「输入空字符串」
      // 当成修改已选标签，导致之前选好的标签被替换。改用聚焦 + Ctrl+A 选中残留文本，
      // 再直接 insertText 覆盖，全程不会触发「空值」事件。
      await searchInput.focus()
      await page.keyboard.press("Control+A")
      await page.keyboard.insertText(tag)
      await delay(1200)
      const option = await firstVisible(page, [
        `li.byte-select-option:text-is("${tag}")`,
        `li[class*="byte-select-option"]:text-is("${tag}")`,
        `.byte-select-dropdown li:has-text("${tag}")`,
        `[class*="byte-select-option"]:has-text("${tag}")`,
      ], 6000)
      if (option) {
        await option.click()
        selectedTags.push(tag)
        console.log(`标签：已添加「${tag}」（${selectedTags.length}/${allTags.length}）`)
      } else {
        console.log(`标签：掘金标签列表中不存在「${tag}」，跳过`)
      }
      // 找不到则跳过（不按回车，避免误选）；关闭下拉，避免影响下一个标签的搜索
      await page.keyboard.press("Escape")
      await delay(500)
    }
    if (selectedTags.length === 0) {
      // 极端兜底：尝试直接输入回车创建标签（掘金允许自定义标签）
      const tagSelect = await firstVisible(page, [
        ".tag-input.select .byte-select",
        '.byte-select__placeholder:has-text("请搜索添加标签")',
        'div[class*="byte-select__placeholder"]:has-text("请搜索添加标签")',
      ], 5000)
      if (tagSelect) {
        await tagSelect.click()
        await page.keyboard.insertText("前端")
        await delay(1000)
        await page.keyboard.press("Enter")
        selectedTags.push("前端")
      }
    }
    console.log(`标签：最终选中 ${selectedTags.length} 个：${selectedTags.join("、") || "无"}`)

    // 关键：掘金是在标签输入框「失焦」后才把 tag_ids 写回草稿（article_draft/update，且有防抖）。
    // 若选完标签直接点「确定并发布」，发布接口读到的还是旧草稿，只有第一个标签会被保留。
    // 因此这里主动 blur，并等待草稿保存接口返回后再继续。
    if (selectedTags.length > 0) {
      const draftSaved = page.waitForResponse(
        (res) => {
          if (!/\/content_api\/v1\/article_draft\/update/.test(res.url())) return false
          try {
            return (res.request().postData() || "").includes("tag_ids")
          } catch {
            return false
          }
        },
        { timeout: 10000 }
      ).catch(() => null)
      await page.evaluate(() => {
        const el = document.activeElement
        if (el && typeof el.blur === "function") el.blur()
      })
      const saved = await draftSaved
      console.log(saved ? "标签：已等待掘金草稿保存标签" : "标签：未捕获到草稿保存请求，继续发布")
      await delay(500)
    }

    // 9. 选择专栏（可选，best-effort）：掘金发布弹窗的「收录至专栏」字段为 byte-select 搜索下拉，
    //    占位符真实内容为「请搜索添加专栏，同一篇文章最多添加三个专栏」（实测确认）。
    //    选中失败不阻断发布，仅记录。
    let selectedColumns = []
    if (args.columnNames.length) {
      for (const colName of args.columnNames) {
        const colSelect = await firstVisible(page, [
          '.byte-select__placeholder:has-text("请搜索添加专栏")',
          'div[class*="byte-select"]:has-text("请搜索添加专栏")',
          'text=请搜索添加专栏',
        ], 8000)
        if (!colSelect) {
          console.log(`专栏：未能定位「添加专栏」下拉，跳过「${colName}」`)
          continue
        }
        await colSelect.click()
        await page.keyboard.insertText(colName)
        await delay(1200)
        const colOpt = await firstVisible(page, [
          `.byte-select-dropdown div.byte-select-option:has-text("${colName}")`,
          `div.byte-select-option:has-text("${colName}")`,
          `li.byte-select-option:has-text("${colName}")`,
          `[class*="byte-select-option"]:has-text("${colName}")`,
        ], 6000)
        if (colOpt) {
          await colOpt.click()
          selectedColumns.push(colName)
          console.log(`专栏：已选择「${colName}」`)
        } else {
          console.log(`专栏：搜索「${colName}」未找到匹配项，跳过`)
        }
        await delay(500)
      }
    }

    // 10. 点击「确定并发布」
    if (!confirmBtnWait) {
      const shot = await saveFailureScreenshot(page, "confirm-not-found")
      console.log(JSON.stringify({ ok: false, message: `未能定位「确定并发布」按钮${shot ? `，截图：${shot}` : ""}` }))
      process.exitCode = 1
      return
    }
    const confirmBtn = confirmBtnWait

    if (args.dryRun) {
      // 试跑模式：不真正发布，停在发布弹窗供人工确认
      const shot = await saveFailureScreenshot(page, "dry-run-ready")
      console.log(JSON.stringify({
        ok: true,
        title,
        dryRun: true,
        mode: isUpdate ? "update" : "new",
        category: selectedCategory || (category || "未选择"),
        tags: selectedTags,
        columns: selectedColumns,
        coverUploaded: coverResult?.uploaded ?? null,
        bodyImagesUploaded: bodyImagesResult.uploaded,
        bodyImagesFailed: bodyImagesResult.failed,
        message: `试跑成功（${isUpdate ? "更新流程" : "新增流程"}）：标题/正文/分类/标签均已填充，发布弹窗已就绪，未执行最终发布${selectedColumns.length ? `，选中专栏：${selectedColumns.join("、")}` : ""}${imageSummary(cover, coverResult, bodyImagesResult).map((s) => `，${s}`).join("")}${shot ? `，截图：${shot}` : ""}`,
      }))
      return
    }
    await confirmBtn.click()

    // 监听掘金发布接口返回的 article_id（最可靠的 post id 来源）。
    // 掘金发布成功后不一定会跳转到 /post/<id>（可能停留编辑器并弹成功提示），
    // 但前端必定会调用 content_api/v1/article/publish，其响应 data.article_id 即新文章 id。
    let apiArticleId = ""
    page.on("response", (res) => {
      try {
        if (/\/content_api\/v1\/article\/[^/]*publish/.test(res.url())) {
          res
            .json()
            .then((json) => {
              const id =
                json?.data?.article_id ??
                json?.data?.id ??
                json?.data?.article?.article_id ??
                ""
              if (id) apiArticleId = String(id)
            })
            .catch(() => {})
        }
      } catch {
        // 忽略解析异常
      }
    })

    // 10. 等待跳转，确认发布结果
    // 掘金发布成功后可能跳转到：/post/<id>（详情）、/spost/<id>（审核中）、/published（已发布列表），也可能停留编辑器页
    let finalUrl = page.url()
    try {
      await page.waitForURL(/\/spost\/\d+|\/post\/\d+|\/published/, { timeout: 60000 })
      finalUrl = page.url()
    } catch {
      finalUrl = page.url()
    }
    // 接口响应可能晚于 URL 判断，再等一小段
    if (!apiArticleId) await delay(3000)

    const urlPostId = extractPostId(finalUrl)
    const postId = apiArticleId || urlPostId

    if (postId) {
      const auditing = /\/spost\/\d+/.test(finalUrl)
      const url = /\/post\/\d+|\/spost\/\d+/.test(finalUrl)
        ? finalUrl
        : `https://juejin.cn/post/${postId}`
      console.log(JSON.stringify({
        ok: true,
        title,
        url,
        postId,
        status: auditing ? "auditing" : "published",
        category: selectedCategory || (category || ""),
        tags: selectedTags,
        columns: selectedColumns,
        coverUploaded: coverResult?.uploaded ?? null,
        bodyImagesUploaded: bodyImagesResult.uploaded,
        bodyImagesFailed: bodyImagesResult.failed,
        message: `${isUpdate ? "更新成功" : "发布成功"}${auditing ? "（审核中）" : ""}：${url}${selectedColumns.length ? `\n已加入专栏：${selectedColumns.join("、")}` : ""}${imageSummary(cover, coverResult, bodyImagesResult).map((s) => `\n${s}`).join("")}`,
      }))
    } else if (/\/published/.test(finalUrl)) {
      // 跳转到已发布列表页：从页面中提取刚发布文章的文章链接
      let postUrl = ""
      let pid = ""
      try {
        postUrl = await page.evaluate((t) => {
          const links = Array.from(document.querySelectorAll("a[href*='/post/']"))
          // 优先找标题匹配的文章链接；找不到则取列表第一个
          const hit = links.find((a) => (a.innerText || "").includes(t))
          const target = hit || links[0]
          return target ? target.getAttribute("href") || "" : ""
        }, title).catch(() => "")
        if (postUrl && !postUrl.startsWith("http")) postUrl = "https://juejin.cn" + postUrl
        pid = extractPostId(postUrl)
      } catch {
        postUrl = ""
      }
      console.log(JSON.stringify({
        ok: true,
        title,
        url: postUrl || finalUrl,
        postId: pid,
        status: "published",
        tags: selectedTags,
        columns: selectedColumns,
        coverUploaded: coverResult?.uploaded ?? null,
        bodyImagesUploaded: bodyImagesResult.uploaded,
        bodyImagesFailed: bodyImagesResult.failed,
        message: `${isUpdate ? "更新成功" : "发布成功"}${pid ? `：${postUrl}` : "（已跳转到发布列表页，但未能提取文章链接）"}${selectedColumns.length ? `\n已加入专栏：${selectedColumns.join("、")}` : ""}${imageSummary(cover, coverResult, bodyImagesResult).map((s) => `\n${s}`).join("")}`,
      }))
    } else {
      const shot = await saveFailureScreenshot(page, "no-redirect")
      console.log(JSON.stringify({ ok: false, title, url: finalUrl, message: `未能确认发布结果（未捕获到发布接口返回的文章 id，且未跳转到文章页）${shot ? `，截图：${shot}` : ""}，当前页面：${finalUrl}` }))
      process.exitCode = 1
    }
  } catch (error) {
    const shot = await saveFailureScreenshot(page, "error")
    console.log(JSON.stringify({ ok: false, message: `发布过程出错：${error instanceof Error ? error.message : String(error)}${shot ? `，截图：${shot}` : ""}` }))
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}

main()
