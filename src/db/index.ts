/**
 * 数据库客户端
 * ---------------------------------------------------------------------------
 * 两个连接串从一开始就分开，不是为了现在，是为了阶段 8 部署时不返工：
 *
 *   DATABASE_URL  运行时。生产是 Neon pooled（主机名带 -pooler）。
 *   DIRECT_URL    迁移。生产是 Neon direct。
 *
 * 连接数怎么保证不耗尽：
 *   1. 运行时一律走 pooled 连接串，由 Neon 的 PgBouncer 承担连接复用。
 *   2. 每个实例的客户端 max 设为 1 —— Serverless 单实例并发处理 1 个请求，
 *      开更多连接只会放大打爆连接池的风险。
 *   3. 客户端挂在 globalThis 上复用。Next.js 开发模式的热重载会反复求值模块，
 *      不复用会在几十次改动后耗尽本地 PostgreSQL 的连接数。
 *   4. prepare 关闭 —— PgBouncer 的 transaction 模式不支持预处理语句缓存。
 */

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import { databaseUrl } from '@/lib/env';

import * as schema from './schema';

type Sql = ReturnType<typeof postgres>;

const globalForDb = globalThis as unknown as {
  __klippSql?: Sql;
};

function createSql(): Sql {
  return postgres(databaseUrl(), {
    // Serverless 下单实例只处理一个请求，1 条连接足够，也最不容易打爆池上限
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    // PgBouncer transaction 模式不支持预处理语句
    prepare: false,
  });
}

function getSql(): Sql {
  if (!globalForDb.__klippSql) {
    globalForDb.__klippSql = createSql();
  }
  return globalForDb.__klippSql;
}

/**
 * Drizzle 实例。用 getter 惰性初始化，这样 `next build` 阶段
 * 只要不真正查询就不会因为缺 DATABASE_URL 而失败。
 */
export const db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
  get(_target, prop, receiver) {
    const instance = drizzle(getSql(), { schema });
    return Reflect.get(instance, prop, receiver);
  },
});

/** 健康检查用：验证数据库真的连得上，而不是只看容器 running。 */
export async function pingDatabase(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  try {
    const sql = getSql();
    await sql`select 1`;
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export { schema };
