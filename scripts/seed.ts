import './env';
import { eq } from 'drizzle-orm';
import { database } from '../src/server/db';
import { orders } from '../src/server/schema';
import { mutate } from '../src/server/services';

const { db, sqlite } = database();
const customer = '示例客户';
if (!db.select().from(orders).where(eq(orders.customer, customer)).get()) {
  db.transaction((tx) => {
    mutate('orders', 'create', { customer, product: '不锈钢件', quantity: 500,
      dueDate: new Date().toISOString().slice(0, 10), notes: '加工费按公斤计价' }, undefined, undefined, tx);
    mutate('formulas', 'create', { name: '按重量计价', scenario: '机加工', expression: '重量 * 每公斤加工费' }, undefined, undefined, tx);
  });
}
sqlite.close();
console.log('示例数据已准备');
