/**
 * 知识库全页查询
 * ===========================================================================
 * 六段结构（KB_PAGE_SECTIONS）：
 *   1 类别概览      2 核心知识      3 方法与实践
 *   4 案例与证据    5 分歧与待验证  6 最近更新
 *
 * ★ 第 5 段「分歧与待验证」不折叠 ★
 * 它是这个产品诚实度的门面：系统承认自己没能力裁定的地方，
 * 必须和已确定的知识摆在同一层级、同样醒目。折叠起来就等于藏起来。
 *
 * ★ 条目数一律派生，不存缓存列 ★
 * 缓存列会与实际内容不一致，而计数器是用户判断「知识库有没有长大」的依据。
 * ===========================================================================
 */

import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';

import { db } from '@/db';
import {
  categories,
  changeFeedItems,
  contentChunks,
  disputes,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  silentLogs,
  sourceCards,
} from '@/db/schema';
import { RESOLUTION, type BlockSection, type ChangeType, type ImpactType } from '@/lib/constants';

export interface KbCitation {
  sourceLabel: string;
  chunkIndex: number | null;
  cardId: string | null;
  cardTitle: string | null;
  quote: string;
  citationLevel: string;
  /** 来源卡片是否已被删除 —— 引用必须诚实 */
  sourceDeleted: boolean;
}

export interface KbBlock {
  id: string;
  blockKey: string;
  section: BlockSection;
  title: string;
  body: string;
  enrichNote: string | null;
  changeType: ChangeType | null;
  userLocked: boolean;
  fromResolution: string | null;
  citations: KbCitation[];
  /** 是否在最近一次更新中变化 —— 决定是否挂「本次新增/本次补充」标 */
  changedInLatest: boolean;
}

export interface KbDisputeCard {
  id: string;
  status: string;
  resolution: string | null;
  topic: string;
  why: string;
  oldLabel: string;
  oldBody: string;
  oldQuote: string;
  oldSourceLabel: string;
  newLabel: string;
  newBody: string;
  newQuote: string;
  newSourceLabel: string;
  recommendedExit: string;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface KbFeedItem {
  id: string;
  type: ImpactType;
  text: string;
  body: string;
  quote: string;
  citeLabel: string;
  kbVersionNumber: number | null;
  disputeId: string | null;
  resolved: boolean;
  resolutionLabel: string | null;
  createdAt: Date;
}

export interface KbSilentItem {
  id: string;
  type: ImpactType;
  reason: string;
  createdAt: Date;
}

export interface KbFullPage {
  id: string;
  name: string;
  categoryId: string;
  versionNumber: number;
  overview: string;
  changeSummary: string;
  updatedAt: Date;
  /** 最后一次更新由哪张卡片触发 */
  triggeredByTitle: string | null;
  unreadCount: number;
  /** 派生计数 */
  counts: {
    items: number;
    core: number;
    method: number;
    case: number;
    disputes: number;
    sourceCards: number;
    /** 引用覆盖率百分比 */
    citationCoverage: number;
  };
  bySection: Record<BlockSection, KbBlock[]>;
  disputes: KbDisputeCard[];
  feed: KbFeedItem[];
  silent: KbSilentItem[];
  archivedCount: number;
}

const SECTIONS: BlockSection[] = ['核心知识', '方法与实践', '案例与证据'];

/** 用于列表页 */
export async function listKnowledgeBases(userId: string) {
  return db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      categoryId: knowledgeBases.categoryId,
      unreadCount: knowledgeBases.unreadCount,
      updatedAt: knowledgeBases.updatedAt,
      versionNumber: knowledgeVersions.versionNumber,
      sortOrder: categories.sortOrder,
      /* ★ 列表页要能说明「这个知识库里有什么」★
         之前只返回计数（N 条知识 / N 张卡片），
         于是列表页每张卡片都是一串数字，看不出内容差异 ——
         用户得逐个点进去才知道哪个是自己要找的。
         overview 是知识库的一句话概述，库里本来就有，只是没被用上。 */
      overview: knowledgeVersions.overview,
      /* 最近一条知识的标题。比「最后更新 3 天前」有信息量得多：
         它直接展示了这个库最新长出了什么。 */
      latestBlockTitle: sql<string | null>`(
        select ${knowledgeBlocks.title} from ${knowledgeBlocks}
        where ${knowledgeBlocks.versionId} = ${knowledgeBases.currentVersionId}
          and ${knowledgeBlocks.archived} = false
        order by ${knowledgeBlocks.orderIndex} asc
        limit 1
      )`,
      itemCount: sql<number>`(
        select count(*)::int from ${knowledgeBlocks}
        where ${knowledgeBlocks.versionId} = ${knowledgeBases.currentVersionId}
          and ${knowledgeBlocks.archived} = false
      )`,
      cardCount: sql<number>`(
        select count(*)::int from ${sourceCards}
        where ${sourceCards.categoryId} = ${knowledgeBases.categoryId}
          and ${sourceCards.deletedAt} is null
      )`,
      openDisputeCount: sql<number>`(
        select count(*)::int from ${disputes}
        where ${disputes.kbId} = ${knowledgeBases.id} and ${disputes.status} = 'open'
      )`,
    })
    .from(knowledgeBases)
    .leftJoin(knowledgeVersions, eq(knowledgeBases.currentVersionId, knowledgeVersions.id))
    .leftJoin(categories, eq(knowledgeBases.categoryId, categories.id))
    .where(eq(knowledgeBases.userId, userId))
    .orderBy(asc(categories.sortOrder));
}

/**
 * 读取知识库全页。
 */
export async function getKnowledgeBase(kbId: string): Promise<KbFullPage | null> {
  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      categoryId: knowledgeBases.categoryId,
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
      updatedAt: knowledgeBases.updatedAt,
      userId: knowledgeBases.userId,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);

  const kb = kbRows[0];
  if (!kb?.currentVersionId) return null;

  const vRows = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
      changeSummary: knowledgeVersions.changeSummary,
      createdAt: knowledgeVersions.createdAt,
      parentVersionId: knowledgeVersions.parentVersionId,
      triggeredByTitle: sourceCards.title,
    })
    .from(knowledgeVersions)
    .leftJoin(sourceCards, eq(knowledgeVersions.createdByCardId, sourceCards.id))
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const version = vRows[0];
  if (!version) return null;

  /* ---- 知识块 + 引用 ------------------------------------------------- */
  const blockRows = await db
    .select({
      id: knowledgeBlocks.id,
      blockKey: knowledgeBlocks.blockKey,
      section: knowledgeBlocks.section,
      title: knowledgeBlocks.title,
      body: knowledgeBlocks.body,
      enrichNote: knowledgeBlocks.enrichNote,
      changeType: knowledgeBlocks.changeType,
      userLocked: knowledgeBlocks.userLocked,
      archived: knowledgeBlocks.archived,
      fromResolution: knowledgeBlocks.fromResolution,
      orderIndex: knowledgeBlocks.orderIndex,
      createdAt: knowledgeBlocks.createdAt,
    })
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, version.id))
    .orderBy(asc(knowledgeBlocks.orderIndex), asc(knowledgeBlocks.createdAt));

  const citRows = await db
    .select({
      blockId: knowledgeCitations.blockId,
      sourceLabel: knowledgeCitations.sourceLabel,
      quote: knowledgeCitations.quote,
      citationLevel: knowledgeCitations.citationLevel,
      cardId: knowledgeCitations.cardId,
      cardTitle: sourceCards.title,
      cardDeletedAt: sourceCards.deletedAt,
      chunkIndex: contentChunks.chunkIndex,
    })
    .from(knowledgeCitations)
    .innerJoin(knowledgeBlocks, eq(knowledgeCitations.blockId, knowledgeBlocks.id))
    .leftJoin(sourceCards, eq(knowledgeCitations.cardId, sourceCards.id))
    .leftJoin(contentChunks, eq(knowledgeCitations.chunkId, contentChunks.id))
    .where(eq(knowledgeBlocks.versionId, version.id));

  const citsByBlock = new Map<string, KbCitation[]>();
  for (const c of citRows) {
    const list = citsByBlock.get(c.blockId) ?? [];
    list.push({
      sourceLabel: c.sourceLabel,
      chunkIndex: c.chunkIndex,
      cardId: c.cardId,
      cardTitle: c.cardTitle,
      quote: c.quote,
      citationLevel: c.citationLevel,
      /* ★ 引用必须诚实 ★
         来源卡片被彻底删除后 cardId 会被外键置空（onDelete: set null），
         但 quote 与 sourceLabel 还在。界面上显示「来源已删除」而不是
         假装引用完好，也不是把这条知识改成无引用。 */
      sourceDeleted: c.cardId !== null && c.cardDeletedAt !== null,
    });
    citsByBlock.set(c.blockId, list);
  }

  /* 判断哪些块在最近一次更新中变化：与父版本比对 blockKey + body。
     这决定「本次新增 / 本次补充」标要不要挂 —— 挂错会让用户
     以为某条老知识刚变过。 */
  const changedKeys = new Set<string>();
  if (version.parentVersionId) {
    const prev = await db
      .select({
        blockKey: knowledgeBlocks.blockKey,
        body: knowledgeBlocks.body,
        enrichNote: knowledgeBlocks.enrichNote,
      })
      .from(knowledgeBlocks)
      .where(eq(knowledgeBlocks.versionId, version.parentVersionId));
    const prevByKey = new Map(prev.map((p) => [p.blockKey, p]));
    for (const b of blockRows) {
      const p = prevByKey.get(b.blockKey);
      if (!p || p.body !== b.body || (p.enrichNote ?? '') !== (b.enrichNote ?? '')) {
        changedKeys.add(b.blockKey);
      }
    }
  } else {
    // v1：全部是新的，但不挂「本次新增」标 —— 那会让首屏全是标签，噪音过大
  }

  const active = blockRows.filter((b) => !b.archived);
  const bySection: Record<BlockSection, KbBlock[]> = {
    核心知识: [],
    方法与实践: [],
    案例与证据: [],
  };

  for (const b of active) {
    bySection[b.section].push({
      id: b.id,
      blockKey: b.blockKey,
      section: b.section,
      title: b.title,
      body: b.body,
      enrichNote: b.enrichNote,
      changeType: b.changeType,
      userLocked: b.userLocked,
      fromResolution: b.fromResolution,
      citations: citsByBlock.get(b.id) ?? [],
      changedInLatest: changedKeys.has(b.blockKey),
    });
  }

  /* ---- 分歧与待验证 --------------------------------------------------
     ★ 包含未裁定的，也包含裁定为 keep_old 的 ★
     keep_old 的语义是「新证据未采纳，但保留在分歧区备查」。
     只查 open 会让那条新证据从界面上彻底消失。 */
  const disputeRows = await db
    .select({
      id: disputes.id,
      status: disputes.status,
      resolution: disputes.resolution,
      topic: disputes.topic,
      why: disputes.why,
      oldLabel: disputes.oldLabel,
      oldBody: disputes.oldBody,
      oldQuote: disputes.oldQuote,
      oldSourceLabel: disputes.oldSourceLabel,
      newLabel: disputes.newLabel,
      newBody: disputes.newBody,
      newQuote: disputes.newQuote,
      newSourceLabel: disputes.newSourceLabel,
      outcomes: disputes.outcomes,
      createdAt: disputes.createdAt,
      resolvedAt: disputes.resolvedAt,
    })
    .from(disputes)
    .where(
      and(
        eq(disputes.kbId, kbId),
        or(eq(disputes.status, 'open'), eq(disputes.resolution, RESOLUTION.KEEP_OLD)),
      ),
    )
    .orderBy(asc(disputes.status), desc(disputes.createdAt));

  const disputeCards: KbDisputeCard[] = disputeRows.map((d) => {
    const outcomes = (d.outcomes ?? {}) as Record<string, { recommended?: boolean; label?: string }>;
    const rec = Object.entries(outcomes).find(([, v]) => v?.recommended === true);
    return {
      id: d.id,
      status: d.status,
      resolution: d.resolution,
      topic: d.topic,
      why: d.why,
      oldLabel: d.oldLabel,
      oldBody: d.oldBody,
      oldQuote: d.oldQuote,
      oldSourceLabel: d.oldSourceLabel,
      newLabel: d.newLabel,
      newBody: d.newBody,
      newQuote: d.newQuote,
      newSourceLabel: d.newSourceLabel,
      // 默认推荐「两者并存」：真实冲突多数是适用条件问题而非对错问题
      recommendedExit: rec?.[1]?.label ?? '两者并存并标注适用条件',
      createdAt: d.createdAt,
      resolvedAt: d.resolvedAt,
    };
  });

  /* ---- 最近更新 ------------------------------------------------------ */
  const feedRows = await db
    .select({
      id: changeFeedItems.id,
      type: changeFeedItems.type,
      text: changeFeedItems.text,
      body: changeFeedItems.body,
      quote: changeFeedItems.quote,
      citeLabel: changeFeedItems.citeLabel,
      kbVersionNumber: changeFeedItems.kbVersionNumber,
      disputeId: changeFeedItems.disputeId,
      resolved: changeFeedItems.resolved,
      resolutionLabel: changeFeedItems.resolutionLabel,
      createdAt: changeFeedItems.createdAt,
    })
    .from(changeFeedItems)
    .where(eq(changeFeedItems.kbId, kbId))
    .orderBy(desc(changeFeedItems.createdAt))
    .limit(12);

  /* 静默日志：DUPLICATE 与 IGNORE 不进主流，但必须可审计。
     放在「最近更新」段末尾、用最弱的视觉层级 —— 可见度与
     「是否需要人的判断」成正比。 */
  const silentRows = await db
    .select({
      id: silentLogs.id,
      type: silentLogs.type,
      reason: silentLogs.reason,
      createdAt: silentLogs.createdAt,
    })
    .from(silentLogs)
    .where(eq(silentLogs.kbId, kbId))
    .orderBy(desc(silentLogs.createdAt))
    .limit(8);

  /* ---- 派生计数 ------------------------------------------------------ */
  const cardCountRows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sourceCards)
    .where(and(eq(sourceCards.categoryId, kb.categoryId), isNull(sourceCards.deletedAt)));

  const withCitation = active.filter((b) => (citsByBlock.get(b.id) ?? []).length > 0).length;
  const coverage = active.length === 0 ? 100 : Math.round((100 * withCitation) / active.length);

  return {
    id: kb.id,
    name: kb.name,
    categoryId: kb.categoryId,
    versionNumber: version.versionNumber,
    overview: version.overview,
    changeSummary: version.changeSummary,
    updatedAt: kb.updatedAt,
    triggeredByTitle: version.triggeredByTitle,
    unreadCount: kb.unreadCount,
    counts: {
      items: active.length,
      core: bySection.核心知识.length,
      method: bySection.方法与实践.length,
      case: bySection.案例与证据.length,
      disputes: disputeCards.filter((d) => d.status === 'open').length,
      sourceCards: Number(cardCountRows[0]?.n ?? 0),
      citationCoverage: coverage,
    },
    bySection,
    disputes: disputeCards,
    feed: feedRows.map((f) => ({ ...f, type: f.type as ImpactType })),
    silent: silentRows.map((s) => ({ ...s, type: s.type as ImpactType })),
    archivedCount: blockRows.filter((b) => b.archived).length,
  };
}

export { SECTIONS };
