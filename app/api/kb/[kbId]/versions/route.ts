import { fail, ok } from '@/lib/api';
import { diffVersions, listVersions, restoreVersion } from '@/services/version-diff';

/**
 * GET  /api/kb/[kbId]/versions                    版本列表
 * GET  /api/kb/[kbId]/versions?head=6&base=5      两版对比
 * POST /api/kb/[kbId]/versions                    恢复：{ restoreTo: 5 }
 */

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ kbId: string }> }) {
  const { kbId } = await context.params;
  const url = new URL(request.url);

  const headRaw = url.searchParams.get('head');
  const baseRaw = url.searchParams.get('base');

  const versions = await listVersions(kbId);
  if (versions.length === 0) return fail(404, 'KB_NOT_FOUND', '知识库不存在或没有版本记录');

  const head = headRaw !== null ? Number(headRaw) : undefined;
  const base = baseRaw !== null ? Number(baseRaw) : undefined;

  if (head !== undefined && !Number.isInteger(head)) {
    return fail(400, 'BAD_HEAD', 'head 必须是整数版本号');
  }
  if (base !== undefined && !Number.isInteger(base)) {
    return fail(400, 'BAD_BASE', 'base 必须是整数版本号');
  }

  const diff = await diffVersions(kbId, head, base);
  if (!diff) return fail(404, 'KB_NOT_FOUND', '知识库不存在或没有版本记录');

  return ok({ versions, diff });
}

export async function POST(request: Request, context: { params: Promise<{ kbId: string }> }) {
  const { kbId } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const raw = (body as { restoreTo?: unknown }).restoreTo;
  const target = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(target) || target < 1) {
    return fail(400, 'BAD_TARGET', 'restoreTo 必须是正整数版本号');
  }

  try {
    const r = await restoreVersion(kbId, target);
    return ok(r);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('不存在')) return fail(404, 'VERSION_NOT_FOUND', message);
    if (message.includes('无需恢复')) return fail(409, 'ALREADY_AT_VERSION', message);
    return fail(500, 'RESTORE_FAILED', '恢复失败', { detail: message });
  }
}
