/**
 * 正文抽取与段落切块
 * ---------------------------------------------------------------------------
 * ★ 本文件的 chunkText 是 eval/chunking.mjs 的 TypeScript 移植版，两者必须逐字节等价 ★
 *
 * 为什么：evidence_chunk_id 的语义是「正文第几段」。评测脚本与产品若用不同切块规则，
 * 同一篇文章在两边的段落编号就不同，评测出的准确率反映不了线上行为，
 * eval/ 整套体系也就白做了。
 *
 * 防漂移不靠自律，靠机制：tests/chunking-parity.test.ts 同时导入这两份实现，
 * 对多组 fixture 逐字节比对。改了一边忘了另一边，`npm test` 会红。
 *
 * 规则详情与 v1→v2 的变更理由见 eval/chunking.mjs 的文件头注释。
 *
 * 本阶段只做「抓取 + 抽取 + 切块」。SSRF 校验、重定向每跳重校、
 * 完整错误码映射在阶段 2 加入 —— 它们属于 API 层的职责。
 */

import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';

import { sha256 } from './hash';
import { sanitizeHtml } from './sanitize';

export { sha256 };

export const PARSER_VERSION = 'readability-0.5+chunk-v2';

/** ★ 与 eval/chunking.mjs 的 CHUNK_RULES 必须完全一致 ★ */
export const CHUNK_RULES = {
  /** 原始段落短于此值直接丢弃（导航、按钮文案之类） */
  MIN_PARAGRAPH_LENGTH: 40,
  /** 段数上限。80 × 700 = 56,000 字符的正文预算，64k 上下文模型下余量充足。 */
  MAX_CHUNKS: 80,
  /** 装箱目标长度 */
  TARGET_CHUNK_CHARS: 700,
  /** 单块硬上限。仅当单个句子本身就超过此值时才硬切。 */
  MAX_CHUNK_CHARS: 1000,
} as const;

/** ★ 与 eval/chunking.mjs 的 ABBREVIATIONS 必须完全一致 ★ */
const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'et al', 'al', 'etc', 'cf', 'vs', 'viz', 'resp', 'approx',
  'fig', 'figs', 'eq', 'eqs', 'ref', 'refs', 'sec', 'secs', 'ch', 'chap',
  'no', 'nos', 'vol', 'vols', 'pp', 'ed', 'eds', 'p',
  'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr', 'st',
  'inc', 'ltd', 'co', 'corp', 'dept', 'univ',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

const CJK_TERMINATORS = /[。！？；…]/;

/**
 * 把一段文本切成句子。中文句末标点即断；西文需同时满足
 * 「后跟空白」+「下一非空字符像新句开头」+「前一个词不是缩写」。
 */

export interface ExtractedChunk {
  /** 段落编号，从 1 开始，对应 Prompt 中的 [¶n] */
  index: number;
  text: string;
  charCount: number;
}

export interface ExtractedDocument {
  title: string;
  byline: string | null;
  excerpt: string | null;
  lang: string | null;
  textContent: string;
  /** Readability 抽出的正文 HTML，已清洗。用于 reader_html 快照。 */
  contentHtml: string;
  contentLength: number;
  contentHash: string;
  chunks: ExtractedChunk[];
}

export function splitIntoSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /([。！？；…]+|[.!?]+)(\s*)/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    const punct = m[1] ?? '';
    const trailing = m[2] ?? '';
    const end = m.index + punct.length + trailing.length;

    if (!CJK_TERMINATORS.test(punct)) {
      if (trailing.length === 0) continue;

      const next = text[end];
      if (next !== undefined && !/[A-Z"'“‘([]/.test(next)) continue;

      const lead = text.slice(Math.max(0, m.index - 16), m.index);
      const lastWord = (lead.match(/([A-Za-z.]+)$/)?.[1] ?? '')
        .toLowerCase()
        .replace(/^\.+|\.+$/g, '');
      if (ABBREVIATIONS.has(lastWord)) continue;
      if (/^[a-z]$/.test(lastWord)) continue;
    }

    const piece = text.slice(start, end).trim();
    if (piece.length > 0) out.push(piece);
    start = end;
  }

  const tail = text.slice(start).trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

function packSentences(sentences: string[], target: number, hardMax: number): string[] {
  const chunks: string[] = [];
  let buf = '';

  const flush = (): void => {
    if (buf.length > 0) {
      chunks.push(buf);
      buf = '';
    }
  };

  for (const sentence of sentences) {
    if (sentence.length > hardMax) {
      flush();
      for (let i = 0; i < sentence.length; i += hardMax) {
        chunks.push(sentence.slice(i, i + hardMax));
      }
      continue;
    }
    if (buf.length === 0) {
      buf = sentence;
      continue;
    }
    if (buf.length + 1 + sentence.length <= target) {
      buf = `${buf} ${sentence}`;
    } else {
      flush();
      buf = sentence;
    }
  }
  flush();

  // 末块过短时并回前一块，避免产生无意义的碎片段落编号
  if (chunks.length >= 2) {
    const last = chunks[chunks.length - 1] ?? '';
    const prev = chunks[chunks.length - 2] ?? '';
    if (last.length < CHUNK_RULES.MIN_PARAGRAPH_LENGTH && prev.length + 1 + last.length <= hardMax) {
      chunks.splice(chunks.length - 2, 2, `${prev} ${last}`);
    }
  }

  return chunks;
}

/**
 * 把 Readability 的 textContent 切成带稳定编号的段落。
 * ★ 与 eval/chunking.mjs 的 chunkText 必须产出相同的文本序列 ★
 */
export function chunkText(textContent: string): ExtractedChunk[] {
  const paragraphs = String(textContent || '')
    .split(/\n\s*\n/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > CHUNK_RULES.MIN_PARAGRAPH_LENGTH);

  const pieces: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= CHUNK_RULES.TARGET_CHUNK_CHARS) {
      pieces.push(paragraph);
      continue;
    }
    // 只在本段范围内装箱与并块，绝不跨段合并 —— 跨段会破坏原文的语义边界
    const packed = packSentences(
      splitIntoSentences(paragraph),
      CHUNK_RULES.TARGET_CHUNK_CHARS,
      CHUNK_RULES.MAX_CHUNK_CHARS,
    );
    for (const piece of packed) pieces.push(piece);
  }

  return pieces
    .slice(0, CHUNK_RULES.MAX_CHUNKS)
    .map((text, i) => ({ index: i + 1, text, charCount: text.length }));
}


export class ExtractError extends Error {
  constructor(
    message: string,
    readonly reason: 'readability_failed' | 'empty_document',
  ) {
    super(message);
    this.name = 'ExtractError';
  }
}

/**
 * 从 HTML 抽取正文。抽取失败抛 ExtractError，由调用方映射到失败码。
 * 注意 baseUrl 必须传 —— Readability 依赖它解析相对链接。
 */
export function extractFromHtml(html: string, baseUrl: string): ExtractedDocument {
  const dom = new JSDOM(html, { url: baseUrl });
  const doc = dom.window.document;
  const lang = doc.documentElement.getAttribute('lang');

  const article = new Readability(doc).parse();
  if (!article) {
    throw new ExtractError('Readability 无法识别页面主体内容', 'readability_failed');
  }

  const textContent = (article.textContent ?? '').trim();
  if (textContent.length === 0) {
    throw new ExtractError('抽取结果为空', 'empty_document');
  }

  return {
    title: (article.title ?? '').trim(),
    byline: article.byline?.trim() || null,
    excerpt: article.excerpt?.trim() || null,
    lang: lang?.trim() || null,
    textContent,
    contentHtml: sanitizeHtml(article.content ?? ''),
    contentLength: textContent.length,
    contentHash: sha256(textContent),
    chunks: chunkText(textContent),
  };
}

/**
 * 把纯文本（手工粘贴正文）包装成与抓取结果同形状的文档。
 * 走同一条切块规则，保证证据引用行为一致。
 */
export function extractFromPlainText(text: string, title: string): ExtractedDocument {
  const normalized = text.trim();
  const chunks = chunkText(normalized);
  return {
    title: title.trim(),
    byline: null,
    excerpt: null,
    lang: null,
    textContent: normalized,
    // 手工正文按段落包成 <p>，不接受用户传入 HTML —— 避免把注入面打开
    contentHtml: chunks.map((c) => `<p>${escapeHtml(c.text)}</p>`).join('\n'),
    contentLength: normalized.length,
    contentHash: sha256(normalized),
    chunks,
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 在切块结果里定位一段引文，返回其所在段落编号。
 *
 * 用途有两处：
 *   1. 种子脚本把预置知识块的 quote 绑定到真实抓取的段落上
 *   2. 阶段 4 校验模型返回的 evidence_quote 真的出现在正文里（抑制幻觉）
 *
 * 匹配策略是三级降级，逐级放宽：
 *   完整匹配 → 前 40 字符匹配（与 run-eval.mjs 的 quote_verified 同口径）→ 归一化后匹配
 * 三级都不中就返回 null，由调用方决定降级为 source_only 还是拒绝写入。
 */
export function locateQuote(
  chunks: ExtractedChunk[],
  quote: string,
): { chunkIndex: number; matchLevel: 'exact' | 'prefix' | 'normalized' } | null {
  const q = quote.trim();
  if (q.length === 0) return null;

  for (const c of chunks) {
    if (c.text.includes(q)) return { chunkIndex: c.index, matchLevel: 'exact' };
  }

  const prefix = q.slice(0, 40);
  if (prefix.length >= 12) {
    for (const c of chunks) {
      if (c.text.includes(prefix)) return { chunkIndex: c.index, matchLevel: 'prefix' };
    }
  }

  const norm = (s: string): string => s.replace(/[\s\p{P}]+/gu, '').toLowerCase();
  const nq = norm(q).slice(0, 30);
  if (nq.length >= 10) {
    for (const c of chunks) {
      if (norm(c.text).includes(nq)) return { chunkIndex: c.index, matchLevel: 'normalized' };
    }
  }

  return null;
}

export interface FetchResult {
  html: string;
  finalUrl: string;
  httpStatus: number;
  redirectChain: string[];
  durationMs: number;
}

export class FetchError extends Error {
  constructor(
    message: string,
    readonly reason: 'dns' | 'timeout' | 'http_4xx' | 'http_5xx' | 'network',
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'FetchError';
  }
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * 基础 HTTP 抓取。
 *
 * 本阶段用于种子脚本，redirect 交给 fetch 自行跟随。
 * 阶段 2 会改为手动逐跳跟随，以便对每一跳都做 SSRF 校验 ——
 * 前端校验不可信，只校验首跳也不够，重定向到内网是最常见的绕过方式。
 */
export async function fetchHtml(url: string, timeoutMs: number): Promise<FetchResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });

    if (res.status >= 400 && res.status < 500) {
      throw new FetchError(`HTTP ${res.status}`, 'http_4xx', res.status);
    }
    if (res.status >= 500) {
      throw new FetchError(`HTTP ${res.status}`, 'http_5xx', res.status);
    }

    const html = await res.text();
    return {
      html,
      finalUrl: res.url || url,
      httpStatus: res.status,
      // fetch 的 redirect:'follow' 不暴露中间跳；阶段 2 手动跟随后这里会有完整链
      redirectChain: res.url && res.url !== url ? [url, res.url] : [url],
      durationMs: Date.now() - started,
    };
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        throw new FetchError(`抓取超时（${timeoutMs}ms）`, 'timeout');
      }
      const msg = error.message;
      if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|dns/i.test(msg)) {
        throw new FetchError(`域名解析失败：${msg}`, 'dns');
      }
      throw new FetchError(`网络错误：${msg}`, 'network');
    }
    throw new FetchError('未知抓取错误', 'network');
  } finally {
    clearTimeout(timer);
  }
}
