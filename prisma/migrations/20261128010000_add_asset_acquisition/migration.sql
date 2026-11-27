CREATE TYPE "IngestionAssetAcquisitionStatus" AS ENUM (
  'NOT_REQUESTED',
  'QUEUED',
  'ACQUIRING',
  'READY',
  'FAILED'
);

ALTER TABLE "ingestion_assets"
  ADD COLUMN "acquisition_status" "IngestionAssetAcquisitionStatus" NOT NULL DEFAULT 'NOT_REQUESTED',
  ADD COLUMN "acquisition_credential_id" TEXT,
  ADD COLUMN "acquisition_requested_at" TIMESTAMPTZ(3),
  ADD COLUMN "acquisition_started_at" TIMESTAMPTZ(3),
  ADD COLUMN "acquisition_lease_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "acquisition_completed_at" TIMESTAMPTZ(3),
  ADD COLUMN "acquisition_attempt_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "acquisition_error" TEXT,
  ADD COLUMN "ai_model" TEXT,
  ADD COLUMN "ai_processed_at" TIMESTAMPTZ(3);

CREATE INDEX "ingestion_assets_acquisition_status_acquisition_lease_expires_at_idx"
  ON "ingestion_assets"("acquisition_status", "acquisition_lease_expires_at");
CREATE INDEX "ingestion_assets_acquisition_credential_id_acquisition_status_idx"
  ON "ingestion_assets"("acquisition_credential_id", "acquisition_status");

ALTER TABLE "ingestion_assets"
  ADD CONSTRAINT "ingestion_assets_acquisition_credential_id_fkey"
  FOREIGN KEY ("acquisition_credential_id") REFERENCES "agent_credentials"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
