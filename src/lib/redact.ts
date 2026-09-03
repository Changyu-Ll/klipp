/**
 * 敏感信息脱敏
 * ---------------------------------------------------------------------------
 * 存在的理由是两条真实的泄漏路径：
 *
 * 1. AI 服务商的错误响应体会被原样带进 API 返回的 detail 字段送到浏览器。
 *    部分网关在 4xx 响应里会回显请求头（含 Authorization），一旦发生，
 *    密钥就出现在前端可见的 JSON 里。
 *
 * 2. 抓取失败、迁移失败等路径会把异常消息打进日志。
 *    连接串里带密码，异常消息里可能包含完整 URL。
 *
 * 处理方式是「输出侧统一过滤」而不是「每处小心处理」——
 * 后者靠自律，早晚会漏一处。
 */

/**
 * 各家 API Key 的形态。
 * 宁可多打码也不要漏 —— 误伤一段普通文本的代价，
 * 远小于把密钥写进日志或响应体。
 */
const KEY_PATTERNS: RegExp[] = [
  // OpenAI / DeepSeek / Moonshot 等：sk- 开头
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  // Anthropic
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  // 智谱
  /\b[A-Za-z0-9]{32}\.[A-Za-z0-9]{16,}/g,
  // 通义 / 百炼
  /\bsk-[a-f0-9]{32}\b/g,
  // Bearer 头
  /\bBearer\s+[A-Za-z0-9._-]{16,}/gi,
  // Authorization 字段（JSON 或 header 形式）
  /"authorization"\s*:\s*"[^"]+"/gi,
  /\bapi[_-]?key["'\s:=]+[A-Za-z0-9._-]{16,}/gi,
];

/** 数据库连接串里的密码 */
const DSN_PASSWORD = /(\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^:/@\s]+:)([^@\s]+)(@)/gi;

/**
 * 把字符串里的密钥、令牌与连接串密码替换成占位符。
 * 任何要写进日志或 HTTP 响应的文本都应该先过这一道。
 */
export function redact(input: string): string {
  if (input === '') return input;
  let out = input;

  for (const re of KEY_PATTERNS) {
    out = out.replace(re, (match) => {
      // 保留前几位便于排查是哪个 key，其余打码
      const head = match.slice(0, Math.min(6, match.length));
      return `${head}***REDACTED***`;
    });
  }

  out = out.replace(DSN_PASSWORD, '$1***REDACTED***$3');

  // 兜底：把环境变量里的真实密钥值直接替换掉。
  // 上面的模式匹配不可能覆盖所有厂商的格式，这一层保证「我们自己的 key
  // 不会以任何形式出现在输出里」，与它长什么样无关。
  for (const name of ['AI_API_KEY', 'ACCESS_PASSWORD']) {
    const value = process.env[name];
    if (value && value.trim().length >= 8) {
      out = out.split(value.trim()).join(`<${name}:REDACTED>`);
    }
  }

  return out;
}

/** 对未知类型的错误取消息并脱敏 */
export function redactError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redact(raw);
}
