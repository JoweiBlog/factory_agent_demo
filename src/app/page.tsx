'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

type Entity = 'orders' | 'quotes' | 'formulas';
type Operation = 'create' | 'update' | 'delete';
type Values = Record<string, unknown>;
type RecordRow = Values & { id: string; revision: number };
type Formula = RecordRow & { name: string; scenario: string; expression: string };
type Conversation = { id: string; title: string };
type Draft = { id: string; entity: Entity; operation: Operation; values: Values; resultId: string | null };
type Message = { id: number; text: string; role: string; draftId: string | null };
type History = { messages: Message[]; drafts: Draft[] };
type EditorState = { entity: Entity; operation: Operation; row?: RecordRow };

const labels = { orders: '订单', quotes: '报价单', formulas: '报价公式' };
const actionLabels = { create: '新建', update: '编辑', delete: '删除' };
const orderStatuses = ['待处理', '生产中', '已交付', '已取消'];
const quoteStatuses = ['草稿', '已报价', '已取消'];
const numberFormat = (value: number, currency: string) => new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency,
}).format(value / 100);
const string = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败';
const emptyHistory: History = { messages: [], drafts: [] };

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

function Editor({ entity, operation, initial, formulas, submit, cancel, draftId }: {
  entity: Entity; operation: Operation; initial: Values; formulas: Formula[]; draftId?: string;
  submit: (values: Values) => Promise<void>; cancel?: () => void;
}) {
  const cacheKey = draftId ? 'factory-draft:' + draftId : '';
  const [saved] = useState(() => {
    if (!cacheKey || typeof window === 'undefined') return null;
    try { return JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as { values: Values; parameters: Record<string, string> } | null; }
    catch { return null; }
  });
  const [values, setValues] = useState<Values>(saved?.values ?? initial);
  const [parameters, setParameters] = useState<Record<string, string>>(
    saved?.parameters ?? (initial.parameters && typeof initial.parameters === 'object'
      ? Object.fromEntries(Object.entries(initial.parameters).map(([key, value]) => [key, string(value)])) : {}),
  );
  const [fields, setFields] = useState<string[]>([]);
  const [estimate, setEstimate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingFormula, setLoadingFormula] = useState(entity === 'quotes' && operation !== 'delete');
  const formulaId = string(values.formulaId) || null;

  useEffect(() => {
    if (!cacheKey) return;
    try { localStorage.setItem(cacheKey, JSON.stringify({ values, parameters })); }
    catch { /* Server draft remains available if storage is disabled or full. */ }
  }, [cacheKey, values, parameters]);

  useEffect(() => {
    if (entity !== 'quotes' || operation === 'delete') return;
    let active = true;
    api<{ variables: string[] }>('preview', { formulaId }).then((result) => {
      if (active) { setFields(result.variables); setLoadingFormula(false); }
    }).catch((problem) => { if (active) setError(errorText(problem)); });
    return () => { active = false; };
  }, [entity, operation, formulaId]);

  function field(key: string, label: string, type = 'text') {
    return <label>{label}<input required type={type} value={string(values[key])} maxLength={key === 'expression' ? 300 : 120}
      min={type === 'number' ? 1 : undefined}
      onChange={(event) => setValues({ ...values, [key]: type === 'number' ? event.target.valueAsNumber || '' : event.target.value })} /></label>;
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await submit(entity === 'quotes' ? { ...values, formulaId, parameters } : values);
      if (cacheKey) {
        try { localStorage.removeItem(cacheKey); } catch { /* Submission already succeeded. */ }
      }
    }
    catch (problem) { setError(errorText(problem)); }
    finally { setBusy(false); }
  }

  async function trial() {
    setEstimate('');
    setError('');
    try {
      const result = await api<{ cents: number; currency: string }>('preview', { formulaId, parameters });
      setEstimate(numberFormat(result.cents, result.currency));
    } catch (problem) { setError(errorText(problem)); }
  }

  return <form className="editor" onSubmit={save}>
    {operation === 'delete' ? <p>删除 {string(initial.customer)} {string(initial.product)} 这条{labels[entity]}记录？</p>
      : <>
        <div className="fields">
          {entity !== 'formulas' && <>{field('customer', '客户')}{field('product', '产品')}</>}
          {entity === 'orders' && <>{field('quantity', '数量', 'number')}{field('dueDate', '交期', 'date')}</>}
          {entity === 'formulas' && field('name', '公式名称')}
          {entity !== 'orders' && field('scenario', '报价场景')}
          {entity === 'formulas' && field('expression', '公式表达式')}
          {entity !== 'formulas' && <label>状态<select value={string(values.status) || (entity === 'quotes' ? '草稿' : '待处理')}
            onChange={(event) => setValues({ ...values, status: event.target.value })}>
            {(entity === 'quotes' ? quoteStatuses : orderStatuses).map((status) => <option key={status}>{status}</option>)}
          </select></label>}
          {entity === 'quotes' && <label>报价公式<select value={formulaId ?? ''}
            onChange={(event) => {
              setEstimate(''); setError(''); setLoadingFormula(true);
              setValues({ ...values, formulaId: event.target.value || null });
            }}>
            <option value="">默认报价公式</option>
            {formulas.map((formula) => <option key={formula.id} value={formula.id}>{formula.name} · {formula.scenario}</option>)}
          </select></label>}
        </div>
        {entity === 'quotes' && <div className="formula">
          <code>{formulas.find((formula) => formula.id === formulaId)?.expression || '(材料单价 * 用量 + 加工费) * (1 + 加价率)'}</code>
          <div className="fields">{fields.map((key) => <label key={key}>{key}<input required inputMode="decimal"
            value={parameters[key] ?? ''} maxLength={40}
            onChange={(event) => { setEstimate(''); setParameters({ ...parameters, [key]: event.target.value }); }} /></label>)}</div>
          <button type="button" onClick={trial} disabled={loadingFormula}>试算</button>
          {estimate && <output>{estimate}</output>}
        </div>}
        {entity !== 'formulas' && <label>备注<textarea value={string(values.notes)} maxLength={2000}
          onChange={(event) => setValues({ ...values, notes: event.target.value })} /></label>}
      </>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      {cancel && <button type="button" onClick={cancel} disabled={busy}>取消</button>}
      <button className={operation === 'delete' ? 'danger' : 'primary'} disabled={busy || loadingFormula}>
        {busy ? '提交中…' : operation === 'delete' ? '确认删除' : '确认保存'}
      </button>
    </div>
  </form>;
}

export default function Page() {
  const [entity, setEntity] = useState<Entity>('orders');
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [query, setQuery] = useState('');
  const [currency, setCurrency] = useState('CNY');
  const [tableError, setTableError] = useState('');
  const [loadingRows, setLoadingRows] = useState(true);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [reload, setReload] = useState(0);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState('');
  const [history, setHistory] = useState<History>(emptyHistory);
  const [prompt, setPrompt] = useState('');
  const [partial, setPartial] = useState('');
  const [chatError, setChatError] = useState('');
  const [sending, setSending] = useState(false);
  const chatEnd = useRef<HTMLDivElement>(null);
  const session = useRef('');
  const historyRequest = useRef(0);
  const editorDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let current = true;
    api<Conversation[]>('conversations').then((items) => {
      if (!current) return;
      setConversations(items);
      const stored = localStorage.getItem('factory-conversation');
      const initial = items.find((item) => item.id === stored)?.id || items[0]?.id;
      if (initial && !session.current) { session.current = initial; setActive(initial); }
    }).catch((error) => { if (current) setChatError(errorText(error)); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    api<{ rows: RecordRow[]; currency: string }>('records?entity=' + entity + '&q=' + encodeURIComponent(query)).then((result) => {
      if (current) { setRows(result.rows); setCurrency(result.currency); setTableError(''); setLoadingRows(false); }
    }).catch((error) => { if (current) { setTableError(errorText(error)); setLoadingRows(false); } });
    return () => { current = false; };
  }, [entity, query, reload]);

  useEffect(() => {
    let current = true;
    api<{ rows: Formula[] }>('records?entity=formulas').then((result) => {
      if (current) setFormulas(result.rows);
    }).catch((error) => { if (current) setTableError(errorText(error)); });
    return () => { current = false; };
  }, [reload]);

  async function refreshHistory(id: string, options: { finishStream?: boolean; throughId?: number } = {}) {
    const request = ++historyRequest.current;
    const result = await api<History>('history?id=' + id);
    if (session.current === id && historyRequest.current === request) {
      const throughId = options.throughId;
      setHistory(throughId === undefined ? result : { ...result, messages: result.messages.filter((message) => message.id <= throughId) });
      if (options.finishStream) setPartial('');
    }
  }

  useEffect(() => {
    if (!active) return;
    localStorage.setItem('factory-conversation', active);
    void refreshHistory(active).catch((error) => { if (session.current === active) setChatError(errorText(error)); });
  }, [active]);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [history.messages.length, partial]);

  useEffect(() => {
    if (editor && !editorDialog.current?.open) editorDialog.current?.showModal();
    if (!editor && editorDialog.current?.open) editorDialog.current.close();
  }, [editor]);

  function selectConversation(id: string) {
    if (session.current === id) return;
    session.current = id;
    setHistory(emptyHistory);
    setChatError('');
    setActive(id);
  }

  async function newConversation() {
    const row = await api<Conversation>('conversations', {});
    setConversations((items) => [row, ...items]);
    selectConversation(row.id);
    return row.id;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim() || sending) return;
    setSending(true);
    setChatError('');
    setPartial('');
    try {
      const id = session.current || await newConversation();
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, prompt }) });
      if (!response.ok || !response.body) throw new Error('聊天请求失败');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      let finished = false;
      try {
        while (!finished) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const item = JSON.parse(line) as { type: string; delta?: string; message?: string; throughId?: number };
            if (item.type === 'error') throw new Error(item.message);
            if (item.type === 'refresh') {
              setPrompt('');
              await refreshHistory(id, { throughId: item.throughId });
            }
            if (item.type === 'text') setPartial((text) => text + (item.delta ?? ''));
            if (item.type === 'done') finished = true;
          }
        }
        if (!finished) throw new Error('聊天连接已中断');
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        await refreshHistory(id, { finishStream: true });
      }
      setPrompt('');
      setConversations(await api<Conversation[]>('conversations'));
    } catch (error) { setChatError(errorText(error)); }
    finally { setPartial(''); setSending(false); }
  }

  async function saveRecord(values: Values) {
    if (!editor) return;
    await api('records', { entity: editor.entity, operation: editor.operation,
      id: editor.row?.id, revision: editor.row?.revision, values });
    setEditor(null);
    setReload((value) => value + 1);
  }

  return <main className="workspace">
    <section className="admin" aria-label="管理后台">
      <header className="brand"><span aria-hidden="true">▦</span> 工厂管理台</header>
      <nav aria-label="管理页面">
        {(Object.keys(labels) as Entity[]).map((tab) => <button key={tab} aria-current={entity === tab ? 'page' : undefined}
          onClick={() => { if (entity !== tab) { setEntity(tab); setLoadingRows(true); setQuery(''); } }}>
          {labels[tab]}管理
        </button>)}
      </nav>
      <div className="content">
        <div className="section-heading"><h1>{labels[entity]}管理</h1>
          <button className="primary" onClick={() => setEditor({ entity, operation: 'create' })}>＋ 新建{labels[entity]}</button>
        </div>
        <label className="search">搜索<input placeholder={entity === 'formulas' ? '名称或场景' : '客户、产品或编号'}
          value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        {tableError && <p className="error" role="alert">{tableError}</p>}
        <div className="table-wrap"><table>
          <thead><tr>{(entity === 'orders' ? ['客户 / 产品', '数量', '交期', '状态']
            : entity === 'quotes' ? ['客户 / 产品', '场景', '金额', '状态'] : ['名称', '场景', '公式', '使用次数'])
            .map((header) => <th key={header}>{header}</th>)}<th>操作</th></tr></thead>
          <tbody>{!loadingRows && rows.map((row) => <tr key={row.id}>
            {entity === 'formulas' ? <>
              <td>{string(row.name)}</td><td>{string(row.scenario)}</td><td><code>{string(row.expression)}</code></td><td>{string(row.useCount)}</td>
            </> : <>
              <td><strong>{string(row.customer)}</strong><small>{string(row.product)}</small></td>
              <td>{string(entity === 'orders' ? row.quantity : row.scenario)}</td>
              <td>{entity === 'orders' ? string(row.dueDate) : numberFormat(Number(row.cents), string(row.currency) || currency)}</td>
              <td><span className="status">{string(row.status)}</span></td>
            </>}
            <td className="row-actions">{entity === 'formulas'
              ? <button onClick={() => setEditor({ entity, operation: 'create', row })}>新版本</button>
              : <><button onClick={() => setEditor({ entity, operation: 'update', row })}>查看 / 编辑</button>
                <button onClick={() => setEditor({ entity, operation: 'delete', row })}>删除</button></>}</td>
          </tr>)}</tbody>
        </table>
        {!tableError && (loadingRows || !rows.length) && <p className="empty">{loadingRows ? '正在加载…' : '暂无记录'}</p>}</div>
      </div>
    </section>
    <aside className="chat" aria-label="Agent 聊天">
      <header><div><h2>工厂助手</h2><small>DeepSeek</small></div>
        <button disabled={sending} onClick={() => void newConversation().catch((error) => setChatError(errorText(error)))}>＋ 新会话</button>
      </header>
      <label className="sessions">会话<select aria-label="会话" value={active} disabled={sending} onChange={(event) => selectConversation(event.target.value)}>
        <option value="" disabled>选择会话</option>
        {conversations.map((conversation) => <option key={conversation.id} value={conversation.id}>{conversation.title}</option>)}
      </select></label>
      <div className="messages" aria-label="会话消息">
        {!history.messages.length && !partial && <div className="chat-empty">
          <h3>今天想处理什么？</h3>
          {['帮我创建一个订单', '我想做一张报价单', '总结本月交付情况'].map((text) =>
            <button key={text} disabled={sending} onClick={() => setPrompt(text)}>{text}</button>)}
        </div>}
        {history.messages.map((message) => {
          const draft = history.drafts.find((item) => item.id === message.draftId);
          return <article key={message.id} className={'message ' + message.role}>
            <p>{message.text}</p>
            {draft && (draft.resultId ? <small>已提交</small> : <Editor entity={draft.entity} operation={draft.operation} initial={draft.values}
              formulas={formulas} draftId={draft.id} submit={async (values) => {
                await api('draft', { conversationId: active, id: draft.id, values });
                setReload((value) => value + 1);
                await refreshHistory(active);
              }} />)}
          </article>;
        })}
        {partial && <article className="message assistant"><p>{partial}</p></article>}
        {sending && !partial && <p className="muted" role="status">正在处理…</p>}
        <div ref={chatEnd} />
      </div>
      <form className="composer" onSubmit={send}>
        {chatError && <p className="error" role="alert">{chatError}</p>}
        <label className="sr-only" htmlFor="prompt">聊天消息</label>
        <textarea id="prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)}
          placeholder="输入订单或报价需求…" maxLength={4000} rows={2} disabled={sending}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button type="submit" className="primary" disabled={sending || !prompt.trim()}>发送</button>
      </form>
    </aside>
    <dialog ref={editorDialog} onCancel={() => setEditor(null)} aria-labelledby="editor-title">
      {editor && <><h2 id="editor-title">{actionLabels[editor.operation]}{labels[editor.entity]}</h2>
        {editor.row && editor.operation !== 'create' && <p className="muted record-id">编号 {editor.row.id}</p>}
        <Editor entity={editor.entity} operation={editor.operation} initial={editor.row || {}} formulas={formulas}
          submit={saveRecord} cancel={() => setEditor(null)} /></>}
    </dialog>
  </main>;
}
