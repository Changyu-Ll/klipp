/**
 * 卡片抓取与解析服务
 * ---------------------------------------------------------------------------
 * 对应 klipp-store.js 的 mockApi.fetchAndParse。
 *
 * 三条产品约束在本文件落地：
 *
 * 1. ★ 原文不能由 AI 生成 ★（§3 产品判断第 1 条）
 *    正文只能来自 Readability 抽取或用户手工粘贴。本文件不引入任何模型调用，
 *    正文过短时宁可标「解析不完整」也不补写 —— 这是产品可信度的地基。
 *
 * 2. ★ 失败保留已获得字段 ★（PRD 7.2）
 *    失败不是「什么都没有」。URL、站点、抓取时间、HTTP 状态在失败时依然写库，
 *    界面据此展示「已保留 vs 缺失」对照。
 *
 * 3. ★ 五个步骤状态独立 ★（PRD 9.2）
 *    每步一条 processing_jobs 记录，含 attempt / errorCode / traceId / durationMs。
 *    这样「快照失败不阻塞正文」「AI 失败不影响原文查看」才有实现基础。
 */

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { db } from '@/db';
import {
  contentChunks,
  parsedContents,
  processingJobs,
  snapshots,
  sourceCards,
} from '@/db/schema';
import { mapPipelineError, type MappedFailure } from '@/lib/api';
import {
  FAIL_CODES,
  STAGES,
  STEP,
  initialStepStatus,
  type Stage,
  type StepKey,
  type StepStatus,
} from '@/lib/constants';
import { fetchConfig } from '@/lib/env';
import {
  ExtractError,
  PARSER_VERSION,
  extractFromHtml,
  extractFromPlainText,
  sha256,
  type ExtractedDocument,
} from '@/lib/extract';
import { urlHash } from '@/lib/hash';
import { guardedFetch } from '@/lib/ssrf';
import { normalizeUrl } from '@/lib/url';

/* ==========================================================================
   步骤记录
   ========================================================================== */

interface StepRecorder {
  traceId: string;
  start(step: StepKey): void;
  ok(step: StepKey): Promise<void>;
  fail(step: StepKey, code: string, message: string): Promise<void>;
  skip(step: StepKey, reason: string): Promise<void>;
}

/**
 * 每个步骤写一条 job 记录。
 * attempt 从既有记录数推导 —— 重试第 3 次就是 attempt=3，
 * 这样「这一步试了几次才成」可以直接从库里查出来。
 */
function createRecorder(cardId: string, traceId: string): StepRecorder {
  const startedAt = new Map<StepKey, number>();

  async function write(
    step: StepKey,
    status: string,
    errorCode: string | null,
    errorMessage: string | null,
  ): Promise<void> {
    const prior = await db
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .where(and(eq(processingJobs.cardId, cardId), eq(processingJobs.step, step)));

    const began = startedAt.get(step);
    await db.insert(processingJobs).values({
      cardId,
      step,
      status,
      attempt: prior.length + 1,
      errorCode,
      errorMessage,
      traceId,
      startedAt: began ? new Date(began) : new Date(),
      finishedAt: new Date(),
      durationMs: began ? Date.now() - began : 0,
    });
  }

  return {
    traceId,
    start(step) {
      startedAt.set(step, Date.now());
    },
    async ok(step) {
      await write(step, STEP.OK, null, null);
    },
    async fail(step, code, message) {
      await write(step, STEP.FAIL, code, message);
    },
    async skip(step, reason) {
      await write(step, STEP.SKIPPED, null, reason);
    },
  };
}

/* ==========================================================================
   创建卡片
   ========================================================================== */

export interface CreateCardResult {
  cardId: string;
  /** 命中用户内去重，只刷新了保存时间 */
  duplicated: boolean;
  /** 命中的是回收站里的卡片，已恢复 */
  restoredFromTrash: boolean;
  url: string;
  site: string;
}

export class NormalizeError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'NormalizeError';
  }
}

/**
 * 创建卡片记录，立即返回 cardId。
 *
 * 这个函数刻意只做「写一行」这一件事，不做任何网络请求 ——
 * 用户体验要求 1 秒内反馈（§4.2 理由 2），任何 IO 都会威胁这个目标。
 * 抓取由后续 POST /api/cards/[id]/fetch 承担。
 */
export async function createCard(userId: string, rawInput: string): Promise<CreateCardResult> {
  const norm = normalizeUrl(rawInput);
  if (!norm.ok) {
    throw new NormalizeError(norm.reason, norm.code);
  }

  const hash = urlHash(norm.url);

  /* 用户内去重（PRD 7.1）。
     ★ 查询必须包含回收站里的卡片 ★
     唯一索引是 (userId, urlHash)，不带 deletedAt 条件 —— 这是刻意的，
     否则同一个链接会在库里留下多行「已删除」记录。
     但如果这里只查未删除的，就会走新建分支然后撞唯一索引，
     表现为「删掉一张卡片后，同一个链接再也存不进来了」。
     正确行为是：命中回收站里的 → 恢复它。 */
  const existing = await db
    .select({ id: sourceCards.id, deletedAt: sourceCards.deletedAt })
    .from(sourceCards)
    .where(and(eq(sourceCards.userId, userId), eq(sourceCards.urlHash, hash)))
    .limit(1);

  const found = existing[0];
  if (found) {
    const wasDeleted = found.deletedAt !== null;
    await db
      .update(sourceCards)
      .set({
        // 从回收站恢复
        deletedAt: null,
        // 刷新保存时间并置顶
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(sourceCards.id, found.id));

    return {
      cardId: found.id,
      duplicated: !wasDeleted,
      restoredFromTrash: wasDeleted,
      url: norm.url,
      site: norm.site,
    };
  }

  // 元数据步骤此刻就完成了 —— URL 与站点是从输入直接得到的事实
  const stepStatus: StepStatus = { ...initialStepStatus(), meta: STEP.OK, parse: STEP.PENDING };

  const inserted = await db
    .insert(sourceCards)
    .values({
      userId,
      rawUrl: norm.raw,
      url: norm.url,
      urlHash: hash,
      site: norm.site,
      // 标题留空 —— 它必须来自网页解析，不能从 URL 猜
      title: '',
      stage: STAGES.PARSING,
      stepStatus,
      stageNote: '正在抓取正文',
    })
    .returning({ id: sourceCards.id });

  const cardId = inserted[0]!.id;
  const recorder = createRecorder(cardId, randomUUID());
  recorder.start('meta');
  await recorder.ok('meta');

  return {
    cardId,
    duplicated: false,
    restoredFromTrash: false,
    url: norm.url,
    site: norm.site,
  };
}

/* ==========================================================================
   抓取与解析
   ========================================================================== */

export interface FetchStepResult {
  stage: Stage;
  stepStatus: StepStatus;
  title: string;
  contentLength: number;
  chunkCount: number;
  /** ok | incomplete | failed */
  parseStatus: string;
  httpStatus: number | null;
  durationMs: number;
  redirectChain: string[];
  /** 每一跳实际连接的 IP，安全审计用。失败时可能为空。 */
  resolvedIps?: string[];
  failure: MappedFailure | null;
  /** 下一步该调哪个端点。null 表示链路到此为止。 */
  nextStep: 'analyze' | null;
}

/**
 * 执行抓取 + 正文解析 + 快照，写库。
 *
 * 重试语义：本函数是幂等的 —— 会先清掉该卡片旧的正文、段落与快照再重写。
 * 不清理的话重试会留下两套段落，evidence_chunk_id 就指向不明确的段落了。
 */
export async function runFetchStep(cardId: string): Promise<FetchStepResult> {
  const cfg = fetchConfig();
  const rows = await db
    .select({
      id: sourceCards.id,
      url: sourceCards.url,
      site: sourceCards.site,
      stepStatus: sourceCards.stepStatus,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, cardId))
    .limit(1);

  const card = rows[0];
  if (!card) throw new Error('卡片不存在');

  const recorder = createRecorder(cardId, randomUUID());
  const stepStatus: StepStatus = { ...card.stepStatus, parse: STEP.RUNNING };
  await db
    .update(sourceCards)
    .set({ stage: STAGES.PARSING, stepStatus, stageNote: '正在抓取正文', updatedAt: new Date() })
    .where(eq(sourceCards.id, cardId));

  // 幂等：清掉旧的解析产物
  await clearParsedArtifacts(cardId);

  recorder.start('parse');

  let doc: ExtractedDocument;
  let httpStatus: number | null = null;
  let redirectChain: string[] = [card.url];
  let durationMs = 0;
  let resolvedIps: string[] = [];

  try {
    const res = await guardedFetch(card.url, {
      timeoutMs: cfg.timeoutMs,
      maxRedirects: cfg.maxRedirects,
    });
    httpStatus = res.httpStatus;
    redirectChain = res.redirectChain;
    durationMs = res.durationMs;
    resolvedIps = res.resolvedIps;
    doc = extractFromHtml(res.html, res.finalUrl);
  } catch (error) {
    const failure = mapPipelineError(error);
    return await persistFailure({
      cardId,
      recorder,
      stepStatus,
      failure,
      httpStatus,
      redirectChain,
      durationMs,
      // 抓取阶段就失败了，没有正文可留
      doc: null,
    });
  }

  // 正文过短 → 标「解析不完整」。
  // ★ 绝不用模型生成内容冒充原文 ★ —— 已抓到的部分照实保留，缺的就是缺的。
  if (doc.contentLength < cfg.minContentLength) {
    const failure = mapPipelineError(
      new ExtractError(
        `正文仅 ${doc.contentLength} 字，低于阈值 ${cfg.minContentLength}`,
        'readability_failed',
      ),
    );
    return await persistFailure({
      cardId,
      recorder,
      stepStatus,
      failure: {
        ...failure,
        failKey: 'TOO_SHORT',
        code: FAIL_CODES.TOO_SHORT.code,
        label: FAIL_CODES.TOO_SHORT.label,
        message: FAIL_CODES.TOO_SHORT.desc,
        retryable: FAIL_CODES.TOO_SHORT.retryable,
        detail: `正文仅 ${doc.contentLength} 字，低于阈值 ${cfg.minContentLength}`,
      },
      httpStatus,
      redirectChain,
      durationMs,
      // 关键：抓到的这一点正文仍然入库，用户可以看到「已保留」的部分
      doc,
    });
  }

  await recorder.ok('parse');

  // 写正文、段落、快照
  await persistDocument({
    cardId,
    doc,
    parseStatus: 'ok',
    fetchMethod: 'http',
    httpStatus,
    redirectChain,
    durationMs,
    errorCode: null,
  });

  recorder.start('snapshot');
  if (doc.contentHtml) {
    await recorder.ok('snapshot');
  } else {
    // 没有可存的 HTML 就如实标 skipped，不假装成功
    await recorder.skip('snapshot', 'Readability 未产出可存的正文 HTML');
  }

  const aiConfigured = (process.env.AI_API_KEY ?? '').trim() !== '';
  const nextStepStatus: StepStatus = {
    ...stepStatus,
    parse: STEP.OK,
    snapshot: doc.contentHtml ? STEP.OK : STEP.SKIPPED,
    ai: aiConfigured ? STEP.PENDING : STEP.SKIPPED,
    knowledge: aiConfigured ? STEP.PENDING : STEP.SKIPPED,
  };

  // AI 未配置时不把卡片挂在「处理中」假装还在跑 —— 那是骗人的进度条。
  // 如实标成完成，并在 stageNote 里说明 AI 未配置。
  const stage: Stage = aiConfigured ? STAGES.AI : STAGES.DONE;
  const stageNote = aiConfigured ? '正在生成摘要与标签' : '正文已抓取 · AI 未配置';

  if (!aiConfigured) {
    recorder.start('ai');
    await recorder.skip('ai', '未配置 AI_API_KEY');
    recorder.start('knowledge');
    await recorder.skip('knowledge', '未配置 AI_API_KEY');
  }

  await db
    .update(sourceCards)
    .set({
      title: doc.title || card.url,
      stage,
      stepStatus: nextStepStatus,
      stageNote,
      failReason: null,
      failDetail: null,
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, cardId));

  return {
    stage,
    stepStatus: nextStepStatus,
    title: doc.title,
    contentLength: doc.contentLength,
    chunkCount: doc.chunks.length,
    parseStatus: 'ok',
    httpStatus,
    durationMs,
    redirectChain,
    resolvedIps,
    failure: null,
    nextStep: aiConfigured ? 'analyze' : null,
  };
}

/* ==========================================================================
   手工粘贴正文兜底
   ========================================================================== */

export interface ManualTextResult {
  stage: Stage;
  stepStatus: StepStatus;
  contentLength: number;
  chunkCount: number;
  nextStep: 'analyze' | null;
}

export class ManualTextTooShortError extends Error {
  constructor(
    readonly length: number,
    readonly min: number,
  ) {
    super(`正文需不少于 ${min} 字，当前 ${length} 字，否则会被标记为「解析不完整」`);
    this.name = 'ManualTextTooShortError';
  }
}

/**
 * 用户手工粘贴正文（PRD 7.2 允许的降级路径）。
 *
 * 走与抓取完全相同的切块与快照逻辑，保证证据引用行为一致 ——
 * 手工正文的要点同样要能点回 ¶n。
 * fetchMethod 记为 'manual'，来源方式可审计：用户需要知道哪些卡片的正文
 * 不是系统抓来的。
 */
export async function submitManualText(
  cardId: string,
  text: string,
  fallbackTitle?: string,
): Promise<ManualTextResult> {
  const cfg = fetchConfig();
  const rows = await db
    .select({
      id: sourceCards.id,
      url: sourceCards.url,
      title: sourceCards.title,
      stepStatus: sourceCards.stepStatus,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, cardId))
    .limit(1);

  const card = rows[0];
  if (!card) throw new Error('卡片不存在');

  const trimmed = text.trim();
  if (trimmed.length < cfg.minContentLength) {
    throw new ManualTextTooShortError(trimmed.length, cfg.minContentLength);
  }

  const title = (fallbackTitle ?? '').trim() || card.title || card.url;
  const doc = extractFromPlainText(trimmed, title);

  await clearParsedArtifacts(cardId);

  const recorder = createRecorder(cardId, randomUUID());
  recorder.start('parse');
  await recorder.ok('parse');

  await persistDocument({
    cardId,
    doc,
    parseStatus: 'ok',
    fetchMethod: 'manual',
    httpStatus: null,
    redirectChain: [],
    durationMs: 0,
    errorCode: null,
  });

  recorder.start('snapshot');
  await recorder.ok('snapshot');

  const aiConfigured = (process.env.AI_API_KEY ?? '').trim() !== '';
  const stepStatus: StepStatus = {
    ...card.stepStatus,
    parse: STEP.OK,
    snapshot: STEP.OK,
    ai: aiConfigured ? STEP.PENDING : STEP.SKIPPED,
    knowledge: aiConfigured ? STEP.PENDING : STEP.SKIPPED,
  };

  if (!aiConfigured) {
    recorder.start('ai');
    await recorder.skip('ai', '未配置 AI_API_KEY');
    recorder.start('knowledge');
    await recorder.skip('knowledge', '未配置 AI_API_KEY');
  }

  await db
    .update(sourceCards)
    .set({
      title,
      stage: aiConfigured ? STAGES.AI : STAGES.DONE,
      stepStatus,
      stageNote: aiConfigured ? '正在基于人工正文生成摘要' : '人工正文已保存 · AI 未配置',
      failReason: null,
      failDetail: null,
      isManualText: true,
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, cardId));

  return {
    stage: aiConfigured ? STAGES.AI : STAGES.DONE,
    stepStatus,
    contentLength: doc.contentLength,
    chunkCount: doc.chunks.length,
    nextStep: aiConfigured ? 'analyze' : null,
  };
}

/* ==========================================================================
   内部工具
   ========================================================================== */

/** 清掉一张卡片的解析产物，让重试幂等。 */
async function clearParsedArtifacts(cardId: string): Promise<void> {
  // content_chunks 对 parsed_contents 有级联，删父即可；快照单独删
  await db.delete(parsedContents).where(eq(parsedContents.cardId, cardId));
  await db.delete(contentChunks).where(eq(contentChunks.cardId, cardId));
  await db.delete(snapshots).where(eq(snapshots.cardId, cardId));
}

async function persistDocument(args: {
  cardId: string;
  doc: ExtractedDocument;
  parseStatus: string;
  fetchMethod: string;
  httpStatus: number | null;
  redirectChain: string[];
  durationMs: number;
  errorCode: string | null;
}): Promise<void> {
  const { cardId, doc } = args;

  const inserted = await db
    .insert(parsedContents)
    .values({
      cardId,
      title: doc.title,
      byline: doc.byline,
      excerpt: doc.excerpt,
      lang: doc.lang,
      textContent: doc.textContent,
      contentLength: doc.contentLength,
      contentHash: doc.contentHash,
      parserVersion: PARSER_VERSION,
      parseStatus: args.parseStatus,
      errorCode: args.errorCode,
      fetchMethod: args.fetchMethod,
      httpStatus: args.httpStatus,
      redirectChain: args.redirectChain,
      fetchDurationMs: args.durationMs,
    })
    .returning({ id: parsedContents.id });

  const parsedId = inserted[0]!.id;

  if (doc.chunks.length > 0) {
    await db.insert(contentChunks).values(
      doc.chunks.map((chunk) => ({
        cardId,
        parsedContentId: parsedId,
        chunkIndex: chunk.index,
        text: chunk.text,
        charCount: chunk.charCount,
      })),
    );
  }

  if (doc.contentHtml) {
    await db.insert(snapshots).values({
      cardId,
      type: 'reader_html',
      version: 1,
      contentHash: sha256(doc.contentHtml),
      content: doc.contentHtml,
      byteSize: Buffer.byteLength(doc.contentHtml, 'utf8'),
    });
  }
}

/**
 * 失败时的落库。
 * 重点是「保留已获得字段」：即使正文没拿到，HTTP 状态、重定向链、耗时
 * 以及可能抓到的部分正文都要入库，否则界面上的「已保留」栏就是空话。
 */
async function persistFailure(args: {
  cardId: string;
  recorder: StepRecorder;
  stepStatus: StepStatus;
  failure: MappedFailure;
  httpStatus: number | null;
  redirectChain: string[];
  durationMs: number;
  doc: ExtractedDocument | null;
}): Promise<FetchStepResult> {
  const { cardId, recorder, failure, doc } = args;

  await recorder.fail('parse', failure.code, failure.detail);

  const parseStatus = doc ? 'incomplete' : 'failed';

  await persistDocument({
    cardId,
    doc:
      doc ??
      // 没抓到正文也要写一行 parsed_contents —— 它承载 HTTP 状态、重定向链、耗时
      {
        title: '',
        byline: null,
        excerpt: null,
        lang: null,
        textContent: '',
        contentHtml: '',
        contentLength: 0,
        contentHash: '',
        chunks: [],
      },
    parseStatus,
    fetchMethod: 'http',
    httpStatus: args.httpStatus,
    redirectChain: args.redirectChain,
    durationMs: args.durationMs,
    errorCode: failure.code,
  });

  // 快照：抓到 HTML 就算可留存，否则如实标 skipped
  recorder.start('snapshot');
  if (doc?.contentHtml) {
    await recorder.ok('snapshot');
  } else {
    await recorder.skip('snapshot', '未取得可存的正文 HTML');
  }

  // AI 与知识入库跳过，但它们是 skipped 而非 fail ——
  // 「因为上游没数据所以没跑」和「跑了但失败了」是两件事，混为一谈会误导排查。
  recorder.start('ai');
  await recorder.skip('ai', `上游步骤失败：${failure.code}`);
  recorder.start('knowledge');
  await recorder.skip('knowledge', `上游步骤失败：${failure.code}`);

  const stepStatus: StepStatus = {
    ...args.stepStatus,
    parse: STEP.FAIL,
    snapshot: doc?.contentHtml ? STEP.OK : STEP.SKIPPED,
    ai: STEP.SKIPPED,
    knowledge: STEP.SKIPPED,
  };

  await db
    .update(sourceCards)
    .set({
      // 失败时标题也可能已经拿到（部分抓到的页面），有就存
      ...(doc?.title ? { title: doc.title } : {}),
      stage: STAGES.FAILED,
      stepStatus,
      stageNote: failure.label,
      failReason: failure.code,
      failDetail: failure.detail,
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, cardId));

  return {
    stage: STAGES.FAILED,
    stepStatus,
    title: doc?.title ?? '',
    contentLength: doc?.contentLength ?? 0,
    chunkCount: doc?.chunks.length ?? 0,
    parseStatus,
    httpStatus: args.httpStatus,
    durationMs: args.durationMs,
    redirectChain: args.redirectChain,
    failure,
    nextStep: null,
  };
}
