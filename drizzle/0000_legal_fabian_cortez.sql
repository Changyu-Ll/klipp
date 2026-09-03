CREATE TABLE IF NOT EXISTS "ai_feedbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"task_type" varchar(48) NOT NULL,
	"model" varchar(120) NOT NULL,
	"prompt_version" varchar(64) NOT NULL,
	"structured_mode" varchar(24) NOT NULL,
	"original_output" jsonb,
	"final_output" jsonb,
	"action" varchar(16) DEFAULT 'accepted' NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "card_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"source" varchar(16) NOT NULL,
	"confidence" real,
	"removed_by_user" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "categories" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(200) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "change_feed_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kb_id" varchar(64) NOT NULL,
	"card_id" uuid,
	"type" varchar(16) NOT NULL,
	"text" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"quote" text DEFAULT '' NOT NULL,
	"cite_label" text DEFAULT '' NOT NULL,
	"evidence_chunk_id" uuid,
	"kb_version_number" integer,
	"block_key" varchar(64),
	"dispute_id" varchar(64),
	"is_open" boolean DEFAULT false NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"resolution_label" varchar(64),
	"undone" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "content_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"parsed_content_id" uuid NOT NULL,
	"chunk_index" integer NOT NULL,
	"text" text NOT NULL,
	"char_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "disputes" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"kb_id" varchar(64) NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"topic" text NOT NULL,
	"why" text NOT NULL,
	"old_block_key" varchar(64),
	"old_label" varchar(64) DEFAULT '既有结论' NOT NULL,
	"old_body" text NOT NULL,
	"old_quote" text DEFAULT '' NOT NULL,
	"old_source_label" text DEFAULT '' NOT NULL,
	"old_chunk_id" uuid,
	"old_cited_by" integer DEFAULT 0 NOT NULL,
	"new_label" varchar(64) DEFAULT '新证据' NOT NULL,
	"new_body" text NOT NULL,
	"new_quote" text DEFAULT '' NOT NULL,
	"new_source_label" text DEFAULT '' NOT NULL,
	"new_chunk_id" uuid,
	"outcomes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"triggered_by_card_id" uuid,
	"resolution" varchar(32),
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_bases" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"category_id" varchar(64) NOT NULL,
	"name" varchar(200) NOT NULL,
	"current_version_id" uuid,
	"unread_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kb_id" varchar(64) NOT NULL,
	"version_id" uuid NOT NULL,
	"block_key" varchar(64) NOT NULL,
	"section" varchar(32) NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"enrich_note" text,
	"change_type" varchar(16),
	"user_locked" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"from_resolution" varchar(32),
	"order_index" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_citations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"block_id" uuid NOT NULL,
	"card_id" uuid,
	"chunk_id" uuid,
	"quote" text DEFAULT '' NOT NULL,
	"source_label" text NOT NULL,
	"citation_level" varchar(16) DEFAULT 'chunk' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kb_id" varchar(64) NOT NULL,
	"version_number" integer NOT NULL,
	"parent_version_id" uuid,
	"overview" text DEFAULT '' NOT NULL,
	"change_summary" text DEFAULT '' NOT NULL,
	"change_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_card_id" uuid,
	"created_by_resolution" varchar(32),
	"restored_from_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "parsed_contents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"byline" text,
	"excerpt" text,
	"lang" varchar(16),
	"text_content" text DEFAULT '' NOT NULL,
	"content_length" integer DEFAULT 0 NOT NULL,
	"content_hash" varchar(64) DEFAULT '' NOT NULL,
	"parser_version" varchar(64) NOT NULL,
	"parse_status" varchar(32) NOT NULL,
	"error_code" varchar(64),
	"fetch_method" varchar(32) NOT NULL,
	"http_status" integer,
	"redirect_chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fetch_duration_ms" integer,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"step" varchar(32) NOT NULL,
	"status" varchar(16) NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"error_code" varchar(64),
	"error_message" text,
	"trace_id" varchar(64) NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rate_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" varchar(16) NOT NULL,
	"key" varchar(64) NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "silent_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"card_id" uuid,
	"kb_id" varchar(64),
	"type" varchar(16) NOT NULL,
	"reason" text NOT NULL,
	"related_block_key" varchar(64),
	"evidence_chunk_id" uuid,
	"evidence_quote" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"type" varchar(32) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"content" text,
	"byte_size" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"raw_url" text NOT NULL,
	"url" text NOT NULL,
	"url_hash" varchar(64) NOT NULL,
	"site" varchar(253) DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"summary_short" text DEFAULT '' NOT NULL,
	"summary_full" text DEFAULT '' NOT NULL,
	"points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"category_id" varchar(64),
	"category_conf" real DEFAULT 0 NOT NULL,
	"category_candidates" jsonb,
	"category_pending_review" boolean DEFAULT false NOT NULL,
	"stage" varchar(32) NOT NULL,
	"step_status" jsonb NOT NULL,
	"stage_note" varchar(120) DEFAULT '' NOT NULL,
	"fail_reason" varchar(64),
	"fail_detail" text,
	"is_manual_text" boolean DEFAULT false NOT NULL,
	"is_seed" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"name" varchar(120) NOT NULL,
	"normalized_name" varchar(120) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(255),
	"display_name" varchar(120) DEFAULT 'owner' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_feedbacks" ADD CONSTRAINT "ai_feedbacks_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_tags" ADD CONSTRAINT "card_tags_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_tags" ADD CONSTRAINT "card_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "change_feed_items" ADD CONSTRAINT "change_feed_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "change_feed_items" ADD CONSTRAINT "change_feed_items_kb_id_knowledge_bases_id_fk" FOREIGN KEY ("kb_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "change_feed_items" ADD CONSTRAINT "change_feed_items_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "change_feed_items" ADD CONSTRAINT "change_feed_items_evidence_chunk_id_content_chunks_id_fk" FOREIGN KEY ("evidence_chunk_id") REFERENCES "public"."content_chunks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "change_feed_items" ADD CONSTRAINT "change_feed_items_dispute_id_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."disputes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "content_chunks" ADD CONSTRAINT "content_chunks_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "content_chunks" ADD CONSTRAINT "content_chunks_parsed_content_id_parsed_contents_id_fk" FOREIGN KEY ("parsed_content_id") REFERENCES "public"."parsed_contents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "disputes" ADD CONSTRAINT "disputes_kb_id_knowledge_bases_id_fk" FOREIGN KEY ("kb_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "disputes" ADD CONSTRAINT "disputes_old_chunk_id_content_chunks_id_fk" FOREIGN KEY ("old_chunk_id") REFERENCES "public"."content_chunks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "disputes" ADD CONSTRAINT "disputes_new_chunk_id_content_chunks_id_fk" FOREIGN KEY ("new_chunk_id") REFERENCES "public"."content_chunks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "disputes" ADD CONSTRAINT "disputes_triggered_by_card_id_source_cards_id_fk" FOREIGN KEY ("triggered_by_card_id") REFERENCES "public"."source_cards"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_blocks" ADD CONSTRAINT "knowledge_blocks_kb_id_knowledge_bases_id_fk" FOREIGN KEY ("kb_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_blocks" ADD CONSTRAINT "knowledge_blocks_version_id_knowledge_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."knowledge_versions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_block_id_knowledge_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."knowledge_blocks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_citations" ADD CONSTRAINT "knowledge_citations_chunk_id_content_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."content_chunks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_versions" ADD CONSTRAINT "knowledge_versions_kb_id_knowledge_bases_id_fk" FOREIGN KEY ("kb_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "knowledge_versions" ADD CONSTRAINT "knowledge_versions_created_by_card_id_source_cards_id_fk" FOREIGN KEY ("created_by_card_id") REFERENCES "public"."source_cards"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "parsed_contents" ADD CONSTRAINT "parsed_contents_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "silent_logs" ADD CONSTRAINT "silent_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "silent_logs" ADD CONSTRAINT "silent_logs_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "silent_logs" ADD CONSTRAINT "silent_logs_kb_id_knowledge_bases_id_fk" FOREIGN KEY ("kb_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "silent_logs" ADD CONSTRAINT "silent_logs_evidence_chunk_id_content_chunks_id_fk" FOREIGN KEY ("evidence_chunk_id") REFERENCES "public"."content_chunks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_card_id_source_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."source_cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "source_cards" ADD CONSTRAINT "source_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "source_cards" ADD CONSTRAINT "source_cards_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "tags" ADD CONSTRAINT "tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_feedbacks_card_task_idx" ON "ai_feedbacks" USING btree ("card_id","task_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_feedbacks_task_created_idx" ON "ai_feedbacks" USING btree ("task_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "card_tags_card_tag_uidx" ON "card_tags" USING btree ("card_id","tag_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "card_tags_tag_idx" ON "card_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "categories_user_idx" ON "categories" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_feed_user_created_idx" ON "change_feed_items" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_feed_kb_idx" ON "change_feed_items" USING btree ("kb_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "content_chunks_parsed_index_uidx" ON "content_chunks" USING btree ("parsed_content_id","chunk_index");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_chunks_card_idx" ON "content_chunks" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "disputes_kb_status_idx" ON "disputes" USING btree ("kb_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_bases_category_uidx" ON "knowledge_bases" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_bases_user_idx" ON "knowledge_bases" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_blocks_version_key_uidx" ON "knowledge_blocks" USING btree ("version_id","block_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_blocks_kb_idx" ON "knowledge_blocks" USING btree ("kb_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_blocks_version_idx" ON "knowledge_blocks" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_citations_block_idx" ON "knowledge_citations" USING btree ("block_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_citations_card_idx" ON "knowledge_citations" USING btree ("card_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_versions_kb_number_uidx" ON "knowledge_versions" USING btree ("kb_id","version_number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_versions_kb_created_idx" ON "knowledge_versions" USING btree ("kb_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "parsed_contents_card_uidx" ON "parsed_contents" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "processing_jobs_card_step_idx" ON "processing_jobs" USING btree ("card_id","step");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "processing_jobs_trace_idx" ON "processing_jobs" USING btree ("trace_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rate_limits_scope_key_day_uidx" ON "rate_limits" USING btree ("scope","key","day");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "silent_logs_user_created_idx" ON "silent_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "snapshots_card_type_version_uidx" ON "snapshots" USING btree ("card_id","type","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "snapshots_card_idx" ON "snapshots" USING btree ("card_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_cards_user_url_uidx" ON "source_cards" USING btree ("user_id","url_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_cards_user_created_idx" ON "source_cards" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_cards_category_idx" ON "source_cards" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_cards_stage_idx" ON "source_cards" USING btree ("stage");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_cards_deleted_idx" ON "source_cards" USING btree ("deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tags_user_kind_norm_uidx" ON "tags" USING btree ("user_id","kind","normalized_name");