-- 多供应商模型配置：LLMConfig / VisionConfig 由单条改为多条可激活配置。
-- 幂等设计：项目历史使用 db push，迁移目录此前为空，故本脚本用 IF NOT EXISTS /
-- DO 块保证在「表已存在、列不存在」或「列已存在」两种状态下都可安全执行。

-- ---------------------------------------------------------------------------
-- LLMConfig
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS llm_config_id_seq;

ALTER TABLE "llm_config"
  ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS "is_active" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "llm_config" ALTER COLUMN "id" SET DEFAULT nextval('llm_config_id_seq');
ALTER SEQUENCE llm_config_id_seq OWNED BY "llm_config"."id";

-- 把序列起始值对齐到表中当前最大 id，避免新增配置时主键冲突。
SELECT setval('llm_config_id_seq', GREATEST((SELECT COALESCE(MAX(id), 0) FROM "llm_config"), 1));

-- 数据迁移：保留旧的单条配置（id = 1）并设为生效；仅当 name 仍为空（未被用户改过）时填充默认值。
UPDATE "llm_config"
  SET "name" = '默认配置', "provider" = 'qwen', "is_active" = true
  WHERE "id" = 1 AND "name" = '';

-- 每类最多一个生效配置；Prisma schema 无法表达部分唯一索引，故在此手写。
-- 先清理可能的历史重复（正常迁移不会出现，仅作兜底）。
UPDATE "llm_config" SET "is_active" = false
  WHERE "is_active" = true AND "id" <> (
    SELECT "id" FROM "llm_config" WHERE "is_active" = true ORDER BY "id" ASC LIMIT 1
  );
CREATE UNIQUE INDEX IF NOT EXISTS llm_config_single_active
  ON "llm_config" ((is_active)) WHERE is_active = true;

-- ---------------------------------------------------------------------------
-- VisionConfig
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS vision_config_id_seq;

ALTER TABLE "vision_config"
  ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS "is_active" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "vision_config" ALTER COLUMN "id" SET DEFAULT nextval('vision_config_id_seq');
ALTER SEQUENCE vision_config_id_seq OWNED BY "vision_config"."id";

SELECT setval('vision_config_id_seq', GREATEST((SELECT COALESCE(MAX(id), 0) FROM "vision_config"), 1));

UPDATE "vision_config"
  SET "name" = '默认配置', "provider" = 'qwen', "is_active" = true
  WHERE "id" = 1 AND "name" = '';

UPDATE "vision_config" SET "is_active" = false
  WHERE "is_active" = true AND "id" <> (
    SELECT "id" FROM "vision_config" WHERE "is_active" = true ORDER BY "id" ASC LIMIT 1
  );
CREATE UNIQUE INDEX IF NOT EXISTS vision_config_single_active
  ON "vision_config" ((is_active)) WHERE is_active = true;
