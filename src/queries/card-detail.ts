/**
 * 卡片详情查询
 * ===========================================================================
 * 对应设计稿 02（卡片详情）与 05（解析失败兜底）。
 *
 * ★ 一个查询同时服务成功与失败两种形态 ★
 * 失败不是另一个页面，而是同一个页面的不同区块被填充。
 * 这对应 PRD 的核心约定：每个处理步骤状态独立，失败不连带丢弃已有数据。
 * 所以「已保留的字段 / 未获取的字段」必须来自同一份数据。
 * ===========================================================================
 */

import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import {
  cardTags,
  categories,
  changeFeedItems,
  contentChunks,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  parsedContents,
  processingJobs,
  silentLogs,
  snapshots,
  sourceCards,
  tags,
} from '@/db/schema';
import {
  STEP_KEYS,
  STEP_LABELS,
  failCodeInfo,
  type ImpactType,
  type StepKey,
  type StepState,
} from '@/lib/constants';

export interface CardPoint {
  text: string;
  evidenceChunkIndex: number | null;
  evidenceQuote: string;
}

export interface CardTagView {
  kind: 'topic' | 'form' | 'use';
  name: string;
  source: string;
  confidence: number | null;
}

export interface CardStepView {
  key: StepKey;
  label: string;
  state: StepState;
  attempt: number;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number | null;
}

/** 本卡对知识库的贡献 */
export interface CardContribution {
  type: ImpactType;
  blockKey: string | null;
  title: string;
  section: string | null;
  evidenceChunkIndex: number | null;
  kbId: string;
  kbName: string;
  anchor: string;
}

export interface CardSilentItem {
  type: ImpactType;
  reason: string;
}

export interface CardDetail {
  id: string;
  url: string;
  rawUrl: string;
  site: string;
  title: string;
  summaryShort: string;
  summaryFull: string;
  points: CardPoint[];

  stage: string;
  stageNote: string;
  stepStatus: Record<string, StepState>;
  steps: CardStepView[];
  completedSteps: number;
  totalSteps: number;

  categoryId: string | null;
  categoryName: string | null;
  categoryConf: number;
  categoryPendingReview: boolean;
  categoryCandidates: Array<{ id: string; name: string; conf: number; why: string }> | null;

  tags: { topic: CardTagView[]; form: CardTagView[]; use: CardTagView[] };

  isManualText: boolean;
  isSeed: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;

  /** 正文与抓取元数据。null 表示抓取或解析未成功 */
  parsed: {
    contentLength: number;
    parseStatus: string;
    httpStatus: number | null;
    fetchMethod: string;
    fetchDurationMs: number | null;
    contentHash: string;
    parserVersion: string;
    errorCode: string | null;
  } | null;
  chunkCount: number;
  /** 正文段落，用于「点回原文」时高亮定位 */
  chunks: Array<{ chunkIndex: number; text: string }>;

  snapshots: Array<{ type: string; version: number; byteSize: number; contentHash: string; createdAt: Date }>;

  /** 失败信息。文案来自 FAIL_CODES 单一定义，不在页面里另写一份 */
  failure: {
    code: string;
    label: string;
    desc: string;
    kept: string[];
    lost: string[];
    retryable: boolean;
    detail: string | null;
  } | null;

  contributions: CardContribution[];
  silent: CardSilentItem[];
  /** 贡献所属知识库的当前版本号 */
  kbVersionNumber: number | null;
}

/**
 * 读取卡片详情。
 */
export async function getCardDetail(cardId: string): Promise<CardDetail | null> {
  const rows = await db
    .select({
      id: sourceCards.id,
      url: sourceCards.url,
      rawUrl: sourceCards.rawUrl,
      site: sourceCards.site,
      title: sourceCards.title,
      summaryShort: sourceCards.summaryShort,
      summaryFull: sourceCards.summaryFull,
      points: sourceCards.points,
      stage: sourceCards.stage,
      stageNote: sourceCards.stageNote,
      stepStatus: sourceCards.stepStatus,
      failReason: sourceCards.failReason,
      failDetail: sourceCards.failDetail,
      categoryId: sourceCards.categoryId,
      categoryName: categories.name,
      categoryConf: sourceCards.categoryConf,
      categoryCandidates: sourceCards.categoryCandidates,
      categoryPendingReview: sourceCards.categoryPendingReview,
      isManualText: sourceCards.isManualText,
      isSeed: sourceCards.isSeed,
      createdAt: sourceCards.createdAt,
      updatedAt: sourceCards.updatedAt,
      deletedAt: sourceCards.deletedAt,
      userId: sourceCards.userId,
    })
    .from(sourceCards)
    .leftJoin(categories, eq(sourceCards.categoryId, categories.id))
    .where(eq(sourceCards.id, cardId))
    .limit(1);

  const card = rows[0];
  if (!card) return null;

  const [parsedRows, chunkRows, jobRows, tagRows, snapRows] = await Promise.all([
    db
      .select({
        contentLength: parsedContents.contentLength,
        parseStatus: parsedContents.parseStatus,
        httpStatus: parsedContents.httpStatus,
        fetchMethod: parsedContents.fetchMethod,
        fetchDurationMs: parsedContents.fetchDurationMs,
        contentHash: parsedContents.contentHash,
        parserVersion: parsedContents.parserVersion,
        errorCode: parsedContents.errorCode,
      })
      .from(parsedContents)
      .where(eq(parsedContents.cardId, cardId))
      .limit(1),
    db
      .select({ chunkIndex: contentChunks.chunkIndex, text: contentChunks.text })
      .from(contentChunks)
      .where(eq(contentChunks.cardId, cardId))
      .orderBy(asc(contentChunks.chunkIndex)),
    db
      .select({
        step: processingJobs.step,
        status: processingJobs.status,
        attempt: processingJobs.attempt,
        errorCode: processingJobs.errorCode,
        errorMessage: processingJobs.errorMessage,
        durationMs: processingJobs.durationMs,
      })
      .from(processingJobs)
      .where(eq(processingJobs.cardId, cardId))
      .orderBy(asc(processingJobs.createdAt)),
    db
      .select({
        kind: tags.kind,
        name: tags.name,
        source: cardTags.source,
        confidence: cardTags.confidence,
      })
      .from(cardTags)
      .innerJoin(tags, eq(cardTags.tagId, tags.id))
      .where(eq(cardTags.cardId, cardId)),
    db
      .select({
        type: snapshots.type,
        version: snapshots.version,
        byteSize: snapshots.byteSize,
        contentHash: snapshots.contentHash,
        createdAt: snapshots.createdAt,
      })
      .from(snapshots)
      .where(eq(snapshots.cardId, cardId))
      .orderBy(asc(snapshots.createdAt)),
  ]);

  /* ---- 分步状态：合并 stepStatus 与 processingJobs ---------------------
     stepStatus 是当前状态，jobs 是执行记录（含 attempt 与错误码）。
     两者合并才能回答「哪一步失败了、试了几次、慢在哪」。 */
  const stepStatus = (card.stepStatus ?? {}) as Record<string, StepState>;
  const jobByStep = new Map(jobRows.map((j) => [j.step, j]));
  const steps: CardStepView[] = STEP_KEYS.map((key) => {
    const job = jobByStep.get(key);
    return {
      key,
      label: STEP_LABELS[key],
      state: stepStatus[key] ?? 'pending',
      attempt: job?.attempt ?? 0,
      errorCode: job?.errorCode ?? null,
      errorMessage: job?.errorMessage ?? null,
      durationMs: job?.durationMs ?? null,
    };
  });

  /* ---- 候选类别：补上类别名 ------------------------------------------
     库里只存了 id 与理由，展示需要名字。低置信度屏要求
     「每个候选都带具体理由」，所以 why 缺失时不静默通过。 */
  let candidates: CardDetail['categoryCandidates'] = null;
  const rawCandidates = card.categoryCandidates;
  if (rawCandidates && rawCandidates.length > 0) {
    const catRows = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.userId, card.userId));
    const nameById = new Map(catRows.map((c) => [c.id, c.name]));
    candidates = rawCandidates.map((c) => ({
      id: c.id,
      name: nameById.get(c.id) ?? c.id,
      conf: c.conf,
      why: c.why,
    }));
  }

  /* ---- 标签按三类分组 ------------------------------------------------ */
  const tagView: CardDetail['tags'] = { topic: [], form: [], use: [] };
  for (const t of tagRows) {
    const kind = t.kind as 'topic' | 'form' | 'use';
    if (kind in tagView) {
      tagView[kind].push({
        kind,
        name: t.name,
        source: t.source,
        confidence: t.confidence,
      });
    }
  }

  /* ---- 本卡对知识库的贡献 --------------------------------------------
     ★ 从引用派生，而不是从 change_feed_items 读 ★
     一开始我从 change_feed_items 取，结果种子卡片的贡献区块全是空的 ——
     因为那张表记的是「最近发生了什么」（时间线），只在有新事件时才写，
     而且种子里的 CONFLICT 条目根本没关联 card_id。

     「本卡贡献了哪些知识」是结构关系而不是时间线事件：
     知识块引用了这张卡，就是这张卡对该知识块的贡献。
     从 knowledge_citations 派生因此既准确又对种子与运行时数据同样有效。

     只查当前版本的知识块 —— 历史版本里有同一条知识的多个快照，
     全查会让同一项贡献重复出现。 */
  const contribRows = await db
    .selectDistinct({
      blockKey: knowledgeBlocks.blockKey,
      blockTitle: knowledgeBlocks.title,
      section: knowledgeBlocks.section,
      changeType: knowledgeBlocks.changeType,
      kbId: knowledgeBlocks.kbId,
      kbName: knowledgeBases.name,
      kbVersionNumber: knowledgeVersions.versionNumber,
      chunkIndex: contentChunks.chunkIndex,
      orderIndex: knowledgeBlocks.orderIndex,
    })
    .from(knowledgeCitations)
    .innerJoin(knowledgeBlocks, eq(knowledgeCitations.blockId, knowledgeBlocks.id))
    .innerJoin(
      knowledgeBases,
      and(
        eq(knowledgeBlocks.kbId, knowledgeBases.id),
        eq(knowledgeBlocks.versionId, knowledgeBases.currentVersionId),
      ),
    )
    .innerJoin(knowledgeVersions, eq(knowledgeBases.currentVersionId, knowledgeVersions.id))
    .leftJoin(contentChunks, eq(knowledgeCitations.chunkId, contentChunks.id))
    .where(and(eq(knowledgeCitations.cardId, cardId), eq(knowledgeBlocks.archived, false)))
    .orderBy(asc(knowledgeBlocks.orderIndex));

  /* 同一个知识块可能引用同一张卡的多个段落，按 blockKey 去重，
     保留段落号最小的那个作为「依据 ¶N」——最早出现的依据最可能是主依据。 */
  const byBlock = new Map<string, (typeof contribRows)[number]>();
  for (const r of contribRows) {
    const existing = byBlock.get(r.blockKey);
    if (!existing || (r.chunkIndex ?? Infinity) < (existing.chunkIndex ?? Infinity)) {
      byBlock.set(r.blockKey, r);
    }
  }

  const SECTION_ANCHOR: Record<string, string> = {
    核心知识: '#s-core',
    方法与实践: '#s-method',
    案例与证据: '#s-case',
  };

  const contributions: CardContribution[] = [...byBlock.values()].map((r) => ({
    // changeType 记的是这条知识当初是怎么来的（ADD/ENRICH/REVISED），
    // 正好就是这张卡对它的贡献类型。缺失时按 ADD 处理。
    type: (r.changeType ?? 'ADD') as ImpactType,
    blockKey: r.blockKey,
    title: r.blockTitle,
    section: r.section,
    evidenceChunkIndex: r.chunkIndex,
    kbId: r.kbId,
    kbName: r.kbName,
    anchor: SECTION_ANCHOR[r.section] ?? '#s-recent',
  }));

  const kbVersionNumber = [...byBlock.values()][0]?.kbVersionNumber ?? null;

  /* 分歧不算「贡献」但同样由这张卡触发，需要单独带出来 ——
     否则一张只引发了分歧的卡片会显示成「未进入知识库」，
     而实际上它引发了一次需要人裁定的冲突。 */
  const disputeFeedRows = await db
    .select({
      type: changeFeedItems.type,
      text: changeFeedItems.text,
      kbId: changeFeedItems.kbId,
      kbName: knowledgeBases.name,
      blockKey: changeFeedItems.blockKey,
    })
    .from(changeFeedItems)
    .leftJoin(knowledgeBases, eq(changeFeedItems.kbId, knowledgeBases.id))
    .where(and(eq(changeFeedItems.cardId, cardId), eq(changeFeedItems.type, 'CONFLICT')))
    .orderBy(asc(changeFeedItems.createdAt));

  for (const f of disputeFeedRows) {
    if (!f.kbId) continue;
    contributions.push({
      type: 'CONFLICT' as ImpactType,
      blockKey: f.blockKey,
      title: f.text,
      section: null,
      evidenceChunkIndex: null,
      kbId: f.kbId,
      kbName: f.kbName ?? f.kbId,
      anchor: '#s-dispute',
    });
  }

  /* 静默处理：DUPLICATE / IGNORE。
     不进贡献列表但必须可见 —— 「静默不等于不可审计」。 */
  const silentRows = await db
    .select({ type: silentLogs.type, reason: silentLogs.reason })
    .from(silentLogs)
    .where(eq(silentLogs.cardId, cardId));

  const failInfo = failCodeInfo(card.failReason);
  const stepValues = Object.values(stepStatus);

  return {
    id: card.id,
    url: card.url,
    rawUrl: card.rawUrl,
    site: card.site,
    title: card.title,
    summaryShort: card.summaryShort,
    summaryFull: card.summaryFull,
    points: (card.points ?? []) as CardPoint[],

    stage: card.stage,
    stageNote: card.stageNote,
    stepStatus,
    steps,
    completedSteps: stepValues.filter((s) => s === 'ok' || s === 'skipped').length,
    totalSteps: STEP_KEYS.length,

    categoryId: card.categoryId,
    categoryName: card.categoryName,
    categoryConf: card.categoryConf,
    categoryPendingReview: card.categoryPendingReview,
    categoryCandidates: candidates,

    tags: tagView,

    isManualText: card.isManualText,
    isSeed: card.isSeed,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    deletedAt: card.deletedAt,

    parsed: parsedRows[0] ?? null,
    chunkCount: chunkRows.length,
    chunks: chunkRows,
    snapshots: snapRows,

    failure: failInfo
      ? {
          code: failInfo.code,
          label: failInfo.label,
          desc: failInfo.desc,
          kept: [...failInfo.kept],
          lost: [...failInfo.lost],
          retryable: failInfo.retryable,
          detail: card.failDetail,
        }
      : null,

    contributions,
    silent: silentRows.map((s) => ({ type: s.type as ImpactType, reason: s.reason })),
    kbVersionNumber,
  };
}
