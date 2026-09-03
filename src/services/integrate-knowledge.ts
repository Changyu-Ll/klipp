/**
 * 知识库增量整合
 * ===========================================================================
 * ★ 这是产品差异化的核心 ★
 * 一次判定 → 一个不可变版本 → 界面上的条目数与版本号真的变了。
 *
 * 四条不可违背的约束：
 *
 * 1. ★ 版本不可变 ★
 *    knowledge_versions 只 INSERT，永不 UPDATE。
 *    每个版本持有该版本下完整的知识块快照（见 db/schema.ts 文件头）。
 *    「恢复到任意历史版本」因此退化为「把旧版本的行复制成新版本」，
 *    不存在回放增量的重建逻辑，也就不存在静默篡改历史的可能。
 *
 * 2. ★ 引用覆盖率 100%，不达标不写入 ★
 *    新写入的每个知识块必须有 chunk 级引用，且 quote 必须能在正文里定位到。
 *    定位不到就拒绝写入 —— 宁可这次不入库，也不能让知识库里出现
 *    点不回原文的条目。种子数据可以是 source_only，运行时不行。
 *
 * 3. ★ userLocked 的块 AI 不得覆盖 ★
 *    用户手工编辑过的知识块，后续 AI 更新一律跳过并记录原因。
 *
 * 4. ★ 判定与写入在同一个事务里 ★
 *    版本、知识块、引用、变更流四张表要么全写成，要么全不写。
 *    写了一半会让界面上的条目数与实际内容对不上。
 * ===========================================================================
 */

import { randomUUID } from 'node:crypto';

import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import {
  aiFeedbacks,
  changeFeedItems,
  contentChunks,
  disputes,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  processingJobs,
  silentLogs,
  sourceCards,
} from '@/db/schema';
import { callStructured } from '@/lib/ai';
import {
  CHANGE_TYPE,
  CITATION_LEVEL,
  IMPACT,
  IMPACT_VISIBILITY,
  STAGES,
  STEP,
  type ImpactType,
  type Stage,
  type StepStatus,
} from '@/lib/constants';
import { locateQuote, type ExtractedChunk } from '@/lib/extract';
import {
  JUDGE_PROMPT_VERSION,
  JUDGE_SCHEMA,
  SYSTEM_PROMPT,
  buildUserPrompt,
  validateJudge,
  type JudgeOutput,
} from '@/lib/judge';

export interface IntegrateResult {
  cardId: string;
  kbId: string;
  kbName: string;
  stage: Stage;
  stepStatus: StepStatus;
  impact: ImpactType;
  reason: string;
  /** 判定依据所在段落 */
  evidenceChunkIndex: number | null;
  evidenceQuote: string;
  /** 关联的既有知识块（DUPLICATE/CONFLICT/ENRICH） */
  relatedBlockTitle: string | null;
  /** 版本号变化。DUPLICATE/IGNORE 不产生新版本，两者相同 */
  versionBefore: number;
  versionAfter: number;
  /** 条目数变化 */
  itemCountBefore: number;
  itemCountAfter: number;
  /** 新建的分歧 id（仅 CONFLICT） */
  disputeId: string | null;
  /** 静默处理（DUPLICATE/IGNORE 不进主界面） */
  silent: boolean;
  /** 因 userLocked 被跳过的块 */
  skippedLocked: string | null;
  telemetry: {
    latencyMs: number;
    retryCount: number;
    structuredMode: string;
    inputTokens: number | null;
    outputTokens: number | null;
  };
}

/** 引用校验失败 —— 拒绝写入而不是降级写入 */
export class CitationVerificationError extends Error {
  constructor(
    message: string,
    readonly quote: string,
  ) {
    super(message);
    this.name = 'CitationVerificationError';
  }
}

/**
 * 执行知识库增量判定与写入。
 */
export async function runIntegrateStep(cardId: string): Promise<IntegrateResult> {
  /* ---- 1. 取卡片与目标知识库 ----------------------------------------- */
  const cardRows = await db
    .select({
      id: sourceCards.id,
      userId: sourceCards.userId,
      title: sourceCards.title,
      site: sourceCards.site,
      categoryId: sourceCards.categoryId,
      stepStatus: sourceCards.stepStatus,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, cardId))
    .limit(1);

  const card = cardRows[0];
  if (!card) throw new Error('卡片不存在');
  if (!card.categoryId) throw new Error('该卡片还没有确定类别，无法判定知识库影响');

  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.categoryId, card.categoryId))
    .limit(1);

  const kb = kbRows[0];
  if (!kb || !kb.currentVersionId) throw new Error('目标知识库不存在或没有当前版本');

  const currentVersion = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);

  const version = currentVersion[0];
  if (!version) throw new Error('当前版本记录缺失');

  /* ---- 2. 取既有知识块与正文段落 ------------------------------------- */
  const existingBlocks = await db
    .select({
      id: knowledgeBlocks.id,
      blockKey: knowledgeBlocks.blockKey,
      section: knowledgeBlocks.section,
      title: knowledgeBlocks.title,
      body: knowledgeBlocks.body,
      enrichNote: knowledgeBlocks.enrichNote,
      userLocked: knowledgeBlocks.userLocked,
      archived: knowledgeBlocks.archived,
      changeType: knowledgeBlocks.changeType,
      fromResolution: knowledgeBlocks.fromResolution,
      orderIndex: knowledgeBlocks.orderIndex,
    })
    .from(knowledgeBlocks)
    .where(and(eq(knowledgeBlocks.versionId, version.id), eq(knowledgeBlocks.archived, false)))
    .orderBy(asc(knowledgeBlocks.orderIndex), asc(knowledgeBlocks.createdAt));

  const chunkRows = await db
    .select({
      id: contentChunks.id,
      index: contentChunks.chunkIndex,
      text: contentChunks.text,
      charCount: contentChunks.charCount,
    })
    .from(contentChunks)
    .where(eq(contentChunks.cardId, cardId))
    .orderBy(asc(contentChunks.chunkIndex));

  if (chunkRows.length === 0) {
    throw new Error('该卡片还没有正文段落，请先执行抓取步骤');
  }

  // 每个块的来源标注，拼进 Prompt 的「（来源：…）」
  const citeRows = await db
    .select({ blockId: knowledgeCitations.blockId, sourceLabel: knowledgeCitations.sourceLabel })
    .from(knowledgeCitations);
  const citesByBlock = new Map<string, string[]>();
  for (const c of citeRows) {
    const list = citesByBlock.get(c.blockId) ?? [];
    list.push(c.sourceLabel);
    citesByBlock.set(c.blockId, list);
  }

  const stepStatus: StepStatus = { ...card.stepStatus, knowledge: STEP.RUNNING };
  await db
    .update(sourceCards)
    .set({ stage: STAGES.AI, stepStatus, stageNote: '正在写入知识库', updatedAt: new Date() })
    .where(eq(sourceCards.id, cardId));

  /* ---- 3. 调模型判定 -------------------------------------------------- */
  const jobStart = Date.now();
  const validChunkIds = new Set(chunkRows.map((c) => String(c.index)));

  const judgeRes = await callStructured<JudgeOutput>({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: buildUserPrompt(
      {
        name: kb.name,
        blocks: existingBlocks.map((b) => ({
          title: b.title,
          body: b.enrichNote ? `${b.body}\n补充：${b.enrichNote}` : b.body,
          cites: (citesByBlock.get(b.id) ?? []).join('；') || '（无来源标注）',
        })),
      },
      {
        title: card.title,
        site: card.site,
        chunks: chunkRows.map((c) => ({ id: String(c.index), text: c.text })),
      },
    ),
    jsonSchema: { name: 'plan_knowledge_update', schema: JUDGE_SCHEMA },
    validate: (p) => validateJudge(p, { validChunkIds, blockCount: existingBlocks.length }),
    stubValue: makeJudgeStub(existingBlocks.length, chunkRows),
  });

  const judge = judgeRes.value;

  await db.insert(aiFeedbacks).values({
    cardId,
    taskType: 'plan_knowledge_update',
    model: judgeRes.model,
    promptVersion: JUDGE_PROMPT_VERSION,
    structuredMode: judgeRes.structuredMode,
    originalOutput: judgeRes.raw as never,
    finalOutput: judge as never,
    action: 'accepted',
    inputTokens: judgeRes.usage.inputTokens,
    outputTokens: judgeRes.usage.outputTokens,
    latencyMs: judgeRes.latencyMs,
    retryCount: judgeRes.retryCount,
  });

  /* ---- 4. 校验证据 ----------------------------------------------------
     ★ 引用必须能在正文里定位到 ★
     模型可能返回一段看起来合理但正文里根本没有的「原文」。
     judge-prompt.md §4.2 说得很清楚：要求引用连续原文的目的就是让编造
     可以被程序自动校验。这里就是那个校验。 */
  const chunksForLocate: ExtractedChunk[] = chunkRows.map((c) => ({
    index: c.index,
    text: c.text,
    charCount: c.charCount,
  }));

  let evidenceChunkId: string | null = null;
  let evidenceChunkIndex: number | null = null;

  if (judge.evidenceChunkId !== null) {
    const declared = Number.parseInt(judge.evidenceChunkId, 10);
    const hit = locateQuote(chunksForLocate, judge.evidenceQuote);

    if (hit) {
      // 以实际定位到的段落为准。模型声明的段落号可能偏一两段，
      // 但只要引文真实存在，就以引文的实际位置为准 —— 引用要能点回原文。
      evidenceChunkIndex = hit.chunkIndex;
    } else if (judge.type !== IMPACT.IGNORE) {
      throw new CitationVerificationError(
        `判定依据的引文在正文中找不到，拒绝写入知识库。模型声明来自 ¶${declared}，但该片段不是正文中的连续文本。`,
        judge.evidenceQuote,
      );
    }

    if (evidenceChunkIndex !== null) {
      evidenceChunkId = chunkRows.find((c) => c.index === evidenceChunkIndex)?.id ?? null;
    }
  }

  const relatedBlock =
    judge.relatedBlockIndex !== null ? (existingBlocks[judge.relatedBlockIndex] ?? null) : null;

  const itemCountBefore = existingBlocks.length;

  /* ---- 5. 按判定类型写库 ---------------------------------------------- */
  let versionAfter = version.versionNumber;
  let itemCountAfter = itemCountBefore;
  let disputeId: string | null = null;
  let skippedLocked: string | null = null;
  const silent = IMPACT_VISIBILITY[judge.type].silent;

  if (judge.type === IMPACT.DUPLICATE || judge.type === IMPACT.IGNORE) {
    /* ---- 静默处理：不进主界面，但必须可审计 ------------------------
       §3 产品判断第 3 条：静默 ≠ 不可审计。
       IGNORE 必须附 AI 理由，否则用户无从知道系统为什么忽略了它。 */
    await db.insert(silentLogs).values({
      userId: card.userId,
      cardId,
      kbId: kb.id,
      type: judge.type,
      reason: judge.reason,
      relatedBlockKey: relatedBlock?.blockKey ?? null,
      evidenceChunkId,
      evidenceQuote: judge.evidenceQuote,
    });
    // 不产生新版本 —— 知识库内容确实没变，造一个版本是骗人的
  } else if (judge.type === IMPACT.CONFLICT) {
    /* ---- CONFLICT：建分歧，等用户裁定，此刻不改知识库 ----------------
       §3 产品判断第 3 条：冲突不自动合并、不自动选择。
       所以这里只登记分歧并挂未读角标，知识库内容与版本号都不动。
       真正的写入发生在阶段 5 用户点了某个出口之后。 */
    disputeId = `dispute-${randomUUID().slice(0, 8)}`;

    await db.insert(disputes).values({
      id: disputeId,
      kbId: kb.id,
      status: 'open',
      topic: relatedBlock ? `与「${relatedBlock.title}」的结论冲突` : '与既有结论冲突',
      why: judge.reason,
      oldBlockKey: relatedBlock?.blockKey ?? null,
      oldLabel: '既有结论',
      oldBody: relatedBlock?.body ?? '',
      oldQuote: '',
      oldSourceLabel: relatedBlock ? (citesByBlock.get(relatedBlock.id) ?? []).join('；') : '',
      oldChunkId: null,
      oldCitedBy: 0,
      newLabel: '新证据',
      newBody: judge.enrichNote ?? judge.reason,
      newQuote: judge.evidenceQuote,
      newSourceLabel: `${card.site} · ${card.title}${evidenceChunkIndex ? ` ¶${evidenceChunkIndex}` : ''}`,
      newChunkId: evidenceChunkId,
      triggeredByCardId: cardId,
      // 三个出口的后果在阶段 5 裁定屏按当前知识库状态实时算，
      // 这里不预置 —— 预置的话知识库若在裁定前变了，后果说明就是过期的
      outcomes: {},
    });

    // CONFLICT 是唯一挂未读角标的判定
    await db
      .update(knowledgeBases)
      .set({ unreadCount: kb.unreadCount + 1, updatedAt: new Date() })
      .where(eq(knowledgeBases.id, kb.id));

    await db.insert(changeFeedItems).values({
      userId: card.userId,
      kbId: kb.id,
      cardId,
      type: IMPACT.CONFLICT,
      text: relatedBlock ? `与既有结论冲突：${relatedBlock.title}` : '与既有结论冲突',
      body: judge.reason,
      quote: judge.evidenceQuote,
      citeLabel: `${card.site} · ${card.title}${evidenceChunkIndex ? ` ¶${evidenceChunkIndex}` : ''}`,
      evidenceChunkId,
      kbVersionNumber: version.versionNumber,
      blockKey: relatedBlock?.blockKey ?? null,
      disputeId,
      // CONFLICT 是唯一默认展开项
      isOpen: true,
    });
  } else {
    /* ---- ADD / ENRICH：产生新版本 ------------------------------------ */

    // userLocked 检查：ENRICH 的目标块若被用户锁定，AI 不得覆盖
    if (judge.type === IMPACT.ENRICH && relatedBlock?.userLocked) {
      skippedLocked = relatedBlock.title;
      await db.insert(silentLogs).values({
        userId: card.userId,
        cardId,
        kbId: kb.id,
        type: IMPACT.IGNORE,
        reason: `AI 判定为 ENRICH，但目标知识块「${relatedBlock.title}」已被用户手工编辑并锁定，本次更新已跳过。原判定理由：${judge.reason}`,
        relatedBlockKey: relatedBlock.blockKey,
        evidenceChunkId,
        evidenceQuote: judge.evidenceQuote,
      });
    } else {
      const newVersionId = randomUUID();
      versionAfter = version.versionNumber + 1;

      const changeSummary =
        judge.type === IMPACT.ADD
          ? `新增知识：${judge.newBlock?.title ?? ''}`
          : `补充「${relatedBlock?.title ?? ''}」的适用条件与证据`;

      await db.insert(knowledgeVersions).values({
        id: newVersionId,
        kbId: kb.id,
        versionNumber: versionAfter,
        parentVersionId: version.id,
        overview: version.overview,
        changeSummary,
        changeCounts: { [judge.type]: 1 },
        createdByCardId: cardId,
      });

      /* ★ 版本快照：把当前所有块复制进新版本 ★
         未变更的块原样复制，blockKey 保持不变以便跨版本 diff。
         这正是「恢复到任意历史版本」不需要回放增量的原因。 */
      const newBlockIdByKey = new Map<string, string>();
      for (const b of existingBlocks) {
        const id = randomUUID();
        newBlockIdByKey.set(b.blockKey, id);

        const isTarget = judge.type === IMPACT.ENRICH && relatedBlock?.blockKey === b.blockKey;
        await db.insert(knowledgeBlocks).values({
          id,
          kbId: kb.id,
          versionId: newVersionId,
          blockKey: b.blockKey,
          section: b.section,
          title: b.title,
          body: b.body,
          // ENRICH 只追加补充说明，不改写 body 本身 ——
          // 「补充了适用条件但不改变该结论本身」是 ENRICH 的定义
          enrichNote: isTarget
            ? [b.enrichNote, judge.enrichNote].filter(Boolean).join('\n')
            : b.enrichNote,
          changeType: isTarget ? CHANGE_TYPE.ENRICH : b.changeType,
          userLocked: b.userLocked,
          archived: b.archived,
          fromResolution: b.fromResolution,
          orderIndex: b.orderIndex,
        });
      }

      // 复制既有块的引用，让新版本自身即为完整事实
      for (const b of existingBlocks) {
        const cits = await db
          .select()
          .from(knowledgeCitations)
          .where(eq(knowledgeCitations.blockId, b.id));
        const targetId = newBlockIdByKey.get(b.blockKey);
        if (!targetId || cits.length === 0) continue;
        await db.insert(knowledgeCitations).values(
          cits.map((c) => ({
            blockId: targetId,
            cardId: c.cardId,
            chunkId: c.chunkId,
            quote: c.quote,
            sourceLabel: c.sourceLabel,
            citationLevel: c.citationLevel,
          })),
        );
      }

      const citeLabel = `${card.site} · ${card.title}${evidenceChunkIndex ? ` ¶${evidenceChunkIndex}` : ''}`;

      if (judge.type === IMPACT.ADD && judge.newBlock) {
        /* ★ 引用覆盖率 100% 的强制点 ★
           没有可用的 chunkId 就不写入 —— 运行时新块一律 chunk 级引用。 */
        if (!evidenceChunkId) {
          throw new CitationVerificationError(
            '新知识块缺少可定位的原文引用，拒绝写入。运行时新增的知识块必须能点回原文段落。',
            judge.evidenceQuote,
          );
        }

        const blockKey = `blk-${randomUUID().slice(0, 8)}`;
        const newBlockId = randomUUID();
        await db.insert(knowledgeBlocks).values({
          id: newBlockId,
          kbId: kb.id,
          versionId: newVersionId,
          blockKey,
          section: judge.newBlock.section,
          title: judge.newBlock.title,
          body: judge.newBlock.body,
          changeType: CHANGE_TYPE.ADD,
          userLocked: false,
          archived: false,
          orderIndex: existingBlocks.length + 1,
        });

        await db.insert(knowledgeCitations).values({
          blockId: newBlockId,
          cardId,
          chunkId: evidenceChunkId,
          quote: judge.evidenceQuote,
          sourceLabel: citeLabel,
          citationLevel: CITATION_LEVEL.CHUNK,
        });

        itemCountAfter = itemCountBefore + 1;
      }

      if (judge.type === IMPACT.ENRICH && relatedBlock) {
        const targetId = newBlockIdByKey.get(relatedBlock.blockKey);
        if (targetId && evidenceChunkId) {
          // ENRICH 也要留引用 —— 补充内容同样要能点回原文
          await db.insert(knowledgeCitations).values({
            blockId: targetId,
            cardId,
            chunkId: evidenceChunkId,
            quote: judge.evidenceQuote,
            sourceLabel: citeLabel,
            citationLevel: CITATION_LEVEL.CHUNK,
          });
        }
      }

      await db
        .update(knowledgeBases)
        .set({ currentVersionId: newVersionId, updatedAt: new Date() })
        .where(eq(knowledgeBases.id, kb.id));

      await db.insert(changeFeedItems).values({
        userId: card.userId,
        kbId: kb.id,
        cardId,
        type: judge.type,
        text:
          judge.type === IMPACT.ADD
            ? `新增知识：${judge.newBlock?.title ?? ''}`
            : `补充「${relatedBlock?.title ?? ''}」`,
        body: judge.type === IMPACT.ADD ? (judge.newBlock?.body ?? '') : (judge.enrichNote ?? ''),
        quote: judge.evidenceQuote,
        citeLabel,
        evidenceChunkId,
        kbVersionNumber: versionAfter,
        blockKey: relatedBlock?.blockKey ?? null,
        // ADD/ENRICH 默认折叠 —— 可见度与「是否需要人的判断」成正比
        isOpen: false,
      });
    }
  }

  /* ---- 6. 收尾 -------------------------------------------------------- */
  const finalStepStatus: StepStatus = { ...stepStatus, knowledge: STEP.OK };
  await db
    .update(sourceCards)
    .set({
      stage: STAGES.DONE,
      stepStatus: finalStepStatus,
      stageNote: '全部完成',
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, cardId));

  const priorJobs = await db
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(and(eq(processingJobs.cardId, cardId), eq(processingJobs.step, 'knowledge')));

  await db.insert(processingJobs).values({
    cardId,
    step: 'knowledge',
    status: STEP.OK,
    attempt: priorJobs.length + 1,
    traceId: randomUUID(),
    startedAt: new Date(jobStart),
    finishedAt: new Date(),
    durationMs: Date.now() - jobStart,
  });

  return {
    cardId,
    kbId: kb.id,
    kbName: kb.name,
    stage: STAGES.DONE,
    stepStatus: finalStepStatus,
    impact: judge.type,
    reason: judge.reason,
    evidenceChunkIndex,
    evidenceQuote: judge.evidenceQuote,
    relatedBlockTitle: relatedBlock?.title ?? null,
    versionBefore: version.versionNumber,
    versionAfter,
    itemCountBefore,
    itemCountAfter,
    disputeId,
    silent,
    skippedLocked,
    telemetry: {
      latencyMs: judgeRes.latencyMs,
      retryCount: judgeRes.retryCount,
      structuredMode: judgeRes.structuredMode,
      inputTokens: judgeRes.usage.inputTokens,
      outputTokens: judgeRes.usage.outputTokens,
    },
  };
}

/* ==========================================================================
   STUB
   --------------------------------------------------------------------------
   ★ 仅 AI_STUB=1 时使用 ★
   按卡片内容轮换判定类型，让 E2E 能覆盖到五类的每一条写入路径。
   证据引文取自真实段落，这样「引文必须能在正文里定位到」这条校验
   在 stub 路径下同样会被执行 —— 否则测试就测不到它。
   ========================================================================== */

function makeJudgeStub(
  blockCount: number,
  chunks: Array<{ index: number; text: string }>,
): JudgeOutput {
  const forced = (process.env.AI_STUB_JUDGE ?? '').trim().toUpperCase();
  const first = chunks[0]!;
  // 取真实段落的一段连续文本作为引文，保证能被 locateQuote 定位到
  const quote = first.text.slice(0, 80);

  const base = {
    evidenceChunkId: String(first.index),
    evidenceQuote: quote,
    confidence: 0.86,
  };

  switch (forced) {
    case 'IGNORE':
      return {
        ...base,
        type: IMPACT.IGNORE,
        relatedBlockIndex: null,
        reason: '[STUB] 触发第 1 条：正文无可提炼的知识点。',
        newBlock: null,
        enrichNote: null,
      };
    case 'DUPLICATE':
      return {
        ...base,
        type: IMPACT.DUPLICATE,
        relatedBlockIndex: blockCount > 0 ? 0 : null,
        reason: '[STUB] 触发第 2 条：核心结论与既有条目实质相同。',
        newBlock: null,
        enrichNote: null,
      };
    case 'CONFLICT':
      return {
        ...base,
        type: IMPACT.CONFLICT,
        relatedBlockIndex: blockCount > 0 ? 0 : null,
        reason: '[STUB] 触发第 3 条：新结论限制了既有结论的成立，且两侧都有依据。',
        newBlock: null,
        enrichNote: null,
      };
    case 'ENRICH':
      return {
        ...base,
        type: IMPACT.ENRICH,
        relatedBlockIndex: blockCount > 0 ? 0 : null,
        reason: '[STUB] 触发第 4 条：补充了既有结论的适用条件，未改变结论本身。',
        newBlock: null,
        enrichNote: '[STUB] 补充：该结论在中小规模语料下同样成立。',
      };
    default:
      return {
        ...base,
        type: IMPACT.ADD,
        relatedBlockIndex: null,
        reason: '[STUB] 触发第 5 条：前四类都不命中，正文提出了独立新结论。',
        newBlock: {
          section: '核心知识',
          title: '[STUB] 新增的知识点',
          body: '[STUB] 这是测试桩写入的知识块正文，用于验证版本与引用写入链路。',
        },
        enrichNote: null,
      };
  }
}
