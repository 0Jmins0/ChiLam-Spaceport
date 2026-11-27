import { AdminEmptyState } from '@/components/admin/AdminEmptyState';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';

export default function AdminOperationsPage() {
  return (
    <>
      <AdminPageHeader eyebrow="INGESTION OPERATIONS" title="采集运行" description="集中查看来源配置、采集运行、失败重试及 Local AI Worker 健康状态。" />
      <AdminEmptyState title="采集运行数据尚未接入" description="当前数据库没有 IngestionSource 与 IngestionRun。本页面不使用模拟运行状态，后续将直接读取真实渠道和任务记录。" status="P7.5 接入" />
    </>
  );
}
