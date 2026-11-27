'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
  IngestionVerificationStatus,
} from '@/generated/prisma/client';
import {
  draftStatusLabel,
  formatHongKongDate,
  jsonText,
  priorityLabel,
  targetTypeLabel,
} from './ingestion-display';
import { AssetReviewList } from './AssetReviewList';
import {
  DraftRelationSelector,
  normalizeDraftRelations,
  type DraftRelationValue,
} from './DraftRelationSelector';
import {
  InterviewMetadataEditor,
  normalizeInterviewMetadata,
  type DraftInterviewMetadata,
} from './InterviewMetadataEditor';
import { formatHongKongDateTimeLocal } from '@/lib/ingestion/hong-kong-time';

export interface DraftEditorAsset {
  id: string;
  type: string;
  originalUrl: string;
  localObjectKey: string | null;
  mimeType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  sourceName: string | null;
  author: string | null;
  copyrightNotice: string | null;
  authorization: string;
  authorizationNote: string | null;
  aiCategory: string | null;
  aiIsRelevant: boolean | null;
  aiConfidence: number | null;
  aiNotes: string | null;
  aiModel: string | null;
  aiProcessedAt: string | null;
  status: string;
  isCover: boolean;
  sortOrder: number;
  caption: string | null;
  rejectionReason: string | null;
  promotedMediaId: string | null;
  promotionError: string | null;
  promotionObjectKey: string | null;
  promotionAttemptCount: number;
  promotionLeaseExpiresAt: string | null;
  acquisitionStatus: string;
  acquisitionError: string | null;
  acquisitionAttemptCount: number;
  acquisitionLeaseExpiresAt: string | null;
}

export interface DraftEditorData {
  id: string;
  version: number;
  status: IngestionDraftStatus;
  priority: IngestionPriority;
  targetType: IngestionTargetType | null;
  includeInTimeline: boolean;
  originalTitle: string;
  originalContent: string | null;
  originalSourceName: string;
  originalUrl: string | null;
  originalPlatform: string;
  originalLanguage: string | null;
  originalPublishedAt: string | null;
  collectedAt: string;
  rawPayload: unknown;
  aiTitle: string | null;
  aiSummary: string | null;
  aiContent: string | null;
  aiTargetType: IngestionTargetType | null;
  aiCategory: string | null;
  aiTags: string[];
  aiRelatedContent: unknown;
  aiPriority: IngestionPriority | null;
  aiIsExclusive: boolean | null;
  aiUncertainties: unknown;
  aiModel: string | null;
  editorTitle: string | null;
  editorSummary: string | null;
  editorContent: string | null;
  editorSourceName: string | null;
  editorOriginalUrl: string | null;
  editorPublishedAt: string | null;
  editorCategory: string | null;
  editorTags: string[];
  editorRelatedContent: unknown;
  editorMetadata: unknown;
  manualOverrides: string[];
  verificationStatus: IngestionVerificationStatus;
  duplicateOf: { id: string; originalTitle: string; status: string } | null;
  duplicateScore: number | null;
  duplicateReason: string | null;
  assets: DraftEditorAsset[];
  publication: {
    status: string;
    targetType: IngestionTargetType;
    newsArticle: { slug: string } | null;
    socialPost: { id: string } | null;
    interview: { slug: string } | null;
  } | null;
  audits: Array<{
    id: string;
    action: string;
    actorType: string;
    fromStatus: string | null;
    toStatus: string | null;
    createdAt: string;
    metadata: unknown;
  }>;
}

function initialFormValues(draft: DraftEditorData) {
  return {
    editorTitle: draft.editorTitle ?? draft.aiTitle ?? draft.originalTitle,
    editorSummary: draft.editorSummary ?? draft.aiSummary ?? '',
    editorContent: draft.editorContent ?? draft.aiContent ?? draft.originalContent ?? '',
    editorSourceName: draft.editorSourceName ?? draft.originalSourceName,
    editorOriginalUrl: draft.editorOriginalUrl ?? draft.originalUrl ?? '',
    editorPublishedAt: formatHongKongDateTimeLocal(
      draft.editorPublishedAt ?? draft.originalPublishedAt,
    ),
    editorCategory: draft.editorCategory ?? draft.aiCategory ?? '',
    editorTags: (draft.editorTags.length ? draft.editorTags : draft.aiTags).join(', '),
    targetType: draft.targetType ?? draft.aiTargetType ?? '',
    priority: draft.priority,
    verificationStatus: draft.verificationStatus,
    includeInTimeline: draft.includeInTimeline,
  };
}

async function readApiError(response: Response) {
  const payload = await response.json().catch(() => null);
  return payload?.error?.message || payload?.error || '\u8bf7\u6c42\u5931\u8d25';
}

export function DraftEditor({ draft }: { draft: DraftEditorData }) {
  const router = useRouter();
  const [version, setVersion] = useState(draft.version);
  const [status, setStatus] = useState(draft.status);
  const [assets, setAssets] = useState(draft.assets);
  const [targetType, setTargetType] = useState<IngestionTargetType | ''>(
    draft.targetType ?? draft.aiTargetType ?? '',
  );
  const [relatedContent, setRelatedContent] = useState<DraftRelationValue[]>(() =>
    normalizeDraftRelations(draft.editorRelatedContent),
  );
  const [editorMetadata, setEditorMetadata] = useState<DraftInterviewMetadata>(() =>
    normalizeInterviewMetadata(draft.editorMetadata ?? draft.rawPayload),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const initial = initialFormValues(draft);
    const payload: Record<string, unknown> = { version };
    const textFields = [
      'editorTitle',
      'editorSummary',
      'editorContent',
      'editorSourceName',
      'editorOriginalUrl',
      'editorPublishedAt',
      'editorCategory',
    ] as const;
    for (const field of textFields) {
      const value = String(form.get(field) ?? '');
      if (value !== initial[field]) payload[field] = value;
    }
    const rawTags = String(form.get('editorTags') ?? '');
    if (rawTags !== initial.editorTags) {
      payload.editorTags = rawTags
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (
      JSON.stringify(relatedContent) !==
      JSON.stringify(normalizeDraftRelations(draft.editorRelatedContent))
    ) {
      payload.editorRelatedContent = relatedContent;
    }
    if (targetType !== initial.targetType) payload.targetType = targetType || null;
    const priority = String(form.get('priority') ?? '');
    if (priority !== initial.priority) payload.priority = priority;
    const verificationStatus = String(form.get('verificationStatus') ?? '');
    if (verificationStatus !== initial.verificationStatus) {
      payload.verificationStatus = verificationStatus;
    }
    if (
      targetType === 'INTERVIEW' &&
      JSON.stringify(editorMetadata) !==
        JSON.stringify(normalizeInterviewMetadata(draft.editorMetadata ?? draft.rawPayload))
    ) {
      payload.editorMetadata = editorMetadata;
    }
    const includeInTimeline = form.get('includeInTimeline') === 'on';
    if (includeInTimeline !== initial.includeInTimeline) {
      payload.includeInTimeline = includeInTimeline;
    }
    if (Object.keys(payload).length === 1) {
      setMessage('\u6ca1\u6709\u9700\u8981\u4fdd\u5b58\u7684\u6539\u52a8');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/ingestion/drafts/${draft.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(await readApiError(response));
      const result = await response.json();
      setVersion(result.data.version);
      setMessage('\u5df2\u4fdd\u5b58');
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u4fdd\u5b58\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }

  async function transition(
    action: 'start_review' | 'defer' | 'reject' | 'request_revision' | 'approve',
  ) {
    const needsReason = action === 'reject' || action === 'request_revision';
    const reason = needsReason
      ? window.prompt('\u8bf7\u8f93\u5165\u539f\u56e0')?.trim()
      : undefined;
    if (needsReason && !reason) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/ingestion/drafts/${draft.id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, action, reason }),
      });
      if (!response.ok) throw new Error(await readApiError(response));
      const result = await response.json();
      setVersion(result.data.version);
      setStatus(result.data.status);
      setMessage('\u72b6\u6001\u5df2\u66f4\u65b0');
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u64cd\u4f5c\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (
      !window.confirm(
        '\u786e\u8ba4\u6279\u51c6\u5e76\u53d1\u5e03\u5230\u6b63\u5f0f\u7ad9\u70b9\uff1f',
      )
    )
      return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/ingestion/drafts/${draft.id}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      if (!response.ok) throw new Error(await readApiError(response));
      setMessage('\u53d1\u5e03\u6210\u529f');
      setStatus('PUBLISHED');
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u53d1\u5e03\u5931\u8d25');
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  function assetUpdated(asset: DraftEditorAsset, nextVersion: number) {
    setAssets((current) =>
      current.map((item) =>
        item.id === asset.id ? asset : { ...item, isCover: asset.isCover ? false : item.isCover },
      ),
    );
    setVersion(nextVersion);
    setMessage('\u7d20\u6750\u5ba1\u6838\u5df2\u4fdd\u5b58');
    router.refresh();
  }
  return (
    <div className="space-y-5">
      <ReviewActions
        draftId={draft.id}
        status={status}
        version={version}
        publication={draft.publication}
        busy={busy}
        message={message}
        onTransition={transition}
        onPublish={publish}
      />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <form onSubmit={save} className="space-y-5">
          <DraftForm
            draft={draft}
            disabled={busy || ['PUBLISHING', 'PUBLISHED', 'APPROVED'].includes(status)}
            targetType={targetType}
            relatedContent={relatedContent}
            editorMetadata={editorMetadata}
            onTargetTypeChange={setTargetType}
            onRelatedContentChange={setRelatedContent}
            onEditorMetadataChange={setEditorMetadata}
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || ['PUBLISHING', 'PUBLISHED', 'APPROVED'].includes(status)}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg-darker hover:bg-accent-hover disabled:opacity-40"
            >
              {'\u4fdd\u5b58\u8349\u7a3f'}
            </button>
          </div>
        </form>
        <DraftSourcePanel draft={draft} />
      </div>
      <AssetReviewList
        draftId={draft.id}
        draftVersion={version}
        assets={assets}
        disabled={
          busy || !['PENDING', 'IN_REVIEW', 'NEEDS_REVISION', 'PUBLISH_FAILED'].includes(status)
        }
        onUpdated={assetUpdated}
      />
      <AuditTrail audits={draft.audits} />
    </div>
  );
}

type TransitionAction = 'start_review' | 'defer' | 'reject' | 'request_revision' | 'approve';

function ReviewActions({
  draftId,
  status,
  version,
  publication,
  busy,
  message,
  onTransition,
  onPublish,
}: {
  draftId: string;
  status: IngestionDraftStatus;
  version: number;
  publication: DraftEditorData['publication'];
  busy: boolean;
  message: string;
  onTransition: (action: TransitionAction) => void;
  onPublish: () => void;
}) {
  const publishedHref = publicationHref(publication);
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-gold bg-bg-dark/45 px-4 py-3">
      <div>
        <p className="text-sm text-text-primary">
          {draftStatusLabel[status]} <span className="text-xs text-text-muted">v{version}</span>
        </p>
        {message && (
          <p className="mt-1 text-xs text-accent" role="status">
            {message}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {!publishedHref && (
          <Link
            href={`/admin/review/${draftId}/preview`}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            {'\u53d1\u5e03\u524d\u9884\u89c8'}
          </Link>
        )}
        {publishedHref && (
          <Link
            href={publishedHref}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-accent hover:border-accent"
          >
            {'\u67e5\u770b\u6b63\u5f0f\u9875\u9762'}
          </Link>
        )}
        {['PENDING', 'NEEDS_REVISION', 'REJECTED', 'APPROVED'].includes(status) && (
          <ActionButton
            disabled={busy}
            onClick={() => onTransition('start_review')}
            label="\u5f00\u59cb\u5ba1\u6838"
          />
        )}
        {status === 'IN_REVIEW' && (
          <ActionButton
            disabled={busy}
            onClick={() => onTransition('defer')}
            label="\u5ef6\u540e\u5904\u7406"
          />
        )}
        {status === 'IN_REVIEW' && (
          <ActionButton
            disabled={busy}
            onClick={() => onTransition('request_revision')}
            label="\u8981\u6c42\u4fee\u8ba2"
          />
        )}
        {status === 'IN_REVIEW' && (
          <ActionButton
            danger
            disabled={busy}
            onClick={() => onTransition('reject')}
            label="\u62d2\u7edd\u6536\u5f55"
          />
        )}
        {['IN_REVIEW', 'APPROVED', 'PUBLISHING', 'PUBLISH_FAILED'].includes(status) && (
          <ActionButton
            primary
            disabled={busy}
            onClick={onPublish}
            label={
              status === 'PUBLISH_FAILED' || status === 'PUBLISHING'
                ? '\u91cd\u8bd5\u53d1\u5e03'
                : '\u6279\u51c6\u5e76\u53d1\u5e03'
            }
          />
        )}
      </div>
    </section>
  );
}

function publicationHref(publication: DraftEditorData['publication']) {
  if (publication?.newsArticle) return `/updates/news/${publication.newsArticle.slug}`;
  if (publication?.socialPost) return `/updates/social/${publication.socialPost.id}`;
  if (publication?.interview) return `/interviews/${publication.interview.slug}`;
  return null;
}

function ActionButton({
  label,
  disabled,
  onClick,
  primary,
  danger,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
}) {
  const tone = primary
    ? 'border-accent bg-accent text-bg-darker'
    : danger
      ? 'border-red-400/50 text-red-200'
      : 'border-border-gold text-text-secondary';
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md border px-3 py-2 text-xs hover:border-accent disabled:opacity-40 ${tone}`}
    >
      {label}
    </button>
  );
}

const inputClass =
  'mt-1 w-full rounded-md border border-border-gold bg-bg-darker px-3 py-2 text-sm text-text-primary outline-none focus:border-accent disabled:opacity-60';

const verificationStatusLabel: Record<IngestionVerificationStatus, string> = {
  UNVERIFIED: '未核实',
  PARTIALLY_VERIFIED: '部分核实',
  VERIFIED: '已核实',
  CONFLICTING: '信息冲突',
};

function DraftForm({
  draft,
  disabled,
  targetType,
  relatedContent,
  editorMetadata,
  onTargetTypeChange,
  onRelatedContentChange,
  onEditorMetadataChange,
}: {
  draft: DraftEditorData;
  disabled: boolean;
  targetType: IngestionTargetType | '';
  relatedContent: DraftRelationValue[];
  editorMetadata: DraftInterviewMetadata;
  onTargetTypeChange: (value: IngestionTargetType | '') => void;
  onRelatedContentChange: (value: DraftRelationValue[]) => void;
  onEditorMetadataChange: (value: DraftInterviewMetadata) => void;
}) {
  const initial = initialFormValues(draft);
  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45 p-4">
      <h3 className="mb-4 text-sm font-medium text-text-primary">
        {'\u4eba\u5de5\u7f16\u8f91\u7248\u672c'}
      </h3>
      <div className="space-y-4">
        <label className="block text-xs text-text-muted">
          {'\u6807\u9898'}
          <input
            name="editorTitle"
            disabled={disabled}
            defaultValue={initial.editorTitle}
            maxLength={500}
            className={inputClass}
          />
        </label>
        <label className="block text-xs text-text-muted">
          {'\u6458\u8981'}
          <textarea
            name="editorSummary"
            disabled={disabled}
            defaultValue={initial.editorSummary}
            rows={5}
            maxLength={5000}
            className={inputClass}
          />
        </label>
        <label className="block text-xs text-text-muted">
          {'\u6b63\u6587'}
          <textarea
            name="editorContent"
            disabled={disabled}
            defaultValue={initial.editorContent}
            rows={16}
            maxLength={100000}
            className={inputClass}
          />
        </label>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block text-xs text-text-muted">
            {'\u6765\u6e90\u540d\u79f0'}
            <input
              name="editorSourceName"
              disabled={disabled}
              defaultValue={initial.editorSourceName}
              maxLength={200}
              className={inputClass}
            />
          </label>
          <label className="block text-xs text-text-muted">
            {'\u539f\u59cb\u94fe\u63a5'}
            <input
              name="editorOriginalUrl"
              disabled={disabled}
              defaultValue={initial.editorOriginalUrl}
              maxLength={2048}
              className={inputClass}
            />
          </label>
          <label className="block text-xs text-text-muted">
            {'\u53d1\u5e03\u65f6\u95f4'}
            <input
              type="datetime-local"
              name="editorPublishedAt"
              disabled={disabled}
              defaultValue={initial.editorPublishedAt}
              className={inputClass}
            />
          </label>
          <label className="block text-xs text-text-muted">
            {'\u76ee\u6807\u6a21\u578b'}
            <select
              name="targetType"
              disabled={disabled}
              value={targetType}
              onChange={(event) =>
                onTargetTypeChange(event.target.value as IngestionTargetType | '')
              }
              className={inputClass}
            >
              <option value="">{'\u8bf7\u9009\u62e9'}</option>
              <option value="NEWS_ARTICLE">{targetTypeLabel.NEWS_ARTICLE}</option>
              <option value="SOCIAL_POST">{targetTypeLabel.SOCIAL_POST}</option>
              <option value="INTERVIEW">{targetTypeLabel.INTERVIEW}</option>
            </select>
          </label>
          <label className="block text-xs text-text-muted">
            {'\u4f18\u5148\u7ea7'}
            <select
              name="priority"
              disabled={disabled}
              defaultValue={initial.priority}
              className={inputClass}
            >
              {(['S', 'A', 'B', 'C'] as IngestionPriority[]).map((value) => (
                <option key={value} value={value}>
                  {priorityLabel[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-text-muted">
            {'\u4eba\u5de5\u6838\u5b9e\u72b6\u6001'}
            <select
              name="verificationStatus"
              disabled={disabled}
              defaultValue={initial.verificationStatus}
              className={inputClass}
            >
              <option value="UNVERIFIED">未核实</option>
              <option value="PARTIALLY_VERIFIED">部分核实</option>
              <option value="VERIFIED">已核实</option>
              <option value="CONFLICTING">信息冲突</option>
            </select>
          </label>
          <label className="block text-xs text-text-muted">
            {'\u680f\u76ee'}
            <input
              name="editorCategory"
              disabled={disabled}
              defaultValue={initial.editorCategory}
              maxLength={100}
              className={inputClass}
            />
          </label>
        </div>
        <label className="block text-xs text-text-muted">
          {'\u6807\u7b7e\uff08\u9017\u53f7\u6216\u6362\u884c\u5206\u9694\uff09'}
          <textarea
            name="editorTags"
            disabled={disabled}
            defaultValue={initial.editorTags}
            rows={2}
            className={inputClass}
          />
        </label>
        {targetType === 'INTERVIEW' && (
          <InterviewMetadataEditor
            value={editorMetadata}
            disabled={disabled}
            source={draft.editorMetadata == null ? 'suggested' : 'manual'}
            onChange={onEditorMetadataChange}
          />
        )}
        <DraftRelationSelector
          aiSuggestions={draft.aiRelatedContent}
          value={relatedContent}
          disabled={disabled}
          onChange={onRelatedContentChange}
        />
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          <input
            type="checkbox"
            name="includeInTimeline"
            disabled={disabled}
            defaultChecked={initial.includeInTimeline}
            className="h-4 w-4 accent-[var(--color-accent)]"
          />
          {'\u53d1\u5e03\u540e\u8fdb\u5165\u9996\u9875\u65f6\u95f4\u7ebf'}
        </label>
      </div>
    </section>
  );
}

function DraftSourcePanel({ draft }: { draft: DraftEditorData }) {
  return (
    <aside className="space-y-4">
      <section className="rounded-md border border-border-gold bg-bg-dark/45 p-4">
        <h3 className="text-sm font-medium text-text-primary">{'\u539f\u59cb\u6765\u6e90'}</h3>
        <dl className="mt-3 space-y-2 text-xs">
          <Info label="\u539f\u59cb\u6807\u9898" value={draft.originalTitle} />
          <Info
            label="\u6765\u6e90"
            value={`${draft.originalSourceName} | ${draft.originalPlatform}`}
          />
          <Info
            label="\u539f\u59cb\u53d1\u5e03"
            value={formatHongKongDate(draft.originalPublishedAt)}
          />
          <Info label="\u91c7\u96c6\u65f6\u95f4" value={formatHongKongDate(draft.collectedAt)} />
          <Info label="\u8bed\u8a00" value={draft.originalLanguage || '\u672a\u8bc6\u522b'} />
          <Info label="人工核实" value={verificationStatusLabel[draft.verificationStatus]} />
        </dl>
        {draft.originalUrl && (
          <a
            href={draft.originalUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="mt-3 inline-flex text-xs text-accent hover:text-accent-hover"
          >
            {'\u6253\u5f00\u539f\u6587'}
          </a>
        )}
      </section>
      <section className="rounded-md border border-border-gold bg-bg-dark/45 p-4">
        <h3 className="text-sm font-medium text-text-primary">{'AI \u5efa\u8bae'}</h3>
        <p className="mt-3 text-sm font-medium text-text-secondary">
          {draft.aiTitle || '\u672a\u751f\u6210\u6807\u9898'}
        </p>
        <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-text-muted">
          {draft.aiSummary || '\u672a\u751f\u6210\u6458\u8981'}
        </p>
        <dl className="mt-3 space-y-2 text-xs">
          <Info label="\u6a21\u578b" value={draft.aiModel || '\u672a\u8bb0\u5f55'} />
          <Info
            label="\u5efa\u8bae\u7c7b\u578b"
            value={draft.aiTargetType ? targetTypeLabel[draft.aiTargetType] : '\u672a\u5206\u7c7b'}
          />
          <Info
            label="\u72ec\u5bb6\u5224\u65ad"
            value={
              draft.aiIsExclusive === null
                ? '\u672a\u5224\u65ad'
                : draft.aiIsExclusive
                  ? '\u662f'
                  : '\u5426'
            }
          />
        </dl>
        {draft.aiUncertainties != null && (
          <pre className="mt-3 overflow-auto rounded bg-black/20 p-2 text-xs text-amber-100">
            {jsonText(draft.aiUncertainties)}
          </pre>
        )}
      </section>
      {draft.duplicateOf && (
        <section className="rounded-md border border-amber-400/40 bg-amber-400/5 p-4 text-xs text-amber-100">
          <p>{'\u91cd\u590d\u5019\u9009\uff1a'}</p>
          <Link
            href={`/admin/review/${draft.duplicateOf.id}`}
            className="mt-2 block font-medium text-amber-50 underline decoration-amber-300/50 underline-offset-2"
          >
            {draft.duplicateOf.originalTitle} (
            {draft.duplicateScore !== null
              ? `${Math.round(draft.duplicateScore * 100)}%`
              : '\u672a\u8bc4\u5206'}
            )
          </Link>
          {draft.duplicateReason && (
            <p className="mt-2 whitespace-pre-wrap text-amber-100/80">{draft.duplicateReason}</p>
          )}
        </section>
      )}
    </aside>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
      <dt className="text-text-muted">{label}</dt>
      <dd className="break-words text-text-secondary">{value}</dd>
    </div>
  );
}

function AuditTrail({ audits }: { audits: DraftEditorData['audits'] }) {
  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="border-b border-border-gold/50 px-4 py-3">
        <h3 className="text-sm font-medium text-text-primary">{'\u5ba1\u8ba1\u8bb0\u5f55'}</h3>
      </div>
      {audits.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-text-muted">
          {'\u6682\u65e0\u8bb0\u5f55'}
        </p>
      ) : (
        <div className="divide-y divide-border-gold/30">
          {audits.map((audit) => (
            <div
              key={audit.id}
              className="grid gap-1 px-4 py-3 text-xs sm:grid-cols-[160px_160px_minmax(0,1fr)]"
            >
              <span className="text-text-muted">{formatHongKongDate(audit.createdAt)}</span>
              <span className="text-text-secondary">
                {audit.action} | {audit.actorType}
              </span>
              <span className="text-text-muted">
                {audit.fromStatus || '-'} {'->'} {audit.toStatus || '-'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
