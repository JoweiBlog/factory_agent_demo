import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, like, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { database } from './db';
import { defaultExpression, parseFormula } from './calculation';
import { conversations, drafts, formulas, messages, orders, quotes, quoteSnapshots } from './schema';

export const entities = z.enum(['orders', 'quotes', 'formulas']);
export type Entity = z.infer<typeof entities>;
export const operations = z.enum(['create', 'update', 'delete']);
type Operation = z.infer<typeof operations>;
type Store = Pick<ReturnType<typeof database>['db'], 'select' | 'insert' | 'update' | 'delete' | 'transaction'>;
export const shortText = z.string().trim().min(1).max(120);
const notes = z.string().max(2000).default('');
export const parametersSchema = z.record(z.string().max(300), z.string().max(40));
const orderInput = z.object({
  customer: shortText, product: shortText, quantity: z.number().int().positive().max(1_000_000_000),
  dueDate: z.iso.date(), status: z.enum(['待处理', '生产中', '已交付', '已取消']).default('待处理'), notes,
});
const quoteInput = z.object({
  customer: shortText, product: shortText, scenario: shortText,
  formulaId: z.string().uuid().nullable().default(null),
  parameters: parametersSchema, status: z.enum(['草稿', '已报价', '已取消']).default('草稿'), notes,
});
const formulaInput = z.object({ name: shortText, scenario: shortText, expression: z.string().max(300) });

export class RequestError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

function stamp() {
  const now = Date.now();
  return { id: randomUUID(), createdAt: now, updatedAt: now, revision: 1 };
}

export const currency = process.env.APP_CURRENCY || 'CNY';

export function preview(expression: string, parameters?: Record<string, string>) {
  const parsed = parseFormula(expression);
  return { variables: parsed.variables, cents: parameters ? parsed.calculate(parameters) : null, currency };
}

export function getFormula(id: string | null, db: Store = database().db) {
  if (!id) return { expression: defaultExpression, id: null };
  const row = db.select().from(formulas).where(eq(formulas.id, id)).get();
  if (!row) throw new RequestError('找不到该公式', 404);
  return row;
}

export function list(entity: Entity, query = '', db: Store = database().db) {
  const pattern = '%' + query + '%';
  if (entity === 'orders') return db.select().from(orders)
    .where(query ? or(like(orders.customer, pattern), like(orders.product, pattern), like(orders.id, pattern), like(orders.notes, pattern)) : undefined)
    .orderBy(desc(orders.updatedAt)).limit(100).all();
  if (entity === 'quotes') return db.select().from(quotes)
    .where(query ? or(like(quotes.customer, pattern), like(quotes.product, pattern), like(quotes.id, pattern), like(quotes.scenario, pattern)) : undefined)
    .orderBy(desc(quotes.updatedAt)).limit(100).all();
  return db.select().from(formulas)
    .where(query ? or(like(formulas.name, pattern), like(formulas.scenario, pattern)) : undefined)
    .orderBy(desc(formulas.useCount), desc(formulas.lastUsed), asc(formulas.name)).limit(100).all();
}

export function recommend(scenario: string, db: Store = database().db) {
  const matches = db.select().from(formulas).where(eq(formulas.scenario, scenario.trim()))
    .orderBy(desc(formulas.useCount), desc(formulas.lastUsed), desc(formulas.createdAt)).limit(5).all();
  return matches.length ? matches : [{ id: null, name: '默认报价公式', expression: defaultExpression, scenario }];
}

export function summarize(from: string, to: string, db: Store = database().db) {
  if (from > to) throw new Error('开始日期须早于结束日期');
  const today = new Date();
  const date = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
  const filter = sql`${orders.dueDate} BETWEEN ${from} AND ${to}`;
  const late = and(filter, sql`${orders.dueDate} < ${date} AND ${orders.status} NOT IN ('已交付', '已取消')`);
  return {
    from, to, today: date, dateField: '交期',
    byStatus: db.select({ status: orders.status, count: sql`count(*)`.mapWith(Number), units: sql`sum(${orders.quantity})`.mapWith(Number) })
      .from(orders).where(filter).groupBy(orders.status).all(),
    overdueCount: db.select({ count: sql`count(*)`.mapWith(Number) }).from(orders).where(late).get()?.count ?? 0,
    overdue: db.select().from(orders).where(late).orderBy(asc(orders.dueDate)).limit(30).all(),
  };
}

function readTarget(entity: Entity, id: string, db: Store) {
  if (entity === 'orders') return db.select().from(orders).where(eq(orders.id, id)).get();
  if (entity === 'quotes') return db.select().from(quotes).where(eq(quotes.id, id)).get();
  return db.select().from(formulas).where(eq(formulas.id, id)).get();
}

export function mutate(entity: Entity, operation: Operation, input: unknown, id?: string, revision?: number, db: Store = database().db) {
  return db.transaction((tx) => {
    const existing = id ? readTarget(entity, id, tx) : undefined;
    if (operation !== 'create') {
      if (!existing) throw new RequestError('记录不存在', 404);
      if (existing.revision !== revision) throw new RequestError('记录已变更，请刷新后重试', 409);
    }
    if (operation === 'delete' && id) {
      if (entity === 'orders') tx.delete(orders).where(eq(orders.id, id)).run();
      if (entity === 'quotes') tx.delete(quotes).where(eq(quotes.id, id)).run();
      if (entity === 'formulas') throw new RequestError('公式版本保留用于历史复算', 400);
      return { id };
    }
    const identity = existing ? {
      id: existing.id, createdAt: existing.createdAt, updatedAt: Date.now(), revision: existing.revision + 1,
    } : stamp();

    if (entity === 'orders') {
      const row = { ...identity, ...orderInput.parse(input) };
      return tx.insert(orders).values(row).onConflictDoUpdate({ target: orders.id, set: row }).returning().get();
    }
    if (entity === 'formulas') {
      if (operation !== 'create') throw new RequestError('请将调整保存为新的公式版本', 400);
      const row = { ...identity, ...formulaInput.parse(input) };
      parseFormula(row.expression);
      return tx.insert(formulas).values(row).returning().get();
    }
    const values = quoteInput.parse(input);
    const previous = id ? tx.select().from(quotes).where(eq(quotes.id, id)).get() : undefined;
    const expression = previous && previous.formulaId === values.formulaId
      ? previous.expression : getFormula(values.formulaId, tx).expression;
    const parsed = parseFormula(expression);
    const cents = parsed.calculate(values.parameters);
    const parameters = Object.fromEntries(parsed.variables.map((key) => [key, values.parameters[key]]));
    const row = { ...identity, ...values, parameters, expression, cents, currency: previous?.currency ?? currency };
    const result = tx.insert(quotes).values(row).onConflictDoUpdate({ target: quotes.id, set: row }).returning().get();
    tx.insert(quoteSnapshots).values({ ...stamp(), quoteId: row.id, quoteRevision: row.revision,
      formulaId: row.formulaId, status: row.status, expression: row.expression, parameters: row.parameters, cents: row.cents, currency: row.currency,
    }).run();
    const previousIssue = row.formulaId && row.status === '已报价' && tx.select({ id: quoteSnapshots.id })
      .from(quoteSnapshots).where(and(
        eq(quoteSnapshots.quoteId, row.id), eq(quoteSnapshots.formulaId, row.formulaId),
        lt(quoteSnapshots.quoteRevision, row.revision), eq(quoteSnapshots.status, '已报价'),
      )).get();
    if (row.formulaId && row.status === '已报价' && !previousIssue) {
      tx.update(formulas).set({ useCount: sql`${formulas.useCount} + 1`, lastUsed: Date.now() }).where(eq(formulas.id, row.formulaId)).run();
    }
    return result;
  });
}

export function createConversation(db: Store = database().db) {
  return db.insert(conversations).values({ ...stamp(), title: '新会话' }).returning().get();
}

export function requireConversation(id: string, db: Store = database().db) {
  const row = db.select().from(conversations).where(eq(conversations.id, id)).get();
  if (!row) throw new RequestError('会话不存在', 404);
  return row;
}

export function addMessage(conversationId: string, role: 'user' | 'assistant', text: string, draftId?: string, db: Store = database().db) {
  return db.transaction((tx) => {
    const row = requireConversation(conversationId, tx);
    const updated = Date.now();
    tx.update(conversations).set({ updatedAt: updated,
      title: role === 'user' && row.title === '新会话' ? text.trim().slice(0, 28) : row.title,
    }).where(eq(conversations.id, conversationId)).run();
    return tx.insert(messages).values({ conversationId, role, text, draftId, createdAt: updated }).returning().get();
  });
}

export function history(id: string, db: Store = database().db) {
  requireConversation(id, db);
  return {
    messages: db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.id)).all(),
    drafts: db.select().from(drafts).where(eq(drafts.conversationId, id)).all(),
  };
}

export function createDraft(conversationId: string, entity: Entity, operation: Operation, values: Record<string, unknown>, id?: string, db: Store = database().db) {
  return db.transaction((tx) => {
    requireConversation(conversationId, tx);
    const row = id ? readTarget(entity, id, tx) : undefined;
    if (operation !== 'create' && !row) throw new RequestError('记录不存在，请先查询', 404);
    if (entity === 'formulas' && operation !== 'create') throw new RequestError('请创建新的公式版本', 400);
    const draft = tx.insert(drafts).values({ ...stamp(), conversationId, entity, operation, targetId: id,
      targetRevision: row?.revision, values: { ...row, ...values },
    }).returning().get();
    const message = addMessage(conversationId, 'assistant', operation === 'delete' ? '请确认要删除的记录。' : '请检查并补齐表单后提交。', draft.id, tx);
    return { ...draft, messageId: message.id };
  });
}

export function submitDraft(conversationId: string, id: string, values: Record<string, unknown>, db: Store = database().db) {
  return db.transaction((tx) => {
    const draft = tx.select().from(drafts).where(and(eq(drafts.id, id), eq(drafts.conversationId, conversationId))).get();
    if (!draft) throw new RequestError('草稿不存在', 404);
    if (draft.resultId) return { id: draft.resultId, replayed: true };
    const result = mutate(entities.parse(draft.entity), operations.parse(draft.operation), { ...draft.values, ...values },
      draft.targetId ?? undefined, draft.targetRevision ?? undefined, tx);
    tx.update(drafts).set({ resultId: result.id, updatedAt: Date.now() }).where(eq(drafts.id, id)).run();
    addMessage(conversationId, 'assistant', '已完成。记录编号：' + result.id, undefined, tx);
    return { id: result.id, replayed: false };
  });
}
