/**
 * AI 客户端 · 双模式自适应
 * ===========================================================================
 * 只依赖 OpenAI 兼容协议，不绑定任何厂商 —— baseURL / apiKey / model 全走环境变量。
 *
 * ★ 为什么要「双模式」★
 * 结构化输出有两种做法，各家支持程度不同：
 *   json_schema（strict）  服务端强制 Schema，字段不会缺。OpenAI / Azure 支持。
 *   json_object            只保证是合法 JSON，字段对不对得自己校验。DeepSeek 等只有这个。
 *
 * 硬编码任一种都会锁死供应商。所以这里做成：
 *   AI_STRUCTURED_MODE=auto  首次调用试 json_schema，被拒则永久降级到 json_object
 *   探测结果缓存在进程内，避免每次调用都白试一次
 *
 * ★ 降级后的兜底是本模块存在的真正理由 ★
 * json_object 模式下模型可能少字段、类型不对、或返回额外文字。
 * 所以每次调用后都用调用方给的 validate 函数校验，不通过就带着
 * 具体的错误信息重试一次（把「你哪里错了」告诉模型比盲目重试有效得多）。
 * 两次都不通过就抛错 —— 绝不返回一个字段缺失的对象让下游去猜。
 */

import { aiConfig, isAiStub, type StructuredMode } from '@/lib/env';
import { redact } from '@/lib/redact';

/* ==========================================================================
   探测结果缓存
   --------------------------------------------------------------------------
   挂在 globalThis 上而非模块变量：Next.js 开发模式热重载会反复求值模块，
   模块变量每次归零会导致每次改代码都重新探测一遍。
   ========================================================================== */

const globalForAi = globalThis as unknown as {
  __klippSchemaSupport?: Map<string, boolean>;
};

function supportCache(): Map<string, boolean> {
  if (!globalForAi.__klippSchemaSupport) {
    globalForAi.__klippSchemaSupport = new Map();
  }
  return globalForAi.__klippSchemaSupport;
}

/* ==========================================================================
   错误类型
   ========================================================================== */

export class AiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`AI 接口返回 ${status}`);
    this.name = 'AiHttpError';
  }
}

export class AiTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`AI 调用超时（${timeoutMs}ms）`);
    this.name = 'AiTimeoutError';
  }
}

/** Schema 校验两次都没通过。带上模型的原始输出以便排查。 */
export class AiSchemaError extends Error {
  constructor(
    message: string,
    readonly rawOutput: string,
    readonly attempts: number,
    /**
     * 每次尝试的校验错误。
     * 记下来是为了让「Prompt 哪里没写清楚」可被定位 ——
     * 实测发现的第一个真问题（模型自己发明字段名）就是靠这个看出来的。
     */
    readonly errors: string[] = [],
    /** 实际走的结构化模式，失败时也要记录 */
    readonly structuredMode: 'json_schema' | 'json_object' = 'json_object',
    readonly model = '',
    readonly usage: { inputTokens: number | null; outputTokens: number | null } = {
      inputTokens: null,
      outputTokens: null,
    },
  ) {
    super(message);
    this.name = 'AiSchemaError';
  }
}

/* ==========================================================================
   调用
   ========================================================================== */

export interface JsonSchemaSpec {
  /** Schema 名称，json_schema 模式下必填 */
  name: string;
  schema: Record<string, unknown>;
}

export interface CallOptions<T> {
  systemPrompt: string;
  userPrompt: string;
  /** JSON Schema 定义。json_schema 模式直接下发，json_object 模式仅用于拼提示 */
  jsonSchema: JsonSchemaSpec;
  /**
   * 校验并转换模型输出。
   * 返回 { ok:true, value } 或 { ok:false, error }，error 会被回灌给模型做第二次尝试。
   */
  validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string };
  /** 温度。判定与抽取类任务一律 0，保证可复现。 */
  temperature?: number;
  /** STUB 模式下返回什么。仅测试用。 */
  stubValue?: T;
}

export interface CallResult<T> {
  value: T;
  raw: unknown;
  usage: { inputTokens: number | null; outputTokens: number | null };
  latencyMs: number;
  /** 实际使用的结构化模式，写进 ai_feedbacks 便于分段统计 */
  structuredMode: Exclude<StructuredMode, 'auto'> | 'stub';
  /** Schema 校验失败重试了几次 */
  retryCount: number;
  model: string;
}

interface ChatResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * 判断错误是否表示「不支持 json_schema」。
 *
 * 各家的报错文案不统一，所以按关键词匹配。判断错了的代价是不对称的：
 * 误判为不支持 → 降级到 json_object，功能正常只是少了服务端强制；
 * 误判为支持 → 每次调用都失败。所以这里宁可宽松匹配。
 */
function looksLikeSchemaUnsupported(error: unknown): boolean {
  if (!(error instanceof AiHttpError)) return false;
  if (error.status !== 400 && error.status !== 422) return false;
  const body = error.body.toLowerCase();
  return (
    body.includes('json_schema') ||
    body.includes('response_format') ||
    body.includes('not supported') ||
    body.includes('unsupported') ||
    body.includes('invalid type')
  );
}

async function rawChat(
  systemPrompt: string,
  userPrompt: string,
  mode: 'json_schema' | 'json_object',
  jsonSchema: JsonSchemaSpec,
  temperature: number,
): Promise<{ content: string; usage: ChatResponse['usage']; latencyMs: number }> {
  const cfg = aiConfig();
  const started = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

  const responseFormat =
    mode === 'json_schema'
      ? {
          type: 'json_schema',
          json_schema: {
            name: jsonSchema.name,
            strict: true,
            schema: jsonSchema.schema,
          },
        }
      : { type: 'json_object' };

  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature,
        response_format: responseFormat,
      }),
    });

    if (!res.ok) {
      /* ★ 响应体先脱敏再带走 ★
         部分网关在 4xx 里会回显请求头（含 Authorization）。
         这个 body 最终会进 API 响应的 detail 字段送到浏览器，
         不过滤的话密钥就出现在前端可见的 JSON 里了。 */
      throw new AiHttpError(res.status, redact((await res.text()).slice(0, 1000)));
    }

    const data = (await res.json()) as ChatResponse;
    return {
      content: data.choices?.[0]?.message?.content ?? '',
      usage: data.usage,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new AiTimeoutError(cfg.timeoutMs);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从模型输出里抠出 JSON。
 *
 * json_object 模式下模型偶尔会加 ```json 围栏或前后废话，
 * 尽管 Prompt 里明确要求「不要输出任何额外文字」。
 * 与其为此重试一次（费钱费时），不如先做一次无损清理。
 */
function extractJson(content: string): string {
  let s = content.trim();

  // 去掉 markdown 围栏
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s);
  if (fence?.[1]) s = fence[1].trim();

  // 前后仍有杂物时取第一个 { 到最后一个 } 之间
  if (!s.startsWith('{')) {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
  }
  return s;
}

/**
 * 调模型并拿到经过校验的结构化结果。
 *
 * 重试策略：只重试一次，且把具体的校验错误告诉模型。
 * 不做指数退避多次重试 —— 结构化输出失败通常是 Prompt 或 Schema 的问题，
 * 重试三次和重试一次的成功率差别很小，成本却是三倍。
 */
export async function callStructured<T>(options: CallOptions<T>): Promise<CallResult<T>> {
  const temperature = options.temperature ?? 0;

  /* ---- STUB：仅测试与 CI 使用 ------------------------------------------
     产品运行时走的是真链路。stub 让 E2E 不依赖外网、不烧 token、不受
     模型输出不确定性影响。开关默认关闭，README 会如实写明这个边界。 */
  if (isAiStub()) {
    if (options.stubValue === undefined) {
      throw new Error(`AI_STUB=1 但 ${options.jsonSchema.name} 没有提供 stubValue`);
    }
    return {
      value: options.stubValue,
      raw: options.stubValue,
      usage: { inputTokens: null, outputTokens: null },
      latencyMs: 0,
      structuredMode: 'stub',
      retryCount: 0,
      model: 'stub',
    };
  }

  const cfg = aiConfig();
  const cacheKey = `${cfg.baseUrl}::${cfg.model}`;
  const cache = supportCache();

  // 决定这次用哪种模式
  let mode: 'json_schema' | 'json_object';
  if (cfg.structuredMode === 'json_schema') {
    mode = 'json_schema';
  } else if (cfg.structuredMode === 'json_object') {
    mode = 'json_object';
  } else {
    // auto：没探测过就先试 json_schema
    mode = cache.get(cacheKey) === false ? 'json_object' : 'json_schema';
  }

  let lastRaw = '';
  let retryCount = 0;
  let lastError = '';
  const allErrors: string[] = [];
  let lastUsage: ChatResponse['usage'];

  for (let attempt = 0; attempt < 2; attempt++) {
    // 第二次尝试时把校验错误回灌，让模型知道哪里错了
    const userPrompt =
      attempt === 0
        ? options.userPrompt
        : `${options.userPrompt}\n\n---\n上一次的输出不符合要求：${lastError}\n请严格按 JSON 格式重新输出，只输出 JSON，不要任何额外文字。`;

    let content: string;
    let usage: ChatResponse['usage'];
    let latencyMs: number;

    try {
      const res = await rawChat(
        options.systemPrompt,
        userPrompt,
        mode,
        options.jsonSchema,
        temperature,
      );
      content = res.content;
      usage = res.usage;
      lastUsage = res.usage;
      latencyMs = res.latencyMs;
    } catch (error) {
      // 探测到不支持 json_schema：记下来并立刻用 json_object 重来。
      // 这次不算 retryCount —— 它是能力探测，不是模型输出错误。
      if (mode === 'json_schema' && cfg.structuredMode === 'auto' && looksLikeSchemaUnsupported(error)) {
        cache.set(cacheKey, false);
        mode = 'json_object';
        attempt -= 1;
        continue;
      }
      throw error;
    }

    if (mode === 'json_schema') cache.set(cacheKey, true);

    lastRaw = content;
    let parsed: unknown;
    try {
      parsed = JSON.parse(extractJson(content));
    } catch {
      lastError = '输出不是合法的 JSON';
      allErrors.push(lastError);
      retryCount += 1;
      continue;
    }

    const checked = options.validate(parsed);
    if (checked.ok) {
      return {
        value: checked.value,
        raw: parsed,
        usage: {
          inputTokens: usage?.prompt_tokens ?? null,
          outputTokens: usage?.completion_tokens ?? null,
        },
        latencyMs,
        structuredMode: mode,
        retryCount,
        model: cfg.model,
      };
    }

    lastError = checked.error;
    allErrors.push(lastError);
    retryCount += 1;
  }

  /* 两次都不过就抛错。绝不返回字段缺失的对象让下游去猜 ——
     那会让「证据不足时返回不足以总结」这条产品约束在实现层失效。

     ★ 把原始输出、每次的校验错误、用量一并带出去 ★
     失败的调用是最该被记录的：产品跑不通时，需要知道模型到底返回了什么。
     实测发现的第一个真问题（模型自己发明字段名而不是用 Schema 的字段名）
     就是靠原始输出看出来的。 */
  throw new AiSchemaError(
    `模型输出两次都未通过 Schema 校验：${lastError}`,
    lastRaw,
    retryCount,
    allErrors,
    mode,
    cfg.model,
    {
      inputTokens: lastUsage?.prompt_tokens ?? null,
      outputTokens: lastUsage?.completion_tokens ?? null,
    },
  );
}

/** 当前是否配置了可用的 AI。用于决定链路是否继续。 */
export function isAiConfigured(): boolean {
  if (isAiStub()) return true;
  return (process.env.AI_API_KEY ?? '').trim() !== '';
}
