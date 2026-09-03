import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { AiSchemaError, callStructured } from '@/lib/ai';

/**
 * AI 客户端测试
 * ---------------------------------------------------------------------------
 * 重点测两件在生产里最容易静默出错的事：
 *
 * 1. json_schema → json_object 的自动降级
 *    DeepSeek 不支持 json_schema。若降级逻辑失效，换供应商时所有 AI 调用
 *    会全部 400，而这在本地用 OpenAI 测试时是发现不了的。
 *
 * 2. Schema 校验失败后的重试与最终抛错
 *    ★ 绝不能返回字段缺失的对象 ★ —— 那会让「证据不足时返回不足以总结」
 *    这条产品约束在实现层失效：下游拿到一个没有 evidence 的要点，
 *    照样会写进知识库，引用就断了。
 */

const ORIGINAL_ENV = { ...process.env };

function restoreEnv(): void {
  for (const k of Object.keys(process.env)) {
    if (!(k in ORIGINAL_ENV)) delete process.env[k];
  }
  Object.assign(process.env, ORIGINAL_ENV);
}

/** 造一个 OpenAI 兼容的成功响应。
 *  ★ 必须每次新建实例 ★ —— Response 的 body 是流，只能读一次。
 *  用 mockResolvedValue 复用同一个实例会在第二次调用时报
 *  「Body is unusable」，那是测试写法的问题而不是被测代码的问题。 */
function chatOk(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function chatErr(status: number, body: string): Response {
  return new Response(body, { status });
}

/** 把工厂函数包装成 fetch 实现，保证每次调用都拿到新的 Response */
function mockFetchSequence(...factories: Array<() => Response>) {
  let i = 0;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    const factory = factories[Math.min(i, factories.length - 1)]!;
    i += 1;
    return Promise.resolve(factory());
  });
}

interface Simple {
  value: string;
}

function simpleCall(overrides?: Partial<Parameters<typeof callStructured<Simple>>[0]>) {
  return callStructured<Simple>({
    systemPrompt: 'sys',
    userPrompt: 'user',
    jsonSchema: { name: 'simple', schema: { type: 'object' } },
    validate: (p) => {
      const o = p as { value?: unknown };
      return typeof o?.value === 'string'
        ? { ok: true, value: { value: o.value } }
        : { ok: false, error: 'value 缺失或不是字符串' };
    },
    ...overrides,
  });
}

describe('AI 客户端', () => {
  beforeEach(() => {
    process.env.AI_API_KEY = 'test-key';
    process.env.AI_BASE_URL = 'https://api.example.invalid/v1';
    process.env.AI_MODEL = 'test-model';
    process.env.AI_STUB = '0';
    // 每个用例用独立的 model 名，避免 globalThis 上的探测缓存互相干扰
    delete (globalThis as { __klippSchemaSupport?: unknown }).__klippSchemaSupport;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreEnv();
  });

  it('STUB 模式直接返回桩数据，不发请求', async () => {
    process.env.AI_STUB = '1';
    const spy = vi.spyOn(globalThis, 'fetch');

    const r = await simpleCall({ stubValue: { value: 'stubbed' } });

    expect(r.value.value).toBe('stubbed');
    expect(r.structuredMode).toBe('stub');
    expect(spy).not.toHaveBeenCalled();
  });

  it('STUB 模式缺 stubValue 时明确报错，不静默返回空', async () => {
    process.env.AI_STUB = '1';
    await expect(simpleCall()).rejects.toThrow(/没有提供 stubValue/);
  });

  it('json_schema 可用时走 strict 模式并带上 schema', async () => {
    process.env.AI_STRUCTURED_MODE = 'auto';
    const spy = mockFetchSequence(() => chatOk(JSON.stringify({ value: 'ok' })));

    const r = await simpleCall();

    expect(r.structuredMode).toBe('json_schema');
    const body = JSON.parse(String((spy.mock.calls[0]?.[1] as RequestInit).body));
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.strict).toBe(true);
    // 判定与抽取类任务必须温度 0，保证可复现
    expect(body.temperature).toBe(0);
  });

  it('★ 供应商不支持 json_schema 时自动降级到 json_object ★', async () => {
    process.env.AI_STRUCTURED_MODE = 'auto';
    const spy = mockFetchSequence(
      // 第一次：模拟 DeepSeek 那类「不认识 json_schema」的 400
      () => chatErr(400, JSON.stringify({ error: { message: 'response_format json_schema is not supported' } })),
      // 第二次：降级后成功
      () => chatOk(JSON.stringify({ value: 'fallback ok' })),
    );

    const r = await simpleCall();

    expect(r.value.value).toBe('fallback ok');
    expect(r.structuredMode).toBe('json_object');
    // 降级是能力探测，不该计入 retryCount（那是留给「模型输出错」的）
    expect(r.retryCount).toBe(0);

    const second = JSON.parse(String((spy.mock.calls[1]?.[1] as RequestInit).body));
    expect(second.response_format.type).toBe('json_object');
  });

  it('降级结论会被缓存，第二次调用直接用 json_object', async () => {
    process.env.AI_STRUCTURED_MODE = 'auto';
    const spy = mockFetchSequence(
      () => chatErr(400, 'json_schema not supported'),
      () => chatOk(JSON.stringify({ value: 'x' })),
    );

    await simpleCall();
    const callsAfterFirst = spy.mock.calls.length;
    await simpleCall();

    // 第二次只应发 1 个请求 —— 若没缓存会先白试一次 json_schema
    expect(spy.mock.calls.length).toBe(callsAfterFirst + 1);
    const last = JSON.parse(String((spy.mock.calls.at(-1)?.[1] as RequestInit).body));
    expect(last.response_format.type).toBe('json_object');
  });

  it('显式指定 json_object 时不做探测', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    const spy = mockFetchSequence(() => chatOk(JSON.stringify({ value: 'x' })));

    const r = await simpleCall();

    expect(r.structuredMode).toBe('json_object');
    expect(spy.mock.calls.length).toBe(1);
  });

  it('剥掉 markdown 围栏，不为此浪费一次重试', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    mockFetchSequence(() => chatOk('```json\n{"value":"fenced"}\n```'));

    const r = await simpleCall();
    expect(r.value.value).toBe('fenced');
    expect(r.retryCount).toBe(0);
  });

  it('剥掉 JSON 前后的多余文字', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    mockFetchSequence(() => chatOk('好的，这是结果：\n{"value":"noisy"}\n希望有帮助。'));

    const r = await simpleCall();
    expect(r.value.value).toBe('noisy');
  });

  it('校验失败时重试一次，并把错误回灌给模型', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    const spy = mockFetchSequence(
      () => chatOk(JSON.stringify({ wrong: 'field' })),
      () => chatOk(JSON.stringify({ value: 'corrected' })),
    );

    const r = await simpleCall();

    expect(r.value.value).toBe('corrected');
    expect(r.retryCount).toBe(1);

    // 第二次请求必须包含具体的校验错误 —— 盲目重试的成功率低得多
    const second = JSON.parse(String((spy.mock.calls[1]?.[1] as RequestInit).body));
    const userMsg = second.messages.find((m: { role: string }) => m.role === 'user').content;
    expect(userMsg).toContain('value 缺失或不是字符串');
  });

  it('★ 两次都不过时抛错，绝不返回字段缺失的对象 ★', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    mockFetchSequence(() => chatOk(JSON.stringify({ wrong: 'field' })));

    await expect(simpleCall()).rejects.toBeInstanceOf(AiSchemaError);
  });

  it('抛错时带上模型原始输出以便排查', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    mockFetchSequence(() => chatOk('{"wrong":"xyz"}'));

    try {
      await simpleCall();
      expect.unreachable('应该抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(AiSchemaError);
      if (error instanceof AiSchemaError) {
        expect(error.rawOutput).toContain('xyz');
        expect(error.attempts).toBe(2);
      }
    }
  });

  it('返回非 JSON 时也走重试路径', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    const spy = mockFetchSequence(
      () => chatOk('完全不是 JSON'),
      () => chatOk(JSON.stringify({ value: 'recovered' })),
    );

    const r = await simpleCall();
    expect(r.value.value).toBe('recovered');
    const second = JSON.parse(String((spy.mock.calls[1]?.[1] as RequestInit).body));
    const userMsg = second.messages.find((m: { role: string }) => m.role === 'user').content;
    expect(userMsg).toContain('不是合法的 JSON');
  });

  it('鉴权失败等非 Schema 错误直接抛出，不降级不重试', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    const spy = mockFetchSequence(() => chatErr(401, 'invalid api key'));

    await expect(simpleCall()).rejects.toThrow(/401/);
    // 401 重试没有意义，只会浪费一次调用
    expect(spy.mock.calls.length).toBe(1);
  });

  it('用量与模型名被带回，供 ai_feedbacks 记录', async () => {
    process.env.AI_STRUCTURED_MODE = 'json_object';
    mockFetchSequence(() => chatOk(JSON.stringify({ value: 'x' })));

    const r = await simpleCall();
    expect(r.usage.inputTokens).toBe(100);
    expect(r.usage.outputTokens).toBe(20);
    expect(r.model).toBe('test-model');
  });
});
