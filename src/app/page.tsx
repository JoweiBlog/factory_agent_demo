'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { AgentMarkdown } from './agent-markdown';

type Entity = 'orders' | 'quotes' | 'formulas';
type Operation = 'create' | 'update' | 'delete';
type Values = Record<string, unknown>;
type RecordRow = Values & { id: string; revision: number };
type Formula = RecordRow & { name: string; scenario: string; expression: string; useCount: number };
type Conversation = { id: string; title: string };
type Draft = { id: string; entity: Entity; operation: Operation; values: Values; resultId: string | null; targetId: string | null };
type Message = { id: number; text: string; role: string; draftId: string | null };
type History = { messages: Message[]; drafts: Draft[]; nextBefore: number | null };
type LoadedHistory = History & { firstItemIndex: number };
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
const emptyHistory: LoadedHistory = { messages: [], drafts: [], nextBefore: null, firstItemIndex: 1_000_000_000 };
const pendingMessage: Message = { id: 0, role: 'assistant', text: '', draftId: null };

function mergeHistory(current: LoadedHistory, page: History, prepend = false): LoadedHistory {
  if (!current.messages.length) return { ...current, ...page };
  const messages = new Map(current.messages.map((message) => [message.id, message]));
  const drafts = new Map(current.drafts.map((draft) => [draft.id, draft]));
  for (const message of page.messages) messages.set(message.id, message);
  for (const draft of page.drafts) {
    if (!drafts.get(draft.id)?.resultId || draft.resultId) drafts.set(draft.id, draft);
  }
  return {
    messages: [...messages.values()].sort((left, right) => left.id - right.id),
    drafts: [...drafts.values()],
    nextBefore: prepend ? page.nextBefore : current.nextBefore,
    firstItemIndex: current.firstItemIndex - (prepend ? messages.size - current.messages.length : 0),
  };
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

function Editor({ entity, operation, initial, formulas, defaultUseCount, formulaOptionsReady, submit, cancel, draftId, onAddFormula, onFormulaSaved }: {
  entity: Entity; operation: Operation; initial: Values; formulas: Formula[]; defaultUseCount: number; formulaOptionsReady: boolean; draftId?: string;
  submit: (values: Values) => Promise<void>; cancel?: () => void;
  onAddFormula?: (values: Values) => Promise<void>; onFormulaSaved?: () => void;
}) {
  const cacheKey = draftId ? 'factory-draft:' + draftId : '';
  const [saved] = useState(() => {
    if (!cacheKey || typeof window === 'undefined') return null;
    try { return JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as { values: Values; parameters: Record<string, string> } | null; }
    catch { return null; }
  });
  const [values, setValues] = useState<Values>(() => {
    const startingValues = saved?.values ?? initial;
    if (entity !== 'quotes' || operation !== 'create') return startingValues;
    const confirmed = initial.confirmedFormulaId;
    if (confirmed && startingValues.appliedFormulaId !== confirmed) {
      return { ...startingValues, formulaId: confirmed, scenario: initial.scenario, appliedFormulaId: confirmed,
        formulaSelectionConfirmed: true, customFormula: null };
    }
    return { ...startingValues, formulaId: startingValues.formulaSelectionConfirmed ? startingValues.formulaId : undefined,
      customFormula: onAddFormula ? null : startingValues.customFormula };
  });
  const [parameters, setParameters] = useState<Record<string, string>>(
    saved?.parameters ?? (initial.parameters && typeof initial.parameters === 'object'
      ? Object.fromEntries(Object.entries(initial.parameters).map(([key, value]) => [key, string(value)])) : {}),
  );
  const [fields, setFields] = useState<string[]>([]);
  const [formulaExpression, setFormulaExpression] = useState('');
  const [estimate, setEstimate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingFormula, setLoadingFormula] = useState(entity === 'quotes' && operation !== 'delete');
  const scenario = string(values.scenario).trim();
  const formulaOptions = formulas.filter((formula) =>
    !scenario || formula.scenario === scenario || formula.id === values.formulaId);
  const formulaChoice = values.formulaId === null ? 'default' : string(values.formulaId) ||
    (operation === 'create' && (!formulaOptionsReady || formulaOptions.length) ? '' : 'default');
  const formulaId = formulaChoice === 'default' ? null : formulaChoice || null;
  const customFormula = values.customFormula && typeof values.customFormula === 'object'
    ? values.customFormula as { name?: string; expression?: string } : null;
  const editingFormula = customFormula !== null;
  const customExpression = string(customFormula?.expression);

  useEffect(() => {
    if (!cacheKey) return;
    try { localStorage.setItem(cacheKey, JSON.stringify({ values, parameters })); }
    catch { /* Server draft remains available if storage is disabled or full. */ }
  }, [cacheKey, values, parameters]);

  useEffect(() => {
    if (entity !== 'quotes' || operation === 'delete') return;
    let active = true;
    setLoadingFormula(true);
    setEstimate('');
    setError('');
    if (!editingFormula && !formulaChoice) {
      setFields([]);
      setFormulaExpression('');
      return;
    }
    const timer = setTimeout(() => {
      if (editingFormula && !customExpression.trim()) {
        setFields([]);
        return;
      }
      api<{ variables: string[]; expression: string }>('preview', {
        formulaId, expression: editingFormula ? customExpression : undefined,
      }).then((result) => {
        if (!active) return;
        setFields(result.variables);
        setFormulaExpression(result.expression);
        setLoadingFormula(false);
      }).catch((problem) => {
        if (active) {
          setFields([]);
          setError(errorText(problem));
        }
      });
    }, editingFormula ? 250 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [entity, operation, formulaChoice, formulaId, editingFormula, customExpression]);

  function field(key: string, label: string, type = 'text') {
    return <label>{label}<input required type={type} value={string(values[key])} maxLength={key === 'expression' ? 300 : 120}
      min={type === 'number' ? 1 : undefined}
      onChange={(event) => {
        const value = event.target.value;
        if (key === 'scenario' && entity === 'quotes' && operation === 'create' && !editingFormula) {
          setValues({ ...values, scenario: value, formulaId: undefined, formulaSelectionConfirmed: false });
          return;
        }
        setValues({ ...values, [key]: type === 'number' ? event.target.valueAsNumber || '' : value });
      }} /></label>;
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (entity === 'quotes' && operation !== 'delete' && (loadingFormula || (!formulaChoice && !editingFormula))) return;
    setError('');
    setBusy(true);
    try {
      if (entity === 'quotes' && editingFormula) {
        const formula = await api<Formula>('records', { entity: 'formulas', operation: 'create',
          values: { ...customFormula, scenario },
        });
        setValues({ ...values, formulaId: formula.id, formulaSelectionConfirmed: true, customFormula: null });
        onFormulaSaved?.();
        return;
      }
      await submit(entity === 'quotes' ? { ...values, formulaId, parameters } : values);
      if (cacheKey) {
        try { localStorage.removeItem(cacheKey); } catch { /* Submission already succeeded. */ }
      }
    }
    catch (problem) { setError(errorText(problem)); }
    finally { setBusy(false); }
  }

  async function addFormula() {
    if (!onAddFormula) {
      setValues({ ...values, customFormula: editingFormula ? null : { name: '', expression: formulaId ? formulaExpression : '' } });
      return;
    }
    setError('');
    setBusy(true);
    try {
      await onAddFormula({ scenario, expression: formulaId ? formulaExpression : '' });
    } catch (problem) { setError(errorText(problem)); }
    finally { setBusy(false); }
  }

  async function trial() {
    setEstimate('');
    setError('');
    try {
      const result = await api<{ cents: number; currency: string }>('preview', { formulaId, parameters, expression: editingFormula ? customExpression : undefined });
      setEstimate(numberFormat(result.cents, result.currency));
    } catch (problem) { setError(errorText(problem)); }
  }

  return <form className="editor" onSubmit={save}>
    {operation === 'delete' ? <p>删除 {string(initial.customer)} {string(initial.product)} 这条{labels[entity]}记录？</p>
      : <>
        <div className="fields">
          {entity !== 'formulas' && !editingFormula && <>{field('customer', '客户')}{field('product', '产品')}</>}
          {entity === 'orders' && <>{field('quantity', '数量', 'number')}{field('dueDate', '交期', 'date')}</>}
          {entity === 'formulas' && field('name', '公式名称')}
          {entity !== 'orders' && field('scenario', '报价场景')}
          {entity === 'formulas' && field('expression', '公式表达式')}
          {entity !== 'formulas' && !editingFormula && <label>状态<select value={string(values.status) || (entity === 'quotes' ? '草稿' : '待处理')}
            onChange={(event) => setValues({ ...values, status: event.target.value })}>
            {(entity === 'quotes' ? quoteStatuses : orderStatuses).map((status) => <option key={status}>{status}</option>)}
          </select></label>}
          {entity === 'quotes' && !editingFormula && <label>报价公式<select aria-label="报价公式" required disabled={!formulaOptionsReady} value={formulaChoice}
            onChange={(event) => {
              setEstimate(''); setError(''); setLoadingFormula(true);
              const selected = formulas.find((formula) => formula.id === event.target.value);
              setValues({ ...values, formulaId: selected?.id ?? (event.target.value === 'default' ? null : undefined),
                scenario: selected?.scenario ?? values.scenario, formulaSelectionConfirmed: true,
              });
            }}>
            {(!formulaOptionsReady || formulaOptions.length > 0) && <option value="" disabled>{formulaOptionsReady ? '请选择公式' : '正在加载公式…'}</option>}
            {[...formulaOptions.map((formula) => ({
              value: formula.id, label: formula.name + ' · ' + formula.scenario + ' · ' + formula.expression, count: formula.useCount,
            })), { value: 'default', label: '内置默认公式（只读）', count: defaultUseCount }]
              .sort((left, right) => right.count - left.count)
              .map((option) => <option key={option.value} value={option.value}>{option.label} · 使用 {option.count} 次</option>)}
          </select></label>}
        </div>
        {entity === 'quotes' && <div className="formula">
          {editingFormula ? <div className="fields">
            <label>新公式名称<input required maxLength={120} value={string(customFormula?.name)}
              onChange={(event) => setValues({ ...values, customFormula: { ...customFormula, name: event.target.value } })} /></label>
            <label>新公式表达式<input required maxLength={300} value={customExpression}
              onChange={(event) => setValues({ ...values, customFormula: { ...customFormula, expression: event.target.value } })} /></label>
          </div> : formulaChoice && <code>{formulaExpression}</code>}
          <button type="button" disabled={busy} onClick={() => void addFormula()}>{editingFormula ? '选择已有公式' : '新增自定义公式'}</button>
          {!editingFormula && <><div className="fields">{fields.map((key) => <label key={key}>{key}<input required inputMode="decimal"
            value={parameters[key] ?? ''} maxLength={40}
            onChange={(event) => { setEstimate(''); setParameters({ ...parameters, [key]: event.target.value }); }} /></label>)}</div>
          <button type="button" onClick={trial} disabled={loadingFormula || (!formulaChoice && !editingFormula)}>试算</button>
          {estimate && <output>{estimate}</output>}</>}
        </div>}
        {entity !== 'formulas' && !editingFormula && <label>备注<textarea value={string(values.notes)} maxLength={2000}
          onChange={(event) => setValues({ ...values, notes: event.target.value })} /></label>}
      </>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      {cancel && <button type="button" onClick={cancel} disabled={busy}>取消</button>}
      <button className={operation === 'delete' ? 'danger' : 'primary'} disabled={busy || loadingFormula || (entity === 'quotes' && operation === 'create' && !formulaChoice && !editingFormula)}>
        {busy ? '提交中…' : operation === 'delete' ? '确认删除'
          : editingFormula || (draftId && entity === 'formulas') ? '确认保存新公式'
            : draftId && entity === 'quotes' && operation === 'create' ? '确认生成报价单' : '确认保存'}
      </button>
    </div>
  </form>;
}

export default function Page() {
  const [entity, setEntity] = useState<Entity>('orders');
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [defaultUseCount, setDefaultUseCount] = useState(0);
  const [formulaOptionsReady, setFormulaOptionsReady] = useState(false);
  const [query, setQuery] = useState('');
  const [currency, setCurrency] = useState('CNY');
  const [tableError, setTableError] = useState('');
  const [loadingRows, setLoadingRows] = useState(true);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [reload, setReload] = useState(0);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState('');
  const [history, setHistory] = useState<LoadedHistory>(emptyHistory);
  const [prompt, setPrompt] = useState('');
  const [partial, setPartial] = useState('');
  const [chatError, setChatError] = useState('');
  const [sending, setSending] = useState(false);
  const chatList = useRef<VirtuosoHandle>(null);
  const atBottom = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const loadingOlder = useRef<{ id: string; before: number } | null>(null);
  const session = useRef('');
  const historyRequest = useRef(0);
  const activeReply = useRef<AbortController | null>(null);
  const conversationCreation = useRef<Promise<string> | null>(null);

  useEffect(() => () => activeReply.current?.abort(), []);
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
    api<{ rows: Formula[]; defaultUseCount: number }>('records?entity=formulas').then((result) => {
      if (!current) return;
      setFormulas(result.rows);
      setDefaultUseCount(result.defaultUseCount);
      setFormulaOptionsReady(true);
    }).catch((error) => { if (current) setTableError(errorText(error)); });
    return () => { current = false; };
  }, [reload, active]);

  async function refreshHistory(id: string, options: { finishStream?: boolean; throughId?: number; signal?: AbortSignal } = {}) {
    const request = ++historyRequest.current;
    const params = new URLSearchParams({ id });
    if (options.throughId !== undefined) params.set('through', String(options.throughId));
    const result = await api<History>('history?' + params);
    if (!options.signal?.aborted && session.current === id && historyRequest.current === request) {
      setHistory((current) => mergeHistory(current, result));
      if (options.finishStream) setPartial('');
    }
  }

  useEffect(() => {
    if (!active) return;
    localStorage.setItem('factory-conversation', active);
    void refreshHistory(active).catch((error) => { if (session.current === active) setChatError(errorText(error)); });
  }, [active]);

  useEffect(() => {
    if (!partial || !atBottom.current) return;
    const frame = requestAnimationFrame(() => {
      if (atBottom.current) chatList.current?.autoscrollToBottom();
    });
    return () => cancelAnimationFrame(frame);
  }, [partial]);

  async function loadOlder() {
    const before = history.nextBefore;
    const id = session.current;
    if (!id || before === null || loadingOlder.current) return;
    const request = { id, before };
    loadingOlder.current = request;
    try {
      const page = await api<History>('history?' + new URLSearchParams({ id, before: String(before) }));
      if (loadingOlder.current === request) {
        setHistory((current) => current.nextBefore === before ? mergeHistory(current, page, true) : current);
      }
    } catch (error) {
      if (loadingOlder.current === request) setChatError(errorText(error));
    } finally {
      if (loadingOlder.current === request) loadingOlder.current = null;
    }
  }

  useEffect(() => {
    if (editor && !editorDialog.current?.open) editorDialog.current?.showModal();
    if (!editor && editorDialog.current?.open) editorDialog.current.close();
  }, [editor]);

  function selectConversation(id: string) {
    if (session.current === id) return;
    session.current = id;
    loadingOlder.current = null;
    atBottom.current = true;
    setShowLatest(false);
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
    const message = prompt.trim();
    if (!message) return;
    activeReply.current?.abort();
    const reply = new AbortController();
    activeReply.current = reply;
    const { signal } = reply;
    setPrompt('');
    setSending(true);
    setChatError('');
    setPartial('');
    try {
      const id = session.current || await (conversationCreation.current ??= newConversation().finally(() => {
        conversationCreation.current = null;
      }));
      signal.throwIfAborted();
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ id, prompt: message }) });
      if (!response.ok || !response.body) throw new Error('聊天请求失败');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      let finished = false;
      let pendingDelta = '';
      let deltaFrame: number | undefined;
      try {
        while (!finished) {
          const chunk = await reader.read();
          signal.throwIfAborted();
          if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            signal.throwIfAborted();
            const item = JSON.parse(line) as { type: string; delta?: string; message?: string; throughId?: number };
            if (item.type === 'error') throw new Error(item.message);
            if (item.type === 'refresh') {
              await refreshHistory(id, { throughId: item.throughId, signal });
            }
            if (item.type === 'text') {
              pendingDelta += item.delta ?? '';
              if (deltaFrame === undefined) deltaFrame = requestAnimationFrame(() => {
                deltaFrame = undefined;
                const delta = pendingDelta;
                pendingDelta = '';
                if (!signal.aborted) setPartial((text) => text + delta);
              });
            }
            if (item.type === 'done') finished = true;
          }
        }
        if (!finished) throw new Error('聊天连接已中断');
      } finally {
        if (deltaFrame !== undefined) cancelAnimationFrame(deltaFrame);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        if (!signal.aborted) await refreshHistory(id, { finishStream: true, signal });
      }
      if (!signal.aborted) {
        const items = await api<Conversation[]>('conversations');
        if (!signal.aborted) setConversations(items);
      }
    } catch (error) {
      if (!signal.aborted) setChatError(errorText(error));
    } finally {
      if (activeReply.current === reply) {
        activeReply.current = null;
        setPartial('');
        setSending(false);
      }
    }
  }

  async function saveRecord(values: Values) {
    if (!editor) return;
    await api('records', { entity: editor.entity, operation: editor.operation,
      id: editor.row?.id, revision: editor.row?.revision, values });
    setEditor(null);
    setReload((value) => value + 1);
  }

  const openOrder = useCallback((id: string) => {
    setEntity('orders');
    setQuery(id);
  }, []);

  const draftsById = useMemo(() => new Map(history.drafts.map((draft) => [draft.id, draft])), [history.drafts]);
  const messageItems = useMemo(() => sending ? [...history.messages, pendingMessage] : history.messages,
    [history.messages, sending]);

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
        {!history.messages.length && !sending && <div className="chat-empty">
          <h3>今天想处理什么？</h3>
          {['帮我创建一个订单', '我想做一张报价单', '总结本月交付情况'].map((text) =>
            <button key={text} disabled={sending} onClick={() => setPrompt(text)}>{text}</button>)}
        </div>}
        {(history.messages.length > 0 || sending) && <Virtuoso
          key={active}
          ref={chatList}
          className="message-scroller"
          data={messageItems}
          firstItemIndex={history.firstItemIndex}
          initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
          computeItemKey={(_, message) => message.id}
          atBottomThreshold={28}
          atBottomStateChange={(bottom) => { atBottom.current = bottom; setShowLatest(!bottom); }}
          startReached={() => { if (!atBottom.current) void loadOlder(); }}
          atTopStateChange={(top) => { if (top && !atBottom.current) void loadOlder(); }}
          followOutput={(bottom) => bottom ? 'auto' : false}
          increaseViewportBy={180}
          itemContent={(_, message) => {
            if (message.id === pendingMessage.id) return <div className="message-row">
              {partial ? <article className="message assistant"><AgentMarkdown text={partial} streaming onOpenOrder={openOrder} /></article>
                : <p className="muted" role="status">正在处理…</p>}
            </div>;
            const draft = message.draftId ? draftsById.get(message.draftId) : undefined;
            const linkedQuote = draft?.entity === 'formulas' && draft.targetId ? draftsById.get(draft.targetId) : undefined;
            const superseded = linkedQuote && linkedQuote.values.pendingFormulaDraftId !== draft?.id;
            return <div className="message-row" data-message-id={message.id}>
              <article className={'message ' + message.role}>
                {message.role === 'assistant' ? <AgentMarkdown text={message.text} onOpenOrder={openOrder} /> : <p>{message.text}</p>}
                {draft && (!draft.values.resumeMessageId || draft.values.resumeMessageId === message.id) &&
                  (draft.resultId ? <small>已提交</small> : superseded ? <small>此公式表单已被更新</small>
                    : draft.values.pendingFormulaDraftId ? <small>等待确认新公式</small>
                    : <Editor entity={draft.entity} operation={draft.operation} initial={draft.values}
                  formulas={formulas} defaultUseCount={defaultUseCount} formulaOptionsReady={formulaOptionsReady} draftId={draft.id}
                  onAddFormula={draft.entity === 'quotes' && draft.operation === 'create' ? async (values) => {
                    await api('quote-formula', { conversationId: active, quoteDraftId: draft.id, values });
                    await refreshHistory(active);
                  } : undefined}
                  submit={async (values) => {
                    const { id: resultId } = await api<{ id: string }>('draft', { conversationId: active, id: draft.id, values });
                    if (session.current === active) setHistory((current) => ({
                      ...current, drafts: current.drafts.map((item) => item.id === draft.id ? { ...item, resultId } : item),
                    }));
                    setReload((value) => value + 1);
                    await refreshHistory(active);
                  }} />)}
              </article>
            </div>;
          }}
        />}
        {showLatest && <button className="jump-to-latest" type="button"
          onClick={() => chatList.current?.scrollToIndex({ index: 'LAST', align: 'end' })}>跳到最新</button>}
      </div>
      <form className="composer" onSubmit={send}>
        {chatError && <p className="error" role="alert">{chatError}</p>}
        <label className="sr-only" htmlFor="prompt">聊天消息</label>
        <textarea id="prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)}
          placeholder="输入订单或报价需求…" maxLength={4000} rows={2}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button type="submit" className="primary" disabled={!prompt.trim()}>发送</button>
      </form>
    </aside>
    <dialog ref={editorDialog} onCancel={() => setEditor(null)} aria-labelledby="editor-title">
      {editor && <><h2 id="editor-title">{actionLabels[editor.operation]}{labels[editor.entity]}</h2>
        {editor.row && editor.operation !== 'create' && <p className="muted record-id">编号 {editor.row.id}</p>}
        <Editor entity={editor.entity} operation={editor.operation} initial={editor.row || {}} formulas={formulas} defaultUseCount={defaultUseCount} formulaOptionsReady={formulaOptionsReady}
          submit={saveRecord} cancel={() => setEditor(null)} onFormulaSaved={() => setReload((value) => value + 1)} /></>}
    </dialog>
  </main>;
}
