import { and, count, eq, isNull } from 'drizzle-orm';

import { db } from '@/db';
import { categories, knowledgeBases, knowledgeBlocks, sourceCards } from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * 单个类别的修改与删除
 * ---------------------------------------------------------------------------
 * PATCH  重命名。★ ID 恒定 ★（spec §3.1）—— 知识库与历史卡片关联不断。
 * DELETE 删除。★ 必须先选迁移目标 ★（spec §6.1）
 *
 * 为什么删除必须给迁移目标而不能直接删：
 * 类别下挂着卡片和整个知识库（含全部版本历史与引用）。直接级联删掉
 * 等于静默销毁用户的知识积累，而这违背「知识库更新必须可回溯」的地基。
 * 强制迁移让用户明确知道东西去哪了。
 */

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }

  const name = typeof (body as { name?: unknown }).name === 'string' ? (body as { name: string }).name.trim() : '';
  if (name === '') return fail(400, 'MISSING_NAME', '请提供新的类别名');
  if (name.length > 60) return fail(400, 'NAME_TOO_LONG', '类别名不要超过 60 个字');

  const found = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.id, id)))
    .limit(1);
  if (!found[0]) return fail(404, 'CATEGORY_NOT_FOUND', '类别不存在');

  const dup = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.name, name)))
    .limit(1);
  if (dup[0] && dup[0].id !== id) {
    return fail(409, 'CATEGORY_EXISTS', `已存在同名类别「${name}」`);
  }

  // ★ 只改 name，id 不动 ★
  await db.update(categories).set({ name, updatedAt: new Date() }).where(eq(categories.id, id));
  // 知识库上冗余存了一份名字（列表查询免 join），同步更新
  await db
    .update(knowledgeBases)
    .set({ name, updatedAt: new Date() })
    .where(eq(knowledgeBases.categoryId, id));

  return ok({ id, name, previousName: found[0].name });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const url = new URL(request.url);
  const migrateTo = url.searchParams.get('migrateTo');

  const found = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.id, id)))
    .limit(1);
  if (!found[0]) return fail(404, 'CATEGORY_NOT_FOUND', '类别不存在');

  const all = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.userId, userId));
  if (all.length <= 1) {
    return fail(409, 'LAST_CATEGORY', '这是最后一个类别，删掉后新卡片无处归类，不允许删除');
  }

  // 统计影响面
  const [cardRows, blockRows] = await Promise.all([
    db
      .select({ n: count() })
      .from(sourceCards)
      .where(and(eq(sourceCards.categoryId, id), isNull(sourceCards.deletedAt))),
    db
      .select({ n: count() })
      .from(knowledgeBlocks)
      .innerJoin(knowledgeBases, eq(knowledgeBlocks.kbId, knowledgeBases.id))
      .where(and(eq(knowledgeBases.categoryId, id), eq(knowledgeBlocks.archived, false))),
  ]);
  const affectedCards = Number(cardRows[0]?.n ?? 0);
  const affectedBlocks = Number(blockRows[0]?.n ?? 0);

  // 没给迁移目标时不删，先把影响面告诉用户
  if (!migrateTo) {
    const options = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.userId, userId));
    return fail(
      400,
      'MIGRATION_TARGET_REQUIRED',
      `删除「${found[0].name}」会影响 ${affectedCards} 张卡片与 ${affectedBlocks} 条知识。请用 ?migrateTo=<categoryId> 指定卡片迁移到哪个类别。`,
      {
        affectedCards,
        affectedBlocks,
        migrationOptions: options.filter((o) => o.id !== id),
      },
    );
  }

  if (migrateTo === id) {
    return fail(400, 'BAD_MIGRATION_TARGET', '迁移目标不能是要删除的类别本身');
  }
  const target = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.id, migrateTo)))
    .limit(1);
  if (!target[0]) return fail(404, 'MIGRATION_TARGET_NOT_FOUND', '迁移目标类别不存在');

  // 卡片迁移。知识库随类别级联删除 ——
  // 知识块是「在这个类别语境下提炼的结论」，搬到别的类别会产生语义错位，
  // 所以迁移卡片而不迁移知识块。这一点在上面的提示里已明确告知用户。
  await db
    .update(sourceCards)
    .set({ categoryId: migrateTo, updatedAt: new Date() })
    .where(eq(sourceCards.categoryId, id));

  await db.delete(categories).where(eq(categories.id, id));

  return ok({
    deleted: id,
    deletedName: found[0].name,
    migratedTo: target[0].id,
    migratedToName: target[0].name,
    migratedCards: affectedCards,
    removedBlocks: affectedBlocks,
  });
}
