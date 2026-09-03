/**
 * 正文段落切块 · 单一来源（chunk-v2）
 * ===========================================================================
 * ★ 本文件是切块规则的唯一定义，被两处使用 ★
 *   1. eval/run-eval.mjs  —— 评测跑批
 *   2. src/lib/extract.ts —— 产品运行时（TypeScript 移植版）
 *
 * 为什么必须一致：
 * evidence_chunk_id 的语义是「正文第几段」。两边规则不同 → 同一篇文章段落编号不同
 * → 评测出的准确率反映不了线上行为，eval/ 整套体系失效。
 *
 * ★ 防漂移保障 ★
 * 主项目有一个单测同时导入本文件与 TS 版，对多组 fixture 逐字节比对输出。
 * 改本文件后若忘记同步 TS 版，`npm test` 会失败。见 tests/chunking-parity.test.ts。
 *
 * ---------------------------------------------------------------------------
 * v1 → v2 变更（2026-08，实测驱动）
 *
 * v1 的规则是「按空行切段 → 每段硬截断到 900 字符」，实测正文保留率：
 *     kipp.ly            32801 字 →  2 段 /  1800 字 →  5.5%
 *     hamel.dev          23899 字 → 40 段 / 15443 字 → 64.6%
 *     arxiv 2306.05685    1867 字 →  2 段 /  1134 字 → 60.7%
 *
 * 两个根因：
 *   (a) Readability 的 textContent 对很多页面不产生空行，整篇挤成 1-2 段
 *   (b) 超长段被 slice(0, 900) 直接截断，剩余内容彻底丢弃
 *
 * 具体损坏：arxiv 2306.05685 的「achieving over 80% agreement」——
 * dispute-judge 整个分歧的核心论断——落在第 900 字符之后，被切没了。
 *
 * v2 的改法：超长段不截断，改为按句子边界二次切分并贪心装箱。
 * 总量仍然有界（MAX_CHUNKS × 硬上限），Prompt 体积可控。
 * ===========================================================================
 */

export const CHUNK_VERSION = 'chunk-v2';

export const CHUNK_RULES = {
  /** 原始段落短于此值直接丢弃（导航、按钮文案之类） */
  MIN_PARAGRAPH_LENGTH: 40,

  /**
   * 段数上限。
   * 与 TARGET_CHUNK_CHARS 相乘决定 Prompt 的正文预算：80 × 700 = 56,000 字符。
   * 中英混排下大致 20-28k token，在 64k 上下文模型里留足余量给知识库条目与指令。
   */
  MAX_CHUNKS: 80,

  /** 装箱目标长度。多个句子贪心装到接近这个长度就封箱。 */
  TARGET_CHUNK_CHARS: 700,

  /**
   * 单块硬上限。仅当单个句子本身就超过此值时才会硬切
   * （极少见：无标点的长表格文本、代码块）。
   */
  MAX_CHUNK_CHARS: 1000,
};

/**
 * 西文缩写白名单：这些词后面的句点不是句子结束。
 * 不求穷尽 —— 漏掉只会多切一刀（内容不丢），而 v1 的问题是内容真的丢了。
 */
const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'et al', 'al', 'etc', 'cf', 'vs', 'viz', 'resp', 'approx',
  'fig', 'figs', 'eq', 'eqs', 'ref', 'refs', 'sec', 'secs', 'ch', 'chap',
  'no', 'nos', 'vol', 'vols', 'pp', 'ed', 'eds', 'p',
  'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr', 'st',
  'inc', 'ltd', 'co', 'corp', 'dept', 'univ',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

/** CJK 句末标点：出现即断句，无歧义。 */
const CJK_TERMINATORS = /[。！？；…]/;

/**
 * 把一段文本切成句子。
 *
 * 中文：句末标点出现即断。
 * 西文：句点/问号/叹号后必须跟空白，且下一个非空字符是大写字母、引号或括号；
 *       同时前一个词不能是缩写或单字母首字母（如 "J. Doe"）。
 *       这三个条件一起把小数点、域名、缩写排除掉。
 */
export function splitIntoSentences(text) {
  const out = [];
  let start = 0;
  const re = /([。！？；…]+|[.!?]+)(\s*)/g;
  let m;

  while ((m = re.exec(text)) !== null) {
    const punct = m[1];
    const trailing = m[2] || '';
    const end = m.index + punct.length + trailing.length;

    if (!CJK_TERMINATORS.test(punct)) {
      // 西文：没有空白分隔 → 可能是小数点（3.14）或域名（example.com）
      if (trailing.length === 0) continue;

      const next = text[end];
      // 不是句尾，且下一个字符不像新句开头 → 不断
      if (next !== undefined && !/[A-Z"'“‘([]/.test(next)) continue;

      const lead = text.slice(Math.max(0, m.index - 16), m.index);
      const lastWord = (lead.match(/([A-Za-z.]+)$/) || ['', ''])[1]
        .toLowerCase()
        .replace(/^\.+|\.+$/g, '');
      if (ABBREVIATIONS.has(lastWord)) continue;
      // 单个字母（人名首字母缩写）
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

/**
 * 把句子贪心装箱成接近 target 长度的块。
 * 单句超过 hardMax 时才硬切 —— 这是唯一会在句子内部断开的情况。
 */
function packSentences(sentences, target, hardMax) {
  const chunks = [];
  let buf = '';

  const flush = () => {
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
    const last = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];
    if (last.length < CHUNK_RULES.MIN_PARAGRAPH_LENGTH && prev.length + 1 + last.length <= hardMax) {
      chunks.splice(chunks.length - 2, 2, `${prev} ${last}`);
    }
  }

  return chunks;
}

/**
 * 主入口：把 Readability 的 textContent 切成带稳定编号的段落。
 * 返回 [{ id: '1', text }, ...] —— id 是字符串，与 Prompt 里的 [¶n] 及
 * 输出 Schema 的 evidence_chunk_id（字符串类型）一致。
 */
export function chunkText(textContent) {
  const paragraphs = String(textContent || '')
    .split(/\n\s*\n/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > CHUNK_RULES.MIN_PARAGRAPH_LENGTH);

  const pieces = [];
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
    .map((text, i) => ({ id: String(i + 1), text }));
}
