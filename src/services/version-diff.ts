/**
 * 版本对比与恢复
 * ===========================================================================
 * ★ 版本不可变让 diff 变成纯函数 ★
 * 每个版本持有该版本下完整的知识块快照，所以对比两个版本 = 比对两组行。
 * 不需要回放增量、不需要重建中间态，也就不存在「回放逻辑有 bug 导致
 * 历史被静默篡改」这种问题。
 *
 * 同理，恢复到任意版本 = 把目标版本的行复制成一个新版本。
 * ★ 不是把 currentVersionId 指回去 ★ —— 那样会让 v7 之后的历史悬空，
 * 而 PRD 要求「恢复后原版本仍保留在历史中可再次恢复」。
 *
 * blockKey 是跨版本的稳定身份：同一条知识在不同版本里 id 不同但 blockKey 相同。
 * 整个 diff 的配对逻辑都建立在这上面。
 * ===========================================================================
 */

import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, max } from 'drizzle-orm';

import { db } from '@/db';
import {
  contentChunks,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  sourceCards,
} from '@/db/schema';
import type { BlockSection, ChangeType } from '@/lib/constants';

/* ==========================================================================
   版本列表
   ========================================================================== */

export interface VersionSummary {
  id: string;
  versionNumber: number;
  changeSummary: string;
  changeCounts: Record<string, number>;
  createdAt: Date;
  /** 由哪张卡片触发 */
  triggeredByTitle: string | null;
  /** 由哪个裁定出口产生 */
  createdByResolution: string | null;
  /** 是否是当前版本 */
  isCurrent: boolean;
  /** 该版本下的活跃条目数 */
  itemCount: number;
}

export async function listVersions(kbId: string): Promise<VersionSummary[]> {
  const kbRows = await db
    .select({ currentVersionId: knowledgeBases.currentVersionId })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);
  const currentId = kbRows[0]?.currentVersionId ?? null;

  const rows = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      changeSummary: knowledgeVersions.changeSummary,
      changeCounts: knowledgeVersions.changeCounts,
      createdAt: knowledgeVersions.createdAt,
      createdByResolution: knowledgeVersions.createdByResolution,
      triggeredByTitle: sourceCards.title,
    })
    .from(knowledgeVersions)
    .leftJoin(sourceCards, eq(knowledgeVersions.createdByCardId, sourceCards.id))
    .where(eq(knowledgeVersions.kbId, kbId))
    .orderBy(desc(knowledgeVersions.versionNumber));

  const counts = new Map<string, number>();
  for (const v of rows) {
    const blocks = await db
      .select({ id: knowledgeBlocks.id })
      .from(knowledgeBlocks)
      .where(and(eq(knowledgeBlocks.versionId, v.id), eq(knowledgeBlocks.archived, false)));
    counts.set(v.id, blocks.length);
  }

  return rows.map((v) => ({
    id: v.id,
    versionNumber: v.versionNumber,
    changeSummary: v.changeSummary,
    changeCounts: (v.changeCounts ?? {}) as Record<string, number>,
    createdAt: v.createdAt,
    triggeredByTitle: v.triggeredByTitle,
    createdByResolution: v.createdByResolution,
    isCurrent: v.id === currentId,
    itemCount: counts.get(v.id) ?? 0,
  }));
}

/* ==========================================================================
   Diff
   ========================================================================== */

/** 一个知识块在两个版本之间的变化 */
export type BlockDiffKind = 'added' | 'removed' | 'revised' | 'enriched' | 'archived' | 'unchanged';

export interface BlockDiff {
  blockKey: string;
  kind: BlockDiffKind;
  section: BlockSection;
  title: string;
  /** 变更后的内容。removed 时为 null */
  body: string | null;
  /** 变更前的内容。added 时为 null */
  prevBody: string | null;
  enrichNote: string | null;
  prevEnrichNote: string | null;
  /** 标题是否也变了 */
  prevTitle: string | null;
  changeType: ChangeType | null;
  userLocked: boolean;
  citations: Array<{ sourceLabel: string; chunkIndex: number | null; cardId: string | null }>;
  /** 行内 diff：仅在 revised / enriched 时有值 */
  inline: { removed: string; added: string } | null;
}

export interface VersionDiff {
  kbId: string;
  kbName: string;
  base: { id: string; versionNumber: number; createdAt: Date } | null;
  head: { id: string; versionNumber: number; createdAt: Date; changeSummary: string };
  /** 有变化的块，按分区顺序 */
  changes: BlockDiff[];
  /** 未变化的块，按分区分组折叠展示 */
  unchanged: Array<{ section: BlockSection; titles: string[] }>;
  counts: { added: number; removed: number; revised: number; enriched: number; unchanged: number };
  /** 恢复到 base 的影响说明。base 为 null 时不可恢复 */
  restorePreview: RestorePreview | null;
}

export interface RestorePreview {
  targetVersionNumber: number;
  /** 恢复会撤销的变更 */
  willUndo: { added: number; revised: number; enriched: number; removed: number };
  /** 受影响的知识块标题 */
  affectedTitles: string[];
  /** 这些块上共有多少处引用会一并回退 */
  affectedCitations: number;
  /** 恢复后会产生的版本号 */
  resultingVersion: number;
  /** 已裁定的分歧不受影响 —— 明确告知，避免用户以为恢复会重开分歧 */
  note: string;
}

const SECTION_ORDER: BlockSection[] = ['核心知识', '方法与实践', '案例与证据'];

/**
 * 极简行内 diff：找出公共前后缀，中间部分即为差异。
 *
 * 不引入 diff 库的理由：知识块的正文是整段重写而非逐字编辑，
 * 字级 LCS 算出来的结果会是一堆碎片，反而看不清改了什么。
 * 「公共前缀 + 变化段 + 公共后缀」恰好匹配设计稿里那种
 * 「一句删除、一句新增」的展示形态。
 */
export function inlineDiff(before: string, after: string): { removed: string; added: string } {
  if (before === after) return { removed: '', added: '' };

  let start = 0;
  const maxStart = Math.min(before.length, after.length);
  while (start < maxStart && before[start] === after[start]) start += 1;

  let end = 0;
  const maxEnd = Math.min(before.length - start, after.length - start);
  while (end < maxEnd && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end += 1;
  }

  return {
    removed: before.slice(start, before.length - end),
    added: after.slice(start, after.length - end),
  };
}

async function loadBlocks(versionId: string) {
  const blocks = await db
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
      orderIndex: knowledgeBlocks.orderIndex,
    })
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, versionId))
    .orderBy(asc(knowledgeBlocks.orderIndex), asc(knowledgeBlocks.createdAt));

  return blocks;
}

/** 引用单独查：需要 join content_chunks 才能拿到 ¶N */
async function loadCitations(versionId: string) {
  const rows = await db
    .select({
      blockKey: knowledgeBlocks.blockKey,
      sourceLabel: knowledgeCitations.sourceLabel,
      cardId: knowledgeCitations.cardId,
      chunkIndex: contentChunks.chunkIndex,
    })
    .from(knowledgeCitations)
    .innerJoin(knowledgeBlocks, eq(knowledgeCitations.blockId, knowledgeBlocks.id))
    .leftJoin(contentChunks, eq(knowledgeCitations.chunkId, contentChunks.id))
    .where(eq(knowledgeBlocks.versionId, versionId));

  const byKey = new Map<
    string,
    Array<{ sourceLabel: string; chunkIndex: number | null; cardId: string | null }>
  >();
  for (const r of rows) {
    const list = byKey.get(r.blockKey) ?? [];
    list.push({ sourceLabel: r.sourceLabel, chunkIndex: r.chunkIndex, cardId: r.cardId });
    byKey.set(r.blockKey, list);
  }
  return byKey;
}

/**
 * 对比两个版本。base 省略时自动取 head 的父版本。
 */
export async function diffVersions(
  kbId: string,
  headVersionNumber?: number,
  baseVersionNumber?: number,
): Promise<VersionDiff | null> {
  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);
  const kb = kbRows[0];
  if (!kb?.currentVersionId) return null;

  const all = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      parentVersionId: knowledgeVersions.parentVersionId,
      changeSummary: knowledgeVersions.changeSummary,
      createdAt: knowledgeVersions.createdAt,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.kbId, kbId))
    .orderBy(desc(knowledgeVersions.versionNumber));

  if (all.length === 0) return null;

  const head =
    headVersionNumber !== undefined
      ? all.find((v) => v.versionNumber === headVersionNumber)
      : (all.find((v) => v.id === kb.currentVersionId) ?? all[0]);
  if (!head) return null;

  const base =
    baseVersionNumber !== undefined
      ? (all.find((v) => v.versionNumber === baseVersionNumber) ?? null)
      : head.parentVersionId
        ? (all.find((v) => v.id === head.parentVersionId) ?? null)
        : null;

  const headBlocks = await loadBlocks(head.id);
  const headCits = await loadCitations(head.id);
  const baseBlocks = base ? await loadBlocks(base.id) : [];

  const baseByKey = new Map(baseBlocks.map((b) => [b.blockKey, b]));
  const headByKey = new Map(headBlocks.map((b) => [b.blockKey, b]));

  const changes: BlockDiff[] = [];
  const unchangedBySection = new Map<BlockSection, string[]>();

  /* ---- head 侧：新增 / 修订 / 补充 / 归档 / 未变 -------------------- */
  for (const h of headBlocks) {
    const b = baseByKey.get(h.blockKey);
    const citations = headCits.get(h.blockKey) ?? [];

    if (!b) {
      // base 里没有 → 新增。归档状态的新块不展示（不该存在，但防御一下）
      if (h.archived) continue;
      changes.push({
        blockKey: h.blockKey,
        kind: 'added',
        section: h.section,
        title: h.title,
        body: h.body,
        prevBody: null,
        enrichNote: h.enrichNote,
        prevEnrichNote: null,
        prevTitle: null,
        changeType: h.changeType,
        userLocked: h.userLocked,
        citations,
        inline: null,
      });
      continue;
    }

    // base 里有：判断变了什么
    const bodyChanged = b.body !== h.body;
    const titleChanged = b.title !== h.title;
    const enrichChanged = (b.enrichNote ?? '') !== (h.enrichNote ?? '');
    const archivedNow = !b.archived && h.archived;

    if (archivedNow) {
      changes.push({
        blockKey: h.blockKey,
        kind: 'archived',
        section: h.section,
        title: h.title,
        body: h.body,
        prevBody: b.body,
        enrichNote: h.enrichNote,
        prevEnrichNote: b.enrichNote,
        prevTitle: titleChanged ? b.title : null,
        changeType: h.changeType,
        userLocked: h.userLocked,
        citations,
        inline: null,
      });
      continue;
    }

    if (h.archived) continue; // 两个版本都已归档，不算变化

    if (!bodyChanged && !titleChanged && !enrichChanged) {
      const list = unchangedBySection.get(h.section) ?? [];
      list.push(h.title);
      unchangedBySection.set(h.section, list);
      continue;
    }

    /* 区分 revised 与 enriched：
       body 变了是修订（结论本身改了），只有 enrichNote 变了是补充
       （结论没动，加了适用条件）。这个区分对应 ENRICH 的定义 ——
       「补充适用条件但不改变结论本身」。 */
    const kind: BlockDiffKind = bodyChanged || titleChanged ? 'revised' : 'enriched';
    const beforeText = bodyChanged ? b.body : (b.enrichNote ?? '');
    const afterText = bodyChanged ? h.body : (h.enrichNote ?? '');

    changes.push({
      blockKey: h.blockKey,
      kind,
      section: h.section,
      title: h.title,
      body: h.body,
      prevBody: b.body,
      enrichNote: h.enrichNote,
      prevEnrichNote: b.enrichNote,
      prevTitle: titleChanged ? b.title : null,
      changeType: h.changeType,
      userLocked: h.userLocked,
      citations,
      inline: inlineDiff(beforeText, afterText),
    });
  }

  /* ---- base 侧独有的 → 被移除 ------------------------------------- */
  for (const b of baseBlocks) {
    if (b.archived) continue;
    if (headByKey.has(b.blockKey)) continue;
    changes.push({
      blockKey: b.blockKey,
      kind: 'removed',
      section: b.section,
      title: b.title,
      body: null,
      prevBody: b.body,
      enrichNote: null,
      prevEnrichNote: b.enrichNote,
      prevTitle: null,
      changeType: b.changeType,
      userLocked: b.userLocked,
      citations: [],
      inline: null,
    });
  }

  // 按分区顺序排，让 diff 的阅读顺序与知识库全页一致
  changes.sort(
    (a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section),
  );

  const unchanged = SECTION_ORDER.filter((s) => unchangedBySection.has(s)).map((section) => ({
    section,
    titles: unchangedBySection.get(section) ?? [],
  }));

  const counts = {
    added: changes.filter((c) => c.kind === 'added').length,
    removed: changes.filter((c) => c.kind === 'removed' || c.kind === 'archived').length,
    revised: changes.filter((c) => c.kind === 'revised').length,
    enriched: changes.filter((c) => c.kind === 'enriched').length,
    unchanged: unchanged.reduce((n, u) => n + u.titles.length, 0),
  };

  /* ---- 恢复预览 ------------------------------------------------------ */
  let restorePreview: RestorePreview | null = null;
  if (base) {
    const affectedTitles = changes
      .filter((c) => c.kind !== 'unchanged')
      .map((c) => c.title)
      .slice(0, 8);
    const affectedCitations = changes.reduce((n, c) => n + c.citations.length, 0);
    const maxRows = await db
      .select({ maxNumber: max(knowledgeVersions.versionNumber) })
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.kbId, kbId));

    restorePreview = {
      targetVersionNumber: base.versionNumber,
      willUndo: {
        added: counts.added,
        revised: counts.revised,
        enriched: counts.enriched,
        removed: counts.removed,
      },
      affectedTitles,
      affectedCitations,
      resultingVersion: Number(maxRows[0]?.maxNumber ?? head.versionNumber) + 1,
      note: `恢复会产生一个新版本，${head.versionNumber >= base.versionNumber ? `v${head.versionNumber}` : '当前版本'} 仍保留在历史中可再次恢复。已裁定的分歧不受影响。`,
    };
  }

  return {
    kbId: kb.id,
    kbName: kb.name,
    base: base ? { id: base.id, versionNumber: base.versionNumber, createdAt: base.createdAt } : null,
    head: {
      id: head.id,
      versionNumber: head.versionNumber,
      createdAt: head.createdAt,
      changeSummary: head.changeSummary,
    },
    changes,
    unchanged,
    counts,
    restorePreview,
  };
}

/* ==========================================================================
   恢复
   ========================================================================== */

export interface RestoreResult {
  kbId: string;
  restoredFrom: number;
  versionBefore: number;
  versionAfter: number;
  itemCountBefore: number;
  itemCountAfter: number;
  copiedBlocks: number;
  copiedCitations: number;
  note: string;
}

/**
 * 恢复到指定版本。
 *
 * ★ 实现方式是「把目标版本的行复制成新版本」，不是把指针指回去 ★
 * 指回去会让目标版本之后的历史悬空，而 PRD 要求恢复后原版本仍可再次恢复。
 * 复制则让恢复本身成为版本历史的一部分 —— 撤销一次恢复就是再恢复一次。
 */
export async function restoreVersion(
  kbId: string,
  targetVersionNumber: number,
): Promise<RestoreResult> {
  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      currentVersionId: knowledgeBases.currentVersionId,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);
  const kb = kbRows[0];
  if (!kb?.currentVersionId) throw new Error('知识库不存在或没有当前版本');

  const target = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
    })
    .from(knowledgeVersions)
    .where(
      and(eq(knowledgeVersions.kbId, kbId), eq(knowledgeVersions.versionNumber, targetVersionNumber)),
    )
    .limit(1);
  if (!target[0]) throw new Error(`版本 v${targetVersionNumber} 不存在`);

  const currentRows = await db
    .select({ versionNumber: knowledgeVersions.versionNumber })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const currentNumber = currentRows[0]?.versionNumber ?? 1;

  if (currentNumber === targetVersionNumber) {
    throw new Error(`当前已经是 v${targetVersionNumber}，无需恢复`);
  }

  const beforeActive = await db
    .select({ id: knowledgeBlocks.id })
    .from(knowledgeBlocks)
    .where(and(eq(knowledgeBlocks.versionId, kb.currentVersionId), eq(knowledgeBlocks.archived, false)));

  // 版本号取历史最大值 + 1，与裁定路径同一规则（避免撞唯一索引）
  const maxRows = await db
    .select({ maxNumber: max(knowledgeVersions.versionNumber) })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.kbId, kbId));
  const nextNumber = Number(maxRows[0]?.maxNumber ?? currentNumber) + 1;

  const newVersionId = randomUUID();
  await db.insert(knowledgeVersions).values({
    id: newVersionId,
    kbId,
    versionNumber: nextNumber,
    // 父版本记当前版本而不是目标版本 —— 版本链要反映真实的演进顺序
    parentVersionId: kb.currentVersionId,
    overview: target[0].overview,
    changeSummary: `恢复到 v${targetVersionNumber}`,
    /* changeCounts 只统计 AI 判定（ADD/ENRICH/CONFLICT/…），恢复不是一次判定，
       所以留空。「这是一次恢复」由 changeSummary 与 restoredFromVersionId 表达。
       类型系统在这里挡了我一次：原本想写 { RESTORE: 1 }，被 ImpactType 拒绝，
       而它是对的 —— 混进去会让「本版新增几条知识」的统计失真。 */
    changeCounts: {},
    restoredFromVersionId: target[0].id,
  });

  const sourceBlocks = await db
    .select()
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, target[0].id))
    .orderBy(asc(knowledgeBlocks.orderIndex));

  let copiedCitations = 0;
  for (const b of sourceBlocks) {
    const id = randomUUID();
    await db.insert(knowledgeBlocks).values({
      id,
      kbId,
      versionId: newVersionId,
      blockKey: b.blockKey,
      section: b.section,
      title: b.title,
      body: b.body,
      enrichNote: b.enrichNote,
      /* ★ 保留原 changeType，不覆盖成「恢复」★
         changeType 描述的是「这条知识当初是怎么来的」（ADD/ENRICH/REVISED），
         覆盖掉会丢失原信息。而「本版本由恢复产生」是版本的属性，
         已由 changeSummary 与 restoredFromVersionId 承载 —— 记在版本上是对的位置。 */
      changeType: b.changeType,
      userLocked: b.userLocked,
      archived: b.archived,
      fromResolution: b.fromResolution,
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
      copiedCitations += cits.length;
    }
  }

  await db
    .update(knowledgeBases)
    .set({ currentVersionId: newVersionId, updatedAt: new Date() })
    .where(eq(knowledgeBases.id, kbId));

  const afterActive = sourceBlocks.filter((b) => !b.archived).length;

  return {
    kbId,
    restoredFrom: targetVersionNumber,
    versionBefore: currentNumber,
    versionAfter: nextNumber,
    itemCountBefore: beforeActive.length,
    itemCountAfter: afterActive,
    copiedBlocks: sourceBlocks.length,
    copiedCitations,
    note: `已恢复到 v${targetVersionNumber} 的内容，产生 v${nextNumber}。v${currentNumber} 仍保留在版本历史中，可再次恢复。`,
  };
}
