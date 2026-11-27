import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { deletePrivateFiles, listStaleAdminEditTempObjects } from '@/lib/r2';

export const dynamic = 'force-dynamic';

const MAX_REQUEST_BYTES = 128 * 1024;
const ADMIN_EDIT_TEMP_PREFIX = 'temp/admin-edits/';

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    return NextResponse.json({ error: '请求体超出限制' }, { status: 413 });
  }

  try {
    const body = (await request.json()) as {
      olderThanHours?: unknown;
      limit?: unknown;
      apply?: unknown;
      keys?: unknown;
    };
    const olderThanHours = Number(body.olderThanHours ?? 168);
    const limit = Number(body.limit ?? 100);
    const apply = body.apply === true;
    if (!Number.isInteger(olderThanHours) || olderThanHours < 24 || olderThanHours > 24 * 365) {
      return NextResponse.json({ error: 'olderThanHours 必须为 24-8760 的整数' }, { status: 400 });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return NextResponse.json({ error: 'limit 必须为 1-500 的整数' }, { status: 400 });
    }

    const requestedKeys = Array.isArray(body.keys) ? body.keys : [];
    if (
      requestedKeys.some(
        (key) =>
          typeof key !== 'string' || key.length > 1_024 || !key.startsWith(ADMIN_EDIT_TEMP_PREFIX),
      ) ||
      requestedKeys.length > limit ||
      new Set(requestedKeys).size !== requestedKeys.length
    ) {
      return NextResponse.json({ error: '待清理对象列表无效' }, { status: 400 });
    }
    if (apply && requestedKeys.length === 0) {
      return NextResponse.json({ error: '请先预览并提交待清理对象' }, { status: 400 });
    }

    const before = new Date(Date.now() - olderThanHours * 60 * 60 * 1_000);
    const result = await listStaleAdminEditTempObjects({ before, limit });
    const staleByKey = new Map(result.objects.map((object) => [object.key, object]));
    const selectedObjects = apply
      ? requestedKeys.map((key) => staleByKey.get(key)).filter((object) => object !== undefined)
      : result.objects;
    if (apply && selectedObjects.length !== requestedKeys.length) {
      return NextResponse.json({ error: '预览对象已变化，请刷新预览后重试' }, { status: 409 });
    }
    if (apply) {
      await deletePrivateFiles(requestedKeys);
    }

    return NextResponse.json({
      data: {
        apply,
        cutoff: before.toISOString(),
        matched: selectedObjects.length,
        deleted: apply ? selectedObjects.length : 0,
        scanned: result.scanned,
        scanLimitReached: result.scanLimitReached,
        objects: selectedObjects,
      },
    });
  } catch (error) {
    console.error('[Admin Edit Stale Upload Cleanup] Error:', error);
    return NextResponse.json({ error: '检查或清理私有临时上传失败' }, { status: 500 });
  }
}
