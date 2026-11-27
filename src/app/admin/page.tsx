import Link from 'next/link';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { MetricCard } from '@/components/admin/MetricCard';
import { getAdminDashboardData } from './dashboard-data';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Hong_Kong',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const draftStatusLabel: Record<string, string> = {
  PENDING: '待审核',
  IN_REVIEW: '审核中',
  APPROVED: '已批准',
  PUBLISHING: '发布中',
  PUBLISHED: '已发布',
  REJECTED: '已拒绝',
  NEEDS_REVISION: '需修订',
  PUBLISH_FAILED: '发布失败',
};

export default async function AdminDashboardPage() {
  const data = await getAdminDashboardData();
  const totalTasks = Object.values(data.pending).reduce((sum, count) => sum + count, 0);

  return (
    <>
      <AdminPageHeader
        title="工作台概览"
        description="审核自动采集资讯、监控渠道运行，并统一处理现有用户投稿与访谈校对。所有统计均来自当前数据库。"
        actions={
          <Link
            href="/admin/review"
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary transition-colors hover:border-accent hover:text-accent"
          >
            打开审核收件箱
          </Link>
        }
      />

      <section
        aria-label="关键指标"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6"
      >
        <MetricCard label="今日新增资讯" value={data.metrics.addedToday} detail="按香港时间采集" />
        <MetricCard
          label="待审核资讯"
          value={data.metrics.pendingReview}
          detail="含需修订与发布失败"
          tone={data.metrics.pendingReview > 0 ? 'attention' : 'default'}
        />
        <MetricCard
          label="独家采访"
          value={data.metrics.exclusiveInterviews}
          detail="AI 标记，待人工确认"
        />
        <MetricCard
          label="候选图片"
          value={data.metrics.candidateImages}
          detail="尚未晋升正式 Media"
        />
        <MetricCard
          label="重复资讯"
          value={data.metrics.duplicates}
          detail="保留来源，等待合并判断"
        />
        <MetricCard
          label="今日已发布"
          value={data.metrics.publishedToday}
          detail="审核并成功发布"
          tone="positive"
        />
      </section>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(300px,0.75fr)]">
        <section className="rounded-md border border-border-gold bg-bg-dark/45">
          <div className="flex items-center justify-between border-b border-border-gold/50 px-4 py-3">
            <div>
              <h3 className="text-sm font-medium text-text-primary">最近采集草稿</h3>
              <p className="mt-0.5 text-[11px] text-text-muted">按采集时间排序</p>
            </div>
            <Link href="/admin/review" className="text-[11px] text-accent hover:text-accent-hover">
              查看全部
            </Link>
          </div>
          {data.recentDrafts.length > 0 ? (
            <div className="divide-y divide-border-gold/30">
              {data.recentDrafts.map((draft) => (
                <Link
                  key={draft.id}
                  href={`/admin/review/${draft.id}`}
                  className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors hover:bg-white/[0.03]"
                >
                  <span className="text-xs font-semibold text-accent">{draft.priority}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-text-secondary">
                      {draft.title}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-text-muted">
                      {draft.sourceName} · {draft.targetType || '待分类'}
                    </span>
                  </span>
                  <span className="text-right text-[10px] text-text-muted">
                    <span
                      className={
                        draft.status === 'PUBLISH_FAILED' ? 'text-red-300' : 'text-text-secondary'
                      }
                    >
                      {draftStatusLabel[draft.status] || draft.status}
                    </span>
                    <span className="ml-2 hidden sm:inline">
                      {dateFormatter.format(draft.collectedAt)}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-text-muted">当前没有采集草稿</p>
          )}
        </section>

        <div className="space-y-5">
          <section className="rounded-md border border-border-gold bg-bg-dark/45">
            <div className="border-b border-border-gold/50 px-4 py-3">
              <h3 className="text-sm font-medium text-text-primary">管理员待办</h3>
              <p className="mt-0.5 text-[11px] text-text-muted">
                共 {totalTasks.toLocaleString('zh-CN')} 项
              </p>
            </div>
            <dl className="divide-y divide-border-gold/30 px-4">
              {[
                ['AI 资讯审核', data.pending.ingestion],
                ['留言审核', data.pending.guestbook],
                ['路透审核', data.pending.sightings],
                ['饭拍审核', data.pending.fanShots],
                ['访谈校对', data.pending.interviewProofreading],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex items-center justify-between py-3">
                  <dt className="text-sm text-text-secondary">{label}</dt>
                  <dd className="text-sm font-semibold tabular-nums text-text-primary">{value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-md border border-border-gold bg-bg-dark/45 px-4 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium text-text-primary">采集渠道</h3>
                <p className="mt-1 text-xs text-text-muted">
                  启用 {data.channels.enabled} · 正常 {data.channels.healthy} · 受限{' '}
                  {data.channels.restricted} · 失败 {data.channels.failing}
                </p>
                <p className="mt-2 text-[11px] text-text-muted">
                  最近成功：
                  {data.channels.lastSuccessAt
                    ? dateFormatter.format(data.channels.lastSuccessAt)
                    : '暂无记录'}
                </p>
              </div>
              <Link
                href="/admin/operations"
                className="shrink-0 text-[11px] text-accent hover:text-accent-hover"
              >
                运行详情
              </Link>
            </div>
            {data.channels.recentFailures.length > 0 && (
              <div className="mt-3 space-y-2 border-t border-border-gold/30 pt-3">
                {data.channels.recentFailures.map((source) => (
                  <div
                    key={source.id}
                    className="flex items-start justify-between gap-3 text-[11px]"
                  >
                    <span className="min-w-0 truncate text-text-secondary">{source.name}</span>
                    <span className="shrink-0 text-red-300/80">
                      {source.status === 'ACCESS_RESTRICTED'
                        ? '访问受限'
                        : `失败 ${source.consecutiveFailures} 次`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <section className="mt-5 rounded-md border border-border-gold bg-bg-dark/45">
        <div className="border-b border-border-gold/50 px-4 py-3">
          <h3 className="text-sm font-medium text-text-primary">最近采集运行</h3>
        </div>
        {data.recentRuns.length > 0 ? (
          <div className="grid divide-y divide-border-gold/30">
            {data.recentRuns.map((run) => (
              <div
                key={run.id}
                className="grid gap-1 px-4 py-3 text-xs sm:grid-cols-[minmax(0,1fr)_120px_220px_auto] sm:items-center sm:gap-4"
              >
                <span className="truncate text-text-secondary">{run.sourceName || '人工导入'}</span>
                <span className={run.status === 'FAILED' ? 'text-red-300' : 'text-text-muted'}>
                  {run.status}
                </span>
                <span className="text-text-muted">
                  新增 {run.createdCount} · 重复 {run.duplicateCount} · 失败 {run.failedCount}
                </span>
                <span className="text-text-muted">{dateFormatter.format(run.startedAt)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-text-muted">当前没有采集运行记录</p>
        )}
      </section>

      <p className="mt-4 text-right text-[10px] text-text-muted">
        数据生成时间（香港）：{dateFormatter.format(data.generatedAt)}
      </p>
    </>
  );
}
