import { describe, expect, it } from 'vitest';

import { urlHash } from '@/lib/hash';
import { normalizeUrl } from '@/lib/url';

describe('URL 规范化', () => {
  it('空输入被拒', () => {
    for (const input of ['', '   ', '\n']) {
      const r = normalizeUrl(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('EMPTY');
    }
  });

  it('缺协议时补 https', () => {
    const r = normalizeUrl('anthropic.com/engineering/building-effective-agents');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toBe('https://anthropic.com/engineering/building-effective-agents');
      expect(r.site).toBe('anthropic.com');
    }
  });

  it('site 去掉 www. 前缀', () => {
    const r = normalizeUrl('https://www.anthropic.com/engineering');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.site).toBe('anthropic.com');
  });

  it('清理规格要求的追踪参数，保留业务参数', () => {
    const r = normalizeUrl(
      'https://example.com/post?id=42&utm_source=twitter&utm_medium=social&utm_campaign=x&utm_term=t&utm_content=c&fbclid=abc&gclid=def&spm=ghi&page=2',
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toContain('id=42');
      expect(r.url).toContain('page=2');
      for (const bad of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'spm']) {
        expect(r.url).not.toContain(bad);
      }
    }
  });

  it('参数全是追踪参数时不留孤立的问号', () => {
    const r = normalizeUrl('https://example.com/post?utm_source=x&fbclid=y');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.url).toBe('https://example.com/post');
  });

  it('非 http/https 协议一律拒绝', () => {
    // file: 与 gopher: 是 SSRF 的经典入口，javascript: 与 data: 是 XSS 入口
    for (const input of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'gopher://127.0.0.1:11211/_stats',
      'ftp://example.com/x',
    ]) {
      const r = normalizeUrl(input);
      expect(r.ok, `${input} 应被拒绝`).toBe(false);
      if (!r.ok) expect(r.code).toBe('UNSUPPORTED_SCHEME');
    }
  });

  it('剥掉 URL 里的用户名密码', () => {
    // http://evil.com@127.0.0.1/ 这种写法是用来混淆真实主机的
    const r = normalizeUrl('https://user:pass@example.com/path');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).not.toContain('user');
      expect(r.url).not.toContain('pass');
      expect(r.site).toBe('example.com');
    }
  });

  it('主机名小写化，路径保持原样', () => {
    const r = normalizeUrl('https://EXAMPLE.com/Path/CaseSensitive');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toContain('example.com');
      expect(r.url).toContain('/Path/CaseSensitive');
    }
  });

  it('去掉包裹的尖括号与引号', () => {
    const r = normalizeUrl('<https://example.com/a>');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.url).toBe('https://example.com/a');
  });

  it('去重口径：尾斜杠差异视为同一条', () => {
    const a = normalizeUrl('https://example.com/post/');
    const b = normalizeUrl('https://example.com/post');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.url).toBe(b.url);
      expect(urlHash(a.url)).toBe(urlHash(b.url));
    }
  });

  it('去重口径：根路径尾斜杠差异视为同一条', () => {
    const a = normalizeUrl('https://example.com/');
    const b = normalizeUrl('example.com');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.url).toBe(b.url);
  });

  it('去重口径：不同追踪参数的同一篇文章归一为同一条', () => {
    // 这条直接决定 DUPLICATE 判定是否有意义 ——
    // 同一篇文章从不同渠道分享过来必须被识别为同一条
    const a = normalizeUrl('https://example.com/post?utm_source=twitter');
    const b = normalizeUrl('https://example.com/post?utm_source=wechat&fbclid=zzz');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(urlHash(a.url)).toBe(urlHash(b.url));
  });

  it('保留 hash —— SPA 路由可能靠它', () => {
    const r = normalizeUrl('https://example.com/docs#section-3');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.url).toContain('#section-3');
  });

  it('畸形输入被拒而不抛异常', () => {
    for (const input of ['https://', 'http://', '://x']) {
      const r = normalizeUrl(input);
      expect(r.ok, `${input} 应被拒绝`).toBe(false);
    }
  });

  it('raw 字段保留原始输入以便审计', () => {
    const r = normalizeUrl('  example.com/a  ');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.raw).toBe('example.com/a');
  });
});
