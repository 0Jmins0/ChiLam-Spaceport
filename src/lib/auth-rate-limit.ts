import { createHash } from 'node:crypto';
import { prisma } from '@/lib/db';

type RateLimitOptions = {
  scope: string;
  identity: string;
  limit: number;
  windowMs: number;
  blockMs?: number;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSeconds: number;
  key: string;
};

function hashRateLimitKey(scope: string, identity: string) {
  return createHash('sha256').update(`${scope}:${identity}`).digest('hex');
}

export function getRequestIp(request: Request) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

export async function consumeRateLimit(
  options: RateLimitOptions,
  retryCount = 0,
): Promise<RateLimitResult> {
  const now = new Date();
  const key = hashRateLimitKey(options.scope, options.identity);
  const blockMs = options.blockMs ?? options.windowMs;

  try {
    return await prisma.$transaction(
      async (tx) => {
        const existing = await tx.authRateLimit.findUnique({ where: { id: key } });

        if (existing?.blockedUntil && existing.blockedUntil > now) {
          return {
            allowed: false,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((existing.blockedUntil.getTime() - now.getTime()) / 1000),
            ),
            key,
          };
        }

        const windowExpired =
          !existing || now.getTime() - existing.windowStartedAt.getTime() >= options.windowMs;
        const attempts = windowExpired ? 1 : existing.attempts + 1;
        const blockedUntil = attempts > options.limit ? new Date(now.getTime() + blockMs) : null;
        const expiresAt = new Date(
          Math.max(now.getTime() + options.windowMs * 2, blockedUntil?.getTime() ?? 0),
        );

        await tx.authRateLimit.upsert({
          where: { id: key },
          create: {
            id: key,
            scope: options.scope,
            attempts,
            windowStartedAt: now,
            blockedUntil,
            expiresAt,
          },
          update: {
            attempts,
            windowStartedAt: windowExpired ? now : existing.windowStartedAt,
            blockedUntil,
            expiresAt,
          },
        });

        return {
          allowed: !blockedUntil,
          retryAfterSeconds: blockedUntil ? Math.ceil(blockMs / 1000) : 0,
          key,
        };
      },
      { isolationLevel: 'Serializable' },
    );
  } catch (error) {
    if (
      retryCount < 2 &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'P2034'
    ) {
      return consumeRateLimit(options, retryCount + 1);
    }
    throw error;
  }
}

export async function clearRateLimit(key: string) {
  await prisma.authRateLimit.deleteMany({ where: { id: key } });
}

export function rateLimitResponse(result: RateLimitResult) {
  return {
    status: 429,
    headers: { 'Retry-After': String(result.retryAfterSeconds) },
    body: {
      error: {
        message: '请求过于频繁，请稍后再试',
        code: 'RATE_LIMITED',
      },
    },
  } as const;
}
