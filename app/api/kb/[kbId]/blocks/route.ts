import { and, asc, desc, eq, or } from 'drizzle-orm';

import { db } from '@/db';
import {
  contentChunks,
  disputes,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
  sourceCards,
} from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { KB_PAGE_SECTIONS, RESOLUTION } from '@/lib/constants';

/**
 * GET /api/kb/[kbId]/blocks
 * ---------------------------------------------------------------------------
 * 返回知识库当前版本的全部知识块，按 judge-prompt.md §3 的三个分区分组，
 * 外加两个派生段（分歧与待验证、最近更新）——合起来就是知识库全页的六段结构。
 *
 * 每个块都带上它的引用（含 chunkIndex），让「点回原文」在前端不需要二次查询。
 */

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, context: { params: Promise<{ kbId: string }> }) {
  const { kbId } = await context.params;

  const kbRows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
      updatedAt: knowledgeBases.updatedAt,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);

  const kb = kbRows[0];
  if (!kb?.currentVersionId) return fail(404, 'KB_NOT_FOUND', '知识库不存在或没有当前版本');

  const vRows = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
      changeSummary: knowledgeVersions.changeSummary,
      createdAt: knowledgeVersions.createdAt,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const version = vRows[0];
  if (!version) return fail(500, 'VERSION_MISSING', '当前版本记录缺失');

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
      fromResolution: knowledgeBlocks.fromResolution,
      orderIndex: knowledgeBlocks.orderIndex,
      createdAt: knowledgeBlocks.createdAt,
    })
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, version.id))
    .orderBy(asc(knowledgeBlocks.orderIndex), asc(knowledgeBlocks.createdAt));

  // 引用一次查完，避免 N+1
  const cits = await db
    .select({
      blockId: knowledgeCitations.blockId,
      quote: knowledgeCitations.quote,
      sourceLabel: knowledgeCitations.sourceLabel,
      citationLevel: knowledgeCitations.citationLevel,
      cardId: knowledgeCitations.cardId,
      cardTitle: sourceCards.title,
      cardUrl: sourceCards.url,
      chunkIndex: contentChunks.chunkIndex,
    })
    .from(knowledgeCitations)
    .leftJoin(sourceCards, eq(knowledgeCitations.cardId, sourceCards.id))
    .leftJoin(contentChunks, eq(knowledgeCitations.chunkId, contentChunks.id));

  const citsByBlock = new Map<string, typeof cits>();
  for (const c of cits) {
    const list = citsByBlock.get(c.blockId) ?? [];
    list.push(c);
    citsByBlock.set(c.blockId, list);
  }

  const enriched = blocks.map((b) => ({
    ...b,
    citations: citsByBlock.get(b.id) ?? [],
  }));

  const active = enriched.filter((b) => !b.archived);

  /* 分歧与待验证区。
     ★ 包含未裁定的，也包含裁定为「保留旧结论」的 ★
     keep_old 的语义是「新证据未采纳，但保留在分歧区备查」（设计稿原文）。
     若这里只查 status='open'，keep_old 之后那条新证据就从界面上彻底消失了 ——
     而接口返回的 staysInDisputeArea 却说它还在，前后自相矛盾。
     defer 保持 open，所以天然包含在内。 */
  const openDisputes = await db
    .select({
      id: disputes.id,
      status: disputes.status,
      resolution: disputes.resolution,
      topic: disputes.topic,
      why: disputes.why,
      oldBlockKey: disputes.oldBlockKey,
      oldBody: disputes.oldBody,
      newBody: disputes.newBody,
      newSourceLabel: disputes.newSourceLabel,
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

  // 最近更新：版本历史
  const recentVersions = await db
    .select({
      versionNumber: knowledgeVersions.versionNumber,
      changeSummary: knowledgeVersions.changeSummary,
      changeCounts: knowledgeVersions.changeCounts,
      createdAt: knowledgeVersions.createdAt,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.kbId, kbId))
    .orderBy(desc(knowledgeVersions.versionNumber))
    .limit(10);

  return ok({
    kb: {
      id: kb.id,
      name: kb.name,
      unreadCount: kb.unreadCount,
      updatedAt: kb.updatedAt,
      // 条目数一律派生
      itemCount: active.length,
      versionNumber: version.versionNumber,
      overview: version.overview,
    },
    /** 知识库全页的六段结构 */
    sections: KB_PAGE_SECTIONS,
    blocks: active,
    archivedBlocks: enriched.filter((b) => b.archived),
    bySection: {
      核心知识: active.filter((b) => b.section === '核心知识'),
      方法与实践: active.filter((b) => b.section === '方法与实践'),
      案例与证据: active.filter((b) => b.section === '案例与证据'),
    },
    disputes: openDisputes,
    recentVersions,
    /** 引用覆盖率 —— 用于自检，也用于 README 里的数据 */
    citationCoverage: {
      total: active.length,
      withChunkLevel: active.filter((b) =>
        b.citations.some((c) => c.citationLevel === 'chunk' && c.chunkIndex !== null),
      ).length,
      sourceOnly: active.filter(
        (b) => b.citations.length > 0 && b.citations.every((c) => c.citationLevel === 'source_only'),
      ).length,
      none: active.filter((b) => b.citations.length === 0).length,
    },
  });
}
