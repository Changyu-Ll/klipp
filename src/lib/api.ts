/**
 * API 响应与错误映射
 * ---------------------------------------------------------------------------
 * 所有端点走统一的响应形状，前端只需处理两种情况。
 *
 * 错误信息分两层，这个区分是刻意的：
 *   message —— 给用户看。说清「发生了什么、能做什么」，不含技术细节
 *   detail  —— 给开发者看。含 IP、HTTP 状态、异常消息
 * 混在一起的后果是：要么用户看到看不懂的堆栈，要么开发者查不到线索。
 */

import { NextResponse } from 'next/server';

import { FAIL_CODES, type FailCodeKey } from '@/lib/constants';
import { redact } from '@/lib/redact';
import {
  ContentTypeError,
  DnsError,
  FetchTimeoutError,
  HttpStatusError,
  SsrfBlockedError,
} from '@/lib/ssrf';
import { ExtractError } from '@/lib/extract';

export function ok<T extends object>(data: T, init?: number): NextResponse {
  return NextResponse.json({ ok: true, ...deepRedact(data) }, { status: init ?? 200 });
}

export function fail(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json(
    { ok: false, code, message: redact(message), ...deepRedact(extra ?? {}) },
    { status },
  );
}

/**
 * 递归脱敏整个响应体。
 *
 * 放在这里是刻意的：所有 API 响应都经过 ok() 与 fail()，
 * 在这一个收口处过滤，比要求每个端点自己记得脱敏可靠得多。
 * 前者是机制，后者是自律。
 */
function deepRedact<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => deepRedact(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepRedact(v);
    }
    return out as T;
  }
  return value;
}

/**
 * 把抓取/解析阶段的异常映射成产品的失败码。
 *
 * 这个映射表是「失败可观测」的核心：每种技术异常对应一个用户能理解的语义，
 * 且带上「已保留 vs 缺失」字段与是否值得重试。
 */
export interface MappedFailure {
  failKey: FailCodeKey;
  code: string;
  label: string;
  /** 给用户看 */
  message: string;
  /** 给开发者看 */
  detail: string;
  httpStatus: number;
  retryable: boolean;
}

export function mapPipelineError(error: unknown): MappedFailure {
  const build = (failKey: FailCodeKey, detail: string, httpStatus: number): MappedFailure => {
    const info = FAIL_CODES[failKey];
    return {
      failKey,
      code: info.code,
      label: info.label,
      message: info.desc,
      detail,
      httpStatus,
      retryable: info.retryable,
    };
  };

  if (error instanceof SsrfBlockedError) {
    // 400 而非 403：这是「你给的地址不能抓」而不是「你没权限」
    return build('SSRF_BLOCKED', error.detail, 400);
  }
  if (error instanceof DnsError) {
    return build('DNS_ERROR', error.detail, 502);
  }
  if (error instanceof FetchTimeoutError) {
    return build('TIMEOUT', error.message, 504);
  }
  if (error instanceof HttpStatusError) {
    // 401/402 的 HTTP 语义就是「需要认证或付费」，映射到登录墙比笼统报 4xx 更准确，
    // 也让用户明白系统是「不去绕过」而不是「抓失败了」
    if (error.status === 401 || error.status === 402) {
      return build('LOGIN_REQUIRED', `HTTP ${error.status} @ ${error.url}`, 502);
    }
    if (error.status === 403) {
      // 403 多为反爬拦截。§9.9 明确规定不加绕过手段，如实呈现。
      return build('HTTP_4XX', `HTTP 403 @ ${error.url}（可能是反爬拦截，不尝试绕过）`, 502);
    }
    if (error.status >= 500) {
      return build('HTTP_5XX', `HTTP ${error.status} @ ${error.url}`, 502);
    }
    return build('HTTP_4XX', `HTTP ${error.status} @ ${error.url}`, 502);
  }
  if (error instanceof ContentTypeError) {
    return build(
      'READABILITY_FAILED',
      `内容类型 ${error.contentType} 不在支持范围（PDF、图片与视频不在本次范围）`,
      502,
    );
  }
  if (error instanceof ExtractError) {
    return build('READABILITY_FAILED', error.message, 502);
  }

  const msg = error instanceof Error ? error.message : String(error);
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) {
    return build('DNS_ERROR', msg, 502);
  }
  if (/ETIMEDOUT|ECONNRESET|EPIPE|socket hang up/i.test(msg)) {
    return build('TIMEOUT', msg, 504);
  }
  return build('READABILITY_FAILED', msg, 502);
}
