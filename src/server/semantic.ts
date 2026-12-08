import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as sqliteVec from 'sqlite-vec';
import { sql } from 'drizzle-orm';
import { database } from './db';
import { conversations, formulas, orders, quotes } from './schema';

export const model = 'BAAI/bge-small-zh-v1.5';
const dimension = 512;
const queryPrefix = '为这个句子生成表示以用于检索相关文章：';
type Sqlite = ReturnType<typeof database>['sqlite'];
type Source = { kind: string; id: string; content: string };
type Indexed = { id: number; source_key: string; content_hash: string; model: string };
type Match = { kind: string; record_id: string; content: string; distance: number };
type Embed = (texts: string[]) => Promise<Float32Array[]>;
const enabled = new WeakSet<Sqlite>();

function transaction(db: Sqlite, run: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function enableIndex(db: Sqlite) {
  if (enabled.has(db)) return;
  db.enableLoadExtension(true);
  try { sqliteVec.load(db); }
  finally { db.enableLoadExtension(false); }
  db.exec(readFileSync(resolve('drizzle/semantic.sql'), 'utf8'));
  enabled.add(db);
}

export async function synchronize(db: Sqlite, sources: Source[], embed: Embed) {
  enableIndex(db);
  const stored = db.prepare('SELECT id, source_key, content_hash, model FROM semantic_sources').all() as Indexed[];
  const previous = new Map(stored.map((row) => [row.source_key, row]));
  const updated = sources.map((source) => ({
    ...source, key: source.kind + ':' + source.id,
    hash: createHash('sha256').update(source.content).digest('hex'),
  }));
  const current = new Set(updated.map((row) => row.key));
  const changed = updated.filter((row) => previous.get(row.key)?.content_hash !== row.hash || previous.get(row.key)?.model !== model);
  const removeVector = db.prepare('DELETE FROM semantic_vectors WHERE rowid = ?');
  const removeSource = db.prepare('DELETE FROM semantic_sources WHERE id = ?');
  const upsertSource = db.prepare(`
    INSERT INTO semantic_sources(source_key, kind, record_id, content, content_hash, model)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_key) DO UPDATE SET content=excluded.content, content_hash=excluded.content_hash, model=excluded.model
    RETURNING id
  `);
  const insertVector = db.prepare('INSERT INTO semantic_vectors(rowid, embedding) VALUES (?, ?)');
  transaction(db, () => {
    for (const row of stored) {
      if (current.has(row.source_key)) continue;
      removeVector.run(BigInt(row.id));
      removeSource.run(row.id);
    }
  });
  for (let offset = 0; offset < changed.length; offset += 16) {
    const batch = changed.slice(offset, offset + 16);
    const vectors = await embed(batch.map((row) => row.content));
    if (vectors.length !== batch.length || vectors.some((vector) => vector.length !== dimension || !vector.every(Number.isFinite))) {
      throw new Error('语义模型返回的向量无效');
    }
    transaction(db, () => {
      for (const [index, row] of batch.entries()) {
        const stored = upsertSource.get(row.key, row.kind, row.id, row.content, row.hash, model) as { id: number };
        removeVector.run(BigInt(stored.id));
        insertVector.run(BigInt(stored.id), vectors[index]);
      }
    });
  }
}

export function nearest(db: Sqlite, query: Float32Array) {
  enableIndex(db);
  return db.prepare(`
    SELECT s.kind, s.record_id, s.content, v.distance
    FROM (SELECT rowid, distance FROM semantic_vectors WHERE embedding MATCH ? AND k = 5 ORDER BY distance) v
    JOIN semantic_sources s ON s.id = v.rowid
    ORDER BY v.distance
  `).all(query) as Match[];
}

export const localEmbed: Embed = async (texts) => {
  const response = await fetch('http://127.0.0.1:8765/embed', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts }), signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error('本地嵌入服务请求失败');
  const result: { embeddings: number[][]; model: string } = await response.json();
  if (result.model !== model) throw new Error('嵌入服务模型与向量索引不匹配');
  return result.embeddings.map((vector) => Float32Array.from(vector));
};

let queue: Promise<unknown> = Promise.resolve();
export function search(query: string, store = database(), embed: Embed = localEmbed) {
  const result = queue.then(async () => {
    const { db, sqlite } = store;
    const sources: Source[] = [
      ...db.select().from(orders).all().map((row) => ({
        kind: 'order', id: row.id, content: [row.customer, row.product, row.status, row.notes].join(' ').slice(0, 420),
      })),
      ...db.select().from(quotes).all().map((row) => ({
        kind: 'quote', id: row.id, content: [row.customer, row.product, row.scenario, row.expression, row.notes].join(' ').slice(0, 420),
      })),
      ...db.select().from(formulas).all().map((row) => ({
        kind: 'formula', id: row.id, content: [row.name, row.scenario, row.expression].join(' ').slice(0, 420),
      })),
      ...db.select({
        id: conversations.id, title: conversations.title,
        excerpt: sql<string | null>`(SELECT m.text FROM messages m WHERE m."conversationId" = "conversations".id AND m.role = 'user' ORDER BY m.id DESC LIMIT 1)`,
      }).from(conversations).all().filter((row) => row.excerpt).map((row) => ({
        kind: 'conversation', id: row.id, content: [row.title, row.excerpt].join(' ').slice(0, 420),
      })),
    ];
    await synchronize(sqlite, sources, embed);
    const [vector] = await embed([queryPrefix + query]);
    return nearest(sqlite, vector);
  });
  queue = result.catch(() => undefined);
  return result;
}
