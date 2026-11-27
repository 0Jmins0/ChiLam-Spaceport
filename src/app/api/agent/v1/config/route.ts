import { NextRequest, NextResponse } from 'next/server';
import { AgentAuthError, verifyAgentRequest } from '@/lib/agent/auth';
import {
  AgentRequestError,
  beginAgentRequest,
  completeAgentRequest,
  failAgentRequest,
} from '@/lib/agent/request-store';
import { AGENT_RUNTIME_CONFIG_VERSION, getAgentRuntimeConfig } from '@/lib/agent/runtime-config';
import { prisma } from '@/lib/db';

function errorResponse(error: unknown) {
  const known = error instanceof AgentAuthError || error instanceof AgentRequestError;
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

export async function GET(request: NextRequest) {
  if (process.env.INGESTION_AGENT_ENABLED !== 'true') {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Not found' } },
      { status: 404 },
    );
  }
  let requestId: string | null = null;
  let requestLeaseToken: string | null = null;
  try {
    const auth = await verifyAgentRequest(request, 'config');
    const start = await beginAgentRequest(
      auth,
      AGENT_RUNTIME_CONFIG_VERSION,
      request.method,
      request.nextUrl.pathname,
    );
    if (start.duplicate) {
      const config = await getAgentRuntimeConfig();
      return NextResponse.json({
        data: { requestId: start.requestId, duplicate: true, config },
      });
    }
    requestId = start.requestId;
    requestLeaseToken = start.leaseToken;
    const config = await getAgentRuntimeConfig();
    await Promise.all([
      completeAgentRequest(requestId, 200, requestLeaseToken),
      prisma.agentCredential.update({
        where: { id: auth.credential.id },
        data: { lastUsedAt: new Date() },
      }),
    ]);
    return NextResponse.json({
      data: { requestId, duplicate: false, config },
    });
  } catch (error) {
    const status =
      error instanceof AgentAuthError || error instanceof AgentRequestError ? error.status : 500;
    const code =
      error instanceof AgentAuthError || error instanceof AgentRequestError
        ? error.code
        : 'INTERNAL_ERROR';
    if (requestId && requestLeaseToken) {
      await failAgentRequest(requestId, code, status, requestLeaseToken).catch(() => undefined);
    }
    if (!(error instanceof AgentAuthError) && !(error instanceof AgentRequestError)) {
      console.error('Agent config read failed:', error);
    }
    return errorResponse(error);
  }
}
