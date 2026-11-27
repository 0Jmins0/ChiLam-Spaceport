import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifyAdmin } from '@/lib/auth';

export async function requireAdmin(pathname = '/admin') {
  if (process.env.ADMIN_WORKBENCH_ENABLED === 'false') redirect('/');

  const requestHeaders = new Headers(await headers());
  const admin = await verifyAdmin(
    new Request(`https://admin.chilam.local${pathname}`, {
      method: 'GET',
      headers: requestHeaders,
    }),
  );

  if (!admin) redirect('/');
  return admin;
}
