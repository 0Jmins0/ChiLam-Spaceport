import { IngestionDraftStatus, IngestionPriority } from '@/generated/prisma/client';

interface SourceOption {
  id: string;
  name: string;
  platform: string;
}

const selectClass =
  'h-9 rounded-md border border-border-gold bg-bg-darker px-2 text-sm text-text-secondary outline-none focus:border-accent';

export function ReviewFilters({
  values,
  sources,
}: {
  values: Record<string, string | undefined>;
  sources: SourceOption[];
}) {
  return (
    <form className="mb-4 grid gap-2 rounded-md border border-border-gold bg-bg-dark/45 p-3 md:grid-cols-2 xl:grid-cols-6">
      <select name="targetType" defaultValue={values.targetType || ''} className={selectClass}>
        <option value="">{'\u5168\u90e8\u7c7b\u578b'}</option>
        <option value="NEWS_ARTICLE">{'\u65b0\u95fb\u62a5\u9053'}</option>
        <option value="SOCIAL_POST">{'\u793e\u4ea4\u52a8\u6001'}</option>
        <option value="INTERVIEW">{'\u8bbf\u8c08'}</option>
      </select>
      <select name="priority" defaultValue={values.priority || ''} className={selectClass}>
        <option value="">{'\u5168\u90e8\u4f18\u5148\u7ea7'}</option>
        {Object.values(IngestionPriority).map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <input
        name="search"
        defaultValue={values.search}
        placeholder={'\u641c\u7d22\u6807\u9898\u6216\u6765\u6e90'}
        className="h-9 min-w-0 rounded-md border border-border-gold bg-bg-darker px-3 text-sm text-text-primary outline-none focus:border-accent"
      />
      <select name="status" defaultValue={values.status || ''} className={selectClass}>
        <option value="">{'\u5168\u90e8\u72b6\u6001'}</option>
        {Object.values(IngestionDraftStatus).map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <select name="sourceId" defaultValue={values.sourceId || ''} className={selectClass}>
        <option value="">{'\u5168\u90e8\u6765\u6e90'}</option>
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.name} | {source.platform}
          </option>
        ))}
      </select>
      <div className="flex gap-2">
        <select name="sort" defaultValue={values.sort} className={`${selectClass} min-w-0 flex-1`}>
          <option value="collected_desc">{'\u6700\u65b0\u91c7\u96c6'}</option>
          <option value="collected_asc">{'\u6700\u65e9\u91c7\u96c6'}</option>
          <option value="published_desc">{'\u539f\u59cb\u53d1\u5e03\u65f6\u95f4'}</option>
          <option value="priority">{'\u4f18\u5148\u7ea7'}</option>
        </select>
        <button
          type="submit"
          className="h-9 shrink-0 rounded-md bg-accent px-3 text-sm font-medium text-bg-darker hover:bg-accent-hover"
        >
          {'\u7b5b\u9009'}
        </button>
      </div>
    </form>
  );
}
