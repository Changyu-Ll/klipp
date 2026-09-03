import { fail, ok } from '@/lib/api';
import { PRIMARY_RESOLUTIONS, RESOLUTION, type Resolution } from '@/lib/constants';
import { consumeWriteQuota } from '@/lib/ratelimit';
import {
  DisputeAlreadyResolvedError,
  resolveDispute,
  undoResolution,
} from '@/services/resolve-dispute';

/**
 * POST   /api/disputes/[id]/resolve   裁定
 * DELETE /api/disputes/[id]/resolve   撤销裁定
 *
 * 响应里带上 versionBefore/versionAfter 与 itemCountBefore/itemCountAfter，
 * 让前端能直接显示「实际发生了什么」而不是自己猜。
 * keep_old 与 defer 的两个版本号会相同 —— 那正是「知识库没变」的真实反映。
 */

export const dynamic = 'force-dynamic';

const ALL_RESOLUTIONS: Resolution[] = [...PRIMARY_RESOLUTIONS, RESOLUTION.DEFER];

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const raw = (body as { resolution?: unknown }).resolution;
  if (typeof raw !== 'string' || !ALL_RESOLUTIONS.includes(raw as Resolution)) {
    return fail(
      400,
      'BAD_RESOLUTION',
      `resolution 必须是 ${ALL_RESOLUTIONS.join(' / ')} 之一`,
    );
  }
  const resolution = raw as Resolution;

  // 暂不决定不消耗配额 —— 它不产生任何写入，也不调模型
  if (resolution !== RESOLUTION.DEFER) {
    const quota = await consumeWriteQuota(request.headers);
    if (!quota.allowed) {
      return fail(429, 'RATE_LIMITED', quota.message ?? '今日额度已用完', { scope: quota.scope });
    }
  }

  try {
    const r = await resolveDispute(id, resolution);
    return ok({
      disputeId: r.disputeId,
      kbId: r.kbId,
      kbName: r.kbName,
      resolution: r.resolution,
      resolutionLabel: r.resolutionLabel,
      versionBefore: r.versionBefore,
      versionAfter: r.versionAfter,
      /** 与 versionBefore 相同表示知识库内容确实没变 */
      versionCreated: r.versionAfter !== r.versionBefore,
      itemCountBefore: r.itemCountBefore,
      itemCountAfter: r.itemCountAfter,
      archivedBlockTitle: r.archivedBlockTitle,
      addedBlockTitle: r.addedBlockTitle,
      unreadCountAfter: r.unreadCountAfter,
      staysInDisputeArea: r.staysInDisputeArea,
      note: r.note,
    });
  } catch (error) {
    if (error instanceof DisputeAlreadyResolvedError) {
      return fail(409, 'ALREADY_RESOLVED', error.message, { resolution: error.resolution });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message === '分歧不存在') return fail(404, 'DISPUTE_NOT_FOUND', '分歧不存在');
    return fail(500, 'RESOLVE_FAILED', '裁定执行失败', { detail: message });
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const r = await undoResolution(id);
    return ok({
      ...r,
      note: r.restored
        ? `已撤销裁定，知识库回到 v${r.versionAfter}。被撤销的版本仍保留在历史中，撤销动作本身也可追溯。`
        : '已重新打开该分歧。当前版本不是由这次裁定产生的，因此未回退版本。',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === '分歧不存在') return fail(404, 'DISPUTE_NOT_FOUND', '分歧不存在');
    return fail(500, 'UNDO_FAILED', '撤销失败', { detail: message });
  }
}
