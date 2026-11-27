import { NextRequest, NextResponse } from 'next/server';
import { AgentRequestStatus } from '@/generated/prisma/client';
import { AgentAuthError, verifyAgentRequest } from '@/lib/agent/auth';
import { AgentIngestionError, persistAgentSubmission } from '@/lib/agent/ingest-service';
import {
  AgentRequestError,
  beginAgentRequest,
  completeAgentRequest,
  failAgentRequest,
} from '@/lib/agent/request-store';
import { validateSubmissionStoredUrls } from '@/lib/agent/submission-policy';
import { validateIngestionSubmission } from '@/lib/agent/validate';
import { prisma } from '@/lib/db';

class AgentApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function duplicateResponse(
  start: Extract<Awaited<ReturnType<typeof beginAgentRequest>>, { duplicate: true }>,
) {
  if (
    start.status === AgentRequestStatus.ACCEPTED ||
    start.status === AgentRequestStatus.DUPLICATE
  ) {
    return NextResponse.json(
      { data: { requestId: start.requestId, duplicate: true, draftIds: start.draftIds } },
      { status: 200 },
    );
  }
  if (start.status === AgentRequestStatus.RECEIVED) {
    return NextResponse.json(
      { error: { code: 'REQUEST_IN_PROGRESS', message: 'Request is still being processed' } },
      { status: 409 },
    );
  }
  return NextResponse.json(
    {
      error: {
        code: start.errorCode || 'PREVIOUS_REQUEST_FAILED',
        message: 'The idempotent request previously failed',
      },
    },
    { status: start.responseStatus || 409 },
  );
}

export async function POST(request: NextRequest) {
  if (process.env.INGESTION_AGENT_ENABLED !== 'true') {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Not found' } },
      { status: 404 },
    );
  }
  let requestId: string | null = null;
  let requestLeaseToken: string | null = null;
  try {
    const auth = await verifyAgentRequest(request, 'ingest');
    let value: unknown;
    try {
      value = JSON.parse(auth.rawBody);
    } catch {
      const start = await beginAgentRequest(
        auth,
        'unknown',
        request.method,
        request.nextUrl.pathname,
      );
      if (start.duplicate) return duplicateResponse(start);
      requestId = start.requestId;
      requestLeaseToken = start.leaseToken;
      throw new AgentApiError('INVALID_JSON', 'Request body must be valid JSON');
    }
    const schemaVersion =
      typeof value === 'object' && value && 'schemaVersion' in value
        ? String(value.schemaVersion).slice(0, 50)
        : 'unknown';
    const start = await beginAgentRequest(
      auth,
      schemaVersion,
      request.method,
      request.nextUrl.pathname,
    );
    if (start.duplicate) return duplicateResponse(start);
    requestId = start.requestId;
    requestLeaseToken = start.leaseToken;

    const validation = validateIngestionSubmission(value);
    if (!validation.success)
      throw new AgentApiError(
        'SCHEMA_VALIDATION_FAILED',
        'Submission does not match ingestion v1',
        400,
        validation.issues,
      );
    const urlIssues = validateSubmissionStoredUrls(validation.data);
    if (urlIssues.length)
      throw new AgentApiError(
        'URL_VALIDATION_FAILED',
        'Submission contains disallowed URLs',
        400,
        urlIssues,
      );

    const result = await persistAgentSubmission(validation.data, {
      credentialId: auth.credential.id,
      requestId,
    });
    await Promise.all([
      completeAgentRequest(requestId, 201, requestLeaseToken),
      prisma.agentCredential.update({
        where: { id: auth.credential.id },
        data: { lastUsedAt: new Date() },
      }),
    ]);
    return NextResponse.json({ data: { requestId, duplicate: false, ...result } }, { status: 201 });
  } catch (error) {
    const known =
      error instanceof AgentAuthError ||
      error instanceof AgentRequestError ||
      error instanceof AgentIngestionError ||
      error instanceof AgentApiError;
    const status = known ? error.status : 500;
    const code = known ? error.code : 'INTERNAL_ERROR';
    if (requestId && requestLeaseToken) {
      await failAgentRequest(requestId, code, status, requestLeaseToken).catch(() => undefined);
    }
    if (!known) console.error('Agent ingestion failed:', error);
    const response = NextResponse.json(
      {
        error: {
          code,
          message: known ? error.message : 'Internal server error',
          details: error instanceof AgentApiError ? error.details : undefined,
        },
      },
      { status },
    );
    if (error instanceof AgentAuthError && error.retryAfter)
      response.headers.set('Retry-After', String(error.retryAfter));
    return response;
  }
}
