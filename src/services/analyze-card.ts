/**
 * AI 分析 · 三个独立任务
 * ===========================================================================
 * ★ 禁止用一个超长 Prompt 干完所有事 ★（klipp-spec.md §4）
 *
 * 拆成三个的理由不是洁癖：
 *   - 三件事的失败模式完全不同。摘要失败是「证据不足」，分类失败是
 *     「候选类别都不匹配」，标签失败是「没有可复用的既有标签」。
 *     合成一个 Prompt 后，任一项出问题会污染另外两项的输出。
 *   - 三件事的模型要求不同（spec §4.1）：摘要要长文本理解，
 *     分类与标签要低延迟低成本。拆开才有分别路由的可能。
 *   - 可独立重试。用户改了类别后只需重跑标签，不必重新生成摘要。
 *
 * ★ 每条结论必须携带原文依据 ★（§3 产品判断第 1 条）
 * 要点带 evidence_chunk_id，写库前会校验该段落真实存在。
 * 证据不足时返回「不足以总结」，绝不补写事实。
 */

import { and, asc, eq, inArray } from 'drizzle-orm';

import { db } from '@/db';
import {
  aiFeedbacks,
  cardTags,
  categories,
  contentChunks,
  knowledgeBases,
  knowledgeBlocks,
  processingJobs,
  sourceCards,
  tags,
} from '@/db/schema';
import { AiSchemaError, callStructured, type CallResult } from '@/lib/ai';
import {
  CONF_THRESHOLD,
  STAGES,
  STEP,
  TAG_KINDS,
  routeByConfidence,
  type Stage,
  type StepStatus,
  type TagKind,
} from '@/lib/constants';

/** Prompt 版本号。改 Prompt 必须递增，否则 ai_feedbacks 里的数据无法分段统计。 */
export const PROMPT_VERSIONS = {
  summarize: 'summarize-v1',
  category: 'category-v1',
  tags: 'tags-v1',
} as const;

/* ==========================================================================
   任务一：摘要与要点
   ========================================================================== */

const SUMMARIZE_SYSTEM = `你是一个技术内容摘要助手。你的任务是把一篇文章的正文压缩成结构化摘要。

正文已按段落编号，形如 [¶3]。

硬性要求：
- 一句话摘要不超过 60 个汉字，必须是完整的陈述句，说清「这篇文章的核心论断是什么」。
- 核心摘要 100 到 250 字，说明论断成立的条件与依据，不要复述标题。
- 干货要点 3 到 7 条。每条必须是一个可独立成立的结论，不是话题标签。
- 每条要点必须标注它的依据在哪个段落（evidence_chunk_id），并摘录该段落中支撑这条结论的原文片段（evidence_quote）。
- evidence_chunk_id 只填数字，例如 "3"，不要带 ¶ 符号。
- evidence_quote 必须是正文中的连续文本，不要改写、不要拼接不相邻的句子。
- 若正文内容不足以提炼出至少 3 条结论，把 insufficient 设为 true，并在 insufficient_reason 里说明缺什么。此时其余字段留空。
- 不要为了凑数而输出正文没有明确表达的内容。宁可少写一条，也不要推断。
- 严格按下面给定的 JSON 字段名输出，不要输出任何额外文字。

输出 JSON 格式（★ 字段名必须完全照抄，不要改名、不要翻译、不要增删 ★）：
{
  "insufficient": false,
  "insufficient_reason": null,
  "summary_short": "一句话摘要，不超过 60 个汉字",
  "summary_full": "核心摘要，100 到 250 字",
  "points": [
    {
      "text": "一条可独立成立的结论",
      "evidence_chunk_id": "3",
      "evidence_quote": "支撑这条结论的正文原文片段，必须是连续文本"
    }
  ]
}`;

const SUMMARIZE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['insufficient', 'insufficient_reason', 'summary_short', 'summary_full', 'points'],
  properties: {
    insufficient: { type: 'boolean' },
    insufficient_reason: { type: ['string', 'null'] },
    summary_short: { type: 'string' },
    summary_full: { type: 'string' },
    points: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'evidence_chunk_id', 'evidence_quote'],
        properties: {
          text: { type: 'string' },
          evidence_chunk_id: { type: 'string' },
          evidence_quote: { type: 'string' },
        },
      },
    },
  },
} as const;

export interface SummarizeOutput {
  insufficient: boolean;
  insufficientReason: string | null;
  summaryShort: string;
  summaryFull: string;
  points: Array<{ text: string; evidenceChunkId: string; evidenceQuote: string }>;
}

/**
 * 把模型给的段落号归一成纯数字字符串。
 *
 * 实测 DeepSeek 会写成 "¶1"，也见过 "第3段" 与数字类型。
 * 这些都是无损差异 —— 剥掉装饰后语义完全一致，所以在校验层修正，
 * 而不是抛回给模型重试。重试要花一次调用的钱和几秒延迟，
 * 而这里一行正则就能解决。
 *
 * 导出以便单测直接覆盖。
 */
export function normalizeChunkId(raw: unknown): string {
  if (typeof raw === 'number' && Number.isInteger(raw)) return String(raw);
  if (typeof raw !== 'string') return '';
  const m = /\d+/.exec(raw);
  return m ? m[0] : '';
}

/**
 * 校验摘要输出。
 * 导出以便单测直接覆盖 —— 这里的每条规则都对应一条产品约束，
 * 通过 mock 模型来间接测它们会让测试意图变得模糊。
 */
export function validateSummarize(
  parsed: unknown,
  validChunkIds: Set<string>,
): { ok: true; value: SummarizeOutput } | { ok: false; error: string } {
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: '输出不是对象' };
  }
  const o = parsed as Record<string, unknown>;

  const insufficient = o.insufficient === true;
  if (insufficient) {
    return {
      ok: true,
      value: {
        insufficient: true,
        insufficientReason:
          typeof o.insufficient_reason === 'string' && o.insufficient_reason.trim() !== ''
            ? o.insufficient_reason.trim()
            : '正文证据不足，不足以总结',
        summaryShort: '',
        summaryFull: '',
        points: [],
      },
    };
  }

  const short = typeof o.summary_short === 'string' ? o.summary_short.trim() : '';
  if (short === '') return { ok: false, error: 'summary_short 为空' };
  // 60 汉字是产品约束（卡片上只有一行位置），留 10% 容差避免为标点反复重试
  if (short.length > 66) {
    return { ok: false, error: `summary_short 长度 ${short.length}，超过 60 字上限` };
  }

  const full = typeof o.summary_full === 'string' ? o.summary_full.trim() : '';
  if (full === '') return { ok: false, error: 'summary_full 为空' };

  if (!Array.isArray(o.points)) return { ok: false, error: 'points 不是数组' };
  if (o.points.length < 3) {
    return {
      ok: false,
      error: `points 只有 ${o.points.length} 条，不足 3 条。若正文确实不足，请把 insufficient 设为 true`,
    };
  }

  const points: SummarizeOutput['points'] = [];
  for (const [i, raw] of o.points.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, error: `points[${i}] 不是对象` };
    }
    const p = raw as Record<string, unknown>;
    const text = typeof p.text === 'string' ? p.text.trim() : '';
    /* 模型常把段落号写成 "¶3" 或 "第3段" 而不是 "3"。
       这是无损修正 —— 剥掉装饰字符后语义完全一致，
       为它浪费一次重试（一次调用的钱与时间）不值得。 */
    const chunkId = normalizeChunkId(p.evidence_chunk_id);
    const quote = typeof p.evidence_quote === 'string' ? p.evidence_quote.trim() : '';

    if (text === '') return { ok: false, error: `points[${i}].text 为空` };
    if (quote === '') return { ok: false, error: `points[${i}].evidence_quote 为空` };
    // ★ 段落号必须真实存在 ★ 编出一个不存在的 ¶99 就等于引用不可核验
    if (!validChunkIds.has(chunkId)) {
      return {
        ok: false,
        error: `points[${i}].evidence_chunk_id="${String(p.evidence_chunk_id)}" 不在正文段落编号范围内（有效范围 1-${validChunkIds.size}，只填数字不要带 ¶）`,
      };
    }
    points.push({ text, evidenceChunkId: chunkId, evidenceQuote: quote });
  }

  if (points.length > 7) points.length = 7;

  return {
    ok: true,
    value: {
      insufficient: false,
      insufficientReason: null,
      summaryShort: short,
      summaryFull: full,
      points,
    },
  };
}

/* ==========================================================================
   任务二：类别推荐
   ========================================================================== */

const CATEGORY_SYSTEM = `你是一个内容归类助手。你的任务是把一篇文章归入用户已有的某个类别。

硬性要求：
- 只能从给定的候选类别中选择，不要发明新类别。
- 为每个候选类别给出置信度与理由，按置信度从高到低排列。
- 置信度是这些候选之间的相对分配，全部候选的置信度之和应接近 1。
- ★ 理由必须具体 ★：指出正文中的哪些内容与该类别的哪些既有知识相关。
  「内容相关」「主题匹配」「比较契合」这类空话不合格，会被判为无效输出。
- 若正文主题与所有候选类别都相距较远，把最高置信度压到 0.5 以下，
  并在 suggest_new_category 里给出你认为合适的新类别名（用户会自己决定要不要新建）。
- 严格按下面给定的 JSON 字段名输出，不要输出任何额外文字。

输出 JSON 格式（★ 字段名必须完全照抄，不要改名、不要翻译、不要增删 ★）：
{
  "candidates": [
    {
      "category_id": "必须是候选类别中给出的 id 原文",
      "confidence": 0.86,
      "why": "具体理由：指出正文中的哪些内容与该类别的哪些既有知识相关"
    }
  ],
  "suggest_new_category": null
}`;

const CATEGORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates', 'suggest_new_category'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category_id', 'confidence', 'why'],
        properties: {
          category_id: { type: 'string' },
          confidence: { type: 'number' },
          why: { type: 'string' },
        },
      },
    },
    suggest_new_category: { type: ['string', 'null'] },
  },
} as const;

export interface CategoryOutput {
  candidates: Array<{ categoryId: string; confidence: number; why: string }>;
  suggestNewCategory: string | null;
}

/** 空话黑名单。理由必须具体，否则「候选各带具体理由」这条验收标准就是空的。 */
export const VAGUE_REASONS = [
  '内容相关',
  '主题相关',
  '主题匹配',
  '比较契合',
  '比较相关',
  '相关性高',
  '符合该类别',
  '属于该类别',
  '与该类别相关',
];

export function validateCategory(
  parsed: unknown,
  validCategoryIds: Set<string>,
): { ok: true; value: CategoryOutput } | { ok: false; error: string } {
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: '输出不是对象' };
  }
  const o = parsed as Record<string, unknown>;
  if (!Array.isArray(o.candidates) || o.candidates.length === 0) {
    return { ok: false, error: 'candidates 为空' };
  }

  const candidates: CategoryOutput['candidates'] = [];
  for (const [i, raw] of o.candidates.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, error: `candidates[${i}] 不是对象` };
    }
    const c = raw as Record<string, unknown>;
    const id = typeof c.category_id === 'string' ? c.category_id.trim() : '';
    const conf = typeof c.confidence === 'number' ? c.confidence : Number.NaN;
    const why = typeof c.why === 'string' ? c.why.trim() : '';

    if (!validCategoryIds.has(id)) {
      return {
        ok: false,
        error: `candidates[${i}].category_id="${id}" 不在给定的候选类别中`,
      };
    }
    if (!Number.isFinite(conf) || conf < 0 || conf > 1) {
      return { ok: false, error: `candidates[${i}].confidence 必须是 0 到 1 的数字` };
    }
    if (why.length < 15) {
      return {
        ok: false,
        error: `candidates[${i}].why 只有 ${why.length} 字，太笼统。请指出正文中的哪些内容与该类别的哪些既有知识相关`,
      };
    }
    const normalized = why.replace(/[\s。，、；：]/g, '');
    if (VAGUE_REASONS.some((v) => normalized === v.replace(/[\s。，、；：]/g, ''))) {
      return {
        ok: false,
        error: `candidates[${i}].why 是空话（"${why}"）。请指出具体依据`,
      };
    }
    candidates.push({ categoryId: id, confidence: conf, why });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);

  return {
    ok: true,
    value: {
      candidates,
      suggestNewCategory:
        typeof o.suggest_new_category === 'string' && o.suggest_new_category.trim() !== ''
          ? o.suggest_new_category.trim()
          : null,
    },
  };
}

/* ==========================================================================
   任务三：三类标签
   ========================================================================== */

const TAGS_SYSTEM = `你是一个标签生成助手。你的任务是为一篇文章生成三类标签。

三类标签的定义（不要混用）：
- topic 主题对象：文章讨论的技术对象或概念，例如「KV Cache」「长上下文」「Agent 编排」。
- form 知识形态：内容的性质，例如「论文」「方法论」「案例」「数据」「观点」「工具」。
- use 使用场景：这条知识将来会在什么场合被用到，例如「方案评审」「面试准备」「产品设计」「投递决策」。

硬性要求：
- ★ 优先复用给定的已有标签 ★。已有标签里有语义相同的，直接用原词，不要造近义词。
  例如已有「长上下文」就不要新造「超长上下文」。
- 每类 1 到 3 个，总数不超过 7 个。
- topic 至少 1 个，form 恰好 1 个，use 至少 1 个。
- 标签是名词或名词短语，不超过 12 个字，不要带标点。
- 标签必须与目标类别的语境一致 —— 同一篇文章归入不同类别时，标签重点可以不同。
- 严格按下面给定的 JSON 字段名输出，不要输出任何额外文字。

输出 JSON 格式（★ 字段名必须完全照抄，不要改名、不要翻译、不要增删 ★）：
{
  "topic": ["主题对象标签"],
  "form": ["知识形态标签"],
  "use": ["使用场景标签"]
}`;

const TAGS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['topic', 'form', 'use'],
  properties: {
    topic: { type: 'array', items: { type: 'string' } },
    form: { type: 'array', items: { type: 'string' } },
    use: { type: 'array', items: { type: 'string' } },
  },
} as const;

export type TagsOutput = Record<TagKind, string[]>;

export function validateTags(
  parsed: unknown,
): { ok: true; value: TagsOutput } | { ok: false; error: string } {
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: '输出不是对象' };
  }
  const o = parsed as Record<string, unknown>;
  const out: TagsOutput = { topic: [], form: [], use: [] };

  for (const kind of TAG_KINDS) {
    const raw = o[kind];
    if (!Array.isArray(raw)) return { ok: false, error: `${kind} 不是数组` };
    const cleaned = raw
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim().replace(/[，。、；：!?！？]/g, ''))
      .filter((v) => v !== '' && v.length <= 12);
    if (cleaned.length === 0) {
      return { ok: false, error: `${kind} 为空，该类至少需要 1 个标签` };
    }
    out[kind] = [...new Set(cleaned)].slice(0, 3);
  }

  // form 恰好 1 个 —— 一篇内容的形态是唯一的，多个说明模型没想清楚
  out.form = out.form.slice(0, 1);

  return { ok: true, value: out };
}

/* ==========================================================================
   编排
   ========================================================================== */

export interface AnalyzeResult {
  stage: Stage;
  stepStatus: StepStatus;
  summaryShort: string;
  summaryFull: string;
  points: Array<{ text: string; evidenceChunkIndex: number; evidenceQuote: string }>;
  insufficient: boolean;
  insufficientReason: string | null;
  categoryId: string | null;
  categoryConf: number;
  categoryPendingReview: boolean;
  categoryCandidates: Array<{ id: string; conf: number; why: string; name: string }> | null;
  route: 'auto_accept' | 'accept_pending_review' | 'need_user_choice';
  suggestNewCategory: string | null;
  tags: TagsOutput;
  nextStep: 'integrate' | null;
  /** 三个任务各自的可观测数据 */
  telemetry: Array<{
    task: string;
    latencyMs: number;
    retryCount: number;
    structuredMode: string;
    inputTokens: number | null;
    outputTokens: number | null;
  }>;
}

function normalizeTagName(name: string): string {
  return name.toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

/** 记录一次 AI 调用，构成质量反馈闭环（spec §3.1 的 AIFeedback）。 */
async function recordFeedback(
  cardId: string,
  taskType: string,
  promptVersion: string,
  result: CallResult<unknown>,
  finalOutput: unknown,
): Promise<void> {
  await db.insert(aiFeedbacks).values({
    cardId,
    taskType,
    model: result.model,
    promptVersion,
    structuredMode: result.structuredMode,
    originalOutput: result.raw as never,
    finalOutput: finalOutput as never,
    action: 'accepted',
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    latencyMs: result.latencyMs,
    retryCount: result.retryCount,
  });
}

/**
 * 记录一次失败的 AI 调用。
 *
 * ★ 失败比成功更值得记录 ★
 * 原先的实现里，校验失败会抛异常而 recordFeedback 根本执行不到 ——
 * 于是「产品跑不通」时库里一条线索都没有。这是个真实踩过的坑：
 * 三个案例连续失败，查 ai_feedbacks 却是空表，只能另写脚本重新抓一次
 * 模型输出才定位到根因（模型自己发明了字段名）。
 *
 * action 记 'rejected'，这样「AI 接受率」的分母才完整。
 */
async function recordFailure(
  cardId: string,
  taskType: string,
  promptVersion: string,
  error: unknown,
): Promise<void> {
  try {
    const isSchema = error instanceof AiSchemaError;
    await db.insert(aiFeedbacks).values({
      cardId,
      taskType,
      model: isSchema ? error.model || 'unknown' : 'unknown',
      promptVersion,
      structuredMode: isSchema ? error.structuredMode : 'unknown',
      // 原始输出是定位问题的唯一线索，务必留下
      originalOutput: isSchema ? ({ raw: error.rawOutput, errors: error.errors } as never) : null,
      finalOutput: null,
      action: 'rejected',
      inputTokens: isSchema ? error.usage.inputTokens : null,
      outputTokens: isSchema ? error.usage.outputTokens : null,
      latencyMs: null,
      retryCount: isSchema ? error.attempts : 0,
    });
  } catch {
    // 记录失败本身不该让主流程再失败一次 —— 那会掩盖真正的错误
  }
}

/**
 * 包一层：调用失败时先把诊断信息写进 ai_feedbacks 再把异常抛出去。
 * 抛出行为不变（上层的失败处理逻辑照旧），只是不再丢线索。
 */
async function withFailureRecord<T>(
  cardId: string,
  taskType: string,
  promptVersion: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    await recordFailure(cardId, taskType, promptVersion, error);
    throw error;
  }
}

/**
 * 执行 AI 分析：摘要 → 分类 → 标签。
 *
 * 顺序不能变：标签依赖分类结果（标签受类别语境约束），
 * 所以分类必须先出。摘要与分类之间无依赖，但摘要的输出会喂给分类
 * 作为上下文（比塞整篇正文便宜得多，也更聚焦）。
 */
export async function runAnalyzeStep(cardId: string): Promise<AnalyzeResult> {
  const cardRows = await db
    .select({
      id: sourceCards.id,
      userId: sourceCards.userId,
      url: sourceCards.url,
      site: sourceCards.site,
      title: sourceCards.title,
      stepStatus: sourceCards.stepStatus,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, cardId))
    .limit(1);

  const card = cardRows[0];
  if (!card) throw new Error('卡片不存在');

  const chunks = await db
    .select({ id: contentChunks.id, index: contentChunks.chunkIndex, text: contentChunks.text })
    .from(contentChunks)
    .where(eq(contentChunks.cardId, cardId))
    .orderBy(asc(contentChunks.chunkIndex));

  if (chunks.length === 0) {
    throw new Error('该卡片还没有正文段落，请先执行抓取步骤');
  }

  const stepStatus: StepStatus = { ...card.stepStatus, ai: STEP.RUNNING };
  await db
    .update(sourceCards)
    .set({ stage: STAGES.AI, stepStatus, stageNote: '正在生成摘要与标签', updatedAt: new Date() })
    .where(eq(sourceCards.id, cardId));

  const jobStart = Date.now();
  const telemetry: AnalyzeResult['telemetry'] = [];
  const validChunkIds = new Set(chunks.map((c) => String(c.index)));
  const chunkText = chunks.map((c) => `[¶${c.index}] ${c.text}`).join('\n\n');

  /* ---- 任务一：摘要 ------------------------------------------------- */
  const summarizeRes = await withFailureRecord(cardId, 'summarize_content', PROMPT_VERSIONS.summarize, () =>
    callStructured<SummarizeOutput>({
    systemPrompt: SUMMARIZE_SYSTEM,
    userPrompt: `标题：${card.title}
来源站点：${card.site}

正文（已按段落编号）：
${chunkText}`,
    jsonSchema: { name: 'summarize_content', schema: SUMMARIZE_SCHEMA },
    validate: (p) => validateSummarize(p, validChunkIds),
    stubValue: makeSummarizeStub(chunks),
  }));
  telemetry.push({
    task: 'summarize_content',
    latencyMs: summarizeRes.latencyMs,
    retryCount: summarizeRes.retryCount,
    structuredMode: summarizeRes.structuredMode,
    inputTokens: summarizeRes.usage.inputTokens,
    outputTokens: summarizeRes.usage.outputTokens,
  });
  await recordFeedback(cardId, 'summarize_content', PROMPT_VERSIONS.summarize, summarizeRes, summarizeRes.value);

  const summary = summarizeRes.value;

  /* ---- 任务二：分类 ------------------------------------------------- */
  const cats = await db
    .select({
      id: categories.id,
      name: categories.name,
      overview: knowledgeBases.currentVersionId,
    })
    .from(categories)
    .leftJoin(knowledgeBases, eq(knowledgeBases.categoryId, categories.id))
    .where(eq(categories.userId, card.userId))
    .orderBy(asc(categories.sortOrder));

  if (cats.length === 0) throw new Error('用户还没有任何类别');

  // 给每个类别附上它现有的知识块标题 —— 分类要看的是「和既有知识的关系」，
  // 光有类别名模型只能靠字面匹配，理由自然会流于空话
  const blockTitles = await db
    .select({ kbId: knowledgeBlocks.kbId, title: knowledgeBlocks.title })
    .from(knowledgeBlocks)
    .innerJoin(knowledgeBases, eq(knowledgeBlocks.kbId, knowledgeBases.id))
    .where(
      and(
        eq(knowledgeBases.userId, card.userId),
        eq(knowledgeBlocks.versionId, knowledgeBases.currentVersionId),
        eq(knowledgeBlocks.archived, false),
      ),
    );

  const titlesByKb = new Map<string, string[]>();
  for (const row of blockTitles) {
    const list = titlesByKb.get(row.kbId) ?? [];
    list.push(row.title);
    titlesByKb.set(row.kbId, list);
  }

  const categoryBlock = cats
    .map((c) => {
      const titles = titlesByKb.get(c.id) ?? [];
      const known = titles.length > 0 ? titles.map((t) => `    - ${t}`).join('\n') : '    （暂无知识条目）';
      return `- category_id: ${c.id}\n  名称：${c.name}\n  该类别已有的知识条目：\n${known}`;
    })
    .join('\n\n');

  const validCategoryIds = new Set(cats.map((c) => c.id));

  const categoryRes = await withFailureRecord(cardId, 'recommend_category', PROMPT_VERSIONS.category, () =>
    callStructured<CategoryOutput>({
    systemPrompt: CATEGORY_SYSTEM,
    userPrompt: `## 候选类别

${categoryBlock}

## 待归类的文章

标题：${card.title}
来源站点：${card.site}
一句话摘要：${summary.summaryShort || '（证据不足，未生成摘要）'}
核心摘要：${summary.summaryFull || '（证据不足，未生成摘要）'}
干货要点：
${summary.points.length > 0 ? summary.points.map((p) => `- ${p.text}`).join('\n') : '（无）'}`,
    jsonSchema: { name: 'recommend_category', schema: CATEGORY_SCHEMA },
    validate: (p) => validateCategory(p, validCategoryIds),
    stubValue: makeCategoryStub(cats),
  }));
  telemetry.push({
    task: 'recommend_category',
    latencyMs: categoryRes.latencyMs,
    retryCount: categoryRes.retryCount,
    structuredMode: categoryRes.structuredMode,
    inputTokens: categoryRes.usage.inputTokens,
    outputTokens: categoryRes.usage.outputTokens,
  });
  await recordFeedback(cardId, 'recommend_category', PROMPT_VERSIONS.category, categoryRes, categoryRes.value);

  const top = categoryRes.value.candidates[0]!;
  const route = routeByConfidence(top.confidence);

  /* ---- 任务三：标签 -------------------------------------------------
     只在类别已确定时生成。< 0.55 要等用户选类别，
     此时生成的标签会基于错误语境，等于白花一次调用。 */
  const targetCategoryId = route === 'need_user_choice' ? null : top.categoryId;

  let tagsOut: TagsOutput = { topic: [], form: [], use: [] };
  if (targetCategoryId) {
    tagsOut = await generateAndPersistTags({
      cardId,
      userId: card.userId,
      categoryId: targetCategoryId,
      categoryName: cats.find((c) => c.id === targetCategoryId)?.name ?? '',
      title: card.title,
      summaryShort: summary.summaryShort,
      points: summary.points.map((p) => p.text),
      confidence: top.confidence,
      telemetry,
    });
  }

  /* ---- 落库 ---------------------------------------------------------- */
  const chunkIndexById = new Map(chunks.map((c) => [String(c.index), c.index]));
  const points = summary.points.map((p) => ({
    text: p.text,
    evidenceChunkIndex: chunkIndexById.get(p.evidenceChunkId) ?? null,
    evidenceQuote: p.evidenceQuote,
  }));

  const nextStepStatus: StepStatus = {
    ...stepStatus,
    ai: STEP.OK,
    knowledge: route === 'need_user_choice' ? STEP.PENDING : STEP.PENDING,
  };

  const stage: Stage = route === 'need_user_choice' ? STAGES.UNCLASSIFIED : STAGES.AI;
  const stageNote = route === 'need_user_choice' ? '待分类确认' : '正在写入知识库';

  const candidatesForDb =
    route === 'need_user_choice'
      ? categoryRes.value.candidates.map((c) => ({ id: c.categoryId, conf: c.confidence, why: c.why }))
      : null;

  await db
    .update(sourceCards)
    .set({
      summaryShort: summary.insufficient
        ? `不足以总结：${summary.insufficientReason ?? '正文证据不足'}`
        : summary.summaryShort,
      summaryFull: summary.summaryFull,
      points,
      categoryId: targetCategoryId,
      categoryConf: top.confidence,
      categoryCandidates: candidatesForDb,
      categoryPendingReview: route === 'accept_pending_review',
      stage,
      stepStatus: nextStepStatus,
      stageNote,
      failReason: null,
      failDetail: null,
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, cardId));

  await db.insert(processingJobs).values({
    cardId,
    step: 'ai',
    status: STEP.OK,
    attempt: (
      await db
        .select({ id: processingJobs.id })
        .from(processingJobs)
        .where(and(eq(processingJobs.cardId, cardId), eq(processingJobs.step, 'ai')))
    ).length + 1,
    traceId: crypto.randomUUID(),
    startedAt: new Date(jobStart),
    finishedAt: new Date(),
    durationMs: Date.now() - jobStart,
  });

  return {
    stage,
    stepStatus: nextStepStatus,
    summaryShort: summary.summaryShort,
    summaryFull: summary.summaryFull,
    points: points.filter(
      (p): p is { text: string; evidenceChunkIndex: number; evidenceQuote: string } =>
        p.evidenceChunkIndex !== null,
    ),
    insufficient: summary.insufficient,
    insufficientReason: summary.insufficientReason,
    categoryId: targetCategoryId,
    categoryConf: top.confidence,
    categoryPendingReview: route === 'accept_pending_review',
    categoryCandidates:
      candidatesForDb?.map((c) => ({
        ...c,
        name: cats.find((x) => x.id === c.id)?.name ?? c.id,
      })) ?? null,
    route,
    suggestNewCategory: categoryRes.value.suggestNewCategory,
    tags: tagsOut,
    // 待分类确认时不进知识库 —— 类别没定，判定对象就没定
    nextStep: route === 'need_user_choice' ? null : 'integrate',
    telemetry,
  };
}

/**
 * 生成三类标签并落库。
 *
 * 单独抽出来是因为它要被复用：用户改类别后必须基于新类别重新生成标签
 * （klipp-spec.md §2.2），那条路径不需要重跑摘要与分类。
 */
export async function generateAndPersistTags(args: {
  cardId: string;
  userId: string;
  categoryId: string;
  categoryName: string;
  title: string;
  summaryShort: string;
  points: string[];
  confidence: number;
  telemetry?: AnalyzeResult['telemetry'];
}): Promise<TagsOutput> {
  // 已有标签作为复用候选。优先给同类别下用过的，其次全库的 ——
  // 同义词泛滥会让筛选功能失效（「长上下文」与「超长上下文」变成两个筛选项）
  const existing = await db
    .select({ kind: tags.kind, name: tags.name })
    .from(tags)
    .where(eq(tags.userId, args.userId));

  const byKind: Record<TagKind, string[]> = { topic: [], form: [], use: [] };
  for (const t of existing) byKind[t.kind].push(t.name);

  const existingBlock = TAG_KINDS.map(
    (k) => `- ${k}：${byKind[k].length > 0 ? byKind[k].join('、') : '（暂无）'}`,
  ).join('\n');

  const res = await withFailureRecord(args.cardId, 'generate_typed_tags', PROMPT_VERSIONS.tags, () =>
    callStructured<TagsOutput>({
    systemPrompt: TAGS_SYSTEM,
    userPrompt: `## 目标类别

${args.categoryName}

## 该用户已有的标签（优先复用）

${existingBlock}

## 待打标签的文章

标题：${args.title}
一句话摘要：${args.summaryShort || '（无）'}
干货要点：
${args.points.length > 0 ? args.points.map((p) => `- ${p}`).join('\n') : '（无）'}`,
    jsonSchema: { name: 'generate_typed_tags', schema: TAGS_SCHEMA },
    validate: validateTags,
    stubValue: makeTagsStub(args.categoryId),
  }));

  args.telemetry?.push({
    task: 'generate_typed_tags',
    latencyMs: res.latencyMs,
    retryCount: res.retryCount,
    structuredMode: res.structuredMode,
    inputTokens: res.usage.inputTokens,
    outputTokens: res.usage.outputTokens,
  });
  await recordFeedback(args.cardId, 'generate_typed_tags', PROMPT_VERSIONS.tags, res, res.value);

  // 重新生成 = 先清掉这张卡片旧的 AI 标签。
  // 只清 AI 的，人工加的标签保留 —— 用户的编辑不该被 AI 覆盖。
  const oldAiTags = await db
    .select({ id: cardTags.id })
    .from(cardTags)
    .where(and(eq(cardTags.cardId, args.cardId), eq(cardTags.source, 'ai')));
  if (oldAiTags.length > 0) {
    await db.delete(cardTags).where(
      and(
        eq(cardTags.cardId, args.cardId),
        eq(cardTags.source, 'ai'),
        inArray(
          cardTags.id,
          oldAiTags.map((t) => t.id),
        ),
      ),
    );
  }

  for (const kind of TAG_KINDS) {
    for (const name of res.value[kind]) {
      const normalized = normalizeTagName(name);
      const found = await db
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, args.userId), eq(tags.kind, kind), eq(tags.normalizedName, normalized)))
        .limit(1);

      let tagId = found[0]?.id;
      if (!tagId) {
        const created = await db
          .insert(tags)
          .values({ userId: args.userId, kind, name, normalizedName: normalized })
          .returning({ id: tags.id });
        tagId = created[0]!.id;
      }

      await db
        .insert(cardTags)
        .values({ cardId: args.cardId, tagId, source: 'ai', confidence: args.confidence })
        .onConflictDoNothing();
    }
  }

  return res.value;
}

/* ==========================================================================
   STUB 数据
   --------------------------------------------------------------------------
   ★ 仅在 AI_STUB=1 时使用，生产环境不可能走到这里 ★
   目的是让 CI 的 E2E 不依赖外网、不烧 token、不受模型输出不确定性影响。
   stub 值刻意基于真实的正文段落构造，这样「证据段落号必须真实存在」
   这条校验在 stub 路径下同样会被执行到 —— 否则测试就测不到校验逻辑。
   ========================================================================== */

function makeSummarizeStub(chunks: Array<{ index: number; text: string }>): SummarizeOutput {
  const pick = (n: number) => chunks[Math.min(n, chunks.length - 1)]!;
  return {
    insufficient: false,
    insufficientReason: null,
    summaryShort: '[STUB] 这是测试桩生成的一句话摘要，用于验证链路而非真实分析。',
    summaryFull:
      '[STUB] 这是测试桩生成的核心摘要。它存在的目的是让端到端测试不依赖外部模型服务，从而避免测试因模型输出不确定而不稳定。真实运行时此处为模型基于正文生成的内容。',
    points: [0, 1, 2].map((i) => {
      const c = pick(i);
      return {
        text: `[STUB] 要点 ${i + 1}，依据来自第 ${c.index} 段。`,
        evidenceChunkId: String(c.index),
        evidenceQuote: c.text.slice(0, 60),
      };
    }),
  };
}

function makeCategoryStub(cats: Array<{ id: string; name: string }>): CategoryOutput {
  return {
    candidates: cats.map((c, i) => ({
      categoryId: c.id,
      confidence: i === 0 ? 0.88 : Math.max(0.02, 0.12 / (i + 1)),
      why:
        i === 0
          ? `[STUB] 正文主要讨论与「${c.name}」相关的技术对象，与该类别既有条目的主题一致。`
          : `[STUB] 与「${c.name}」有词面重叠但正文主体不在此，匹配度偏低。`,
    })),
    suggestNewCategory: null,
  };
}

function makeTagsStub(categoryId: string): TagsOutput {
  const presets: Record<string, TagsOutput> = {
    'kb-infra': { topic: ['推理优化'], form: ['工具'], use: ['方案评审'] },
    'kb-eval': { topic: ['评测方法'], form: ['方法论'], use: ['评测体系设计'] },
    'kb-product': { topic: ['Agent 编排'], form: ['观点'], use: ['产品设计'] },
    'kb-career': { topic: ['岗位画像'], form: ['数据'], use: ['投递决策'] },
  };
  return presets[categoryId] ?? { topic: ['未分类'], form: ['观点'], use: ['待定'] };
}

/** 供其他模块判断置信度阈值，避免重复定义 */
export { CONF_THRESHOLD };
