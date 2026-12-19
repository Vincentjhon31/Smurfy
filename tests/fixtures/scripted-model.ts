// A model that does what it is told, behind the OpenAI-compatible API that Copilot supports officially ("bring your own
// key"), and behind OpenAI's Responses API that Codex uses with a model provider of its own. With it, tests drive the real
// Copilot and Codex programs without an account, a network or any cost.
//
// A message that contains DO [...] lists the tool calls to make, one after the other. SLOW writes for a long time,
// FAIL500 answers with that status.
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Seen {
  messages: { role: string; text: string }[];
  tools: string[];
  model: string;
  pictures: number;
}

export async function startScriptedModel() {
  const seen: Seen[] = [];
  const textOf = (content: unknown) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: string }) => p.text ?? '').join('') : '');
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    if (req.method === 'POST' && req.url?.endsWith('/responses')) return void (await respond(res, JSON.parse(body) as ResponsesRequest, seen));
    if (!req.url?.includes('chat/completions')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'script', object: 'model' }] }));
    const request = JSON.parse(body) as { model: string; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
    const messages = request.messages.map((m) => ({ role: m.role, text: textOf(m.content) }));
    seen.push({ messages, tools: (request.tools ?? []).map((t) => t.function.name), model: request.model, pictures: request.messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as { type?: string }[]) : [])).filter((p) => p.type === 'image_url').length });
    const at = messages.findLastIndex((m) => m.role === 'user');
    const told = messages[at]?.text ?? '';
    const calls = JSON.parse(/DO (\[.*\])/s.exec(told)?.[1] ?? '[]') as { name: string; args: object; say?: string }[];
    const done = messages.slice(at + 1).filter((m) => m.role === 'tool').length;
    const status = /FAIL(\d+)(?: (.*))?/.exec(told);
    if (status) return void res.writeHead(Number(status[1]), { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: status[2] ?? 'scripted failure', code: 'scripted' } }));
    await answer(res, seen.length, calls[done], /SLOW/.test(told) ? 'word '.repeat(300) : 'All done, **boss**.');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen, close: () => (server.closeAllConnections(), server.close()) };
}

async function answer(res: ServerResponse, n: number, call: { name: string; args: object; say?: string } | undefined, text: string): Promise<void> {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const write = (data: object) => res.write(`data: ${JSON.stringify({ id: `c${n}`, object: 'chat.completion.chunk', created: 1, model: 'script', ...data })}\n\n`);
  const send = (delta: object, finish_reason: string | null = null) => write({ choices: [{ index: 0, delta, finish_reason }] });
  send({ role: 'assistant', content: '' });
  if (call) {
    if (call.say) send({ content: call.say });
    send({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] });
    send({}, 'tool_calls');
  } else {
    const slow = text.length > 100;
    for (const word of text.split(/(?<= )/)) {
      if (res.destroyed) return;
      send({ content: word });
      if (slow) await new Promise((r) => setTimeout(r, 40));
    }
    send({}, 'stop');
  }
  write({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 } });
  res.end('data: [DONE]\n\n');
}

interface ResponsesRequest {
  model: string;
  instructions?: string;
  input: { type?: string; role?: string; content?: unknown }[];
  tools?: { type: string; name?: string }[];
}

/** Codex's way: one request per reply, the whole conversation as input, the answer as server-sent events. */
async function respond(res: ServerResponse, request: ResponsesRequest, seen: Seen[]): Promise<void> {
  const parts = (content: unknown) => (Array.isArray(content) ? (content as { type?: string; text?: string }[]) : typeof content === 'string' ? [{ type: 'input_text', text: content }] : []);
  const messages = request.input.filter((i) => i.type === 'message' || i.role).map((i) => ({ role: String(i.role), text: parts(i.content).map((p) => p.text ?? '').join('') }));
  if (request.instructions) messages.unshift({ role: 'system', text: request.instructions });
  const pictures = request.input.flatMap((i) => parts(i.content)).filter((p) => p.type === 'input_image').length;
  seen.push({ messages, tools: (request.tools ?? []).map((t) => t.name ?? t.type), model: request.model, pictures });
  const told = messages.filter((m) => m.role === 'user').at(-1)?.text ?? '';
  const status = /FAIL(\d+)(?: (.*))?/.exec(told);
  if (status) return void res.writeHead(Number(status[1]), { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: status[2] ?? 'scripted failure', type: 'scripted', code: 'scripted' } }));
  const n = seen.length;
  const text = /summar|compact/i.test(request.instructions ?? '') || /summar/i.test(told) ? 'Summary: the user talked about fruit.' : /SLOW/.test(told) ? 'word '.repeat(300) : 'All done, **boss**.';
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const id = `msg_${n}`;
  event('response.created', { response: { id: `resp_${n}` } });
  event('response.output_item.added', { output_index: 0, item: { type: 'message', role: 'assistant', id, content: [] } });
  for (const word of text.split(/(?<= )/)) {
    if (res.destroyed) return;
    event('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta: word });
    if (text.length > 100) await new Promise((r) => setTimeout(r, 40));
  }
  event('response.output_item.done', { output_index: 0, item: { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text }] } });
  event('response.completed', { response: { id: `resp_${n}`, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 107 } } });
  res.end();
}
