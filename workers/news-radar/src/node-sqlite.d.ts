declare module 'node:sqlite' {
  export type SQLInputValue = null | number | bigint | string | Uint8Array;

  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export class StatementSync {
    all(...anonymousParameters: SQLInputValue[]): unknown[];
    get(...anonymousParameters: SQLInputValue[]): unknown;
    run(...anonymousParameters: SQLInputValue[]): StatementResultingChanges;
  }

  export class DatabaseSync {
    constructor(
      location: string | Buffer | URL,
      options?: {
        open?: boolean;
        readOnly?: boolean;
        enableForeignKeyConstraints?: boolean;
        enableDoubleQuotedStringLiterals?: boolean;
        allowExtension?: boolean;
        timeout?: number;
        readBigInts?: boolean;
        returnArrays?: boolean;
      },
    );
    close(): void;
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }

  export function backup(
    sourceDb: DatabaseSync,
    path: string | Buffer | URL,
    options?: {
      source?: string;
      target?: string;
      rate?: number;
      progress?: (progress: { totalPages: number; remainingPages: number }) => void;
    },
  ): Promise<void>;
}
