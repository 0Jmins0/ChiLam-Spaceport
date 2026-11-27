import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { SCHEMA_SQL, SCHEMA_VERSION } from '#src/schema';

export class RadarDatabase {
  readonly connection: DatabaseSync;
  readonly path: string;

  constructor(databasePath: string) {
    this.path = databasePath === ':memory:' ? databasePath : resolve(databasePath);
    if (this.path !== ':memory:') mkdirSync(dirname(this.path), { recursive: true });

    this.connection = new DatabaseSync(this.path);
    this.connection.exec('PRAGMA foreign_keys = ON;');
    this.connection.exec('PRAGMA busy_timeout = 5000;');
    this.connection.exec('PRAGMA synchronous = NORMAL;');
    this.connection.exec('PRAGMA journal_mode = WAL;');
  }

  migrate(): void {
    const row = this.connection.prepare('PRAGMA user_version').get() as { user_version: number };
    const current = Number(row.user_version);
    if (current > SCHEMA_VERSION) {
      throw new Error(`Database schema ${current} is newer than supported ${SCHEMA_VERSION}`);
    }
    if (current < 1) this.connection.exec(SCHEMA_SQL);
  }

  transaction<T>(operation: () => T): T {
    this.connection.exec('BEGIN IMMEDIATE;');
    try {
      const result = operation();
      this.connection.exec('COMMIT;');
      return result;
    } catch (error) {
      this.connection.exec('ROLLBACK;');
      throw error;
    }
  }

  close(): void {
    this.connection.close();
  }
}
