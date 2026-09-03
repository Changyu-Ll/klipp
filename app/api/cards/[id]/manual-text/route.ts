import { fail, ok } from '@/lib/api';
import { consumeWriteQuota } from '@/lib/ratelimit';
import { ManualTextTooShortError, submitManualText } from '@/services/fetch-card';

/**
 * POST /api/cards/[id]/manual-text
 * ---------------------------------------------------------------------------
 * 手工粘贴正文兜底（PRD 7.2 允许的降级路径，§7.1 列为「必须实现」）。
 *
 * 存在的意义：高反爬站点与登录墙我们不去绕（§9.9 是明确的合规边界），
 * 但用户自己能打开页面、能复制正文。这条路径让「系统抓不到」不等于
 * 「这篇内容进不来」，同时把来源方式如实记为 manual 以便审计。
 */

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const obj = (body ?? {}) as { text?: unknown; title?: unknown };
  if (typeof obj.text !== 'string') {
    return fail(400, 'MISSING_TEXT', '请提供 text 字段');
  }

  const quota = await consumeWriteQuota(request.headers);
  if (!quota.allowed) {
    return fail(429, 'RATE_LIMITED', quota.message ?? '今日额度已用完', { scope: quota.scope });
  }

  try {
    const result = await submitManualText(
      id,
      obj.text,
      typeof obj.title === 'string' ? obj.title : undefined,
    );
    return ok({
      cardId: id,
      stage: result.stage,
      stepStatus: result.stepStatus,
      contentLength: result.contentLength,
      chunkCount: result.chunkCount,
      nextStep: result.nextStep,
    });
  } catch (error) {
    if (error instanceof ManualTextTooShortError) {
      return fail(400, 'TEXT_TOO_SHORT', error.message, {
        length: error.length,
        min: error.min,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message === '卡片不存在') {
      return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    }
    return fail(500, 'MANUAL_TEXT_FAILED', '保存人工正文失败', { detail: message });
  }
}
