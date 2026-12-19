// A stand-in for Codex's app server. Message shapes were recorded from the real program, version 0.179.0.
// Words in the message choose what happens: [limit] [brief] [othermodel]. Signed in if <home>/codex-login.json exists;
// a sign-in finishes when <home>/approve appears, with the address written in it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const home = process.env.CODEX_HOME ?? process.env.SMURFY_FAKE_HOME;
const threads = join(home, 'codex-threads');
mkdirSync(threads, { recursive: true });

if (args[0] === '--version') {
  console.log('codex-cli 0.179.0');
  process.exit();
}

const write = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const notify = (method, params) => write({ method, params, emittedAtMs: Date.now() });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const login = () => (existsSync(join(home, 'codex-login.json')) ? JSON.parse(readFileSync(join(home, 'codex-login.json'), 'utf8')) : null);
const efforts = (...list) => list.map((reasoningEffort) => ({ reasoningEffort, description: reasoningEffort }));
const models = [
  { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', upgrade: null, displayName: 'GPT-6.3-Astra', description: 'Our most capable model.', hidden: false, supportedReasoningEfforts: efforts('low', 'medium', 'high', 'xhigh', 'max', 'ultra'), defaultReasoningEffort: 'low', isDefault: true },
  { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', upgrade: null, displayName: 'GPT-6.2-Sol', description: 'Fast, everyday model.', hidden: false, supportedReasoningEfforts: efforts('low', 'medium', 'high'), defaultReasoningEffort: 'low', isDefault: false },
  { id: 'gpt-5.5', model: 'gpt-5.5', upgrade: 'gpt-6.3-astra', displayName: 'GPT-5.5', description: 'Earlier model.', hidden: false, supportedReasoningEfforts: efforts('low', 'medium'), defaultReasoningEffort: 'low', isDefault: false },
  { id: 'internal', model: 'internal', upgrade: null, displayName: 'Internal', description: '', hidden: true, supportedReasoningEfforts: [], defaultReasoningEffort: 'low', isDefault: false },
];
const limits = (used) => ({ limitId: 'codex', primary: { usedPercent: used, windowDurationMins: 43200, resetsAt: 1800191308 }, secondary: null, planType: 'free', rateLimitReachedType: used >= 100 ? 'usageLimitReached' : null });

let thread = null;
let config = {};
let model = 'gpt-6.3-astra';
let used = 2;
let interrupted = false;
let total = { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };

function needLogin() {
  if (!login()) throw { code: -32600, message: 'codex account authentication required' };
}

async function turn(turnId, input, effort) {
  const text = input.filter((p) => p.type === 'text').map((p) => p.text).join('');
  const pictures = input.filter((p) => p.type === 'localImage').map((p) => p.path);
  appendFileSync(join(threads, thread), `${text}\n`);
  if (process.env.SMURFY_FAKE_LOG) appendFileSync(process.env.SMURFY_FAKE_LOG, `${JSON.stringify({ program: 'codex', args, prompt: text, pictures, effort, model, config, cwd: process.cwd(), configDir: process.env.CODEX_HOME ?? null, leaked: ['OPENAI_API_KEY', 'CODEX_API_KEY'].filter((k) => process.env[k]) })}\n`);
  notify('turn/started', { threadId: thread, turn: { id: turnId, status: 'inProgress', items: [], error: null } });
  const done = (status, error = null) => notify('turn/completed', { threadId: thread, turn: { id: turnId, status, items: [], error } });
  if (!login()) return done('failed', { message: 'unexpected status 401 Unauthorized', codexErrorInfo: 'unauthorized' });
  if (text.includes('[limit]')) {
    used = 100;
    notify('account/rateLimits/updated', { rateLimits: limits(used) });
    notify('error', { threadId: thread, turnId, willRetry: false, error: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' } });
    return done('failed', { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' });
  }
  if (text.includes('[othermodel]')) notify('model/rerouted', { threadId: thread, turnId, fromModel: model, toModel: 'gpt-6.2-sol', reason: 'capacity' });
  const id = `msg_${randomUUID()}`;
  notify('item/started', { threadId: thread, turnId, item: { type: 'reasoning', id: 'rs_1', summary: [], content: [] } });
  notify('item/started', { threadId: thread, turnId, item: { type: 'agentMessage', id, text: '', phase: 'final_answer' } });
  const words = text.includes('[brief]') ? 'word '.repeat(50).split(/(?<= )/) : ['ChatGPT heard: ', `**${text.split('\n')[0]}**`];
  for (const delta of words) {
    if (interrupted) return done('interrupted');
    notify('item/agentMessage/delta', { threadId: thread, turnId, itemId: id, delta });
    if (text.includes('[brief]')) await sleep(40);
  }
  const extra = pictures.length > 0 ? ` I see ${pictures.length} picture.` : '';
  notify('item/completed', { threadId: thread, turnId, item: { type: 'agentMessage', id, text: words.join('') + extra, phase: 'final_answer' } });
  total = { ...total, totalTokens: total.totalTokens + 1107, inputTokens: total.inputTokens + 1100, outputTokens: total.outputTokens + 7 };
  notify('thread/tokenUsage/updated', { threadId: thread, turnId, tokenUsage: { total, last: { ...total, totalTokens: 21000 }, modelContextWindow: 258400 } });
  used += 1;
  notify('account/rateLimits/updated', { rateLimits: limits(used) });
  done('completed');
}

const methods = {
  initialize: () => ({ userAgent: 'smurfy/0.179.0', codexHome: home, platformFamily: 'windows', platformOs: 'windows' }),
  'account/read': () => {
    const who = login();
    return { account: who ? { type: 'chatgpt', email: who.email, planType: who.plan ?? 'free', workspaceName: null } : null, requiresOpenaiAuth: true };
  },
  'model/list': () => ({ data: models, nextCursor: null }),
  'account/rateLimits/read': () => {
    needLogin();
    return { rateLimits: limits(used), rateLimitsByLimitId: null };
  },
  'account/login/start': () => {
    const loginId = randomUUID();
    const timer = setInterval(() => {
      if (!existsSync(join(home, 'approve'))) return;
      clearInterval(timer);
      writeFileSync(join(home, 'codex-login.json'), JSON.stringify({ email: readFileSync(join(home, 'approve'), 'utf8'), plan: 'plus' }));
      notify('account/login/completed', { loginId, success: true, error: null });
    }, 50);
    return { type: 'chatgpt', loginId, authUrl: 'https://auth.openai.com/oauth/authorize?fake=1' };
  },
  'account/login/cancel': () => ({}),
  'account/logout': () => {
    rmSync(join(home, 'codex-login.json'), { force: true });
    return {};
  },
  'thread/start': (params) => {
    thread = randomUUID();
    config = params;
    model = params.model ?? model;
    writeFileSync(join(threads, thread), '');
    return { thread: { id: thread, model }, model, reasoningEffort: 'low', sandbox: { type: 'readOnly' }, approvalPolicy: params.approvalPolicy };
  },
  'thread/resume': (params) => {
    if (!existsSync(join(threads, params.threadId))) throw { code: -32600, message: `no rollout found for thread id ${params.threadId}` };
    thread = params.threadId;
    config = params;
    model = params.model ?? model;
    return { thread: { id: thread, model }, model };
  },
  'turn/start': (params) => {
    interrupted = false;
    const turnId = randomUUID();
    if (params.model) model = params.model;
    setTimeout(() => void turn(turnId, params.input, params.effort ?? null), 5);
    return { turn: { id: turnId, status: 'inProgress', items: [], error: null } };
  },
  'turn/interrupt': () => {
    interrupted = true;
    return {};
  },
  'thread/compact/start': () => {
    const turnId = randomUUID();
    setTimeout(() => {
      notify('turn/started', { threadId: thread, turn: { id: turnId, status: 'inProgress' } });
      notify('item/completed', { threadId: thread, turnId, item: { type: 'contextCompaction', id: 'c1' } });
      notify('thread/tokenUsage/updated', { threadId: thread, turnId, tokenUsage: { total, last: { ...total, totalTokens: 7000 }, modelContextWindow: 258400 } });
      notify('turn/completed', { threadId: thread, turn: { id: turnId, status: 'completed', items: [], error: null } });
    }, 5);
    return {};
  },
};

createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const m = JSON.parse(line);
    if (!m.method || m.id === undefined) return; // notifications, and answers
    try {
      if (!methods[m.method]) throw { code: -32601, message: `unknown method ${m.method}` };
      write({ id: m.id, result: await methods[m.method](m.params ?? {}) });
    } catch (error) {
      write({ id: m.id, error: error.code ? error : { code: -32603, message: String(error) } });
    }
  })
  .on('close', () => process.exit());
