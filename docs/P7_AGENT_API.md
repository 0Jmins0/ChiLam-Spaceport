# P7 Agent Ingestion API v1

## Purpose

`POST /api/agent/v1/ingest` accepts candidate drafts and candidate asset metadata only. It cannot publish, update, or delete formal content. The endpoint is disabled unless `INGESTION_AGENT_ENABLED=true`.

The submitted `run.sourceKey` must already exist in the administrator-managed `IngestionSource` table, be marked `VERIFIED`, and be enabled. The API never creates or verifies a source automatically.

## Authentication headers

| Header                      | Requirement                             |
| --------------------------- | --------------------------------------- |
| `X-Agent-Key-Id`            | Active machine credential key ID        |
| `X-Agent-Timestamp`         | ISO 8601 timestamp, within five minutes |
| `X-Agent-Nonce`             | Unique 16-200 character nonce           |
| `Idempotency-Key`           | Stable key for one submission           |
| `X-Agent-Signature-Version` | `v1`                                    |
| `X-Agent-Signature`         | Lowercase or uppercase hex HMAC-SHA256  |
| `Content-Type`              | `application/json`                      |

Canonical request:

```text
v1
POST
/api/agent/v1/ingest
<timestamp>
<nonce>
<idempotency-key>
<sha256-of-exact-request-body>
```

The signature is `HMAC-SHA256(secret, canonicalRequest)`. Sign the exact UTF-8 bytes sent over HTTP. Reusing a nonce is rejected. Reusing an idempotency key with the same body returns the original accepted request; using it with another body returns `IDEMPOTENCY_CONFLICT`.

## Request body

- JSON Schema: `contracts/ingestion-v1.schema.json`
- Synthetic example: `contracts/ingestion-v1.example.json`
- Maximum request body: 12 MiB
- Maximum drafts: 100
- Maximum assets: 500

Every URL is checked before storage. Localhost, private IPs, metadata endpoints, userinfo, non-default ports, and non-HTTP protocols are rejected. The website does not fetch submitted URLs during this request.

The Agent recommendation is stored in `aiTargetType`; the formal `targetType` remains unset until an administrator confirms it. Asset records remain `IngestionAsset` candidates and never create `Media` records during ingestion.

Optional AI provenance fields are `aiTitle`, `aiSummary`, `aiCategory`, `aiModel`, and `aiProcessedAt`. They preserve the Worker recommendation and actual local model used. They never replace administrator edits, and they must not contain invented source, date, interview, or authorization claims.

For a locally cached candidate, `localCacheKey` is an opaque Worker-relative identifier such as `assets/example.jpg`. It is not a server filesystem path and must not contain drive letters, backslashes, empty segments, `.` or `..`. Promotion additionally requires `mimeType`, `byteSize`, and `sha256`.

## Success response

```json
{
  "data": {
    "requestId": "request-id",
    "duplicate": false,
    "runId": "run-id",
    "sourceId": "source-id",
    "createdDrafts": [{ "clientDraftId": "draft-1", "draftId": "database-id" }],
    "duplicateDrafts": []
  }
}
```

New submissions return HTTP 201. An accepted idempotent replay returns HTTP 200 with `duplicate: true`.

## Error codes

| Code                       | Meaning                                              |
| -------------------------- | ---------------------------------------------------- |
| `INVALID_CREDENTIAL`       | Credential is missing, revoked, expired, or unknown  |
| `INSUFFICIENT_SCOPE`       | Credential does not contain `ingest`                 |
| `INVALID_SIGNATURE`        | Signature or timestamp validation failed             |
| `REPLAY_DETECTED`          | Nonce was already used                               |
| `IDEMPOTENCY_CONFLICT`     | Same idempotency key, different body                 |
| `RATE_LIMITED`             | Credential request rate exceeded                     |
| `SCHEMA_VALIDATION_FAILED` | Request does not match ingestion v1                  |
| `URL_VALIDATION_FAILED`    | One or more URLs violate storage policy              |
| `SOURCE_NOT_CONFIGURED`    | `sourceKey` is absent from the channel library       |
| `SOURCE_UNVERIFIED`        | The source exists but has not been manually verified |
| `SOURCE_DISABLED`          | The configured source is disabled                    |

## Administrator JSON import

`POST /api/admin/ingestion/import` accepts the same request body through the existing administrator HttpOnly session. The `/admin/import` page provides file and text import. This fallback also creates drafts only and uses the same URL, source, deduplication, and schema validation rules.

## Approved asset promotion

Candidate files remain in the Windows Worker cache until an administrator explicitly sets the asset to `APPROVED`, confirms authorization as `ALLOWED`, and requests promotion. The website never reads a path supplied by the Worker.

Promotion uses an Agent credential with the `assets` scope:

1. `GET /api/agent/v1/commands` returns at most one leased `PROMOTE_ASSET` command.
2. The Worker resolves `localCacheKey` inside its configured cache root, re-checks size and SHA-256, and uploads to the short-lived presigned R2 URL using every `upload.requiredHeaders` value.
3. The Worker calls `POST /api/agent/v1/assets/{assetId}/complete` with the command object key and result.
4. The server verifies the R2 object with `HEAD` before creating a formal `Media` row.

Command polling uses the same signing headers and canonical request rules as ingestion. The body is empty and every poll must use a fresh nonce and idempotency key. Example success response:

```json
{
  "data": {
    "requestId": "request-id",
    "command": {
      "commandId": "asset-id",
      "type": "PROMOTE_ASSET",
      "assetId": "asset-id",
      "draftId": "draft-id",
      "localCacheKey": "assets/example.jpg",
      "objectKey": "images/ingestion/draft-id/asset-id-a1b2c3d4e5f6a7b8.jpg",
      "expected": {
        "sha256": "64-character-hex-digest",
        "mimeType": "image/jpeg",
        "fileSize": 123456
      },
      "upload": {
        "key": "images/ingestion/draft-id/asset-id-a1b2c3d4e5f6a7b8.jpg",
        "uploadUrl": "short-lived-presigned-url",
        "requiredHeaders": {
          "content-type": "image/jpeg",
          "content-length": "123456",
          "x-amz-meta-sha256": "64-character-hex-digest"
        }
      },
      "leaseExpiresAt": "2026-11-27T14:00:00.000Z"
    }
  }
}
```

Completion body:

```json
{
  "success": true,
  "objectKey": "images/ingestion/draft-id/asset-id-a1b2c3d4e5f6a7b8.jpg",
  "leaseExpiresAt": "2026-11-27T14:00:00.000Z"
}
```

`leaseExpiresAt` must exactly match the command. This binds completion to one lease generation and prevents an old command from completing a later claim by the same credential. The Worker rejects an expired lease before upload. On Worker failure, send `success: false` plus a bounded `error` string. A mismatched or expired R2 object is rejected, marked `PROMOTION_FAILED`, and scheduled for administrator retry; no `Media` row is created. Repeated completion is idempotent after a successful promotion.

## Secret handling

Machine secrets are generated at credential creation and returned once. The database stores AES-256-GCM ciphertext plus a non-secret fingerprint. The encryption master key is server-only. Do not place the machine secret in browser code, Git, logs, screenshots, query strings, or the Worker SQLite database without OS-level protection.

Required server environment variables:

- `AGENT_CREDENTIAL_KEY_VERSION=1`
- `AGENT_CREDENTIAL_MASTER_KEY_V1=<base64 encoded 32-byte key>`
- `AGENT_REMOTE_HASH_SALT=<private random value>`
- `INGESTION_AGENT_ENABLED=true` only after the endpoint and Worker are ready for the target environment

Key rotation adds a new versioned master key and increments `AGENT_CREDENTIAL_KEY_VERSION`. Old versioned keys must remain available while credentials encrypted with them are active.

## Runtime config and heartbeat

`GET /api/agent/v1/config` requires the `config` scope and the same signed empty-body request headers. It returns protocol versions, safe endpoint paths, size/count limits, Hong Kong timezone, heartbeat/poll recommendations, and the policy that cloud AI and direct publication are disabled. It also returns only administrator-verified, enabled RSS/Atom sources with public feed URLs; unverified, disabled, restricted, and non-feed sources are omitted. It never returns credentials, source secrets, or administrator-only notes.

`POST /api/agent/v1/heartbeat` requires the `heartbeat` scope and schema version `heartbeat-v1`. The payload is field-whitelisted and bounded before one latest heartbeat row per credential is stored. It reports Worker identity/version, Ollama health and model, GPU utilization/memory/temperature, queue depth/failures, process uptime/memory, disk space, and one bounded error string. The administrator operations page treats a heartbeat older than five minutes as stale.
