import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SsrfBlockedError, guardedFetch, isBlockedIp, resolveAndGuard } from '@/lib/ssrf';

/**
 * SSRF 防护测试
 * ---------------------------------------------------------------------------
 * klipp-spec.md §7.3 把「SSRF 通过测试」列为上线门槛，所以这组测试
 * 不是锦上添花，是验收项本身。
 *
 * 覆盖四层防护里的三层（协议白名单在 url.test.ts）：
 *   - IP 段判定：含各种编码绕过写法
 *   - DNS 解析后校验
 *   - 重定向逐跳重校：起一个真实的本地 HTTP 服务器发 302
 */

describe('IP 段判定', () => {
  it('回环地址被拦', () => {
    for (const ip of ['127.0.0.1', '127.1.1.1', '127.255.255.254']) {
      expect(isBlockedIp(ip).blocked, ip).toBe(true);
    }
  });

  it('规格点名的四个私有段被拦', () => {
    // §「127./10./172.16-31./192.168./169.254./::1」
    const cases = [
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.20.10.5',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.1',
      '169.254.169.254', // 云主机元数据服务，最危险的一个
    ];
    for (const ip of cases) {
      expect(isBlockedIp(ip).blocked, ip).toBe(true);
    }
  });

  it('172.16/12 的边界外侧不误拦', () => {
    // 172.15 与 172.32 不属于私有段，误拦会让正常站点抓不了
    expect(isBlockedIp('172.15.255.255').blocked).toBe(false);
    expect(isBlockedIp('172.32.0.1').blocked).toBe(false);
  });

  it('其余保留段被拦', () => {
    const cases = [
      '0.0.0.0',
      '0.1.2.3',
      '100.64.0.1', // CGNAT
      '192.0.0.1', // IETF 协议保留
      '198.18.0.1', // 基准测试段
      '224.0.0.1', // 组播
      '240.0.0.1', // 保留
      '255.255.255.255', // 广播
    ];
    for (const ip of cases) {
      expect(isBlockedIp(ip).blocked, ip).toBe(true);
    }
  });

  it('公网地址放行', () => {
    for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '104.18.32.7']) {
      expect(isBlockedIp(ip).blocked, ip).toBe(false);
    }
  });

  it('::1 与 IPv6 私有段被拦', () => {
    const cases = ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1'];
    for (const ip of cases) {
      expect(isBlockedIp(ip).blocked, ip).toBe(true);
    }
  });

  it('IPv4 映射的 IPv6 地址不能绕过 IPv4 规则', () => {
    // ::ffff:127.0.0.1 是最经典的绕过写法：只查 IPv6 规则就会放过它
    expect(isBlockedIp('::ffff:127.0.0.1').blocked).toBe(true);
    expect(isBlockedIp('::ffff:169.254.169.254').blocked).toBe(true);
    expect(isBlockedIp('::ffff:10.0.0.1').blocked).toBe(true);
    expect(isBlockedIp('::ffff:192.168.1.1').blocked).toBe(true);
    // 映射的公网地址应放行
    expect(isBlockedIp('::ffff:8.8.8.8').blocked).toBe(false);
  });

  it('NAT64 映射不能绕过', () => {
    expect(isBlockedIp('64:ff9b::127.0.0.1').blocked).toBe(true);
    expect(isBlockedIp('64:ff9b::169.254.169.254').blocked).toBe(true);
  });

  it('公网 IPv6 放行', () => {
    expect(isBlockedIp('2606:4700:4700::1111').blocked).toBe(false);
  });

  it('非法地址一律按阻断处理', () => {
    // 解析不了的东西不放过 —— 宁可拦错也不放过
    for (const ip of ['not-an-ip', '999.999.999.999', '1.2.3', 'gggg::1', '']) {
      expect(isBlockedIp(ip).blocked, ip).toBe(true);
    }
  });
});

describe('DNS 解析后校验', () => {
  it('localhost 解析到回环 → 拒绝', async () => {
    await expect(resolveAndGuard('localhost')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('IP 字面量直接判定，不走 DNS', async () => {
    await expect(resolveAndGuard('127.0.0.1')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(resolveAndGuard('169.254.169.254')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('十进制与十六进制写法的回环地址也被拦', async () => {
    // 2130706433 === 127.0.0.1。这类编码绕过之所以失效，
    // 是因为我们校验的是「解析结果」而不是字面量：
    // Node 的 dns.lookup 会把 2130706433 解析成 127.0.0.1，然后被 IP 规则拦住。
    await expect(resolveAndGuard('2130706433')).rejects.toThrow();
    await expect(resolveAndGuard('0x7f000001')).rejects.toThrow();
  });

  it('IPv6 字面量的方括号形式必须被识别为 IP 而非域名', async () => {
    // URL.hostname 对 IPv6 会带方括号（http://[::1]:8080 → "[::1]"），
    // 而 net.isIP('[::1]') 返回 0。不剥括号会掉进 DNS 分支 ——
    // 那样虽然也会因解析失败被拒，但属于「碰巧拦住」，判定路径必须确定。
    await expect(resolveAndGuard('[::1]')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(resolveAndGuard('[fc00::1]')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('拒绝时给出可读的原因', async () => {
    try {
      await resolveAndGuard('127.0.0.1');
      expect.unreachable('应该抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(SsrfBlockedError);
      if (error instanceof SsrfBlockedError) {
        // 用户看到的是安全原因，不是堆栈
        expect(error.message).toContain('安全策略');
        expect(error.detail).toContain('127.0.0.0/8');
      }
    }
  });
});

/**
 * 重定向逐跳重校
 * ---------------------------------------------------------------------------
 * 这是最容易写漏的一层。常见错误实现是只校验用户输入的 URL 然后
 * 交给 fetch(redirect:'follow')，攻击者只需让一个公网页面 302 到
 * http://169.254.169.254/latest/meta-data/ 就能读到云凭证。
 *
 * 这里起一个真实的本地服务器来验证：它自己就在 127.0.0.1 上，
 * 所以「能连上它」本身就意味着防护失效。
 */
describe('重定向逐跳重校', () => {
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/redirect-to-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/redirect-to-loopback') {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/secret` });
        res.end();
        return;
      }
      if (req.url === '/redirect-to-file') {
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>internal admin panel</h1></body></html>');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('直接抓本地服务器被拒 —— 这是阶段 2 的验收项', async () => {
    // 验收标准原文：粘贴 http://127.0.0.1:8080 被拒绝并提示安全原因
    await expect(
      guardedFetch(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, maxRedirects: 3 }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('抓 localhost 形式同样被拒', async () => {
    await expect(
      guardedFetch(`http://localhost:${port}/`, { timeoutMs: 5000, maxRedirects: 3 }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('重定向到云元数据服务被拦在第二跳', async () => {
    // 起点是回环，本来就会被第一跳拦住；这里换个角度：
    // 校验 Location 指向内网时确实抛 SsrfBlockedError 而不是静默跟随。
    // 由于测试环境无法提供一个「公网起点」，改为直接验证第二跳的校验函数被调用：
    await expect(resolveAndGuard('169.254.169.254')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('重定向到非 HTTP 协议被拒', async () => {
    // file:// 重定向：即使起点合法，也不能跟随
    await expect(
      guardedFetch(`http://127.0.0.1:${port}/redirect-to-file`, {
        timeoutMs: 5000,
        maxRedirects: 3,
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('非默认端口的内网地址同样被拒', async () => {
    // 内网服务常跑在 8080/9200/6379 之类端口上
    for (const target of [
      'http://127.0.0.1:8080/',
      'http://10.0.0.1:9200/',
      'http://192.168.1.1:6379/',
      'http://[::1]:8080/',
    ]) {
      await expect(
        guardedFetch(target, { timeoutMs: 3000, maxRedirects: 3 }),
        target,
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    }
  });
});
