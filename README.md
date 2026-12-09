# factory_agent_demo

本地运行的订单与报价管理工具。桌面界面左侧是订单和报价单后台，右侧是 DeepSeek Agent 和多会话列表。单用户、免登录，全部业务数据保存在本机。订单来自手工录入和聊天建单。

## 本地运行约定

- 应用使用 Next.js App Router、TypeScript 和 Node.js，监听 `127.0.0.1:3000`。
- SQLite 使用 Node.js 自带的 `node:sqlite` 驱动，Drizzle 管理 schema 和迁移。默认数据库路径为 `./data/factory.sqlite`，开启 WAL、外键检查和写锁等待。
- 本地服务端从 `.env.local` 读取 `DATABASE_PATH`、`DEEPSEEK_API_KEY` 和 `DEEPSEEK_MODEL`。默认模型为 `deepseek-flash`。真实密钥只保存在本机，通过服务端向 DeepSeek 发起请求。业务数据库和可选 BGE 向量化在本机运行，聊天及生成回复所需的工具结果会发给 DeepSeek API。
- 初始化时先加入忽略规则，覆盖 `.env`、`.env.*`、`data/` 和数据库备份目录。单独放行仅包含空密钥的 `.env.example`。所有业务样例使用虚构数据。
- 种子脚本用于独立演示库，数据库备份使用 SQLite 在线备份 API。

## 本地启动

需要 Node.js 22.16 或更高版本。首次运行，在 PowerShell 执行：

```powershell
npm.cmd ci
Copy-Item .env.example .env.local
npm.cmd run db:migrate
npm.cmd run dev
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。需要聊天时，把 DeepSeek 密钥填入本机 `.env.local` 并重启。订单与报价后台可直接使用。应用默认使用人民币，`APP_CURRENCY` 应在首次使用前设置。可用 `npm.cmd run db:seed` 在演示库写入虚构数据。备份用 `npm.cmd run db:backup`，恢复时先把备份复制到新的数据文件，再将 `DATABASE_PATH` 指向副本并重启。

本地生产模式使用 `npm.cmd run build` 和 `npm.cmd start`。持续使用时保留 `data/` 目录，或把 `DATABASE_PATH` 指向本机的数据目录。

### 可选语义检索

在另一终端启动本地模型服务。首次运行会下载 BGE 模型文件。

```powershell
py -m venv data/embedding-venv
.\data\embedding-venv\Scripts\python.exe -m pip install -r scripts/requirements-embedding.txt
.\data\embedding-venv\Scripts\python.exe scripts/embedding.py
```

在 `.env.local` 设置 `ENABLE_SEMANTIC_SEARCH=1` 并重启 Web 服务。首次语义查询会建立向量索引，之后按内容哈希更新。发送“查找以公斤计加工费的报价”等请求时，可由 Agent 调用检索工具。检索文本在本地向量化，作为聊天工具结果的命中记录会随本轮对话交给 DeepSeek。

## 实施流程

| 顺序 | 实施内容 | 完成条件 |
| --- | --- | --- |
| 1 | 初始化应用、左右分栏、SQLite 连接和迁移。建立订单、报价单、报价快照、公式版本、会话、消息和操作草稿表。 | 空库可迁移。重启后历史数据可读。开发和测试使用独立数据库。 |
| 2 | 完成左侧订单和报价单 CRUD。应用层集中校验字段、状态和关联记录。报价表单选择公式、填写变量、试算并保存。 | 两个管理页可独立完成增删改查。公式版本、输入值和计算明细随报价保存。 |
| 3 | 连接 DeepSeek 流式聊天和工具调用。实现会话切换、订单与报价查询、聊天表单以及结果卡片。 | 未填字段由服务端定义。Agent 可创建草稿，用户确认后调用与管理页相同的业务服务。写入成功后刷新左侧列表。 |
| 4 | 完成公式记忆和订单汇总。Agent 将自然语言公式变成可预览草稿。按场景匹配，使用次数降序，最近使用时间用于打破并列。 | 无匹配公式时先展示默认公式。确认保存调整后可跨会话复用；只有成功出单才增加使用次数。汇总由 SQL 计算指标，DeepSeek 根据结果说明并给出建议。 |
| 5 | 接入本地 BGE 和 sqlite-vec。用同一款 `BAAI/bge-small-zh-v1.5` 模型为记录与查询生成 512 维向量。在同一 SQLite 连接加载扩展，使用手写迁移创建 `vec0` 表。 | 首批索引报价场景、订单备注和最近的会话请求。通过来源 ID、内容哈希和模型版本管理回填、更新与删除。检索返回原始记录作为依据。 |

动态公式支持变量、括号和四则运算。服务端解析受限表达式并执行十进制计算，明确变量单位、计算精度和单币种舍入规则。模型给出的公式和变量先校验，再提供试算；确认后生成不可变版本。报价编辑需要重新计价时保存新的计算快照。

聊天提交通过服务端草稿 ID 和幂等键关联待办操作。事务中完成写入和记录结果，重复提交返回同一结果。修改和删除展示目标记录与影响，提交时校验记录版本。网络中断后可凭草稿和提交状态恢复。

## 扩展聊天组件

Agent 回复通过 Streamdown 增量渲染。要插入业务组件，在 `src/app/agent-markdown.tsx` 注册 React 组件和允许的标签、属性，再在 `src/server/agent.ts` 约定模型何时输出该标签。组件应自行校验属性。订单引用可以用真实订单 UUID 打开后台筛选结果，订单写入仍由现有表单确认。

```html
<order-ref order-id="订单 UUID" label="查看订单"></order-ref>
```

## 验证流程

```powershell
npm.cmd run typecheck
npm test
npx.cmd playwright install chromium
npm.cmd run test:e2e
npm.cmd run build
```

Windows 已有 Edge 时，也可以先设置 `$env:PLAYWRIGHT_CHANNEL='msedge'`。浏览器测试使用临时数据库与模拟 DeepSeek 流式响应。真实 API 联调从本机部署发起，使用自己的 DeepSeek Key。

| 验证项 | 操作与预期结果 |
| --- | --- |
| 启动与数据持久化 | 在临时目录创建空库，执行迁移两次，再用演示数据启动应用。重启进程后订单、报价、会话和未提交草稿仍可打开。 |
| 后台 CRUD | 分别在订单与报价单页面新建、查询、修改、删除一条记录。验证空字段、无效状态和关联约束均返回明确错误。 |
| 跨入口写入 | 在聊天输入“给 A 客户建一笔 500 件 X 的订单”，补齐字段并确认。左侧查到同一订单号，后台修改后从新会话查到更新结果。连续提交同一草稿只产生一笔订单。 |
| 报价与跨会话记忆 | 用默认公式出单。调整为按重量计费并确认保存，再用新会话发起同场景报价。检查推荐顺序、不同场景回退和历史报价复算。覆盖括号、优先级、小数、除零、缺失变量与舍入边界。 |
| 订单汇总 | 用已知订单数据验证统计区间、数量与逾期明细。聊天报告应显示采用的条件及相关订单，可回到后台查证。 |
| DeepSeek 联调 | 自动验证使用工具调用样例覆盖成功、超时和非法参数。另用本机密钥实测一次流式回复和一次聊天建单。检查浏览器请求、服务端日志和报错都没有密钥。 |
| Git 与备份 | 用 `git check-ignore` 验证 `.env.local`、数据库及其侧文件被忽略，用 `git ls-files` 检查实际跟踪项。备份到临时目录后恢复到另一个数据库路径，验证订单与报价可读取。 |
| 语义检索（阶段 5） | 用 SQLite 执行 `SELECT vec_version()` 验证扩展加载。准备同义查询，如“按重量收加工费”对应“加工费按公斤计价”，检查预期记录进入前 5。再验证编辑、删除后的召回结果，以及模型变更后的全量重建。 |

阶段 1–4 通过后交付本地可用版本。阶段 5 开始前，用真实业务措辞整理一组查询与期望结果，作为后续模型和索引变更的回归样本。
