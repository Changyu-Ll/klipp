import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { sourceCards, users } from '@/db/schema';
import { urlHash } from '@/lib/hash';
import { createCard } from '@/services/fetch-card';

/**
 * 卡片创建与去重
 * ---------------------------------------------------------------------------
 * 这组测试固化一个真实踩过的 bug：
 *
 * 去重查询原先带了 isNull(deletedAt)，于是软删除的卡片查不到 → 走新建分支
 * → 撞上唯一索引 (userId, urlHash)（该索引不带 deletedAt 条件）。
 * 表现是「删掉一张卡片后，同一个链接再也存不进来了」——
 * 而回收站功能一上线，这条路径就是必经的。
 *
 * 唯一索引刻意不带 deletedAt：否则同一个链接会在库里留下多行已删除记录。
 * 所以正确行为是「命中回收站里的卡片就恢复它」，而不是放宽索引。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

suite('卡片创建与去重', () => {
  let userId: string;
  const testUrl = 'https://example.com/dedupe-regression-test';

  beforeEach(async () => {
    const rows = await db.select({ id: users.id }).from(users).limit(1);
    userId = rows[0]?.id ?? '';
    expect(userId, '需要先跑 npm run db:seed').not.toBe('');
    await db
      .delete(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(testUrl))));
  });

  afterEach(async () => {
    if (!userId) return;
    await db
      .delete(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(testUrl))));
  });

  it('首次创建返回新卡片', async () => {
    const r = await createCard(userId, testUrl);
    expect(r.duplicated).toBe(false);
    expect(r.restoredFromTrash).toBe(false);
    expect(r.cardId).toBeTruthy();
  });

  it('重复提交命中去重，不新建行', async () => {
    const first = await createCard(userId, testUrl);
    const second = await createCard(userId, testUrl);

    expect(second.duplicated).toBe(true);
    expect(second.cardId).toBe(first.cardId);

    const rows = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(testUrl))));
    expect(rows.length).toBe(1);
  });

  it('追踪参数不同视为同一条', async () => {
    const first = await createCard(userId, testUrl);
    const second = await createCard(userId, `${testUrl}?utm_source=twitter&fbclid=abc`);
    expect(second.cardId).toBe(first.cardId);
    expect(second.duplicated).toBe(true);
  });

  it('★ 软删除后重新提交同一链接：从回收站恢复而非撞唯一索引 ★', async () => {
    const first = await createCard(userId, testUrl);

    // 模拟用户把它删进回收站
    await db
      .update(sourceCards)
      .set({ deletedAt: new Date() })
      .where(eq(sourceCards.id, first.cardId));

    // 原先这里会抛 duplicate key value violates unique constraint
    const again = await createCard(userId, testUrl);

    expect(again.cardId).toBe(first.cardId);
    expect(again.restoredFromTrash).toBe(true);
    // 恢复的卡片不算「重复提交」—— 它需要重跑链路
    expect(again.duplicated).toBe(false);

    const rows = await db
      .select({ deletedAt: sourceCards.deletedAt })
      .from(sourceCards)
      .where(eq(sourceCards.id, first.cardId));
    expect(rows[0]?.deletedAt, '恢复后 deletedAt 必须清空').toBeNull();
  });

  it('恢复后不会留下多行记录', async () => {
    const first = await createCard(userId, testUrl);
    await db.update(sourceCards).set({ deletedAt: new Date() }).where(eq(sourceCards.id, first.cardId));
    await createCard(userId, testUrl);

    const rows = await db
      .select({ id: sourceCards.id })
      .from(sourceCards)
      .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, urlHash(testUrl))));
    expect(rows.length).toBe(1);
  });

  it('非法 URL 抛 NormalizeError 而非写库', async () => {
    await expect(createCard(userId, 'file:///etc/passwd')).rejects.toThrow();
    await expect(createCard(userId, '')).rejects.toThrow();
  });
});
