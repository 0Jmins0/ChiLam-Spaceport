import { NextResponse } from 'next/server';
import {
  IngestionConflictError,
  IngestionNotFoundError,
  IngestionValidationError,
} from '@/lib/ingestion/draft-service';
import {
  PublicationConflictError,
  PublicationFailedError,
  PublicationNotFoundError,
  PublicationValidationError,
} from '@/lib/ingestion/publication';

export function ingestionErrorResponse(error: unknown) {
  if (error instanceof IngestionValidationError) {
    return NextResponse.json(
      { error: { code: 'VALIDATION_ERROR', message: error.message } },
      { status: 400 },
    );
  }
  if (error instanceof IngestionConflictError) {
    return NextResponse.json(
      { error: { code: 'VERSION_CONFLICT', message: error.message } },
      { status: 409 },
    );
  }
  if (error instanceof IngestionNotFoundError) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: error.message } },
      { status: 404 },
    );
  }
  if (error instanceof PublicationValidationError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: 400 },
    );
  }
  if (error instanceof PublicationConflictError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: 409 },
    );
  }
  if (error instanceof PublicationNotFoundError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: 404 },
    );
  }
  if (error instanceof PublicationFailedError) {
    return NextResponse.json(
      { error: { code: error.code, message: '发布失败，草稿已保留，可重试' } },
      { status: 500 },
    );
  }

  console.error('Ingestion admin API failed:', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: '服务器错误' } },
    { status: 500 },
  );
}
