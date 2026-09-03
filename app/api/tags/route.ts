import { and, asc, count, eq } from 'drizzle-orm';

import { db } from '@/db';
import { cardTags, tags } from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { TAG_KINDS, type TagKind } from '@/lib/constants';
import { getOwnerUserId } from '@/queries/workbench';

/**
 * 标签管理
 * ---------------------------------------------------------------------------
 * GET  /api/tags              列出三类标签（含使用次数）
 * POST /api/tags              给某张卡片加标签（source=human）
 *
 * ★ AI 建议与人工修改必须分开存 ★（spec §3.1）
 * card_tags 上的 source 字段区分二者，用于评估推荐准确率。
 * 所以人工加的标签记 source='human'，人工删掉 AI 建议的标签时
 * 不物理删除，而是置 removedByUser=true —— 否则「AI 建议了什么但被拒了」
 * 这个信息就丢了，推荐准确率也就算不出来。
 */

export const dynamic = 'force-dynamic';

function normalizeTagName(name: string): string {
  return name.toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

function isTagKind(v: unknown): v is TagKind {
  return typeof v === 'string' && (TAG_KINDS as readonly string[]).includes(v);
}

export async function GET() {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const rows = await db
    .select({
      id: tags.id,
      kind: tags.kind,
      name: tags.name,
      normalizedName: tags.normalizedName,
      usageCount: count(cardTags.id),
    })
    .from(tags)
    .leftJoin(cardTags, and(eq(cardTags.tagId, tags.id), eq(cardTags.removedByUser, false)))
    .where(eq(tags.userId, userId))
    .groupBy(tags.id, tags.kind, tags.name, tags.normalizedName)
    .orderBy(asc(tags.kind), asc(tags.name));

  const grouped: Record<TagKind, typeof rows> = { topic: [], form: [], use: [] };
  for (const row of rows) {
    grouped[row.kind].push({ ...row, usageCount: Number(row.usageCount) });
  }

  return ok({ tags: grouped, total: rows.length });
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
  const o = (body ?? {}) as { cardId?: unknown; kind?: unknown; name?: unknown };

  if (typeof o.cardId !== 'string' || o.cardId.trim() === '') {
    return fail(400, 'MISSING_CARD_ID', '请提供 cardId');
  }
  if (!isTagKind(o.kind)) {
    return fail(400, 'BAD_KIND', `kind 必须是 ${TAG_KINDS.join(' / ')} 之一`);
  }
  const name = typeof o.name === 'string' ? o.name.trim().replace(/[，。、；：!?！？]/g, '') : '';
  if (name === '') return fail(400, 'MISSING_NAME', '请提供标签名');
  if (name.length > 12) return fail(400, 'NAME_TOO_LONG', '标签名不要超过 12 个字');

  const normalized = normalizeTagName(name);
  const kind = o.kind;

  // 同义归一：同一 kind 下 normalizedName 相同即视为同一个标签
  const existing = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.userId, userId), eq(tags.kind, kind), eq(tags.normalizedName, normalized)))
    .limit(1);

  let tagId = existing[0]?.id;
  let reusedExisting = Boolean(tagId);
  if (!tagId) {
    const created = await db
      .insert(tags)
      .values({ userId, kind, name, normalizedName: normalized })
      .returning({ id: tags.id });
    tagId = created[0]!.id;
    reusedExisting = false;
  }

  // 该卡片上可能已有这个标签（含被人工删过的），先看有没有
  const link = await db
    .select({ id: cardTags.id, source: cardTags.source, removedByUser: cardTags.removedByUser })
    .from(cardTags)
    .where(and(eq(cardTags.cardId, o.cardId), eq(cardTags.tagId, tagId)))
    .limit(1);

  if (link[0]) {
    if (link[0].removedByUser) {
      // 之前被删过又加回来：恢复即可，保留原 source 以免污染推荐准确率统计
      await db.update(cardTags).set({ removedByUser: false }).where(eq(cardTags.id, link[0].id));
      return ok({ tagId, name, kind, restored: true, reusedExisting });
    }
    return ok({ tagId, name, kind, alreadyPresent: true, reusedExisting });
  }

  await db.insert(cardTags).values({
    cardId: o.cardId,
    tagId,
    // 人工添加
    source: 'human',
    confidence: null,
  });

  return ok({ tagId, name, kind, reusedExisting }, 201);
}

/**
 * DELETE /api/tags?cardId=…&tagId=…   从卡片上移除标签
 * DELETE /api/tags?tagId=…            彻底删除标签本身（连带所有关联）
 */
export async function DELETE(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  const url = new URL(request.url);
  const tagId = url.searchParams.get('tagId');
  const cardId = url.searchParams.get('cardId');

  if (!tagId) return fail(400, 'MISSING_TAG_ID', '请提供 tagId');

  const owned = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.userId, userId), eq(tags.id, tagId)))
    .limit(1);
  if (!owned[0]) return fail(404, 'TAG_NOT_FOUND', '标签不存在');

  if (cardId) {
    const link = await db
      .select({ id: cardTags.id, source: cardTags.source })
      .from(cardTags)
      .where(and(eq(cardTags.cardId, cardId), eq(cardTags.tagId, tagId)))
      .limit(1);
    if (!link[0]) return fail(404, 'LINK_NOT_FOUND', '这张卡片上没有该标签');

    if (link[0].source === 'ai') {
      // ★ AI 建议的标签被人工删掉时，标记而不物理删除 ★
      // 否则「AI 建议了什么但被用户拒了」这个信息就丢了，
      // 而它正是计算推荐准确率的分母。
      await db.update(cardTags).set({ removedByUser: true }).where(eq(cardTags.id, link[0].id));
      return ok({ tagId, cardId, action: 'marked_removed', reason: '保留 AI 建议记录以便评估推荐准确率' });
    }

    // 人工加的标签直接删 —— 它不参与推荐准确率统计
    await db.delete(cardTags).where(eq(cardTags.id, link[0].id));
    return ok({ tagId, cardId, action: 'deleted' });
  }

  // 删标签本身。关联由外键级联清掉。
  const usage = await db
    .select({ n: count() })
    .from(cardTags)
    .where(and(eq(cardTags.tagId, tagId), eq(cardTags.removedByUser, false)));

  await db.delete(tags).where(eq(tags.id, tagId));
  return ok({
    tagId,
    name: owned[0].name,
    action: 'deleted_tag',
    affectedCards: Number(usage[0]?.n ?? 0),
  });
}

/**
 * PATCH /api/tags   重命名标签
 * 重命名不改 id，所有卡片关联自动跟随。
 */
export async function PATCH(request: Request) {
  const userId = await getOwnerUserId();
  if (!userId) return fail(503, 'NOT_SEEDED', '数据库还没有初始化');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }
  const o = (body ?? {}) as { tagId?: unknown; name?: unknown };

  if (typeof o.tagId !== 'string' || o.tagId.trim() === '') {
    return fail(400, 'MISSING_TAG_ID', '请提供 tagId');
  }
  const name = typeof o.name === 'string' ? o.name.trim().replace(/[，。、；：!?！？]/g, '') : '';
  if (name === '') return fail(400, 'MISSING_NAME', '请提供新的标签名');
  if (name.length > 12) return fail(400, 'NAME_TOO_LONG', '标签名不要超过 12 个字');

  const found = await db
    .select({ id: tags.id, kind: tags.kind, name: tags.name })
    .from(tags)
    .where(and(eq(tags.userId, userId), eq(tags.id, o.tagId)))
    .limit(1);
  if (!found[0]) return fail(404, 'TAG_NOT_FOUND', '标签不存在');

  const normalized = normalizeTagName(name);
  const dup = await db
    .select({ id: tags.id })
    .from(tags)
    .where(
      and(eq(tags.userId, userId), eq(tags.kind, found[0].kind), eq(tags.normalizedName, normalized)),
    )
    .limit(1);
  if (dup[0] && dup[0].id !== found[0].id) {
    return fail(409, 'TAG_EXISTS', `该类别下已存在语义相同的标签「${name}」`);
  }

  await db.update(tags).set({ name, normalizedName: normalized }).where(eq(tags.id, found[0].id));
  return ok({ tagId: found[0].id, name, previousName: found[0].name, kind: found[0].kind });
}
