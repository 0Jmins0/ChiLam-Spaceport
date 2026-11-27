import type { Metadata } from 'next';
import { AdminShell } from '@/components/admin/AdminShell';
import { requireAdmin } from './require-admin';

export const metadata: Metadata = {
  title: '管理员工作台',
  robots: { index: false, follow: false },
};

export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const admin = await requireAdmin('/admin');
  return <AdminShell adminName={admin.name}>{children}</AdminShell>;
}
