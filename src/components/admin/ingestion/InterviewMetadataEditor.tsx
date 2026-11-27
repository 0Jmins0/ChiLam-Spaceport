'use client';

export type DraftInterviewMetadata = {
  mediaType: 'VIDEO' | 'AUDIO' | 'TEXT';
  host: string;
  location: string;
  duration: string;
  embedUrl: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const nested = record.interviewMetadata;
  return nested && typeof nested === 'object' && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : record;
}

function text(record: Record<string, unknown>, key: string, maxLength: number): string {
  return typeof record[key] === 'string' ? record[key].trim().slice(0, maxLength) : '';
}

export function normalizeInterviewMetadata(value: unknown): DraftInterviewMetadata {
  const record = asRecord(value);
  const requestedType = text(record, 'mediaType', 20) || text(record, 'interviewMediaType', 20);
  const mediaType = ['VIDEO', 'AUDIO', 'TEXT'].includes(requestedType.toUpperCase())
    ? (requestedType.toUpperCase() as DraftInterviewMetadata['mediaType'])
    : 'TEXT';
  return {
    mediaType,
    host: text(record, 'host', 200),
    location: text(record, 'location', 200),
    duration: text(record, 'duration', 100),
    embedUrl: text(record, 'embedUrl', 2_048),
  };
}

const inputClass =
  'mt-1 w-full rounded-md border border-border-gold bg-bg-darker px-3 py-2 text-sm text-text-primary outline-none focus:border-accent disabled:opacity-60';

export function InterviewMetadataEditor({
  value,
  disabled,
  source,
  onChange,
}: {
  value: DraftInterviewMetadata;
  disabled: boolean;
  source: 'manual' | 'suggested';
  onChange: (value: DraftInterviewMetadata) => void;
}) {
  function update(patch: Partial<DraftInterviewMetadata>) {
    onChange({ ...value, ...patch });
  }

  return (
    <section className="rounded-md border border-border-gold/50 bg-bg-darker/35 p-3">
      <div>
        <h4 className="text-xs font-medium text-text-primary">Interview 人工元数据</h4>
        <p className="mt-1 text-xs text-text-muted">
          {source === 'manual'
            ? '当前显示已保存的人工值；空字段发布时也不会被 AI 或原始值覆盖。'
            : '当前显示原始/AI 建议；修改并保存后将固定为人工值。'}
        </p>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <label className="text-xs text-text-muted">
          媒体类型
          <select
            value={value.mediaType}
            disabled={disabled}
            onChange={(event) =>
              update({ mediaType: event.target.value as DraftInterviewMetadata['mediaType'] })
            }
            className={inputClass}
          >
            <option value="VIDEO">VIDEO</option>
            <option value="AUDIO">AUDIO</option>
            <option value="TEXT">TEXT</option>
          </select>
        </label>
        <label className="text-xs text-text-muted">
          主持 / 采访者
          <input
            value={value.host}
            maxLength={200}
            disabled={disabled}
            onChange={(event) => update({ host: event.target.value })}
            className={inputClass}
          />
        </label>
        <label className="text-xs text-text-muted">
          地点
          <input
            value={value.location}
            maxLength={200}
            disabled={disabled}
            onChange={(event) => update({ location: event.target.value })}
            className={inputClass}
          />
        </label>
        <label className="text-xs text-text-muted">
          时长
          <input
            value={value.duration}
            maxLength={100}
            disabled={disabled}
            placeholder="例如 28:15"
            onChange={(event) => update({ duration: event.target.value })}
            className={inputClass}
          />
        </label>
      </div>
      <label className="mt-3 block text-xs text-text-muted">
        HTTPS 嵌入链接
        <input
          type="url"
          value={value.embedUrl}
          maxLength={2048}
          disabled={disabled}
          placeholder="https://..."
          onChange={(event) => update({ embedUrl: event.target.value })}
          className={inputClass}
        />
      </label>
    </section>
  );
}
