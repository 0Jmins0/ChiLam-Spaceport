'use client';

import { useState } from 'react';
import Link from 'next/link';

export function JsonImportForm() {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      setResult({ ok: false, message: '\u6587\u4ef6\u8d85\u8fc7 12MB \u9650\u5236' });
      return;
    }
    setValue(await file.text());
    setResult(null);
  }

  async function submit() {
    setResult(null);
    try {
      JSON.parse(value);
    } catch {
      setResult({ ok: false, message: 'JSON \u683c\u5f0f\u65e0\u6548' });
      return;
    }
    setBusy(true);
    try {
      const response = await fetch('/api/admin/ingestion/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: value,
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || '\u5bfc\u5165\u5931\u8d25');
      setResult({
        ok: true,
        message: `\u65b0\u5efa ${payload.data.createdDrafts.length} \u6761\uff0c\u91cd\u590d ${payload.data.duplicateDrafts.length} \u6761`,
      });
    } catch (error) {
      setResult({
        ok: false,
        message: error instanceof Error ? error.message : '\u5bfc\u5165\u5931\u8d25',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex cursor-pointer rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent">
          {'\u9009\u62e9 JSON \u6587\u4ef6'}
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={(event) => readFile(event.target.files?.[0])}
          />
        </label>
        <Link
          href="/api/admin/ingestion/import/schema"
          target="_blank"
          className="text-xs text-accent hover:text-accent-hover"
        >
          {'\u67e5\u770b\u534f\u8bae Schema'}
        </Link>
      </div>
      <textarea
        value={value}
        onChange={(event) => setValue(event.target.value)}
        rows={24}
        spellCheck={false}
        placeholder="{schemaVersion:1.0, ...}"
        className="mt-4 w-full rounded-md border border-border-gold bg-bg-darker p-3 font-mono text-xs leading-5 text-text-primary outline-none focus:border-accent"
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <span
          className={result?.ok ? 'text-xs text-emerald-300' : 'text-xs text-red-200'}
          role="status"
        >
          {result?.message}
        </span>
        <div className="flex gap-2">
          {result?.ok && (
            <Link
              href="/admin/review"
              className="rounded-md border border-border-gold px-3 py-2 text-xs text-accent"
            >
              {'\u6253\u5f00\u6536\u4ef6\u7bb1'}
            </Link>
          )}
          <button
            type="button"
            disabled={busy || !value.trim()}
            onClick={submit}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg-darker hover:bg-accent-hover disabled:opacity-40"
          >
            {busy ? '\u5bfc\u5165\u4e2d' : '\u6821\u9a8c\u5e76\u5bfc\u5165'}
          </button>
        </div>
      </div>
    </section>
  );
}
