/**
 * SSRF 防护与受控抓取
 * ===========================================================================
 * 这是本项目安全上最要紧的一个模块（klipp-spec.md §7.3 把它列为上线门槛）。
 *
 * 威胁模型：用户能让服务器向任意地址发起请求。若不设防，攻击者可以用它
 * 读取云主机的元数据服务（169.254.169.254 上有 IAM 凭证）、探测内网端口、
 * 或访问只对 localhost 开放的管理接口。
 *
 * 四层防护，缺一层都能被绕过：
 *
 *   1. 协议白名单（url.ts 已做）—— 挡 file:／gopher:／data:
 *   2. DNS 解析后校验 IP —— 挡 http://internal.corp 这类「域名指向内网」，
 *      也挡 http://2130706433（127.0.0.1 的十进制写法）之类的编码绕过，
 *      因为我们校验的是解析结果而不是字面量
 *   3. ★ 把校验通过的 IP 钉死给 socket ★ —— 挡 DNS rebinding：
 *      攻击者控制的 DNS 第一次返回公网 IP 通过校验，第二次（真正连接时）
 *      返回 127.0.0.1。只校验不钉 IP 的实现全都有这个漏洞。
 *      这也是本模块不用 global fetch 而用 node:http/https 的唯一原因 ——
 *      fetch/undici 不给我们替换 lookup 的口子。
 *   4. 重定向逐跳重校 —— 挡「公网页面 302 到 127.0.0.1」。
 *      所以 redirect 必须手动跟随，不能交给库。
 * ===========================================================================
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 响应体上限。超过即中断 —— 防止一个巨大文件把内存吃干。 */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/* ==========================================================================
   IP 段判定
   ========================================================================== */

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

/** CIDR 形式的禁用段。注释说明每一段为什么危险。 */
const BLOCKED_V4: Array<{ cidr: string; why: string }> = [
  { cidr: '0.0.0.0/8', why: '本机「本网络」保留段' },
  { cidr: '10.0.0.0/8', why: '私有网络' },
  { cidr: '100.64.0.0/10', why: '运营商级 NAT（CGNAT）' },
  { cidr: '127.0.0.0/8', why: '回环地址' },
  { cidr: '169.254.0.0/16', why: '链路本地 —— 云主机元数据服务在 169.254.169.254' },
  { cidr: '172.16.0.0/12', why: '私有网络' },
  { cidr: '192.0.0.0/24', why: 'IETF 协议保留' },
  { cidr: '192.0.2.0/24', why: '文档示例段' },
  { cidr: '192.88.99.0/24', why: '6to4 中继' },
  { cidr: '192.168.0.0/16', why: '私有网络' },
  { cidr: '198.18.0.0/15', why: '网络设备基准测试段' },
  { cidr: '198.51.100.0/24', why: '文档示例段' },
  { cidr: '203.0.113.0/24', why: '文档示例段' },
  { cidr: '224.0.0.0/4', why: '组播' },
  { cidr: '240.0.0.0/4', why: '保留段' },
];

const PARSED_V4 = BLOCKED_V4.map(({ cidr, why }) => {
  const [base = '', bitsStr = '32'] = cidr.split('/');
  const baseInt = ipv4ToInt(base) ?? 0;
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { network: (baseInt & mask) >>> 0, mask, why, cidr };
});

function checkV4(ip: string): { blocked: boolean; why?: string } {
  const n = ipv4ToInt(ip);
  if (n === null) return { blocked: true, why: '无法解析的 IPv4 地址' };
  if (n === 0xffffffff) return { blocked: true, why: '广播地址' };
  for (const seg of PARSED_V4) {
    if (((n & seg.mask) >>> 0) === seg.network) {
      return { blocked: true, why: `${seg.cidr}（${seg.why}）` };
    }
  }
  return { blocked: false };
}

/**
 * 把 IPv6 字面量展开成 8 个 16 位组。
 * 支持 :: 压缩与末尾的 IPv4 写法（::ffff:127.0.0.1）。
 * 解析不出来就返回 null，调用方一律按「阻断」处理 —— 解析不了的地址不放过。
 */
function expandV6(ip: string): number[] | null {
  const clean = (ip.split('%')[0] ?? ip).trim(); // 去掉 zone id
  if (clean === '') return null;

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  /** 把 "a:b:c" 或 "a:b:1.2.3.4" 形式的片段转成 16 位组数组 */
  const parseSegments = (raw: string): number[] | null => {
    if (raw === '') return [];
    const segs = raw.split(':');
    const out: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] ?? '';
      if (seg === '') return null;
      // 只有最后一段允许是 IPv4 点分形式
      if (seg.includes('.')) {
        if (i !== segs.length - 1) return null;
        const n = ipv4ToInt(seg);
        if (n === null) return null;
        out.push((n >>> 16) & 0xffff, n & 0xffff);
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseSegments(halves[0] ?? '');
    return groups !== null && groups.length === 8 ? groups : null;
  }

  const head = parseSegments(halves[0] ?? '');
  const tail = parseSegments(halves[1] ?? '');
  if (head === null || tail === null) return null;

  const fill = 8 - head.length - tail.length;
  if (fill < 0) return null;
  return [...head, ...Array.from({ length: fill }, () => 0), ...tail];
}

function checkV6(ip: string): { blocked: boolean; why?: string } {
  const g = expandV6(ip);
  if (!g) return { blocked: true, why: '无法解析的 IPv6 地址' };

  if (g.every((x) => x === 0)) return { blocked: true, why: ':: 未指定地址' };
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) {
    return { blocked: true, why: '::1（回环地址）' };
  }

  const first = g[0] ?? 0;
  // fc00::/7 唯一本地地址
  if ((first & 0xfe00) === 0xfc00) return { blocked: true, why: 'fc00::/7（唯一本地地址）' };
  // fe80::/10 链路本地
  if ((first & 0xffc0) === 0xfe80) return { blocked: true, why: 'fe80::/10（链路本地）' };
  // 2001:db8::/32 文档段
  if (first === 0x2001 && (g[1] ?? 0) === 0x0db8) {
    return { blocked: true, why: '2001:db8::/32（文档示例段）' };
  }
  // ff00::/8 组播
  if ((first & 0xff00) === 0xff00) return { blocked: true, why: 'ff00::/8（组播）' };

  const embeddedV4 = (): string =>
    `${((g[6] ?? 0) >>> 8) & 0xff}.${(g[6] ?? 0) & 0xff}.${((g[7] ?? 0) >>> 8) & 0xff}.${(g[7] ?? 0) & 0xff}`;

  // ::ffff:a.b.c.d 与 ::a.b.c.d —— IPv4 映射／兼容地址，必须按内嵌的 IPv4 再查一遍，
  // 否则 ::ffff:127.0.0.1 能绕过所有 IPv4 规则
  const isMapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const isCompat = g.slice(0, 6).every((x) => x === 0);
  if (isMapped || isCompat) {
    const v4 = embeddedV4();
    const r = checkV4(v4);
    if (r.blocked) return { blocked: true, why: `IPv4 映射地址 ${v4} → ${r.why}` };
  }

  // 64:ff9b::/96 NAT64
  if (first === 0x0064 && (g[1] ?? 0) === 0xff9b) {
    const v4 = embeddedV4();
    const r = checkV4(v4);
    if (r.blocked) return { blocked: true, why: `NAT64 映射 ${v4} → ${r.why}` };
  }

  return { blocked: false };
}

/** 判断一个 IP 字面量是否属于禁止抓取的范围。导出以便单测直接覆盖。 */
export function isBlockedIp(ip: string): { blocked: boolean; why?: string } {
  const kind = isIP(ip);
  if (kind === 4) return checkV4(ip);
  if (kind === 6) return checkV6(ip);
  return { blocked: true, why: '不是合法的 IP 地址' };
}

/* ==========================================================================
   主机校验
   ========================================================================== */

export class SsrfBlockedError extends Error {
  constructor(
    message: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export interface ResolvedHost {
  hostname: string;
  /** 校验通过的 IP，将被钉给 socket */
  ip: string;
  family: 4 | 6;
}

/**
 * 解析主机名并校验所有返回的地址。
 *
 * 「所有」很重要：一个域名可能同时有公网 A 记录与内网 AAAA 记录，
 * 只查第一条就会漏。任何一条落在禁用段就整体拒绝。
 */
export async function resolveAndGuard(hostname: string): Promise<ResolvedHost> {
  /* URL.hostname 对 IPv6 会带方括号（http://[::1]:8080 → "[::1]"），
     而 net.isIP('[::1]') 返回 0。不剥括号会让 IPv6 字面量掉进 DNS 分支，
     虽然当前也会因解析失败而被拒，但那是「碰巧拦住」而不是「按规则拦住」——
     判定路径必须是确定的。 */
  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;

  // 主机名本身就是 IP 字面量时不必走 DNS
  const literal = isIP(bare);
  if (literal !== 0) {
    const r = isBlockedIp(bare);
    if (r.blocked) {
      throw new SsrfBlockedError(
        '出于安全策略，不抓取内网与本地地址',
        `${bare} 属于 ${r.why}`,
      );
    }
    return { hostname, ip: bare, family: literal === 4 ? 4 : 6 };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(bare, { all: true, verbatim: true });
  } catch (error) {
    throw new DnsError(
      `域名解析失败：${bare}`,
      error instanceof Error ? error.message : String(error),
    );
  }

  if (addresses.length === 0) {
    throw new DnsError(`域名解析失败：${bare}`, '解析结果为空');
  }

  for (const addr of addresses) {
    const r = isBlockedIp(addr.address);
    if (r.blocked) {
      throw new SsrfBlockedError(
        '出于安全策略，不抓取内网与本地地址',
        `${bare} 解析到 ${addr.address}，属于 ${r.why}`,
      );
    }
  }

  const chosen = addresses[0]!;
  return {
    hostname: bare,
    ip: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

export class DnsError extends Error {
  constructor(
    message: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'DnsError';
  }
}

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`HTTP ${status}`);
    this.name = 'HttpStatusError';
  }
}

export class FetchTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`抓取超时（${timeoutMs}ms）`);
    this.name = 'FetchTimeoutError';
  }
}

export class ContentTypeError extends Error {
  constructor(readonly contentType: string) {
    super(`不支持的内容类型：${contentType}`);
    this.name = 'ContentTypeError';
  }
}

/* ==========================================================================
   受控抓取
   ========================================================================== */

export interface GuardedFetchResult {
  html: string;
  finalUrl: string;
  httpStatus: number;
  /** 完整重定向链，含起点与终点。每一跳都通过了 SSRF 校验。 */
  redirectChain: string[];
  /** 每一跳实际连接的 IP，安全审计用 */
  resolvedIps: string[];
  contentType: string;
  durationMs: number;
}

interface RawResponse {
  status: number;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

/** 单跳请求。IP 已钉死，不会因 DNS 变化而连到别处。 */
function requestOnce(
  target: URL,
  resolved: ResolvedHost,
  timeoutMs: number,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = target.protocol === 'https:';
    const doRequest = isHttps ? httpsRequest : httpRequest;

    const req = doRequest(
      {
        protocol: target.protocol,
        // ★ 关键：host 走已校验的 IP，Host 头保留原域名 ★
        // 这样 TLS SNI 与虚拟主机路由仍然正确，但 socket 只会连到我们批准的地址。
        host: resolved.ip,
        port: target.port !== '' ? Number(target.port) : isHttps ? 443 : 80,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        family: resolved.family,
        // TLS 证书要按原域名校验，否则钉 IP 会导致证书不匹配
        ...(isHttps ? { servername: resolved.hostname } : {}),
        headers: {
          Host: target.host,
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        // 由我们自己逐跳跟随，库不要插手
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_BODY_BYTES) {
            res.destroy();
            reject(new Error(`响应体超过 ${MAX_BODY_BYTES} 字节上限`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new FetchTimeoutError(timeoutMs));
    });
    req.on('error', (err) => reject(err));
    req.end();
  });
}

function decodeBody(body: Buffer, headers: IncomingMessage['headers']): string {
  const encoding = String(headers['content-encoding'] ?? '').toLowerCase();
  let buf = body;
  try {
    if (encoding.includes('br')) buf = brotliDecompressSync(body);
    else if (encoding.includes('gzip')) buf = gunzipSync(body);
    else if (encoding.includes('deflate')) buf = inflateSync(body);
  } catch {
    // 解压失败就按原样处理，交给 Readability 去判断能不能用
    buf = body;
  }

  // 优先用 Content-Type 里声明的 charset，退回 UTF-8。
  // 中文站点仍有用 GBK 的，Node 的 TextDecoder 支持 gbk。
  const ct = String(headers['content-type'] ?? '');
  const m = /charset=["']?([\w-]+)/i.exec(ct);
  const charset = (m?.[1] ?? 'utf-8').toLowerCase();
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/**
 * 受控抓取：手动逐跳跟随重定向，每一跳都重新做 DNS 解析与 IP 校验。
 *
 * 「每一跳都重校」是这段代码存在的理由。常见的错误实现是只校验用户输入的 URL
 * 然后交给 fetch(redirect:'follow')，攻击者只需让一个公网页面 302 到
 * http://169.254.169.254/latest/meta-data/ 就能读到云凭证。
 */
export async function guardedFetch(
  inputUrl: string,
  options: { timeoutMs: number; maxRedirects: number },
): Promise<GuardedFetchResult> {
  const started = Date.now();
  const redirectChain: string[] = [];
  const resolvedIps: string[] = [];

  let current = new URL(inputUrl);

  for (let hop = 0; hop <= options.maxRedirects; hop++) {
    redirectChain.push(current.toString());

    // ★ 每一跳都重新解析并校验 ★
    const resolved = await resolveAndGuard(current.hostname);
    resolvedIps.push(resolved.ip);

    const elapsed = Date.now() - started;
    const remaining = options.timeoutMs - elapsed;
    if (remaining <= 0) throw new FetchTimeoutError(options.timeoutMs);

    const res = await requestOnce(current, resolved, remaining);

    // 3xx：取 Location，解析成绝对地址，下一轮循环会重新校验它
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      if (typeof location !== 'string' || location === '') {
        throw new HttpStatusError(res.status, current.toString());
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new HttpStatusError(res.status, current.toString());
      }
      // 重定向目标的协议也要限制 —— 302 到 file:// 是真实存在的攻击手法
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new SsrfBlockedError(
          '出于安全策略，拒绝跟随非 HTTP 协议的重定向',
          `${current.toString()} 重定向到 ${next.protocol}`,
        );
      }
      current = next;
      continue;
    }

    if (res.status >= 400) {
      throw new HttpStatusError(res.status, current.toString());
    }

    const contentType = String(res.headers['content-type'] ?? '');
    // 只处理 HTML 与纯文本。PDF、图片、视频明确不在本次范围（§7.2）。
    if (contentType !== '' && !/text\/html|application\/xhtml|text\/plain|\/xml/i.test(contentType)) {
      throw new ContentTypeError(contentType.split(';')[0] ?? contentType);
    }

    return {
      html: decodeBody(res.body, res.headers),
      finalUrl: current.toString(),
      httpStatus: res.status,
      redirectChain,
      resolvedIps,
      contentType,
      durationMs: Date.now() - started,
    };
  }

  throw new Error(`重定向次数超过上限（${options.maxRedirects} 跳）`);
}
