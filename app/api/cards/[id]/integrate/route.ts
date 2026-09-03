import { AiHttpError, AiSchemaError, AiTimeoutError, isAiConfigured } from '@/lib/ai';
import { fail, ok } from '@/lib/api';
import { CitationVerificationError, runIntegrateStep } from '@/services/integrate-knowledge';

/**
 * POST /api/cards/[id]/integrate
 * ---------------------------------------------------------------------------
 * 知识库增量判定与写入 —— 产品差异化的核心步骤。
 *
 * 响应里刻意带上 versionBefore/versionAfter 与 itemCountBefore/itemCountAfter：
 * 「知识库真的变了」这件事必须能被前端直接读出来做动画与计数器跳变，
 * 而不是让前端自己去猜或重新查一遍。
 */

export const dynamic = 'force-dynamic';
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
    const r = await runIntegrateStep(id);
    return ok({
      cardId: id,
      kbId: r.kbId,
      kbName: r.kbName,
      stage: r.stage,
      stepStatus: r.stepStatus,
      impact: r.impact,
      reason: r.reason,
      evidenceChunkIndex: r.evidenceChunkIndex,
      evidenceQuote: r.evidenceQuote,
      relatedBlockTitle: r.relatedBlockTitle,
      versionBefore: r.versionBefore,
      versionAfter: r.versionAfter,
      itemCountBefore: r.itemCountBefore,
      itemCountAfter: r.itemCountAfter,
      disputeId: r.disputeId,
      silent: r.silent,
      skippedLocked: r.skippedLocked,
      telemetry: r.telemetry,
      nextStep: null,
      failure: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (message === '卡片不存在') return fail(404, 'CARD_NOT_FOUND', '卡片不存在');
    if (message.includes('还没有确定类别')) {
      return fail(409, 'NO_CATEGORY', '该卡片还没有确定类别，请先确认类别再写入知识库');
    }
    if (message.includes('还没有正文段落')) {
      return fail(409, 'NO_CONTENT', '该卡片还没有正文，请先完成抓取或手工粘贴正文');
    }

    /* ★ 引用校验失败：拒绝写入，而不是降级写入 ★
       宁可这次不入库，也不能让知识库里出现点不回原文的条目。 */
    if (error instanceof CitationVerificationError) {
      return ok({
        cardId: id,
        nextStep: null,
        failure: {
          code: 'CITATION_UNVERIFIABLE',
          label: '引用无法核验',
          message:
            'AI 给出的判定依据在正文中找不到对应片段，为保证每条知识都能点回原文，本次未写入知识库。可重试知识入库步骤。',
          detail: `无法定位的引文：${error.quote.slice(0, 120)}`,
          retryable: true,
        },
      });
    }

    if (error instanceof AiSchemaError) {
      return ok({
        cardId: id,
        nextStep: null,
        failure: {
          code: 'AI_SCHEMA_INVALID',
          label: 'AI 输出格式不合规',
          message: 'AI 两次返回的判定结果都不符合要求的结构，知识库未做任何改动，可重试。',
          detail: error.message,
          retryable: true,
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
          message: '判定未在时限内返回，知识库未做任何改动，可重试。',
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
          message: isAuth ? 'AI_API_KEY 无效或已过期。' : `模型服务返回 ${error.status}。`,
          detail: error.body.slice(0, 300),
          retryable: !isAuth,
        },
      });
    }

    return fail(500, 'INTEGRATE_FAILED', '知识库写入步骤执行失败', { detail: message });
  }
}
