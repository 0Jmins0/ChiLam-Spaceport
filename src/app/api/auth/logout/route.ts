import { NextResponse } from 'next/server';
import { clearUserSessionCookie, verifyUser } from '@/lib/auth';
import { prisma } from '@/lib/db';

export async function POST(request: Request) {
  const user = await verifyUser(request);
  if (user) {
    await prisma.user.updateMany({
      where: { id: user.userId, authVersion: user.authVersion },
      data: { authVersion: { increment: 1 } },
    });
  }

  const response = NextResponse.json({ data: { success: true } });
  clearUserSessionCookie(response);
  return response;
}
