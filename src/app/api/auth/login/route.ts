import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { setUserSessionCookie, signUserToken } from '@/lib/auth';
import {
  clearRateLimit,
  consumeRateLimit,
  getRequestIp,
  rateLimitResponse,
} from '@/lib/auth-rate-limit';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { username, password } = body;

    if (!username?.trim() || !password) {
      return NextResponse.json(
        { error: { message: '用户名和密码为必填项', code: 'VALIDATION_ERROR' } },
        { status: 400 },
      );
    }

    const normalizedUsername = username.trim().toLowerCase();
    const ip = getRequestIp(request);
    const [accountLimit, ipLimit] = await Promise.all([
      consumeRateLimit({
        scope: 'login-account',
        identity: `${ip}:${normalizedUsername}`,
        limit: 10,
        windowMs: 15 * 60 * 1000,
      }),
      consumeRateLimit({
        scope: 'login-ip',
        identity: ip,
        limit: 50,
        windowMs: 15 * 60 * 1000,
      }),
    ]);

    const denied = !accountLimit.allowed ? accountLimit : !ipLimit.allowed ? ipLimit : null;
    if (denied) {
      const limited = rateLimitResponse(denied);
      return NextResponse.json(limited.body, {
        status: limited.status,
        headers: limited.headers,
      });
    }

    const user = await prisma.user.findUnique({ where: { username: username.trim() } });
    if (!user) {
      return NextResponse.json(
        { error: { message: '用户名或密码错误', code: 'INVALID_CREDENTIALS' } },
        { status: 401 },
      );
    }

    if (!user.isActive) {
      return NextResponse.json(
        { error: { message: '账号已被禁用', code: 'ACCOUNT_DISABLED' } },
        { status: 403 },
      );
    }

    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      return NextResponse.json(
        { error: { message: '用户名或密码错误', code: 'INVALID_CREDENTIALS' } },
        { status: 401 },
      );
    }

    const token = await signUserToken({
      userId: user.id,
      username: user.username,
      authVersion: user.authVersion,
    });
    await clearRateLimit(accountLimit.key);

    const response = NextResponse.json({
      data: {
        token,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatar: user.avatar,
          role: user.role,
        },
      },
    });
    setUserSessionCookie(response, token);
    return response;
  } catch (error) {
    console.error('登录失败:', error);
    return NextResponse.json(
      { error: { message: '服务器错误', code: 'INTERNAL_ERROR' } },
      { status: 500 },
    );
  }
}
