import { AdminEmptyState } from '@/components/admin/AdminEmptyState';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';

export default function AdminReviewPage() {
  return (
    <>
      <AdminPageHeader eyebrow="INGESTION REVIEW" title="AI 待审核收件箱" description="用于审核自动采集草稿、候选素材、重复提示及 AI 分类建议。" />
      <AdminEmptyState title="待审核数据层尚未接入" description="本页面已纳入管理员服务端权限边界。P7.3 完成独立草稿模型后，将在这里显示持久化审核队列。" status="P7.3 接入" />
    </>
  );
}
