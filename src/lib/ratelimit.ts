/**
 * 写操作限流
 * ---------------------------------------------------------------------------
 * ★ 计数必须落数据库，不能用内存 Map ★
 *
 * 两个约束把方案锁死了：
 *   - Vercel Serverless 每次调用可能是新实例，内存计数在实例回收时归零，
 *     限流形同虚设（§8 验收标准第 3 条要求「不依赖常驻内存状态」）
 *   - §9.3 禁止往 compose 里加第三个服务，所以不能用 Redis
 * 落 PostgreSQL 是这两个约束下唯一成立的方案。
 *
 * 读页面完全不限流 —— 招聘方要能看到完整成品。只有写操作过这道闸。
 */

import { createHash } from 'node:crypto';

import { and, eq, lt, sql } from 'drizzle-orm';

import { db } from '@/db';
import { rateLimits } from '@/db/schema';
import { rateLimitConfig } from '@/lib/env';

export interface RateLimitVerdict {
  allowed: boolean;
  /** 触发了哪一道闸 */
  scope?: 'ip' | 'global';
  limit?: number;
  used?: number;
  message?: string;
}

/**
 * 从请求头里取客户端 IP。
 *
 * Vercel 会设 x-forwarded-for，本地开发与 Docker 反代场景各有不同，
 * 所以按优先级依次尝试。取不到就退回 'unknown' —— 那种情况下所有匿名请求
 * 共用一个配额，宁可严格也不放开。
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    // x-forwarded-for 可能是 "client, proxy1, proxy2"，第一个才是真实客户端
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return headers.get('x-real-ip')?.trim() || headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

/**
 * IP 哈希。
 * 不存明文 IP —— spec §10 要求日志不记录鉴权信息，IP 属于个人数据。
 * 加固定盐是为了防止彩虹表反查（IPv4 空间只有 43 亿，裸哈希可被穷举）。
 */
function hashIp(ip: string): string {
  return createHash('sha256').update(`klipp-rl:${ip}`, 'utf8').digest('hex').slice(0, 64);
}

function today(): string {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 消耗一次配额。
 *
 * 用 INSERT ... ON CONFLICT DO UPDATE 原子自增并拿回新值，
 * 避免「先 SELECT 再 UPDATE」在并发下漏计数。
 *
 * 顺序上先查 IP 再查全局：IP 超限是个人行为，全局超限是当天总量到顶，
 * 两者的提示文案不同，用户需要知道是哪一种。
 */
export async function consumeWriteQuota(headers: Headers): Promise<RateLimitVerdict> {
  const cfg = rateLimitConfig();
  const day = today();

  // 配额设为 0 或负数视为「不限流」，便于本地开发与测试关掉它
  if (cfg.perIpPerDay <= 0 && cfg.globalPerDay <= 0) {
    return { allowed: true };
  }

  const ipKey = hashIp(clientIp(headers));

  if (cfg.perIpPerDay > 0) {
    const used = await bump('ip', ipKey, day);
    if (used > cfg.perIpPerDay) {
      return {
        allowed: false,
        scope: 'ip',
        limit: cfg.perIpPerDay,
        used,
        message: `今日体验额度已用完（每人每日 ${cfg.perIpPerDay} 条）。已有的卡片与知识库仍可正常浏览。`,
      };
    }
  }

  if (cfg.globalPerDay > 0) {
    const used = await bump('global', 'all', day);
    if (used > cfg.globalPerDay) {
      return {
        allowed: false,
        scope: 'global',
        limit: cfg.globalPerDay,
        used,
        message: `今日全站体验额度已用完（每日 ${cfg.globalPerDay} 条）。这是一个个人作品集项目，模型调用有成本上限，请见谅。已有内容仍可浏览。`,
      };
    }
  }

  return { allowed: true };
}

async function bump(scope: 'ip' | 'global', key: string, day: string): Promise<number> {
  const rows = await db
    .insert(rateLimits)
    .values({ scope, key, day, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.scope, rateLimits.key, rateLimits.day],
      set: {
        count: sql`${rateLimits.count} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ count: rateLimits.count });

  return rows[0]?.count ?? 1;
}

/**
 * 清理过期计数。惰性触发，不用定时任务 ——
 * §4.1.1 第 3 条明确禁止在 Vercel 上跑常驻进程或 cron。
 */
export async function purgeOldRateLimits(): Promise<void> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const y = cutoff.getUTCFullYear();
  const m = String(cutoff.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cutoff.getUTCDate()).padStart(2, '0');
  await db.delete(rateLimits).where(lt(rateLimits.day, `${y}-${m}-${d}`));
}

/** 查询当前用量，用于界面展示剩余额度（不消耗配额）。 */
export async function peekWriteQuota(headers: Headers): Promise<{
  perIp: { used: number; limit: number };
  global: { used: number; limit: number };
}> {
  const cfg = rateLimitConfig();
  const day = today();
  const ipKey = hashIp(clientIp(headers));

  const [ipRow, globalRow] = await Promise.all([
    db
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(and(eq(rateLimits.scope, 'ip'), eq(rateLimits.key, ipKey), eq(rateLimits.day, day)))
      .limit(1),
    db
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(and(eq(rateLimits.scope, 'global'), eq(rateLimits.key, 'all'), eq(rateLimits.day, day)))
      .limit(1),
  ]);

  return {
    perIp: { used: ipRow[0]?.count ?? 0, limit: cfg.perIpPerDay },
    global: { used: globalRow[0]?.count ?? 0, limit: cfg.globalPerDay },
  };
}
