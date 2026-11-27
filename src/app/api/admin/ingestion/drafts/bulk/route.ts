import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import {
  transitionIngestionDraft,
  type DraftTransitionAction,
} from '@/lib/ingestion/draft-service';

interface BulkItem {
  id: string;
  version: number;
}

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const body = await request.json();
  const action = body?.action as DraftTransitionAction;
  const items = body?.items as BulkItem[];
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 50 ||
    !['start_review', 'defer', 'reject', 'request_revision', 'approve'].includes(action)
  ) {
    return NextResponse.json(
      { error: { code: 'VALIDATION_ERROR', message: '批量请求格式无效，最多 50 条' } },
      { status: 400 },
    );
  }

  const results = [];
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !Number.isInteger(item.version)) {
      results.push({ id: item?.id || null, success: false, error: '条目格式无效' });
      continue;
    }
    try {
      const draft = await transitionIngestionDraft(item.id, admin.adminId, {
        version: item.version,
        action,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      results.push({ id: item.id, success: true, version: draft.version, status: draft.status });
    } catch (error) {
      results.push({
        id: item.id,
        success: false,
        error: error instanceof Error ? error.message : '操作失败',
      });
    }
  }

  const succeeded = results.filter((item) => item.success).length;
  return NextResponse.json({ data: { results, succeeded, failed: results.length - succeeded } });
}
