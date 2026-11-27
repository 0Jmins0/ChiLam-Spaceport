'use client';

import { useState } from 'react';

type CleanupResult = {
  cutoff: string;
  matched: number;
  deleted: number;
  scanned: number;
  scanLimitReached: boolean;
  objects: Array<{ key: string; lastModified: string; size: number }>;
};

export function PrivateUploadCleanupPanel() {
  const [result, setResult] = useState<CleanupResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(apply: boolean) {
    if (apply && !window.confirm('确认删除当前预览范围内超过 7 天的私有临时上传？')) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/edit/uploads/cleanup-stale', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          olderThanHours: 168,
          limit: 100,
          apply,
          keys: apply ? result?.objects.map((object) => object.key) : undefined,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '清理请求失败');
      setResult(payload.data);
      setMessage(apply ? `已删除 ${payload.data.deleted} 个临时对象` : '预览已更新');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '清理请求失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-5 rounded-md border border-border-gold bg-bg-dark/45 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-text-primary">私有临时上传清理</h2>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-text-muted">
            仅检查管理员 Edit Mode 中超过 7 天的 `temp/admin-edits/`
            对象。先预览，再显式删除；不会处理正式媒体或 News Radar 本地素材缓存。
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => run(false)}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            预览过期对象
          </button>
          <button
            type="button"
            disabled={busy || !result || result.matched === 0}
            onClick={() => run(true)}
            className="rounded-md border border-red-400/50 px-3 py-2 text-xs text-red-200 hover:border-red-300 disabled:opacity-40"
          >
            删除预览范围
          </button>
        </div>
      </div>
      {message && (
        <p className="mt-3 text-xs text-accent" role="status">
          {message}
        </p>
      )}
      {result && (
        <div className="mt-3 text-xs text-text-muted">
          <p>
            匹配 {result.matched} 个，已扫描 {result.scanned} 个；截止时间{' '}
            {new Date(result.cutoff).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong' })}
          </p>
          {result.scanLimitReached && (
            <p className="mt-1 text-amber-100">扫描达到安全上限，请先处理当前批次后再次预览。</p>
          )}
          {result.objects.length > 0 && (
            <div className="mt-3 max-h-48 overflow-auto border-t border-border-gold/30 pt-2">
              {result.objects.map((object) => (
                <p key={object.key} className="break-all py-1">
                  {object.key} · {Math.round(object.size / 1024)} KB
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
