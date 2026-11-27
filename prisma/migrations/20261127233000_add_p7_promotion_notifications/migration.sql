CREATE TYPE "AdminNotificationType" AS ENUM (
  'EXCLUSIVE_DRAFT',
  'OFFICIAL_DRAFT',
  'REVIEW_BACKLOG',
  'SOURCE_FAILURE',
  'PUBLISH_FAILURE',
  'DAILY_DIGEST'
);

CREATE TYPE "AdminNotificationSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

ALTER TABLE "ingestion_assets"
  ADD COLUMN "promotion_object_key" TEXT,
  ADD COLUMN "promotion_credential_id" TEXT,
  ADD COLUMN "promotion_requested_at" TIMESTAMPTZ(3),
  ADD COLUMN "promotion_started_at" TIMESTAMPTZ(3),
  ADD COLUMN "promotion_lease_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "promotion_completed_at" TIMESTAMPTZ(3),
  ADD COLUMN "promotion_attempt_count" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "ingestion_assets_promotion_object_key_key"
  ON "ingestion_assets"("promotion_object_key");
CREATE INDEX "ingestion_assets_status_promotion_lease_expires_at_idx"
  ON "ingestion_assets"("status", "promotion_lease_expires_at");
CREATE INDEX "ingestion_assets_promotion_credential_id_status_idx"
  ON "ingestion_assets"("promotion_credential_id", "status");

ALTER TABLE "ingestion_assets"
  ADD CONSTRAINT "ingestion_assets_promotion_credential_id_fkey"
  FOREIGN KEY ("promotion_credential_id") REFERENCES "agent_credentials"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "admin_notifications" (
  "id" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "type" "AdminNotificationType" NOT NULL,
  "severity" "AdminNotificationSeverity" NOT NULL DEFAULT 'INFO',
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "draft_id" TEXT,
  "asset_id" TEXT,
  "source_id" TEXT,
  "publication_id" TEXT,
  "action_url" TEXT,
  "metadata" JSONB,
  "read_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_notifications_recipient_id_dedupe_key_key"
  ON "admin_notifications"("recipient_id", "dedupe_key");
CREATE INDEX "admin_notifications_recipient_id_read_at_created_at_idx"
  ON "admin_notifications"("recipient_id", "read_at", "created_at" DESC);
CREATE INDEX "admin_notifications_type_created_at_idx"
  ON "admin_notifications"("type", "created_at" DESC);

ALTER TABLE "admin_notifications"
  ADD CONSTRAINT "admin_notifications_recipient_id_fkey"
  FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_notifications"
  ADD CONSTRAINT "admin_notifications_draft_id_fkey"
  FOREIGN KEY ("draft_id") REFERENCES "ingestion_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_notifications"
  ADD CONSTRAINT "admin_notifications_asset_id_fkey"
  FOREIGN KEY ("asset_id") REFERENCES "ingestion_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_notifications"
  ADD CONSTRAINT "admin_notifications_source_id_fkey"
  FOREIGN KEY ("source_id") REFERENCES "ingestion_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_notifications"
  ADD CONSTRAINT "admin_notifications_publication_id_fkey"
  FOREIGN KEY ("publication_id") REFERENCES "ingestion_publications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
