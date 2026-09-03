import { randomUUID } from 'node:crypto';

import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import {
  knowledgeBases,
  knowledgeBlocks,
  knowledgeCitations,
  knowledgeVersions,
} from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { BLOCK_SECTIONS, CHANGE_TYPE, type BlockSection } from '@/lib/constants';

/**
 * 知识块手工编辑
 * ---------------------------------------------------------------------------
 * PATCH  /api/kb/[kbId]/blocks/[blockKey]   编辑内容（自动置 userLocked）
 * DELETE /api/kb/[kbId]/blocks/[blockKey]   归档（不物理删除）
 *
 * ★ 这个端点是 userLocked 唯一的置位入口 ★
 * 没有它，阶段 4 验收标准里的「用户手工编辑过的知识块标记 userLocked，
 * 后续 AI 更新不得覆盖」就永远无法演示，字段会变成死代码。
 *
 * ★ 手工编辑同样产生不可变新版本 ★
 * 用户的编辑与 AI 的更新在版本语义上是平等的 —— 都是知识库的一次演进，
 * 都要可回溯。让人工编辑绕过版本机制，等于给历史开了一个后门。
 */

export const dynamic = 'force-dynamic';

interface Ctx {
  params: Promise<{ kbId: string; blockKey: string }>;
}

/** 建新版本并把当前所有块快照进去，返回 { newVersionId, versionNumber, idByKey } */
async function forkVersion(
  kbId: string,
  currentVersionId: string,
  overview: string,
  currentNumber: number,
  changeSummary: string,
  changeCounts: Record<string, number>,
): Promise<{ newVersionId: string; versionNumber: number; idByKey: Map<string, string> }> {
  const newVersionId = randomUUID();
  const versionNumber = currentNumber + 1;

  await db.insert(knowledgeVersions).values({
    id: newVersionId,
    kbId,
    versionNumber,
    parentVersionId: currentVersionId,
    overview,
    changeSummary,
    changeCounts: changeCounts as never,
  });

  const blocks = await db
    .select()
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, currentVersionId))
    .orderBy(asc(knowledgeBlocks.orderIndex));

  const idByKey = new Map<string, string>();
  for (const b of blocks) {
    const id = randomUUID();
    idByKey.set(b.blockKey, id);
    await db.insert(knowledgeBlocks).values({
      id,
      kbId,
      versionId: newVersionId,
      blockKey: b.blockKey,
      section: b.section,
      title: b.title,
      body: b.body,
      enrichNote: b.enrichNote,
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
    }
  }

  return { newVersionId, versionNumber, idByKey };
}

async function loadKb(kbId: string) {
  const rows = await db
    .select({
      id: knowledgeBases.id,
      name: knowledgeBases.name,
      currentVersionId: knowledgeBases.currentVersionId,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, kbId))
    .limit(1);
  const kb = rows[0];
  if (!kb?.currentVersionId) return null;

  const vRows = await db
    .select({
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
      overview: knowledgeVersions.overview,
    })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb.currentVersionId))
    .limit(1);
  const version = vRows[0];
  if (!version) return null;

  return { kb, version };
}

export async function PATCH(request: Request, context: Ctx) {
  const { kbId, blockKey } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }
  const o = (body ?? {}) as {
    title?: unknown;
    body?: unknown;
    section?: unknown;
    enrichNote?: unknown;
    unlock?: unknown;
  };

  const loaded = await loadKb(kbId);
  if (!loaded) return fail(404, 'KB_NOT_FOUND', '知识库不存在或没有当前版本');
  const { kb, version } = loaded;

  const target = await db
    .select()
    .from(knowledgeBlocks)
    .where(and(eq(knowledgeBlocks.versionId, version.id), eq(knowledgeBlocks.blockKey, blockKey)))
    .limit(1);
  const block = target[0];
  if (!block) return fail(404, 'BLOCK_NOT_FOUND', '该版本下找不到这个知识块');

  const nextTitle = typeof o.title === 'string' && o.title.trim() !== '' ? o.title.trim() : block.title;
  const nextBody = typeof o.body === 'string' && o.body.trim() !== '' ? o.body.trim() : block.body;
  const nextEnrich =
    typeof o.enrichNote === 'string' ? (o.enrichNote.trim() === '' ? null : o.enrichNote.trim()) : block.enrichNote;

  let nextSection: BlockSection = block.section;
  if (typeof o.section === 'string' && o.section.trim() !== '') {
    if (!(BLOCK_SECTIONS as readonly string[]).includes(o.section.trim())) {
      return fail(400, 'BAD_SECTION', `section 必须是 ${BLOCK_SECTIONS.join(' / ')} 之一`);
    }
    nextSection = o.section.trim() as BlockSection;
  }

  const unchanged =
    nextTitle === block.title &&
    nextBody === block.body &&
    nextEnrich === block.enrichNote &&
    nextSection === block.section;

  // 只想解锁、不改内容：不产生新版本（内容确实没变，造版本是骗人的）
  if (unchanged && o.unlock === true) {
    await db.update(knowledgeBlocks).set({ userLocked: false }).where(eq(knowledgeBlocks.id, block.id));
    return ok({ kbId, blockKey, userLocked: false, versionCreated: false });
  }
  if (unchanged) {
    return ok({ kbId, blockKey, unchanged: true, versionCreated: false });
  }

  const { newVersionId, versionNumber, idByKey } = await forkVersion(
    kb.id,
    version.id,
    version.overview,
    version.versionNumber,
    `手工编辑：${nextTitle}`,
    {},
  );

  const newBlockId = idByKey.get(blockKey);
  if (!newBlockId) return fail(500, 'FORK_FAILED', '版本快照未包含目标知识块');

  await db
    .update(knowledgeBlocks)
    .set({
      title: nextTitle,
      body: nextBody,
      section: nextSection,
      enrichNote: nextEnrich,
      changeType: CHANGE_TYPE.REVISED,
      /* ★ 手工编辑即锁定 ★
         后续 AI 的 ENRICH 判定命中这个块时会跳过并记录原因，
         不会覆盖用户的编辑。unlock:true 可显式解锁交还给 AI。 */
      userLocked: o.unlock === true ? false : true,
    })
    .where(eq(knowledgeBlocks.id, newBlockId));

  await db
    .update(knowledgeBases)
    .set({ currentVersionId: newVersionId, updatedAt: new Date() })
    .where(eq(knowledgeBases.id, kb.id));

  return ok({
    kbId,
    blockKey,
    versionCreated: true,
    versionBefore: version.versionNumber,
    versionAfter: versionNumber,
    userLocked: o.unlock !== true,
    title: nextTitle,
    section: nextSection,
  });
}

export async function DELETE(_request: Request, context: Ctx) {
  const { kbId, blockKey } = await context.params;

  const loaded = await loadKb(kbId);
  if (!loaded) return fail(404, 'KB_NOT_FOUND', '知识库不存在或没有当前版本');
  const { kb, version } = loaded;

  const target = await db
    .select()
    .from(knowledgeBlocks)
    .where(and(eq(knowledgeBlocks.versionId, version.id), eq(knowledgeBlocks.blockKey, blockKey)))
    .limit(1);
  const block = target[0];
  if (!block) return fail(404, 'BLOCK_NOT_FOUND', '该版本下找不到这个知识块');
  if (block.archived) return ok({ kbId, blockKey, alreadyArchived: true });

  const { newVersionId, versionNumber, idByKey } = await forkVersion(
    kb.id,
    version.id,
    version.overview,
    version.versionNumber,
    `归档知识：${block.title}`,
    {},
  );

  const newBlockId = idByKey.get(blockKey);
  if (!newBlockId) return fail(500, 'FORK_FAILED', '版本快照未包含目标知识块');

  /* ★ 归档而非物理删除 ★
     历史版本里这条知识仍然存在且可查 —— 「知识库更新必须可回溯」
     要求删除动作本身也是可回溯的。 */
  await db
    .update(knowledgeBlocks)
    .set({ archived: true, changeType: CHANGE_TYPE.ARCHIVED, userLocked: true })
    .where(eq(knowledgeBlocks.id, newBlockId));

  await db
    .update(knowledgeBases)
    .set({ currentVersionId: newVersionId, updatedAt: new Date() })
    .where(eq(knowledgeBases.id, kb.id));

  return ok({
    kbId,
    blockKey,
    archived: true,
    versionBefore: version.versionNumber,
    versionAfter: versionNumber,
    note: '已归档。历史版本中仍可查看这条知识。',
  });
}
