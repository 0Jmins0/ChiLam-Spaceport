import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import {
  draftStatusLabel,
  formatHongKongDate,
  targetTypeLabel,
} from '@/components/admin/ingestion/ingestion-display';
import MarkdownContent from '@/components/ui/MarkdownContent';
import { prisma } from '@/lib/db';
import {
  parseInterviewMetadata,
  parseRelationSuggestions,
  resolveDraftFields,
} from '@/lib/ingestion/publication/helpers';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminDraftPreviewPage({ params }: PageProps) {
  const { id } = await params;
  const draft = await prisma.ingestionDraft.findUnique({
    where: { id },
    include: {
      assets: { orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] },
      publication: true,
    },
  });
  if (!draft) notFound();

  const fields = resolveDraftFields(draft);
  const targetType = draft.targetType ?? draft.aiTargetType;
  const relations = parseRelationSuggestions(draft.editorRelatedContent);
  const interviewMetadata = parseInterviewMetadata(draft.editorMetadata, draft.rawPayload, []);
  const selectedAssets = draft.assets.filter((asset) =>
    ['APPROVED', 'PROMOTING', 'PROMOTED', 'PROMOTION_FAILED'].includes(asset.status),
  );
  const publicationReady =
    Boolean(draft.targetType) &&
    selectedAssets.every(
      (asset) =>
        asset.status === 'PROMOTED' &&
        asset.authorization === 'ALLOWED' &&
        Boolean(asset.promotedMediaId),
    );

  return (
    <>
      <AdminPageHeader
        eyebrow="PRIVATE DRAFT PREVIEW"
        title={fields.title}
        description="仅管理员可见；此页面不会创建正式内容或公开候选素材。"
        actions={
          <Link
            href={`/admin/review/${draft.id}`}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            返回草稿
          </Link>
        }
      />

      <section className="mb-5 grid gap-3 rounded-md border border-border-gold bg-bg-dark/45 p-4 text-xs text-text-secondary sm:grid-cols-2 xl:grid-cols-4">
        <PreviewFact
          label="人工核实"
          value={
            {
              UNVERIFIED: '未核实',
              PARTIALLY_VERIFIED: '部分核实',
              VERIFIED: '已核实',
              CONFLICTING: '信息冲突',
            }[draft.verificationStatus]
          }
        />
        <PreviewFact label="审核状态" value={draftStatusLabel[draft.status]} />
        <PreviewFact
          label="目标栏目"
          value={targetType ? targetTypeLabel[targetType] : '尚未选择'}
        />
        <PreviewFact label="发布时间" value={formatHongKongDate(fields.publishedAt)} />
        <PreviewFact label="来源" value={fields.sourceName} />
        <PreviewFact label="首页时间线" value={draft.includeInTimeline ? '是' : '否'} />
        <PreviewFact label="标签" value={fields.tags.join('、') || '无'} />
        <PreviewFact label="关联建议" value={`${relations.length} 项`} />
        <PreviewFact
          label="发布准备"
          value={publicationReady ? '字段与已选素材可发布' : '仍有字段或素材未就绪'}
        />
      </section>

      {!publicationReady && (
        <div className="mb-5 rounded-md border border-amber-400/40 bg-amber-400/5 px-4 py-3 text-sm text-amber-100">
          正式发布前必须人工保存目标模型；已选择素材还必须完成授权确认和 R2
          晋升。无已选择素材时可发布纯文字内容。
        </div>
      )}

      {targetType === 'INTERVIEW' && (
        <section className="mb-5 grid gap-3 rounded-md border border-border-gold bg-bg-dark/45 p-4 text-xs text-text-secondary sm:grid-cols-2 xl:grid-cols-4">
          <PreviewFact label="访谈媒体" value={interviewMetadata.mediaType} />
          <PreviewFact label="主持 / 采访者" value={interviewMetadata.host || '未填写'} />
          <PreviewFact label="地点" value={interviewMetadata.location || '未填写'} />
          <PreviewFact label="时长" value={interviewMetadata.duration || '未填写'} />
          <PreviewFact label="嵌入链接" value={interviewMetadata.embedUrl || '未填写'} />
        </section>
      )}

      <article className="rounded-md border border-border-gold bg-bg-dark/45 px-4 py-6 sm:px-7">
        <header className="border-b border-border-gold/40 pb-5">
          <p className="text-xs uppercase text-accent">
            {targetType ? targetTypeLabel[targetType] : '待分类'}
          </p>
          <h1 className="mt-2 text-2xl font-semibold leading-tight text-text-primary sm:text-3xl">
            {fields.title}
          </h1>
          {fields.summary && (
            <p className="mt-4 text-base leading-7 text-text-secondary">{fields.summary}</p>
          )}
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
            <span>{fields.sourceName}</span>
            <span>{formatHongKongDate(fields.publishedAt)}</span>
            {fields.originalUrl && (
              <a
                href={fields.originalUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="text-accent hover:text-accent-hover"
              >
                查看原始来源
              </a>
            )}
          </div>
        </header>

        {selectedAssets.some((asset) => asset.type === 'IMAGE') && (
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {selectedAssets
              .filter((asset) => asset.type === 'IMAGE')
              .map((asset) => (
                <figure key={asset.id} className="min-w-0">
                  {/* Candidate URLs remain external references until promotion. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={asset.originalUrl}
                    alt={asset.caption || ''}
                    referrerPolicy="no-referrer"
                    className="aspect-video w-full rounded object-cover"
                  />
                  <figcaption className="mt-1 text-xs text-text-muted">
                    {asset.caption || asset.sourceName || '候选图片'}
                    {asset.isCover ? ' · 封面' : ''}
                    {asset.status !== 'PROMOTED' ? ` · ${asset.status}` : ''}
                  </figcaption>
                </figure>
              ))}
          </div>
        )}

        <MarkdownContent content={fields.content} className="mt-7" />
        {!fields.content && <p className="mt-7 text-sm text-text-muted">当前草稿没有正文。</p>}
      </article>

      {relations.length > 0 && (
        <section className="mt-5 rounded-md border border-border-gold bg-bg-dark/45 p-4">
          <h2 className="text-sm font-medium text-text-primary">拟发布关联</h2>
          <div className="mt-3 space-y-2 text-xs text-text-secondary">
            {relations.map((relation) => (
              <p key={`${relation.targetType}:${relation.targetId}:${relation.relationType}`}>
                {relation.targetType} · {relation.targetId} · {relation.relationType}
                {relation.note ? ` · ${relation.note}` : ''}
              </p>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function PreviewFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-text-muted">{label}</p>
      <p className="mt-1 break-words text-text-primary">{value}</p>
    </div>
  );
}
