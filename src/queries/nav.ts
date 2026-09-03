/**
 * 侧栏数据
 * ---------------------------------------------------------------------------
 * Nav 出现在每一页，需要的数据是同一套：待裁定总数、知识库快捷项、回收站计数。
 *
 * 抽出来而不是每页各查一遍 —— 让每个页面自己写这三个查询，
 * 早晚有一页写漏 where 条件，于是角标数在不同页面显示不同的值。
 * 这类不一致用户会立刻注意到，而且看起来像数据坏了。
 */

import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';

import { db } from '@/db';
import { categories, disputes, knowledgeBases, knowledgeBlocks, sourceCards } from '@/db/schema';

export interface NavData {
  unreadCount: number;
  kbCount: number;
  trashCount: number;
  kbs: Array<{ id: string; name: string; unread: number; hue: string }>;
}

const EMPTY: NavData = { unreadCount: 0, kbCount: 0, trashCount: 0, kbs: [] };

export async function getNavData(userId: string | null): Promise<NavData> {
  if (!userId) return EMPTY;

  const [kbRows, trashRows] = await Promise.all([
    db
      .select({
        id: knowledgeBases.id,
        name: knowledgeBases.name,
        sortOrder: categories.sortOrder,
        openDisputes: sql<number>`(
          select count(*)::int from ${disputes}
          where ${disputes.kbId} = ${knowledgeBases.id} and ${disputes.status} = 'open'
        )`,
        itemCount: sql<number>`(
          select count(*)::int from ${knowledgeBlocks}
          where ${knowledgeBlocks.versionId} = ${knowledgeBases.currentVersionId}
            and ${knowledgeBlocks.archived} = false
        )`,
      })
      .from(knowledgeBases)
      .leftJoin(categories, eq(knowledgeBases.categoryId, categories.id))
      .where(eq(knowledgeBases.userId, userId))
      .orderBy(asc(categories.sortOrder)),

    db
      .select({ n: sql<number>`count(*)::int` })
      .from(sourceCards)
      .where(and(eq(sourceCards.userId, userId), isNotNull(sourceCards.deletedAt))),
  ]);

  const kbs = kbRows.map((k) => ({
    id: k.id,
    name: k.name,
    unread: Number(k.openDisputes),
    hue: '',
  }));

  return {
    unreadCount: kbs.reduce((n, k) => n + k.unread, 0),
    kbCount: kbs.length,
    trashCount: Number(trashRows[0]?.n ?? 0),
    kbs,
  };
}
