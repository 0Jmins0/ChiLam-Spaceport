import Link from 'next/link';
import type { DailyDigestItem, DailyDigestReport } from '@/lib/admin-notifications';

const targetLabels: Record<string, string> = {
  NEWS_ARTICLE: '新闻',
  SOCIAL_POST: '社交动态',
  INTERVIEW: '访谈',
  API: 'API',
  RSS: 'RSS',
  ATOM: 'Atom',
  WEBHOOK: 'Webhook',
  WEB_PAGE: '网页监测',
  SEARCH: '搜索补漏',
  MANUAL_IMPORT: '人工导入',
};

const statusLabels: Record<string, string> = {
  PENDING: '待审核',
  IN_REVIEW: '审核中',
  APPROVED: '已批准',
  PUBLISHING: '发布中',
  PUBLISHED: '已发布',
  REJECTED: '已拒绝',
  NEEDS_REVISION: '需修订',
  PUBLISH_FAILED: '发布失败',
  FAILED: '失败',
  ACCESS_RESTRICTED: '访问受限',
  PROMOTING: '素材转存中',
  PROMOTED: '素材已发布',
  PROMOTION_FAILED: '素材转存失败',
  ALLOWED: '允许使用',
  EMBED_ONLY: '仅嵌入',
  REFERENCE_ONLY: '仅引用',
  UNKNOWN: '授权未知',
  PROHIBITED: '禁止使用',
};

function formatDate(value: string | null) {
  if (!value) return '未提供';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function translateStatus(value: string) {
  return value
    .split(' · ')
    .map((part) => statusLabels[part] || part)
    .join(' · ');
}

function DigestItem({ item }: { item: DailyDigestItem }) {
  return (
    <article className="grid gap-3 py-4 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,1fr)_minmax(230px,0.36fr)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-muted">
          <span className="rounded border border-border-gold/60 px-1.5 py-0.5">
            {item.classification || '未分类'}
          </span>
          <span>{item.target ? targetLabels[item.target] || item.target : '目标待定'}</span>
          <span>{translateStatus(item.reviewStatus)}</span>
        </div>
        <h4 className="mt-2 text-sm font-medium leading-6 text-text-primary">{item.title}</h4>
        {item.summary && (
          <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-text-secondary">
            {item.summary}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={item.sourceUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="rounded-md border border-border-gold px-3 py-1.5 text-xs text-accent hover:border-accent hover:text-accent-hover"
          >
            打开原始来源
          </a>
          <Link
            href={item.adminUrl}
            className="rounded-md border border-border-gold px-3 py-1.5 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            管理员查看
          </Link>
        </div>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-3 gap-y-1.5 text-xs leading-5 text-text-muted">
        <dt>来源</dt>
        <dd className="min-w-0 break-words text-text-secondary">{item.sourceName}</dd>
        <dt>平台</dt>
        <dd className="text-text-secondary">{item.platform || '未提供'}</dd>
        <dt>原始发布</dt>
        <dd className="text-text-secondary">{formatDate(item.originalPublishedAt)}</dd>
        <dt>采集时间</dt>
        <dd className="text-text-secondary">{formatDate(item.collectedAt)}</dd>
      </dl>
    </article>
  );
}

export function DailyDigestPanel({ report }: { report: DailyDigestReport }) {
  const firstPopulatedSection = report.sections.find((section) => section.items.length > 0)?.key;
  const stats = [
    ['今日新增', report.summary.addedToday],
    ['待审核', report.summary.pendingReview],
    ['独家候选', report.summary.exclusiveDrafts],
    ['候选素材', report.summary.candidateAssets],
    ['今日发布', report.summary.publishedToday],
    ['发布失败', report.summary.publishFailures],
  ] as const;

  return (
    <section className="mb-5 overflow-hidden rounded-md border border-border-gold bg-bg-dark/45">
      <div className="border-b border-border-gold/50 px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[11px] tracking-[0.18em] text-accent/80">DAILY DIGEST</p>
            <h3 className="mt-1 font-heading text-lg text-text-primary">
              {report.dateKey} 真实数据日报
            </h3>
            <p className="mt-1 text-xs leading-5 text-text-muted">
              页面实时读取数据库；每组最多 {report.limits.maxItemsPerSection} 条，总计最多{' '}
              {report.limits.maxTotalItems} 条。空分组不填充模拟内容。
            </p>
          </div>
          <p className="text-xs text-text-muted">生成于 {formatDate(report.generatedAt)}</p>
        </div>
        <dl className="mt-4 grid grid-cols-2 border-l border-t border-border-gold/40 sm:grid-cols-3 lg:grid-cols-6">
          {stats.map(([label, value]) => (
            <div key={label} className="border-b border-r border-border-gold/40 px-3 py-3">
              <dt className="text-[11px] text-text-muted">{label}</dt>
              <dd className="mt-1 text-lg font-medium text-text-primary">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-text-muted">
          <span>渠道配置 {report.channelCoverage.configuredSources}</span>
          <span>已启用 {report.channelCoverage.enabledSources}</span>
          <span>今日成功 {report.channelCoverage.sourcesSucceededToday}</span>
          <span>今日失败 {report.channelCoverage.sourcesFailedToday}</span>
          <span>最近成功 {formatDate(report.channelCoverage.latestSuccessAt)}</span>
        </div>
      </div>

      <div className="divide-y divide-border-gold/40">
        {report.sections.map((section) => (
          <details
            key={section.key}
            className="group px-4 py-4 sm:px-5"
            open={
              section.key === firstPopulatedSection ||
              (section.key === 'sourceCoverage' && section.items.length > 0)
            }
          >
            <summary className="cursor-pointer list-none">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-medium text-text-primary">{section.title}</h4>
                  <p className="mt-1 text-xs leading-5 text-text-muted">{section.description}</p>
                </div>
                <span className="shrink-0 rounded border border-border-gold/60 px-2 py-1 text-xs text-text-muted">
                  {section.total} 条
                </span>
              </div>
            </summary>
            <div className="mt-4 divide-y divide-border-gold/30 border-t border-border-gold/30 pt-4">
              {section.items.length > 0 ? (
                section.items.map((item) => (
                  <DigestItem key={`${item.kind}:${item.id}`} item={item} />
                ))
              ) : (
                <p className="py-4 text-sm text-text-muted">今日没有带安全来源链接的真实记录。</p>
              )}
              {section.truncated && (
                <p className="pt-3 text-xs text-text-muted">
                  本组仅展示有安全来源链接的前 {report.limits.maxItemsPerSection}{' '}
                  条，其余请前往对应管理页面查看。
                </p>
              )}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
