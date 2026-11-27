import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { AgentIngestionError, persistAgentSubmission } from '@/lib/agent/ingest-service';
import { validateSubmissionStoredUrls } from '@/lib/agent/submission-policy';
import { validateIngestionSubmission } from '@/lib/agent/validate';

const MAX_IMPORT_BYTES = 12 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin)
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
      { status: 401 },
    );
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_IMPORT_BYTES)
    return NextResponse.json(
      { error: { code: 'BODY_TOO_LARGE', message: 'Import file is too large' } },
      { status: 413 },
    );
  try {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_IMPORT_BYTES)
      return NextResponse.json(
        { error: { code: 'BODY_TOO_LARGE', message: 'Import file is too large' } },
        { status: 413 },
      );
    let value: unknown;
    try {
      value = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        { error: { code: 'INVALID_JSON', message: 'Import file must be valid JSON' } },
        { status: 400 },
      );
    }
    const validation = validateIngestionSubmission(value);
    if (!validation.success)
      return NextResponse.json(
        {
          error: {
            code: 'SCHEMA_VALIDATION_FAILED',
            message: 'Import does not match ingestion v1',
            details: validation.issues,
          },
        },
        { status: 400 },
      );
    const urlIssues = validateSubmissionStoredUrls(validation.data);
    if (urlIssues.length)
      return NextResponse.json(
        {
          error: {
            code: 'URL_VALIDATION_FAILED',
            message: 'Import contains disallowed URLs',
            details: urlIssues,
          },
        },
        { status: 400 },
      );
    const result = await persistAgentSubmission(validation.data, { adminId: admin.adminId });
    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    if (error instanceof AgentIngestionError)
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
    console.error('Admin ingestion import failed:', error);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
      { status: 500 },
    );
  }
}
