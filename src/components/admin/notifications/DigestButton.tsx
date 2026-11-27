'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function DigestButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function generate() {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/notifications/digest', { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '生成日报失败');
      setMessage(result.data.createdCount > 0 ? '已生成今日管理员日报' : '今日管理员日报已存在');
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '生成日报失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {message && (
        <span className="text-xs text-text-muted" role="status">
          {message}
        </span>
      )}
      <button
        type="button"
        onClick={generate}
        disabled={busy}
        className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary transition-colors hover:border-accent hover:text-accent disabled:opacity-40"
      >
        {busy ? '正在汇总…' : '生成今日日报'}
      </button>
    </div>
  );
}
