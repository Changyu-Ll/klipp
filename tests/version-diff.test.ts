import { and, asc, eq, gt } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { knowledgeBases, knowledgeBlocks, knowledgeVersions } from '@/db/schema';
import { diffVersions, listVersions } from '@/services/version-diff';

/**
 * 知识库版本对比（S7）
 * ---------------------------------------------------------------------------
 * 为什么要有这组测试：
 *
 * diff 支持 6 种判定（added / removed / revised / enriched / archived / unchanged），
 * 但种子原来只写 v1，于是每个知识库都「没有上一版可对比」——
 * 除 added 之外的分支从来没有被任何页面或测试走到过。
 * 那等于绝大部分 diff 能力是没人验证过的代码。
 *
 * 现在种子给 kb-infra 造了真实的 v1→v2（ENRICH + ADD），
 * 这组测试把它锁住，并用临时构造的 v3 覆盖 revised / archived 两条路径。
 *
 * 尤其要固化两个「不报错但结果是错的」的点：
 *
 * 1. ENRICH 与 REVISE 必须分得开。
 *    ENRICH 的定义是「补充适用条件但不改变结论」，REVISE 是「结论本身变了」。
 *    如果两者混为一谈，用户就无法判断「我原来记住的那句话还成立吗」——
 *    而这正是版本历史存在的意义。
 *
 * 2. ENRICH 的对比文本必须来自 enrichNote，不能是正文。
 *    ENRICH 时正文一个字都没动，若 diff 去比正文，inline 恒为空，
 *    页面上就完全看不出这一版补充了什么。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

/** 种子给这个库造了真实的 v1→v2；kb-product 不行，裁定测试会清掉它的高版本 */
const KB_ID = 'kb-infra';
const ENRICHED_KEY = 'infra-decode-bandwidth';
const ADDED_KEY = 'infra-small-batch-kv';

/** 清掉测试自己造的 v3 及以上，避免污染开发库（种子只到 v2） */
async function dropTempVersions(): Promise<void> {
  const v2 = await db
    .select({ id: knowledgeVersions.id })
    .from(knowledgeVersions)
    .where(and(eq(knowledgeVersions.kbId, KB_ID), eq(knowledgeVersions.versionNumber, 2)))
    .limit(1);

  await db
    .delete(knowledgeVersions)
    .where(and(eq(knowledgeVersions.kbId, KB_ID), gt(knowledgeVersions.versionNumber, 2)));

  if (v2[0]) {
    await db
      .update(knowledgeBases)
      .set({ currentVersionId: v2[0].id })
      .where(eq(knowledgeBases.id, KB_ID));
  }
}

/**
 * 以 v2 为父，造一个 v3：把某个块的正文改掉（REVISE）、另一个块归档（ARCHIVE）。
 * 返回 v3 的版本号。
 */
async function makeV3(opts: {
  reviseKey: string;
  newBody: string;
  archiveKey: string;
}): Promise<number> {
  const v2 = await db
    .select()
    .from(knowledgeVersions)
    .where(and(eq(knowledgeVersions.kbId, KB_ID), eq(knowledgeVersions.versionNumber, 2)))
    .limit(1);
  if (!v2[0]) throw new Error('需要先跑 npm run db:seed');

  const v2Blocks = await db
    .select()
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.versionId, v2[0].id));

  const inserted = await db
    .insert(knowledgeVersions)
    .values({
      kbId: KB_ID,
      versionNumber: 3,
      parentVersionId: v2[0].id,
      overview: '',
      changeSummary: '测试临时版本',
      changeCounts: {},
    })
    .returning({ id: knowledgeVersions.id, versionNumber: knowledgeVersions.versionNumber });

  const v3 = inserted[0];
  if (!v3) throw new Error('v3 插入失败');

  // diff 靠同 blockKey 跨版本比字段，所以未变的块也必须整体搬过来，
  // 否则会被判成「整库删空又重建」
  for (const b of v2Blocks) {
    await db.insert(knowledgeBlocks).values({
      kbId: KB_ID,
      versionId: v3.id,
      blockKey: b.blockKey,
      section: b.section,
      title: b.title,
      body: b.blockKey === opts.reviseKey ? opts.newBody : b.body,
      enrichNote: b.enrichNote,
      changeType: b.changeType,
      userLocked: b.userLocked,
      archived: b.blockKey === opts.archiveKey ? true : b.archived,
      orderIndex: b.orderIndex,
    });
  }

  await db
    .update(knowledgeBases)
    .set({ currentVersionId: v3.id })
    .where(eq(knowledgeBases.id, KB_ID));

  return v3.versionNumber;
}

suite('知识库版本对比', () => {
  afterAll(async () => {
    await dropTempVersions();
  });

  it('种子造出了真实的 v1→v2，diff 屏不再无内容可比', async () => {
    const versions = await listVersions(KB_ID);
    expect(versions.length, '需要先跑 npm run db:seed').toBeGreaterThanOrEqual(2);

    const numbers = versions.map((v) => v.versionNumber);
    expect(numbers).toContain(1);
    expect(numbers).toContain(2);
  });

  it('v1 是首版：如实说明没有上一版，而不是显示空白', async () => {
    const diff = await diffVersions(KB_ID, 1);
    expect(diff).not.toBeNull();
    if (!diff) return;

    // 没有可对比的基准 —— 这是事实，页面据此走「首版」文案分支
    expect(diff.base).toBeNull();
    // 但内容不能是空的：首版要列出它建立时写入的全部知识
    expect(diff.changes.length).toBeGreaterThan(0);
    expect(diff.changes.every((c) => c.kind === 'added')).toBe(true);
  });

  it('v1→v2 同时产生 enriched 与 added 两类判定', async () => {
    const diff = await diffVersions(KB_ID, 2, 1);
    expect(diff).not.toBeNull();
    if (!diff) return;

    expect(diff.base?.versionNumber).toBe(1);

    const kinds = new Map(diff.changes.map((c) => [c.blockKey, c.kind]));
    expect(kinds.get(ENRICHED_KEY)).toBe('enriched');
    expect(kinds.get(ADDED_KEY)).toBe('added');
    expect(diff.counts.enriched).toBe(1);
    expect(diff.counts.added).toBe(1);
  });

  it('ENRICH 不改结论：正文逐字不变，变的只是补充说明', async () => {
    const diff = await diffVersions(KB_ID, 2, 1);
    const c = diff?.changes.find((x) => x.blockKey === ENRICHED_KEY);
    expect(c).toBeDefined();
    if (!c) return;

    // 这是 ENRICH 与 REVISE 的分界线：结论本身一个字都不能动
    expect(c.body).toBe(c.prevBody);
    expect(c.enrichNote).toBeTruthy();
    expect(c.enrichNote).not.toBe(c.prevEnrichNote);
  });

  it('ENRICH 的行内对比取自补充说明，否则页面看不出补充了什么', async () => {
    const diff = await diffVersions(KB_ID, 2, 1);
    const c = diff?.changes.find((x) => x.blockKey === ENRICHED_KEY);
    expect(c).toBeDefined();
    if (!c) return;

    // 正文没变，若 diff 去比正文，added 必然为空 —— 那就等于什么都没告诉用户
    expect(c.inline?.added ?? '').not.toBe('');
    expect(c.enrichNote ?? '').toContain(c.inline?.added ?? '@@nope@@');
  });

  it('v2 的每条知识都带得走出处，引用不会在版本间丢失', async () => {
    const diff = await diffVersions(KB_ID, 2, 1);
    expect(diff).not.toBeNull();
    if (!diff) return;

    for (const c of diff.changes) {
      expect(c.citations.length, `${c.blockKey} 在 v2 里丢了出处`).toBeGreaterThan(0);
    }

    // 补充说明自己也要有依据，且不能跟原结论引用同一段 ——
    // 否则「补充」就没有新的事实支撑
    const enriched = diff.changes.find((x) => x.blockKey === ENRICHED_KEY);
    const idx = (enriched?.citations ?? []).map((c) => c.chunkIndex).filter((n) => n !== null);
    expect(new Set(idx).size).toBe(idx.length);
    expect(idx.length).toBeGreaterThanOrEqual(2);
  });

  it('正文改写判为 revised，归档判为 archived', async () => {
    const v3 = await makeV3({
      reviseKey: ENRICHED_KEY,
      newBody: '解码阶段的瓶颈是显存带宽。提升吞吐要靠提高显存效率与批大小，堆算力收益有限。',
      archiveKey: ADDED_KEY,
    });

    const diff = await diffVersions(KB_ID, v3, 2);
    expect(diff).not.toBeNull();
    if (!diff) return;

    const kinds = new Map(diff.changes.map((c) => [c.blockKey, c.kind]));
    // 结论本身变了 → revised，不能再算 enriched
    expect(kinds.get(ENRICHED_KEY)).toBe('revised');
    expect(kinds.get(ADDED_KEY)).toBe('archived');

    const revised = diff.changes.find((x) => x.blockKey === ENRICHED_KEY);
    expect(revised?.prevBody).not.toBe(revised?.body);
    // 归档计入「移除」而不是静默消失
    expect(diff.counts.removed).toBeGreaterThanOrEqual(1);

    await dropTempVersions();
  });

  it('未变更的块被折叠进 unchanged，不混进变更列表', async () => {
    // v3 只改一个块、归档一个块，kb-infra v2 共 2 块 → 无未变更块。
    // 换成只改一个块、不归档，另一块就应落入 unchanged
    const v3 = await makeV3({
      reviseKey: ENRICHED_KEY,
      newBody: '解码阶段的瓶颈是显存带宽，提升吞吐主要靠显存效率。',
      archiveKey: '@@none@@',
    });

    const diff = await diffVersions(KB_ID, v3, 2);
    expect(diff).not.toBeNull();
    if (!diff) return;

    const changedKeys = diff.changes.map((c) => c.blockKey);
    expect(changedKeys).toContain(ENRICHED_KEY);
    expect(changedKeys).not.toContain(ADDED_KEY);
    expect(diff.counts.unchanged).toBeGreaterThanOrEqual(1);

    await dropTempVersions();
  });

  it('版本时间轴按版本号倒序，最新在前', async () => {
    const versions = await listVersions(KB_ID);
    const nums = versions.map((v) => v.versionNumber);
    const sorted = [...nums].sort((a, b) => b - a);
    expect(nums).toEqual(sorted);
  });

  it('请求不存在的版本号时返回 null，不抛异常也不回落到错误版本', async () => {
    const diff = await diffVersions(KB_ID, 9999);
    expect(diff).toBeNull();
  });

  it('恢复预览列出将被影响的条目，不让用户盲操作', async () => {
    const diff = await diffVersions(KB_ID, 2, 1);
    expect(diff).not.toBeNull();
    if (!diff) return;

    // 有对比基准时才谈得上「恢复到基准」
    expect(diff.restorePreview).not.toBeNull();
    expect(diff.restorePreview?.affectedTitles.length ?? 0).toBeGreaterThan(0);
  });

  it('未播种时不会误判：v1 之前没有版本可查', async () => {
    const rows = await db
      .select({ n: knowledgeVersions.versionNumber })
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.kbId, KB_ID))
      .orderBy(asc(knowledgeVersions.versionNumber))
      .limit(1);
    expect(rows[0]?.n).toBe(1);
  });
});
