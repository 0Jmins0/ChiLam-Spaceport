import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import {
  AgentCredentialStoreError,
  createAgentCredential,
  listAgentCredentials,
} from '@/lib/agent/credential-store';

function errorResponse(error: unknown) {
  if (error instanceof AgentCredentialStoreError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }
  console.error('Agent credential admin API failed:', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Unable to manage agent credentials' } },
    { status: 500 },
  );
}

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json(
      { data: await listAgentCredentials() },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AgentCredentialStoreError(
        'VALIDATION_ERROR',
        'Request body must be an object',
        400,
      );
    }
    const result = await createAgentCredential(admin.adminId, body);
    return NextResponse.json(
      {
        data: {
          ...result.credential,
          secret: result.secret,
          secretReturnedOnce: true,
        },
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
