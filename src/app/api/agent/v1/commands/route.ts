import { NextRequest, NextResponse } from 'next/server';
import { AgentAuthError, verifyAgentRequest } from '@/lib/agent/auth';
import {
  AgentRequestError,
  beginAgentRequest,
  completeAgentRequest,
  failAgentRequest,
} from '@/lib/agent/request-store';
import { getNextAcquisitionCommand } from '@/lib/ingestion/acquisition-service';
import { getNextPromotionCommand } from '@/lib/ingestion/promotion-service';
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
    const auth = await verifyAgentRequest(request, 'assets');
    const start = await beginAgentRequest(
      auth,
      'commands-v1',
      request.method,
      request.nextUrl.pathname,
    );
    if (start.duplicate) {
      throw new AgentRequestError('REPLAY_DETECTED', 'Command poll request was already used');
    }
    requestId = start.requestId;
    requestLeaseToken = start.leaseToken;
    const command =
      (await getNextAcquisitionCommand(auth.credential.id)) ??
      (await getNextPromotionCommand(auth.credential.id));
    await Promise.all([
      completeAgentRequest(requestId, 200, requestLeaseToken),
      prisma.agentCredential.update({
        where: { id: auth.credential.id },
        data: { lastUsedAt: new Date() },
      }),
    ]);
    return NextResponse.json({ data: { requestId, command } });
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
      console.error('Agent command poll failed:', error);
    }
    return errorResponse(error);
  }
}
