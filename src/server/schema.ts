import { integer, sqliteTable, text, index } from 'drizzle-orm/sqlite-core';

const identity = () => ({
  id: text().primaryKey(),
  createdAt: integer().notNull(),
  updatedAt: integer().notNull(),
  revision: integer().notNull().default(1),
});

export const orders = sqliteTable('orders', {
  ...identity(),
  customer: text().notNull(),
  product: text().notNull(),
  quantity: integer().notNull(),
  dueDate: text().notNull(),
  status: text().notNull(),
  notes: text().notNull(),
});

export const formulas = sqliteTable('formulas', {
  ...identity(),
  name: text().notNull(),
  scenario: text().notNull(),
  expression: text().notNull(),
  useCount: integer().notNull().default(0),
  lastUsed: integer().notNull().default(0),
});

export const quotes = sqliteTable('quotes', {
  ...identity(),
  customer: text().notNull(),
  product: text().notNull(),
  scenario: text().notNull(),
  formulaId: text().references(() => formulas.id),
  expression: text().notNull(),
  parameters: text({ mode: 'json' }).$type<Record<string, string>>().notNull(),
  cents: integer().notNull(),
  currency: text().notNull(),
  status: text().notNull(),
  notes: text().notNull(),
});

export const quoteSnapshots = sqliteTable('quote_snapshots', {
  ...identity(),
  quoteId: text().notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  quoteRevision: integer().notNull(),
  status: text().notNull(),
  formulaId: text(),
  expression: text().notNull(),
  parameters: text({ mode: 'json' }).$type<Record<string, string>>().notNull(),
  cents: integer().notNull(),
  currency: text().notNull(),
}, (table) => [index('quote_snapshots_quote').on(table.quoteId, table.quoteRevision)]);

export const conversations = sqliteTable('conversations', {
  ...identity(),
  title: text().notNull(),
});

export const messages = sqliteTable('messages', {
  id: integer().primaryKey({ autoIncrement: true }),
  conversationId: text().notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  role: text().notNull(),
  text: text().notNull(),
  draftId: text(),
  createdAt: integer().notNull(),
}, (table) => [index('messages_conversation').on(table.conversationId, table.id)]);

export const drafts = sqliteTable('drafts', {
  ...identity(),
  conversationId: text().notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  entity: text().notNull(),
  operation: text().notNull(),
  targetId: text(),
  targetRevision: integer(),
  values: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  resultId: text(),
});
