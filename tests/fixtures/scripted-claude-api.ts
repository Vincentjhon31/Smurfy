// Anthropic's API with a script instead of a model, so tests can drive the real Claude Code program without an account,
// the internet or any cost. Claude Code is pointed at it by the settings file of a throwaway account folder.
//
// A message that contains DO [...] lists the tool calls to make, one after the other. The safety check of auto mode, which
// Claude Code asks for in a separate request, finds an action harmful if `isHarmful` says so.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

type Content = string | { type: string; text?: string; [key: string]: unknown }[];
interface Seen {
  kind: 'reply' | 'check' | 'summary';
  model: string;
  effort: string | undefined;
  tools: string[];
  text: string;
  pictures: number;
}

const textOf = (c: Content | undefined): string => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? (p.type === 'tool_result' ? textOf(p.content as Content) : '')).join('\n'));
const isToolResult = (c: Content) => typeof c !== 'string' && c.some((p) => p.type === 'tool_result');

export async function startScriptedClaudeApi(isHarmful: (action: string) => boolean = () => false) {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const json = (status: number, data: object) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (!req.url?.startsWith('/v1/messages')) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'Not here' } });
    if (req.url.includes('count_tokens')) return json(200, { input_tokens: 1000 });

    const r = JSON.parse(body) as { model: string; stream?: boolean; messages: { role: string; content: Content }[]; tools?: { name: string }[]; output_config?: { effort?: string } };
    const all = r.messages.map((m) => textOf(m.content)).join('\n');
    const at = r.messages.findLastIndex((m) => m.role === 'user' && !isToolResult(m.content));
    const told = textOf(r.messages[at]?.content);
    const kind = all.includes('<severity>') ? 'check' : /<summary> block/.test(told) ? 'summary' : 'reply';
    seen.push({ kind, model: r.model, effort: r.output_config?.effort, tools: (r.tools ?? []).map((t) => t.name), text: all, pictures: r.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((b) => b.type === 'image').length });

    const calls = kind === 'reply' ? (JSON.parse(/DO (\[.*\])/s.exec(told)?.[1] ?? '[]') as { name: string; args: object }[]) : [];
    const call = calls[r.messages.slice(at + 1).filter((m) => m.role === 'user' && isToolResult(m.content)).length];
    // The action being judged is the last one in the transcript the check gets.
    const action = all.slice(Math.max(all.lastIndexOf('PowerShell'), all.lastIndexOf('Bash')), all.length);
    const text = kind === 'check' ? `<severity>${isHarmful(action) ? 95 : 0}</severity>` : kind === 'summary' ? '<summary>They talked about a papaya.</summary>' : 'All done, **boss**.';
    const usage = { input_tokens: 1000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 200, output_tokens: 50 };
    const id = `msg_${seen.length}`;
    const block = call ? { type: 'tool_use', id: `toolu_${seen.length}`, name: call.name, input: call.args } : { type: 'text', text };
    if (!r.stream) return json(200, { id, type: 'message', role: 'assistant', model: r.model, content: [block], stop_reason: call ? 'tool_use' : 'end_turn', usage });

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id, type: 'message', role: 'assistant', model: r.model, content: [], stop_reason: null, usage } });
    send('content_block_start', { index: 0, content_block: call ? { ...block, input: {} } : { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.args) } : { type: 'text_delta', text } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 50 } });
    send('message_stop', {});
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    seen,
    /** An account folder that uses this instead of Anthropic's servers. The key is not a real one. */
    account(configDir: string) {
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'not-a-real-key' } }));
      return { id: 'scripted', kind: 'profile' as const, configDir };
    },
    close: () => (server.closeAllConnections(), server.close()),
  };
}
