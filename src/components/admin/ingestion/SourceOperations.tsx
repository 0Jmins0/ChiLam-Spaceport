'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatHongKongDate } from './ingestion-display';

interface SourceRow {
  id: string;
  key: string;
  name: string;
  platform: string;
  sourceUrl: string | null;
  feedUrl: string | null;
  method: string;
  status: string;
  priority: string;
  keywords: string[];
  checkIntervalMinutes: number;
  isEnabled: boolean;
  isOfficial: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  lastErrorMessage: string | null;
  _count: { drafts: number; runs: number };
}

interface RunRow {
  id: string;
  status: string;
  startedAt: string;
  durationMs: number | null;
  fetchedCount: number;
  createdCount: number;
  duplicateCount: number;
  failedCount: number;
  errorMessage: string | null;
  source: { name: string; key: string } | null;
}

const inputClass =
  'h-9 rounded-md border border-border-gold bg-bg-darker px-2 text-sm text-text-primary outline-none focus:border-accent';

export function SourceOperations({ sources, runs }: { sources: SourceRow[]; runs: RunRow[] }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  async function createSource(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setMessage('');
    const payload = {
      key: form.get('key'),
      name: form.get('name'),
      platform: form.get('platform'),
      method: form.get('method'),
      sourceUrl: form.get('sourceUrl'),
      feedUrl: form.get('feedUrl'),
      priority: form.get('priority'),
      checkIntervalMinutes: Number(form.get('checkIntervalMinutes')),
      isEnabled: form.get('isEnabled') === 'on',
      isOfficial: form.get('isOfficial') === 'on',
      keywords: String(form.get('keywords') || '')
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean),
    };
    try {
      const response = await fetch('/api/admin/ingestion/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error?.message || result.error || '\u521b\u5efa\u5931\u8d25');
      setMessage('\u6765\u6e90\u5df2\u521b\u5efa\uff0c\u9ed8\u8ba4\u4e3a\u672a\u6838\u5b9e');
      formElement.reset();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u521b\u5efa\u5931\u8d25');
    }
  }
  return (
    <div className="space-y-5">
      <form
        onSubmit={createSource}
        className="rounded-md border border-border-gold bg-bg-dark/45 p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-text-primary">{'\u65b0\u589e\u6765\u6e90'}</h3>
            <p className="mt-1 text-xs text-text-muted">
              {
                '\u53ea\u5f55\u5165\u5df2\u6838\u5b9e\u7684\u516c\u5f00\u6765\u6e90\uff1b\u65b0\u6765\u6e90\u4ecd\u9700\u624b\u5de5\u6807\u8bb0 VERIFIED\u3002'
              }
            </p>
          </div>
          <span className="text-xs text-text-muted" role="status">
            {message}
          </span>
        </div>
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
          <input required name="key" placeholder="source-key" className={inputClass} />
          <input required name="name" placeholder="Source name" className={inputClass} />
          <input required name="platform" placeholder="Platform" className={inputClass} />
          <select name="method" defaultValue="RSS" className={inputClass}>
            <option>API</option>
            <option>RSS</option>
            <option>ATOM</option>
            <option>WEBHOOK</option>
            <option>WEB_PAGE</option>
            <option>SEARCH</option>
            <option>MANUAL_IMPORT</option>
          </select>
          <input name="sourceUrl" placeholder="https://source.example/" className={inputClass} />
          <input name="feedUrl" placeholder="https://source.example/feed" className={inputClass} />
          <input
            name="keywords"
            placeholder={'\u5173\u952e\u8bcd\uff0c\u9017\u53f7\u5206\u9694'}
            className={inputClass}
          />
          <div className="flex gap-2">
            <select name="priority" defaultValue="B" className={`${inputClass} flex-1`}>
              <option>S</option>
              <option>A</option>
              <option>B</option>
              <option>C</option>
            </select>
            <input
              type="number"
              name="checkIntervalMinutes"
              min={5}
              max={1440}
              defaultValue={15}
              className={`${inputClass} w-24`}
            />
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                name="isEnabled"
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              {'\u521b\u5efa\u540e\u542f\u7528'}
            </label>
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                name="isOfficial"
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              {'\u5b98\u65b9\u6765\u6e90'}
            </label>
          </div>
          <button
            type="submit"
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg-darker"
          >
            {'\u521b\u5efa\u6765\u6e90'}
          </button>
        </div>
      </form>
      <section className="rounded-md border border-border-gold bg-bg-dark/45">
        <div className="border-b border-border-gold/50 px-4 py-3">
          <h3 className="text-sm font-medium text-text-primary">
            {'\u6e20\u9053\u5e93'} ({sources.length})
          </h3>
        </div>
        {sources.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-text-muted">
            {'\u5c1a\u672a\u914d\u7f6e\u6765\u6e90'}
          </p>
        ) : (
          <div className="divide-y divide-border-gold/30">
            {sources.map((source) => (
              <SourceCard key={source.id} source={source} onSaved={() => router.refresh()} />
            ))}
          </div>
        )}
      </section>
      <RunList runs={runs} />
    </div>
  );
}

function SourceCard({ source, onSaved }: { source: SourceRow; onSaved: () => void }) {
  const [message, setMessage] = useState('');
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const response = await fetch(`/api/admin/ingestion/sources/${source.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.get('name'),
        platform: form.get('platform'),
        method: form.get('method'),
        sourceUrl: form.get('sourceUrl'),
        feedUrl: form.get('feedUrl'),
        keywords: String(form.get('keywords') || '')
          .split(/[,\n]/)
          .map((item) => item.trim())
          .filter(Boolean),
        status: form.get('status'),
        priority: form.get('priority'),
        checkIntervalMinutes: Number(form.get('checkIntervalMinutes')),
        isEnabled: form.get('isEnabled') === 'on',
        isOfficial: form.get('isOfficial') === 'on',
      }),
    });
    const result = await response.json();
    if (!response.ok) setMessage(result.error?.message || '\u4fdd\u5b58\u5931\u8d25');
    else {
      setMessage('\u5df2\u4fdd\u5b58');
      onSaved();
    }
  }
  return (
    <form onSubmit={save} className="px-4 py-4">
      <div className="grid gap-3 xl:grid-cols-[minmax(240px,1fr)_repeat(3,130px)_auto] xl:items-center">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-text-primary">
            {source.name} <span className="text-xs text-text-muted">({source.key})</span>
          </p>
          <p className="mt-1 truncate text-xs text-text-muted">
            {source.platform} | {source.method} | {'\u8349\u7a3f'} {source._count.drafts} |{' '}
            {'\u8fd0\u884c'} {source._count.runs}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            {'\u6700\u8fd1\u6210\u529f'} {formatHongKongDate(source.lastSuccessAt)} |{' '}
            {'\u8fde\u7eed\u5931\u8d25'} {source.consecutiveFailures}
          </p>
          {source.lastErrorMessage && (
            <p className="mt-1 truncate text-xs text-red-200">{source.lastErrorMessage}</p>
          )}
        </div>
        <select name="status" defaultValue={source.status} className={inputClass}>
          <option>UNVERIFIED</option>
          <option>VERIFIED</option>
          <option>ACCESS_RESTRICTED</option>
          <option>DISABLED</option>
        </select>
        <select name="priority" defaultValue={source.priority} className={inputClass}>
          <option>S</option>
          <option>A</option>
          <option>B</option>
          <option>C</option>
        </select>
        <input
          type="number"
          name="checkIntervalMinutes"
          min={5}
          max={1440}
          defaultValue={source.checkIntervalMinutes}
          className={inputClass}
          aria-label="检查间隔（分钟）"
        />
        <div className="flex flex-wrap items-center justify-end gap-3">
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <input
              type="checkbox"
              name="isOfficial"
              defaultChecked={source.isOfficial}
              className="h-4 w-4 accent-[var(--color-accent)]"
            />
            {'\u5b98\u65b9'}
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <input
              type="checkbox"
              name="isEnabled"
              defaultChecked={source.isEnabled}
              className="h-4 w-4 accent-[var(--color-accent)]"
            />
            {'\u542f\u7528'}
          </label>
          <button
            type="submit"
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            {'\u4fdd\u5b58'}
          </button>
          <span className="text-xs text-accent" role="status">
            {message}
          </span>
        </div>
      </div>
      <details className="mt-3 border-t border-border-gold/30 pt-3">
        <summary className="cursor-pointer text-xs text-accent">编辑渠道详情</summary>
        <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          <input required name="name" defaultValue={source.name} className={inputClass} />
          <input required name="platform" defaultValue={source.platform} className={inputClass} />
          <select name="method" defaultValue={source.method} className={inputClass}>
            <option>API</option>
            <option>RSS</option>
            <option>ATOM</option>
            <option>WEBHOOK</option>
            <option>WEB_PAGE</option>
            <option>SEARCH</option>
            <option>MANUAL_IMPORT</option>
          </select>
          <input
            name="sourceUrl"
            type="url"
            defaultValue={source.sourceUrl || ''}
            placeholder="来源主页 URL"
            className={inputClass}
          />
          <input
            name="feedUrl"
            type="url"
            defaultValue={source.feedUrl || ''}
            placeholder="RSS / Atom URL"
            className={inputClass}
          />
          <textarea
            name="keywords"
            defaultValue={source.keywords.join('\n')}
            rows={3}
            placeholder="关键词，每行或逗号分隔"
            className="rounded-md border border-border-gold bg-bg-darker px-2 py-2 text-sm text-text-primary outline-none focus:border-accent md:col-span-2 xl:col-span-3"
          />
        </div>
      </details>
    </form>
  );
}

function RunList({ runs }: { runs: RunRow[] }) {
  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="border-b border-border-gold/50 px-4 py-3">
        <h3 className="text-sm font-medium text-text-primary">
          {'\u6700\u8fd1\u8fd0\u884c'} ({runs.length})
        </h3>
      </div>
      {runs.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-text-muted">
          {'\u6682\u65e0\u8fd0\u884c\u8bb0\u5f55'}
        </p>
      ) : (
        <div className="divide-y divide-border-gold/30">
          {runs.map((run) => (
            <div
              key={run.id}
              className="grid gap-1 px-4 py-3 text-xs md:grid-cols-[minmax(180px,1fr)_140px_260px_160px] md:items-center"
            >
              <span className="truncate text-text-secondary">
                {run.source?.name || '\u624b\u5de5\u5bfc\u5165'}
              </span>
              <span
                className={
                  run.status === 'FAILED'
                    ? 'text-red-200'
                    : run.status === 'ACCESS_RESTRICTED'
                      ? 'text-amber-200'
                      : 'text-text-muted'
                }
              >
                {run.status}
              </span>
              <span className="text-text-muted">
                {'\u53d1\u73b0'} {run.fetchedCount} | {'\u65b0\u5efa'} {run.createdCount} |{' '}
                {'\u91cd\u590d'} {run.duplicateCount} | {'\u5931\u8d25'} {run.failedCount}
              </span>
              <span className="text-text-muted">{formatHongKongDate(run.startedAt)}</span>
              {run.errorMessage && (
                <span className="truncate text-red-200 md:col-span-4">{run.errorMessage}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
