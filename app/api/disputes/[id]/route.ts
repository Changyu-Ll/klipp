import { fail, ok } from '@/lib/api';
import { getDispute } from '@/services/resolve-dispute';

/**
 * GET /api/disputes/[id]
 * 返回分歧详情与三个出口的实时后果。
 */

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const d = await getDispute(id);
  if (!d) return fail(404, 'DISPUTE_NOT_FOUND', '分歧不存在');
  return ok({ dispute: d });
}
