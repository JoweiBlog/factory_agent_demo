import './env';
import { openStore } from '../src/server/db';
openStore().sqlite.close();
console.log('数据库迁移完成');
