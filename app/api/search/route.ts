import { fail, ok } from '@/lib/api';
import { searchAll, type SearchKind } from '@/queries/search';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * GET /api/search?q=…&kinds=card,chunk,block&limit=30
 * ---------------------------------------------------------------------------
 * 全库检索。响应里带上 limitations —— 界面要如实告知检索能力的边界，
 * 而不是让用户以为这是语义搜索然后困惑于为什么搜不到近义词。
 */

export const dynamic = 'force-dynamic';

const VALID_KINDS: SearchKind[] = ['card', 'chunk', 'block'];

export async function GET(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const url = new URL(request.url);
  const q = url.searchParams.get('q') ?? '';

  const kindsParam = url.searchParams.get('kinds');
  const kinds = kindsParam
    ? (kindsParam
        .split(',')
        .map((k) => k.trim())
        .filter((k): k is SearchKind => VALID_KINDS.includes(k as SearchKind)) as SearchKind[])
    : undefined;

  const limitRaw = Number(url.searchParams.get('limit') ?? '30');
  const limit = Number.isFinite(limitRaw) ? limitRaw : 30;

  if (q.trim() === '') {
    return ok({
      query: '',
      hits: [],
      counts: { card: 0, chunk: 0, block: 0, total: 0 },
      tooShort: false,
      elapsedMs: 0,
    });
  }

  const result = await searchAll(userId, q, {
    limit,
    kinds: kinds && kinds.length > 0 ? kinds : undefined,
  });

  return ok(result);
}
