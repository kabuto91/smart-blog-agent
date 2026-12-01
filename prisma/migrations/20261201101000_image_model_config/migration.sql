-- 生图模型配置独立成表：ImageConfig / image_config。
-- 与 vision_config（参考图视觉分析）彻底分离，使「未配置生图模型时功能不可选」可被严格判定。
-- 幂等设计：沿用多供应商迁移的风格，保证表已存在或部分存在时也可安全执行。

CREATE TABLE IF NOT EXISTS "image_config" (
  "id" SERIAL NOT NULL,
  "name" TEXT NOT NULL DEFAULT '',
  "provider" TEXT NOT NULL DEFAULT 'custom',
  "base_url" TEXT NOT NULL DEFAULT '',
  "model" TEXT NOT NULL DEFAULT '',
  "api_key" TEXT NOT NULL DEFAULT '',
  "is_active" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "image_config_pkey" PRIMARY KEY ("id")
);

CREATE SEQUENCE IF NOT EXISTS image_config_id_seq;
ALTER TABLE "image_config" ALTER COLUMN "id" SET DEFAULT nextval('image_config_id_seq');
ALTER SEQUENCE image_config_id_seq OWNED BY "image_config"."id";

-- 数据迁移：把 vision_config 中实际被当作文生图模型使用的行复制到 image_config。
-- 只复制、不删除原行：步骤 2 完成前现有封面生成仍走原配置，避免迁移过程中功能中断。
-- 生效项优先取原 vision_config 的 active 行；若原表没有 active 行则取 id 最小的一行。
INSERT INTO "image_config" ("name", "provider", "base_url", "model", "api_key", "is_active", "updated_at")
SELECT
  CASE WHEN "name" = '' THEN COALESCE("model", '') || '（迁移）' ELSE "name" END,
  "provider",
  "base_url",
  "model",
  "api_key",
  (
    "id" = COALESCE(
      (SELECT "id" FROM "vision_config" WHERE "is_active" = true ORDER BY "id" ASC LIMIT 1),
      (SELECT MIN("id") FROM "vision_config")
    )
  ),
  COALESCE("updated_at", CURRENT_TIMESTAMP)
FROM "vision_config"
WHERE "model" ~* '(image|wanx|cogview|dall|flux|seedream)';

-- 序列对齐：确保后续新增配置不会与迁移复制过来的 id 冲突。
SELECT setval(
  'image_config_id_seq',
  GREATEST((SELECT COALESCE(MAX("id"), 0) FROM "image_config"), 1)
);

-- 每类最多一个生效配置；Prisma schema 无法表达部分唯一索引，手写兜底。
UPDATE "image_config" SET "is_active" = false
  WHERE "is_active" = true AND "id" <> (
    SELECT "id" FROM "image_config" WHERE "is_active" = true ORDER BY "id" ASC LIMIT 1
  );

UPDATE "image_config" SET "is_active" = true
  WHERE "id" = (SELECT MIN("id") FROM "image_config")
    AND NOT EXISTS (SELECT 1 FROM "image_config" WHERE "is_active" = true);

CREATE UNIQUE INDEX IF NOT EXISTS image_config_single_active
  ON "image_config" ((is_active)) WHERE is_active = true;
