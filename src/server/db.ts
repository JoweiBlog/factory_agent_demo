import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';


export function openStore(path = process.env.DATABASE_PATH || './data/factory.sqlite') {
  if (path !== ':memory:') mkdirSync(dirname(resolve(/* turbopackIgnore: true */ path)), { recursive: true });
  const sqlite = new DatabaseSync(path, { allowExtension: true });
  sqlite.enableLoadExtension(false);
  try {
    sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    const db = drizzle({ client: sqlite });
    migrate(db, { migrationsFolder: resolve('drizzle') });
    return { db, sqlite };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

let store: ReturnType<typeof openStore> | undefined;
export function database() {
  return store ??= openStore();
}
