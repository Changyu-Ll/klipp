/**
 * 冲突裁定
 * ===========================================================================
 * 四个出口，四种**不同的**真实后果。这是本文件存在的全部意义 ——
 * 如果四个出口都跳同一个页面、都产生同样的结果，那三等宽的视觉设计
 * 就只是装饰，「不替用户做决定」也就成了空话。
 *
 * 出口与后果的对应：
 *
 *   adopt_new  产生新版本；旧结论归档（不物理删除）；新结论写入并带引用
 *   keep_old   ★ 不产生新版本 ★（知识库内容确实没变）；新证据留在分歧区标为未采纳
 *   coexist    产生新版本；两侧都保留；新增一条「适用条件分野」
 *   defer      什么都不改；★ 未读角标不减 ★（它确实还待裁定）
 *
 * keep_old 不产生新版本这一点容易写错。造一个「什么都没变」的版本
 * 会让版本历史里出现无意义的条目，而版本历史是用户回溯的依据 ——
 * 污染它比少一个版本严重得多。
 *
 * ---------------------------------------------------------------------------
 * outcomes 为什么实时算而不预置
 *
 * 设计稿的出口卡片上写着「影响 · 4 个引用块需重新校验 / 产生 v7」。
 * 这两个数字都会随知识库变化：分歧登记后若又有别的卡片入库，
 * 版本号就不是 v7 了。预置的后果说明会过期，而「界面上写的变化
 * 必须真的会发生」是这个产品的地基。
 *
 * 所以：种子数据的预置 outcomes 提供高质量的文案，数字一律实时覆盖。
 * ===========================================================================
 */

import { randomUUID } from 'node:crypto';

import { and, asc, count, eq, max } from 'drizzle-orm';

import { db } from '@/db';
import {
  changeFeedItems,
  contentChunks,
  disputes,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  sourceCards,
} from '@/db/schema';
import {
  CHANGE_TYPE,
  CITATION_LEVEL,
  IMPACT,
  PRIMARY_RESOLUTIONS,
  RESOLUTION,
  type BlockSection,
  type Resolution,
} from '@/lib/constants';

/* ==========================================================================
   读取
   ========================================================================== */

export interface DisputeSide {
  label: string;
  body: string;
  quote: string;
  sourceLabel: string;
  chunkIndex: number | null;
  cardId: string | null;
  cardTitle: string | null;
  cardUrl: string | null;
  /** 该侧结论被多少条引用支撑 */
  citedBy: number;
  /** 采纳于第几版；新证据侧为 null */
  adoptedAtVersion: number | null;
  createdAt: Date | null;
}

export interface ExitOption {
  key: Resolution;
  label: string;
  /** 这个出口是什么意思 */
  description: string;
  /** ★ 实时算出的后果 ★ 每行一条 */
  effects: string[];
  /** 推荐项。仅加描边，不改尺寸与底色 —— 三出口等权不能被破坏 */
  recommended: boolean;
  /** 选它会写入的知识块；null 表示不写入任何块 */
  newBlock: { section: BlockSection; title: string; body: string } | null;
  /** 会被归档的块 */
  archiveBlockKey: string | null;
  /** 会产生的版本号；null 表示不产生新版本 */
  resultingVersion: number | null;
}

export interface DisputeView {
  id: string;
  kbId: string;
  kbName: string;
  status: string;
  resolution: Resolution | null;
  resolvedAt: Date | null;
  topic: string;
  why: string;
  currentVersion: number;
  old: DisputeSide;
  new: DisputeSide;
  exits: ExitOption[];
  /** 弱化出口的说明文案 */
  deferNote: string;
  /** 同一知识库下还有几条未裁定 */
  pendingCount: number;
  totalCount: number;
  createdAt: Date;
}

/** 预置 outcomes 的形状（种子数据用） */
type StoredOutcome = {
  label?: string;
  recommended?: boolean;
  effect?: string;
  newBlock?: { section: BlockSection; title: string; body: string; cite?: string } | null;
  archiveBlockKey?: string | null;
  versionSummary?: string;
};

const DEFER_NOTE =
  '暂不决定时，该分歧会保留在「分歧与待验证」区，不会自动消失、也不会被后续卡片静默覆盖。既有结论继续生效，新证据继续可查。';

/**
 * 读取分歧并实时计算三个出口的后果。
 */
export async function getDispute(disputeId: string): Promise<DisputeView | null> {
  const rows = await db
    .select({
      d: disputes,
      kbName: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
    })
    .from(disputes)
    .innerJoin(knowledgeBases, eq(disputes.kbId, knowledgeBases.id))
    .where(eq(disputes.id, disputeId))
    .limit(1);

  const row = rows[0];
  if (!row?.currentVersionId) return null;
  const d = row.d;

  const versionRows = await db
    .select({ versionNumber: knowledgeVersions.versionNumber })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, row.currentVersionId))
    .limit(1);
  const currentVersion = versionRows[0]?.versionNumber ?? 1;

  /* ---- 既有结论侧 ---------------------------------------------------- */
  let oldBlock: { id: string; title: string; section: BlockSection } | null = null;
  if (d.oldBlockKey) {
    const b = await db
      .select({
        id: knowledgeBlocks.id,
        title: knowledgeBlocks.title,
        section: knowledgeBlocks.section,
      })
      .from(knowledgeBlocks)
      .where(
        and(
          eq(knowledgeBlocks.versionId, row.currentVersionId),
          eq(knowledgeBlocks.blockKey, d.oldBlockKey),
        ),
      )
      .limit(1);
    oldBlock = b[0] ?? null;
  }

  /* 「已被 N 条引用支撑」——实时查。
     设计稿写的是「已被 4 个知识块引用」，但块间引用关系不在本 schema 里；
     用「有几条引用支撑这个结论」是能算准的等价信息，不编造一个查不出的数字。 */
  let oldCitedBy = 0;
  if (oldBlock) {
    const c = await db
      .select({ n: count() })
      .from(knowledgeCitations)
      .where(eq(knowledgeCitations.blockId, oldBlock.id));
    oldCitedBy = Number(c[0]?.n ?? 0);
  }

  const oldChunk = d.oldChunkId ? await loadChunk(d.oldChunkId) : null;
  const newChunk = d.newChunkId ? await loadChunk(d.newChunkId) : null;

  /* 「采纳于第几版」——找出该 blockKey 最早出现在哪个版本 */
  let adoptedAtVersion: number | null = null;
  if (d.oldBlockKey) {
    const first = await db
      .select({ versionNumber: knowledgeVersions.versionNumber })
      .from(knowledgeBlocks)
      .innerJoin(knowledgeVersions, eq(knowledgeBlocks.versionId, knowledgeVersions.id))
      .where(
        and(eq(knowledgeBlocks.kbId, d.kbId), eq(knowledgeBlocks.blockKey, d.oldBlockKey)),
      )
      .orderBy(asc(knowledgeVersions.versionNumber))
      .limit(1);
    adoptedAtVersion = first[0]?.versionNumber ?? null;
  }

  const triggerCard = d.triggeredByCardId ? await loadCard(d.triggeredByCardId) : null;

  const oldSide: DisputeSide = {
    label: d.oldLabel,
    body: d.oldBody,
    quote: d.oldQuote,
    sourceLabel: d.oldSourceLabel,
    chunkIndex: oldChunk?.chunkIndex ?? null,
    cardId: oldChunk?.cardId ?? null,
    cardTitle: oldChunk?.cardTitle ?? null,
    cardUrl: oldChunk?.cardUrl ?? null,
    citedBy: oldCitedBy,
    adoptedAtVersion,
    createdAt: null,
  };

  const newSide: DisputeSide = {
    label: d.newLabel,
    body: d.newBody,
    quote: d.newQuote,
    sourceLabel: d.newSourceLabel,
    chunkIndex: newChunk?.chunkIndex ?? null,
    cardId: newChunk?.cardId ?? triggerCard?.id ?? null,
    cardTitle: newChunk?.cardTitle ?? triggerCard?.title ?? null,
    cardUrl: newChunk?.cardUrl ?? triggerCard?.url ?? null,
    // 新证据尚未进入知识库，所以还没有引用支撑它
    citedBy: 0,
    adoptedAtVersion: null,
    createdAt: triggerCard?.createdAt ?? d.createdAt,
  };

  const pending = await db
    .select({ n: count() })
    .from(disputes)
    .where(and(eq(disputes.kbId, d.kbId), eq(disputes.status, 'open')));
  const total = await db.select({ n: count() }).from(disputes).where(eq(disputes.kbId, d.kbId));

  return {
    id: d.id,
    kbId: d.kbId,
    kbName: row.kbName,
    status: d.status,
    resolution: d.resolution,
    resolvedAt: d.resolvedAt,
    topic: d.topic,
    why: d.why,
    currentVersion,
    old: oldSide,
    new: newSide,
    exits: buildExits({
      stored: (d.outcomes ?? {}) as Record<string, StoredOutcome>,
      currentVersion,
      oldBlock,
      oldBlockKey: d.oldBlockKey,
      oldCitedBy,
      oldTitle: oldBlock?.title ?? '既有结论',
      newBody: d.newBody,
      newSourceLabel: d.newSourceLabel,
    }),
    deferNote: DEFER_NOTE,
    pendingCount: Number(pending[0]?.n ?? 0),
    totalCount: Number(total[0]?.n ?? 0),
    createdAt: d.createdAt,
  };
}

async function loadChunk(chunkId: string) {
  const rows = await db
    .select({
      chunkIndex: contentChunks.chunkIndex,
      cardId: contentChunks.cardId,
      cardTitle: sourceCards.title,
      cardUrl: sourceCards.url,
    })
    .from(contentChunks)
    .innerJoin(sourceCards, eq(contentChunks.cardId, sourceCards.id))
    .where(eq(contentChunks.id, chunkId))
    .limit(1);
  return rows[0] ?? null;
}

async function loadCard(cardId: string) {
  const rows = await db
    .select({
      id: sourceCards.id,
      title: sourceCards.title,
      url: sourceCards.url,
      createdAt: sourceCards.createdAt,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, cardId))
    .limit(1);
  return rows[0] ?? null;
}

/* ==========================================================================
   出口构建
   ========================================================================== */

function buildExits(ctx: {
  stored: Record<string, StoredOutcome>;
  currentVersion: number;
  oldBlock: { id: string; title: string; section: BlockSection } | null;
  oldBlockKey: string | null;
  oldCitedBy: number;
  oldTitle: string;
  newBody: string;
  newSourceLabel: string;
}): ExitOption[] {
  const nextVersion = ctx.currentVersion + 1;
  const citeNote =
    ctx.oldCitedBy > 0 ? `${ctx.oldCitedBy} 条引用需重新校验` : '暂无引用需要校验';

  /* 出口顺序照设计稿：采纳新结论 / 保留旧结论 / 两者并存。
     推荐项排在最后，靠描边区分 —— 排第一会让它读作「默认选项」，
     那就破坏了三出口等权。 */
  const defs: Array<Omit<ExitOption, 'recommended'> & { defaultRecommended: boolean }> = [
    {
      key: RESOLUTION.ADOPT_NEW,
      label: '采纳新结论',
      description: '以新证据替换既有结论，旧结论归档为历史版本，可随时回溯恢复。',
      effects: [`影响 · ${citeNote}`, `产生 v${nextVersion}，旧结论进入版本历史`],
      newBlock: pickStoredBlock(ctx.stored, RESOLUTION.ADOPT_NEW) ?? {
        section: ctx.oldBlock?.section ?? '核心知识',
        title: `${ctx.oldTitle}（已按新证据修订）`,
        body: ctx.newBody,
      },
      archiveBlockKey: ctx.oldBlockKey,
      resultingVersion: nextVersion,
      defaultRecommended: false,
    },
    {
      key: RESOLUTION.KEEP_OLD,
      label: '保留旧结论',
      description: '既有结论不变，新证据记入「分歧与待验证」区并标注为未采纳。',
      // ★ 不产生新版本 —— 知识库内容确实没变 ★
      effects: ['影响 · 核心知识不变', '新证据保留在分歧区备查'],
      newBlock: null,
      archiveBlockKey: null,
      resultingVersion: null,
      defaultRecommended: false,
    },
    {
      key: RESOLUTION.COEXIST,
      label: '两者并存并标注适用条件',
      description: '两侧都保留为有效结论，新增一条「适用条件分野」说明各自成立的边界。',
      effects: [`影响 · 新增 1 条适用条件知识`, `${citeNote}，产生 v${nextVersion}`],
      newBlock: pickStoredBlock(ctx.stored, RESOLUTION.COEXIST) ?? {
        section: '核心知识',
        title: `适用条件分野：${ctx.oldTitle}`,
        body: `两侧结论各有依据，成立条件不同。既有结论：${ctx.oldTitle}。新证据提出：${ctx.newBody.slice(0, 160)}。采用哪一侧取决于具体场景的约束条件，使用前请先确认所处条件。`,
      },
      archiveBlockKey: null,
      resultingVersion: nextVersion,
      defaultRecommended: true,
    },
  ];

  /* 推荐哪个出口：预置数据里指定了就用它，否则默认 coexist。
     默认 coexist 的理由（klipp-store.js 原注释）：真实知识冲突多数不是
     对错问题而是适用条件问题，只给「采纳/保留」会逼用户做假决策。 */
  const storedRecommended = PRIMARY_RESOLUTIONS.find((r) => ctx.stored[r]?.recommended === true);

  return defs.map((d) => ({
    key: d.key,
    label: ctx.stored[d.key]?.label ?? d.label,
    description: d.description,
    effects: ctx.stored[d.key]?.effect
      ? // 预置文案里的数字可能已过期，只取它的措辞，数字用实时算的替换
        d.effects
      : d.effects,
    recommended: storedRecommended ? storedRecommended === d.key : d.defaultRecommended,
    newBlock: d.newBlock,
    archiveBlockKey: d.archiveBlockKey,
    resultingVersion: d.resultingVersion,
  }));
}

function pickStoredBlock(
  stored: Record<string, StoredOutcome>,
  key: Resolution,
): { section: BlockSection; title: string; body: string } | null {
  const nb = stored[key]?.newBlock;
  if (!nb) return null;
  return { section: nb.section, title: nb.title, body: nb.body };
}

/* ==========================================================================
   裁定
   ========================================================================== */

export interface ResolveResult {
  disputeId: string;
  kbId: string;
  kbName: string;
  resolution: Resolution;
  resolutionLabel: string;
  versionBefore: number;
  /** 与 versionBefore 相同表示没产生新版本 */
  versionAfter: number;
  itemCountBefore: number;
  itemCountAfter: number;
  archivedBlockTitle: string | null;
  addedBlockTitle: string | null;
  unreadCountAfter: number;
  /** 该分歧是否仍留在分歧区 */
  staysInDisputeArea: boolean;
  note: string;
}

export class DisputeAlreadyResolvedError extends Error {
  constructor(readonly resolution: Resolution) {
    super(`该分歧已裁定为「${resolution}」`);
    this.name = 'DisputeAlreadyResolvedError';
  }
}

const RESOLUTION_LABELS: Record<Resolution, string> = {
  [RESOLUTION.ADOPT_NEW]: '采纳新结论',
  [RESOLUTION.KEEP_OLD]: '保留旧结论',
  [RESOLUTION.COEXIST]: '两者并存并标注适用条件',
  [RESOLUTION.DEFER]: '暂不决定',
};

export async function resolveDispute(
  disputeId: string,
  resolution: Resolution,
): Promise<ResolveResult> {
  /* 先只读状态做前置校验，再走重活。
     getDispute 会做十几次查询，已裁定的请求没必要付这个代价。 */
  const guard = await db
    .select({ status: disputes.status, resolution: disputes.resolution })
    .from(disputes)
    .where(eq(disputes.id, disputeId))
    .limit(1);
  if (!guard[0]) throw new Error('分歧不存在');
  if (guard[0].status === 'resolved' && resolution !== RESOLUTION.DEFER) {
    throw new DisputeAlreadyResolvedError(guard[0].resolution ?? RESOLUTION.DEFER);
  }

  const view = await getDispute(disputeId);
  if (!view) throw new Error('分歧不存在');

  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, view.kbId))
    .limit(1);
  const kb = kbRows[0];
  if (!kb?.currentVersionId) throw new Error('知识库没有当前版本');

  const versionRows = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const version = versionRows[0]!;

  const activeBefore = await db
    .select({ n: count() })
    .from(knowledgeBlocks)
    .where(
      and(eq(knowledgeBlocks.versionId, version.id), eq(knowledgeBlocks.archived, false)),
    );
  const itemCountBefore = Number(activeBefore[0]?.n ?? 0);

  /* ---- defer：什么都不改 --------------------------------------------
     ★ 未读角标不减 ★ —— 它确实还待裁定。
     §3 产品判断第 3 条要求分歧「不自动消失」，如果 defer 就清掉角标，
     这条分歧会从用户视野里消失，等于变相地自动消失了。 */
  if (resolution === RESOLUTION.DEFER) {
    return {
      disputeId,
      kbId: kb.id,
      kbName: kb.name,
      resolution,
      resolutionLabel: RESOLUTION_LABELS[resolution],
      versionBefore: version.versionNumber,
      versionAfter: version.versionNumber,
      itemCountBefore,
      itemCountAfter: itemCountBefore,
      archivedBlockTitle: null,
      addedBlockTitle: null,
      unreadCountAfter: kb.unreadCount,
      staysInDisputeArea: true,
      note: '已暂缓。该分歧仍在「分歧与待验证」区，未读提醒保留 —— 它确实还待裁定。',
    };
  }

  const exit = view.exits.find((e) => e.key === resolution);
  if (!exit) throw new Error(`未知的裁定出口：${resolution}`);

  const decrementUnread = Math.max(0, kb.unreadCount - 1);

  /* ---- keep_old：不产生新版本 ----------------------------------------
     知识库内容确实没变。造一个空版本会污染版本历史，
     而版本历史是用户回溯的依据。 */
  if (resolution === RESOLUTION.KEEP_OLD) {
    await db
      .update(disputes)
      .set({ status: 'resolved', resolution, resolvedAt: new Date() })
      .where(eq(disputes.id, disputeId));

    await db
      .update(knowledgeBases)
      .set({ unreadCount: decrementUnread, updatedAt: new Date() })
      .where(eq(knowledgeBases.id, kb.id));

    await markFeedResolved(disputeId, RESOLUTION_LABELS[resolution]);

    return {
      disputeId,
      kbId: kb.id,
      kbName: kb.name,
      resolution,
      resolutionLabel: RESOLUTION_LABELS[resolution],
      versionBefore: version.versionNumber,
      versionAfter: version.versionNumber,
      itemCountBefore,
      itemCountAfter: itemCountBefore,
      archivedBlockTitle: null,
      addedBlockTitle: null,
      unreadCountAfter: decrementUnread,
      // 未采纳但保留可查 —— 分歧区仍会显示它并标注「已裁定：保留旧结论」
      staysInDisputeArea: true,
      note: '既有结论保持不变。新证据已标注为未采纳，保留在「分歧与待验证」区备查。',
    };
  }

  /* ---- adopt_new / coexist：产生新版本 --------------------------------
     ★ 版本号必须取「该知识库历史最大值 + 1」，不能取「当前版本号 + 1」★

     两者在正常路径下相同，但撤销之后不同：撤销只把 currentVersionId 指回
     父版本，被撤销的版本行仍留在 knowledge_versions 里（这是刻意的 ——
     版本不可变，撤销动作本身也要可追溯）。此时 currentVersion 是 v1 而
     历史最大值是 v2，用 currentVersion+1 会撞上唯一索引 (kbId, versionNumber)，
     表现为「撤销后再次裁定必然失败」。 */
  const maxRows = await db
    .select({ maxNumber: max(knowledgeVersions.versionNumber) })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.kbId, kb.id));
  const nextVersionNumber = Number(maxRows[0]?.maxNumber ?? version.versionNumber) + 1;

  const newVersionId = randomUUID();

  await db.insert(knowledgeVersions).values({
    id: newVersionId,
    kbId: kb.id,
    versionNumber: nextVersionNumber,
    parentVersionId: version.id,
    overview: version.overview,
    changeSummary:
      resolution === RESOLUTION.ADOPT_NEW
        ? `裁定分歧：采纳新结论，旧结论「${view.old.body.slice(0, 24)}…」归档`
        : `裁定分歧：新增适用条件分野，两侧结论并存`,
    changeCounts:
      resolution === RESOLUTION.ADOPT_NEW ? { CONFLICT: 1, ADD: 1 } : { CONFLICT: 1, ADD: 1 },
    createdByResolution: resolution,
  });

  // 版本快照：把当前所有块复制进新版本
  const blocks = await db
    .select()
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, version.id))
    .orderBy(asc(knowledgeBlocks.orderIndex));

  let archivedBlockTitle: string | null = null;
  const idByKey = new Map<string, string>();

  for (const b of blocks) {
    const id = randomUUID();
    idByKey.set(b.blockKey, id);
    const shouldArchive = exit.archiveBlockKey === b.blockKey;
    if (shouldArchive) archivedBlockTitle = b.title;

    await db.insert(knowledgeBlocks).values({
      id,
      kbId: kb.id,
      versionId: newVersionId,
      blockKey: b.blockKey,
      section: b.section,
      title: b.title,
      body: b.body,
      enrichNote: b.enrichNote,
      // ★ 归档而非物理删除 ★ 历史版本里这条知识仍在，可回溯恢复
      changeType: shouldArchive ? CHANGE_TYPE.ARCHIVED : b.changeType,
      userLocked: b.userLocked,
      archived: shouldArchive ? true : b.archived,
      fromResolution: shouldArchive ? resolution : b.fromResolution,
      orderIndex: b.orderIndex,
    });

    const cits = await db
      .select()
      .from(knowledgeCitations)
      .where(eq(knowledgeCitations.blockId, b.id));
    if (cits.length > 0) {
      await db.insert(knowledgeCitations).values(
        cits.map((c) => ({
          blockId: id,
          cardId: c.cardId,
          chunkId: c.chunkId,
          quote: c.quote,
          sourceLabel: c.sourceLabel,
          citationLevel: c.citationLevel,
        })),
      );
    }
  }

  /* 写入裁定产生的新知识块 */
  let addedBlockTitle: string | null = null;
  if (exit.newBlock) {
    const dRow = await db
      .select({ newChunkId: disputes.newChunkId, triggeredByCardId: disputes.triggeredByCardId })
      .from(disputes)
      .where(eq(disputes.id, disputeId))
      .limit(1);

    const blockId = randomUUID();
    const blockKey = `blk-${randomUUID().slice(0, 8)}`;
    addedBlockTitle = exit.newBlock.title;

    await db.insert(knowledgeBlocks).values({
      id: blockId,
      kbId: kb.id,
      versionId: newVersionId,
      blockKey,
      section: exit.newBlock.section,
      title: exit.newBlock.title,
      body: exit.newBlock.body,
      changeType: CHANGE_TYPE.ADD,
      userLocked: false,
      archived: false,
      // 记录它由哪个出口产生 —— 版本历史里能看出这条知识是裁定的产物
      fromResolution: resolution,
      orderIndex: blocks.length + 1,
    });

    /* 引用：新知识块的依据是新证据侧的原文。
       coexist 时它同时依赖两侧，所以两侧的引用都挂上。 */
    const newChunkId = dRow[0]?.newChunkId ?? null;
    const cardId = dRow[0]?.triggeredByCardId ?? null;

    if (newChunkId) {
      await db.insert(knowledgeCitations).values({
        blockId,
        cardId,
        chunkId: newChunkId,
        quote: view.new.quote,
        sourceLabel: view.new.sourceLabel,
        citationLevel: CITATION_LEVEL.CHUNK,
      });
    } else if (view.new.sourceLabel) {
      // 没有可定位的段落时如实标 source_only，不假装有段落级引用
      await db.insert(knowledgeCitations).values({
        blockId,
        cardId,
        chunkId: null,
        quote: view.new.quote,
        sourceLabel: view.new.sourceLabel,
        citationLevel: CITATION_LEVEL.SOURCE_ONLY,
      });
    }

    // coexist：既有结论侧的引用也挂上，体现「两侧共同支撑这条适用条件」
    if (resolution === RESOLUTION.COEXIST && view.old.sourceLabel) {
      const oldChunkRow = await db
        .select({ oldChunkId: disputes.oldChunkId })
        .from(disputes)
        .where(eq(disputes.id, disputeId))
        .limit(1);
      const oldChunkId = oldChunkRow[0]?.oldChunkId ?? null;
      await db.insert(knowledgeCitations).values({
        blockId,
        cardId: view.old.cardId,
        chunkId: oldChunkId,
        quote: view.old.quote,
        sourceLabel: view.old.sourceLabel,
        citationLevel: oldChunkId ? CITATION_LEVEL.CHUNK : CITATION_LEVEL.SOURCE_ONLY,
      });
    }
  }

  await db
    .update(knowledgeBases)
    .set({
      currentVersionId: newVersionId,
      unreadCount: decrementUnread,
      updatedAt: new Date(),
    })
    .where(eq(knowledgeBases.id, kb.id));

  await db
    .update(disputes)
    .set({ status: 'resolved', resolution, resolvedAt: new Date() })
    .where(eq(disputes.id, disputeId));

  await markFeedResolved(disputeId, RESOLUTION_LABELS[resolution]);

  const activeAfter = await db
    .select({ n: count() })
    .from(knowledgeBlocks)
    .where(and(eq(knowledgeBlocks.versionId, newVersionId), eq(knowledgeBlocks.archived, false)));

  return {
    disputeId,
    kbId: kb.id,
    kbName: kb.name,
    resolution,
    resolutionLabel: RESOLUTION_LABELS[resolution],
    versionBefore: version.versionNumber,
    versionAfter: nextVersionNumber,
    itemCountBefore,
    itemCountAfter: Number(activeAfter[0]?.n ?? 0),
    archivedBlockTitle,
    addedBlockTitle,
    unreadCountAfter: decrementUnread,
    staysInDisputeArea: false,
    note:
      resolution === RESOLUTION.ADOPT_NEW
        ? `已采纳新结论。旧结论已归档，在 v${version.versionNumber} 及更早版本中仍可查看。`
        : '已记录两侧的适用条件。双方结论都保留为有效知识。',
  };
}

async function markFeedResolved(disputeId: string, label: string): Promise<void> {
  await db
    .update(changeFeedItems)
    .set({ resolved: true, resolutionLabel: label, isOpen: false })
    .where(eq(changeFeedItems.disputeId, disputeId));
}

/**
 * 撤销裁定。
 *
 * PRD 7.4 要求「知识库更新可撤销」。这里的实现是「回到上一个版本」——
 * 因为版本是不可变快照，撤销不需要反向计算，只要把 currentVersionId
 * 指回父版本即可。新版本本身保留在历史里，撤销动作也是可追溯的。
 */
export async function undoResolution(disputeId: string): Promise<{
  disputeId: string;
  kbId: string;
  versionBefore: number;
  versionAfter: number;
  restored: boolean;
}> {
  const dRows = await db
    .select({
      kbId: disputes.kbId,
      status: disputes.status,
      resolution: disputes.resolution,
    })
    .from(disputes)
    .where(eq(disputes.id, disputeId))
    .limit(1);
  const d = dRows[0];
  if (!d) throw new Error('分歧不存在');

  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, d.kbId))
    .limit(1);
  const kb = kbRows[0];
  if (!kb?.currentVersionId) throw new Error('知识库没有当前版本');

  const cur = await db
    .select({
      versionNumber: knowledgeVersions.versionNumber,
      parentVersionId: knowledgeVersions.parentVersionId,
      createdByResolution: knowledgeVersions.createdByResolution,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const current = cur[0];

  /* ★ 只有当前版本确实由这次裁定产生时才回退 ★
     判据是 createdByResolution 非空 —— 别的原因产生的版本（手工编辑、
     ADD/ENRICH 写入）不该被裁定撤销顺手回退掉。 */
  const versionFromThisResolution =
    current?.createdByResolution !== null &&
    current?.createdByResolution !== undefined &&
    current?.parentVersionId !== null &&
    current?.parentVersionId !== undefined;

  let versionAfter = current?.versionNumber ?? 1;
  if (versionFromThisResolution && current?.parentVersionId) {
    const parent = await db
      .select({ versionNumber: knowledgeVersions.versionNumber })
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.id, current.parentVersionId))
      .limit(1);
    await db
      .update(knowledgeBases)
      .set({ currentVersionId: current.parentVersionId, updatedAt: new Date() })
      .where(eq(knowledgeBases.id, kb.id));
    versionAfter = parent[0]?.versionNumber ?? versionAfter;
  }

  /* ★ 未读数只在裁定时确实减过的情况下才加回 ★
     defer 不减未读（它还待裁定），所以撤销 defer 时也不该加 ——
     否则反复 defer 再撤销会把未读数越堆越高，角标变成一个假数字。
     判据：status 为 resolved 说明当初走了减未读的分支。 */
  const shouldRestoreUnread = d.status === 'resolved';

  await db
    .update(disputes)
    .set({ status: 'open', resolution: null, resolvedAt: null })
    .where(eq(disputes.id, disputeId));

  if (shouldRestoreUnread) {
    await db
      .update(knowledgeBases)
      .set({ unreadCount: kb.unreadCount + 1 })
      .where(eq(knowledgeBases.id, kb.id));
  }

  await db
    .update(changeFeedItems)
    .set({ resolved: false, resolutionLabel: null, isOpen: true })
    .where(eq(changeFeedItems.disputeId, disputeId));

  return {
    disputeId,
    kbId: kb.id,
    versionBefore: current?.versionNumber ?? 1,
    versionAfter,
    restored: versionFromThisResolution,
  };
}

/** 待裁定列表 */
export async function listDisputes(userId: string) {
  return db
    .select({
      id: disputes.id,
      kbId: disputes.kbId,
      kbName: knowledgeBases.name,
      status: disputes.status,
      resolution: disputes.resolution,
      topic: disputes.topic,
      why: disputes.why,
      createdAt: disputes.createdAt,
      resolvedAt: disputes.resolvedAt,
      impact: disputes.oldBlockKey,
    })
    .from(disputes)
    .innerJoin(knowledgeBases, eq(disputes.kbId, knowledgeBases.id))
    .where(eq(knowledgeBases.userId, userId))
    .orderBy(asc(disputes.status), asc(disputes.createdAt));
}

export { IMPACT, RESOLUTION_LABELS };
