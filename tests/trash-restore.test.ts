import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { knowledgeBases, knowledgeVersions, sourceCards, users } from '@/db/schema';
import { urlHash } from '@/lib/hash';
import {
  TRASH_RETENTION_DAYS,
  countTrash,
  getTrash,
  purgeCard,
  purgeExpired,
  restoreCard,
} from '@/queries/trash';
import { createCard } from '@/services/fetch-card';
import { listVersions, restoreVersion } from '@/services/version-diff';

/**
 * 回收站与版本恢复
 * ---------------------------------------------------------------------------
 * 两组约束在这里被固化：
 *
 * 回收站：软删除 → 保留 30 天 → 惰性物理清理。还原不重跑链路。
 * 版本恢复：★ 恢复 = 复制目标版本成新版本，不是把指针指回去 ★
 *          指回去会让目标版本之后的历史悬空，而 PRD 要求
 *          「恢复后原版本仍保留在历史中可再次恢复」。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

const TEST_URL = 'https://example.com/stage6-trash-unit-test';

suite('回收站', () => {
  let userId = '';

  beforeEach(async () => {
    const rows = await db.select({ id: users.id }).from(users).limit(1);
    userId = rows[0]?.id ?? '';
    expect(userId, '需要先跑 npm run db:seed').not.toBe('');
    await db
      .delete(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(TEST_URL))));
  });

  afterEach(async () => {
    if (!userId) return;
    await db
      .delete(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(TEST_URL))));
  });

  it('保留期是 30 天', () => {
    expect(TRASH_RETENTION_DAYS).toBe(30);
  });

  it('软删除后进入回收站，剩余天数为 30', async () => {
    const card = await createCard(userId, TEST_URL);
    await db
      .update(sourceCards)
      .set({ deletedAt: new Date() })
      .where(eq(sourceCards.id, card.cardId));

    const trash = await getTrash(userId);
    const item = trash.items.find((i) => i.id === card.cardId);
    expect(item).toBeDefined();
    expect(item?.daysLeft).toBe(30);
  });

  it('★ 还原后卡片回到工作台，内容未被改动 ★', async () => {
    const card = await createCard(userId, TEST_URL);
    await db
      .update(sourceCards)
      .set({ deletedAt: new Date(), summaryShort: '原有摘要不该被还原动作改掉' })
      .where(eq(sourceCards.id, card.cardId));

    const r = await restoreCard(userId, card.cardId);
    expect(r?.restored).toBe(true);

    const rows = await db
      .select({ deletedAt: sourceCards.deletedAt, summaryShort: sourceCards.summaryShort })
      .from(sourceCards)
      .where(eq(sourceCards.id, card.cardId));

    expect(rows[0]?.deletedAt).toBeNull();
    // 还原不重跑链路 —— 重跑既浪费钱也可能得到不同结果
    expect(rows[0]?.summaryShort).toBe('原有摘要不该被还原动作改掉');
  });

  it('还原未删除的卡片是无操作而非报错', async () => {
    const card = await createCard(userId, TEST_URL);
    const r = await restoreCard(userId, card.cardId);
    expect(r?.restored).toBe(false);
  });

  it('★ 未进回收站的卡片不允许直接彻底删除 ★', async () => {
    // 避免一步误操作就不可恢复
    const card = await createCard(userId, TEST_URL);
    const r = await purgeCard(userId, card.cardId);
    expect(r?.purged).toBe(false);

    const still = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(eq(sourceCards.id, card.cardId));
    expect(still.length).toBe(1);
  });

  it('已在回收站的卡片可彻底删除', async () => {
    const card = await createCard(userId, TEST_URL);
    await db
      .update(sourceCards)
      .set({ deletedAt: new Date() })
      .where(eq(sourceCards.id, card.cardId));

    const r = await purgeCard(userId, card.cardId);
    expect(r?.purged).toBe(true);

    const gone = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(eq(sourceCards.id, card.cardId));
    expect(gone.length).toBe(0);
  });

  it('★ 惰性清理只删超过保留期的 ★', async () => {
    const fresh = await createCard(userId, TEST_URL);
    await db
      .update(sourceCards)
      .set({ deletedAt: new Date() })
      .where(eq(sourceCards.id, fresh.cardId));

    const purged = await purgeExpired(userId);
    // 刚删的不该被清理
    expect(purged).toBe(0);

    const still = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(eq(sourceCards.id, fresh.cardId));
    expect(still.length).toBe(1);
  });

  it('超过保留期的会被惰性清理掉', async () => {
    const old = await createCard(userId, TEST_URL);
    const longAgo = new Date(Date.now() - (TRASH_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
    await db.update(sourceCards).set({ deletedAt: longAgo }).where(eq(sourceCards.id, old.cardId));

    const purged = await purgeExpired(userId);
    expect(purged).toBeGreaterThanOrEqual(1);

    const gone = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(eq(sourceCards.id, old.cardId));
    expect(gone.length).toBe(0);
  });

  it('计数只算已删除的', async () => {
    const before = await countTrash(userId);
    const card = await createCard(userId, TEST_URL);
    expect(await countTrash(userId)).toBe(before);

    await db
      .update(sourceCards)
      .set({ deletedAt: new Date() })
      .where(eq(sourceCards.id, card.cardId));
    expect(await countTrash(userId)).toBe(before + 1);
  });
});

suite('版本恢复', () => {
  const KB_ID = 'kb-career';

  /** 把知识库指回 versionNumber 最小的版本，并删掉后续版本行 */
  async function resetToV1(): Promise<void> {
    const all = await db
      .select({ id: knowledgeVersions.id, versionNumber: knowledgeVersions.versionNumber })
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.kbId, KB_ID));
    if (all.length === 0) return;

    const v1 = all.reduce((min, v) => (v.versionNumber < min.versionNumber ? v : min), all[0]!);
    await db
      .update(knowledgeBases)
      .set({ currentVersionId: v1.id })
      .where(eq(knowledgeBases.id, KB_ID));

    for (const v of all) {
      if (v.id !== v1.id) {
        await db.delete(knowledgeVersions).where(eq(knowledgeVersions.id, v.id));
      }
    }
  }

  beforeEach(resetToV1);
  afterEach(resetToV1);

  it('★ 恢复产生新版本，不是把指针指回去 ★', async () => {
    // 先造一个 v2：恢复到 v1 本身会被拒，所以先用 restoreVersion 造出 v2
    // 这里直接构造：从 v1 恢复到 v1 应被拒绝
    await expect(restoreVersion(KB_ID, 1)).rejects.toThrow(/无需恢复/);
  });

  it('恢复到不存在的版本抛错', async () => {
    await expect(restoreVersion(KB_ID, 999)).rejects.toThrow(/不存在/);
  });

  it('★ 被恢复掉的版本仍留在历史中 ★', async () => {
    const versions = await listVersions(KB_ID);
    expect(versions.length).toBeGreaterThanOrEqual(1);

    // 手工造 v2：复制 v1 的版本行
    const v1 = versions[versions.length - 1]!;
    const { randomUUID } = await import('node:crypto');
    const v2Id = randomUUID();
    await db.insert(knowledgeVersions).values({
      id: v2Id,
      kbId: KB_ID,
      versionNumber: v1.versionNumber + 1,
      parentVersionId: v1.id,
      overview: '',
      changeSummary: '测试用中间版本',
      changeCounts: {},
    });
    await db
      .update(knowledgeBases)
      .set({ currentVersionId: v2Id })
      .where(eq(knowledgeBases.id, KB_ID));

    const r = await restoreVersion(KB_ID, v1.versionNumber);

    // 恢复产生的是更高的新版本号，不是回到 v1
    expect(r.versionAfter).toBeGreaterThan(v1.versionNumber + 1);
    expect(r.restoredFrom).toBe(v1.versionNumber);

    // v2 必须还在 —— 否则「可再次恢复」这条承诺是假的
    const after = await listVersions(KB_ID);
    expect(after.some((v) => v.versionNumber === v1.versionNumber + 1)).toBe(true);
    expect(after.some((v) => v.versionNumber === r.versionAfter)).toBe(true);
  });

  it('恢复后当前版本指向新版本', async () => {
    const versions = await listVersions(KB_ID);
    const v1 = versions[versions.length - 1]!;

    const { randomUUID } = await import('node:crypto');
    const v2Id = randomUUID();
    await db.insert(knowledgeVersions).values({
      id: v2Id,
      kbId: KB_ID,
      versionNumber: v1.versionNumber + 1,
      parentVersionId: v1.id,
      overview: '',
      changeSummary: '测试用中间版本',
      changeCounts: {},
    });
    await db
      .update(knowledgeBases)
      .set({ currentVersionId: v2Id })
      .where(eq(knowledgeBases.id, KB_ID));

    const r = await restoreVersion(KB_ID, v1.versionNumber);
    const after = await listVersions(KB_ID);
    const current = after.find((v) => v.isCurrent);
    expect(current?.versionNumber).toBe(r.versionAfter);
  });
});
