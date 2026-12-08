const originalFetch = globalThis.fetch;
globalThis.fetch = function fixtureFetch(input, init) {
  if (String(input) !== 'https://api.deepseek.com/chat/completions') return originalFetch(input, init);
  const { messages } = JSON.parse(init.body);
  const last = messages.at(-1);
  let delta;
  if (last.role === 'tool') {
    const result = JSON.parse(last.content);
    delta = { content: Array.isArray(result)
      ? result.map((row) => row.customer + '的订单数量为 ' + row.quantity).join('；')
      : '请提交订单表单。' };
  } else if (last.content.startsWith('查询')) {
    delta = { tool_calls: [{ index: 0, id: 'fixture-search', function: {
      name: 'search_records', arguments: JSON.stringify({ entity: 'orders', query: '联调客户' }),
    } }] };
  } else {
    delta = { tool_calls: [{ index: 0, id: 'fixture-order', function: {
        name: 'prepare_change', arguments: JSON.stringify({
          entity: 'orders', operation: 'create', values: { customer: '联调客户', product: '演示工件', quantity: 500 },
        }),
      } }] };
  }
  return Promise.resolve(new Response(
    'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
};
