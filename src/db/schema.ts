/**
 * 数据库 Schema · 18 张表
 * ---------------------------------------------------------------------------
 * 依据 design/klipp-spec.md §3.1 的 12 个实体，另加 6 张表（理由见各表注释）。
 *
 * 版本模型是本文件最关键的设计决策，先说清楚：
 *
 *   knowledge_blocks 采用「版本内快照」模型 —— 每个版本持有该版本下完整的知识块行，
 *   块的逻辑身份由 blockKey 跨版本保持稳定。
 *
 *   为什么不用「可变块 + 增量表」：
 *   规格要求「每次更新产生不可变新版本，不能无痕覆盖」。若块行可变，
 *   「恢复到任意历史版本」就得靠回放增量重建，任何一次回放 bug 都会静默篡改历史，
 *   而这恰恰是产品地基第 2 条要防的事。快照模型让每个版本自身即为完整事实，
 *   恢复动作退化为「把旧版本的行复制成新版本」，不存在重建逻辑，也就不存在重建 bug。
 *
 *   代价是未变更的块会跨版本重复存储。按每类别十余块、每次更新一个新版本估算，
 *   这个量级下的冗余可以忽略，用它换取历史不可篡改是合适的交换。
 */

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import type {
  BlockSection,
  ChangeType,
  CitationLevel,
  ImpactType,
  Resolution,
  Stage,
  StepStatus,
  TagKind,
} from '@/lib/constants';

/* ==========================================================================
   1. users
   --------------------------------------------------------------------------
   规格外新增。作品集是单用户，但让 userId 成为真正的外键而不是散落各处的
   魔法字符串，是为了让「删除用户数据」（spec §10）能靠级联一次做干净。
   ========================================================================== */

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 255 }),
  displayName: varchar('display_name', { length: 120 }).notNull().default('owner'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/* ==========================================================================
   2. categories
   --------------------------------------------------------------------------
   spec §3.1：重命名不改变 ID，知识库与历史卡片关联不断。
   因此 name 可变而 id 恒定，UI 一律按 id 关联。
   ========================================================================== */

export const categories = pgTable(
  'categories',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 200 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('categories_user_idx').on(t.userId)],
);

/* ==========================================================================
   3. source_cards
   --------------------------------------------------------------------------
   spec §3.1：一张卡片唯一归属一个主类别；stepStatus 五状态独立存储。
   stepStatus 用 jsonb 而非五个列，是为了让 store 的 action 语义
   （cur.stepStatus.parse = 'ok'）一一对应，不需要改写调用方。

   points 存 jsonb 数组，每项 { text, evidenceChunkIndex, evidenceQuote } ——
   要点必须携带原文依据，这是 §3 产品判断第 1 条的可视化落点。
   ========================================================================== */

export const sourceCards = pgTable(
  'source_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** 用户提交的原始输入 */
    rawUrl: text('raw_url').notNull(),
    /** 规范化后的 URL（补协议、去追踪参数、去尾斜杠） */
    url: text('url').notNull(),
    /** url 的 sha256，用于用户内去重的唯一索引（URL 可能超出索引长度上限） */
    urlHash: varchar('url_hash', { length: 64 }).notNull(),
    site: varchar('site', { length: 253 }).notNull().default(''),

    /** 标题来自网页解析，非 AI 生成 */
    title: text('title').notNull().default(''),
    /** 一句话摘要，≤60 汉字（AI） */
    summaryShort: text('summary_short').notNull().default(''),
    /** 核心摘要，100-250 字（AI） */
    summaryFull: text('summary_full').notNull().default(''),
    /** 干货要点，每项带原文依据 */
    points: jsonb('points')
      .$type<Array<{ text: string; evidenceChunkIndex: number | null; evidenceQuote: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),

    categoryId: varchar('category_id', { length: 64 }).references(() => categories.id, {
      onDelete: 'set null',
    }),
    categoryConf: real('category_conf').notNull().default(0),
    /** 低置信度时的候选类别，每个候选必须带具体理由 */
    categoryCandidates: jsonb('category_candidates').$type<
      Array<{ id: string; conf: number; why: string }>
    >(),
    /** 0.55–0.79 区间落类但标待确认 */
    categoryPendingReview: boolean('category_pending_review').notNull().default(false),

    stage: varchar('stage', { length: 32 }).$type<Stage>().notNull(),
    stepStatus: jsonb('step_status').$type<StepStatus>().notNull(),
    stageNote: varchar('stage_note', { length: 120 }).notNull().default(''),
    failReason: varchar('fail_reason', { length: 64 }),
    failDetail: text('fail_detail'),

    /** 正文来自用户手工粘贴（PRD 7.2 允许的降级路径），需单独记录以便审计 */
    isManualText: boolean('is_manual_text').notNull().default(false),
    /** 种子数据标记，用于区分「历史积累」与用户真实操作 */
    isSeed: boolean('is_seed').notNull().default(false),

    /** 回收站：非空即已删除，保留 30 天后由惰性清理物理删除 */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('source_cards_user_url_uidx').on(t.userId, t.urlHash),
    index('source_cards_user_created_idx').on(t.userId, t.createdAt),
    index('source_cards_category_idx').on(t.categoryId),
    index('source_cards_stage_idx').on(t.stage),
    index('source_cards_deleted_idx').on(t.deletedAt),
  ],
);

/* ==========================================================================
   4. parsed_contents
   --------------------------------------------------------------------------
   spec §3.1：与卡片分离存储，含 contentHash、parserVersion、errorCode。
   分离的实际收益是「AI 失败不影响原文查看」—— 正文是独立事实源。
   ========================================================================== */

export const parsedContents = pgTable(
  'parsed_contents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),

    title: text('title').notNull().default(''),
    byline: text('byline'),
    excerpt: text('excerpt'),
    lang: varchar('lang', { length: 16 }),

    /** 纯文本正文 —— 事实源，绝不允许由模型生成 */
    textContent: text('text_content').notNull().default(''),
    contentLength: integer('content_length').notNull().default(0),
    contentHash: varchar('content_hash', { length: 64 }).notNull().default(''),

    parserVersion: varchar('parser_version', { length: 64 }).notNull(),
    /** ok | incomplete | failed */
    parseStatus: varchar('parse_status', { length: 32 }).notNull(),
    errorCode: varchar('error_code', { length: 64 }),

    /** http | manual | seed */
    fetchMethod: varchar('fetch_method', { length: 32 }).notNull(),
    httpStatus: integer('http_status'),
    /** 重定向链，SSRF 审计用 —— 每一跳都做过校验 */
    redirectChain: jsonb('redirect_chain').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    fetchDurationMs: integer('fetch_duration_ms'),

    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('parsed_contents_card_uidx').on(t.cardId)],
);

/* ==========================================================================
   5. content_chunks
   --------------------------------------------------------------------------
   规格外新增，但是必需的。judge-prompt.md §3 的 evidence_chunk_id 需要
   稳定引用「正文第几段」。若段落只以数组形式存在正文里，
   引用就无法作为外键约束，知识块也点不回原文对应段落。
   chunkIndex 从 1 开始，与 Prompt 里的 [¶n] 编号一致。
   ========================================================================== */

export const contentChunks = pgTable(
  'content_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),
    parsedContentId: uuid('parsed_content_id')
      .notNull()
      .references(() => parsedContents.id, { onDelete: 'cascade' }),
    /** 段落编号，从 1 开始，对应 Prompt 中的 [¶n] */
    chunkIndex: integer('chunk_index').notNull(),
    text: text('text').notNull(),
    charCount: integer('char_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('content_chunks_parsed_index_uidx').on(t.parsedContentId, t.chunkIndex),
    index('content_chunks_card_idx').on(t.cardId),
  ],
);

/* ==========================================================================
   6. snapshots
   --------------------------------------------------------------------------
   spec §3.1：按类型分层；内容变化时新增版本不覆盖。
   本次范围只实现 reader_html（§7.3：截图先不做），
   但 type 与 version 字段保留，语义完整。
   ========================================================================== */

export const snapshots = pgTable(
  'snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),
    /** reader_html | screenshot | full_archive */
    type: varchar('type', { length: 32 }).notNull(),
    version: integer('version').notNull().default(1),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    /** 已清洗的 HTML（脚本、事件属性、危险 URL 已剔除） */
    content: text('content'),
    byteSize: integer('byte_size').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('snapshots_card_type_version_uidx').on(t.cardId, t.type, t.version),
    index('snapshots_card_idx').on(t.cardId),
  ],
);

/* ==========================================================================
   7. tags
   --------------------------------------------------------------------------
   spec §3.1：三类固定（topic/form/use）；记录 normalizedName 做同义归一。
   ========================================================================== */

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 16 }).$type<TagKind>().notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    /** 小写去空格去标点后的形式，用于同义归一 */
    normalizedName: varchar('normalized_name', { length: 120 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tags_user_kind_norm_uidx').on(t.userId, t.kind, t.normalizedName)],
);

/* ==========================================================================
   8. card_tags
   --------------------------------------------------------------------------
   spec §3.1 的关键点：AI 建议与人工修改必须分开存，用于评估推荐准确率。
   所以 source 与 confidence 都落在关联表上，不能只存最终结果。
   ========================================================================== */

export const cardTags = pgTable(
  'card_tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    /** ai | human */
    source: varchar('source', { length: 16 }).notNull(),
    confidence: real('confidence'),
    /** AI 建议过但被用户删掉 —— 保留记录用于计算推荐准确率 */
    removedByUser: boolean('removed_by_user').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('card_tags_card_tag_uidx').on(t.cardId, t.tagId),
    index('card_tags_tag_idx').on(t.tagId),
  ],
);

/* ==========================================================================
   9. processing_jobs
   --------------------------------------------------------------------------
   spec §3.1：每步骤一条，含 attempt、errorCode、traceId。
   这张表是「失败可观测」的落点 —— 每步的耗时与错误码天然分离，
   便于定位是抓取慢还是模型慢（CODEBUDDY-PROMPT §4.2 理由 3）。
   ========================================================================== */

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),
    /** meta | parse | snapshot | ai | knowledge */
    step: varchar('step', { length: 32 }).notNull(),
    /** pending | running | ok | fail | skipped */
    status: varchar('status', { length: 16 }).notNull(),
    attempt: integer('attempt').notNull().default(1),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessage: text('error_message'),
    traceId: varchar('trace_id', { length: 64 }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('processing_jobs_card_step_idx').on(t.cardId, t.step),
    index('processing_jobs_trace_idx').on(t.traceId),
  ],
);

/* ==========================================================================
   10. knowledge_bases
   --------------------------------------------------------------------------
   spec §3.1：持有 currentVersionId。
   注意这里没有 itemCount 列 —— 条目数一律由 knowledge_blocks 实时计数派生。
   demo 里 itemCount 是装饰性数字（19 而实际只有 2 块），
   保留它会让「知识库真的变了」变成一个骗人的计数器。
   ========================================================================== */

export const knowledgeBases = pgTable(
  'knowledge_bases',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    categoryId: varchar('category_id', { length: 64 })
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    /** 冗余存一份类别名，便于列表查询免 join；类别重命名时同步更新 */
    name: varchar('name', { length: 200 }).notNull(),
    /** 指向 knowledge_versions，循环引用故不加 FK 约束，由应用层事务保证 */
    currentVersionId: uuid('current_version_id'),
    /** 未读裁定数，仅 CONFLICT 累加 */
    unreadCount: integer('unread_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('knowledge_bases_category_uidx').on(t.categoryId),
    index('knowledge_bases_user_idx').on(t.userId),
  ],
);

/* ==========================================================================
   11. knowledge_versions
   --------------------------------------------------------------------------
   spec §3.1：不可变，含 parentVersionId、changeSummary。
   「不可变」在本 schema 里是字面意义的：这张表只 INSERT，永不 UPDATE。
   overview（类别概览）挂在版本上而非知识库上，因为概览本身也会随版本演进。
   ========================================================================== */

export const knowledgeVersions = pgTable(
  'knowledge_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kbId: varchar('kb_id', { length: 64 })
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    parentVersionId: uuid('parent_version_id'),

    /** 类别概览，知识库全页六段结构的第一段 */
    overview: text('overview').notNull().default(''),
    changeSummary: text('change_summary').notNull().default(''),
    /** 各判定类型的计数，如 { ADD: 2, ENRICH: 1 } */
    changeCounts: jsonb('change_counts')
      .$type<Partial<Record<ImpactType, number>>>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    /** 触发本次版本的来源卡片 */
    createdByCardId: uuid('created_by_card_id').references(() => sourceCards.id, {
      onDelete: 'set null',
    }),
    /** 若由冲突裁定产生，记录是哪个出口 */
    createdByResolution: varchar('created_by_resolution', { length: 32 }).$type<Resolution>(),
    /** 若为恢复历史版本产生，记录恢复自哪个版本 */
    restoredFromVersionId: uuid('restored_from_version_id'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('knowledge_versions_kb_number_uidx').on(t.kbId, t.versionNumber),
    index('knowledge_versions_kb_created_idx').on(t.kbId, t.createdAt),
  ],
);

/* ==========================================================================
   12. knowledge_blocks
   --------------------------------------------------------------------------
   spec §3.1：含 changeType、userLocked。
   每行属于且仅属于一个版本（见文件头的版本模型说明）。
   blockKey 是跨版本稳定的逻辑身份：同一条知识在 v3 与 v4 里是两行，
   但 blockKey 相同，因此 diff 与 userLocked 都能跨版本对齐。
   ========================================================================== */

export const knowledgeBlocks = pgTable(
  'knowledge_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kbId: varchar('kb_id', { length: 64 })
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => knowledgeVersions.id, { onDelete: 'cascade' }),
    /** 跨版本稳定的逻辑身份 */
    blockKey: varchar('block_key', { length: 64 }).notNull(),

    section: varchar('section', { length: 32 }).$type<BlockSection>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** ENRICH 追加的补充说明，不改写 body 本身 */
    enrichNote: text('enrich_note'),

    changeType: varchar('change_type', { length: 16 }).$type<ChangeType>(),
    /** 用户手工编辑过 —— 后续 AI 更新不得覆盖 */
    userLocked: boolean('user_locked').notNull().default(false),
    /** 被裁定归档，仍在版本里可见但不计入现行知识 */
    archived: boolean('archived').notNull().default(false),
    /** 若由冲突裁定产生，记录是哪个出口 */
    fromResolution: varchar('from_resolution', { length: 32 }).$type<Resolution>(),

    orderIndex: integer('order_index').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('knowledge_blocks_version_key_uidx').on(t.versionId, t.blockKey),
    index('knowledge_blocks_kb_idx').on(t.kbId),
    index('knowledge_blocks_version_idx').on(t.versionId),
  ],
);

/* ==========================================================================
   13. knowledge_citations
   --------------------------------------------------------------------------
   spec §3.1：blockId + cardId + chunkId + quote，引用覆盖率必须 100%。

   cardId / chunkId 允许为空，但这个「允许」是有边界的：
   只有 isSeed 来源的块可以是 source_only（部分历史来源没有可抓取的 URL，
   不为它编造段落号）。运行时新入库的块强制 chunk 级，写库前校验，不达标不写入。
   ========================================================================== */

export const knowledgeCitations = pgTable(
  'knowledge_citations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    blockId: uuid('block_id')
      .notNull()
      .references(() => knowledgeBlocks.id, { onDelete: 'cascade' }),
    cardId: uuid('card_id').references(() => sourceCards.id, { onDelete: 'set null' }),
    chunkId: uuid('chunk_id').references(() => contentChunks.id, { onDelete: 'set null' }),

    /** 引用的原文片段，必须是正文中的连续文本 */
    quote: text('quote').notNull().default(''),
    /** 人类可读的来源标注，如 "arxiv.org · Lost in the Middle ¶4" */
    sourceLabel: text('source_label').notNull(),
    /** chunk（可点回原文段落）| source_only（仅来源标注） */
    citationLevel: varchar('citation_level', { length: 16 })
      .$type<CitationLevel>()
      .notNull()
      .default('chunk'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('knowledge_citations_block_idx').on(t.blockId),
    index('knowledge_citations_card_idx').on(t.cardId),
  ],
);

/* ==========================================================================
   14. ai_feedbacks
   --------------------------------------------------------------------------
   spec §3.1：记录 originalOutput / finalOutput / action，构成质量反馈闭环。
   这张表让「AI 接受率」可计算 —— 用户改了什么、改了多少，都留痕。
   ========================================================================== */

export const aiFeedbacks = pgTable(
  'ai_feedbacks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => sourceCards.id, { onDelete: 'cascade' }),
    /** summarize_content | recommend_category | generate_typed_tags | plan_knowledge_update */
    taskType: varchar('task_type', { length: 48 }).notNull(),

    model: varchar('model', { length: 120 }).notNull(),
    /** 对应 Prompt 的版本标识，改 Prompt 后可分段统计 */
    promptVersion: varchar('prompt_version', { length: 64 }).notNull(),
    /** 结构化输出模式实际走的是哪条：json_schema 或 json_object */
    structuredMode: varchar('structured_mode', { length: 24 }).notNull(),

    originalOutput: jsonb('original_output'),
    finalOutput: jsonb('final_output'),
    /** accepted | edited | rejected */
    action: varchar('action', { length: 16 }).notNull().default('accepted'),

    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    latencyMs: integer('latency_ms'),
    /** Schema 校验失败重试过几次 */
    retryCount: integer('retry_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ai_feedbacks_card_task_idx').on(t.cardId, t.taskType),
    index('ai_feedbacks_task_created_idx').on(t.taskType, t.createdAt),
  ],
);

/* ==========================================================================
   15. disputes
   --------------------------------------------------------------------------
   规格外新增。分歧与 knowledge_versions 是不同生命周期的东西：
   一条分歧可以横跨多个版本长期未决（§3 产品判断第 3 条：不自动消失），
   把它塞进版本表会污染「版本不可变」的语义。

   outcomes 用 jsonb 存三个出口的配置（label / effect / newBlock / archiveBlockKey /
   versionSummary）。它是固定形状的配置块、不参与关联查询，独立成表只会多一次 join。
   ========================================================================== */

export const disputes = pgTable(
  'disputes',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    kbId: varchar('kb_id', { length: 64 })
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: 'cascade' }),
    /** open | resolved */
    status: varchar('status', { length: 16 }).notNull().default('open'),
    topic: text('topic').notNull(),
    /** 为什么这是真冲突而非误判 —— 裁定屏必须向用户解释清楚 */
    why: text('why').notNull(),

    /** 既有结论侧 */
    oldBlockKey: varchar('old_block_key', { length: 64 }),
    oldLabel: varchar('old_label', { length: 64 }).notNull().default('既有结论'),
    oldBody: text('old_body').notNull(),
    oldQuote: text('old_quote').notNull().default(''),
    oldSourceLabel: text('old_source_label').notNull().default(''),
    oldChunkId: uuid('old_chunk_id').references(() => contentChunks.id, { onDelete: 'set null' }),
    oldCitedBy: integer('old_cited_by').notNull().default(0),

    /** 新证据侧 */
    newLabel: varchar('new_label', { length: 64 }).notNull().default('新证据'),
    newBody: text('new_body').notNull(),
    newQuote: text('new_quote').notNull().default(''),
    newSourceLabel: text('new_source_label').notNull().default(''),
    newChunkId: uuid('new_chunk_id').references(() => contentChunks.id, { onDelete: 'set null' }),

    /** 三个出口各自的后果配置 */
    outcomes: jsonb('outcomes')
      .$type<
        Partial<
          Record<
            Resolution,
            {
              label: string;
              recommended: boolean;
              effect: string;
              newBlock: { section: BlockSection; title: string; body: string; cite: string } | null;
              archiveBlockKey?: string | null;
              versionSummary: string;
            }
          >
        >
      >()
      .notNull()
      .default(sql`'{}'::jsonb`),

    triggeredByCardId: uuid('triggered_by_card_id').references(() => sourceCards.id, {
      onDelete: 'set null',
    }),
    resolution: varchar('resolution', { length: 32 }).$type<Resolution>(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('disputes_kb_status_idx').on(t.kbId, t.status)],
);

/* ==========================================================================
   16. change_feed_items
   --------------------------------------------------------------------------
   规格外新增。L2 变更流刷新后不能丢（spec §6.3：demo 刷新丢数据，真实现要落库）。
   isOpen 落库是因为 CONFLICT 默认展开、其余默认折叠是产品语义而非临时 UI 状态。
   ========================================================================== */

export const changeFeedItems = pgTable(
  'change_feed_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kbId: varchar('kb_id', { length: 64 })
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: 'cascade' }),
    cardId: uuid('card_id').references(() => sourceCards.id, { onDelete: 'cascade' }),

    /** ADD | ENRICH | CONFLICT —— DUPLICATE/IGNORE 不进变更流，进 silent_logs */
    type: varchar('type', { length: 16 }).$type<ImpactType>().notNull(),
    /** 折叠态显示的一行文本 */
    text: text('text').notNull(),
    /** 展开态显示的详情 */
    body: text('body').notNull().default(''),
    quote: text('quote').notNull().default(''),
    citeLabel: text('cite_label').notNull().default(''),
    evidenceChunkId: uuid('evidence_chunk_id').references(() => contentChunks.id, {
      onDelete: 'set null',
    }),

    kbVersionNumber: integer('kb_version_number'),
    blockKey: varchar('block_key', { length: 64 }),
    disputeId: varchar('dispute_id', { length: 64 }).references(() => disputes.id, {
      onDelete: 'cascade',
    }),

    /** CONFLICT 是唯一默认展开项 */
    isOpen: boolean('is_open').notNull().default(false),
    resolved: boolean('resolved').notNull().default(false),
    resolutionLabel: varchar('resolution_label', { length: 64 }),
    undone: boolean('undone').notNull().default(false),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('change_feed_user_created_idx').on(t.userId, t.createdAt),
    index('change_feed_kb_idx').on(t.kbId),
  ],
);

/* ==========================================================================
   17. silent_logs
   --------------------------------------------------------------------------
   规格外新增。DUPLICATE / IGNORE 不进主界面，但 §3 明确要求
   「静默≠不可审计」—— IGNORE 必须附 AI 理由。
   不落库就等于没有审计，所以这张表是产品诚实度的一部分，不是可选项。
   ========================================================================== */

export const silentLogs = pgTable(
  'silent_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cardId: uuid('card_id').references(() => sourceCards.id, { onDelete: 'cascade' }),
    kbId: varchar('kb_id', { length: 64 }).references(() => knowledgeBases.id, {
      onDelete: 'cascade',
    }),

    /** DUPLICATE | IGNORE */
    type: varchar('type', { length: 16 }).$type<ImpactType>().notNull(),
    /** AI 给出的理由 —— 静默不等于不可审计 */
    reason: text('reason').notNull(),
    relatedBlockKey: varchar('related_block_key', { length: 64 }),
    evidenceChunkId: uuid('evidence_chunk_id').references(() => contentChunks.id, {
      onDelete: 'set null',
    }),
    evidenceQuote: text('evidence_quote').notNull().default(''),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('silent_logs_user_created_idx').on(t.userId, t.createdAt)],
);

/* ==========================================================================
   18. rate_limits
   --------------------------------------------------------------------------
   规格外新增，且必须落库。Vercel Serverless 每次调用可能是新实例，
   用内存 Map 计数必然失效（§8 验收标准第 3 条）；而 §9.3 禁止引入 Redis
   作为第三个服务。落 PostgreSQL 是这两个约束下唯一成立的方案。

   scope='ip' 时 key 是 IP 的哈希（不存明文 IP，spec §10 要求日志不记录鉴权信息）；
   scope='global' 时 key 固定为 'all'。
   ========================================================================== */

export const rateLimits = pgTable(
  'rate_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** ip | global */
    scope: varchar('scope', { length: 16 }).notNull(),
    key: varchar('key', { length: 64 }).notNull(),
    day: date('day').notNull(),
    count: integer('count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('rate_limits_scope_key_day_uidx').on(t.scope, t.key, t.day)],
);

/* ==========================================================================
   关系定义
   ========================================================================== */

export const usersRelations = relations(users, ({ many }) => ({
  categories: many(categories),
  cards: many(sourceCards),
  tags: many(tags),
  knowledgeBases: many(knowledgeBases),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  user: one(users, { fields: [categories.userId], references: [users.id] }),
  cards: many(sourceCards),
  knowledgeBase: one(knowledgeBases, {
    fields: [categories.id],
    references: [knowledgeBases.categoryId],
  }),
}));

export const sourceCardsRelations = relations(sourceCards, ({ one, many }) => ({
  user: one(users, { fields: [sourceCards.userId], references: [users.id] }),
  category: one(categories, { fields: [sourceCards.categoryId], references: [categories.id] }),
  parsedContent: one(parsedContents, {
    fields: [sourceCards.id],
    references: [parsedContents.cardId],
  }),
  chunks: many(contentChunks),
  snapshots: many(snapshots),
  cardTags: many(cardTags),
  jobs: many(processingJobs),
  citations: many(knowledgeCitations),
}));

export const parsedContentsRelations = relations(parsedContents, ({ one, many }) => ({
  card: one(sourceCards, { fields: [parsedContents.cardId], references: [sourceCards.id] }),
  chunks: many(contentChunks),
}));

export const contentChunksRelations = relations(contentChunks, ({ one }) => ({
  card: one(sourceCards, { fields: [contentChunks.cardId], references: [sourceCards.id] }),
  parsedContent: one(parsedContents, {
    fields: [contentChunks.parsedContentId],
    references: [parsedContents.id],
  }),
}));

export const tagsRelations = relations(tags, ({ one, many }) => ({
  user: one(users, { fields: [tags.userId], references: [users.id] }),
  cardTags: many(cardTags),
}));

export const cardTagsRelations = relations(cardTags, ({ one }) => ({
  card: one(sourceCards, { fields: [cardTags.cardId], references: [sourceCards.id] }),
  tag: one(tags, { fields: [cardTags.tagId], references: [tags.id] }),
}));

export const knowledgeBasesRelations = relations(knowledgeBases, ({ one, many }) => ({
  user: one(users, { fields: [knowledgeBases.userId], references: [users.id] }),
  category: one(categories, {
    fields: [knowledgeBases.categoryId],
    references: [categories.id],
  }),
  versions: many(knowledgeVersions),
  blocks: many(knowledgeBlocks),
  disputes: many(disputes),
}));

export const knowledgeVersionsRelations = relations(knowledgeVersions, ({ one, many }) => ({
  kb: one(knowledgeBases, {
    fields: [knowledgeVersions.kbId],
    references: [knowledgeBases.id],
  }),
  blocks: many(knowledgeBlocks),
  createdByCard: one(sourceCards, {
    fields: [knowledgeVersions.createdByCardId],
    references: [sourceCards.id],
  }),
}));

export const knowledgeBlocksRelations = relations(knowledgeBlocks, ({ one, many }) => ({
  kb: one(knowledgeBases, { fields: [knowledgeBlocks.kbId], references: [knowledgeBases.id] }),
  version: one(knowledgeVersions, {
    fields: [knowledgeBlocks.versionId],
    references: [knowledgeVersions.id],
  }),
  citations: many(knowledgeCitations),
}));

export const knowledgeCitationsRelations = relations(knowledgeCitations, ({ one }) => ({
  block: one(knowledgeBlocks, {
    fields: [knowledgeCitations.blockId],
    references: [knowledgeBlocks.id],
  }),
  card: one(sourceCards, { fields: [knowledgeCitations.cardId], references: [sourceCards.id] }),
  chunk: one(contentChunks, {
    fields: [knowledgeCitations.chunkId],
    references: [contentChunks.id],
  }),
}));

export const disputesRelations = relations(disputes, ({ one }) => ({
  kb: one(knowledgeBases, { fields: [disputes.kbId], references: [knowledgeBases.id] }),
  triggeredByCard: one(sourceCards, {
    fields: [disputes.triggeredByCardId],
    references: [sourceCards.id],
  }),
}));

export const changeFeedItemsRelations = relations(changeFeedItems, ({ one }) => ({
  kb: one(knowledgeBases, { fields: [changeFeedItems.kbId], references: [knowledgeBases.id] }),
  card: one(sourceCards, { fields: [changeFeedItems.cardId], references: [sourceCards.id] }),
  dispute: one(disputes, { fields: [changeFeedItems.disputeId], references: [disputes.id] }),
}));

export const silentLogsRelations = relations(silentLogs, ({ one }) => ({
  card: one(sourceCards, { fields: [silentLogs.cardId], references: [sourceCards.id] }),
  kb: one(knowledgeBases, { fields: [silentLogs.kbId], references: [knowledgeBases.id] }),
}));

export const snapshotsRelations = relations(snapshots, ({ one }) => ({
  card: one(sourceCards, { fields: [snapshots.cardId], references: [sourceCards.id] }),
}));

export const processingJobsRelations = relations(processingJobs, ({ one }) => ({
  card: one(sourceCards, { fields: [processingJobs.cardId], references: [sourceCards.id] }),
}));

export const aiFeedbacksRelations = relations(aiFeedbacks, ({ one }) => ({
  card: one(sourceCards, { fields: [aiFeedbacks.cardId], references: [sourceCards.id] }),
}));

/* ==========================================================================
   类型导出
   ========================================================================== */

export type User = typeof users.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type SourceCard = typeof sourceCards.$inferSelect;
export type ParsedContent = typeof parsedContents.$inferSelect;
export type ContentChunk = typeof contentChunks.$inferSelect;
export type Snapshot = typeof snapshots.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type CardTag = typeof cardTags.$inferSelect;
export type ProcessingJob = typeof processingJobs.$inferSelect;
export type KnowledgeBase = typeof knowledgeBases.$inferSelect;
export type KnowledgeVersion = typeof knowledgeVersions.$inferSelect;
export type KnowledgeBlock = typeof knowledgeBlocks.$inferSelect;
export type KnowledgeCitation = typeof knowledgeCitations.$inferSelect;
export type AiFeedback = typeof aiFeedbacks.$inferSelect;
export type Dispute = typeof disputes.$inferSelect;
export type ChangeFeedItem = typeof changeFeedItems.$inferSelect;
export type SilentLog = typeof silentLogs.$inferSelect;
export type RateLimit = typeof rateLimits.$inferSelect;

export type NewSourceCard = typeof sourceCards.$inferInsert;
export type NewKnowledgeBlock = typeof knowledgeBlocks.$inferInsert;
export type NewKnowledgeCitation = typeof knowledgeCitations.$inferInsert;
export type NewKnowledgeVersion = typeof knowledgeVersions.$inferInsert;
