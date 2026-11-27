export class PublicationNotFoundError extends Error {
  readonly code = 'PUBLICATION_NOT_FOUND';
}

export class PublicationConflictError extends Error {
  readonly code = 'PUBLICATION_CONFLICT';
}

export class PublicationValidationError extends Error {
  readonly code = 'PUBLICATION_VALIDATION';
}

export class PublicationFailedError extends Error {
  readonly code = 'PUBLICATION_FAILED';
  readonly compensationError?: unknown;

  constructor(message: string, options?: { cause?: unknown; compensationError?: unknown }) {
    super(message, { cause: options?.cause });
    this.compensationError = options?.compensationError;
  }
}
