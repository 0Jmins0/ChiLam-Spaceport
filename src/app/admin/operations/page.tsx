import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { SourceOperations } from '@/components/admin/ingestion/SourceOperations';
import { CredentialManager } from '@/components/admin/ingestion/CredentialManager';
import { PrivateUploadCleanupPanel } from '@/components/admin/PrivateUploadCleanupPanel';
import { prisma } from '@/lib/db';

export default async function AdminOperationsPage() {
  const [sources, runs, credentials] = await Promise.all([
    prisma.ingestionSource.findMany({
      orderBy: [{ priority: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { drafts: true, runs: true } },
        runs: { orderBy: { startedAt: 'desc' }, take: 1 },
      },
    }),
    prisma.ingestionRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: 50,
      include: { source: { select: { name: true, key: true } } },
    }),
    prisma.agentCredential.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        keyId: true,
        name: true,
        secretFingerprint: true,
        scopes: true,
        status: true,
        rateLimitPerMinute: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
        heartbeat: {
          select: {
            workerId: true,
            workerVersion: true,
            status: true,
            ollamaHealthy: true,
            ollamaModel: true,
            metrics: true,
            reportedAt: true,
            receivedAt: true,
          },
        },
      },
    }),
  ]);
  return (
    <>
      <AdminPageHeader
        eyebrow="INGESTION OPERATIONS"
        title={'\u91c7\u96c6\u8fd0\u884c'}
        description={
          '\u7ba1\u7406\u7ecf\u4eba\u5de5\u6838\u5b9e\u7684\u6765\u6e90\uff0c\u5e76\u67e5\u770b\u771f\u5b9e\u91c7\u96c6\u8fd0\u884c\u3001\u8bbf\u95ee\u53d7\u9650\u4e0e\u5931\u8d25\u8bb0\u5f55\u3002'
        }
      />
      <SourceOperations
        sources={JSON.parse(JSON.stringify(sources))}
        runs={JSON.parse(JSON.stringify(runs))}
      />
      <div className="mt-5">
        <CredentialManager credentials={JSON.parse(JSON.stringify(credentials))} />
      </div>
      <PrivateUploadCleanupPanel />
    </>
  );
}
