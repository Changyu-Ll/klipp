import { and, asc, eq, sql } from 'drizzle-orm';

import { db } from '@/db';
import {
  categories,
  knowledgeBases,
  knowledgeBlocks,
  knowledgeVersions,
  sourceCards,
} from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * 类别管理
 * ---------------------------------------------------------------------------
 * GET  /api/categories   列出全部类别（含派生的条目数与卡片数）
 * POST /api/categories   新建类别
 *
 * ★ 重命名不改变 ID ★（spec §3.1）
 * 所以 PATCH 只改 name，id 恒定，知识库与历史卡片的关联不断。
 * 这条约束的实际价值：用户把「AI 产品设计」改名成「Agent 落地」后，
 * 之前所有卡片仍然归属正确，知识库版本历史也不断链。
 */

export const dynamic = 'force-dynamic';

export async function GET() {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
      kbId: knowledgeBases.id,
      versionNumber: knowledgeVersions.versionNumber,
      unreadCount: knowledgeBases.unreadCount,
      // 条目数一律派生，不存缓存列
      itemCount: sql<number>`(
        select count(*)::int from ${knowledgeBlocks}
        where ${knowledgeBlocks.versionId} = ${knowledgeBases.currentVersionId}
          and ${knowledgeBlocks.archived} = false
      )`,
      cardCount: sql<number>`(
        select count(*)::int from ${sourceCards}
        where ${sourceCards.categoryId} = ${categories.id}
          and ${sourceCards.deletedAt} is null
      )`,
    })
    .from(categories)
    .leftJoin(knowledgeBases, eq(knowledgeBases.categoryId, categories.id))
    .leftJoin(knowledgeVersions, eq(knowledgeBases.currentVersionId, knowledgeVersions.id))
    .where(eq(categories.userId, userId))
    .orderBy(asc(categories.sortOrder));

  return ok({ categories: rows });
}

export async function POST(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const name = typeof (body as { name?: unknown }).name === 'string' ? (body as { name: string }).name.trim() : '';
  if (name === '') return fail(400, 'MISSING_NAME', '请提供类别名');
  if (name.length > 60) return fail(400, 'NAME_TOO_LONG', '类别名不要超过 60 个字');

  const dup = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.name, name)))
    .limit(1);
  if (dup[0]) return fail(409, 'CATEGORY_EXISTS', `已存在同名类别「${name}」`);

  const slug =
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'cat';
  const id = `kb-${slug}-${Math.random().toString(36).slice(2, 7)}`;

  const existing = await db
    .select({ sortOrder: categories.sortOrder })
    .from(categories)
    .where(eq(categories.userId, userId))
    .orderBy(asc(categories.sortOrder));
  const nextOrder = (existing[existing.length - 1]?.sortOrder ?? 0) + 1;

  await db.insert(categories).values({ id, userId, name, sortOrder: nextOrder });
  await db.insert(knowledgeBases).values({ id, userId, categoryId: id, name });

  // 建 v1 空版本，让知识库从一开始就有可指向的 currentVersionId
  const version = await db
    .insert(knowledgeVersions)
    .values({
      kbId: id,
      versionNumber: 1,
      parentVersionId: null,
      overview: '',
      changeSummary: '类别建立',
      changeCounts: {},
    })
    .returning({ id: knowledgeVersions.id });

  await db
    .update(knowledgeBases)
    .set({ currentVersionId: version[0]!.id })
    .where(eq(knowledgeBases.id, id));

  return ok({ id, name, sortOrder: nextOrder, itemCount: 0, cardCount: 0 }, 201);
}
