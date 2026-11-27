'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DraftEditorAsset } from './DraftEditor';

interface Props {
  draftId: string;
  draftVersion: number;
  assets: DraftEditorAsset[];
  disabled: boolean;
  onUpdated: (asset: DraftEditorAsset, version: number) => void;
}

const inputClass =
  'mt-1 w-full rounded-md border border-border-gold bg-bg-darker px-2 py-2 text-xs text-text-primary outline-none focus:border-accent disabled:opacity-60';

export function AssetReviewList(props: Props) {
  const router = useRouter();
  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="flex items-start justify-between gap-3 border-b border-border-gold/50 px-4 py-3">
        <div>
          <h3 className="text-sm font-medium text-text-primary">
            {'\u5019\u9009\u7d20\u6750'} ({props.assets.length})
          </h3>
          <p className="mt-1 text-xs text-text-muted">
            {
              '\u6388\u6743\u4e0d\u660e\u7684\u7d20\u6750\u4e0d\u5f97\u664b\u5347\u6216\u53d1\u5e03\u3002'
            }
          </p>
        </div>
        <button
          type="button"
          onClick={() => router.refresh()}
          className="shrink-0 rounded border border-border-gold px-2 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
        >
          {'\u5237\u65b0\u72b6\u6001'}
        </button>
      </div>
      {props.assets.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">
          {'\u6682\u65e0\u5019\u9009\u7d20\u6750'}
        </p>
      ) : (
        <div className="grid gap-3 p-4 lg:grid-cols-2">
          {props.assets.map((asset) => (
            <AssetCard key={`${asset.id}:${props.draftVersion}`} {...props} asset={asset} />
          ))}
        </div>
      )}
    </section>
  );
}

function AssetCard({
  draftId,
  draftVersion,
  asset,
  disabled,
  onUpdated,
}: Props & { asset: DraftEditorAsset }) {
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const acquisitionLocked = ['QUEUED', 'ACQUIRING'].includes(asset.acquisitionStatus);
  const locked = disabled || ['PROMOTING', 'PROMOTED'].includes(asset.status) || acquisitionLocked;
  const canAcquire =
    !disabled &&
    asset.status === 'APPROVED' &&
    asset.authorization === 'ALLOWED' &&
    asset.type === 'IMAGE' &&
    !asset.localObjectKey &&
    ['NOT_REQUESTED', 'FAILED'].includes(asset.acquisitionStatus);
  const canPromote =
    !disabled &&
    ['APPROVED', 'PROMOTION_FAILED'].includes(asset.status) &&
    asset.authorization === 'ALLOWED' &&
    Boolean(asset.localObjectKey && asset.mimeType && asset.fileSize);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/ingestion/drafts/${draftId}/assets/${asset.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftVersion,
          status: form.get('status'),
          authorization: form.get('authorization'),
          sourceName: form.get('sourceName'),
          author: form.get('author'),
          copyrightNotice: form.get('copyrightNotice'),
          authorizationNote: form.get('authorizationNote'),
          caption: form.get('caption'),
          isCover: form.get('isCover') === 'on',
          sortOrder: Number(form.get('sortOrder')),
          rejectionReason: form.get('rejectionReason'),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error?.message || result.error || '\u4fdd\u5b58\u5931\u8d25');
      onUpdated(result.data.asset, result.data.draftVersion);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u4fdd\u5b58\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }

  async function promote() {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(
        `/api/admin/ingestion/drafts/${draftId}/assets/${asset.id}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ draftVersion }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(
          result.error?.message || result.error || '\u664b\u5347\u8bf7\u6c42\u5931\u8d25',
        );
      }
      onUpdated(result.data.asset, result.data.draftVersion);
      setMessage('\u5df2\u6392\u961f\uff0c\u7b49\u5f85\u672c\u5730 Worker \u4e0a\u4f20');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u664b\u5347\u8bf7\u6c42\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }

  async function acquire() {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(
        `/api/admin/ingestion/drafts/${draftId}/assets/${asset.id}/acquire`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ draftVersion }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(
          result.error?.message ||
            result.error ||
            '\u4e0b\u8f7d\u5206\u6790\u8bf7\u6c42\u5931\u8d25',
        );
      }
      onUpdated(result.data.asset, result.data.draftVersion);
      setMessage(
        result.data.idempotent
          ? '\u7d20\u6750\u5df2\u5728\u961f\u5217\u4e2d\u6216\u5df2\u6709\u5b8c\u6574\u7f13\u5b58'
          : '\u5df2\u6392\u961f\uff0c\u7b49\u5f85\u672c\u5730 Worker \u4e0b\u8f7d\u5e76\u5206\u6790',
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : '\u4e0b\u8f7d\u5206\u6790\u8bf7\u6c42\u5931\u8d25',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="rounded-md border border-border-gold/60 bg-bg-darker/50 p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-text-primary">
            {asset.type} | {asset.status}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            {'\u4e0b\u8f7d\u5206\u6790'}: {asset.acquisitionStatus}
            {asset.acquisitionAttemptCount > 0
              ? ` | ${asset.acquisitionAttemptCount} \u6b21\u5c1d\u8bd5`
              : ''}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            {asset.width && asset.height
              ? `${asset.width}x${asset.height}`
              : '\u5c3a\u5bf8\u672a\u77e5'}
            {asset.fileSize ? ` | ${Math.round(asset.fileSize / 1024)} KB` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {asset.type === 'IMAGE' && (
            <button
              type="button"
              onClick={() => setPreview((value) => !value)}
              className="rounded border border-border-gold px-2 py-1 text-xs text-text-secondary"
            >
              {preview ? '\u9690\u85cf\u9884\u89c8' : '\u9884\u89c8'}
            </button>
          )}
          <a
            href={asset.originalUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded border border-border-gold px-2 py-1 text-xs text-accent"
          >
            {'\u539f\u59cb\u94fe\u63a5'}
          </a>
        </div>
      </div>
      {preview && asset.type === 'IMAGE' && (
        <div className="mt-3 overflow-hidden rounded border border-border-gold/40 bg-black/30">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={asset.originalUrl}
            alt={asset.caption || '\u5019\u9009\u7d20\u6750'}
            referrerPolicy="no-referrer"
            className="max-h-80 w-full object-contain"
          />
        </div>
      )}
      <p className="mt-3 break-all text-xs text-text-muted">
        {asset.sourceName || '\u6765\u6e90\u672a\u8bb0\u5f55'}
        {asset.author ? ` | ${asset.author}` : ''}
      </p>
      {asset.aiNotes && <p className="mt-2 text-xs text-text-muted">AI: {asset.aiNotes}</p>}
      {asset.aiModel && (
        <p className="mt-1 text-xs text-text-muted">
          {asset.aiModel}
          {asset.aiProcessedAt ? ` | ${new Date(asset.aiProcessedAt).toLocaleString()}` : ''}
        </p>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-text-muted">
          {'\u5ba1\u6838\u72b6\u6001'}
          <select
            name="status"
            disabled={locked || busy}
            defaultValue={
              ['PENDING', 'APPROVED', 'REJECTED'].includes(asset.status) ? asset.status : 'APPROVED'
            }
            className={inputClass}
          >
            <option value="PENDING">PENDING</option>
            <option value="APPROVED">APPROVED</option>
            <option value="REJECTED">REJECTED</option>
          </select>
        </label>
        <label className="text-xs text-text-muted">
          {'\u6388\u6743\u72b6\u6001'}
          <select
            name="authorization"
            disabled={locked || busy}
            defaultValue={asset.authorization}
            className={inputClass}
          >
            <option value="UNKNOWN">UNKNOWN</option>
            <option value="ALLOWED">ALLOWED</option>
            <option value="EMBED_ONLY">EMBED_ONLY</option>
            <option value="REFERENCE_ONLY">REFERENCE_ONLY</option>
            <option value="PROHIBITED">PROHIBITED</option>
          </select>
        </label>
        <label className="text-xs text-text-muted">
          {'\u987a\u5e8f'}
          <input
            type="number"
            name="sortOrder"
            disabled={locked || busy}
            min={0}
            max={10000}
            defaultValue={asset.sortOrder}
            className={inputClass}
          />
        </label>
        <label className="flex items-end gap-2 pb-2 text-xs text-text-secondary">
          <input
            type="checkbox"
            name="isCover"
            disabled={locked || busy}
            defaultChecked={asset.isCover}
            className="h-4 w-4 accent-[var(--color-accent)]"
          />
          {'\u8bbe\u4e3a\u5c01\u9762'}
        </label>
      </div>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u56fe\u7247\u8bf4\u660e'}
        <input
          name="caption"
          disabled={locked || busy}
          defaultValue={asset.caption || ''}
          className={inputClass}
        />
      </label>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u6765\u6e90\u540d\u79f0'}
        <input
          name="sourceName"
          disabled={locked || busy}
          maxLength={200}
          defaultValue={asset.sourceName || ''}
          className={inputClass}
        />
      </label>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u4f5c\u8005 / \u6444\u5f71\u5e08'}
        <input
          name="author"
          disabled={locked || busy}
          maxLength={200}
          defaultValue={asset.author || ''}
          className={inputClass}
        />
      </label>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u7248\u6743\u8bf4\u660e'}
        <input
          name="copyrightNotice"
          disabled={locked || busy}
          maxLength={2000}
          defaultValue={asset.copyrightNotice || ''}
          className={inputClass}
        />
      </label>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u6388\u6743\u8bf4\u660e'}
        <input
          name="authorizationNote"
          disabled={locked || busy}
          maxLength={2000}
          defaultValue={asset.authorizationNote || ''}
          className={inputClass}
        />
      </label>
      <label className="mt-3 block text-xs text-text-muted">
        {'\u62d2\u7edd\u539f\u56e0'}
        <input
          name="rejectionReason"
          disabled={locked || busy}
          defaultValue={asset.rejectionReason || ''}
          className={inputClass}
        />
      </label>
      {asset.promotionError && (
        <p className="mt-3 text-xs text-red-200">
          {'\u664b\u5347\u5931\u8d25'}: {asset.promotionError}
        </p>
      )}
      {asset.acquisitionError && (
        <p className="mt-3 text-xs text-red-200">
          {'\u4e0b\u8f7d\u6216\u5206\u6790\u5931\u8d25'}: {asset.acquisitionError}
        </p>
      )}
      {acquisitionLocked && (
        <p className="mt-3 text-xs text-amber-100">
          {
            '\u7d20\u6750\u6b63\u5728\u672c\u5730 Worker \u4e2d\u4e0b\u8f7d\u548c\u5206\u6790\uff0c\u5b8c\u6210\u524d\u4e0d\u80fd\u4fee\u6539\u5ba1\u6838\u4fe1\u606f\u3002'
          }
        </p>
      )}
      {asset.promotedMediaId && (
        <p className="mt-3 text-xs text-emerald-200">
          {'\u5df2\u521b\u5efa\u6b63\u5f0f Media'}: {asset.promotedMediaId}
        </p>
      )}
      {!asset.localObjectKey && asset.type !== 'EMBED' && (
        <p className="mt-3 text-xs text-amber-100">
          {
            '\u672c\u5730 Worker \u5c1a\u672a\u63d0\u4ea4\u7f13\u5b58\u952e\uff0c\u65e0\u6cd5\u664b\u5347\u3002'
          }
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <span className="min-h-4 text-xs text-red-200" role="status">
          {message}
        </span>
        <div className="flex gap-2">
          {asset.status === 'APPROVED' &&
            asset.authorization === 'ALLOWED' &&
            asset.type === 'IMAGE' &&
            !asset.localObjectKey && (
              <button
                type="button"
                disabled={!canAcquire || busy}
                onClick={acquire}
                className="rounded-md border border-accent px-3 py-2 text-xs text-accent hover:bg-accent hover:text-bg-darker disabled:opacity-40"
              >
                {asset.acquisitionStatus === 'FAILED'
                  ? '\u91cd\u8bd5\u4e0b\u8f7d\u5e76\u5206\u6790'
                  : '\u4e0b\u8f7d\u5e76\u5206\u6790'}
              </button>
            )}
          {['APPROVED', 'PROMOTION_FAILED'].includes(asset.status) && (
            <button
              type="button"
              disabled={!canPromote || busy}
              onClick={promote}
              className="rounded-md border border-accent px-3 py-2 text-xs text-accent hover:bg-accent hover:text-bg-darker disabled:opacity-40"
            >
              {asset.status === 'PROMOTION_FAILED'
                ? '\u91cd\u8bd5\u664b\u5347'
                : '\u664b\u5347\u5230\u6b63\u5f0f\u5a92\u4f53'}
            </button>
          )}
          <button
            type="submit"
            disabled={locked || busy}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {'\u4fdd\u5b58\u7d20\u6750\u5ba1\u6838'}
          </button>
        </div>
      </div>
    </form>
  );
}
