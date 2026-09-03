import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import { categories, knowledgeBases, sourceCards, tags } from '@/db/schema';
import { fail, ok } from '@/lib/api';
import { STAGES, STEP, type StepStatus } from '@/lib/constants';
import { generateAndPersistTags } from '@/services/analyze-card';

/**
 * POST /api/cards/[id]/confirm-category
 * ---------------------------------------------------------------------------
 * 用户确认低置信度卡片的类别（对应 store.confirmCategory）。
 *
 * ★ 类别变更后三类标签必须基于新类别重新生成 ★（klipp-spec.md §2.2）
 * 理由是标签受类别语境约束：同一篇 vLLM 文章归入「LLM 推理与服务化」时
 * 该打「连续批处理」，归入「秋招」时该打「面试准备」。沿用旧标签会让
 * 筛选结果与类别语义脱节。
 *
 * 支持顺带新建类别 —— spec §2.2 明确写了「要求用户选择或新建」，
 * 没有新建入口的话「或新建」这个分支落不了地。
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'BAD_JSON', '请求体不是合法的 JSON');
  }
  const obj = (body ?? {}) as { categoryId?: unknown; newCategoryName?: unknown };

  const cardRows = await db
    .select({
      id: sourceCards.id,
      userId: sourceCards.userId,
      title: sourceCards.title,
      summaryShort: sourceCards.summaryShort,
      points: sourceCards.points,
      categoryId: sourceCards.categoryId,
      stepStatus: sourceCards.stepStatus,
    })
    .from(sourceCards)
    .where(eq(sourceCards.id, id))
    .limit(1);

  const card = cardRows[0];
  if (!card) return fail(404, 'CARD_NOT_FOUND', '卡片不存在');

  /* ---- 确定目标类别：选既有的，或新建一个 ---------------------------- */
  let targetId: string;
  let targetName: string;

  if (typeof obj.newCategoryName === 'string' && obj.newCategoryName.trim() !== '') {
    const name = obj.newCategoryName.trim();
    if (name.length > 60) {
      return fail(400, 'NAME_TOO_LONG', '类别名不要超过 60 个字');
    }

    const dup = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.userId, card.userId), eq(categories.name, name)))
      .limit(1);
    if (dup[0]) {
      return fail(409, 'CATEGORY_EXISTS', `已存在同名类别「${name}」，请直接选择它`);
    }

    const created = await createCategory(card.userId, name);
    targetId = created.id;
    targetName = created.name;
  } else if (typeof obj.categoryId === 'string' && obj.categoryId.trim() !== '') {
    const found = await db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(and(eq(categories.userId, card.userId), eq(categories.id, obj.categoryId.trim())))
      .limit(1);
    if (!found[0]) return fail(404, 'CATEGORY_NOT_FOUND', '类别不存在');
    targetId = found[0].id;
    targetName = found[0].name;
  } else {
    return fail(400, 'MISSING_CATEGORY', '请提供 categoryId，或用 newCategoryName 新建一个类别');
  }

  const changed = card.categoryId !== targetId;

  /* ---- 重新生成标签 --------------------------------------------------
     只在类别真的变了、或之前没生成过标签时才跑 —— 省一次模型调用。 */
  let regenerated = false;
  let newTags: Record<string, string[]> | null = null;

  const hadTags = await db
    .select({ id: tags.id })
    .from(tags)
    .where(eq(tags.userId, card.userId))
    .limit(1);

  if (changed || hadTags.length === 0) {
    try {
      newTags = await generateAndPersistTags({
        cardId: id,
        userId: card.userId,
        categoryId: targetId,
        categoryName: targetName,
        title: card.title,
        summaryShort: card.summaryShort,
        points: (card.points ?? []).map((p) => p.text),
        // 人工确认 = 确定，置信度记 1
        confidence: 1,
      });
      regenerated = true;
    } catch (error) {
      // 标签生成失败不该阻塞类别确认 —— 类别是用户的决定，已经作数了。
      // 如实返回，用户可以单独重试标签。
      return ok({
        cardId: id,
        categoryId: targetId,
        categoryName: targetName,
        tagsRegenerated: false,
        tags: null,
        nextStep: 'integrate',
        warning: {
          code: 'TAGS_REGEN_FAILED',
          message: '类别已确认，但标签重新生成失败，可稍后单独重试。',
          detail: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  const stepStatus: StepStatus = { ...card.stepStatus, ai: STEP.OK, knowledge: STEP.PENDING };
  await db
    .update(sourceCards)
    .set({
      categoryId: targetId,
      // 人工确认后置信度记 1，且不再是「待确认」
      categoryConf: 1,
      categoryCandidates: null,
      categoryPendingReview: false,
      stage: STAGES.AI,
      stepStatus,
      stageNote: '正在写入知识库',
      updatedAt: new Date(),
    })
    .where(eq(sourceCards.id, id));

  return ok({
    cardId: id,
    categoryId: targetId,
    categoryName: targetName,
    categoryChanged: changed,
    tagsRegenerated: regenerated,
    tags: newTags,
    nextStep: 'integrate',
  });
}

/**
 * 新建类别，同时建对应的知识库与 v1 空版本。
 *
 * 三者必须一起建：知识库没有 currentVersionId 时，
 * 派生 itemCount 的子查询会拿不到值，界面上的计数器会是空的。
 */
async function createCategory(userId: string, name: string): Promise<{ id: string; name: string }> {
  // id 用 slug 化的名字加随机后缀。可读且稳定 ——
  // 类别重命名不改 id（spec §3.1），所以 id 里带原名只是便于排查，不是语义依赖。
  const slug =
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'cat';
  const id = `kb-${slug}-${Math.random().toString(36).slice(2, 7)}`;

  const maxOrder = await db
    .select({ sortOrder: categories.sortOrder })
    .from(categories)
    .where(eq(categories.userId, userId))
    .orderBy(asc(categories.sortOrder));
  const nextOrder = (maxOrder[maxOrder.length - 1]?.sortOrder ?? 0) + 1;

  await db.insert(categories).values({ id, userId, name, sortOrder: nextOrder });
  await db.insert(knowledgeBases).values({ id, userId, categoryId: id, name });

  // v1 空版本：让知识库从建立起就有可指向的 currentVersionId
  const { knowledgeVersions } = await import('@/db/schema');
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

  return { id, name };
}
