/**
 * 环境变量读取与校验
 * ---------------------------------------------------------------------------
 * 设计要点：
 * 1. 惰性求值。校验发生在「第一次真正使用」时，而不是模块导入时 ——
 *    否则 `next build` 阶段（没有数据库、没有 API Key）会直接失败。
 * 2. 缺失时抛出明确的中文错误，指名是哪个变量。
 *    对应 Docker 侧验收标准第 9 条：删掉 .env 后应报「缺少环境变量 X」而非静默失败。
 */

function readRequired(name: string, hint?: string): string {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    const suffix = hint ? `\n提示：${hint}` : '';
    throw new Error(
      `缺少环境变量 ${name}。请复制 .env.example 为 .env 并填写该项。${suffix}`,
    );
  }
  return raw.trim();
}

function readOptional(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) {
    throw new Error(`环境变量 ${name} 必须是整数，当前值是 "${raw}"。`);
  }
  return n;
}

function readBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/** 运行时数据库连接串。生产环境必须是 Neon pooled（主机名带 -pooler）。 */
export function databaseUrl(): string {
  return readRequired(
    'DATABASE_URL',
    '生产环境（Neon）请填 Pooled 连接串，主机名带 -pooler 后缀。',
  );
}

/** 迁移专用连接串。生产环境用 Neon direct（不带 -pooler）。 */
export function directUrl(): string {
  const raw = process.env.DIRECT_URL;
  // 本地开发允许省略，退回 DATABASE_URL；但代码结构提前分开，免得部署时返工。
  if (raw === undefined || raw.trim() === '') return databaseUrl();
  return raw.trim();
}

export type StructuredMode = 'auto' | 'json_schema' | 'json_object';

export interface AiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  structuredMode: StructuredMode;
  timeoutMs: number;
}

/**
 * AI 配置。仅在真正要调模型时调用，因此阶段 1-2 不填 AI_API_KEY 也能跑。
 */
export function aiConfig(): AiConfig {
  const mode = readOptional('AI_STRUCTURED_MODE', 'auto');
  if (mode !== 'auto' && mode !== 'json_schema' && mode !== 'json_object') {
    throw new Error(
      `环境变量 AI_STRUCTURED_MODE 只能是 auto / json_schema / json_object，当前值是 "${mode}"。`,
    );
  }
  return {
    apiKey: readRequired(
      'AI_API_KEY',
      '任何兼容 OpenAI 协议的服务商都可以，默认配置指向 DeepSeek。',
    ),
    baseUrl: readOptional('AI_BASE_URL', 'https://api.deepseek.com/v1').replace(/\/$/, ''),
    model: readOptional('AI_MODEL', 'deepseek-chat'),
    structuredMode: mode,
    timeoutMs: readInt('AI_TIMEOUT_MS', 60_000),
  };
}

/** 测试桩开关。为真时 AI 调用返回固定数据、抓取走本地 fixture。生产不得开启。 */
export function isAiStub(): boolean {
  return readBool('AI_STUB', false);
}

/** 全站访问密码。空字符串表示不启用。 */
export function accessPassword(): string {
  return readOptional('ACCESS_PASSWORD', '');
}

export interface RateLimitConfig {
  perIpPerDay: number;
  globalPerDay: number;
}

export function rateLimitConfig(): RateLimitConfig {
  return {
    perIpPerDay: readInt('RATE_LIMIT_PER_IP_PER_DAY', 10),
    globalPerDay: readInt('RATE_LIMIT_GLOBAL_PER_DAY', 200),
  };
}

export interface FetchConfig {
  timeoutMs: number;
  minContentLength: number;
  maxRedirects: number;
}

export function fetchConfig(): FetchConfig {
  return {
    timeoutMs: readInt('FETCH_TIMEOUT_MS', 20_000),
    minContentLength: readInt('MIN_CONTENT_LENGTH', 200),
    maxRedirects: readInt('FETCH_MAX_REDIRECTS', 5),
  };
}

export function appUrl(): string {
  return readOptional('NEXT_PUBLIC_APP_URL', 'http://localhost:3000').replace(/\/$/, '');
}
