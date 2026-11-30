-- 上传去重改为按图片内容哈希：新增 content_hash 列与唯一索引。
-- 幂等设计：项目历史使用 db push + migrate resolve，故用 IF NOT EXISTS 保证可重复执行。
-- 历史行的哈希由 scripts/backfill-upload-hashes.mjs 一次性回填（SQL 不依赖 pgcrypto 扩展）。

ALTER TABLE "uploads"
  ADD COLUMN IF NOT EXISTS "content_hash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "uploads_content_hash_key"
  ON "uploads"("content_hash");
