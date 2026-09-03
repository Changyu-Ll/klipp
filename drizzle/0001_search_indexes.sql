-- ===========================================================================
-- 全文检索索引
-- ---------------------------------------------------------------------------
-- ★ 为什么手写这个迁移而不是从 schema.ts 生成 ★
-- 需要 CREATE EXTENSION 与表达式索引（immutable 函数 + 多列拼接），
-- 这两样 drizzle-kit 都表达不出来。手写并登记进 journal 是唯一干净的办法。
--
-- ★ 为什么用 pg_trgm 而不是 tsvector 做中文检索 ★
-- Postgres 内置的分词器不认识中文：`to_tsvector('simple', '长上下文注入')`
-- 会把整段连续汉字当成一个 token，于是搜「长上下文」永远匹配不到
-- 「对长上下文的利用率」。真正的中文分词需要 zhparser 或 pg_bigm，
-- 而 Neon 只提供 pg_trgm（本地 PG 16.15 亦同，已实测确认）。
--
-- 因此这里用两套索引各管一段：
--   1. tsvector('english')  英文词干化 + ts_rank 排序，技术文章大量英文术语
--   2. pg_trgm             三字符组匹配，让 ILIKE '%…%' 走索引，中文靠它
--
-- 两者都不是完美的中文检索，但组合起来能覆盖「粘个链接后想找回它」
-- 这个真实需求。代价是长查询串的 trigram 选择性下降，规模上来后
-- 应换成外部检索引擎 —— 那不是这个体量该做的事。
-- ===========================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- 卡片：标题 + 摘要 + 一句话摘要
-- 这三个字段是用户回忆一篇文章时最可能输入的内容
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS source_cards_fts_idx
  ON source_cards
  USING gin (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(summary_short, '') || ' ' || coalesce(summary_full, ''))
  );

CREATE INDEX IF NOT EXISTS source_cards_title_trgm_idx
  ON source_cards USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS source_cards_summary_trgm_idx
  ON source_cards USING gin (summary_full gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 正文段落：命中后能直接定位到 ¶N，这是「点回原文」的基础
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS content_chunks_fts_idx
  ON content_chunks USING gin (to_tsvector('english', text));

CREATE INDEX IF NOT EXISTS content_chunks_text_trgm_idx
  ON content_chunks USING gin (text gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 知识块：标题 + 正文 + 补充说明
-- 搜索要能同时命中「我存过的原文」和「系统提炼的结论」
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS knowledge_blocks_fts_idx
  ON knowledge_blocks
  USING gin (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || coalesce(enrich_note, ''))
  );

CREATE INDEX IF NOT EXISTS knowledge_blocks_title_trgm_idx
  ON knowledge_blocks USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS knowledge_blocks_body_trgm_idx
  ON knowledge_blocks USING gin (body gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 回收站清理用的部分索引。
-- 只索引已删除的行 —— 未删除的卡片占绝大多数，全表索引是浪费。
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS source_cards_trash_idx
  ON source_cards (deleted_at)
  WHERE deleted_at IS NOT NULL;
