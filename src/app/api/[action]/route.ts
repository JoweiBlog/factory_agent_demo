import { desc } from 'drizzle-orm';
import { z } from 'zod';
import { database } from '@/server/db';
import { CalculationError } from '@/server/calculation';
import { conversations } from '@/server/schema';
import { type AgentEvent, runAgent } from '@/server/agent';
import {
  createConversation, createQuoteFormulaDraft, currency, defaultFormulaUseCount, entities, getFormula, history, list, mutate, operations,
  parametersSchema, preview, RequestError, requireConversation, submitDraft,
} from '@/server/services';

export const runtime = 'nodejs';
const uuid = z.string().uuid();
const values = z.record(z.string(), z.unknown());
type Context = { params: Promise<{ action: string }> };

function errorResponse(error: unknown) {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    return Response.json({ error: [issue.path.join('.'), issue.message].filter(Boolean).join('：') }, { status: 400 });
  }
  if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof CalculationError) return Response.json({ error: error.message }, { status: 400 });
  return Response.json({ error: '请求处理失败，请检查输入或数据库状态。' }, { status: 500 });
}

function isLocal(request: Request) {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}

export async function GET(request: Request, context: Context) {
  if (!isLocal(request)) return Response.json({ error: '只接受本机请求' }, { status: 403 });
  try {
    const { action } = await context.params;
    const params = new URL(request.url).searchParams;
    if (action === 'records') {
      const entity = entities.parse(params.get('entity'));
      const rows = list(entity, (params.get('q') ?? '').slice(0, 120));
      return Response.json({ rows, currency, defaultUseCount: entity === 'formulas' ? defaultFormulaUseCount() : undefined });
    }
    if (action === 'conversations') return Response.json(database().db.select().from(conversations).orderBy(desc(conversations.updatedAt)).all());
    if (action === 'history') {
      const cursor = z.coerce.number().int().positive().optional();
      const before = cursor.parse(params.get('before') ?? undefined);
      const through = cursor.parse(params.get('through') ?? undefined);
      return Response.json(history(uuid.parse(params.get('id')), database().db, { before, through }));
    }
    return Response.json({ error: '接口不存在' }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}

const runningChats = new Map<string, AbortController>();

function stream(request: Request, conversationId: string, prompt: string) {
  requireConversation(conversationId);
  runningChats.get(conversationId)?.abort();
  const abort = new AbortController();
  runningChats.set(conversationId, abort);
  let cancelled = false;
  const signal = AbortSignal.any([abort.signal, request.signal]);
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async start(controller) {
      const send = (event: AgentEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      };
      try {
        await runAgent(conversationId, prompt, send, signal);
        send({ type: 'done' });
      } catch (error) {
        const message = error instanceof Error && /^(请在本机|DeepSeek|已达到)/.test(error.message)
          ? error.message : '聊天请求失败，请重试。';
        send({ type: 'error', message });
      } finally {
        if (runningChats.get(conversationId) === abort) runningChats.delete(conversationId);
        if (!cancelled) controller.close();
      }
    },
    cancel() { cancelled = true; abort.abort(); },
  }), { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request, context: Context) {
  if (!isLocal(request)) return Response.json({ error: '只接受本机请求' }, { status: 403 });
  try {
    const { action } = await context.params;
    const origin = request.headers.get('origin');
    const requestUrl = new URL(request.url);
    const host = request.headers.get('host') ?? requestUrl.host;
    if ((origin && new URL(origin).host !== host) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return Response.json({ error: '只接受同源请求' }, { status: 403 });
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return Response.json({ error: '需要 JSON 请求' }, { status: 415 });
    }
    const raw = await request.text();
    if (raw.length > 24_000) return Response.json({ error: '请求过大' }, { status: 413 });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new RequestError('无效 JSON', 400); }

    if (action === 'conversations') return Response.json(createConversation(), { status: 201 });
    if (action === 'chat') {
      const input = z.object({ id: uuid, prompt: z.string().trim().min(1).max(4000) }).parse(body);
      return stream(request, input.id, input.prompt);
    }
    if (action === 'quote-formula') {
      const input = z.object({ conversationId: uuid, quoteDraftId: uuid, values }).parse(body);
      return Response.json(createQuoteFormulaDraft(input.conversationId, input.values, input.quoteDraftId), { status: 201 });
    }
    if (action === 'draft') {
      const input = z.object({ conversationId: uuid, id: uuid, values }).parse(body);
      return Response.json(submitDraft(input.conversationId, input.id, input.values));
    }
    if (action === 'records') {
      const input = z.object({ entity: entities, operation: operations, values, id: uuid.optional(),
        revision: z.number().int().positive().optional() }).parse(body);
      return Response.json(mutate(input.entity, input.operation, input.values, input.id, input.revision));
    }
    if (action === 'preview') {
      const input = z.object({ formulaId: uuid.nullable(), expression: z.string().trim().min(1).max(300).optional(), parameters: parametersSchema.optional() }).parse(body);
      const expression = input.expression ?? getFormula(input.formulaId).expression;
      return Response.json({ expression, ...preview(expression, input.parameters) });
    }
    return Response.json({ error: '接口不存在' }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}
