import type { NextRequest } from 'next/server';

import { fail, ok } from '@/lib/api';
import { consumeWriteQuota } from '@/lib/ratelimit';
import { NormalizeError, createCard } from '@/services/fetch-card';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * POST /api/cards
 * ---------------------------------------------------------------------------
 * 创建卡片记录，立即返回 cardId（目标 1 秒内）。
 *
 * 这个端点刻意不做任何网络请求。链路拆成多个端点的第一条理由就是
 * 「用户体验要求 1 秒内反馈」—— 抓取加三次 AI 调用现实耗时 15-35 秒，
 * 不能让用户干等。抓取由 POST /api/cards/[id]/fetch 承担。
 */

// 每次都要读库判重，不能缓存
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const userId = await getOwnerUserId();
  if (!userId) {
    return fail(503, 'NOT_SEEDED', '数据库还没有初始化，请先执行 npm run db:migrate && npm run db:seed');
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const url = typeof body === 'object' && body !== null ? (body as { url?: unknown }).url : undefined;
  if (typeof url !== 'string') {
    return fail(400, 'MISSING_URL', '请提供 url 字段');
  }

  // 限流放在业务之前，但放在参数校验之后 ——
  // 格式错误的请求不应消耗用户的每日配额
  const quota = await consumeWriteQuota(request.headers);
  if (!quota.allowed) {
    return fail(429, 'RATE_LIMITED', quota.message ?? '今日额度已用完', {
      scope: quota.scope,
      limit: quota.limit,
    });
  }

  try {
    const result = await createCard(userId, url);
    return ok(
      {
        cardId: result.cardId,
        duplicated: result.duplicated,
        restoredFromTrash: result.restoredFromTrash,
        url: result.url,
        site: result.site,
        /* 告诉前端下一步打哪个端点，避免把链路顺序硬编码在客户端。
           从回收站恢复的卡片需要重跑链路 —— 它可能是当初处理失败才被删的，
           而且正文可能已经过时。 */
        nextStep: result.duplicated ? null : 'fetch',
      },
      result.duplicated || result.restoredFromTrash ? 200 : 201,
    );
  } catch (error) {
    if (error instanceof NormalizeError) {
      return fail(400, error.code, error.message);
    }
    return fail(
      500,
      'CREATE_FAILED',
      '创建卡片失败',
      { detail: error instanceof Error ? error.message : String(error) },
    );
  }
}
