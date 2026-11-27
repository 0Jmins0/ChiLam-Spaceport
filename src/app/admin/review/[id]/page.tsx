import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { DraftEditor, type DraftEditorData } from '@/components/admin/ingestion/DraftEditor';
import { prisma } from '@/lib/db';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminDraftReviewPage({ params }: PageProps) {
  const { id } = await params;
  const draft = await prisma.ingestionDraft.findUnique({
    where: { id },
    include: {
      duplicateOf: { select: { id: true, originalTitle: true, status: true } },
      assets: { orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] },
      publication: {
        include: {
          newsArticle: { select: { slug: true } },
          socialPost: { select: { id: true } },
          interview: { select: { slug: true } },
        },
      },
      audits: { orderBy: { createdAt: 'desc' }, take: 100 },
    },
  });
  if (!draft) notFound();
  const serialized = JSON.parse(JSON.stringify(draft)) as DraftEditorData;
  return (
    <>
      <AdminPageHeader
        eyebrow="DRAFT REVIEW"
        title={draft.editorTitle || draft.aiTitle || draft.originalTitle}
        description={`${draft.originalSourceName} | ${draft.originalPlatform}`}
        actions={
          <Link
            href="/admin/review"
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            {'\u8fd4\u56de\u6536\u4ef6\u7bb1'}
          </Link>
        }
      />
      <DraftEditor key={`${draft.id}:${draft.version}`} draft={serialized} />
    </>
  );
}
