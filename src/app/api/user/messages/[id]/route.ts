import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyUser } from '@/lib/auth';

class UserMessageAccessError extends Error {
  constructor(
    message: string,
    readonly code: 'NOT_FOUND' | 'FORBIDDEN',
    readonly status: 403 | 404,
  ) {
    super(message);
    this.name = 'UserMessageAccessError';
  }
}

// PUT - 编辑自己的留言
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userPayload = await verifyUser(request);
    if (!userPayload) {
      return NextResponse.json(
        { error: { message: '请先登录', code: 'UNAUTHORIZED' } },
        { status: 401 },
      );
    }

    const { id } = await params;
    const body = await request.json();
    const data: {
      content?: string;
      storyTags?: string[];
      relatedYear?: number | null;
      status?: 'PENDING';
    } = {};

    if (body.content !== undefined) {
      if (typeof body.content !== 'string' || !body.content.trim()) {
        return NextResponse.json(
          { error: { message: '内容为必填项', code: 'VALIDATION_ERROR' } },
          { status: 400 },
        );
      }
      data.content = body.content.trim();
    }

    if (body.storyTags !== undefined) {
      if (
        !Array.isArray(body.storyTags) ||
        !body.storyTags.every((tag: unknown) => typeof tag === 'string')
      ) {
        return NextResponse.json(
          { error: { message: '故事标签格式无效', code: 'VALIDATION_ERROR' } },
          { status: 400 },
        );
      }
      data.storyTags = body.storyTags;
    }

    if (body.relatedYear !== undefined) {
      if (body.relatedYear !== null && !Number.isInteger(body.relatedYear)) {
        return NextResponse.json(
          { error: { message: '相关年份格式无效', code: 'VALIDATION_ERROR' } },
          { status: 400 },
        );
      }
      data.relatedYear = body.relatedYear;
    }

    if (Object.keys(data).length > 0) {
      data.status = 'PENDING';
    }

    const updated = await prisma.$transaction(async (tx) => {
      const guestbook = await tx.guestbook.findUnique({
        where: { id },
        select: { userId: true },
      });

      if (!guestbook) {
        throw new UserMessageAccessError('留言不存在', 'NOT_FOUND', 404);
      }

      if (guestbook.userId !== userPayload.userId) {
        throw new UserMessageAccessError('无权编辑此留言', 'FORBIDDEN', 403);
      }

      return tx.guestbook.update({ where: { id }, data });
    });

    return NextResponse.json({
      data: {
        id: updated.id,
        content: updated.content,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof UserMessageAccessError) {
      return NextResponse.json(
        { error: { message: error.message, code: error.code } },
        { status: error.status },
      );
    }

    console.error('编辑留言失败:', error);
    return NextResponse.json(
      { error: { message: '服务器错误', code: 'INTERNAL_ERROR' } },
      { status: 500 },
    );
  }
}

// DELETE - 删除自己的留言
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userPayload = await verifyUser(request);
    if (!userPayload) {
      return NextResponse.json(
        { error: { message: '请先登录', code: 'UNAUTHORIZED' } },
        { status: 401 },
      );
    }

    const { id } = await params;

    await prisma.$transaction(async (tx) => {
      const guestbook = await tx.guestbook.findUnique({
        where: { id },
        select: { userId: true },
      });

      if (!guestbook) {
        throw new UserMessageAccessError('留言不存在', 'NOT_FOUND', 404);
      }

      if (guestbook.userId !== userPayload.userId) {
        throw new UserMessageAccessError('无权删除此留言', 'FORBIDDEN', 403);
      }

      const user = await tx.user.findUnique({
        where: { id: userPayload.userId },
        select: { starlight: true },
      });
      const starlightDecrement = Math.min(user?.starlight ?? 0, 5);

      await tx.comment.deleteMany({ where: { targetType: 'guestbook', targetId: id } });
      await tx.like.deleteMany({ where: { targetType: 'guestbook', targetId: id } });
      await tx.guestbook.delete({ where: { id } });
      await tx.user.update({
        where: { id: userPayload.userId },
        data: {
          postsCount: { decrement: 1 },
          starlight: { decrement: starlightDecrement },
        },
      });
    });

    return NextResponse.json({ data: { success: true } });
  } catch (error) {
    if (error instanceof UserMessageAccessError) {
      return NextResponse.json(
        { error: { message: error.message, code: error.code } },
        { status: error.status },
      );
    }

    console.error('删除留言失败:', error);
    return NextResponse.json(
      { error: { message: '服务器错误', code: 'INTERNAL_ERROR' } },
      { status: 500 },
    );
  }
}
