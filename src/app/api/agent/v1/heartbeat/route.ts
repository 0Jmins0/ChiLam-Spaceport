import { NextRequest, NextResponse } from 'next/server';
import { AgentAuthError, verifyAgentRequest } from '@/lib/agent/auth';
import {
  AgentHeartbeatError,
  saveAgentHeartbeat,
  validateAgentHeartbeat,
} from '@/lib/agent/heartbeat';
import {
  AgentRequestError,
  beginAgentRequest,
  completeAgentRequest,
  failAgentRequest,
} from '@/lib/agent/request-store';

function errorResponse(error: unknown) {
  const known =
    error instanceof AgentAuthError ||
    error instanceof AgentRequestError ||
    error instanceof AgentHeartbeatError;
  const status = known ? error.status : 500;
  const response = NextResponse.json(
    {
      error: {
        code: known ? error.code : 'INTERNAL_ERROR',
        message: known ? error.message : 'Internal server error',
      },
    },
    { status },
  );
  if (error instanceof AgentAuthError && error.retryAfter) {
    response.headers.set('Retry-After', String(error.retryAfter));
  }
  return response;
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
    const auth = await verifyAgentRequest(request, 'heartbeat');
    const start = await beginAgentRequest(
      auth,
      'heartbeat-v1',
      request.method,
      request.nextUrl.pathname,
    );
    if (start.duplicate) {
      return NextResponse.json({ data: { requestId: start.requestId, duplicate: true } });
    }
    requestId = start.requestId;
    requestLeaseToken = start.leaseToken;
    let value: unknown;
    try {
      value = JSON.parse(auth.rawBody);
    } catch {
      throw new AgentHeartbeatError('INVALID_JSON', 'Request body must be valid JSON');
    }
    const input = validateAgentHeartbeat(value);
    const heartbeat = await saveAgentHeartbeat(auth.credential.id, input);
    await completeAgentRequest(requestId, 200, requestLeaseToken);
    return NextResponse.json({
      data: {
        requestId,
        duplicate: false,
        receivedAt: heartbeat.receivedAt.toISOString(),
      },
    });
  } catch (error) {
    const status =
      error instanceof AgentAuthError ||
      error instanceof AgentRequestError ||
      error instanceof AgentHeartbeatError
        ? error.status
        : 500;
    const code =
      error instanceof AgentAuthError ||
      error instanceof AgentRequestError ||
      error instanceof AgentHeartbeatError
        ? error.code
        : 'INTERNAL_ERROR';
    if (requestId && requestLeaseToken) {
      await failAgentRequest(requestId, code, status, requestLeaseToken).catch(() => undefined);
    }
    if (
      !(error instanceof AgentAuthError) &&
      !(error instanceof AgentRequestError) &&
      !(error instanceof AgentHeartbeatError)
    ) {
      console.error('Agent heartbeat failed:', error);
    }
    return errorResponse(error);
  }
}
