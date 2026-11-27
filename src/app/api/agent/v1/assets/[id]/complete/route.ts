import { NextRequest, NextResponse } from 'next/server';
import { AgentAuthError, verifyAgentRequest } from '@/lib/agent/auth';
import {
  AgentRequestError,
  beginAgentRequest,
  completeAgentRequest,
  failAgentRequest,
} from '@/lib/agent/request-store';
import { prisma } from '@/lib/db';
import {
  IngestionConflictError,
  IngestionNotFoundError,
  IngestionValidationError,
} from '@/lib/ingestion/draft-service';
import { completeAssetPromotion } from '@/lib/ingestion/promotion-service';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function knownError(error: unknown) {
  if (error instanceof AgentAuthError || error instanceof AgentRequestError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof IngestionValidationError) {
    return { status: 400, code: 'VALIDATION_ERROR', message: error.message };
  }
  if (error instanceof IngestionConflictError) {
    return { status: 409, code: 'PROMOTION_CONFLICT', message: error.message };
  }
  if (error instanceof IngestionNotFoundError) {
    return { status: 404, code: 'NOT_FOUND', message: error.message };
  }
  return null;
}

export async function POST(request: NextRequest, { params }: RouteContext) {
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
    let body: unknown;
    try {
      body = JSON.parse(auth.rawBody);
    } catch {
      const start = await beginAgentRequest(
        auth,
        'asset-complete-v1',
        request.method,
        request.nextUrl.pathname,
      );
      if (start.duplicate)
        throw new AgentRequestError('REPLAY_DETECTED', 'Completion request was already used');
      requestId = start.requestId;
      requestLeaseToken = start.leaseToken;
      throw new IngestionValidationError('Request body must be valid JSON');
    }
    const start = await beginAgentRequest(
      auth,
      'asset-complete-v1',
      request.method,
      request.nextUrl.pathname,
    );
    if (start.duplicate) {
      if (start.status === 'ACCEPTED') {
        return NextResponse.json({ data: { requestId: start.requestId, duplicate: true } });
      }
      throw new AgentRequestError('REPLAY_DETECTED', 'Completion request was already used');
    }
    requestId = start.requestId;
    requestLeaseToken = start.leaseToken;
    const { id } = await params;
    const result = await completeAssetPromotion(
      id,
      auth.credential.id,
      body as { success: boolean; objectKey: string; leaseExpiresAt: string; error?: string },
    );
    await Promise.all([
      completeAgentRequest(requestId, 200, requestLeaseToken),
      prisma.agentCredential.update({
        where: { id: auth.credential.id },
        data: { lastUsedAt: new Date() },
      }),
    ]);
    return NextResponse.json({ data: { requestId, duplicate: false, ...result } });
  } catch (error) {
    const known = knownError(error);
    const status = known?.status ?? 500;
    const code = known?.code ?? 'INTERNAL_ERROR';
    if (requestId && requestLeaseToken) {
      await failAgentRequest(requestId, code, status, requestLeaseToken).catch(() => undefined);
    }
    if (!known) console.error('Agent asset completion failed:', error);
    const response = NextResponse.json(
      { error: { code, message: known?.message ?? 'Internal server error' } },
      { status },
    );
    if (error instanceof AgentAuthError && error.retryAfter) {
      response.headers.set('Retry-After', String(error.retryAfter));
    }
    return response;
  }
}
