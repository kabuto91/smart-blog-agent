# 新增“后端”文章分类设计

## 目标

在当前博客数据库中新增一个可重复执行、不会重复创建的分类：

- 分类名称：`后端`
- 分类 slug：`backend`

## 范围

仅向现有 `categories` 表写入一条数据。不修改 Prisma schema、分类 API、后台页面、前台页面或文章数据。

## 方案

使用幂等 SQL 插入：

- 先查询是否已有名称 `后端` 或 slug `backend` 的分类。
- 两者都不存在时，插入 `id=gen_random_uuid()::text`、`name=后端`、`slug=backend`，`created_at` 使用表字段默认值。
- 只存在名称冲突或只存在 slug 冲突时，不修改现有分类，直接报告冲突。
- 目标分类已存在时，视为操作成功，不重复插入。

现有 `Category.name` 和 `Category.slug` 均为唯一字段，可防止重复分类。

## 验证

执行后查询 `categories` 表中名称为 `后端` 且 slug 为 `backend` 的记录，确认恰好返回一条。无需重启服务，现有 `/api/categories` 会直接查询数据库。
