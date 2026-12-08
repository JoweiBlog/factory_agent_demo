import './env';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { backup as sqliteBackup } from 'node:sqlite';
import { openStore } from '../src/server/db';

async function backup() {
  const folder = resolve('backups');
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const store = openStore();
  try {
    await sqliteBackup(store.sqlite, resolve(folder, 'factory-' + stamp + '.sqlite'));
    console.log('备份完成：' + stamp);
  } finally {
    store.sqlite.close();
  }
}
backup().catch(() => { console.error('备份失败'); process.exitCode = 1; });
