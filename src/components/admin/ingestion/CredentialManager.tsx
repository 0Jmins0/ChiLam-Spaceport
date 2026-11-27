'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatHongKongDate } from './ingestion-display';

interface CredentialRow {
  id: string;
  keyId: string;
  name: string;
  secretFingerprint: string;
  scopes: string[];
  status: string;
  rateLimitPerMinute: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  heartbeat: {
    workerId: string;
    workerVersion: string | null;
    status: string;
    ollamaHealthy: boolean;
    ollamaModel: string | null;
    metrics: {
      gpu?: {
        name?: string | null;
        memoryTotalMb?: number | null;
        memoryUsedMb?: number | null;
        utilizationPercent?: number | null;
        temperatureC?: number | null;
      };
      queues?: {
        pending?: number;
        aiPending?: number;
        outboxPending?: number;
        assetPending?: number;
        failed?: number;
      };
      lastError?: string | null;
    };
    reportedAt: string;
    receivedAt: string;
  } | null;
}

const scopes = ['ingest', 'config', 'heartbeat', 'assets'];
const inputClass =
  'h-9 rounded-md border border-border-gold bg-bg-darker px-2 text-sm text-text-primary outline-none focus:border-accent';

export function CredentialManager({ credentials }: { credentials: CredentialRow[] }) {
  const router = useRouter();
  const [secret, setSecret] = useState<{ keyId: string; value: string } | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const expiresAt = String(form.get('expiresAt') || '');
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/ingestion/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.get('name'),
          scopes: scopes.filter((scope) => form.get(scope) === 'on'),
          rateLimitPerMinute: Number(form.get('rateLimitPerMinute')),
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || '\u521b\u5efa\u5931\u8d25');
      setSecret({ keyId: result.data.keyId, value: result.data.secret });
      setMessage(
        '\u51ed\u8bc1\u5df2\u521b\u5efa\uff0c\u660e\u6587\u5bc6\u94a5\u4ec5\u663e\u793a\u8fd9\u4e00\u6b21',
      );
      formElement.reset();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u521b\u5efa\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    const reason = window.prompt('\u8bf7\u8f93\u5165\u64a4\u9500\u539f\u56e0')?.trim();
    if (reason === undefined) return;
    const response = await fetch(`/api/admin/ingestion/credentials/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    const result = await response.json();
    setMessage(
      response.ok
        ? '\u51ed\u8bc1\u5df2\u64a4\u9500'
        : result.error?.message || '\u64a4\u9500\u5931\u8d25',
    );
    if (response.ok) router.refresh();
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret.value);
      setMessage('\u5bc6\u94a5\u5df2\u590d\u5236');
    } catch {
      setMessage('\u65e0\u6cd5\u81ea\u52a8\u590d\u5236\uff0c\u8bf7\u624b\u52a8\u590d\u5236');
    }
  }

  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="border-b border-border-gold/50 px-4 py-3">
        <h3 className="text-sm font-medium text-text-primary">{'\u673a\u5668\u51ed\u8bc1'}</h3>
        <p className="mt-1 text-xs text-text-muted">
          {
            '\u672c\u5730 Worker \u4f7f\u7528\u53ef\u64a4\u9500\u7684\u72ec\u7acb\u51ed\u8bc1\u63d0\u4ea4\u8349\u7a3f\uff0c\u4e0d\u5171\u7528\u7ba1\u7406\u5458\u4f1a\u8bdd\u3002'
          }
        </p>
      </div>

      <form onSubmit={create} className="border-b border-border-gold/30 p-4">
        <div className="grid gap-3 lg:grid-cols-[minmax(220px,1fr)_140px_190px_auto] lg:items-end">
          <label className="grid gap-1 text-xs text-text-muted">
            {'\u51ed\u8bc1\u540d\u79f0'}
            <input
              required
              name="name"
              maxLength={120}
              placeholder="Windows News Radar"
              className={inputClass}
            />
          </label>
          <label className="grid gap-1 text-xs text-text-muted">
            {'\u6bcf\u5206\u949f\u8bf7\u6c42\u6570'}
            <input
              required
              type="number"
              name="rateLimitPerMinute"
              min={1}
              max={600}
              defaultValue={30}
              className={inputClass}
            />
          </label>
          <label className="grid gap-1 text-xs text-text-muted">
            {'\u5230\u671f\u65f6\u95f4\uff08\u53ef\u9009\uff09'}
            <input type="datetime-local" name="expiresAt" className={inputClass} />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="h-9 rounded-md bg-accent px-4 text-sm font-medium text-bg-darker disabled:opacity-40"
          >
            {busy ? '\u521b\u5efa\u4e2d' : '\u521b\u5efa\u51ed\u8bc1'}
          </button>
        </div>
        <fieldset className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
          <legend className="mb-2 text-xs text-text-muted">Scopes</legend>
          {scopes.map((scope) => (
            <label key={scope} className="flex items-center gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                name={scope}
                defaultChecked={scope === 'ingest'}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              {scope}
            </label>
          ))}
        </fieldset>
        {message && (
          <p className="mt-3 text-xs text-accent" role="status">
            {message}
          </p>
        )}
      </form>

      {secret && (
        <div className="border-b border-amber-500/30 bg-amber-500/5 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-amber-200">
                {'\u8bf7\u7acb\u5373\u4fdd\u5b58\u4e00\u6b21\u6027\u5bc6\u94a5'}
              </p>
              <p className="mt-1 text-xs text-text-muted">
                {
                  '\u5173\u95ed\u6216\u5237\u65b0\u9875\u9762\u540e\u65e0\u6cd5\u518d\u6b21\u67e5\u770b\u660e\u6587\u3002'
                }
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSecret(null)}
              className="text-xs text-text-muted hover:text-text-primary"
            >
              {'\u5df2\u4fdd\u5b58\uff0c\u9690\u85cf'}
            </button>
          </div>
          <dl className="mt-3 grid gap-2 text-xs">
            <div className="grid gap-1 md:grid-cols-[80px_1fr]">
              <dt className="text-text-muted">Key ID</dt>
              <dd className="break-all font-mono text-text-secondary">{secret.keyId}</dd>
            </div>
            <div className="grid gap-1 md:grid-cols-[80px_1fr_auto] md:items-center">
              <dt className="text-text-muted">Secret</dt>
              <dd className="break-all rounded bg-bg-darker px-2 py-2 font-mono text-text-primary">
                {secret.value}
              </dd>
              <button
                type="button"
                onClick={copySecret}
                className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
              >
                {'\u590d\u5236'}
              </button>
            </div>
          </dl>
        </div>
      )}

      {credentials.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-text-muted">
          {'\u5c1a\u672a\u521b\u5efa\u673a\u5668\u51ed\u8bc1'}
        </p>
      ) : (
        <div className="divide-y divide-border-gold/30">
          {credentials.map((credential) => (
            <div
              key={credential.id}
              className="grid gap-3 px-4 py-4 text-xs xl:grid-cols-[minmax(210px,1fr)_150px_minmax(260px,1.2fr)_130px_auto] xl:items-center"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-text-primary">{credential.name}</p>
                <p className="mt-1 truncate font-mono text-text-muted">{credential.keyId}</p>
                <p className="mt-1 truncate font-mono text-text-muted">
                  {credential.secretFingerprint}
                </p>
              </div>
              <div className="text-text-muted">
                <p>{credential.scopes.join(', ')}</p>
                <p className="mt-1">{credential.rateLimitPerMinute}/min</p>
              </div>
              <div className="text-text-muted">
                <p>
                  {'\u521b\u5efa'} {formatHongKongDate(credential.createdAt)}
                </p>
                <p className="mt-1">
                  {'\u6700\u540e\u4f7f\u7528'} {formatHongKongDate(credential.lastUsedAt)}
                </p>
              </div>
              <HeartbeatSummary credential={credential} />
              <div>
                <p className={credential.status === 'ACTIVE' ? 'text-emerald-300' : 'text-red-200'}>
                  {credential.status}
                </p>
                <p className="mt-1 text-text-muted">
                  {'\u5230\u671f'} {formatHongKongDate(credential.expiresAt)}
                </p>
              </div>
              <div className="flex justify-end">
                {credential.status === 'ACTIVE' ? (
                  <button
                    type="button"
                    onClick={() => revoke(credential.id)}
                    className="rounded-md border border-red-500/40 px-3 py-2 text-red-200 hover:border-red-400"
                  >
                    {'\u64a4\u9500'}
                  </button>
                ) : (
                  <span className="text-text-muted">
                    {formatHongKongDate(credential.revokedAt)}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function HeartbeatSummary({ credential }: { credential: CredentialRow }) {
  const heartbeat = credential.heartbeat;
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!heartbeat) return;
    const update = () =>
      setStale(Date.now() - new Date(heartbeat.receivedAt).getTime() > 5 * 60 * 1000);
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [heartbeat]);
  if (!heartbeat) {
    return <p className="text-text-muted">{`\u5c1a\u672a\u6536\u5230 Worker \u5fc3\u8df3`}</p>;
  }
  const gpu = heartbeat.metrics.gpu;
  const queues = heartbeat.metrics.queues;
  const queueTotal =
    (queues?.pending || 0) +
    (queues?.aiPending || 0) +
    (queues?.outboxPending || 0) +
    (queues?.assetPending || 0);
  const healthy = heartbeat.status === 'HEALTHY' && heartbeat.ollamaHealthy && !stale;
  return (
    <div className="min-w-0 text-text-muted">
      <p className={healthy ? 'text-emerald-300' : 'text-amber-200'}>
        {stale ? '\u5fc3\u8df3\u8fc7\u671f' : `${heartbeat.workerId} | ${heartbeat.status}`}
      </p>
      <p className="mt-1 truncate">
        Ollama {heartbeat.ollamaHealthy ? '\u6b63\u5e38' : '\u5f02\u5e38'}
        {heartbeat.ollamaModel ? ` | ${heartbeat.ollamaModel}` : ''}
      </p>
      <p className="mt-1 truncate">
        {gpu?.name || 'GPU N/A'}
        {gpu?.memoryUsedMb != null && gpu?.memoryTotalMb != null
          ? ` | ${gpu.memoryUsedMb}/${gpu.memoryTotalMb} MB`
          : ''}
        {gpu?.utilizationPercent != null ? ` | ${gpu.utilizationPercent}%` : ''}
      </p>
      <p className="mt-1">
        {'\u961f\u5217'} {queueTotal} | {'\u5931\u8d25'} {queues?.failed || 0} |{' '}
        {formatHongKongDate(heartbeat.receivedAt)}
      </p>
      {heartbeat.metrics.lastError && (
        <p className="mt-1 truncate text-red-200">{heartbeat.metrics.lastError}</p>
      )}
    </div>
  );
}
