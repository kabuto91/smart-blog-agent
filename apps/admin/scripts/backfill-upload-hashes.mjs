#!/usr/bin/env node
// 一次性数据维护：为历史 uploads 行回填 SHA-256 内容哈希。
// 每种内容只回填最早的一行，重复内容的其它行保持 NULL，避免破坏文章中已有的图片 URL。
// 用法：node scripts/backfill-upload-hashes.mjs [--dry-run]
import path from "node:path"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import pg from "pg"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, "..")
const PROJECT_ROOT = path.resolve(__dirname, "..", "..", "..")

/** 独立运行时按需加载项目 env（app 优先，其次仓库根）；被 Next 进程 spawn 时变量已注入，不覆盖。 */
function loadProjectEnv() {
  for (const file of [
    path.join(APP_ROOT, ".env.local"),
    path.join(APP_ROOT, ".env"),
    path.join(PROJECT_ROOT, ".env.local"),
    path.join(PROJECT_ROOT, ".env"),
  ]) {
    try {
      process.loadEnvFile(file)
      return
    } catch {
      // 文件不存在则试下一个
    }
  }
}

function contentHash(data) {
  return createHash("sha256").update(Buffer.from(data, "base64")).digest("hex")
}

async function main() {
  const dryRun = process.argv.includes("--dry-run")
  if (!process.env.DATABASE_URL && !process.env.DIRECT_URL) loadProjectEnv()
  const conn = process.env.DATABASE_URL || process.env.DIRECT_URL
  if (!conn) {
    console.error("缺少 DATABASE_URL / DIRECT_URL，请确认 .env.local 已配置")
    process.exitCode = 1
    return
  }

  const client = new pg.Client({ connectionString: conn })
  await client.connect()
  try {
    const { rows } = await client.query(
      "SELECT id, data, content_hash FROM uploads ORDER BY created_at ASC, id ASC"
    )

    const seen = new Set(rows.map((r) => r.content_hash).filter(Boolean))
    let toFill = 0
    let skippedDuplicates = 0
    const alreadyFilled = rows.length - rows.filter((r) => !r.content_hash).length

    for (const row of rows) {
      if (row.content_hash) continue
      const hash = contentHash(row.data)
      if (seen.has(hash)) {
        skippedDuplicates++
        continue
      }
      seen.add(hash)
      toFill++
      if (dryRun) continue
      await client.query(
        "UPDATE uploads SET content_hash = $1 WHERE id = $2 AND content_hash IS NULL",
        [hash, row.id]
      )
    }

    console.log(
      `${dryRun ? "[dry-run] " : ""}uploads 共 ${rows.length} 行：` +
        `待回填 ${toFill}，已有哈希 ${alreadyFilled}，重复内容保留 NULL ${skippedDuplicates}`
    )
  } finally {
    await client.end()
  }
}

main().catch((error) => {
  console.error("回填失败：", error)
  process.exitCode = 1
})
