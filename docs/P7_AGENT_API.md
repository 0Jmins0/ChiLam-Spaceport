# P7 Agent Ingestion API v1

## Purpose

`POST /api/agent/v1/ingest` accepts candidate drafts and candidate asset metadata only. It cannot publish, update, or delete formal content. The endpoint is disabled unless `INGESTION_AGENT_ENABLED=true`.

The submitted `run.sourceKey` must already exist in the administrator-managed `IngestionSource` table, be marked `VERIFIED`, and be enabled. The API never creates or verifies a source automatically.

## Authentication headers

| Header | Requirement |
| --- | --- |
| `X-Agent-Key-Id` | Active machine credential key ID |
| `X-Agent-Timestamp` | ISO 8601 timestamp, within five minutes |
| `X-Agent-Nonce` | Unique 16-200 character nonce |
| `Idempotency-Key` | Stable key for one submission |
| `X-Agent-Signature-Version` | `v1` |
| `X-Agent-Signature` | Lowercase or uppercase hex HMAC-SHA256 |
| `Content-Type` | `application/json` |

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

| Code | Meaning |
| --- | --- |
| `INVALID_CREDENTIAL` | Credential is missing, revoked, expired, or unknown |
| `INSUFFICIENT_SCOPE` | Credential does not contain `ingest` |
| `INVALID_SIGNATURE` | Signature or timestamp validation failed |
| `REPLAY_DETECTED` | Nonce was already used |
| `IDEMPOTENCY_CONFLICT` | Same idempotency key, different body |
| `RATE_LIMITED` | Credential request rate exceeded |
| `SCHEMA_VALIDATION_FAILED` | Request does not match ingestion v1 |
| `URL_VALIDATION_FAILED` | One or more URLs violate storage policy |
| `SOURCE_NOT_CONFIGURED` | `sourceKey` is absent from the channel library |
| `SOURCE_UNVERIFIED` | The source exists but has not been manually verified |
| `SOURCE_DISABLED` | The configured source is disabled |

## Administrator JSON import

`POST /api/admin/ingestion/import` accepts the same request body through the existing administrator HttpOnly session. The `/admin/import` page provides file and text import. This fallback also creates drafts only and uses the same URL, source, deduplication, and schema validation rules.

## Secret handling

Machine secrets are generated at credential creation and returned once. The database stores AES-256-GCM ciphertext plus a non-secret fingerprint. The encryption master key is server-only. Do not place the machine secret in browser code, Git, logs, screenshots, query strings, or the Worker SQLite database without OS-level protection.

Required server environment variables:

- `AGENT_CREDENTIAL_KEY_VERSION=1`
- `AGENT_CREDENTIAL_MASTER_KEY_V1=<base64 encoded 32-byte key>`
- `AGENT_REMOTE_HASH_SALT=<private random value>`
- `INGESTION_AGENT_ENABLED=true` only after the endpoint and Worker are ready for the target environment

Key rotation adds a new versioned master key and increments `AGENT_CREDENTIAL_KEY_VERSION`. Old versioned keys must remain available while credentials encrypted with them are active.
