import { fail, ok } from '@/lib/api';
import { AiHttpError, AiSchemaError, AiTimeoutError, isAiConfigured } from '@/lib/ai';
import { runAnalyzeStep } from '@/services/analyze-card';

/**
 * POST /api/cards/[id]/analyze
 * ---------------------------------------------------------------------------
 * AI 摘要 + 分类 + 标签，三个独立任务顺序执行。
 *
 * 与 /fetch 同样的约定：业务性失败（AI 输出不合 Schema、超时）返回 200
 * 并带上失败信息，让前端能渲染「这一步失败了但正文还在」。
 * 只有端点自身出错才返回 5xx。
 */

export const dynamic = 'force-dynamic';
// 三次模型调用，现实耗时 10-30 秒。Vercel Hobby 上限 300 秒，余量充足。
export const maxDuration = 120;

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  if (!isAiConfigured()) {
    return fail(
      503,
      'AI_NOT_CONFIGURED',
      '未配置 AI_API_KEY。请在 .env 里填写后重启，或设置 AI_STUB=1 使用测试桩。',
    );
  }

  try {
    const r = await runAnalyzeStep(id);
    return ok({
      cardId: id,
      stage: r.stage,
      stepStatus: r.stepStatus,
      summaryShort: r.summaryShort,
      summaryFull: r.summaryFull,
      points: r.points,
      insufficient: r.insufficient,
      insufficientReason: r.insufficientReason,
      categoryId: r.categoryId,
      categoryConf: r.categoryConf,
      categoryPendingReview: r.categoryPendingReview,
      categoryCandidates: r.categoryCandidates,
      route: r.route,
      suggestNewCategory: r.suggestNewCategory,
      tags: r.tags,
      nextStep: r.nextStep,
      telemetry: r.telemetry,
      failure: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (message === '卡片不存在') {
      return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    }
    if (message.includes('还没有正文段落')) {
      return fail(409, 'NO_CONTENT', '该卡片还没有正文，请先完成抓取或手工粘贴正文');
    }

    // AI 相关失败：返回 200 + failure，正文与已有结果不受影响，可单独重试 AI 步骤
    if (error instanceof AiSchemaError) {
      return ok({
        cardId: id,
        nextStep: null,
        failure: {
          code: 'AI_SCHEMA_INVALID',
          label: 'AI 输出格式不合规',
          message: 'AI 两次返回的结果都不符合要求的结构，已保留正文，可单独重试 AI 步骤。',
          detail: `${error.message}（重试 ${error.attempts} 次）`,
          retryable: true,
          rawOutput: error.rawOutput.slice(0, 500),
        },
      });
    }
    if (error instanceof AiTimeoutError) {
      return ok({
        cardId: id,
        nextStep: null,
        failure: {
          code: 'AI_TIMEOUT',
          label: 'AI 调用超时',
          message: '模型在超时时限内未返回，已保留正文，可单独重试 AI 步骤。',
          detail: error.message,
          retryable: true,
        },
      });
    }
    if (error instanceof AiHttpError) {
      const isAuth = error.status === 401 || error.status === 403;
      return ok({
        cardId: id,
        nextStep: null,
        failure: {
          code: isAuth ? 'AI_AUTH_FAILED' : 'AI_HTTP_ERROR',
          label: isAuth ? 'AI 鉴权失败' : 'AI 接口错误',
          message: isAuth
            ? 'AI_API_KEY 无效或已过期，请检查配置。'
            : `模型服务返回 ${error.status}，已保留正文，可稍后重试。`,
          detail: error.body.slice(0, 300),
          retryable: !isAuth,
        },
      });
    }

    return fail(500, 'ANALYZE_FAILED', 'AI 分析步骤执行失败', { detail: message });
  }
}
