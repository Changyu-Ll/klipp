/**
 * 迁移执行脚本
 * ---------------------------------------------------------------------------
 * 独立成脚本而不是塞进 Dockerfile，原因见 CODEBUDDY-PROMPT §4.1.2 第 3 条：
 * build 阶段连不上数据库会直接失败，迁移必须在容器启动时执行。
 *
 * 一律用 DIRECT_URL —— DDL 不能走连接池。
 */

import 'dotenv/config';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

async function main(): Promise<void> {
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error(
      '缺少环境变量 DIRECT_URL（或 DATABASE_URL）。请复制 .env.example 为 .env 并填写。',
    );
    process.exit(1);
  }

  const isDirect = process.env.DIRECT_URL !== undefined && process.env.DIRECT_URL.trim() !== '';
  if (!isDirect) {
    console.warn('DIRECT_URL 未设置，回退到 DATABASE_URL。');
    console.warn('生产环境（Neon）请务必单独配置 DIRECT_URL，pooled 连接不支持部分 DDL。');
  }

  // 迁移是一次性短任务，单连接即可
  const sql = postgres(url, { max: 1, prepare: false });
  const db = drizzle(sql);

  try {
    console.log('开始执行迁移…');
    await migrate(db, { migrationsFolder: './drizzle' });
    console.log('迁移完成。');
  } catch (error) {
    console.error('迁移失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

void main();
