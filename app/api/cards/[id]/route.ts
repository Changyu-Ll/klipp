import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import { contentChunks, parsedContents, processingJobs, sourceCards } from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { STEP_KEYS, failCodeInfo } from '@/lib/constants';

/**
 * GET /api/cards/[id]
 * ---------------------------------------------------------------------------
 * 查询卡片当前状态，前端轮询用。
 *
 * 返回里带 jobs 的目的是让「失败可观测」不只是句口号：
 * 每步的 attempt、错误码、耗时都在响应里，前端能直接渲染出
 * 「哪一步失败了、试了几次、慢在哪」。
 */

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  const rows = await db
    .select({
      id: sourceCards.id,
      url: sourceCards.url,
      site: sourceCards.site,
      title: sourceCards.title,
      summaryShort: sourceCards.summaryShort,
      stage: sourceCards.stage,
      stepStatus: sourceCards.stepStatus,
      stageNote: sourceCards.stageNote,
      failReason: sourceCards.failReason,
      failDetail: sourceCards.failDetail,
      categoryId: sourceCards.categoryId,
      categoryConf: sourceCards.categoryConf,
      categoryPendingReview: sourceCards.categoryPendingReview,
      isManualText: sourceCards.isManualText,
      createdAt: sourceCards.createdAt,
      updatedAt: sourceCards.updatedAt,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, id))
    .limit(1);

  const card = rows[0];
  if (!card) {
    return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
  }

  const [parsed, chunkCountRows, jobs] = await Promise.all([
    db
      .select({
        contentLength: parsedContents.contentLength,
        parseStatus: parsedContents.parseStatus,
        httpStatus: parsedContents.httpStatus,
        fetchMethod: parsedContents.fetchMethod,
        fetchDurationMs: parsedContents.fetchDurationMs,
        redirectChain: parsedContents.redirectChain,
        parserVersion: parsedContents.parserVersion,
      })
      .from(parsedContents)
      .where(eq(parsedContents.cardId, id))
      .limit(1),
    db.select({ index: contentChunks.chunkIndex }).from(contentChunks).where(eq(contentChunks.cardId, id)),
    db
      .select({
        step: processingJobs.step,
        status: processingJobs.status,
        attempt: processingJobs.attempt,
        errorCode: processingJobs.errorCode,
        errorMessage: processingJobs.errorMessage,
        durationMs: processingJobs.durationMs,
        createdAt: processingJobs.createdAt,
      })
      .from(processingJobs)
      .where(eq(processingJobs.cardId, id))
      .orderBy(asc(processingJobs.createdAt)),
  ]);

  const failInfo = failCodeInfo(card.failReason);
  const steps = Object.values(card.stepStatus);

  return ok({
    card: {
      ...card,
      completedSteps: steps.filter((s) => s === 'ok' || s === 'skipped').length,
      totalSteps: STEP_KEYS.length,
      /** 失败时的「已保留 vs 缺失」字段对照，文案来自 FAIL_CODES 单一定义 */
      failure: failInfo
        ? {
            code: failInfo.code,
            label: failInfo.label,
            desc: failInfo.desc,
            kept: failInfo.kept,
            lost: failInfo.lost,
            retryable: failInfo.retryable,
            detail: card.failDetail,
          }
        : null,
    },
    parsed: parsed[0] ?? null,
    chunkCount: chunkCountRows.length,
    jobs,
  });
}

/**
 * DELETE /api/cards/[id]
 * ---------------------------------------------------------------------------
 * 软删除进回收站。物理清理由惰性 purge 完成（阶段 6），不用 cron。
 */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  const updated = await db
    .update(sourceCards)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(sourceCards.id, id)))
    .returning({ id: sourceCards.id });

  if (updated.length === 0) {
    return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
  }
  return ok({ cardId: id, deleted: true });
}
