/**
 * 种子脚本
 * ---------------------------------------------------------------------------
 *   npm run db:seed              真实抓取 6 个 URL（4 个知识来源 + 2 个失败路径演示）
 *   npm run db:seed:no-fetch     不联网，全部知识块降级为 source_only（CI 与离线用）
 *
 * 为什么种子要真抓：
 * 知识块的引用形如「arxiv.org · Lost in the Middle ¶4」。如果背后没有真实正文，
 * 那个 ¶4 就是我们自己编的 —— 一个主张「原文不能由 AI 生成」的产品，
 * 自己的种子引用却是虚构的，这个矛盾在面试时会被一刀切中。
 *
 * 引用精度是不对称的，这是刻意设计：
 *   种子数据允许 source_only（有些历史来源全项目内没有 URL，不为它编造段落号）
 *   运行时新入库的块强制 chunk 级，覆盖率 100%，不达标不写入
 */

import 'dotenv/config';

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import {
  CHANGE_TYPE,
  CITATION_LEVEL,
  FAIL_CODES,
  STAGES,
  STEP,
  type FailCodeKey,
  type StepStatus,
} from '../src/lib/constants';
import {
  ExtractError,
  FetchError,
  PARSER_VERSION,
  extractFromHtml,
  fetchHtml,
  locateQuote,
  type ExtractedDocument,
} from '../src/lib/extract';
import * as s from '../src/db/schema';
import {
  SEED_BLOCKS,
  SEED_CARD_SUMMARIES,
  SEED_CARD_TAGS,
  SEED_CATEGORIES,
  SEED_DISPUTES,
  SEED_FAILURE_SOURCES,
  SEED_SOURCES,
  SEED_V2,
  type SeedSource,
} from './seed-data';

/* ==========================================================================
   参数与工具
   ========================================================================== */

const argv = process.argv.slice(2);
const NO_FETCH = argv.includes('--no-fetch');
const FETCH_TIMEOUT_MS = Number.parseInt(process.env.FETCH_TIMEOUT_MS ?? '20000', 10);
const MIN_CONTENT_LENGTH = Number.parseInt(process.env.MIN_CONTENT_LENGTH ?? '200', 10);

const CACHE_DIR = join(process.cwd(), '.cache');
const CACHE_FILE = join(CACHE_DIR, 'seed-fetch.json');

function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function normalizeTagName(name: string): string {
  return name.toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

const C = {
  dim: (t: string) => `\x1b[2m${t}\x1b[0m`,
  green: (t: string) => `\x1b[32m${t}\x1b[0m`,
  amber: (t: string) => `\x1b[33m${t}\x1b[0m`,
  red: (t: string) => `\x1b[31m${t}\x1b[0m`,
  bold: (t: string) => `\x1b[1m${t}\x1b[0m`,
};

/* ==========================================================================
   抓取（带磁盘缓存，反复 seed 不重复打对方站点）
   ========================================================================== */

interface CachedFetch {
  html: string;
  finalUrl: string;
  httpStatus: number;
  redirectChain: string[];
  durationMs: number;
}

type FetchCache = Record<string, CachedFetch>;

function loadCache(): FetchCache {
  if (!existsSync(CACHE_FILE)) return {};
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as FetchCache;
  } catch {
    return {};
  }
}

function saveCache(cache: FetchCache): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(cache), 'utf8');
}

/** 抓取结果：成功带文档，失败带真实失败码。绝不伪造。 */
interface SourceOutcome {
  source: SeedSource;
  ok: boolean;
  doc?: ExtractedDocument;
  raw?: CachedFetch;
  failKey?: FailCodeKey;
  failDetail?: string;
  /** 抓到了但正文过短 */
  incomplete?: boolean;
}

function mapFetchError(error: unknown): { failKey: FailCodeKey; detail: string } {
  if (error instanceof FetchError) {
    switch (error.reason) {
      case 'dns':
        return { failKey: 'DNS_ERROR', detail: error.message };
      case 'timeout':
        return { failKey: 'TIMEOUT', detail: error.message };
      case 'http_4xx':
        // 401 Unauthorized / 402 Payment Required 的 HTTP 语义就是「需要认证或付费」，
        // 映射到 LOGIN_REQUIRED 比笼统报 HTTP_4XX 更准确，也让用户知道
        // 系统是「不去绕过」而不是「抓失败了」。
        if (error.httpStatus === 401 || error.httpStatus === 402) {
          return { failKey: 'LOGIN_REQUIRED', detail: `HTTP ${error.httpStatus}，页面需要登录或订阅` };
        }
        return { failKey: 'HTTP_4XX', detail: error.message };
      case 'http_5xx':
        return { failKey: 'HTTP_5XX', detail: error.message };
      default:
        return { failKey: 'DNS_ERROR', detail: error.message };
    }
  }
  if (error instanceof ExtractError) {
    return { failKey: 'READABILITY_FAILED', detail: error.message };
  }
  return {
    failKey: 'READABILITY_FAILED',
    detail: error instanceof Error ? error.message : String(error),
  };
}

/** 登录墙检测：页面取到了，但正文被替换成登录/订阅提示。 */
const LOGIN_WALL_PATTERNS = [
  /log\s?in to (continue|view|see)/i,
  /sign\s?in to (continue|view|see)/i,
  /create an account/i,
  /subscribe to (read|continue)/i,
  /member[- ]only story/i,
  /登录后(才能|可以)?(查看|阅读|继续)/,
  /请先登录/,
  /订阅后(可)?阅读/,
];

function looksLikeLoginWall(html: string, textLength: number): boolean {
  if (textLength >= MIN_CONTENT_LENGTH) return false;
  const head = html.slice(0, 200_000);
  return LOGIN_WALL_PATTERNS.some((re) => re.test(head));
}

async function resolveSource(source: SeedSource, cache: FetchCache): Promise<SourceOutcome> {
  if (NO_FETCH) {
    return { source, ok: false, failKey: 'READABILITY_FAILED', failDetail: '--no-fetch 模式，跳过抓取' };
  }

  let raw = cache[source.url];
  if (!raw) {
    try {
      raw = await fetchHtml(source.url, FETCH_TIMEOUT_MS);
      cache[source.url] = raw;
      saveCache(cache);
    } catch (error) {
      const { failKey, detail } = mapFetchError(error);
      return { source, ok: false, failKey, failDetail: detail };
    }
  }

  let doc: ExtractedDocument;
  try {
    doc = extractFromHtml(raw.html, raw.finalUrl);
  } catch (error) {
    // 抽取失败前先判断是不是登录墙 —— 登录墙的产品含义与「抽取器不认识」完全不同
    if (looksLikeLoginWall(raw.html, 0)) {
      return {
        source,
        ok: false,
        raw,
        failKey: 'LOGIN_REQUIRED',
        failDetail: '页面正文区被登录/订阅提示替换',
      };
    }
    const { failKey, detail } = mapFetchError(error);
    return { source, ok: false, raw, failKey, failDetail: detail };
  }

  if (looksLikeLoginWall(raw.html, doc.contentLength)) {
    return {
      source,
      ok: false,
      raw,
      doc,
      failKey: 'LOGIN_REQUIRED',
      failDetail: `页面正文区被登录/订阅提示替换（抽到 ${doc.contentLength} 字）`,
    };
  }

  if (doc.contentLength < MIN_CONTENT_LENGTH) {
    return {
      source,
      ok: false,
      raw,
      doc,
      incomplete: true,
      failKey: 'TOO_SHORT',
      failDetail: `正文仅 ${doc.contentLength} 字，低于阈值 ${MIN_CONTENT_LENGTH}`,
    };
  }

  return { source, ok: true, raw, doc };
}

/* ==========================================================================
   段落定位
   --------------------------------------------------------------------------
   两级策略，都保证引文是真实原文：
   1. preferredQuote 能在正文里定位到 → 用它
   2. 否则按 anchorKeywords 给段落打分，取最高分那段，
      并用该段的真实文本前 240 字作为引文
   都不成立时返回 null，调用方降级为 source_only。★ 绝不编造引文 ★
   ========================================================================== */

interface QuoteBinding {
  chunkIndex: number;
  quote: string;
  how: 'preferred-exact' | 'preferred-prefix' | 'preferred-normalized' | 'keyword' | 'first-chunk';
}

/* ★ 这里原来有个 bindQuote()：先试依据句，失败则退回关键词打分选段 ★
   它是「引用指向不支持结论的段落」这个 bug 的根源 ——
   把「解码阶段受显存带宽约束」绑到了文章目录段，只因为那段出现过 "bandwidth"，
   而且与卡片详情页要点的依据段落号对不上。

   知识块引用已全部改用下方的 bindPointEvidence（只认依据句，失败则如实
   降级成 source_only）。bindQuote 至此无人调用，直接删掉而不是留着 ——
   留一个「宽松匹配」的现成函数在文件里，下一个人很可能顺手就用了。 */

/**
 * 要点依据的绑定
 * ---------------------------------------------------------------------------
 * ★ 只认依据句，不做关键词兜底 ★
 *
 * 一开始我复用了当时那个带关键词兜底的绑定函数，结果给
 * 「先人工审阅再上自动评测」配到了一段讲
 * "Motivation I started working with language models" 的开场白 ——
 * 关键词命中了，但段落并不支持这个论断。
 *
 * 收紧到「至少命中 2 个词」后仍然不行：关键词匹配本质上只能找到
 * 话题邻近，无法验证某段是否支持某个论断。而这个产品的立足点是
 * 「每条要点可回原文核验」—— 一个点开发现文不对题的引用，
 * 比老实标「无依据」更糟，因为它骗过了真的想去核验的人。
 *
 * 所以规则简化成一条：能在真实正文里定位到依据句就采信，否则置 null。
 * 种子数据里的 evidenceQuote 都是从真实抓取结果里挑出来的原句
 * （见 seed-data.ts），所以正常情况下都能命中；
 * 站点改版导致命中失败时，界面上如实显示「无依据」。
 */
function bindPointEvidence(
  doc: ExtractedDocument,
  preferredQuote: string | undefined,
): QuoteBinding | null {
  if (doc.chunks.length === 0 || !preferredQuote) return null;

  const hit = locateQuote(doc.chunks, preferredQuote);
  if (!hit) return null;

  const chunk = doc.chunks.find((c) => c.index === hit.chunkIndex);
  if (!chunk) return null;

  return {
    chunkIndex: chunk.index,
    // normalized 级说明文字有细微差异，此时用段落真实文本而不是我们写的那句
    quote: hit.matchLevel === 'normalized' ? chunk.text.slice(0, 240) : preferredQuote.trim(),
    how:
      hit.matchLevel === 'exact'
        ? 'preferred-exact'
        : hit.matchLevel === 'prefix'
          ? 'preferred-prefix'
          : 'preferred-normalized',
  };
}

/* ==========================================================================
   主流程
   ========================================================================== */

interface SeedReport {
  fetched: Array<{
    url: string;
    ok: boolean;
    title: string;
    contentLength: number;
    chunkCount: number;
    failCode?: string;
    failDetail?: string;
    expectedFailCode?: string;
    matched?: boolean;
  }>;
  citations: Array<{
    blockTitle: string;
    level: string;
    chunkIndex: number | null;
    how: string;
  }>;
}

async function main(): Promise<void> {
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error(C.red('缺少环境变量 DIRECT_URL（或 DATABASE_URL）。请复制 .env.example 为 .env 并填写。'));
    process.exit(1);
  }

  const sql = postgres(url, { max: 1, prepare: false });
  const db = drizzle(sql, { schema: s });
  const report: SeedReport = { fetched: [], citations: [] };

  try {
    console.log(C.bold('\nKlipp 种子数据写入'));
    console.log(C.dim(`模式：${NO_FETCH ? '不联网（--no-fetch）' : '真实抓取'}\n`));

    /* ---- 1. 清空（种子是可重复执行的，先清后建） -------------------- */
    console.log(C.dim('清空既有数据…'));
    // users 级联删除会带走绝大部分表；rate_limits 无 userId，单独清
    await sql`truncate table
      knowledge_citations, knowledge_blocks, knowledge_versions, disputes,
      change_feed_items, silent_logs, ai_feedbacks, processing_jobs,
      card_tags, tags, snapshots, content_chunks, parsed_contents,
      source_cards, knowledge_bases, categories, users, rate_limits
      restart identity cascade`;

    /* ---- 2. 用户与类别 --------------------------------------------- */
    const userId = randomUUID();
    await db.insert(s.users).values({ id: userId, displayName: 'owner' });

    for (const cat of SEED_CATEGORIES) {
      await db.insert(s.categories).values({
        id: cat.id,
        userId,
        name: cat.name,
        sortOrder: cat.sortOrder,
      });
      await db.insert(s.knowledgeBases).values({
        id: cat.id,
        userId,
        categoryId: cat.id,
        name: cat.name,
      });
    }
    console.log(C.green(`✓ 4 个类别与对应知识库`));

    /* ---- 3. 抓取 --------------------------------------------------- */
    const cache = loadCache();
    const outcomes = new Map<string, SourceOutcome>();

    const allSources: SeedSource[] = [...SEED_SOURCES, ...SEED_FAILURE_SOURCES];
    for (const source of allSources) {
      process.stdout.write(C.dim(`  抓取 ${source.url} … `));
      const outcome = await resolveSource(source, cache);
      outcomes.set(source.key, outcome);

      const failure = SEED_FAILURE_SOURCES.find((f) => f.key === source.key);
      const expectedCode = failure ? FAIL_CODES[failure.expectedFailKey as FailCodeKey].code : undefined;
      const actualCode = outcome.failKey ? FAIL_CODES[outcome.failKey].code : undefined;

      if (outcome.ok && outcome.doc) {
        console.log(C.green(`ok  ${outcome.doc.contentLength} 字 / ${outcome.doc.chunks.length} 段`));
      } else if (failure) {
        const matched = actualCode === expectedCode;
        console.log(
          matched
            ? C.green(`失败码 ${actualCode}（与期望一致）`)
            : C.amber(`失败码 ${actualCode}（期望 ${expectedCode}）`),
        );
      } else {
        console.log(C.red(`失败 ${actualCode} — ${outcome.failDetail ?? ''}`));
      }

      report.fetched.push({
        url: source.url,
        ok: outcome.ok,
        title: outcome.doc?.title ?? source.fallbackTitle,
        contentLength: outcome.doc?.contentLength ?? 0,
        chunkCount: outcome.doc?.chunks.length ?? 0,
        ...(actualCode ? { failCode: actualCode } : {}),
        ...(outcome.failDetail ? { failDetail: outcome.failDetail } : {}),
        ...(expectedCode ? { expectedFailCode: expectedCode, matched: actualCode === expectedCode } : {}),
      });
    }

    /* ---- 4. 卡片 + 正文 + 段落 + 快照 ------------------------------ */
    /** sourceKey → { cardId, chunkIdByIndex } */
    const cardBySource = new Map<
      string,
      { cardId: string; chunkIds: Map<number, string>; doc?: ExtractedDocument }
    >();

    for (const source of allSources) {
      const outcome = outcomes.get(source.key);
      if (!outcome) continue;

      const cardId = randomUUID();
      const isFailure = outcome.ok === false;
      const failInfo = outcome.failKey ? FAIL_CODES[outcome.failKey] : null;

      const stepStatus: StepStatus = isFailure
        ? {
            meta: STEP.OK,
            parse: STEP.FAIL,
            // 抓到了 HTML 就算快照可留存；连 HTML 都没有则跳过
            snapshot: outcome.raw ? STEP.OK : STEP.SKIPPED,
            ai: STEP.SKIPPED,
            knowledge: STEP.SKIPPED,
          }
        : { meta: STEP.OK, parse: STEP.OK, snapshot: STEP.OK, ai: STEP.OK, knowledge: STEP.OK };

      const summary = SEED_CARD_SUMMARIES[source.key];
      const title = outcome.doc?.title?.trim() || source.fallbackTitle;

      /* ---- 要点的依据：在真实段落里定位，不写死 ¶N -------------------
         ★ 之前这里硬写 points: []，而 stepStatus.ai 却标成 OK ★
         结果是「声称 AI 成功但没有任何产出」，卡片详情页的
         「干货要点」区块对所有种子卡片都是空的 —— 页面看起来没做完。

         现在改成用 bindQuote() 在真实抓取的段落里定位依据句：
         命中则记真实 chunkIndex 与真实引文，未命中则置 null。
         「每条要点可回原文核验」宁可显示「无依据」，
         也不能给一个编出来的段落号。 */
      const seedPoints: Array<{
        text: string;
        evidenceChunkIndex: number | null;
        evidenceQuote: string;
      }> = [];

      if (!isFailure && summary) {
        for (const pt of summary.points) {
          const bound = outcome.doc
            ? bindPointEvidence(outcome.doc, pt.evidenceQuote)
            : null;
          if (bound) {
            seedPoints.push({
              text: pt.text,
              evidenceChunkIndex: bound.chunkIndex,
              evidenceQuote: bound.quote,
            });
          } else {
            seedPoints.push({ text: pt.text, evidenceChunkIndex: null, evidenceQuote: '' });
            console.log(
              C.amber(`    要点未能定位到原文段落，已置为「无依据」：${pt.text.slice(0, 28)}…`),
            );
          }
        }
      }

      /* ---- 低置信度：分类交回给人 --------------------------------------
         ★ categoryId 置 null 而不是先归入最高分候选 ★
         「系统没有自动新建类别，也没有强行归入最相近的一类」
         这句话必须在数据层就成立，否则界面上说一套、库里存另一套。 */
      const lowConf = !isFailure ? source.lowConfidence : undefined;
      const topCandidateConf = lowConf
        ? lowConf.candidates.reduce((m, c) => Math.max(m, c.conf), 0)
        : 0;

      await db.insert(s.sourceCards).values({
        id: cardId,
        userId,
        rawUrl: source.url,
        url: source.url,
        urlHash: sha256(source.url),
        site: source.site,
        title,
        summaryShort: isFailure ? '' : (summary?.summaryShort ?? ''),
        summaryFull: isFailure ? '' : (summary?.summaryFull ?? ''),
        points: seedPoints,
        categoryId: isFailure || lowConf ? null : source.categoryId,
        categoryConf: isFailure ? 0 : lowConf ? topCandidateConf : (summary?.categoryConf ?? 0),
        categoryCandidates: lowConf ? lowConf.candidates : null,
        categoryPendingReview: lowConf !== undefined,
        stage: isFailure ? STAGES.FAILED : STAGES.DONE,
        stepStatus,
        stageNote: isFailure ? (failInfo?.label ?? '失败') : '全部完成',
        failReason: failInfo?.code ?? null,
        failDetail: outcome.failDetail ?? null,
        isSeed: true,
      });

      // 正文与段落（抓到什么写什么，包括「抓到了但太短」的情况）
      const chunkIds = new Map<number, string>();
      if (outcome.doc) {
        const parsedId = randomUUID();
        await db.insert(s.parsedContents).values({
          id: parsedId,
          cardId,
          title: outcome.doc.title,
          byline: outcome.doc.byline,
          excerpt: outcome.doc.excerpt,
          lang: outcome.doc.lang,
          textContent: outcome.doc.textContent,
          contentLength: outcome.doc.contentLength,
          contentHash: outcome.doc.contentHash,
          parserVersion: PARSER_VERSION,
          parseStatus: outcome.ok ? 'ok' : outcome.incomplete ? 'incomplete' : 'failed',
          errorCode: failInfo?.code ?? null,
          fetchMethod: 'http',
          httpStatus: outcome.raw?.httpStatus ?? null,
          redirectChain: outcome.raw?.redirectChain ?? [],
          fetchDurationMs: outcome.raw?.durationMs ?? null,
        });

        for (const chunk of outcome.doc.chunks) {
          const chunkId = randomUUID();
          chunkIds.set(chunk.index, chunkId);
          await db.insert(s.contentChunks).values({
            id: chunkId,
            cardId,
            parsedContentId: parsedId,
            chunkIndex: chunk.index,
            text: chunk.text,
            charCount: chunk.charCount,
          });
        }

        if (outcome.doc.contentHtml) {
          await db.insert(s.snapshots).values({
            cardId,
            type: 'reader_html',
            version: 1,
            contentHash: sha256(outcome.doc.contentHtml),
            content: outcome.doc.contentHtml,
            byteSize: Buffer.byteLength(outcome.doc.contentHtml, 'utf8'),
          });
        }
      }

      cardBySource.set(source.key, {
        cardId,
        chunkIds,
        ...(outcome.doc ? { doc: outcome.doc } : {}),
      });

      // 五个步骤各一条 job 记录，失败可观测从种子数据就成立
      const traceId = randomUUID();
      for (const [step, status] of Object.entries(stepStatus)) {
        await db.insert(s.processingJobs).values({
          cardId,
          step,
          status,
          attempt: 1,
          errorCode: status === STEP.FAIL ? (failInfo?.code ?? null) : null,
          errorMessage: status === STEP.FAIL ? (outcome.failDetail ?? null) : null,
          traceId,
          startedAt: new Date(),
          finishedAt: new Date(),
          durationMs: outcome.raw?.durationMs ?? 0,
        });
      }

      // 标签（仅成功卡片）
      const tagSet = SEED_CARD_TAGS[source.key];
      if (!isFailure && tagSet) {
        for (const [kind, names] of Object.entries(tagSet)) {
          for (const name of names) {
            const normalized = normalizeTagName(name);
            const existing = await db.query.tags.findFirst({
              where: (t, { and, eq }) =>
                and(eq(t.userId, userId), eq(t.kind, kind as 'topic'), eq(t.normalizedName, normalized)),
            });
            const tagId = existing?.id ?? randomUUID();
            if (!existing) {
              await db.insert(s.tags).values({
                id: tagId,
                userId,
                kind: kind as 'topic' | 'form' | 'use',
                name,
                normalizedName: normalized,
              });
            }
            await db.insert(s.cardTags).values({
              cardId,
              tagId,
              source: 'ai',
              confidence: summary?.categoryConf ?? null,
            });
          }
        }
      }
    }
    console.log(C.green(`✓ ${allSources.length} 张种子卡片（含 ${SEED_FAILURE_SOURCES.length} 张失败态）`));

    /* ---- 5. 知识库 v1 + 知识块 + 引用 ------------------------------ */
    const versionIdByKb = new Map<string, string>();
    const blockIdByKey = new Map<string, string>();

    for (const cat of SEED_CATEGORIES) {
      const versionId = randomUUID();
      versionIdByKb.set(cat.id, versionId);

      const blocks = SEED_BLOCKS.filter((b) => b.kbId === cat.id);
      await db.insert(s.knowledgeVersions).values({
        id: versionId,
        kbId: cat.id,
        versionNumber: 1,
        parentVersionId: null,
        overview: cat.overview,
        changeSummary: '类别建立，首批知识入库',
        changeCounts: { ADD: blocks.length },
      });
      await db
        .update(s.knowledgeBases)
        .set({ currentVersionId: versionId })
        .where(eq(s.knowledgeBases.id, cat.id));

      for (const block of blocks) {
        const blockId = randomUUID();
        blockIdByKey.set(block.blockKey, blockId);

        await db.insert(s.knowledgeBlocks).values({
          id: blockId,
          kbId: cat.id,
          versionId,
          blockKey: block.blockKey,
          section: block.section,
          title: block.title,
          body: block.body,
          changeType: CHANGE_TYPE.ADD,
          userLocked: false,
          archived: false,
          orderIndex: block.orderIndex,
        });

        // 引用：能绑到真实段落就绑，绑不上如实标 source_only
        const src = block.sourceKey ? cardBySource.get(block.sourceKey) : undefined;
        let binding: QuoteBinding | null = null;
        if (src?.doc) {
          /* ★ 用 bindPointEvidence 而不是 bindQuote ★
             bindQuote 的关键词兜底只要命中 1 个词就绑定。
             实测它把「解码阶段受显存带宽约束」这条知识绑到了 ¶2 ——
             那是文章目录段，只因为里面出现过 "bandwidth" 一词。

             更严重的是它和卡片详情页的要点依据（¶8）对不上：
             同一个论点在两处显示不同段落号，去核验的人会发现对不上，
             而「每条结论可回原文核验」正是这个产品的立足点。

             知识块引用与要点依据必须用同一套标准 —— 都只认真实依据句。 */
          binding = bindPointEvidence(src.doc, block.preferredQuote);
        }

        if (src && binding && src.chunkIds.has(binding.chunkIndex)) {
          await db.insert(s.knowledgeCitations).values({
            blockId,
            cardId: src.cardId,
            chunkId: src.chunkIds.get(binding.chunkIndex)!,
            quote: binding.quote,
            sourceLabel: `${block.sourceLabel} ¶${binding.chunkIndex}`,
            citationLevel: CITATION_LEVEL.CHUNK,
          });
          report.citations.push({
            blockTitle: block.title,
            level: 'chunk',
            chunkIndex: binding.chunkIndex,
            how: binding.how,
          });
        } else {
          await db.insert(s.knowledgeCitations).values({
            blockId,
            cardId: src?.cardId ?? null,
            chunkId: null,
            quote: '',
            sourceLabel: block.sourceLabel,
            citationLevel: CITATION_LEVEL.SOURCE_ONLY,
          });
          report.citations.push({
            blockTitle: block.title,
            level: 'source_only',
            chunkIndex: null,
            how: block.sourceKey === null ? '该来源全项目无 URL' : '抓取失败或定位不到段落',
          });
        }
      }
    }
    console.log(C.green(`✓ ${SEED_BLOCKS.length} 条知识块（每类 v1）`));

    /* ---- 5b. kb-infra 的 v2（让版本 diff 屏真的有东西可对比） -------- */
    /* diff 页支持 5 类变更，但只写 v1 的话每个库都「没有上一版」，
       除 added 之外的渲染路径全是死代码。这里造一个真实的 v1→v2。

       做法：把 v1 的块整体复制到 v2（diff 靠同 blockKey 跨版本比字段），
       再在副本上施加 ENRICH 与 ADD。不复制就会被判成「整库删空又重建」。 */
    {
      const v2KbId = SEED_V2.kbId;
      const v1Id = versionIdByKb.get(v2KbId);
      if (!v1Id) throw new Error(`v2 播种失败：找不到 ${v2KbId} 的 v1`);

      const v1Blocks = await db
        .select()
        .from(s.knowledgeBlocks)
        .where(eq(s.knowledgeBlocks.versionId, v1Id));

      const v2Id = randomUUID();
      await db.insert(s.knowledgeVersions).values({
        id: v2Id,
        kbId: v2KbId,
        versionNumber: 2,
        parentVersionId: v1Id,
        overview: SEED_CATEGORIES.find((c) => c.id === v2KbId)?.overview ?? '',
        changeSummary: SEED_V2.changeSummary,
        changeCounts: {
          ENRICH: SEED_V2.changes.filter((c) => c.kind === 'enrich').length,
          ADD: SEED_V2.changes.filter((c) => c.kind === 'add').length,
        },
      });

      const enrichByKey = new Map(
        SEED_V2.changes.filter((c) => c.kind === 'enrich').map((c) => [c.blockKey, c]),
      );

      // 先原样搬运 v1 的块，命中 ENRICH 的顺带改掉
      for (const old of v1Blocks) {
        const enrich = enrichByKey.get(old.blockKey);
        const newBlockId = randomUUID();

        await db.insert(s.knowledgeBlocks).values({
          id: newBlockId,
          kbId: v2KbId,
          versionId: v2Id,
          blockKey: old.blockKey,
          section: old.section,
          title: old.title,
          body: old.body,
          enrichNote: enrich?.enrichNote ?? old.enrichNote,
          changeType: enrich ? CHANGE_TYPE.ENRICH : old.changeType,
          userLocked: old.userLocked,
          archived: old.archived,
          orderIndex: old.orderIndex,
        });

        // 引用必须跟着新块走，否则 v2 的块会显示成「无出处」
        const oldCits = await db
          .select()
          .from(s.knowledgeCitations)
          .where(eq(s.knowledgeCitations.blockId, old.id));
        for (const c of oldCits) {
          await db.insert(s.knowledgeCitations).values({
            blockId: newBlockId,
            cardId: c.cardId,
            chunkId: c.chunkId,
            quote: c.quote,
            sourceLabel: c.sourceLabel,
            citationLevel: c.citationLevel,
          });
        }

        // ENRICH 的补充说明自己也要有出处，标准与普通块一致
        if (enrich?.preferredQuote && enrich.sourceKey) {
          const src = cardBySource.get(enrich.sourceKey);
          const binding = src?.doc ? bindPointEvidence(src.doc, enrich.preferredQuote) : null;
          if (src && binding && src.chunkIds.has(binding.chunkIndex)) {
            await db.insert(s.knowledgeCitations).values({
              blockId: newBlockId,
              cardId: src.cardId,
              chunkId: src.chunkIds.get(binding.chunkIndex)!,
              quote: binding.quote,
              sourceLabel: `${enrich.sourceLabel} ¶${binding.chunkIndex}`,
              citationLevel: CITATION_LEVEL.CHUNK,
            });
            report.citations.push({
              blockTitle: `${old.title}（v2 补充）`,
              level: 'chunk',
              chunkIndex: binding.chunkIndex,
              how: binding.how,
            });
          }
        }
      }

      // 再写 v2 新增的块
      for (const add of SEED_V2.changes.filter((c) => c.kind === 'add')) {
        const addId = randomUUID();
        await db.insert(s.knowledgeBlocks).values({
          id: addId,
          kbId: v2KbId,
          versionId: v2Id,
          blockKey: add.blockKey,
          section: add.section ?? '核心知识',
          title: add.title ?? '',
          body: add.body ?? '',
          changeType: CHANGE_TYPE.ADD,
          userLocked: false,
          archived: false,
          orderIndex: add.orderIndex ?? 99,
        });

        const src = add.sourceKey ? cardBySource.get(add.sourceKey) : undefined;
        const binding =
          src?.doc && add.preferredQuote ? bindPointEvidence(src.doc, add.preferredQuote) : null;
        if (src && binding && src.chunkIds.has(binding.chunkIndex)) {
          await db.insert(s.knowledgeCitations).values({
            blockId: addId,
            cardId: src.cardId,
            chunkId: src.chunkIds.get(binding.chunkIndex)!,
            quote: binding.quote,
            sourceLabel: `${add.sourceLabel} ¶${binding.chunkIndex}`,
            citationLevel: CITATION_LEVEL.CHUNK,
          });
          report.citations.push({
            blockTitle: add.title ?? add.blockKey,
            level: 'chunk',
            chunkIndex: binding.chunkIndex,
            how: binding.how,
          });
        } else {
          await db.insert(s.knowledgeCitations).values({
            blockId: addId,
            cardId: src?.cardId ?? null,
            chunkId: null,
            quote: '',
            sourceLabel: add.sourceLabel ?? '',
            citationLevel: CITATION_LEVEL.SOURCE_ONLY,
          });
          report.citations.push({
            blockTitle: add.title ?? add.blockKey,
            level: 'source_only',
            chunkIndex: null,
            how: '抓取失败或定位不到段落',
          });
        }
      }

      await db
        .update(s.knowledgeBases)
        .set({ currentVersionId: v2Id })
        .where(eq(s.knowledgeBases.id, v2KbId));

      console.log(
        C.green(`✓ ${v2KbId} v2（${SEED_V2.changes.length} 处变更，diff 屏可对比 v1→v2）`),
      );
    }

    /* ---- 6. 分歧 --------------------------------------------------- */
    for (const d of SEED_DISPUTES) {
      const oldSrc = d.oldSourceKey ? cardBySource.get(d.oldSourceKey) : undefined;
      let oldChunkId: string | null = null;
      if (oldSrc?.doc) {
        const hit = locateQuote(oldSrc.doc.chunks, d.oldQuote);
        if (hit) oldChunkId = oldSrc.chunkIds.get(hit.chunkIndex) ?? null;
      }

      await db.insert(s.disputes).values({
        id: d.id,
        kbId: d.kbId,
        status: 'open',
        topic: d.topic,
        why: d.why,
        oldBlockKey: d.oldBlockKey,
        oldBody: d.oldBody,
        oldQuote: d.oldQuote,
        oldSourceLabel: d.oldSourceLabel,
        oldChunkId,
        oldCitedBy: d.oldCitedBy,
        newBody: d.newBody,
        newQuote: d.newQuote,
        newSourceLabel: d.newSourceLabel,
        newChunkId: null,
        outcomes: d.outcomes as never,
      });

      // CONFLICT 是唯一挂未读角标的判定
      await sql`update knowledge_bases set unread_count = unread_count + 1 where id = ${d.kbId}`;

      // 变更流里 CONFLICT 置顶且默认展开
      await db.insert(s.changeFeedItems).values({
        userId,
        kbId: d.kbId,
        cardId: null,
        type: 'CONFLICT',
        text: `与既有结论冲突：${d.topic}`,
        body: d.why,
        quote: d.newQuote,
        citeLabel: d.newSourceLabel,
        disputeId: d.id,
        isOpen: true,
        blockKey: d.oldBlockKey,
      });

      console.log(
        oldChunkId
          ? C.green(`✓ 分歧 ${d.id}：既有结论引文已绑定真实段落`)
          : C.amber(`△ 分歧 ${d.id}：既有结论引文未能绑定段落，降级 source_only`),
      );
    }

    /* ---- 7. 报告 --------------------------------------------------- */
    printReport(report);
  } catch (error) {
    console.error(C.red('\n种子写入失败：'), error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** 小工具：把报告打印成人能读的形式，seed 的价值一半在这份输出上 */
function printReport(report: SeedReport): void {
  console.log(C.bold('\n—— 抓取结果 ——'));
  for (const f of report.fetched) {
    if (f.ok) {
      console.log(`  ${C.green('ok')}  ${f.url}`);
      console.log(`      标题：${f.title}`);
      console.log(`      正文 ${f.contentLength} 字，切出 ${f.chunkCount} 段`);
    } else {
      const tag = f.matched === true ? C.green('符合期望') : f.expectedFailCode ? C.amber('与期望不符') : C.red('意外失败');
      console.log(`  ${tag}  ${f.url}`);
      console.log(`      失败码：${f.failCode}${f.expectedFailCode ? `（期望 ${f.expectedFailCode}）` : ''}`);
      console.log(`      细节：${f.failDetail ?? ''}`);
      if (f.contentLength > 0) console.log(`      仍抓到 ${f.contentLength} 字 / ${f.chunkCount} 段，已保留`);
    }
  }

  console.log(C.bold('\n—— 引用绑定 ——'));
  const chunkLevel = report.citations.filter((c) => c.level === 'chunk');
  const sourceOnly = report.citations.filter((c) => c.level === 'source_only');
  for (const c of report.citations) {
    const mark = c.level === 'chunk' ? C.green('chunk') : C.amber('source_only');
    const loc = c.chunkIndex === null ? '' : ` ¶${c.chunkIndex}`;
    console.log(`  ${mark}${loc}  ${c.blockTitle}`);
    console.log(`      ${C.dim(c.how)}`);
  }
  console.log(
    `\n  段落级引用 ${chunkLevel.length} 条 / 仅来源标注 ${sourceOnly.length} 条 ` +
      C.dim('（种子允许 source_only；运行时新块强制 chunk 级）'),
  );

  console.log(C.bold('\n下一步：') + ' npm run dev\n');
}

void main();
