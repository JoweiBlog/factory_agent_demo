import { desc } from 'drizzle-orm';
import { z } from 'zod';
import { database } from '@/server/db';
import { CalculationError } from '@/server/calculation';
import { conversations } from '@/server/schema';
import { type AgentEvent, runAgent } from '@/server/agent';
import {
  createConversation, currency, entities, getFormula, history, list, mutate, operations,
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
    if (action === 'records') return Response.json({ rows: list(entities.parse(params.get('entity')), (params.get('q') ?? '').slice(0, 120)), currency });
    if (action === 'conversations') return Response.json(database().db.select().from(conversations).orderBy(desc(conversations.updatedAt)).all());
    if (action === 'history') return Response.json(history(uuid.parse(params.get('id'))));
    return Response.json({ error: '接口不存在' }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}

function stream(request: Request, conversationId: string, prompt: string) {
  requireConversation(conversationId);
  const abort = new AbortController();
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
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() { abort.abort(); },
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
      const input = z.object({ formulaId: uuid.nullable(), parameters: parametersSchema.optional() }).parse(body);
      return Response.json(preview(getFormula(input.formulaId).expression, input.parameters));
    }
    return Response.json({ error: '接口不存在' }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}
