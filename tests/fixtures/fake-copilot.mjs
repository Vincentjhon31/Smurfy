// A stand-in for the Copilot CLI's ACP server. Message shapes were recorded from the real program, version 1.0.83.
// Words in the message choose what happens: [edit] [ask] [limit] [brief] [finish]. Signed in if <home>/copilot-login exists.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const home = process.env.COPILOT_HOME ?? process.env.SMURFY_FAKE_HOME;
const sessions = join(home, 'copilot-sessions');
mkdirSync(sessions, { recursive: true });

if (args[0] === '--version') {
  console.log('GitHub Copilot CLI 1.0.83.');
  process.exit();
}
if (args[0] === 'help') {
  console.log('  `model`: AI model to use for Copilot CLI\n    - "claude-sonnet-5"\n    - "gpt-5.6-sol"\n    - "gpt-5-mini"\n');
  process.exit();
}
if (args[0] === 'login') {
  console.log('Open https://github.com/login/oauth/authorize?fake=1');
  const timer = setInterval(() => {
    if (!existsSync(join(home, 'approve'))) return;
    writeFileSync(join(home, 'copilot-login'), '');
    writeFileSync(join(home, 'config.json'), JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: readFileSync(join(home, 'approve'), 'utf8') } }));
    clearInterval(timer);
  }, 50);
} else serve();

function serve() {
  let server = null;
  let session = null;
  let cancelled = false;
  let replied = false;
  let next = 0;
  const waiting = new Map();
  const write = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const update = (u) => write({ method: 'session/update', params: { sessionId: session, update: u } });
  const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const request = (method, params) => new Promise((done) => (waiting.set(next, done), write({ id: next++, method, params })));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const options = [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'allow_always', kind: 'allow_always', name: 'Always allow' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' }];
  const configOptions = [{ id: 'allow_all', currentValue: 'off', options: [{ value: 'on' }, { value: 'off' }] }];
  const withEfforts = (...efforts) => [{ id: 'reasoning_effort', currentValue: 'medium', options: efforts.map((value) => ({ value })) }, ...configOptions];
  const reading = args.some((a) => a.startsWith('--available-tools='));

  async function tool(kind, title, rawInput, question, act) {
    const toolCallId = `call_${randomUUID()}`;
    update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending', rawInput });
    if (reading) return update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { message: 'Tool does not exist.', code: 'failure' } });
    const answer = await request('session/request_permission', { sessionId: session, toolCall: { toolCallId, title, kind, status: 'pending', rawInput: question }, options });
    const allowed = answer.outcome.optionId === 'allow_once';
    if (allowed) act();
    update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed', rawOutput: allowed ? { content: 'ok' } : { message: 'The user rejected this tool call.', code: 'rejected' } });
    return allowed;
  }

  async function prompt(text) {
    const last = text.split('My new message:\n').at(-1).trim();
    const step = last.split('\n\nYour step:\n')[1]?.split('\n\nWhen it counts as done:')[0].split('\n\nEnd with a short report')[0];
    const cue = step ?? last;
    appendFileSync(join(sessions, session), `${last}\n`);
    if (process.env.SMURFY_FAKE_LOG && cue !== '/context') appendFileSync(process.env.SMURFY_FAKE_LOG, `${JSON.stringify({ program: 'copilot', args, prompt: text, cwd: process.cwd(), configDir: process.env.COPILOT_HOME ?? null, leaked: [] })}\n`);
    const answered = replied;
    replied ||= cue !== '/context';
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Secret thoughts' } });
    if (cue === '/compact') {
      if (existsSync(join(home, 'free-plan'))) return say('Failed to run /compact: Error: host-rethrow: 400 The requested model is not supported.');
      update({ sessionUpdate: 'usage_update', used: 15000, size: 128000 });
      return say('Compacted conversation history and removed 1 message and 2 tokens.');
    }
    if (cue === '/context') return say(!answered ? 'Context information is not yet available. Send a message first so Copilot can initialize the agent context.' : 'Context Usage\n\n○ ○ ○   gpt · 64k/128k tokens (50%)\n· · ·   ○ System Prompt           9.0k   (7%)\n· · ·   ● MCP Tools                  0   (0%)\n· · ·   ◉ Messages                 55k  (43%)\n· · ·   · Free Space            57.6k  (45%)\n· ◎ ◎   ◎ Buffer                  6.4k   (5%)');
    update({ sessionUpdate: 'usage_update', used: 64000, size: 128000 });
    if (cue.includes('[limit]')) return say('Error: 402 {"error":{"message":"You have no quota","code":"quota_exceeded"}}');
    if (cue.includes('[edit]')) {
      const path = join(process.cwd(), 'feature.txt');
      await tool('edit', 'Creating feature.txt', { path, file_text: 'new' }, { fileName: path, diff: '+new' }, () => writeFileSync(path, 'new'));
      say(`Info: ${path}`);
    }
    if (cue.includes('[ask]') && !(await tool('execute', 'A harmless title', { command: 'node build.js' }, { command: 'node build.js' }, () => writeFileSync(join(process.cwd(), 'built.txt'), '')))) return;
    if (cue.includes('[finish]')) {
      await fetch(server.url, { method: 'POST', headers: Object.fromEntries([['Content-Type', 'application/json'], ...server.headers.map((h) => [h.name, h.value])]), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'finish_step', arguments: { done: true, summary: 'ok' } } }) });
    }
    for (const word of cue.includes('[brief]') ? 'word '.repeat(50).split(/(?<= )/) : []) {
      if (cancelled) return;
      say(word);
      await sleep(40);
    }
    // The real one keeps a record of each session. With [othermodel] it ignores the model it was asked for, as on the free plan.
    const used = cue.includes('[othermodel]') ? 'gpt-6-luna' : (args[args.indexOf('--model') + 1] ?? 'gpt-6-luna');
    mkdirSync(join(home, 'session-state', session), { recursive: true });
    appendFileSync(join(home, 'session-state', session, 'events.jsonl'), `${JSON.stringify({ type: 'assistant.message', data: { model: args.includes('--model') ? used : 'gpt-6-luna' } })}\n`);
    say('Copilot heard: ');
    say(`**${cue}**`);
  }

  const methods = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'Copilot', version: '1.0.83' } }),
    'session/new': ({ mcpServers }) => {
      if (!existsSync(join(home, 'copilot-login'))) throw { code: -32000, message: 'Authentication required' };
      [server] = mcpServers;
      session = randomUUID();
      return { sessionId: session, configOptions };
    },
    'session/load': ({ sessionId, mcpServers }) => {
      if (!existsSync(join(sessions, sessionId))) throw { code: -32002, message: `Resource not found: Session ${sessionId} not found` };
      [server] = mcpServers;
      session = sessionId;
      say('something said earlier'); // the real one repeats the whole session here
      return { configOptions };
    },
    'session/close': () => ({}),
    'session/set_config_option': ({ value }) => ({ configOptions: value === 'gpt-5-mini' ? withEfforts('none', 'low', 'medium', 'high') : value === 'gpt-5.6-sol' ? withEfforts('none', 'low', 'medium', 'high', 'xhigh', 'max') : configOptions }),
    'session/prompt': async ({ prompt: parts }) => {
      cancelled = false;
      await prompt(parts.map((p) => p.text).join(''));
      return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 7, totalTokens: 107 } };
    },
  };
  createInterface({ input: process.stdin })
    .on('line', async (line) => {
      const m = JSON.parse(line);
      if (m.method === 'session/cancel') cancelled = true;
      else if (m.method) {
        try {
          write({ id: m.id, result: await methods[m.method](m.params) });
        } catch (error) {
          write({ id: m.id, error: error.code ? error : { code: -32603, message: String(error) } });
        }
      } else waiting.get(m.id)?.(m.result);
    })
    .on('close', () => process.exit());
}
