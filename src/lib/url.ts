/**
 * URL 规范化
 * ---------------------------------------------------------------------------
 * 对应 klipp-store.js 的 mockApi.normalizeUrl。
 *
 * ★ 本文件必须保持零依赖 ★
 * 它同时被服务端与客户端组件（InputBar）引用。一旦 import 了 node:crypto
 * 之类的 Node 内置模块，webpack 会把它拖进浏览器 bundle 并直接构建失败。
 * 摘要相关的函数在 hash.ts（服务端专用）。
 *
 * ★ 前端也会调这套逻辑做即时反馈，但后端必须再校验一次 ★
 * 前端校验不可信 —— 请求可以绕过界面直接打 API。
 * 真正的安全边界在 ssrf.ts，本模块只做「形态规范化」，不承担安全职责。
 */

/**
 * 追踪参数黑名单。
 * 清理它们的目的是让「同一篇文章从不同渠道分享过来」能被识别为同一条，
 * 否则去重形同虚设 —— 而去重直接决定 DUPLICATE 判定是否有意义。
 */
const TRACKING_PARAMS = [
  // 规格明确要求的四类
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'spm',
  // 同族参数，一并清掉；漏掉只会导致重复卡片，清多了才会丢失定位信息，
  // 所以这里只列公认的纯追踪参数，不动 id/p/v 一类可能承载路由的键
  'utm_id',
  'utm_name',
  'utm_reader',
  'utm_brand',
  'utm_social',
  'utm_social-type',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'twclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'vero_id',
  'vero_conv',
  'yclid',
  'scm',
  'share_source',
  'share_medium',
  'share_plat',
  'from_source',
  'ref_src',
  'ref_url',
];

export interface NormalizeOk {
  ok: true;
  /** 规范化后的 URL，用于存储与去重 */
  url: string;
  /** 去掉 www. 前缀的主机名 */
  site: string;
  /** 原始输入，原样保留以便审计 */
  raw: string;
}

export interface NormalizeFail {
  ok: false;
  reason: string;
  /** 供 API 返回结构化错误码 */
  code: 'EMPTY' | 'MALFORMED' | 'UNSUPPORTED_SCHEME';
}

export type NormalizeResult = NormalizeOk | NormalizeFail;

/**
 * 规范化用户输入的链接。
 *
 * 做四件事：补协议、限制协议、清理追踪参数、去掉尾斜杠与空 hash。
 * 刻意不做的事：不小写化路径（部分站点路径大小写敏感）、不排序查询参数
 * （某些站点的参数顺序有意义）、不去掉 hash（SPA 路由可能靠它）。
 */
export function normalizeUrl(input: string): NormalizeResult {
  let s = String(input ?? '').trim();
  if (s === '') {
    return { ok: false, reason: '请输入链接', code: 'EMPTY' };
  }

  // 用户粘贴时常带上包裹的尖括号或引号
  s = s.replace(/^[<"'\s]+|[>"'\s]+$/g, '');

  // 没有协议就补 https。注意要排除 "javascript:" 一类已带协议的情况，
  // 所以用「是否含 ://」而不是「是否以 http 开头」来判断。
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    s = `https://${s}`;
  }

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: '不是合法的链接格式', code: 'MALFORMED' };
  }

  // 只允许 http/https。file:、javascript:、data:、gopher: 一律拒绝 ——
  // 其中 file: 与 gopher: 是 SSRF 的经典入口。
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return {
      ok: false,
      reason: `不支持 ${u.protocol} 协议，只能抓取 http 与 https 链接`,
      code: 'UNSUPPORTED_SCHEME',
    };
  }

  if (u.hostname === '') {
    return { ok: false, reason: '链接缺少域名', code: 'MALFORMED' };
  }

  // URL 里带用户名密码通常是构造出来混淆真实主机的，直接剥掉
  u.username = '';
  u.password = '';

  for (const key of TRACKING_PARAMS) {
    u.searchParams.delete(key);
  }
  // 清完可能剩一个孤零零的 "?"
  if ([...u.searchParams.keys()].length === 0) {
    u.search = '';
  }

  if (u.hash === '#') u.hash = '';

  // 主机名统一小写（DNS 不区分大小写），路径保持原样
  u.hostname = u.hostname.toLowerCase();

  let normalized = u.toString();
  // 去掉「根路径的尾斜杠」以外的尾斜杠差异统一：
  // https://a.com/ 与 https://a.com 应视为同一条
  if (u.pathname === '/' && u.search === '' && u.hash === '') {
    normalized = normalized.replace(/\/$/, '');
  } else if (u.pathname.length > 1 && u.pathname.endsWith('/') && u.search === '' && u.hash === '') {
    normalized = normalized.replace(/\/$/, '');
  }

  return {
    ok: true,
    url: normalized,
    site: u.hostname.replace(/^www\./, ''),
    raw: String(input ?? '').trim(),
  };
}
