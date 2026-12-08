import { expect, test } from '@playwright/test';

test('admin and agent share persisted orders; quote CRUD calculates money', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '订单管理' })).toBeVisible();
  const chat = page.getByRole('complementary', { name: 'Agent 聊天' });
  await chat.getByRole('button', { name: '新会话' }).click();
  await expect(chat.getByLabel('会话', { exact: true }).locator('option:checked')).toHaveText('新会话');
  await chat.getByRole('textbox', { name: '聊天消息' }).fill('帮我创建一个订单');
  await chat.getByRole('button', { name: '发送' }).click();
  await expect(chat.getByText('请提交订单表单。')).toBeVisible();
  await page.reload();
  await expect(chat.getByLabel('客户')).toHaveValue('联调客户');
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
  await expect(chat.getByText('请提交订单表单。')).toHaveCount(0);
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
