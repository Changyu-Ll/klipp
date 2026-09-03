import { fail, ok } from '@/lib/api';
import { runFetchStep } from '@/services/fetch-card';

/**
 * POST /api/cards/[id]/fetch
 * ---------------------------------------------------------------------------
 * 抓取 + 正文解析 + 快照，写库。
 *
 * 注意这个端点在「抓取失败」时返回 200 而不是 5xx。
 * 这不是偷懒 —— 失败本身是被正确处理的业务结果：已保留字段入库了、
 * 失败码记录了、步骤状态更新了。前端需要拿到这些信息去渲染
 * 「已保留 vs 缺失」对照，返回 5xx 会让前端把它当成请求本身出错。
 * 真正的 5xx 留给「端点自己坏了」这种情况。
 */

export const dynamic = 'force-dynamic';
// 抓取最长约 20 秒（FETCH_TIMEOUT_MS），给足余量。
// Vercel Hobby 的函数上限是 300 秒，这里远未触及。
export const maxDuration = 60;

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  try {
    const result = await runFetchStep(id);
    return ok({
      cardId: id,
      stage: result.stage,
      stepStatus: result.stepStatus,
      title: result.title,
      contentLength: result.contentLength,
      chunkCount: result.chunkCount,
      parseStatus: result.parseStatus,
      httpStatus: result.httpStatus,
      durationMs: result.durationMs,
      redirectChain: result.redirectChain,
      nextStep: result.nextStep,
      failure: result.failure
        ? {
            code: result.failure.code,
            label: result.failure.label,
            message: result.failure.message,
            detail: result.failure.detail,
            retryable: result.failure.retryable,
          }
        : null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === '卡片不存在') {
      return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    }
    return fail(500, 'FETCH_STEP_FAILED', '抓取步骤执行失败', { detail: message });
  }
}
