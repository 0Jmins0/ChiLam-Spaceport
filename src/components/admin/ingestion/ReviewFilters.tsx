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
  platforms,
}: {
  values: Record<string, string | undefined>;
  sources: SourceOption[];
  platforms: string[];
}) {
  return (
    <form className="mb-4 grid gap-2 rounded-md border border-border-gold bg-bg-dark/45 p-3 md:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-8">
      <select name="targetType" defaultValue={values.targetType || ''} className={selectClass}>
        <option value="">全部类型</option>
        <option value="NEWS_ARTICLE">新闻报道</option>
        <option value="SOCIAL_POST">社交动态</option>
        <option value="INTERVIEW">访谈</option>
      </select>
      <select name="priority" defaultValue={values.priority || ''} className={selectClass}>
        <option value="">全部优先级</option>
        {Object.values(IngestionPriority).map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <input
        name="search"
        defaultValue={values.search}
        placeholder="搜索标题或来源"
        className="h-9 min-w-0 rounded-md border border-border-gold bg-bg-darker px-3 text-sm text-text-primary outline-none focus:border-accent"
      />
      <select name="status" defaultValue={values.status || ''} className={selectClass}>
        <option value="">全部状态</option>
        {Object.values(IngestionDraftStatus).map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <select name="sourceId" defaultValue={values.sourceId || ''} className={selectClass}>
        <option value="">全部来源</option>
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.name} | {source.platform}
          </option>
        ))}
      </select>
      <select name="platform" defaultValue={values.platform || ''} className={selectClass}>
        <option value="">全部平台</option>
        {platforms.map((platform) => (
          <option key={platform} value={platform}>
            {platform}
          </option>
        ))}
      </select>
      <select name="view" defaultValue={values.view || 'list'} className={selectClass}>
        <option value="list">列表视图</option>
        <option value="cards">卡片视图</option>
      </select>
      <div className="flex gap-2">
        <select name="sort" defaultValue={values.sort} className={`${selectClass} min-w-0 flex-1`}>
          <option value="collected_desc">最新采集</option>
          <option value="collected_asc">最早采集</option>
          <option value="published_desc">原始发布时间</option>
          <option value="priority">优先级</option>
        </select>
        <button
          type="submit"
          className="h-9 shrink-0 rounded-md bg-accent px-3 text-sm font-medium text-bg-darker hover:bg-accent-hover"
        >
          筛选
        </button>
      </div>
    </form>
  );
}
