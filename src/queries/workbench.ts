import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';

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
  users,
} from '@/db/schema';
import {
  IMPACT,
  type BlockSection,
  type ChangeType,
  type CitationLevel,
  type ImpactType,
  type Resolution,
  type Stage,
  type StepStatus,
  type TagKind,
} from '@/lib/constants';

/* ==========================================================================
   视图模型
   --------------------------------------------------------------------------
   刻意不把数据库行直接送进组件。原因是「知识条目数」这类字段必须是派生值，
   一旦把行原样透出去，早晚会有人在某张表上加一个 itemCount 列缓存它，
   然后计数器就又变成一个可能对不上的数字。
   ========================================================================== */

export interface CardImpactSummary {
  type: ImpactType;
  count: number;
}

export interface CardView {
  id: string;
  url: string;
  site: string;
  title: string;
  summaryShort: string;
  stage: Stage;
  stepStatus: StepStatus;
  stageNote: string;
  failReason: string | null;
  failDetail: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryConf: number;
  categoryPendingReview: boolean;
  isSeed: boolean;
  isManualText: boolean;
  createdAt: Date;
  tags: Array<{ kind: TagKind; name: string }>;
  impacts: CardImpactSummary[];
  /** 已完成步骤数，用于「步骤 n/5」 */
  completedSteps: number;
}

export interface KbView {
  id: string;
  name: string;
  /** 派生值：当前版本下未归档的知识块数 */
  itemCount: number;
  versionNumber: number;
  sourceCount: number;
  unreadCount: number;
  updatedAt: Date;
}

export interface ChangeFeedView {
  id: string;
  type: ImpactType;
  text: string;
  body: string;
  quote: string;
  citeLabel: string;
  kbId: string;
  kbName: string;
  kbVersionNumber: number | null;
  disputeId: string | null;
  isOpen: boolean;
  resolved: boolean;
  resolutionLabel: string | null;
  evidenceChunkIndex: number | null;
  createdAt: Date;
}

export interface SilentLogView {
  id: string;
  type: ImpactType;
  reason: string;
  createdAt: Date;
}

export interface WorkbenchData {
  userId: string;
  cards: CardView[];
  kbs: KbView[];
  changeFeed: ChangeFeedView[];
  silentLogs: SilentLogView[];
  todayCount: number;
  processingCount: number;
  needsAttentionCount: number;
  totalItemCount: number;
  weeklyAddedCount: number;
}

export interface KbBlockView {
  id: string;
  blockKey: string;
  section: BlockSection;
  title: string;
  body: string;
  enrichNote: string | null;
  changeType: ChangeType | null;
  userLocked: boolean;
  archived: boolean;
  fromResolution: Resolution | null;
  citations: Array<{
    id: string;
    quote: string;
    sourceLabel: string;
    citationLevel: CitationLevel;
    cardId: string | null;
    chunkIndex: number | null;
  }>;
}

/* ==========================================================================
   查询
   ========================================================================== */

/**
 * 单用户模式：取第一个用户。
 * 这里刻意不缓存到模块级变量 —— Serverless 每次调用可能是新实例，
 * 而模块级缓存在实例复用时又会跨请求存活，是常见的状态泄漏来源。
 */
export async function getOwnerUserId(): Promise<string | null> {
  const row = await db.select({ id: users.id }).from(users).orderBy(users.createdAt).limit(1);
  return row[0]?.id ?? null;
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function daysAgo(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

export async function getWorkbenchData(userId: string): Promise<WorkbenchData> {
  const [cardRows, kbRows, feedRows, silentRows] = await Promise.all([
    loadCards(userId),
    loadKbs(userId),
    loadChangeFeed(userId),
    loadSilentLogs(userId),
  ]);

  const todayStart = startOfToday();
  const todayCount = cardRows.filter((c) => c.createdAt >= todayStart).length;
  const processingCount = cardRows.filter((c) =>
    (['submitted', 'parsing', 'snapshotting', 'ai'] as Stage[]).includes(c.stage),
  ).length;
  /* 「待我处理」= 需要人做决定的总数。
     ★ 必须包含 categoryPendingReview ★
     低置信度卡片的 stage 是 'done'，只数 'unclassified' 会漏掉它们，
     于是角标显示的数字比实际待办少 —— 用户以为清完了，其实没有。
     这类计数错误比样式问题严重：它让人基于错的数字判断「还有没有活儿」。 */
  const needsAttentionCount =
    cardRows.filter(
      (c) => c.categoryPendingReview || c.stage === 'unclassified' || c.stage === 'failed',
    ).length + kbRows.reduce((sum, k) => sum + k.unreadCount, 0);

  return {
    userId,
    cards: cardRows,
    kbs: kbRows,
    changeFeed: feedRows,
    silentLogs: silentRows,
    todayCount,
    processingCount,
    needsAttentionCount,
    totalItemCount: kbRows.reduce((sum, k) => sum + k.itemCount, 0),
    weeklyAddedCount: await countWeeklyAdded(userId),
  };
}

async function loadCards(userId: string): Promise<CardView[]> {
  /* ★ 排序：待我处理的优先，其次才是时间倒序 ★
     v1 是纯 desc(createdAt)，结果需要人处理的卡片散落在列表各处 ——
     待确认类别的卡在第三位、两张失败卡在最前面，纯属时间戳的偶然。

     收件箱的用途是「清掉待办」，排序必须服务于这件事：
       1. 待分类确认（必须由人做知识判断，不可替代）
       2. 解析失败（重试或手工粘贴，机械操作但也得人动手）
       3. 其余按时间倒序

     用 SQL 表达而不是查回来再 sort：limit 50 是在数据库侧生效的，
     先取 50 条再排序会漏掉第 51 条之外真正待处理的卡。 */
  const rows = await db.query.sourceCards.findMany({
    where: and(eq(sourceCards.userId, userId), isNull(sourceCards.deletedAt)),
    orderBy: [
      sql`case
            when ${sourceCards.categoryPendingReview} then 0
            when ${sourceCards.stage} = 'failed' then 1
            else 2
          end`,
      desc(sourceCards.createdAt),
    ],
    limit: 50,
    with: {
      category: { columns: { name: true } },
      cardTags: {
        where: (t, { eq: e }) => e(t.removedByUser, false),
        with: { tag: { columns: { kind: true, name: true } } },
      },
    },
  });

  if (rows.length === 0) return [];

  const impactsByCard = await loadCardImpacts(rows.map((r) => r.id));

  return rows.map((row) => {
    const steps = Object.values(row.stepStatus);
    return {
      id: row.id,
      url: row.url,
      site: row.site,
      title: row.title,
      summaryShort: row.summaryShort,
      stage: row.stage,
      stepStatus: row.stepStatus,
      stageNote: row.stageNote,
      failReason: row.failReason,
      failDetail: row.failDetail,
      categoryId: row.categoryId,
      categoryName: row.category?.name ?? null,
      categoryConf: row.categoryConf,
      categoryPendingReview: row.categoryPendingReview,
      isSeed: row.isSeed,
      isManualText: row.isManualText,
      createdAt: row.createdAt,
      tags: row.cardTags.map((ct) => ({ kind: ct.tag.kind, name: ct.tag.name })),
      impacts: impactsByCard.get(row.id) ?? [],
      completedSteps: steps.filter((v) => v === 'ok' || v === 'skipped').length,
    };
  });
}

/**
 * 卡片对知识库的影响。
 *
 * 这里刻意从「引用 → 知识块」反推，而不是在卡片上存一个 impacts 字段：
 * 影响的事实来源是「这张卡片的哪些正文片段被哪些知识块引用了」。
 * 存快照字段就会出现「卡片说自己 ADD 了 2 条，但知识库里只找到 1 条」的漂移，
 * 而这恰恰是产品最不能出错的地方 —— 界面上写的变化必须真的发生了。
 */
async function loadCardImpacts(cardIds: string[]): Promise<Map<string, CardImpactSummary[]>> {
  const result = new Map<string, CardImpactSummary[]>();
  if (cardIds.length === 0) return result;

  const rows = await db
    .select({
      cardId: knowledgeCitations.cardId,
      changeType: knowledgeBlocks.changeType,
      blockKey: knowledgeBlocks.blockKey,
    })
    .from(knowledgeCitations)
    .innerJoin(knowledgeBlocks, eq(knowledgeCitations.blockId, knowledgeBlocks.id))
    .innerJoin(knowledgeBases, eq(knowledgeBlocks.kbId, knowledgeBases.id))
    // 只统计「当前版本」里的块 —— 历史版本里的块不代表现在的状态
    .where(
      and(
        inArray(knowledgeCitations.cardId, cardIds),
        eq(knowledgeBlocks.versionId, knowledgeBases.currentVersionId),
        eq(knowledgeBlocks.archived, false),
      ),
    );

  // 同一张卡片可能在同一个块上有多条引用，按 blockKey 去重后再计数
  const seen = new Map<string, Set<string>>();
  const counts = new Map<string, Map<ImpactType, number>>();

  for (const row of rows) {
    if (!row.cardId) continue;
    const type: ImpactType =
      row.changeType === 'ENRICH' ? IMPACT.ENRICH : row.changeType === 'ADD' ? IMPACT.ADD : IMPACT.ADD;

    const seenKey = `${row.cardId}::${type}`;
    let set = seen.get(seenKey);
    if (!set) {
      set = new Set();
      seen.set(seenKey, set);
    }
    if (set.has(row.blockKey)) continue;
    set.add(row.blockKey);

    let byType = counts.get(row.cardId);
    if (!byType) {
      byType = new Map();
      counts.set(row.cardId, byType);
    }
    byType.set(type, (byType.get(type) ?? 0) + 1);
  }

  // CONFLICT 不来自引用，来自分歧；从变更流里补进来
  const conflictRows = await db
    .select({ cardId: changeFeedItems.cardId })
    .from(changeFeedItems)
    .where(
      and(
        inArray(changeFeedItems.cardId, cardIds),
        eq(changeFeedItems.type, IMPACT.CONFLICT),
        eq(changeFeedItems.undone, false),
      ),
    );
  for (const row of conflictRows) {
    if (!row.cardId) continue;
    let byType = counts.get(row.cardId);
    if (!byType) {
      byType = new Map();
      counts.set(row.cardId, byType);
    }
    byType.set(IMPACT.CONFLICT, (byType.get(IMPACT.CONFLICT) ?? 0) + 1);
  }

  // 固定顺序：ADD → ENRICH → CONFLICT，保证界面不因查询顺序而抖动
  const order: ImpactType[] = [IMPACT.ADD, IMPACT.ENRICH, IMPACT.CONFLICT];
  for (const [cardId, byType] of counts) {
    result.set(
      cardId,
      order
        .filter((t) => byType.has(t))
        .map((t) => ({ type: t, count: byType.get(t) ?? 0 })),
    );
  }
  return result;
}

async function loadKbs(userId: string): Promise<KbView[]> {
  const rows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      unreadCount: knowledgeBases.unreadCount,
      updatedAt: knowledgeBases.updatedAt,
      currentVersionId: knowledgeBases.currentVersionId,
      versionNumber: knowledgeVersions.versionNumber,
      sortOrder: categories.sortOrder,
      /* ★ itemCount 是派生值，不是列 ★
         demo 里它是装饰性数字（写 19 而实际只有 2 块）。
         保留那种数字会让「知识库真的变了」变成一个骗人的计数器。 */
      itemCount: sql<number>`(
        select count(*)::int from ${knowledgeBlocks}
        where ${knowledgeBlocks.versionId} = ${knowledgeBases.currentVersionId}
          and ${knowledgeBlocks.archived} = false
      )`,
      /* 来源卡片数同样派生：当前版本里所有块引用到的去重卡片数 */
      sourceCount: sql<number>`(
        select count(distinct kc.card_id)::int
        from knowledge_citations kc
        join knowledge_blocks kb2 on kb2.id = kc.block_id
        where kb2.version_id = ${knowledgeBases.currentVersionId}
          and kc.card_id is not null
      )`,
    })
    .from(knowledgeBases)
    .innerJoin(categories, eq(knowledgeBases.categoryId, categories.id))
    .leftJoin(knowledgeVersions, eq(knowledgeBases.currentVersionId, knowledgeVersions.id))
    .where(eq(knowledgeBases.userId, userId))
    .orderBy(desc(knowledgeBases.updatedAt), categories.sortOrder);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    itemCount: r.itemCount ?? 0,
    versionNumber: r.versionNumber ?? 1,
    sourceCount: r.sourceCount ?? 0,
    unreadCount: r.unreadCount,
    updatedAt: r.updatedAt,
  }));
}

/**
 * L2 变更流。
 * CONFLICT 置顶且默认展开，其余按时间倒序 —— 可见度与「是否需要人的判断」成正比。
 * 常驻上限 3 条：8 张卡片入库后右栏仍需保留 ≥60% 垂直空间给知识库内容本身。
 */
const CHANGE_FEED_RESIDENT_LIMIT = 3;

async function loadChangeFeed(userId: string): Promise<ChangeFeedView[]> {
  const rows = await db
    .select({
      id: changeFeedItems.id,
      type: changeFeedItems.type,
      text: changeFeedItems.text,
      body: changeFeedItems.body,
      quote: changeFeedItems.quote,
      citeLabel: changeFeedItems.citeLabel,
      kbId: changeFeedItems.kbId,
      kbName: knowledgeBases.name,
      kbVersionNumber: changeFeedItems.kbVersionNumber,
      disputeId: changeFeedItems.disputeId,
      isOpen: changeFeedItems.isOpen,
      resolved: changeFeedItems.resolved,
      resolutionLabel: changeFeedItems.resolutionLabel,
      evidenceChunkIndex: contentChunks.chunkIndex,
      createdAt: changeFeedItems.createdAt,
    })
    .from(changeFeedItems)
    .innerJoin(knowledgeBases, eq(changeFeedItems.kbId, knowledgeBases.id))
    .leftJoin(contentChunks, eq(changeFeedItems.evidenceChunkId, contentChunks.id))
    .where(and(eq(changeFeedItems.userId, userId), eq(changeFeedItems.undone, false)))
    .orderBy(desc(changeFeedItems.createdAt))
    .limit(20);

  const conflicts = rows.filter((r) => r.type === IMPACT.CONFLICT && !r.resolved);
  const others = rows.filter((r) => !(r.type === IMPACT.CONFLICT && !r.resolved));

  return [...conflicts, ...others.slice(0, CHANGE_FEED_RESIDENT_LIMIT)].map((r) => ({
    ...r,
    evidenceChunkIndex: r.evidenceChunkIndex ?? null,
  }));
}

async function loadSilentLogs(userId: string): Promise<SilentLogView[]> {
  const rows = await db
    .select({
      id: silentLogs.id,
      type: silentLogs.type,
      reason: silentLogs.reason,
      createdAt: silentLogs.createdAt,
    })
    .from(silentLogs)
    .where(eq(silentLogs.userId, userId))
    .orderBy(desc(silentLogs.createdAt))
    .limit(6);
  return rows;
}

/**
 * 本周新增知识条目数。
 * 这是北极星指标「每周被知识库有效吸收的来源卡片数」的一半 ——
 * 完整指标在 /api/metrics 里算，这里只取界面需要的那个数。
 */
async function countWeeklyAdded(userId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(knowledgeBlocks)
    .innerJoin(knowledgeBases, eq(knowledgeBlocks.kbId, knowledgeBases.id))
    .where(
      and(
        eq(knowledgeBases.userId, userId),
        eq(knowledgeBlocks.versionId, knowledgeBases.currentVersionId),
        eq(knowledgeBlocks.archived, false),
        gte(knowledgeBlocks.createdAt, daysAgo(7)),
      ),
    );
  return rows[0]?.n ?? 0;
}

/**
 * 未裁定分歧总数。
 *
 * 单独抽出来是因为 Nav 每一页都要用它挂未读角标 ——
 * 让每个页面自己写一遍这个查询，早晚会有一页写漏 where 条件，
 * 于是角标数在不同页面显示不同的值。
 */
export async function countOpenDisputes(userId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(disputes)
    .innerJoin(knowledgeBases, eq(disputes.kbId, knowledgeBases.id))
    .where(and(eq(knowledgeBases.userId, userId), eq(disputes.status, 'open')));
  return Number(rows[0]?.n ?? 0);
}
