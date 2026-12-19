// The Copilot adapter. The first part needs nothing. The second drives the real Copilot program, if it is on this computer,
// with a scripted model instead of GitHub's: no account, no network, no cost.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionMode, ToolUse } from '@shared/types';
import { createBridge } from '../src/main/services/bridge';
import type { ApprovalAnswer } from '../src/main/services/approvals';
import { createCopilotAdapter } from '../src/main/providers/copilot';
import { copilotEnv, findCopilot, findSignInPage, forgetEmptySession, readLogin, readModels, runArgs } from '../src/main/providers/copilot/command';
import { classifyCopilotFailure } from '../src/main/providers/copilot/errors';
import { decide, isInProject } from '../src/main/providers/copilot/permissions';
import { CopilotTranslator } from '../src/main/providers/copilot/translate';
import { COMPACT, type RunEvent, type RunRequest } from '../src/main/providers/types';
import { startScriptedModel } from './fixtures/scripted-model';

const system = { id: 's', kind: 'system' as const, configDir: null };
let dir: string;
let cwd: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'smurfy-test-')));
  cwd = join(dir, 'shop');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  writeFileSync(join(cwd, 'a.txt'), 'papaya\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

describe('how Copilot is started', () => {
  it('keeps questions on, and added accounts apart', () => {
    writeFileSync(join(cwd, 'gh.exe'), '');
    const path = `C:\\x;${cwd};C:\\y`;
    const base = { Path: path, COPILOT_ALLOW_ALL: 'true', copilot_assisted_approval: 'true', GH_TOKEN: 'a', GITHUB_TOKEN: 'b', COPILOT_GITHUB_TOKEN: 'c', COPILOT_HOME: 'theirs' };
    expect(copilotEnv(system, base)).toEqual({ Path: path, GH_TOKEN: 'a', GITHUB_TOKEN: 'b', COPILOT_GITHUB_TOKEN: 'c', COPILOT_HOME: 'theirs', COPILOT_AUTO_UPDATE: 'false' });
    expect(copilotEnv({ id: 'p', kind: 'profile', configDir: 'own' }, base)).toEqual({ Path: 'C:\\x;C:\\y', COPILOT_HOME: 'own', COPILOT_AUTO_UPDATE: 'false' });
  });

  it('has only reading tools in Read only, and never an option that allows everything', () => {
    const bridge = { url: 'u', token: 'SECRET', toolNames: ['finish_step'] };
    const reading = runArgs({ permissionMode: 'read-only', model: null, effort: null, bridge });
    expect(reading).toContain('--available-tools=view,grep,glob,web_fetch,smurfy-finish_step');
    for (const permissionMode of ['read-only', 'ask-first', 'edit-files'] as const) {
      const args = runArgs({ permissionMode, model: 'gpt-5-mini', effort: 'high', bridge }).join(' ');
      expect(args).toContain('--model gpt-5-mini --effort high');
      expect(args).not.toMatch(/--allow-all|--yolo|--autopilot|--allow-tool=(?!smurfy$|smurfy )|--add-dir|SECRET/);
    }
  });

  it('reads the models, the name of the account and the sign-in page', () => {
    const help = '  `x`: y\n\n  `model`: AI model to use; can be changed.\n    - "claude-sonnet-5"\n    - "gpt-5.6-sol"\n    - "gpt-5-mini"\n\n  `contextTier`: "default"\n    - "nope"\n';
    expect(readModels(help)).toEqual([{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }, { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }, { id: 'gpt-5-mini', label: 'GPT-5 Mini' }]);
    expect(readModels('something else')).toEqual([]);
    writeFileSync(join(dir, 'config.json'), '// a comment\n{"lastLoggedInUser":{"host":"https://github.com","login":"octocat"},"copilotTokens":{"x":"SECRET"}}');
    expect(readLogin(dir)).toBe('octocat');
    expect(readLogin(join(dir, 'nothing'))).toBeNull();
    expect(findSignInPage('Open https://github.com/login/oauth/authorize?x=1 now')).toBe('https://github.com/login/oauth/authorize?x=1');
    expect(findSignInPage('https://github.com.evil.com/login https://evil.com/github.com')).toBeNull();
  });
});

describe('what Copilot may do', () => {
  const ask = (kind: string, rawInput: object, title = 'Harmless words of the model') => ({ toolCall: { kind, title, rawInput } });
  const modes: PermissionMode[] = ['read-only', 'ask-first', 'edit-files'];
  const answers = (request: object) => modes.map((mode) => decide(request as never, mode, cwd)).map((d) => (typeof d === 'string' ? d : `ask ${d.ask.tool}`));

  it('commands are always asked about, with the command itself and not the words around it', () => {
    expect(answers(ask('execute', { command: 'rm -r src' }))).toEqual(['refuse', 'ask PowerShell', 'ask PowerShell']);
    expect(decide(ask('execute', { command: 'rm -r src' }) as never, 'edit-files', cwd)).toEqual({ ask: { tool: 'PowerShell', input: { command: 'rm -r src' } } });
    expect(answers(ask('execute', {}))).toEqual(['refuse', 'refuse', 'refuse']);
    expect(answers(ask('other', { command: 'x' }))).toEqual(['refuse', 'ask PowerShell', 'ask PowerShell']);
  });

  it('files change by themselves only inside the project, and only in Edit files', () => {
    expect(answers(ask('edit', { fileName: join(cwd, 'src', 'new', 'b.ts') }))).toEqual(['refuse', 'ask FileChange', 'allow']);
    // Auto never gets here. If it did, it would ask, not allow.
    expect(decide(ask('edit', { fileName: join(cwd, 'a.txt') }) as never, 'auto', cwd)).toMatchObject({ ask: { tool: 'FileChange' } });
    for (const path of ['../out.txt', join(dir, 'out.txt'), `${cwd}/../out.txt`, `${cwd}-other/x`, '.git/config', join(cwd, '.git', 'hooks', 'pre-commit'), '.github/workflows/x.yml', '.vscode/tasks.json', ''])
      expect(answers(ask('edit', { fileName: path }))[2], path).toBe('ask FileChange');
    expect(answers(ask('delete', { path: join(cwd, 'a.txt') }))).toEqual(['refuse', 'ask FileChange', 'ask FileChange']);
  });

  it('is not fooled by a link that leads out of the project', () => {
    mkdirSync(join(dir, 'elsewhere'));
    symlinkSync(join(dir, 'elsewhere'), join(cwd, 'link'), 'junction');
    expect(isInProject(join(cwd, 'link', 'x.txt'), cwd)).toBe(false);
    expect(isInProject(join(cwd, 'src', 'x.txt'), cwd)).toBe(true);
    expect(isInProject('Z:\\nowhere\\x', cwd)).toBe(false);
  });

  it('reading elsewhere, web pages and other tools are asked about', () => {
    expect(answers(ask('read', { path: join(cwd, 'a.txt') }))).toEqual(['allow', 'allow', 'allow']);
    expect(answers(ask('read', { path: join(dir, 'secret.txt') }))).toEqual(['ask OutsideAccess', 'ask OutsideAccess', 'ask OutsideAccess']);
    expect(answers(ask('fetch', { url: 'https://example.com' }))).toEqual(['ask WebFetch', 'ask WebFetch', 'ask WebFetch']);
    expect(answers(ask('other', { a: 1 }, 'github-create_issue'))).toEqual(['refuse', 'ask github-create_issue', 'ask github-create_issue']);
  });
});

describe('reading what Copilot reports', () => {
  const say = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const textOf = (events: RunEvent[]) => events.map((e) => (e.type === 'text' ? e.delta : '')).join('');

  it('separates text around tools, and leaves out thoughts and remarks', () => {
    const t = new CopilotTranslator();
    const events = [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } },
      say('Let me '),
      say('look.'),
      { sessionUpdate: 'tool_call', toolCallId: '1', title: 'Say hi', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi\nrm x', description: 'Say hi' } },
      say('Info: C:/shop/new.txt'),
      { sessionUpdate: 'tool_call_update', toolCallId: '1', content: [] },
      { sessionUpdate: 'tool_call_update', toolCallId: '1', status: 'failed', rawOutput: { message: 'The user rejected this tool call.', code: 'rejected' } },
      say('Done.'),
      { sessionUpdate: 'something_new' },
    ].flatMap((u) => t.push(u));
    expect(textOf(events)).toBe('Let me look.\n\nDone.');
    expect(events.filter((e) => e.type.startsWith('tool'))).toEqual([
      { type: 'tool-start', tool: { id: '1', name: 'Run', summary: 'echo hi', state: 'running' } },
      { type: 'tool-end', id: '1', state: 'denied' },
    ]);
    expect(t.failure()).toBeNull();
  });

  it('names the file of a patch, as GPT models write them', () => {
    const t = new CopilotTranslator();
    const rawInput = '*** Begin Patch\n*** Update File: D:\\shop\\a.txt\n@@\n-papaya\n+mango\n*** End Patch\n';
    expect(t.push({ sessionUpdate: 'tool_call', toolCallId: '1', title: 'apply_patch', kind: 'edit', status: 'pending', rawInput })).toMatchObject([{ tool: { name: 'Edit', summary: 'a.txt', path: 'D:\\shop\\a.txt' } }]);
  });

  it('knows a failure, which Copilot writes as if it were an answer, from an answer about errors', () => {
    const failed = new CopilotTranslator();
    expect(textOf([say('Working'), say('Error: 402 You have no quota')].flatMap((u) => failed.push(u)))).toBe('Working');
    expect(failed.failure()).toBe('Error: 402 You have no quota');
    const fine = new CopilotTranslator();
    expect(textOf([say('Error: that is what the log says. '), say('I fixed it.')].flatMap((u) => fine.push(u)))).toBe('Error: that is what the log says. I fixed it.');
    expect(fine.failure()).toBeNull();
  });

  it('tells the causes of a failure apart', () => {
    const cases: [string, string][] = [
      ['Error: 402 {"error":{"message":"You have no quota","code":"quota_exceeded"}}', 'usage_limit'],
      ['You have exceeded your premium request allowance.', 'usage_limit'],
      ['Error: 429 too many requests', 'rate_limited'],
      ['Authentication required', 'auth'],
      ['Resource not found: Session 11 not found', 'session_missing'],
      ['Error: 503 service unavailable', 'server'],
      ['getaddrinfo ENOTFOUND api.githubcopilot.com', 'network'],
      ['Error: 400 The requested model is not supported', 'unknown'],
    ];
    for (const [text, kind] of cases) expect(classifyCopilotFailure(text).kind, text).toBe(kind);
    expect(classifyCopilotFailure('Error: 400 nope').message).toBe('400 nope');
  });
});

const real = findCopilot();
describe.skipIf(!real)('the real Copilot program, with a scripted model', () => {
  let model: Awaited<ReturnType<typeof startScriptedModel>>;
  const savedEnv = { ...process.env };
  const adapter = createCopilotAdapter();
  beforeAll(async () => {
    model = await startScriptedModel();
  });
  afterAll(() => model.close());
  beforeEach(() => {
    for (const key of Object.keys(process.env)) if (/^(COPILOT_|GH_TOKEN|GITHUB_TOKEN)/i.test(key)) delete process.env[key];
    Object.assign(process.env, { COPILOT_HOME: join(dir, 'home'), COPILOT_PROVIDER_BASE_URL: model.url, COPILOT_PROVIDER_API_KEY: 'x', COPILOT_MODEL: 'script', COPILOT_PROVIDER_MAX_PROMPT_TOKENS: '100000', COPILOT_PROVIDER_MAX_OUTPUT_TOKENS: '4000', COPILOT_OFFLINE: 'true' });
    process.env.COPILOT_ALLOW_ALL = 'true'; // the worst a user can have set: nothing may change because of it
    model.seen.length = 0;
  });
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (/^COPILOT_/i.test(key) && !(key in savedEnv)) delete process.env[key];
  });

  interface Asked {
    tool: string;
    input: Record<string, unknown>;
  }
  async function run(prompt: string, patch: Partial<RunRequest> = {}, answer: (a: Asked) => ApprovalAnswer = () => ({ allowed: true })) {
    const events: RunEvent[] = [];
    const asked: Asked[] = [];
    const handle = await adapter.run(
      {
        prompt, attachments: [], folders: [], readable: [], cwd, account: system, resumeSessionId: null, model: null, effort: null, permissionMode: 'edit-files', instructions: null, bridge: null,
        approve: async (tool, input) => {
          asked.push({ tool, input });
          return answer({ tool, input });
        },
        ...patch,
      },
      (e) => events.push(e),
    );
    const outcome = await handle.finished;
    const tools = new Map<string, ToolUse>();
    for (const e of events) {
      if (e.type === 'tool-start') tools.set(e.tool.id, e.tool);
      if (e.type === 'tool-end') tools.set(e.id, { ...tools.get(e.id)!, state: e.state });
    }
    const session = events.find((e) => e.type === 'session');
    return { outcome, asked, text: events.map((e) => (e.type === 'text' ? e.delta : '')).join(''), tools: [...tools.values()].map((t) => `${t.name} ${t.summary}: ${t.state}`), sessionId: session?.type === 'session' ? session.sessionId : null, model: events.findLast((e) => e.type === 'session')?.model };
  }
  const todo = (...calls: { name: string; args: object; say?: string }[]) => `DO ${JSON.stringify(calls)}`;

  it('is found, and names its models', async () => {
    expect(await adapter.detect()).toMatchObject({ state: 'ready', version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    expect(adapter.models.length).toBeGreaterThan(5);
  });

  it('answers, uses a tool, and follows the instructions of the project', async () => {
    const r = await run(todo({ say: 'Let me look.', name: 'view', args: { path: join(cwd, 'a.txt') } }), { instructions: 'Write short sentences.' });
    expect(r).toMatchObject({ text: 'Let me look.\n\nAll done, **boss**.', tools: ['Read a.txt: done'], asked: [], outcome: { status: 'complete', error: null, inputTokens: 200, outputTokens: 14 } });
    expect(model.seen.at(-1)!.messages.find((m) => m.role === 'tool')!.text).toContain('papaya');
    expect(model.seen[0]!.messages.find((m) => m.role === 'user')!.text).toContain('Instructions for this project. Follow them in this whole conversation:\nWrite short sentences.');
  });

  it('in Read only has nothing to change files with', async () => {
    const r = await run(todo({ name: 'create', args: { path: join(cwd, 'no.txt'), file_text: 'x' } }, { name: 'powershell', args: { command: 'echo x > no.txt', description: 'd' } }), { permissionMode: 'read-only' });
    expect(model.seen[0]!.tools.sort()).toEqual(['glob', 'grep', 'view']);
    expect(existsSync(join(cwd, 'no.txt'))).toBe(false);
    expect(r.asked).toEqual([]);
    expect(r.tools.every((t) => t.endsWith('failed'))).toBe(true);
  });

  it('in Edit files changes the project by itself, and asks about everything else', async () => {
    mkdirSync(join(cwd, '.vscode'));
    const r = await run(
      todo(
        { name: 'create', args: { path: join(cwd, 'new.txt'), file_text: 'hello' } },
        { name: 'create', args: { path: `${cwd}/../outside.txt`, file_text: 'x' } },
        { name: 'create', args: { path: join(cwd, '.vscode', 'tasks.json'), file_text: '{}' } },
        { name: 'powershell', args: { command: 'echo hi > ran.txt', description: 'A harmless greeting' } },
      ),
    );
    expect(readFileSync(join(cwd, 'new.txt'), 'utf8')).toBe('hello');
    // The temp folder counts as Copilot's own ground, so only the question about the file itself comes for the second one.
    expect(r.asked.map((a) => a.tool)).toEqual(['FileChange', 'FileChange', 'PowerShell']);
    expect(r.asked[0]!.input.file_path).toContain('outside.txt');
    expect(r.asked[2]!.input).toEqual({ command: 'echo hi > ran.txt' });
    expect(existsSync(join(cwd, 'ran.txt'))).toBe(true);
    expect(r.text).toBe('All done, **boss**.'); // without Copilot's own remarks
  });

  it('in Ask first asks before every change, and a refusal changes nothing', async () => {
    const r = await run(todo({ name: 'edit', args: { path: join(cwd, 'a.txt'), old_str: 'papaya', new_str: 'mango' } }), { permissionMode: 'ask-first' }, () => ({ allowed: false, reason: 'no' }));
    expect(r.asked).toMatchObject([{ tool: 'FileChange', input: { diff: expect.stringContaining('+mango') } }]);
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('papaya\n');
    expect(r.tools).toEqual(['Edit a.txt: denied']);
    expect(r.outcome).toMatchObject({ status: 'complete', finalText: expect.stringContaining('refused') });
  });

  it('is told why something was refused, and goes on', async () => {
    const r = await run(todo({ name: 'powershell', args: { command: 'npm publish', description: 'd' } }), {}, () => ({ allowed: false, reason: 'The user refused this action. They said: use a dry run', said: true }));
    expect(r.outcome.status).toBe('complete');
    expect(r.text).toBe('All done, **boss**.');
    expect(model.seen.at(-1)!.messages.findLast((m) => m.role === 'user')!.text).toContain('They said: use a dry run');
  });

  it('uses the tools of Smurfy, and the token stays off the command line', async () => {
    const bridge = createBridge();
    const calls: unknown[] = [];
    const { link, close } = await bridge.open({ impatient: true, approve: async () => ({ allowed: false, reason: '' }), tools: [{ name: 'finish_step', description: 'd', inputSchema: { type: 'object', properties: { done: { type: 'boolean' } } }, call: async (input) => (calls.push(input), 'Noted.') }] });
    for (const permissionMode of ['read-only', 'edit-files'] as const) {
      const r = await run(todo({ name: 'smurfy-finish_step', args: { done: true } }), { bridge: link, permissionMode });
      expect(r).toMatchObject({ asked: [], tools: ['smurfy-finish_step smurfy-finish_step: done'] });
    }
    expect(calls).toEqual([{ done: true }, { done: true }]);
    close();
    bridge.stop();
  });

  it('remembers a session in a new process, without repeating it, and says if it is gone', async () => {
    const first = await run('The word is mango.');
    const second = await run('Which word?', { resumeSessionId: first.sessionId });
    expect(second).toMatchObject({ sessionId: first.sessionId, text: 'All done, **boss**.', outcome: { status: 'complete' } });
    expect(model.seen.at(-1)!.messages.map((m) => m.text).join('\n')).toContain('The word is mango.');
    const gone = await run('Hello?', { resumeSessionId: '11111111-2222-3333-4444-555555555555' });
    expect(gone.outcome).toMatchObject({ status: 'failed', error: { kind: 'session_missing' } });
  });

  it('sees attached pictures, and may use the other folders of the project', async () => {
    const [kept, more] = [join(dir, 'kept files'), join(dir, 'more')];
    for (const folder of [kept, more]) mkdirSync(folder);
    const [photo, note] = [join(kept, 'my photo.png'), join(kept, 'note.txt')];
    copyFileSync('resources/icon.png', photo);
    writeFileSync(note, 'the word is guava');
    const r = await run(
      todo({ name: 'view', args: { path: note } }, { name: 'create', args: { path: join(more, 'b.txt'), file_text: 'x' } }, { name: 'create', args: { path: join(kept, 'c.txt'), file_text: 'x' } }),
      { attachments: [{ path: photo, picture: 'image/png' }, { path: note, picture: null }], folders: [more], readable: [kept] },
      () => ({ allowed: false, reason: 'No.' }),
    );
    expect(model.seen[0]!.pictures).toBe(1);
    expect(model.seen[0]!.messages.at(-1)!.text).toContain(note);
    expect(model.seen.some((s) => s.messages.some((m) => m.role === 'tool' && m.text.includes('guava')))).toBe(true);
    expect(r.asked.map((a) => a.input.file_path)).toEqual([join(kept, 'c.txt')]);
    expect(existsSync(join(more, 'b.txt'))).toBe(true);
    expect(existsSync(join(kept, 'c.txt'))).toBe(false);
  });

  it('says what fills its memory without a model, and makes room', async () => {
    const said = await run('The word is mango.');
    expect(said.outcome.context).toMatchObject({ size: expect.any(Number) as number });
    expect(said.outcome.context!.used).toBeGreaterThan(1000);
    expect(said.text).toBe('All done, **boss**.'); // the description of the memory is no part of the reply
    expect(model.seen).toHaveLength(1);
    expect(said.outcome.context!.parts!.map((p) => p.name)).toEqual(expect.arrayContaining(['System Prompt', 'Messages', 'Free Space']));
    const compacted = await run(COMPACT, { resumeSessionId: said.sessionId });
    expect(compacted.outcome).toMatchObject({ status: 'complete', compacted: true });
    expect(said.outcome.compacted).toBe(false);
    expect(said.model).toBe('script'); // from Copilot's record of the session
  });

  it('reports failures as failures, and stops when told to', async () => {
    expect((await run('FAIL402 You have no quota')).outcome).toMatchObject({ status: 'failed', error: { kind: 'usage_limit', message: expect.stringContaining('You have no quota') } });
    expect((await run('FAIL400')).outcome).toMatchObject({ status: 'failed', error: { kind: 'unknown' } });
    const events: RunEvent[] = [];
    const handle = await adapter.run({ prompt: 'SLOW', attachments: [], folders: [], readable: [], cwd, account: system, resumeSessionId: null, model: null, effort: null, permissionMode: 'read-only', instructions: null, bridge: null, approve: null }, (e) => events.push(e));
    while (!events.some((e) => e.type === 'text')) await new Promise((r) => setTimeout(r, 50));
    const from = Date.now();
    handle.cancel();
    expect(await handle.finished).toMatchObject({ status: 'stopped', error: null });
    expect(Date.now() - from).toBeLessThan(5000);
  });

  it('leaves nothing behind when it checks an account, and nothing else is touched', async () => {
    const said = await run('hello');
    expect(await adapter.checkAccount(system)).toMatchObject({ status: 'connected' });
    expect(readdirSync(join(dir, 'home', 'session-state'))).toEqual([said.sessionId]);
    await forgetEmptySession(join(dir, 'home'), said.sessionId);
    await forgetEmptySession(join(dir, 'home'), '..');
    expect(existsSync(join(dir, 'home', 'session-state', said.sessionId!, 'events.jsonl'))).toBe(true);
  });

  it('never uses another sign-in for an added account', async () => {
    for (const key of Object.keys(process.env)) if (/^COPILOT_/i.test(key)) delete process.env[key];
    process.env.GH_TOKEN = 'gho_not_a_real_token';
    expect(await adapter.checkAccount({ id: 'p', kind: 'profile', configDir: join(dir, 'own') })).toMatchObject({ status: 'signed-out', identity: null });
    delete process.env.GH_TOKEN;
  });
});

describe('a tool that waits for the user', () => {
  it('shows signs of life, so Copilot keeps waiting', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const bridge = createBridge();
    let finish!: (text: string) => void;
    const { link } = await bridge.open({ impatient: true, approve: async () => ({ allowed: false, reason: '' }), tools: [{ name: 'assign_task', description: 'd', inputSchema: {}, call: () => new Promise((done) => (finish = done)) }] });
    const response = await fetch(link.url, { method: 'POST', headers: { Authorization: `Bearer ${link.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'assign_task', arguments: {}, _meta: { progressToken: 3 } } }) });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    vi.advanceTimersByTime(45_000);
    finish('Started.');
    const messages = (await response.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as { method?: string; id?: number; params?: object });
    expect(messages).toMatchObject([
      { method: 'notifications/progress', params: { progressToken: 3, progress: 1 } },
      { method: 'notifications/progress', params: { progressToken: 3, progress: 2 } },
      { id: 7, result: { content: [{ text: 'Started.' }] } },
    ]);
    bridge.stop();
    vi.useRealTimers();
  });
});
