import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backup as sqliteBackup } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { consumeCompletion } from '../src/server/agent';
import { parseFormula } from '../src/server/calculation';
import { openStore } from '../src/server/db';
import { quoteSnapshots } from '../src/server/schema';
import { enableIndex, nearest, search, synchronize } from '../src/server/semantic';
import { addMessage, createConversation, createDraft, createQuoteFormulaDraft, defaultFormulaUseCount, history, list, mutate, recommend, submitDraft, summarize } from '../src/server/services';

const order = { customer: '示例', product: '钢件', quantity: 5, dueDate: '2020-01-01', notes: '按重量计价' };

test('formula precedence, exact rounding and invalid inputs', () => {
  const formula = parseFormula('(材料 * 2 + 固定费) / 2 - 折扣');
  assert.deepEqual(formula.variables, ['材料', '固定费', '折扣']);
  assert.equal(formula.calculate({ 材料: '0.1', 固定费: '0.1', 折扣: '0.005' }), 15);
  assert.equal(parseFormula('10 / 2 * 3 + -1').calculate({}), 1400);
  assert.throws(() => parseFormula('1 / 分母').calculate({ 分母: '0' }), /除数/);
  assert.throws(() => parseFormula('材料').calculate({}), /有效参数/);
  assert.throws(() => parseFormula('call(1)'), /公式/);
  assert.throws(() => parseFormula('1 2'), /公式/);
});

test('persistent drafts, confirmation replay, conflicts, summaries and session isolation', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'factory-store-'));
  const path = join(folder, 'test.sqlite');
  let store = openStore(path);
  try {
    const one = createConversation(store.db);
    const two = createConversation(store.db);
    const draft = createDraft(one.id, 'orders', 'create', { ...order, quantity: undefined }, undefined, store.db);
    store.sqlite.close();
    store = openStore(path);
    assert.equal(history(one.id, store.db).drafts[0].id, draft.id);
    assert.throws(() => submitDraft(two.id, draft.id, { quantity: 5 }, store.db), /草稿不存在/);
    assert.throws(() => submitDraft(one.id, draft.id, { quantity: 0 }, store.db));
    assert.equal(list('orders', '', store.db).length, 0);
    const result = submitDraft(one.id, draft.id, { quantity: 5 }, store.db);
    assert.deepEqual(submitDraft(one.id, draft.id, { quantity: 7 }, store.db), { id: result.id, replayed: true });
    assert.equal(list('orders', result.id, store.db).length, 1);
    const report = summarize('2020-01-01', '2020-01-01', store.db);
    assert.equal(report.byStatus[0].units, 5);
    assert.equal(report.overdueCount, 1);
    mutate('orders', 'update', { ...order, status: '已交付' }, result.id, 1, store.db);
    assert.throws(() => mutate('orders', 'delete', {}, result.id, 1, store.db), /记录已变更/);
    assert.equal(summarize('2020-01-01', '2020-01-01', store.db).overdueCount, 0);
    const backupPath = join(folder, 'backup.sqlite');
    await sqliteBackup(store.sqlite, backupPath);
    const backup = openStore(backupPath);
    try { assert.equal(list('orders', result.id, backup.db).length, 1); }
    finally { backup.sqlite.close(); }
    mutate('orders', 'delete', {}, result.id, 2, store.db);
    assert.equal(list('orders', '', store.db).length, 0);
  } finally {
    store.sqlite.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('quote snapshots and formula ranking survive recalculation and reissue', () => {
  const { db, sqlite } = openStore(':memory:');
  try {
    assert.equal(recommend('加工', db)[0].id, null);
    const a = mutate('formulas', 'create', { name: '按重量', scenario: '加工', expression: '重量 * 单价' }, undefined, undefined, db);
    const b = mutate('formulas', 'create', { name: '含运费', scenario: '加工', expression: '重量 * 单价 + 运费' }, undefined, undefined, db);
    const values = { customer: '示例', product: '钢件', scenario: '加工', formulaId: a.id,
      parameters: { 重量: '2.2', 单价: '3.1' }, status: '已报价' };
    const quote = mutate('quotes', 'create', values, undefined, undefined, db);
    mutate('quotes', 'update', { ...values, status: '已取消' }, quote.id, 1, db);
    mutate('quotes', 'update', { ...values, parameters: { 重量: '3', 单价: '3.1' } }, quote.id, 2, db);
    const snapshots = db.select().from(quoteSnapshots).where(eq(quoteSnapshots.quoteId, quote.id)).all();
    assert.deepEqual(snapshots.map((row) => row.cents), [682, 682, 930]);
    assert.equal(recommend('加工', db)[0].id, a.id);
    assert.equal(list('formulas', '按重量', db)[0].id, a.id);
    assert.deepEqual(recommend('加工', db).map((row) => row.id), [a.id, b.id]);
    mutate('quotes', 'delete', {}, quote.id, 3, db);
    assert.equal(list('quotes', '', db).length, 0);
  } finally { sqlite.close(); }
});

test('sqlite-vec extension matches, updates and deletes indexed records', async () => {
  const { sqlite } = openStore(':memory:');
  const vector = (first: boolean) => Float32Array.from({ length: 512 }, (_, index) => index === (first ? 0 : 1) ? 1 : 0);
  try {
    enableIndex(sqlite);
    assert.ok(sqlite.prepare('SELECT vec_version() AS version').get());
    const first = { kind: 'quote', id: 'one', content: '加工费按公斤计价' };
    const second = { kind: 'order', id: 'two', content: '成品发货' };
    await synchronize(sqlite, [first, second], async (texts) => texts.map((text) => vector(text.includes('加工费'))));
    assert.equal(nearest(sqlite, vector(true))[0].record_id, 'one');
    await synchronize(sqlite, [{ ...second, content: '改为按重量收加工费' }], async () => [vector(true)]);
    assert.deepEqual(nearest(sqlite, vector(true)).map((match) => match.record_id), ['two']);
  } finally { sqlite.close(); }
});

test('semantic tool indexes the latest request of the matching conversation', async () => {
  const store = openStore(':memory:');
  try {
    const first = createConversation(store.db);
    const second = createConversation(store.db);
    addMessage(first.id, 'user', '旧消息', undefined, store.db);
    addMessage(first.id, 'user', '加工费按公斤计价', undefined, store.db);
    addMessage(second.id, 'user', '发货地址', undefined, store.db);
    const matches = await search('重量加工费', store, async (texts) => texts.map((text) => {
      const vector = new Float32Array(512);
      vector[text.includes('加工费') ? 0 : 1] = 1;
      return vector;
    }));
    assert.equal(matches[0].record_id, first.id);
    assert.ok(matches[0].content.includes('加工费按公斤计价'));
    assert.equal(matches.find((result) => result.record_id === second.id)?.content, '发货地址 发货地址');
  } finally { store.sqlite.close(); }
});

test('SSE parser combines split UTF-8 text and incremental tool arguments', async () => {
  const encoder = new TextEncoder();
  const events = [
    { content: '收到' },
    { tool_calls: [{ index: 0, id: 'call1', function: { name: 'search_records', arguments: '{"entity":' } }] },
    { tool_calls: [{ index: 0, function: { arguments: '"orders"}' } }] },
  ];
  const bytes = encoder.encode(events.map((delta) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\n\r\n').join('') + 'data: [DONE]\n\n');
  const response = new Response(new ReadableStream({
    start(controller) {
      for (let index = 0; index < bytes.length; index += 3) controller.enqueue(bytes.slice(index, index + 3));
      controller.close();
    },
  }));
  const deltas: string[] = [];
  const result = await consumeCompletion(response, (delta) => deltas.push(delta));
  assert.deepEqual(deltas, ['收到']);
  assert.deepEqual(result.calls, [{ id: 'call1', type: 'function', function: { name: 'search_records', arguments: '{"entity":"orders"}' } }]);
  await assert.rejects(consumeCompletion(new Response('data: {}\n'), () => undefined), /中断/);
});

test('confirms a new formula before resuming and separately submitting the quote', () => {
  const { db, sqlite } = openStore(':memory:');
  try {
    const conversation = createConversation(db);
    const quote = createDraft(conversation.id, 'quotes', 'create', {
      customer: '客户', product: '工件', scenario: '机加工',
    }, undefined, db);
    const formula = createQuoteFormulaDraft(conversation.id, {
      name: '重量计价', expression: '重量 * 单价',
    }, quote.id, db);
    assert.throws(() => submitDraft(conversation.id, quote.id, {
      formulaId: null, parameters: {},
    }, db), /请先确认保存新公式/);
    assert.throws(() => submitDraft(conversation.id, formula.id, { expression: 'foo()' }, db));
    assert.equal(list('formulas', '', db).length, 0);
    assert.equal(list('quotes', '', db).length, 0);

    const confirmed = submitDraft(conversation.id, formula.id, {}, db);
    assert.equal(list('quotes', '', db).length, 0);
    assert.equal(recommend('机加工', db)[0].id, confirmed.id);
    assert.equal(submitDraft(conversation.id, formula.id, {}, db).replayed, true);
    const resumed = history(conversation.id, db).drafts.find((row) => row.id === quote.id);
    assert.equal(resumed?.values.confirmedFormulaId, confirmed.id);
    assert.equal(resumed?.values.pendingFormulaDraftId, undefined);
    assert.equal(resumed?.values.customer, '客户');
    const result = submitDraft(conversation.id, quote.id, {
      formulaId: confirmed.id, parameters: { 重量: '3', 单价: '12' },
    }, db);
    const [issued] = list('quotes', result.id, db);
    assert.ok('cents' in issued && issued.cents === 3600);

    const next = createDraft(conversation.id, 'quotes', 'create', {
      customer: '客户', product: '工件', scenario: '机加工',
      customFormula: { name: '重量计价', expression: '重量 * 单价 + 加工费' },
    }, undefined, db);
    assert.equal(next.entity, 'formulas');
    const second = submitDraft(conversation.id, next.id, {}, db);
    assert.notEqual(second.id, confirmed.id);
    assert.equal(list('quotes', '', db).length, 1);
    assert.equal(recommend('机加工', db)[0].id, confirmed.id);
    assert.equal(defaultFormulaUseCount(db), 0);
  } finally { sqlite.close(); }
});
