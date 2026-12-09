const originalFetch = globalThis.fetch;
let previousReplyAborted;

function event(delta) {
  return 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
}
globalThis.fetch = function fixtureFetch(input, init) {
  if (String(input) !== 'https://api.deepseek.com/chat/completions') return originalFetch(input, init);
  const { messages } = JSON.parse(init.body);
  const last = messages.at(-1);
  if (last.content === '测试慢回复') {
    const encoder = new TextEncoder();
    previousReplyAborted = new Promise((resolve) => {
      init.signal.addEventListener('abort', () => resolve(true), { once: true });
    });
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(event({ content: '正在生成旧回复' })));
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
      },
    })));
  }
  if (last.content === '底部跟随验证') {
    const encoder = new TextEncoder();
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(event({ content: '底部跟随开始' })));
        setTimeout(() => controller.enqueue(encoder.encode(event({ content: '\n跟随测试内容'.repeat(45) + '\n尾部已可见' }))), 200);
        setTimeout(() => {
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        }, 1100);
      },
    })));
  }
  if (last.content === '滚动验证') {
    const encoder = new TextEncoder();
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(event({ content: '滚动测试回复' })));
        setTimeout(() => {
          controller.enqueue(encoder.encode(event({ content: '已完成' }) + 'data: [DONE]\n\n'));
          controller.close();
        }, 300);
      },
    })));
  }
  if (last.content === '发送替换消息') {
    return Promise.race([previousReplyAborted, new Promise((resolve) => setTimeout(() => resolve(false), 3000))])
      .then((aborted) => new Response(event({ content: aborted ? '收到最新消息' : '旧请求仍在运行' }) + 'data: [DONE]\n\n'));
  }

  if (last.role === 'tool' && messages.some((message) => message.role === 'user' && message.content === '查询Markdown订单')) {
    const [order] = JSON.parse(last.content);
    const encoder = new TextEncoder();
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(event({ content: '### 订单查询结果\n\n**联调' })));
        setTimeout(() => {
          const summary = '订单**\n\n- 已查到记录\n\n| 客户 | 数量 |\n| --- | --- |\n| Markdown客户 | 8 |\n\n';
          const widgets = '<order-ref order-id="' + order.id + '" label="查看 Markdown 订单"></order-ref> '
            + '<order-ref order-id="bad" label="无效订单"></order-ref>\n\n![外链图片](https://example.invalid/image.png)';
          controller.enqueue(encoder.encode(event({ content: summary + widgets }) + 'data: [DONE]\n\n'));
          controller.close();
        }, 600);
      },
    })));
  }

  let delta;
  if (last.role === 'tool') {
    const result = JSON.parse(last.content);
    delta = { content: Array.isArray(result)
      ? result.map((row) => row.customer + '的订单数量为 ' + row.quantity).join('；')
      : '请提交订单表单。' };
  } else if (last.content === '把公式改成重量乘以单价') {
    delta = { tool_calls: [{ index: 0, id: 'fixture-quote-formula', function: {
      name: 'prepare_change', arguments: JSON.stringify({
        entity: 'formulas', operation: 'create', values: { name: '重量计价', scenario: '机加工', expression: '重量 * 单价' },
      }),
    } }] };
  } else if (last.content.startsWith('查询')) {
    delta = { tool_calls: [{ index: 0, id: 'fixture-search', function: {
      name: 'search_records', arguments: JSON.stringify({ entity: 'orders', query: last.content === '查询Markdown订单' ? 'Markdown客户' : '联调客户' }),
    } }] };
  } else {
    delta = { tool_calls: [{ index: 0, id: 'fixture-order', function: {
        name: 'prepare_change', arguments: JSON.stringify({
          entity: 'orders', operation: 'create', values: { customer: '联调客户', product: '演示工件', quantity: 500 },
        }),
      } }] };
  }
  return Promise.resolve(new Response(
    event(delta) + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
};
