import { fail, ok } from '@/lib/api';
import { emptyTrash, getTrash, purgeCard, restoreCard } from '@/queries/trash';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * 回收站
 * ---------------------------------------------------------------------------
 * GET    /api/trash                     列表（顺手做惰性清理）
 * POST   /api/trash                     还原：{ cardId }
 * DELETE /api/trash?cardId=…            立即彻底删除单条
 * DELETE /api/trash?all=1               清空
 *
 * 响应里带上 purgedNow —— 惰性清理如果真删了东西，必须告诉用户，
 * 否则东西就是「莫名消失」了。
 */

export const dynamic = 'force-dynamic';

export async function GET() {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const view = await getTrash(userId);
  return ok(view);
}

export async function POST(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const cardId = (body as { cardId?: unknown }).cardId;
  if (typeof cardId !== 'string' || cardId.trim() === '') {
    return fail(400, 'MISSING_CARD_ID', '请提供 cardId');
  }

  const result = await restoreCard(userId, cardId.trim());
  if (!result) return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
  if (!result.restored) {
    return ok({ cardId, restored: false, message: '该卡片不在回收站中，无需还原' });
  }

  return ok({
    cardId,
    restored: true,
    title: result.title,
    // 还原不重跑链路 —— 正文、摘要、标签、类别都还在
    note: '已还原到工作台。正文、摘要与标签保持原样，未重新处理。',
  });
}

export async function DELETE(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const url = new URL(request.url);

  if (url.searchParams.get('all') === '1') {
    const { purged } = await emptyTrash(userId);
    return ok({ purged, note: `已彻底删除 ${purged} 条。此操作不可撤销。` });
  }

  const cardId = url.searchParams.get('cardId');
  if (!cardId) return fail(400, 'MISSING_CARD_ID', '请提供 cardId，或用 ?all=1 清空回收站');

  const result = await purgeCard(userId, cardId);
  if (!result) return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
  if (!result.purged) {
    return fail(
      409,
      'NOT_IN_TRASH',
      '该卡片不在回收站中。请先删除它，再从回收站彻底删除 —— 避免一步误操作就不可恢复。',
    );
  }

  return ok({
    cardId,
    purged: true,
    title: result.title,
    affectedCitations: result.affectedCitations,
    note:
      result.affectedCitations > 0
        ? `已彻底删除。${result.affectedCitations} 处知识库引用会显示为「来源已删除」，引文本身仍保留。`
        : '已彻底删除。',
  });
}
