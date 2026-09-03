import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { rateLimits } from '@/db/schema';
import { clientIp, consumeWriteQuota, peekWriteQuota, purgeOldRateLimits } from '@/lib/ratelimit';

/**
 * 限流集成测试
 * ---------------------------------------------------------------------------
 * 这组测试必须连真实数据库，因为被测的核心正是「计数落库而非落内存」——
 * 用 mock 掉数据库就把要验证的那件事验证掉了。
 *
 * 为什么这件事值得测：
 * Vercel Serverless 每次调用可能是新实例，内存计数在实例回收时归零，
 * 限流会静默失效（不报错、不告警，只是不再生效），而这直接关系到
 * 模型调用的成本上限。静默失效正是最该用测试兜住的那类问题。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

function headersWithIp(ip: string): Headers {
  return new Headers({ 'x-forwarded-for': ip });
}

suite('客户端 IP 提取', () => {
  it('x-forwarded-for 取第一个（真实客户端）', () => {
    // 形如 "client, proxy1, proxy2"，后面的都是代理
    expect(clientIp(new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1, 10.0.0.2' }))).toBe(
      '203.0.113.9',
    );
  });

  it('依次回退 x-real-ip 与 cf-connecting-ip', () => {
    expect(clientIp(new Headers({ 'x-real-ip': '198.51.100.7' }))).toBe('198.51.100.7');
    expect(clientIp(new Headers({ 'cf-connecting-ip': '198.51.100.8' }))).toBe('198.51.100.8');
  });

  it('取不到时归入 unknown，共用一个配额而非放开', () => {
    // 宁可严格也不放开 —— 取不到 IP 时若直接放行，等于给了一条免限流通道
    expect(clientIp(new Headers())).toBe('unknown');
  });
});

suite('写操作限流', () => {
  const testIp = '203.0.113.200';
  const origPerIp = process.env.RATE_LIMIT_PER_IP_PER_DAY;
  const origGlobal = process.env.RATE_LIMIT_GLOBAL_PER_DAY;

  beforeEach(async () => {
    await db.delete(rateLimits);
  });

  afterEach(async () => {
    await db.delete(rateLimits);
    process.env.RATE_LIMIT_PER_IP_PER_DAY = origPerIp;
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = origGlobal;
  });

  it('配额为 0 时整体不限流（本地开发默认）', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '0';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '0';
    for (let i = 0; i < 5; i++) {
      const v = await consumeWriteQuota(headersWithIp(testIp));
      expect(v.allowed).toBe(true);
    }
    // 不限流时不该写任何计数行
    const rows = await db.select().from(rateLimits);
    expect(rows.length).toBe(0);
  });

  it('每 IP 配额到顶后拒绝，且给出可读提示', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '3';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '0';

    for (let i = 1; i <= 3; i++) {
      const v = await consumeWriteQuota(headersWithIp(testIp));
      expect(v.allowed, `第 ${i} 次应允许`).toBe(true);
    }
    const denied = await consumeWriteQuota(headersWithIp(testIp));
    expect(denied.allowed).toBe(false);
    expect(denied.scope).toBe('ip');
    expect(denied.limit).toBe(3);
    // 提示里要告诉用户「已有内容仍可浏览」，而不是只说被拒了
    expect(denied.message).toContain('浏览');
  });

  it('不同 IP 的配额互不影响', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '2';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '0';

    await consumeWriteQuota(headersWithIp('203.0.113.1'));
    await consumeWriteQuota(headersWithIp('203.0.113.1'));
    const firstDenied = await consumeWriteQuota(headersWithIp('203.0.113.1'));
    expect(firstDenied.allowed).toBe(false);

    // 另一个 IP 应该还有额度
    const other = await consumeWriteQuota(headersWithIp('203.0.113.2'));
    expect(other.allowed).toBe(true);
  });

  it('全局配额独立生效，且提示与 IP 超限不同', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '0';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '2';

    await consumeWriteQuota(headersWithIp('203.0.113.11'));
    await consumeWriteQuota(headersWithIp('203.0.113.12'));
    // 换一个全新 IP 也应被全局闸拦住
    const denied = await consumeWriteQuota(headersWithIp('203.0.113.13'));
    expect(denied.allowed).toBe(false);
    expect(denied.scope).toBe('global');
    expect(denied.message).toContain('全站');
  });

  it('★ 计数真的落库，不是内存状态 ★', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '10';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '10';

    await consumeWriteQuota(headersWithIp(testIp));
    await consumeWriteQuota(headersWithIp(testIp));

    // 直接查表 —— 若实现改回内存 Map，这里会查到 0 行
    const rows = await db.select().from(rateLimits);
    expect(rows.length).toBeGreaterThanOrEqual(2);

    const ipRow = rows.find((r) => r.scope === 'ip');
    const globalRow = rows.find((r) => r.scope === 'global');
    expect(ipRow?.count).toBe(2);
    expect(globalRow?.count).toBe(2);
  });

  it('不存明文 IP —— key 是哈希', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '5';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '0';

    await consumeWriteQuota(headersWithIp(testIp));
    const rows = await db.select().from(rateLimits);
    const ipRow = rows.find((r) => r.scope === 'ip');
    expect(ipRow).toBeDefined();
    // IP 属于个人数据，spec §10 要求日志不记录鉴权信息
    expect(ipRow?.key).not.toContain(testIp);
    expect(ipRow?.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('peek 查询用量但不消耗配额', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '5';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '9';

    await consumeWriteQuota(headersWithIp(testIp));
    const before = await peekWriteQuota(headersWithIp(testIp));
    const after = await peekWriteQuota(headersWithIp(testIp));

    expect(before.perIp.used).toBe(1);
    expect(after.perIp.used).toBe(1);
    expect(after.perIp.limit).toBe(5);
    expect(after.global.limit).toBe(9);
  });

  it('惰性清理只删过期数据，不误删今天的', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_DAY = '5';
    process.env.RATE_LIMIT_GLOBAL_PER_DAY = '0';
    await consumeWriteQuota(headersWithIp(testIp));

    // 手工插一条 30 天前的记录
    await db.insert(rateLimits).values({
      scope: 'ip',
      key: 'a'.repeat(64),
      day: '2020-01-01',
      count: 99,
    });

    await purgeOldRateLimits();

    const rows = await db.select().from(rateLimits);
    expect(rows.some((r) => r.day === '2020-01-01')).toBe(false);
    // 今天的记录必须留着，否则限流会被清理动作重置
    expect(rows.length).toBe(1);
  });
});
