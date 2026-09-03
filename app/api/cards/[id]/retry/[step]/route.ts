import { AiHttpError, AiSchemaError, AiTimeoutError, isAiConfigured } from '@/lib/ai';
import { fail, ok } from '@/lib/api';
import { STEP_KEYS, type StepKey } from '@/lib/constants';
import { consumeWriteQuota } from '@/lib/ratelimit';
import { runAnalyzeStep } from '@/services/analyze-card';
import { runFetchStep } from '@/services/fetch-card';
import { CitationVerificationError, runIntegrateStep } from '@/services/integrate-knowledge';

/**
 * POST /api/cards/[id]/retry/[step]
 * ---------------------------------------------------------------------------
 * 重试单个失败步骤。
 *
 * 这是「五个步骤状态必须独立存储」（PRD 9.2）唯一的意义所在：
 * AI 调用失败时只重跑 AI，保留已抓好的正文；抓取失败时只重抓，
 * 不会把已经生成的摘要冲掉。
 *
 * 重试也计入写配额 —— 否则一个失败链接可以被无限重试，绕过限流。
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isStepKey(v: string): v is StepKey {
  return (STEP_KEYS as readonly string[]).includes(v);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; step: string }> },
) {
  const { id, step } = await context.params;

  if (!isStepKey(step)) {
    return fail(400, 'BAD_STEP', `未知步骤 ${step}，可选：${STEP_KEYS.join(' / ')}`);
  }

  const quota = await consumeWriteQuota(request.headers);
  if (!quota.allowed) {
    return fail(429, 'RATE_LIMITED', quota.message ?? '今日额度已用完', { scope: quota.scope });
  }

  try {
    switch (step) {
      case 'meta':
        // 元数据来自 URL 本身，没有可失败的外部依赖，重试无意义
        return fail(400, 'STEP_NOT_RETRYABLE', '元数据步骤不依赖外部资源，无需重试');

      case 'parse':
      case 'snapshot': {
        // 快照是抓取的副产物，重试快照就是重跑抓取
        const result = await runFetchStep(id);
        return ok({
          cardId: id,
          step,
          stage: result.stage,
          stepStatus: result.stepStatus,
          contentLength: result.contentLength,
          chunkCount: result.chunkCount,
          nextStep: result.nextStep,
          failure: result.failure
            ? {
                code: result.failure.code,
                label: result.failure.label,
                message: result.failure.message,
                detail: result.failure.detail,
                retryable: result.failure.retryable,
              }
            : null,
        });
      }

      case 'ai': {
        // ★ 这里是「五步状态独立存储」最有价值的地方 ★
        // 只重跑 AI，已抓好的正文、段落与快照完全不动。
        if (!isAiConfigured()) {
          return fail(503, 'AI_NOT_CONFIGURED', '未配置 AI_API_KEY，无法重试 AI 步骤');
        }
        try {
          const r = await runAnalyzeStep(id);
          return ok({
            cardId: id,
            step,
            stage: r.stage,
            stepStatus: r.stepStatus,
            summaryShort: r.summaryShort,
            route: r.route,
            categoryConf: r.categoryConf,
            categoryCandidates: r.categoryCandidates,
            insufficient: r.insufficient,
            insufficientReason: r.insufficientReason,
            tags: r.tags,
            nextStep: r.nextStep,
            telemetry: r.telemetry,
            failure: null,
          });
        } catch (error) {
          if (error instanceof AiSchemaError) {
            return ok({
              cardId: id,
              step,
              nextStep: null,
              failure: {
                code: 'AI_SCHEMA_INVALID',
                label: 'AI 输出格式不合规',
                message: 'AI 两次返回的结果都不符合要求的结构，正文未受影响，可再次重试。',
                detail: error.message,
                retryable: true,
              },
            });
          }
          if (error instanceof AiTimeoutError) {
            return ok({
              cardId: id,
              step,
              nextStep: null,
              failure: {
                code: 'AI_TIMEOUT',
                label: 'AI 调用超时',
                message: '模型未在时限内返回，正文未受影响，可再次重试。',
                detail: error.message,
                retryable: true,
              },
            });
          }
          if (error instanceof AiHttpError) {
            const isAuth = error.status === 401 || error.status === 403;
            return ok({
              cardId: id,
              step,
              nextStep: null,
              failure: {
                code: isAuth ? 'AI_AUTH_FAILED' : 'AI_HTTP_ERROR',
                label: isAuth ? 'AI 鉴权失败' : 'AI 接口错误',
                message: isAuth ? 'AI_API_KEY 无效或已过期。' : `模型服务返回 ${error.status}。`,
                detail: error.body.slice(0, 300),
                retryable: !isAuth,
              },
            });
          }
          throw error;
        }
      }

      case 'knowledge': {
        // 只重跑知识判定，正文、摘要、标签全都不动
        if (!isAiConfigured()) {
          return fail(503, 'AI_NOT_CONFIGURED', '未配置 AI_API_KEY，无法重试知识入库步骤');
        }
        try {
          const r = await runIntegrateStep(id);
          return ok({
            cardId: id,
            step,
            stage: r.stage,
            stepStatus: r.stepStatus,
            impact: r.impact,
            reason: r.reason,
            kbName: r.kbName,
            versionBefore: r.versionBefore,
            versionAfter: r.versionAfter,
            itemCountBefore: r.itemCountBefore,
            itemCountAfter: r.itemCountAfter,
            disputeId: r.disputeId,
            silent: r.silent,
            skippedLocked: r.skippedLocked,
            nextStep: null,
            failure: null,
          });
        } catch (error) {
          if (error instanceof CitationVerificationError) {
            return ok({
              cardId: id,
              step,
              nextStep: null,
              failure: {
                code: 'CITATION_UNVERIFIABLE',
                label: '引用无法核验',
                message: 'AI 给出的判定依据在正文中找不到，知识库未做改动，可再次重试。',
                detail: error.quote.slice(0, 120),
                retryable: true,
              },
            });
          }
          if (error instanceof AiSchemaError || error instanceof AiTimeoutError) {
            return ok({
              cardId: id,
              step,
              nextStep: null,
              failure: {
                code: error instanceof AiSchemaError ? 'AI_SCHEMA_INVALID' : 'AI_TIMEOUT',
                label: error instanceof AiSchemaError ? 'AI 输出格式不合规' : 'AI 调用超时',
                message: '知识库未做任何改动，可再次重试。',
                detail: error.message,
                retryable: true,
              },
            });
          }
          throw error;
        }
      }

      default:
        return fail(400, 'BAD_STEP', `未知步骤 ${step}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === '卡片不存在') {
      return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    }
    return fail(500, 'RETRY_FAILED', '重试执行失败', { detail: message });
  }
}
