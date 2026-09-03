import { afterEach, describe, expect, it } from 'vitest';

import { redact, redactError } from '@/lib/redact';

/**
 * 脱敏测试
 * ---------------------------------------------------------------------------
 * 这组测试守的是一条不能出错的底线：API 密钥绝不能出现在
 * HTTP 响应体或日志里。
 *
 * 泄漏一次的代价是不可逆的（key 已经在别人手里了），
 * 所以这里的用例刻意覆盖到「宁可误伤也不放过」的程度。
 */

const ORIGINAL = process.env.AI_API_KEY;

describe('密钥脱敏', () => {
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = ORIGINAL;
  });

  it('sk- 开头的密钥被打码', () => {
    const out = redact('调用失败：invalid api key sk-abc123def456ghi789jkl012mno');
    expect(out).not.toContain('abc123def456ghi789jkl012mno');
    expect(out).toContain('REDACTED');
    // 保留前缀便于排查是哪一个 key
    expect(out).toContain('sk-abc');
  });

  it('Anthropic 形式的密钥被打码', () => {
    const out = redact('key=sk-ant-api03-XyZ1234567890abcdefghij');
    expect(out).not.toContain('XyZ1234567890abcdefghij');
  });

  it('Bearer 令牌被打码', () => {
    const out = redact('headers: { Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 }');
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
  });

  it('JSON 里的 authorization 字段被打码', () => {
    const out = redact('{"authorization":"Bearer sk-realkeyvalue1234567890"}');
    expect(out).not.toContain('sk-realkeyvalue1234567890');
  });

  it('api_key 形式的字段被打码', () => {
    for (const s of [
      'api_key=abcdefghijklmnopqrstuvwx',
      'apiKey: "abcdefghijklmnopqrstuvwx"',
      'api-key = abcdefghijklmnopqrstuvwx',
    ]) {
      expect(redact(s), s).not.toContain('abcdefghijklmnopqrstuvwx');
    }
  });

  it('★ 兜底：环境变量里的真实 key 一律被替换，与格式无关 ★', () => {
    // 模式匹配不可能覆盖所有厂商的格式。这一层保证「我们自己的 key
    // 不会以任何形式出现在输出里」——哪怕它长得完全不像密钥。
    process.env.AI_API_KEY = 'totally-custom-format-XYZ-9876';
    const out = redact('上游返回：{"echo":"totally-custom-format-XYZ-9876"}');
    expect(out).not.toContain('totally-custom-format-XYZ-9876');
    expect(out).toContain('<AI_API_KEY:REDACTED>');
  });

  it('过短的环境变量值不参与兜底替换（避免误伤正常文本）', () => {
    process.env.AI_API_KEY = 'abc';
    const out = redact('abc 是一段普通文本，abcdef 也是');
    expect(out).toContain('abc 是一段普通文本');
  });

  it('数据库连接串里的密码被打码', () => {
    const out = redact(
      'connect ECONNREFUSED postgresql://klipp:SuperSecret123@db.neon.tech:5432/klipp',
    );
    expect(out).not.toContain('SuperSecret123');
    // 用户名与主机保留 —— 排查问题需要它们
    expect(out).toContain('klipp:');
    expect(out).toContain('@db.neon.tech');
  });

  it('普通文本不受影响', () => {
    const normal = '抓取失败：域名解析失败 ENOTFOUND example.com';
    expect(redact(normal)).toBe(normal);
  });

  it('空字符串直接返回', () => {
    expect(redact('')).toBe('');
  });

  it('redactError 处理任意异常类型', () => {
    process.env.AI_API_KEY = 'sk-shouldnotappear1234567890';
    expect(redactError(new Error('failed with sk-shouldnotappear1234567890'))).not.toContain(
      'shouldnotappear',
    );
    expect(redactError('sk-shouldnotappear1234567890')).not.toContain('shouldnotappear');
    expect(redactError({ weird: true })).toBe('[object Object]');
  });
});
