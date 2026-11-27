'use client';

import { useEffect, useState } from 'react';

export const DRAFT_RELATION_TARGETS = [
  'production',
  'performance',
  'endorsement',
  'livestream',
  'album',
  'magazine',
  'interview',
  'news_article',
  'social_post',
  'sighting',
] as const;

const TARGET_LABELS: Record<(typeof DRAFT_RELATION_TARGETS)[number], string> = {
  production: '影视作品',
  performance: '演出',
  endorsement: '品牌合作',
  livestream: '直播',
  album: '专辑',
  magazine: '杂志',
  interview: '访谈',
  news_article: '新闻',
  social_post: '社交动态',
  sighting: '路透',
};

const RELATION_TYPES = [
  ['related', '相关'],
  ['about', '关于'],
  ['promotion_of', '宣传'],
  ['stage_of', '演出阶段'],
  ['sighting_of', '路透属于'],
] as const;

const relationTargetSet = new Set<string>(DRAFT_RELATION_TARGETS);
const relationTypeSet = new Set<string>(RELATION_TYPES.map(([value]) => value));

export type DraftRelationValue = {
  targetType: (typeof DRAFT_RELATION_TARGETS)[number];
  targetId: string;
  relationType: (typeof RELATION_TYPES)[number][0];
  note: string | null;
  sortOrder: number;
  targetTitle: string | null;
  targetSubtitle: string | null;
};

type SearchResult = {
  type: string;
  typeLabel: string;
  id: string;
  title: string;
  subtitle: string | null;
  url: string;
};

export function normalizeDraftRelations(value: unknown): DraftRelationValue[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const relations: DraftRelationValue[] = [];

  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const targetType = String(record.targetType ?? record.type ?? '').trim();
    const targetId = String(record.targetId ?? record.id ?? '').trim();
    const requestedRelationType = String(record.relationType ?? 'related').trim();
    if (!relationTargetSet.has(targetType) || !targetId) continue;
    const relationType = relationTypeSet.has(requestedRelationType)
      ? (requestedRelationType as DraftRelationValue['relationType'])
      : 'related';
    const key = `${targetType}:${targetId}:${relationType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relations.push({
      targetType: targetType as DraftRelationValue['targetType'],
      targetId: targetId.slice(0, 200),
      relationType,
      note:
        typeof (record.note ?? record.reason) === 'string'
          ? String(record.note ?? record.reason).slice(0, 1_000)
          : null,
      sortOrder:
        typeof record.sortOrder === 'number' && Number.isInteger(record.sortOrder)
          ? Math.max(0, Math.min(record.sortOrder, 10_000))
          : relations.length,
      targetTitle:
        typeof (record.targetTitle ?? record.title) === 'string'
          ? String(record.targetTitle ?? record.title).slice(0, 500)
          : null,
      targetSubtitle:
        typeof (record.targetSubtitle ?? record.subtitle) === 'string'
          ? String(record.targetSubtitle ?? record.subtitle).slice(0, 500)
          : null,
    });
  }
  return relations.slice(0, 50);
}

export function DraftRelationSelector({
  aiSuggestions,
  value,
  disabled,
  onChange,
}: {
  aiSuggestions: unknown;
  value: DraftRelationValue[];
  disabled: boolean;
  onChange: (value: DraftRelationValue[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [targetFilter, setTargetFilter] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const aiRelations = normalizeDraftRelations(aiSuggestions);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({
          q: trimmed,
          types: targetFilter || DRAFT_RELATION_TARGETS.join(','),
        });
        const response = await fetch(`/api/admin/content-search?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error || '搜索失败');
        setResults(
          (Array.isArray(payload?.data) ? payload.data : []).filter((item: SearchResult) =>
            relationTargetSet.has(item.type),
          ),
        );
      } catch (searchError) {
        if (searchError instanceof DOMException && searchError.name === 'AbortError') return;
        setError(searchError instanceof Error ? searchError.message : '搜索失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, targetFilter]);

  function addRelation(relation: DraftRelationValue) {
    const duplicate = value.some(
      (item) =>
        item.targetType === relation.targetType &&
        item.targetId === relation.targetId &&
        item.relationType === relation.relationType,
    );
    if (duplicate || value.length >= 50) return;
    onChange([...value, { ...relation, sortOrder: value.length }]);
  }

  function addSearchResult(result: SearchResult) {
    if (!relationTargetSet.has(result.type)) return;
    addRelation({
      targetType: result.type as DraftRelationValue['targetType'],
      targetId: result.id,
      relationType: 'related',
      note: null,
      sortOrder: value.length,
      targetTitle: result.title,
      targetSubtitle: result.subtitle,
    });
  }

  function updateRelation(index: number, patch: Partial<DraftRelationValue>) {
    onChange(value.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)));
  }

  return (
    <section className="space-y-3 rounded-md border border-border-gold/50 bg-bg-darker/35 p-3">
      <div>
        <h4 className="text-xs font-medium text-text-primary">关联现有内容</h4>
        <p className="mt-1 text-xs text-text-muted">
          AI 建议仅供参考；只有加入人工关联并保存后才会进入发布流程。
        </p>
      </div>

      {aiRelations.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-accent">AI 建议</p>
          {aiRelations.map((relation) => (
            <div
              key={`ai:${relation.targetType}:${relation.targetId}:${relation.relationType}`}
              className="flex items-center justify-between gap-3 rounded border border-border-gold/30 px-3 py-2"
            >
              <span className="min-w-0">
                <RelationIdentity relation={relation} />
                {relation.note && (
                  <span className="mt-1 block text-xs text-text-muted">{relation.note}</span>
                )}
              </span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => addRelation(relation)}
                className="shrink-0 rounded border border-border-gold px-2 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
              >
                加入
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)]">
        <select
          value={targetFilter}
          disabled={disabled}
          onChange={(event) => setTargetFilter(event.target.value)}
          className="rounded-md border border-border-gold bg-bg-darker px-3 py-2 text-xs text-text-primary outline-none focus:border-accent disabled:opacity-60"
        >
          <option value="">全部目标类型</option>
          {DRAFT_RELATION_TARGETS.map((targetType) => (
            <option key={targetType} value={targetType}>
              {TARGET_LABELS[targetType]}
            </option>
          ))}
        </select>
        <input
          value={query}
          disabled={disabled}
          onChange={(event) => {
            const nextQuery = event.target.value;
            setQuery(nextQuery);
            if (!nextQuery.trim()) {
              setResults([]);
              setLoading(false);
              setError('');
            }
          }}
          placeholder="搜索现有作品、演出、品牌、访谈、新闻或动态"
          className="rounded-md border border-border-gold bg-bg-darker px-3 py-2 text-xs text-text-primary outline-none focus:border-accent disabled:opacity-60"
        />
      </div>

      {(loading || error || results.length > 0) && (
        <div className="max-h-64 overflow-y-auto rounded border border-border-gold/30 bg-bg-darker">
          {loading && <p className="px-3 py-2 text-xs text-text-muted">搜索中...</p>}
          {error && <p className="px-3 py-2 text-xs text-red-200">{error}</p>}
          {!loading &&
            results.map((result) => (
              <button
                key={`${result.type}:${result.id}`}
                type="button"
                disabled={disabled}
                onClick={() => addSearchResult(result)}
                className="flex w-full items-center justify-between gap-3 border-t border-border-gold/20 px-3 py-2 text-left first:border-t-0 hover:bg-accent/10 disabled:opacity-40"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs text-text-primary">{result.title}</span>
                  {result.subtitle && (
                    <span className="block truncate text-xs text-text-muted">
                      {result.subtitle}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-accent">{result.typeLabel}</span>
              </button>
            ))}
        </div>
      )}

      <div className="space-y-3">
        <p className="text-xs text-text-muted">人工关联 ({value.length})</p>
        {value.length === 0 && <p className="text-xs text-text-muted">尚未添加人工关联。</p>}
        {value.map((relation, index) => (
          <div
            key={`${relation.targetType}:${relation.targetId}:${index}`}
            className="space-y-2 rounded border border-border-gold/30 p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <RelationIdentity relation={relation} />
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(value.filter((_, itemIndex) => itemIndex !== index))}
                className="shrink-0 text-xs text-red-200 hover:text-red-100 disabled:opacity-40"
              >
                移除
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-[180px_120px_minmax(0,1fr)]">
              <label className="text-xs text-text-muted">
                关系类型
                <select
                  value={relation.relationType}
                  disabled={disabled}
                  onChange={(event) =>
                    updateRelation(index, {
                      relationType: event.target.value as DraftRelationValue['relationType'],
                    })
                  }
                  className="mt-1 w-full rounded border border-border-gold bg-bg-darker px-2 py-2 text-xs text-text-primary"
                >
                  {RELATION_TYPES.map(([relationType, label]) => (
                    <option key={relationType} value={relationType}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-text-muted">
                顺序
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={relation.sortOrder}
                  disabled={disabled}
                  onChange={(event) =>
                    updateRelation(index, {
                      sortOrder: Math.max(0, Math.min(10_000, Number(event.target.value) || 0)),
                    })
                  }
                  className="mt-1 w-full rounded border border-border-gold bg-bg-darker px-2 py-2 text-xs text-text-primary"
                />
              </label>
              <label className="text-xs text-text-muted">
                备注
                <input
                  value={relation.note ?? ''}
                  maxLength={1000}
                  disabled={disabled}
                  onChange={(event) => updateRelation(index, { note: event.target.value || null })}
                  className="mt-1 w-full rounded border border-border-gold bg-bg-darker px-2 py-2 text-xs text-text-primary"
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function RelationIdentity({ relation }: { relation: DraftRelationValue }) {
  return (
    <span className="min-w-0 text-xs">
      <span className="block truncate text-text-primary">
        {relation.targetTitle || relation.targetId}
      </span>
      <span className="block truncate text-text-muted">
        {TARGET_LABELS[relation.targetType]} · {relation.targetSubtitle || relation.targetId}
      </span>
    </span>
  );
}
