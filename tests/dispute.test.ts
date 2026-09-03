import { and, asc, eq, gt } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { disputes, knowledgeBases, knowledgeVersions } from '@/db/schema';
import { RESOLUTION } from '@/lib/constants';
import { getDispute, resolveDispute, undoResolution } from '@/services/resolve-dispute';

/**
 * 冲突裁定
 * ---------------------------------------------------------------------------
 * 这组测试固化三个真实踩过的 bug，它们都属于「不报错但结果是错的」那一类：
 *
 * 1. 版本号取 currentVersion+1 而非历史最大值+1
 *    → 撤销后再次裁定必然撞唯一索引 (kbId, versionNumber)
 * 2. 撤销时无条件给未读数 +1
 *    → 反复 defer 再撤销会把未读角标越堆越高，角标变成假数字
 * 3. 分歧区只查 status='open'
 *    → keep_old 之后新证据从界面上彻底消失，而接口却说它「保留可查」
 *
 * 另外验证核心产品主张：四个出口必须产生四种不同后果。
 * 如果它们的后果相同，三等宽的视觉设计就只是装饰。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

const DISPUTE_ID = 'dispute-rag';
const KB_ID = 'kb-product';

async function kbSnapshot() {
  const kb = await db
    .select({
      currentVersionId: knowledgeBases.currentVersionId,
      unreadCount: knowledgeBases.unreadCount,
    })
    .from(knowledgeBases)
    .where(eq(knowledgeBases.id, KB_ID))
    .limit(1);
  const v = await db
    .select({ versionNumber: knowledgeVersions.versionNumber })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.id, kb[0]!.currentVersionId!))
    .limit(1);
  return { version: v[0]!.versionNumber, unread: kb[0]!.unreadCount };
}

/**
 * 把知识库与分歧恢复到种子状态。
 *
 * ★ 必须同时重置三样东西 ★：分歧状态、currentVersionId、未读数。
 * 只重置分歧表是不够的 —— 前一个用例产生的版本仍是当前版本，未读数也
 * 已经被减过。第一版测试就是这样写的，结果 adopt_new 在单独跑时通过、
 * 在整个文件里跑时失败，排查了半天发现是测试自己污染了状态而产品没问题。
 *
 * 回到种子状态的判据是「currentVersionId 指向 versionNumber 最小的那个版本」——
 * 因为版本不可变，v1 永远是种子建的那个。
 */
async function resetToSeed(): Promise<void> {
  await db
    .update(disputes)
    .set({ status: 'open', resolution: null, resolvedAt: null })
    .where(eq(disputes.id, DISPUTE_ID));

  const first = await db
    .select({ id: knowledgeVersions.id })
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.kbId, KB_ID))
    .orderBy(asc(knowledgeVersions.versionNumber))
    .limit(1);
  if (!first[0]) return;

  // 种子里每个知识库有一条 open 的 CONFLICT，所以未读基线是 1
  await db
    .update(knowledgeBases)
    .set({ currentVersionId: first[0].id, unreadCount: 1 })
    .where(eq(knowledgeBases.id, KB_ID));

  /* ★ 必须删掉测试期间新建的版本，只把指针指回 v1 是不够的 ★
     每个裁定用例都会 createVersion 一次。原来只重置 currentVersionId，
     那些 v2、v3… 就成了孤儿版本留在库里 ——
     跑一轮测试后版本列表页显示「共 12 个版本」，其中 8 个是同一秒创建、
     内容雷同的测试垃圾。

     测试连的是开发库（tests/setup.ts 直接 config() 加载 .env），
     所以污染是可见的：开发时打开版本历史就会看到一堆假版本。
     测试必须自己收拾干净。 */
  await db
    .delete(knowledgeVersions)
    .where(and(eq(knowledgeVersions.kbId, KB_ID), gt(knowledgeVersions.versionNumber, 1)));
}

suite('冲突裁定', () => {
  let seeded = true;

  beforeEach(async () => {
    const d = await db.select().from(disputes).where(eq(disputes.id, DISPUTE_ID)).limit(1);
    seeded = d.length > 0;
    if (seeded) await resetToSeed();
  });

  afterEach(async () => {
    if (seeded) await resetToSeed();
  });

  it('三个主出口 + 恰好一个推荐项', async () => {
    const d = await getDispute(DISPUTE_ID);
    expect(d, '需要先跑 npm run db:seed').not.toBeNull();
    if (!d) return;

    expect(d.exits.length).toBe(3);
    // 暂不决定不在三列里 —— 它是弱化出口
    expect(d.exits.some((e) => e.key === RESOLUTION.DEFER)).toBe(false);
    expect(d.exits.filter((e) => e.recommended).length).toBe(1);
  });

  it('出口的版本号是实时算的，随知识库变化', async () => {
    const d = await getDispute(DISPUTE_ID);
    if (!d) return;
    const next = d.currentVersion + 1;
    for (const e of d.exits) {
      if (e.resultingVersion !== null) expect(e.resultingVersion).toBe(next);
    }
    // keep_old 不产生新版本
    const keepOld = d.exits.find((e) => e.key === RESOLUTION.KEEP_OLD);
    expect(keepOld?.resultingVersion).toBeNull();
  });

  it('★ defer 什么都不改，且保留未读提醒 ★', async () => {
    const before = await kbSnapshot();
    const r = await resolveDispute(DISPUTE_ID, RESOLUTION.DEFER);
    const after = await kbSnapshot();

    expect(r.versionAfter).toBe(r.versionBefore);
    expect(after.version).toBe(before.version);
    // 未读不减 —— 它确实还待裁定。减了就等于让分歧从视野里自动消失
    expect(after.unread).toBe(before.unread);
    expect(r.staysInDisputeArea).toBe(true);
  });

  it('★ keep_old 不产生新版本 ★', async () => {
    const before = await kbSnapshot();
    const r = await resolveDispute(DISPUTE_ID, RESOLUTION.KEEP_OLD);
    const after = await kbSnapshot();

    // 知识库内容确实没变，造一个空版本会污染版本历史
    expect(r.versionAfter).toBe(r.versionBefore);
    expect(after.version).toBe(before.version);
    expect(r.itemCountAfter).toBe(r.itemCountBefore);
    // 但已裁定，所以未读要减
    expect(after.unread).toBe(before.unread - 1);
    // 新证据保留在分歧区备查
    expect(r.staysInDisputeArea).toBe(true);
  });

  it('coexist 产生新版本并新增一条知识', async () => {
    const before = await kbSnapshot();
    const r = await resolveDispute(DISPUTE_ID, RESOLUTION.COEXIST);
    const after = await kbSnapshot();

    /* 断言「产生了更新的版本」而不是「恰好 +1」。
       版本号取的是该知识库历史最大值 + 1（见 resolveDispute 里的注释）：
       若之前有版本被撤销过，历史里仍留着那个号，新版本会跳过它。
       写成 before.version + 1 会让这条测试依赖执行顺序。 */
    expect(after.version).toBeGreaterThan(before.version);
    expect(r.versionAfter).toBe(after.version);
    expect(r.itemCountAfter).toBe(r.itemCountBefore + 1);
    expect(r.addedBlockTitle).toBeTruthy();
    // 两侧都保留，不归档任何一侧
    expect(r.archivedBlockTitle).toBeNull();
    expect(r.staysInDisputeArea).toBe(false);

    await undoResolution(DISPUTE_ID);
  });

  it('adopt_new 归档旧结论并写入新结论，条目数不变', async () => {
    const before = await kbSnapshot();
    const r = await resolveDispute(DISPUTE_ID, RESOLUTION.ADOPT_NEW);
    const after = await kbSnapshot();

    expect(after.version).toBeGreaterThan(before.version);
    expect(r.versionAfter).toBe(after.version);
    expect(r.archivedBlockTitle, '必须归档旧结论').toBeTruthy();
    expect(r.addedBlockTitle, '必须写入新结论').toBeTruthy();
    // 一进一出，净变化为 0
    expect(r.itemCountAfter).toBe(r.itemCountBefore);

    await undoResolution(DISPUTE_ID);
  });

  it('★ 四个出口产生四种互不相同的后果 ★', async () => {
    const signatures: string[] = [];

    for (const res of [
      RESOLUTION.DEFER,
      RESOLUTION.KEEP_OLD,
      RESOLUTION.COEXIST,
      RESOLUTION.ADOPT_NEW,
    ]) {
      await resetToSeed();
      const r = await resolveDispute(DISPUTE_ID, res);
      signatures.push(
        [
          r.versionAfter !== r.versionBefore,
          r.itemCountAfter - r.itemCountBefore,
          Boolean(r.archivedBlockTitle),
          Boolean(r.addedBlockTitle),
          r.staysInDisputeArea,
          r.unreadCountAfter,
        ].join('|'),
      );
      await undoResolution(DISPUTE_ID);
    }

    // 若四个出口后果相同，「不替用户做决定」就只是句口号
    expect(new Set(signatures).size).toBe(4);
  });

  it('★ 撤销后可以再次裁定（版本号取历史最大值 + 1）★', async () => {
    // 原先版本号取 currentVersion+1，撤销后 currentVersion 回退但历史里
    // 仍有那个版本号，再次裁定必然撞唯一索引 (kbId, versionNumber)
    await resolveDispute(DISPUTE_ID, RESOLUTION.COEXIST);
    await undoResolution(DISPUTE_ID);

    await expect(resolveDispute(DISPUTE_ID, RESOLUTION.ADOPT_NEW)).resolves.toBeDefined();
    await undoResolution(DISPUTE_ID);
  });

  it('★ 撤销 defer 不会虚增未读数 ★', async () => {
    const before = await kbSnapshot();

    // 反复 defer 再撤销。原先每次撤销都无条件 +1，
    // 三轮之后未读角标会从 1 变成 4 —— 一个纯粹编出来的数字
    for (let i = 0; i < 3; i++) {
      await resolveDispute(DISPUTE_ID, RESOLUTION.DEFER);
      await undoResolution(DISPUTE_ID);
    }

    const after = await kbSnapshot();
    expect(after.unread).toBe(before.unread);
  });

  it('撤销已裁定项会把未读数加回来', async () => {
    const before = await kbSnapshot();
    await resolveDispute(DISPUTE_ID, RESOLUTION.KEEP_OLD);
    const mid = await kbSnapshot();
    expect(mid.unread).toBe(before.unread - 1);

    await undoResolution(DISPUTE_ID);
    const after = await kbSnapshot();
    expect(after.unread).toBe(before.unread);
  });

  it('撤销会回退版本，但被撤销的版本仍留在历史中', async () => {
    const before = await kbSnapshot();
    const r = await resolveDispute(DISPUTE_ID, RESOLUTION.COEXIST);
    const undone = await undoResolution(DISPUTE_ID);
    const after = await kbSnapshot();

    // 撤销必须精确回到裁定前那一版
    expect(after.version).toBe(before.version);
    expect(undone.restored).toBe(true);

    // 版本不可变：被撤销的版本行必须还在，撤销动作本身才可追溯
    const rows = await db
      .select({ versionNumber: knowledgeVersions.versionNumber })
      .from(knowledgeVersions)
      .where(
        and(eq(knowledgeVersions.kbId, KB_ID), eq(knowledgeVersions.versionNumber, r.versionAfter)),
      );
    expect(rows.length).toBe(1);
  });

  it('已裁定后再次裁定被拒', async () => {
    await resolveDispute(DISPUTE_ID, RESOLUTION.COEXIST);
    await expect(resolveDispute(DISPUTE_ID, RESOLUTION.ADOPT_NEW)).rejects.toThrow();
    await undoResolution(DISPUTE_ID);
  });

  it('不存在的分歧抛错而非静默返回', async () => {
    await expect(resolveDispute('dispute-does-not-exist', RESOLUTION.COEXIST)).rejects.toThrow(
      '分歧不存在',
    );
    expect(await getDispute('dispute-does-not-exist')).toBeNull();
  });
});
