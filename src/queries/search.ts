/**
 * 全文检索
 * ===========================================================================
 * ★ 中文检索的真实约束（必须先说清楚）★
 *
 * Postgres 内置分词器不认识中文。`to_tsvector('simple', '长上下文注入')`
 * 会把整段连续汉字当成一个 token，于是搜「长上下文」永远匹配不到
 * 「对长上下文的利用率」—— 不是排序不准，是根本查不到。
 *
 * 真正的中文分词需要 zhparser 或 pg_bigm 扩展，而 Neon 只提供 pg_trgm
 * （本地 PG 16.15 也一样，已实测 pg_available_extensions 确认）。
 *
 * 所以这里的策略是两条路并走，取并集：
 *
 *   1. tsvector('english') + ts_rank
 *      技术文章里有大量英文术语（KV Cache、RadixAttention、eval），
 *      英文走词干化检索能拿到有意义的相关度排序。
 *
 *   2. pg_trgm + ILIKE '%…%'
 *      三字符组匹配，对中文有效。GIN 索引让子串匹配不退化成全表扫描。
 *
 * 这不是完美方案，局限如实记在下面 SEARCH_LIMITATIONS 里并在界面上告知用户。
 * 但它能覆盖真实需求：「我记得存过一篇讲 XX 的，帮我找回来」。
 * ===========================================================================
 */

import { sql } from 'drizzle-orm';

import { db } from '@/db';

/** 检索能力的已知局限。界面上如实展示，不假装是完整的语义搜索。 */
export const SEARCH_LIMITATIONS = {
  note: '中文按字符片段匹配，英文按词干匹配。不做同义词扩展与语义检索。',
  detail:
    'Postgres 内置分词器不支持中文分词（需要 zhparser 扩展，托管环境不提供），因此中文检索采用三字符组匹配。搜两个字以内的中文词可能召回过宽。',
} as const;

export type SearchKind = 'card' | 'chunk' | 'block';

export interface SearchHit {
  kind: SearchKind;
  /** 命中对象的 id */
  id: string;
  /** 用于跳转的卡片 id（chunk/card 命中时有值） */
  cardId: string | null;
  /** 知识库 id（block 命中时有值） */
  kbId: string | null;
  kbName: string | null;
  title: string;
  /** 命中片段，已截断到命中词附近 */
  snippet: string;
  /** 段落号（chunk 命中时有值），用于「点回原文」 */
  chunkIndex: number | null;
  /** 相关度。0-1，仅用于排序，不作为质量证明 */
  score: number;
  /** 命中位置的说明，例如「正文 ¶7」「核心知识」 */
  where: string;
  site: string | null;
  createdAt: Date | null;
}

export interface SearchResult {
  query: string;
  hits: SearchHit[];
  counts: { card: number; chunk: number; block: number; total: number };
  /** 查询是否过短。中文 1 个字、英文 2 个字母的 trigram 选择性太差 */
  tooShort: boolean;
  limitations: typeof SEARCH_LIMITATIONS;
  elapsedMs: number;
}

/**
 * 截取命中词附近的片段。
 *
 * 自己实现而不用 ts_headline：ts_headline 依赖分词结果，
 * 中文场景下它会把整段汉字当一个词，返回的高亮范围没有意义。
 */
export function makeSnippet(text: string, query: string, radius = 60): string {
  if (text === '') return '';
  const lower = text.toLowerCase();
  const q = query.toLowerCase().trim();

  let at = q === '' ? -1 : lower.indexOf(q);

  // 整串没命中时退而找最长的命中词（多词查询很常见）
  if (at < 0 && q.includes(' ')) {
    for (const word of q.split(/\s+/).sort((a, b) => b.length - a.length)) {
      if (word.length < 2) continue;
      const i = lower.indexOf(word);
      if (i >= 0) {
        at = i;
        break;
      }
    }
  }

  if (at < 0) {
    return text.length > radius * 2 ? `${text.slice(0, radius * 2)}…` : text;
  }

  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + q.length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/** 归一化查询串，去掉可能干扰 tsquery 的字符 */
function normalizeQuery(raw: string): string {
  return raw.trim().replace(/[\u0000-\u001f]/g, '').slice(0, 200);
}

/** 判断查询是否含 CJK 字符 —— 决定权重偏向 trigram 还是 tsvector */
function hasCjk(s: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
}

/**
 * 把查询串转成 tsquery 可用的形式。
 * 只保留 ASCII 词，中文交给 trigram —— 混进去只会污染 tsquery。
 */
function toTsQuery(q: string): string | null {
  const words = q
    .split(/[^A-Za-z0-9_]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  if (words.length === 0) return null;
  // 前缀匹配，让「radix」能命中「RadixAttention」
  return words.map((w) => `${w}:*`).join(' & ');
}

/**
 * 全库检索：卡片 + 正文段落 + 知识块。
 *
 * 三类分开查再合并，不用 UNION ALL 一次查完 ——
 * 三者的字段结构、排序依据、可跳转目标都不同，
 * 硬拼成一个查询会让 SQL 难读且难调优。三次索引查询的代价可以接受。
 */
export async function searchAll(
  userId: string,
  rawQuery: string,
  opts: { limit?: number; kinds?: SearchKind[] } = {},
): Promise<SearchResult> {
  const started = Date.now();
  const query = normalizeQuery(rawQuery);
  const limit = Math.min(opts.limit ?? 30, 100);
  const kinds = opts.kinds ?? ['card', 'chunk', 'block'];

  const cjk = hasCjk(query);
  // 中文 2 字、英文 3 字母以下不查 —— trigram 选择性太差，会把半个库捞回来
  const minLen = cjk ? 2 : 3;
  if (query.length < minLen) {
    return {
      query,
      hits: [],
      counts: { card: 0, chunk: 0, block: 0, total: 0 },
      tooShort: query.length > 0,
      limitations: SEARCH_LIMITATIONS,
      elapsedMs: Date.now() - started,
    };
  }

  const tsq = toTsQuery(query);
  const like = `%${query.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const hits: SearchHit[] = [];

  /* ---- 卡片 --------------------------------------------------------- */
  if (kinds.includes('card')) {
    const rows = await db.execute<{
      id: string;
      title: string;
      summary_short: string;
      summary_full: string;
      site: string;
      created_at: Date;
      score: number;
    }>(sql`
      select
        c.id,
        c.title,
        c.summary_short,
        c.summary_full,
        c.site,
        c.created_at,
        greatest(
          ${tsq ? sql`ts_rank(to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.summary_short,'') || ' ' || coalesce(c.summary_full,'')), to_tsquery('english', ${tsq}))` : sql`0`},
          -- 标题命中权重高于摘要：用户回忆时先想起标题
          case when c.title ilike ${like} then 0.9 else 0 end,
          case when c.summary_short ilike ${like} then 0.6 else 0 end,
          case when c.summary_full ilike ${like} then 0.45 else 0 end
        )::float8 as score
      from source_cards c
      where c.user_id = ${userId}
        and c.deleted_at is null
        and (
          ${tsq ? sql`to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.summary_short,'') || ' ' || coalesce(c.summary_full,'')) @@ to_tsquery('english', ${tsq}) or` : sql``}
          c.title ilike ${like}
          or c.summary_short ilike ${like}
          or c.summary_full ilike ${like}
        )
      order by score desc, c.created_at desc
      limit ${limit}
    `);

    for (const r of rows) {
      /* ★ 摘要不能取自标题 ★
         原来是 [title, summary_short, summary_full].find(命中关键词)，
         标题排在最前，于是「标题里有关键词」时摘要就是标题的复制 ——
         界面上同一句话上下显示两遍。

         摘要的职责是补充标题没说的信息。所以只在正文类字段里找，
         都没有命中就退回 summary_short（哪怕不含关键词），
         那至少还是一句有信息量的话。 */
      const bodyFields = [r.summary_short, r.summary_full];
      const matched = bodyFields.find((t) => t?.toLowerCase().includes(query.toLowerCase()));
      const source = matched ?? r.summary_short ?? r.summary_full ?? '';

      hits.push({
        kind: 'card',
        id: r.id,
        cardId: r.id,
        kbId: null,
        kbName: null,
        title: r.title || '(无标题)',
        snippet: makeSnippet(source, query),
        chunkIndex: null,
        score: Number(r.score),
        where: '卡片',
        site: r.site,
        createdAt: r.created_at,
      });
    }
  }

  /* ---- 正文段落 ------------------------------------------------------
     命中段落能直接给出 ¶N，这是「搜到之后点回原文」的关键。
     每张卡片只取最相关的一段，否则一篇长文会把结果页占满。 */
  if (kinds.includes('chunk')) {
    const rows = await db.execute<{
      id: string;
      card_id: string;
      chunk_index: number;
      text: string;
      card_title: string;
      site: string;
      created_at: Date;
      score: number;
    }>(sql`
      select * from (
        select
          ch.id,
          ch.card_id,
          ch.chunk_index,
          ch.text,
          c.title as card_title,
          c.site,
          c.created_at,
          greatest(
            ${tsq ? sql`ts_rank(to_tsvector('english', ch.text), to_tsquery('english', ${tsq}))` : sql`0`},
            case when ch.text ilike ${like} then 0.5 else 0 end
          )::float8 as score,
          row_number() over (
            partition by ch.card_id
            order by greatest(
              ${tsq ? sql`ts_rank(to_tsvector('english', ch.text), to_tsquery('english', ${tsq}))` : sql`0`},
              case when ch.text ilike ${like} then 0.5 else 0 end
            ) desc, ch.chunk_index asc
          ) as rn
        from content_chunks ch
        join source_cards c on c.id = ch.card_id
        where c.user_id = ${userId}
          and c.deleted_at is null
          and (
            ${tsq ? sql`to_tsvector('english', ch.text) @@ to_tsquery('english', ${tsq}) or` : sql``}
            ch.text ilike ${like}
          )
      ) t
      where t.rn = 1
      order by t.score desc, t.created_at desc
      limit ${limit}
    `);

    for (const r of rows) {
      hits.push({
        kind: 'chunk',
        id: r.id,
        cardId: r.card_id,
        kbId: null,
        kbName: null,
        title: r.card_title || '(无标题)',
        snippet: makeSnippet(r.text, query),
        chunkIndex: r.chunk_index,
        score: Number(r.score),
        where: `正文 ¶${r.chunk_index}`,
        site: r.site,
        createdAt: r.created_at,
      });
    }
  }

  /* ---- 知识块 --------------------------------------------------------
     ★ 只查每个知识库的当前版本 ★
     历史版本里有同一条知识的多个快照，全查会让同一条结论
     以不同版本重复出现在结果里。 */
  if (kinds.includes('block')) {
    const rows = await db.execute<{
      id: string;
      block_key: string;
      kb_id: string;
      kb_name: string;
      section: string;
      title: string;
      body: string;
      enrich_note: string | null;
      created_at: Date;
      score: number;
    }>(sql`
      select
        b.id,
        b.block_key,
        b.kb_id,
        kb.name as kb_name,
        b.section,
        b.title,
        b.body,
        b.enrich_note,
        b.created_at,
        greatest(
          ${tsq ? sql`ts_rank(to_tsvector('english', coalesce(b.title,'') || ' ' || coalesce(b.body,'') || ' ' || coalesce(b.enrich_note,'')), to_tsquery('english', ${tsq}))` : sql`0`},
          case when b.title ilike ${like} then 0.95 else 0 end,
          case when b.body ilike ${like} then 0.55 else 0 end,
          case when coalesce(b.enrich_note,'') ilike ${like} then 0.4 else 0 end
        )::float8 as score
      from knowledge_blocks b
      join knowledge_bases kb on kb.id = b.kb_id and kb.current_version_id = b.version_id
      where kb.user_id = ${userId}
        and b.archived = false
        and (
          ${tsq ? sql`to_tsvector('english', coalesce(b.title,'') || ' ' || coalesce(b.body,'') || ' ' || coalesce(b.enrich_note,'')) @@ to_tsquery('english', ${tsq}) or` : sql``}
          b.title ilike ${like}
          or b.body ilike ${like}
          or coalesce(b.enrich_note,'') ilike ${like}
        )
      order by score desc, b.created_at desc
      limit ${limit}
    `);

    for (const r of rows) {
      /* 同样不从标题取摘要 —— 见上方卡片分支的说明。
         知识块的正文字段是 body 与 enrich_note。 */
      const bodyFields = [r.body, r.enrich_note ?? ''];
      const matched = bodyFields.find((t) => t?.toLowerCase().includes(query.toLowerCase()));
      hits.push({
        kind: 'block',
        id: r.block_key,
        cardId: null,
        kbId: r.kb_id,
        kbName: r.kb_name,
        title: r.title,
        snippet: makeSnippet(matched ?? r.body, query),
        chunkIndex: null,
        score: Number(r.score),
        where: r.section,
        site: null,
        createdAt: r.created_at,
      });
    }
  }

  /* ---- 合并排序 ------------------------------------------------------
     知识块略微加权：它是系统提炼的结论，比原始段落更可能是用户要找的。
     这个加权很轻（×1.1），不足以把明显更相关的段落压下去。 */
  const weighted = hits.map((h) => ({
    ...h,
    score: h.kind === 'block' ? Math.min(1, h.score * 1.1) : h.score,
  }));
  weighted.sort((a, b) => b.score - a.score);

  const counts = {
    card: weighted.filter((h) => h.kind === 'card').length,
    chunk: weighted.filter((h) => h.kind === 'chunk').length,
    block: weighted.filter((h) => h.kind === 'block').length,
    total: weighted.length,
  };

  return {
    query,
    hits: weighted.slice(0, limit),
    counts,
    tooShort: false,
    limitations: SEARCH_LIMITATIONS,
    elapsedMs: Date.now() - started,
  };
}
