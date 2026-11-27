-- CreateEnum
CREATE TYPE "IngestionSourceMethod" AS ENUM ('API', 'RSS', 'ATOM', 'WEBHOOK', 'WEB_PAGE', 'SEARCH', 'MANUAL_IMPORT');

-- CreateEnum
CREATE TYPE "IngestionSourceStatus" AS ENUM ('UNVERIFIED', 'VERIFIED', 'ACCESS_RESTRICTED', 'DISABLED');

-- CreateEnum
CREATE TYPE "IngestionDraftStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'APPROVED', 'PUBLISHING', 'PUBLISHED', 'REJECTED', 'NEEDS_REVISION', 'PUBLISH_FAILED');

-- CreateEnum
CREATE TYPE "IngestionPublicationStatus" AS ENUM ('PENDING', 'PUBLISHING', 'PUBLISHED', 'FAILED');

-- CreateEnum
CREATE TYPE "IngestionTargetType" AS ENUM ('NEWS_ARTICLE', 'SOCIAL_POST', 'INTERVIEW');

-- CreateEnum
CREATE TYPE "IngestionPriority" AS ENUM ('S', 'A', 'B', 'C');

-- CreateEnum
CREATE TYPE "IngestionAssetType" AS ENUM ('IMAGE', 'VIDEO', 'AUDIO', 'EMBED', 'FILE');

-- CreateEnum
CREATE TYPE "IngestionAssetStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PROMOTING', 'PROMOTED', 'PROMOTION_FAILED');

-- CreateEnum
CREATE TYPE "IngestionAssetAuthorization" AS ENUM ('UNKNOWN', 'ALLOWED', 'EMBED_ONLY', 'REFERENCE_ONLY', 'PROHIBITED');

-- CreateEnum
CREATE TYPE "IngestionRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'ACCESS_RESTRICTED');

-- CreateEnum
CREATE TYPE "IngestionActorType" AS ENUM ('ADMIN', 'AGENT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "IngestionAuditAction" AS ENUM ('INGESTED', 'AI_PROCESSED', 'EDITED', 'REVIEW_STARTED', 'APPROVED', 'REJECTED', 'REVISION_REQUESTED', 'PUBLISH_STARTED', 'PUBLISHED', 'PUBLISH_FAILED', 'PUBLISH_RETRIED', 'ASSET_REVIEWED', 'ASSET_PROMOTED');

-- CreateEnum
CREATE TYPE "AgentCredentialStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AgentRequestStatus" AS ENUM ('RECEIVED', 'ACCEPTED', 'DUPLICATE', 'REJECTED', 'FAILED');

-- CreateTable
CREATE TABLE "ingestion_sources" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "source_url" TEXT,
    "normalized_source_url" TEXT,
    "feed_url" TEXT,
    "method" "IngestionSourceMethod" NOT NULL,
    "status" "IngestionSourceStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "priority" "IngestionPriority" NOT NULL DEFAULT 'B',
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Hong_Kong',
    "check_interval_minutes" INTEGER NOT NULL DEFAULT 15,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_check_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_failure_at" TIMESTAMPTZ(3),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_error_code" TEXT,
    "last_error_message" TEXT,
    "cursor" JSONB,
    "config" JSONB,
    "verified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_credentials" (
    "id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "secret_ciphertext" TEXT NOT NULL,
    "secret_fingerprint" TEXT NOT NULL,
    "encryption_key_version" INTEGER NOT NULL DEFAULT 1,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "AgentCredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "rate_limit_per_minute" INTEGER NOT NULL DEFAULT 30,
    "expires_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_by_id" TEXT,
    "revoked_by_id" TEXT,
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_requests" (
    "id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "schema_version" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "request_timestamp" TIMESTAMPTZ(3) NOT NULL,
    "body_hash" TEXT NOT NULL,
    "signature_version" TEXT NOT NULL,
    "status" "AgentRequestStatus" NOT NULL DEFAULT 'RECEIVED',
    "response_status" INTEGER,
    "error_code" TEXT,
    "remote_address_hash" TEXT,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_runs" (
    "id" TEXT NOT NULL,
    "source_id" TEXT,
    "agent_credential_id" TEXT,
    "external_run_id" TEXT,
    "status" "IngestionRunStatus" NOT NULL DEFAULT 'RUNNING',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "duration_ms" INTEGER,
    "fetched_count" INTEGER NOT NULL DEFAULT 0,
    "created_count" INTEGER NOT NULL DEFAULT 0,
    "duplicate_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "restricted_count" INTEGER NOT NULL DEFAULT 0,
    "cursor_before" JSONB,
    "cursor_after" JSONB,
    "metrics" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "retry_of_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingestion_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_drafts" (
    "id" TEXT NOT NULL,
    "source_id" TEXT,
    "run_id" TEXT,
    "agent_request_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "external_content_id" TEXT,
    "original_url" TEXT,
    "normalized_url" TEXT,
    "original_title" TEXT NOT NULL,
    "original_content" TEXT,
    "original_language" TEXT,
    "original_source_name" TEXT NOT NULL,
    "original_platform" TEXT NOT NULL,
    "original_published_at" TIMESTAMPTZ(3),
    "collected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "raw_payload" JSONB,
    "content_hash" TEXT,
    "title_hash" TEXT,
    "duplicate_of_id" TEXT,
    "duplicate_score" DOUBLE PRECISION,
    "duplicate_reason" TEXT,
    "ai_title" TEXT,
    "ai_summary" TEXT,
    "ai_content" TEXT,
    "ai_target_type" "IngestionTargetType",
    "ai_category" TEXT,
    "ai_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ai_related_content" JSONB,
    "ai_priority" "IngestionPriority",
    "ai_is_exclusive" BOOLEAN,
    "ai_uncertainties" JSONB,
    "ai_model" TEXT,
    "ai_schema_version" TEXT,
    "ai_processed_at" TIMESTAMPTZ(3),
    "ai_version" INTEGER NOT NULL DEFAULT 0,
    "editor_title" TEXT,
    "editor_summary" TEXT,
    "editor_content" TEXT,
    "editor_source_name" TEXT,
    "editor_original_url" TEXT,
    "editor_published_at" TIMESTAMPTZ(3),
    "editor_category" TEXT,
    "editor_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "editor_related_content" JSONB,
    "include_in_timeline" BOOLEAN NOT NULL DEFAULT false,
    "manual_overrides" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "editor_version" INTEGER NOT NULL DEFAULT 0,
    "target_type" "IngestionTargetType",
    "priority" "IngestionPriority" NOT NULL DEFAULT 'B',
    "status" "IngestionDraftStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "reviewer_id" TEXT,
    "review_started_at" TIMESTAMPTZ(3),
    "reviewed_at" TIMESTAMPTZ(3),
    "approved_at" TIMESTAMPTZ(3),
    "rejected_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "revision_reason" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_publications" (
    "id" TEXT NOT NULL,
    "draft_id" TEXT NOT NULL,
    "publication_key" TEXT NOT NULL,
    "target_type" "IngestionTargetType" NOT NULL,
    "status" "IngestionPublicationStatus" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "requested_by_id" TEXT NOT NULL,
    "news_article_id" TEXT,
    "social_post_id" TEXT,
    "interview_id" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "last_error_code" TEXT,
    "last_error_message" TEXT,
    "last_failed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_assets" (
    "id" TEXT NOT NULL,
    "draft_id" TEXT NOT NULL,
    "type" "IngestionAssetType" NOT NULL,
    "original_url" TEXT NOT NULL,
    "normalized_url" TEXT,
    "local_object_key" TEXT,
    "file_hash" TEXT,
    "perceptual_hash" TEXT,
    "mime_type" TEXT,
    "file_size" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "duration" DOUBLE PRECISION,
    "source_name" TEXT,
    "author" TEXT,
    "copyright_notice" TEXT,
    "authorization" "IngestionAssetAuthorization" NOT NULL DEFAULT 'UNKNOWN',
    "authorization_note" TEXT,
    "ai_category" TEXT,
    "ai_is_relevant" BOOLEAN,
    "ai_confidence" DOUBLE PRECISION,
    "ai_notes" TEXT,
    "status" "IngestionAssetStatus" NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "is_cover" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "caption" TEXT,
    "promoted_media_id" TEXT,
    "promotion_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_draft_revisions" (
    "id" TEXT NOT NULL,
    "draft_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_type" "IngestionActorType" NOT NULL,
    "actor_user_id" TEXT,
    "agent_credential_id" TEXT,
    "reason" TEXT,
    "snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingestion_draft_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_audits" (
    "id" TEXT NOT NULL,
    "draft_id" TEXT,
    "asset_id" TEXT,
    "source_id" TEXT,
    "run_id" TEXT,
    "actor_type" "IngestionActorType" NOT NULL,
    "actor_user_id" TEXT,
    "agent_credential_id" TEXT,
    "action" "IngestionAuditAction" NOT NULL,
    "from_status" "IngestionDraftStatus",
    "to_status" "IngestionDraftStatus",
    "draft_version" INTEGER,
    "changes" JSONB,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingestion_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_sources_key_key" ON "ingestion_sources"("key");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_sources_normalized_source_url_key" ON "ingestion_sources"("normalized_source_url");

-- CreateIndex
CREATE INDEX "ingestion_sources_is_enabled_next_check_at_idx" ON "ingestion_sources"("is_enabled", "next_check_at");

-- CreateIndex
CREATE INDEX "ingestion_sources_status_priority_idx" ON "ingestion_sources"("status", "priority");

-- CreateIndex
CREATE INDEX "ingestion_sources_platform_idx" ON "ingestion_sources"("platform");

-- CreateIndex
CREATE UNIQUE INDEX "agent_credentials_key_id_key" ON "agent_credentials"("key_id");

-- CreateIndex
CREATE INDEX "agent_credentials_status_expires_at_idx" ON "agent_credentials"("status", "expires_at");

-- CreateIndex
CREATE INDEX "agent_requests_status_received_at_idx" ON "agent_requests"("status", "received_at" DESC);

-- CreateIndex
CREATE INDEX "agent_requests_expires_at_idx" ON "agent_requests"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_requests_credential_id_idempotency_key_key" ON "agent_requests"("credential_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "agent_requests_credential_id_nonce_key" ON "agent_requests"("credential_id", "nonce");

-- CreateIndex
CREATE INDEX "ingestion_runs_source_id_started_at_idx" ON "ingestion_runs"("source_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_runs_status_started_at_idx" ON "ingestion_runs"("status", "started_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_runs_retry_of_id_idx" ON "ingestion_runs"("retry_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_runs_agent_credential_id_external_run_id_key" ON "ingestion_runs"("agent_credential_id", "external_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_drafts_idempotency_key_key" ON "ingestion_drafts"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_drafts_normalized_url_key" ON "ingestion_drafts"("normalized_url");

-- CreateIndex
CREATE INDEX "ingestion_drafts_status_priority_collected_at_idx" ON "ingestion_drafts"("status", "priority", "collected_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_drafts_source_id_status_collected_at_idx" ON "ingestion_drafts"("source_id", "status", "collected_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_drafts_target_type_status_idx" ON "ingestion_drafts"("target_type", "status");

-- CreateIndex
CREATE INDEX "ingestion_drafts_original_published_at_idx" ON "ingestion_drafts"("original_published_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_drafts_duplicate_of_id_idx" ON "ingestion_drafts"("duplicate_of_id");

-- CreateIndex
CREATE INDEX "ingestion_drafts_content_hash_idx" ON "ingestion_drafts"("content_hash");

-- CreateIndex
CREATE INDEX "ingestion_drafts_reviewer_id_status_idx" ON "ingestion_drafts"("reviewer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_drafts_source_id_external_content_id_key" ON "ingestion_drafts"("source_id", "external_content_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_publications_draft_id_key" ON "ingestion_publications"("draft_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_publications_publication_key_key" ON "ingestion_publications"("publication_key");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_publications_news_article_id_key" ON "ingestion_publications"("news_article_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_publications_social_post_id_key" ON "ingestion_publications"("social_post_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_publications_interview_id_key" ON "ingestion_publications"("interview_id");

-- CreateIndex
CREATE INDEX "ingestion_publications_status_updated_at_idx" ON "ingestion_publications"("status", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_publications_requested_by_id_created_at_idx" ON "ingestion_publications"("requested_by_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_assets_promoted_media_id_key" ON "ingestion_assets"("promoted_media_id");

-- CreateIndex
CREATE INDEX "ingestion_assets_draft_id_status_sort_order_idx" ON "ingestion_assets"("draft_id", "status", "sort_order");

-- CreateIndex
CREATE INDEX "ingestion_assets_file_hash_idx" ON "ingestion_assets"("file_hash");

-- CreateIndex
CREATE INDEX "ingestion_assets_perceptual_hash_idx" ON "ingestion_assets"("perceptual_hash");

-- CreateIndex
CREATE INDEX "ingestion_assets_authorization_status_idx" ON "ingestion_assets"("authorization", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_assets_draft_id_normalized_url_key" ON "ingestion_assets"("draft_id", "normalized_url");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_assets_draft_id_file_hash_key" ON "ingestion_assets"("draft_id", "file_hash");

-- CreateIndex
CREATE INDEX "ingestion_draft_revisions_actor_user_id_created_at_idx" ON "ingestion_draft_revisions"("actor_user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_draft_revisions_draft_id_version_key" ON "ingestion_draft_revisions"("draft_id", "version");

-- CreateIndex
CREATE INDEX "ingestion_audits_draft_id_created_at_idx" ON "ingestion_audits"("draft_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_audits_asset_id_created_at_idx" ON "ingestion_audits"("asset_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_audits_source_id_created_at_idx" ON "ingestion_audits"("source_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_audits_action_created_at_idx" ON "ingestion_audits"("action", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_audits_actor_user_id_created_at_idx" ON "ingestion_audits"("actor_user_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "agent_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_runs" ADD CONSTRAINT "ingestion_runs_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "ingestion_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_runs" ADD CONSTRAINT "ingestion_runs_agent_credential_id_fkey" FOREIGN KEY ("agent_credential_id") REFERENCES "agent_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_runs" ADD CONSTRAINT "ingestion_runs_retry_of_id_fkey" FOREIGN KEY ("retry_of_id") REFERENCES "ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_drafts" ADD CONSTRAINT "ingestion_drafts_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "ingestion_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_drafts" ADD CONSTRAINT "ingestion_drafts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_drafts" ADD CONSTRAINT "ingestion_drafts_agent_request_id_fkey" FOREIGN KEY ("agent_request_id") REFERENCES "agent_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_drafts" ADD CONSTRAINT "ingestion_drafts_duplicate_of_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "ingestion_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_drafts" ADD CONSTRAINT "ingestion_drafts_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_publications" ADD CONSTRAINT "ingestion_publications_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "ingestion_drafts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_publications" ADD CONSTRAINT "ingestion_publications_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_publications" ADD CONSTRAINT "ingestion_publications_news_article_id_fkey" FOREIGN KEY ("news_article_id") REFERENCES "news_articles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_publications" ADD CONSTRAINT "ingestion_publications_social_post_id_fkey" FOREIGN KEY ("social_post_id") REFERENCES "social_posts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_publications" ADD CONSTRAINT "ingestion_publications_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_assets" ADD CONSTRAINT "ingestion_assets_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "ingestion_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_assets" ADD CONSTRAINT "ingestion_assets_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_assets" ADD CONSTRAINT "ingestion_assets_promoted_media_id_fkey" FOREIGN KEY ("promoted_media_id") REFERENCES "media"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_draft_revisions" ADD CONSTRAINT "ingestion_draft_revisions_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "ingestion_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_draft_revisions" ADD CONSTRAINT "ingestion_draft_revisions_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_draft_revisions" ADD CONSTRAINT "ingestion_draft_revisions_agent_credential_id_fkey" FOREIGN KEY ("agent_credential_id") REFERENCES "agent_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "ingestion_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "ingestion_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "ingestion_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_audits" ADD CONSTRAINT "ingestion_audits_agent_credential_id_fkey" FOREIGN KEY ("agent_credential_id") REFERENCES "agent_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;
