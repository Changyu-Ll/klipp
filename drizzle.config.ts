import 'dotenv/config';

import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit 只做 DDL（生成与应用迁移），因此一律用 DIRECT_URL。
 * 生产环境（Neon）的 pooled 连接不支持某些 DDL 会话语义。
 */
const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;

if (!url) {
  throw new Error('缺少环境变量 DIRECT_URL（或 DATABASE_URL）。请复制 .env.example 为 .env 并填写。');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url },
  verbose: true,
  strict: true,
});
