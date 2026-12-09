import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { openStore } from '../../src/server/db';
import { addMessage, createConversation, createDraft } from '../../src/server/services';

test('admin and agent share persisted orders; quote CRUD calculates money', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '订单管理' })).toBeVisible();
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  await chat.getByRole('button', { name: '新会话' }).click();
  await expect(chat.getByLabel('会话', { exact: true }).locator('option:checked')).toHaveText('新会话');
  await chat.getByRole('textbox', { name: '聊天消息' }).fill('帮我创建一个订单');
  await chat.getByRole('button', { name: '发送' }).click();
  await expect(chat.getByText('请填写订单表单，然后确认保存。')).toBeVisible();
  await page.reload();
  await expect(chat.getByLabel('客户')).toHaveValue('');
  await chat.getByLabel('客户').fill('联调客户');
  await chat.getByLabel('产品').fill('演示工件');
  await chat.getByLabel('数量').fill('500');
  await chat.getByLabel('交期').fill('2027-01-01');
  await page.reload();
  await expect(chat.getByLabel('交期')).toHaveValue('2027-01-01');
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByText('已提交')).toBeVisible();
  const order = page.getByRole('row').filter({ hasText: '联调客户' });
  await expect(order).toContainText('500');
  await order.getByRole('button', { name: '查看 / 编辑' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('数量').fill('600');
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(order).toContainText('600');

  await page.getByRole('button', { name: '报价单管理' }).click();
  await page.getByRole('button', { name: '新建报价单' }).click();
  await dialog.getByLabel('客户').fill('联调客户');
  await dialog.getByLabel('产品').fill('演示工件');
  await dialog.getByLabel('报价场景').fill('加工');
  for (const [name, value] of Object.entries({ 材料单价: '10', 用量: '2', 加工费: '5', 加价率: '0.2' })) {
    await dialog.getByLabel(name).fill(value);
  }
  await dialog.getByRole('button', { name: '试算' }).click();
  await expect(dialog.getByRole('status')).toContainText('30.00');
  await dialog.getByRole('button', { name: '确认保存' }).click();
  const quote = page.getByRole('row').filter({ hasText: '联调客户' });
  await expect(quote).toContainText('30.00');
  await quote.getByRole('button', { name: '查看 / 编辑' }).click();
  await dialog.getByLabel('加工费').fill('10');
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(quote).toContainText('36.00');
  await quote.getByRole('button', { name: '删除' }).click();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await expect(quote).toHaveCount(0);

  await chat.getByRole('button', { name: '新会话' }).click();
  await expect(chat.getByText('请填写订单表单，然后确认保存。')).toHaveCount(0);
  await chat.getByRole('textbox', { name: '聊天消息' }).fill('查询联调客户的订单');
  await chat.getByRole('button', { name: '发送' }).click();
  await expect(chat.getByText('联调客户的订单数量为 600')).toBeVisible();
  await page.getByRole('button', { name: '订单管理' }).click();
  await order.getByRole('button', { name: '删除' }).click();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await expect(order).toHaveCount(0);

  const foreign = await request.post('/api/conversations', { headers: { Origin: 'https://other.example' }, data: {} });
  expect(foreign.status()).toBe(403);
});

test('sending again interrupts the old upstream reply and saves only the latest answer', async ({ page }) => {
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  await chat.getByRole('button', { name: '新会话' }).click();
  await expect(chat.getByLabel('会话', { exact: true }).locator('option:checked')).toHaveText('新会话');
  const input = chat.getByRole('textbox', { name: '聊天消息' });
  await input.fill('测试慢回复');
  await input.press('Enter');
  await expect(chat.getByText('正在生成旧回复')).toBeVisible();
  await input.fill('发送替换消息');
  await chat.getByRole('button', { name: '发送' }).click();
  await expect(chat.getByText('收到最新消息')).toBeVisible();
  await expect(chat.getByText('正在生成旧回复')).toHaveCount(0);
  await page.reload();
  await expect(chat.getByText('发送替换消息')).toBeVisible();
  await expect(chat.getByText('收到最新消息')).toBeVisible();
  await expect(chat.getByText('正在生成旧回复')).toHaveCount(0);
});

test('loads 20 at a time, anchors older pages, and virtualizes a long conversation', async ({ page, request }) => {
  const store = openStore(join(process.env.FACTORY_TEST_DB_DIR!, 'e2e.sqlite'));
  let conversationId: string;
  try {
    conversationId = createConversation(store.db).id;
    store.db.transaction((tx) => {
      for (let index = 1; index <= 1_000; index++) {
        addMessage(conversationId, 'user', '历史消息 ' + index + '\n第二行用于测量滚动位置', undefined, tx);
      }
      createDraft(conversationId, 'orders', 'create', {}, undefined, tx);
    });
  } finally {
    store.sqlite.close();
  }

  const response = await request.get('/api/history?id=' + conversationId);
  const initial = await response.json();
  expect(initial.messages).toHaveLength(20);
  expect(initial.messages[0].text).toContain('历史消息 982');
  expect(initial.drafts).toHaveLength(1);
  const previous = await request.get('/api/history?id=' + conversationId + '&before=' + initial.nextBefore);
  const older = await previous.json();
  expect(older.messages).toHaveLength(20);
  expect(older.messages.at(-1).text).toContain('历史消息 981');
  expect(older.drafts).toHaveLength(0);

  await page.addInitScript((id) => localStorage.setItem('factory-conversation', id), conversationId);
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  const scroller = chat.locator('.message-scroller');
  await expect(chat.getByLabel('客户')).toBeVisible();
  await chat.getByLabel('客户').fill('滚动后仍保留');
  await scroller.evaluate((element) => element.scrollTop = element.scrollHeight);
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(29);

  let releasePage!: () => void;
  const holdPage = new Promise<void>((resolve) => { releasePage = resolve; });
  await page.route((url) => url.pathname === '/api/history' && url.searchParams.get('before') === String(initial.nextBefore), async (route) => {
    await holdPage;
    await route.continue();
  });
  try {
    await scroller.evaluate((element) => element.scrollTop = 0);
    const anchor = scroller.locator('[data-message-id="' + initial.messages[0].id + '"]');
    await expect(anchor).toBeVisible();
    const originalY = (await anchor.boundingBox())!.y;
    const olderResponse = page.waitForResponse((item) => new URL(item.url()).searchParams.get('before') === String(initial.nextBefore));
    releasePage();
    await olderResponse;
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
    await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - originalY)).toBeLessThan(5);
    expect(await scroller.locator('[data-message-id]').count()).toBeLessThan(30);
    await expect(chat.getByLabel('客户')).toHaveCount(0);
    await chat.getByRole('textbox', { name: '聊天消息' }).fill('滚动验证');
    await chat.getByRole('button', { name: '发送' }).click();
    await expect.poll(async () => {
      const latest = await request.get('/api/history?id=' + conversationId);
      return (await latest.json()).messages.at(-1)?.text;
    }).toBe('滚动测试回复已完成');
    await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - originalY)).toBeLessThan(5);
    await chat.getByRole('button', { name: '跳到最新' }).click();
    await expect(chat.getByText('滚动测试回复已完成')).toBeVisible();
    await expect(chat.getByLabel('客户')).toHaveValue('滚动后仍保留');
    await chat.getByRole('textbox', { name: '聊天消息' }).fill('底部跟随验证');
    await chat.getByRole('button', { name: '发送' }).click();
    await expect(chat.getByText(/尾部已可见/)).toBeVisible();
    await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(29);
  } finally {
    releasePage();
  }
});

test('renders streamed Markdown and opens a validated order reference', async ({ page, request }) => {
  const order = await request.post('/api/records', { data: {
    entity: 'orders', operation: 'create', values: {
      customer: 'Markdown客户', product: '演示工件', quantity: 8, dueDate: '2027-01-01',
    },
  } });
  expect(order.ok()).toBe(true);
  const record = await order.json();
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  await chat.getByRole('button', { name: '新会话' }).click();
  await expect(chat.getByLabel('会话', { exact: true }).locator('option:checked')).toHaveText('新会话');
  await chat.getByRole('textbox', { name: '聊天消息' }).fill('查询Markdown订单');
  const chatPending = page.waitForResponse((response) => response.url().endsWith('/api/chat'));
  await chat.getByRole('button', { name: '发送' }).click();
  const stream = await chatPending;
  await expect(chat.getByRole('heading', { name: '订单查询结果' })).toBeVisible();
  expect(stream.ok()).toBe(true);
  await expect(chat.locator('strong, [data-streamdown="strong"]').filter({ hasText: '联调订单' })).toBeVisible();
  await expect(chat.getByRole('listitem').getByText('已查到记录')).toBeVisible();
  await expect(chat.getByRole('table')).toContainText('Markdown客户');
  await expect(chat.getByRole('button', { name: '无效订单' })).toHaveCount(0);
  await expect(chat.locator('img')).toHaveCount(0);
  await chat.getByRole('button', { name: '查看 Markdown 订单' }).click();
  const admin = page.getByRole('region', { name: '管理后台' });
  await expect(admin.getByRole('textbox', { name: '搜索' })).toHaveValue(record.id);
  await expect(admin.getByRole('row').filter({ hasText: 'Markdown客户' })).toContainText('演示工件');
  await page.reload();
  await expect(chat.getByRole('button', { name: '查看 Markdown 订单' })).toBeVisible();
});

test('chat quotes with the default formula, remembers adjustments, and ranks saved formulas', async ({ page, request }) => {
  await page.goto('/');
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  const input = chat.getByRole('textbox', { name: '聊天消息' });
  async function startQuote() {
    await chat.getByRole('button', { name: '新会话' }).click();
    await expect(chat.getByLabel('会话', { exact: true }).locator('option:checked')).toHaveText('新会话');
    await input.fill('我想报价');
    await input.press('Enter');
    await expect(chat.getByLabel('产品', { exact: true })).toBeVisible();
  }
  await startQuote();
  await expect(chat.getByText(/本次可用内置默认公式/)).toBeVisible();
  await expect(chat.getByLabel('材料单价', { exact: true })).toBeVisible();
  await chat.getByLabel('客户', { exact: true }).fill('报价客户');
  await chat.getByLabel('产品', { exact: true }).fill('铝制件');
  await chat.getByLabel('报价场景', { exact: true }).fill('机加工');
  await input.fill('把公式改成重量乘以单价');
  await input.press('Enter');
  await expect(chat.getByLabel('公式名称', { exact: true })).toHaveValue('重量计价');
  await expect(chat.getByLabel('公式表达式', { exact: true })).toHaveValue('重量 * 单价');
  await expect(chat.getByRole('button', { name: '确认生成报价单' })).toHaveCount(0);
  await chat.getByRole('button', { name: '确认保存新公式' }).click();
  await expect(chat.getByText(/新公式「重量计价」已保存/)).toBeVisible();
  let response = await request.get('/api/records?entity=quotes&q=' + encodeURIComponent('报价客户'));
  expect((await response.json()).rows).toHaveLength(0);
  response = await request.get('/api/records?entity=formulas');
  const [confirmed] = (await response.json()).rows;
  expect(confirmed).toMatchObject({ name: '重量计价', useCount: 0 });
  await expect(chat.getByLabel('报价公式', { exact: true })).toHaveValue(confirmed.id);
  await expect(chat.getByLabel('客户', { exact: true })).toHaveValue('报价客户');
  await expect(chat.getByLabel('产品', { exact: true })).toHaveValue('铝制件');
  await chat.getByLabel('重量', { exact: true }).fill('3');
  await chat.getByLabel('单价', { exact: true }).fill('12');
  await chat.getByRole('button', { name: '试算' }).click();
  await expect(chat.locator('output')).toContainText('36.00');
  await chat.getByRole('button', { name: '确认生成报价单' }).click();
  await expect(chat.getByText('已提交')).toHaveCount(2);
  const first = await request.get('/api/records?entity=quotes&q=' + encodeURIComponent('报价客户'));
  const [quote] = (await first.json()).rows;
  expect(quote).toMatchObject({ status: '已报价', expression: '重量 * 单价', cents: 3600 });
  const saved = await request.get('/api/records?entity=formulas');
  expect((await saved.json()).rows).toContainEqual(expect.objectContaining({ id: quote.formulaId, useCount: 1 }));

  const competitor = await request.post('/api/records', { data: {
    entity: 'formulas', operation: 'create', values: { name: '计件报价', scenario: '机加工', expression: '件数 * 件价' },
  } });
  expect(competitor.ok()).toBe(true);
  await page.reload();

  await startQuote();
  await expect(chat.getByText(/可用公式已按使用次数排序/)).toBeVisible();
  const choices = chat.getByLabel('报价公式', { exact: true });
  await expect(choices).toHaveValue('');
  await expect(choices.locator('option')).toHaveText([
    '请选择公式', '重量计价 · 机加工 · 重量 * 单价 · 使用 1 次',
    '计件报价 · 机加工 · 件数 * 件价 · 使用 0 次', '内置默认公式（只读） · 使用 0 次',
  ]);
  await expect(chat.getByRole('button', { name: '确认生成报价单' })).toBeDisabled();
  await expect(chat.getByLabel('重量', { exact: true })).toHaveCount(0);
  await choices.selectOption(quote.formulaId);
  await expect(chat.getByLabel('报价场景', { exact: true })).toHaveValue('机加工');
  await expect(chat.getByLabel('重量', { exact: true })).toBeVisible();
  await expect(chat.getByLabel('件数', { exact: true })).toHaveCount(0);
  await chat.getByLabel('报价场景', { exact: true }).fill('新场景');
  await expect(chat.getByLabel('报价公式', { exact: true })).toHaveValue('default');
  await expect(chat.getByLabel('材料单价', { exact: true })).toBeVisible();
  await chat.getByRole('button', { name: '新增自定义公式' }).click();
  await expect(chat.getByLabel('公式表达式', { exact: true })).toHaveValue('');
  await chat.getByLabel('公式名称', { exact: true }).fill('加工计件');
  await chat.getByLabel('公式表达式', { exact: true }).fill('件数 * 件价');
  await chat.getByRole('button', { name: '确认保存新公式' }).click();
  await expect(chat.getByText(/新公式「加工计件」已保存/)).toBeVisible();
  await expect(chat.getByLabel('件数', { exact: true })).toBeVisible();
  const quotes = await request.get('/api/records?entity=quotes');
  expect((await quotes.json()).rows).toHaveLength(1);
});
