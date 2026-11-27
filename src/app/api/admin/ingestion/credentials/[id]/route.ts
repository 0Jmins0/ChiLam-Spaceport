import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { AgentCredentialStoreError, revokeAgentCredential } from '@/lib/agent/credential-store';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function errorResponse(error: unknown) {
  if (error instanceof AgentCredentialStoreError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }
  console.error('Agent credential revocation failed:', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Unable to revoke agent credential' } },
    { status: 500 },
  );
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new AgentCredentialStoreError(
        'VALIDATION_ERROR',
        'Request body must be an object',
        400,
      );
    }
    return NextResponse.json(
      { data: await revokeAgentCredential(id, admin.adminId, body) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
