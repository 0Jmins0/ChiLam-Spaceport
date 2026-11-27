CREATE TYPE "AgentHeartbeatStatus" AS ENUM ('HEALTHY', 'DEGRADED');

CREATE TABLE "agent_heartbeats" (
    "id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "worker_version" TEXT,
    "status" "AgentHeartbeatStatus" NOT NULL,
    "ollama_healthy" BOOLEAN NOT NULL,
    "ollama_model" TEXT,
    "metrics" JSONB NOT NULL,
    "reported_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_heartbeats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "agent_heartbeats_credential_id_key"
ON "agent_heartbeats"("credential_id");

CREATE INDEX "agent_heartbeats_status_received_at_idx"
ON "agent_heartbeats"("status", "received_at" DESC);

ALTER TABLE "agent_heartbeats"
ADD CONSTRAINT "agent_heartbeats_credential_id_fkey"
FOREIGN KEY ("credential_id") REFERENCES "agent_credentials"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
