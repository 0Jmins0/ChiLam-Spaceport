import { NextResponse } from 'next/server';

/**
 * POST /api/admin/login
 * 管理员登录，验证邮箱和密码，签发 JWT token
 */
export async function POST(request: Request) {
  void request;
  return NextResponse.json(
    {
      error: {
        message: '旧管理员登录入口已停用，请使用统一用户登录',
        code: 'LEGACY_ADMIN_LOGIN_DISABLED',
      },
    },
    { status: 410 },
  );
}
