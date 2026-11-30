#!/usr/bin/env node
// 浏览器自动化：在掘金「专栏管理」页新建或更新专栏。
// 说明：新建专栏的 create POST 无法稳定捕获（抓包时点击「确定」不触发可识别的 create 接口），
// 因此本脚本采用「提交后刷新本人专栏列表，按标题反查 column_id」的方式确认结果。
// 入参：--name 专栏名称，--summary 专栏简介，--mode create|update，--column-id 更新时的专栏 id，
//       --assets-stdin 时从 stdin 读 { cover:{name,mimeType,data} } 上传封面，--cookie 掘金 Cookie。
// 输出：{ ok, columnId?, title?, mode?, coverUploaded?, message }
import { chromium } from "playwright"
import { promises as fs, existsSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const CryptoJS = require("crypto-js")
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const AUTH_FILE = path.join(ROOT, ".auth", "juejin.json")
const COLUMN_URL = "https://juejin.cn/creator/content/column?status=all"
const COLUMN_LIST_API = "https://api.juejin.cn/content_api/v1/column/author_center_list?aid=2608&spider=0"
const PAGE_SIZE = 10
const MAX_PAGES = 20
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const localBrowsers = path.join(ROOT, "..", "..", "..", "..", "..", ".browsers")
  if (existsSync(localBrowsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = localBrowsers
}

function resolveLocalChrome() {
  const localBrowsers = path.join(ROOT, "..", "..", "..", "..", "..", ".browsers")
  if (!existsSync(localBrowsers)) return null
  let dir = ""
  try {
    dir = readdirSync(localBrowsers).find((d) => d.startsWith("chromium-") && !d.includes("headless")) ?? ""
  } catch {
    return null
  }
  if (!dir) return null
  const base = path.join(localBrowsers, dir)
  const exe = process.platform === "win32" ? "chrome.exe" : "chrome"
  const subs = ["chrome-win64", "chrome-win", "chrome-linux", "chrome-mac-arm64", "chrome-mac"]
  for (const sub of subs) {
    const p = path.join(base, sub, exe)
    if (existsSync(p)) return p
  }
  return null
}

function parseArgs(argv) {
  const args = { cookie: "", headless: true, name: "", summary: "", mode: "create", columnId: "", assetsStdin: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === "--cookie") args.cookie = next()
    else if (a === "--name") args.name = next()
    else if (a === "--summary") args.summary = next()
    else if (a === "--mode") args.mode = next()
    else if (a === "--column-id") args.columnId = next()
    else if (a === "--assets-stdin") args.assetsStdin = true
    else if (a === "--headless") args.headless = true
  }
  return args
}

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

async function readAuthFileCookies() {
  try {
    const raw = await fs.readFile(AUTH_FILE, "utf8")
    const state = JSON.parse(raw)
    const cookies = state.cookies ?? []
    return cookies
      .filter((c) => c.domain.includes("juejin.cn") || (c.url ?? "").includes("juejin.cn"))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ")
  } catch {
    return ""
  }
}

const PROJECT_ROOT = path.resolve(__dirname, "..", "..", "..", "..", "..", "..")

/** 独立运行时按需加载项目 env；被 Next 进程 spawn 时变量已注入，不覆盖。 */
function loadProjectEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(path.join(PROJECT_ROOT, file))
      return
    } catch {
      // 文件不存在则试下一个
    }
  }
}

async function readAuthDbCookies() {
  let client
  try {
    if (!process.env.DATABASE_URL) loadProjectEnv()
    const conn = process.env.DATABASE_URL || process.env.DIRECT_URL
    if (!conn) return ""
    client = new pg.Client({ connectionString: conn })
    await client.connect()
    const { rows } = await client.query("SELECT config FROM site_config WHERE id = 1")
    const raw = rows?.[0]?.config
    if (!raw) return ""
    const stored = JSON.parse(raw)?.juejinToken
    const key = process.env.LLM_ENCRYPTION_KEY || "kabuto"
    return stored ? CryptoJS.AES.decrypt(stored, key).toString(CryptoJS.enc.Utf8) : ""
  } catch {
    // 读不到则回退到 auth 文件
    return ""
  } finally {
    if (client) await client.end().catch(() => {})
  }
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function readStdin() {
  if (process.stdin.isTTY) return ""
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8").trim()
}

/** 逐个尝试选择器，返回第一个可见的元素（找不到返回 null） */
async function firstVisible(page, selectors, timeout = 8000) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first()
    try {
      await loc.waitFor({ state: "visible", timeout })
      return loc
    } catch {
      // next
    }
  }
  return null
}

/** 用 Cookie 直连分页拉取本人全部专栏（提交后用于反查 column_id）。 */
async function* fetchOwnColumnIds(cookie) {
  for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
    const res = await fetch(COLUMN_LIST_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": UA,
        Referer: "https://juejin.cn/",
        Origin: "https://juejin.cn",
        Cookie: cookie,
      },
      body: JSON.stringify({ audit_status: null, page_no: pageNo, page_size: PAGE_SIZE }),
    })
    if (!res.ok) throw new Error(`掘金专栏接口请求失败：HTTP ${res.status}`)
    const json = await res.json()
    if (json.err_no !== 0) {
      throw new Error(`掘金专栏接口返回异常：${json.err_msg || `err_no=${json.err_no}`}`)
    }
    const items = json.data ?? []
    for (const item of items) {
      const id = item?.column?.column_id
      const title = item?.column_version?.title?.trim()
      if (id && title) {
        yield { columnId: id, title }
      }
    }
    if (!items.length || !json.has_more) break
  }
}

/** 在专栏列表中打开目标专栏的「修改介绍」弹窗。
 * 实测入口：专栏卡片 a.column-link → 右上角 i.more（···）→ 菜单项「修改介绍」。
 */
async function openEditModal(page, name, columnId) {
  const links = page.locator("a.column-link")
  const count = await links.count().catch(() => 0)
  for (let i = 0; i < count; i++) {
    const link = links.nth(i)
    const text = await link.innerText().catch(() => "")
    const href = (await link.getAttribute("href").catch(() => "")) || ""
    const byTitle = text.includes(name)
    const byId = columnId && href.includes(columnId)
    if (!byTitle && !byId) continue
    const more = link.locator(".byte-dropdown .more").first()
    if (!(await more.count().catch(() => 0))) continue
    try {
      await more.click({ timeout: 3000 })
      await delay(500)
      const menu = page.locator('.byte-dropdown-menu:visible').first()
      const item = menu.locator('.byte-dropdown-item:has-text("修改介绍")').first()
      if (await item.count().catch(() => 0)) {
        await item.click({ timeout: 3000 })
        return true
      }
    } catch {
      // 继续找下一个候选
    }
  }
  return false
}

/** 给专栏弹窗上传封面；找不到控件时返回 uploaded:null，不阻断主流程。 */
async function uploadColumnCover(page, cover) {
  const uploadTrigger = await firstVisible(page, ['text=上传封面', 'button:has-text("封面")'], 2000)
  if (uploadTrigger) await uploadTrigger.click().catch(() => {})
  const candidates = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'))
    return inputs.map((el, index) => {
      let ctx = ""
      let node = el
      for (let depth = 0; depth < 5 && node; depth++) {
        ctx += ` ${node.innerText || ""} ${node.getAttribute("title") || ""} ${node.getAttribute("aria-label") || ""} ${String(node.className || "")}`
        node = node.parentElement
      }
      const inModal = !!el.closest('[class*="modal"], [class*="dialog"], [class*="byte-modal"]')
      let score = 0
      if (/专栏封面|上传封面|封面/.test(ctx)) score += 4
      if (/cover/i.test(ctx)) score += 1
      if (inModal) score += 2
      return { index, score }
    })
  })
  const hit = candidates.filter((c) => c.score > 0).sort((a, b) => b.score - a.score)[0]
  if (!hit) return { uploaded: null, reason: "未找到专栏封面上传控件" }
  try {
    await page.locator('input[type="file"]').nth(hit.index).setInputFiles({
      name: cover.name,
      mimeType: cover.mimeType,
      buffer: Buffer.from(cover.data, "base64"),
    })
    await delay(2500)
    return { uploaded: true }
  } catch (e) {
    return { uploaded: null, reason: e instanceof Error ? e.message : String(e) }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const name = (args.name || "").trim()
  if (!name) {
    console.log(JSON.stringify({ ok: false, message: "缺少 --name 专栏名称" }))
    process.exitCode = 1
    return
  }
  const mode = args.mode === "update" ? "update" : "create"
  const summary = (args.summary || "").trim()
  let cover = null
  if (args.assetsStdin) {
    try {
      const raw = (await readStdin()).trim()
      if (raw) {
        const parsed = JSON.parse(raw)
        const c = parsed?.cover
        if (c?.data) cover = { name: c.name || "cover.jpg", mimeType: c.mimeType || "image/jpeg", data: c.data }
      }
    } catch {
      cover = null
    }
  }

  let cookie = args.cookie || process.env.JUEJIN_COOKIE || ""
  if (!cookie) cookie = await readAuthFileCookies()
  if (!cookie) cookie = await readAuthDbCookies()
  if (!cookie) {
    console.log(JSON.stringify({ ok: false, message: "未提供 Cookie：请用 --cookie 传入，或在后台「个人管理」配置" }))
    process.exitCode = 1
    return
  }

  let browser
  try {
    browser = await chromium.launch({ headless: args.headless, executablePath: resolveLocalChrome() ?? undefined })
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      storageState: { cookies: parseCookies(cookie), origins: [] },
    })
    const page = await context.newPage()

    await page.goto(COLUMN_URL, { waitUntil: "domcontentloaded", timeout: 60000 })
    await delay(5000)

    if (mode === "update") {
      const opened = await openEditModal(page, name, args.columnId)
      if (!opened) {
        console.log(JSON.stringify({ ok: false, mode, message: `未找到「${name}」的编辑入口，可能专栏标题已变更或登录态失效` }))
        process.exitCode = 1
        return
      }
      await delay(1500)
    } else {
      // 点击「新建专栏」
      const createBtn = await firstVisible(page, ['button:has-text("新建专栏")', 'text=新建专栏'], 8000)
      if (!createBtn) {
        console.log(JSON.stringify({ ok: false, mode, message: "未找到「新建专栏」按钮，可能登录态失效" }))
        process.exitCode = 1
        return
      }
      await createBtn.click()
      await delay(1500)
    }

    // 填写名称（placeholder 含「请输入专栏名称」，maxlength 50）
    const titleInput = await firstVisible(
      page,
      ['input[placeholder*="请输入专栏名称"]', 'input[placeholder*="专栏名称"]', "input[maxlength='50']"],
      6000
    )
    if (!titleInput) {
      console.log(JSON.stringify({ ok: false, mode, message: "未找到专栏名称输入框" }))
      process.exitCode = 1
      return
    }
    await titleInput.fill(name)
    await titleInput.press("Enter").catch(() => {})

    // 填写简介 textarea（可选）
    const summaryInput = await firstVisible(page, ['textarea[placeholder*="简介"]', "textarea"], 4000)
    if (summaryInput && summary) {
      await summaryInput.fill(summary)
    }

    // 上传封面（可选，失败不阻断）
    let coverUploaded = null
    let coverReason = ""
    if (cover) {
      const result = await uploadColumnCover(page, cover)
      coverUploaded = result.uploaded
      coverReason = result.reason || ""
    }

    await delay(800)

    // 点击「确定」提交（若按钮当时禁用，稍等待后再试一次）
    for (let attempt = 0; attempt < 3; attempt++) {
      const submit = await firstVisible(page, ['button:has-text("确定")', 'button:has-text("确认")', 'button:has-text("保存")'], 4000)
      if (!submit) break
      const disabled = await submit.isDisabled().catch(() => false)
      if (disabled) {
        await delay(1200)
        continue
      }
      await submit.click()
      await delay(2000)
      break
    }

    // 等待弹窗关闭，随后刷新列表反查新专栏
    await delay(3000)
    let foundColumnId = ""
    for (let i = 0; i < 3 && !foundColumnId; i++) {
      const list = []
      try {
        for await (const col of fetchOwnColumnIds(cookie)) list.push(col)
      } catch (e) {
        // 列表拉取失败时，稍等重试
        await delay(2000)
        continue
      }
      const byTitle = list.find((c) => c.title === name)
      const byId = args.columnId ? list.find((c) => c.columnId === args.columnId) : null
      foundColumnId = (mode === "update" ? byId?.columnId || byTitle?.columnId : byTitle?.columnId) || ""
      if (!foundColumnId) await delay(2500)
    }

    if (!foundColumnId) {
      console.log(JSON.stringify({ ok: false, mode, message: `提交后未能在掘金专栏列表确认到「${name}」，可能${mode === "update" ? "保存" : "创建"}未成功` }))
      process.exitCode = 1
      return
    }

    console.log(JSON.stringify({
      ok: true,
      columnId: foundColumnId,
      title: name,
      mode,
      coverUploaded,
      message: `已在掘金${mode === "update" ? "更新" : "创建"}专栏${coverUploaded === null && cover ? `（封面未同步${coverReason ? `：${coverReason}` : ""}）` : ""}`,
    }))
  } catch (e) {
    console.log(JSON.stringify({ ok: false, mode, message: `${mode === "update" ? "更新" : "新建"}专栏失败：${e instanceof Error ? e.message : String(e)}` }))
    process.exitCode = 1
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}

main()
