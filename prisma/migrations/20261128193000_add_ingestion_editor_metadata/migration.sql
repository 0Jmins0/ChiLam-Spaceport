-- Additive P7 draft editor fields. This migration must be reviewed and applied separately.
CREATE TYPE "IngestionVerificationStatus" AS ENUM (
    'UNVERIFIED',
    'PARTIALLY_VERIFIED',
    'VERIFIED',
    'CONFLICTING'
);

ALTER TABLE "ingestion_drafts"
    ADD COLUMN "editor_metadata" JSONB,
    ADD COLUMN "verification_status" "IngestionVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED';
