import { jwtVerify, SignJWT } from 'jose';
import type { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

// 管理员 JWT payload 类型
export interface AdminPayload {
  adminId: string;
  email: string;
  name: string;
}

export const USER_SESSION_COOKIE = 'chilam_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function getUserJwtSecret() {
  const secret = process.env.USER_JWT_SECRET;
  if (!secret) {
    throw new Error('USER_JWT_SECRET is required');
  }
  return new TextEncoder().encode(secret);
}

function getBearerToken(request: Request) {
  const authHeader = request.headers.get('Authorization');
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
}

function getCookieToken(request: Request) {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rawValue] = part.trim().split('=');
    if (rawName === USER_SESSION_COOKIE) {
      return decodeURIComponent(rawValue.join('='));
    }
  }

  return null;
}

function getRequestToken(request: Request) {
  // Prefer the HttpOnly cookie so a stale transition-period bearer token cannot
  // override a newly rotated browser session.
  const cookieToken = getCookieToken(request);
  const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase());
  if (cookieToken && (safeMethod || isSameOriginRequest(request))) {
    return cookieToken;
  }
  return getBearerToken(request);
}

function isSameOriginRequest(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!origin || !host) return false;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function setUserSessionCookie(response: NextResponse, token: string) {
  response.cookies.set({
    name: USER_SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearUserSessionCookie(response: NextResponse) {
  response.cookies.set({
    name: USER_SESSION_COOKIE,
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
}

/**
 * 验证管理员 JWT token
 * 使用 USER_JWT_SECRET 验证用户 token，然后检查用户角色是否为 ADMIN
 * 返回 admin payload 或 null
 */
export async function verifyAdmin(request: Request): Promise<AdminPayload | null> {
  const user = await verifyUser(request);
  if (!user || user.role !== 'ADMIN') return null;

  return {
    adminId: user.userId,
    email: user.username,
    name: user.displayName || user.username,
  };
}

export interface UserPayload {
  userId: string;
  username: string;
  authVersion: number;
  role?: 'USER' | 'ADMIN';
  displayName?: string | null;
}

export async function signUserToken(payload: UserPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getUserJwtSecret());
}

export async function verifyUser(request: Request): Promise<UserPayload | null> {
  try {
    const token = getRequestToken(request);
    if (!token) return null;

    const { payload } = await jwtVerify(token, getUserJwtSecret(), {
      algorithms: ['HS256'],
    });

    if (!payload.userId || !payload.username) return null;

    const user = await prisma.user.findUnique({
      where: { id: payload.userId as string },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        isActive: true,
        authVersion: true,
      },
    });
    if (!user || !user.isActive) return null;

    // Tokens issued before authVersion was introduced are treated as version 0
    // during the transition, and are revoked after the first session rotation.
    const tokenAuthVersion =
      typeof payload.authVersion === 'number' ? payload.authVersion : 0;
    if (tokenAuthVersion !== user.authVersion) return null;

    return {
      userId: user.id,
      username: user.username,
      authVersion: user.authVersion,
      role: user.role,
      displayName: user.displayName,
    };
  } catch {
    return null;
  }
}
