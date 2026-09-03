/**
 * 回收站
 * ===========================================================================
 * 删除是软删除，保留 30 天后物理删除。
 *
 * ★ 为什么用惰性清理而不是定时任务 ★
 * Vercel Hobby 的 Cron 每天只能跑一次且不保证准时，而这个功能的正确性
 * 不依赖清理的及时性 —— 超过 30 天的卡片对用户来说已经消失了（列表不显示、
 * 搜索不命中），物理删除晚几小时没有任何可观察差异。
 * 惰性清理在每次打开回收站时顺手做，省掉一个需要单独部署与监控的组件。
 *
 * ★ 为什么知识块不随卡片删除 ★
 * 知识块是「从这篇文章提炼出的结论」，一旦进了知识库就是独立的知识资产。
 * 删掉来源卡片不该让结论跟着消失 —— 那会让用户不敢清理收藏。
 * 但引用会显示为「来源已删除」，因为引用必须诚实。
 * ===========================================================================
 */

import { and, count, desc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';

import { db } from '@/db';
import { categories, contentChunks, knowledgeCitations, sourceCards } from '@/db/schema';

/** 保留天数。改这个值等于改产品承诺，所以写成常量并在界面上引用它。 */
export const TRASH_RETENTION_DAYS = 30;

export interface TrashItem {
  id: string;
  title: string;
  url: string;
  site: string;
  summaryShort: string;
  categoryId: string | null;
  categoryName: string | null;
  deletedAt: Date;
  /** 还剩几天被物理删除。0 表示今天到期 */
  daysLeft: number;
  /** 该卡片的正文段落数，用于说明「删掉会失去什么」 */
  chunkCount: number;
  /** 有多少条知识块引用了它 —— 这些引用会变成「来源已删除」 */
  citationCount: number;
  isSeed: boolean;
}

export interface TrashView {
  items: TrashItem[];
  retentionDays: number;
  /** 本次惰性清理物理删除了几条 */
  purgedNow: number;
}

/**
 * 物理删除超过保留期的卡片。
 *
 * 返回删除数量而不是静默执行 —— 界面上要如实告知「刚刚清理了 N 条」，
 * 否则用户会觉得东西莫名消失了。
 */
export async function purgeExpired(userId: string): Promise<number> {
  const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const expired = await db
    .select({ id: sourceCards.id })
    .from(sourceCards)
    .where(
      and(
        eq(sourceCards.userId, userId),
        isNotNull(sourceCards.deletedAt),
        lt(sourceCards.deletedAt, cutoff),
      ),
    );

  if (expired.length === 0) return 0;

  /* 逐条删除而不是一条 IN 语句：
     级联关系较多（parsed_contents / content_chunks / card_tags /
     knowledge_citations），逐条走能让失败只影响一条而不是整批。
     回收站里的量本来就小，这点开销无所谓。 */
  let purged = 0;
  for (const row of expired) {
    try {
      /* ★ 引用不会跟着消失 ★
         knowledge_citations.card_id 与 chunk_id 都是 onDelete:'set null'
         （见 db/schema.ts），所以物理删除卡片后引用行仍然存在，
         quote 与 sourceLabel 都还在，界面上显示为「来源已删除」。

         这是刻意的：直接级联删掉引用会让知识块变成无引用状态，
         而「引用覆盖率 100%」是这个产品的地基之一。
         宁可显示「来源已删除」，也不能让一条知识变得无从追溯。 */
      await db.delete(sourceCards).where(eq(sourceCards.id, row.id));
      purged += 1;
    } catch {
      // 单条失败不阻塞其余 —— 下次打开回收站会再试
    }
  }

  return purged;
}

/**
 * 读取回收站。顺手做惰性清理。
 */
export async function getTrash(userId: string): Promise<TrashView> {
  const purgedNow = await purgeExpired(userId);

  const rows = await db
    .select({
      id: sourceCards.id,
      title: sourceCards.title,
      url: sourceCards.url,
      site: sourceCards.site,
      summaryShort: sourceCards.summaryShort,
      categoryId: sourceCards.categoryId,
      categoryName: categories.name,
      deletedAt: sourceCards.deletedAt,
      isSeed: sourceCards.isSeed,
      chunkCount: sql<number>`(
        select count(*)::int from ${contentChunks} where ${contentChunks.cardId} = ${sourceCards.id}
      )`,
      citationCount: sql<number>`(
        select count(*)::int from ${knowledgeCitations} where ${knowledgeCitations.cardId} = ${sourceCards.id}
      )`,
    })
    .from(sourceCards)
    .leftJoin(categories, eq(sourceCards.categoryId, categories.id))
    .where(and(eq(sourceCards.userId, userId), isNotNull(sourceCards.deletedAt)))
    .orderBy(desc(sourceCards.deletedAt));

  const now = Date.now();
  const items: TrashItem[] = rows
    .filter((r): r is typeof r & { deletedAt: Date } => r.deletedAt !== null)
    .map((r) => {
      const elapsedDays = (now - r.deletedAt.getTime()) / (24 * 60 * 60 * 1000);
      return {
        id: r.id,
        title: r.title,
        url: r.url,
        site: r.site,
        summaryShort: r.summaryShort,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        deletedAt: r.deletedAt,
        daysLeft: Math.max(0, Math.ceil(TRASH_RETENTION_DAYS - elapsedDays)),
        chunkCount: Number(r.chunkCount),
        citationCount: Number(r.citationCount),
        isSeed: r.isSeed,
      };
    });

  return { items, retentionDays: TRASH_RETENTION_DAYS, purgedNow };
}

/**
 * 从回收站还原。
 *
 * ★ 还原不重跑链路 ★
 * 卡片的所有状态（正文、摘要、标签、类别）都还在，软删除只是加了个时间戳。
 * 重跑既浪费钱也可能得到不同结果，让用户以为还原改变了内容。
 */
export async function restoreCard(
  userId: string,
  cardId: string,
): Promise<{ restored: boolean; title: string } | null> {
  const rows = await db
    .select({ id: sourceCards.id, title: sourceCards.title, deletedAt: sourceCards.deletedAt })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), eq(sourceCards.id, cardId)))
    .limit(1);

  const card = rows[0];
  if (!card) return null;
  if (card.deletedAt === null) return { restored: false, title: card.title };

  await db
    .update(sourceCards)
    .set({ deletedAt: null, updatedAt: new Date() })
    .where(eq(sourceCards.id, cardId));

  return { restored: true, title: card.title };
}

/**
 * 立即彻底删除单条（不等 30 天）。
 */
export async function purgeCard(
  userId: string,
  cardId: string,
): Promise<{ purged: boolean; title: string; affectedCitations: number } | null> {
  const rows = await db
    .select({ id: sourceCards.id, title: sourceCards.title, deletedAt: sourceCards.deletedAt })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), eq(sourceCards.id, cardId)))
    .limit(1);

  const card = rows[0];
  if (!card) return null;
  // 只允许彻底删除已经在回收站里的 —— 避免一步误操作就不可恢复
  if (card.deletedAt === null) {
    return { purged: false, title: card.title, affectedCitations: 0 };
  }

  const cits = await db
    .select({ n: count() })
    .from(knowledgeCitations)
    .where(eq(knowledgeCitations.cardId, cardId));
  const affected = Number(cits[0]?.n ?? 0);

  // 引用由外键 set null 保留下来，只是失去可点击的来源
  await db.delete(sourceCards).where(eq(sourceCards.id, cardId));

  return { purged: true, title: card.title, affectedCitations: affected };
}

/** 清空回收站 */
export async function emptyTrash(userId: string): Promise<{ purged: number }> {
  const rows = await db
    .select({ id: sourceCards.id })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), isNotNull(sourceCards.deletedAt)));

  let purged = 0;
  for (const r of rows) {
    const result = await purgeCard(userId, r.id);
    if (result?.purged) purged += 1;
  }
  return { purged };
}

/** 回收站条目数，用于导航角标 */
export async function countTrash(userId: string): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), isNotNull(sourceCards.deletedAt)));
  return Number(rows[0]?.n ?? 0);
}

/** 未删除卡片数，用于对照 */
export async function countActiveCards(userId: string): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), isNull(sourceCards.deletedAt)));
  return Number(rows[0]?.n ?? 0);
}
