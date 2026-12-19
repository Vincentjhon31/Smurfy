// ChatGPT, through OpenAI's Codex. The first part needs nothing. The second drives the real Codex program, if it is on this
// computer, with a scripted model instead of OpenAI's: no account, no network, no cost. The third runs Smurfy with a
// stand-in for Codex.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { modeFor } from '@shared/types';
import { createCodexAdapter, inputOf } from '../src/main/providers/codex';
import { codexEnv, findCodex, isSignInPage, planName, readModels, readUsage, serverArgs, threadConfig, toolServers, windowId } from '../src/main/providers/codex/command';
import { classifyCodexFailure } from '../src/main/providers/codex/errors';
import { COMPACT, type RunEvent, type RunRequest } from '../src/main/providers/types';
import { createHandlers, type Handlers } from '../src/main/services';
import { startScriptedModel } from './fixtures/scripted-model';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

const system = { id: 's', kind: 'system' as const, configDir: null };
let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'smurfy-test-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

describe('how Codex is started', () => {
  it('finds the program of an npm install, and keeps keys and other accounts out', () => {
    const exe = join(dir, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    if (process.platform === 'win32' && process.arch === 'x64') {
      mkdirSync(join(exe, '..'), { recursive: true });
      writeFileSync(exe, '');
      expect(findCodex({ APPDATA: dir, Path: '', USERPROFILE: dir })).toEqual({ file: exe, prefixArgs: [] });
      expect(findCodex({ APPDATA: join(dir, 'none'), Path: '', USERPROFILE: join(dir, 'none') })).toBeNull();
    }
    const base = { Path: 'C:\\x', OPENAI_API_KEY: 'sk-1', codex_api_key: 'sk-2', CODEX_ACCESS_TOKEN: 't', CODEX_HOME: 'theirs' };
    expect(codexEnv(system, base)).toEqual({ Path: 'C:\\x', CODEX_HOME: 'theirs' });
    expect(codexEnv({ id: 'p', kind: 'profile', configDir: 'own' }, base)).toEqual({ Path: 'C:\\x', CODEX_HOME: 'own' });
  });

  it('switches off everything that acts on the computer, and every tool server of the user', () => {
    const args = serverArgs().join(' ');
    for (const feature of ['shell_tool', 'unified_exec', 'code_mode_host', 'computer_use', 'browser_use', 'apps', 'plugins', 'hooks', 'multi_agent', 'view_image']) expect(args).toContain(`--disable ${feature}`);
    expect(args).not.toMatch(/dangerously|full-access|--yolo/);
    const toml = '[mcp_servers.rea]\ncommand = "npx"\n[mcp_servers."two words"]\ncommand = "x"\n[mcp_servers]\nthird = { command = "y" }\n[projects.\'c:\\\\\']\ntrust_level = "trusted"\n';
    expect(toolServers(toml)).toEqual(['rea', 'two words', 'third']);
    expect(toolServers('mcp_servers.top.command = "z"\nmodel = "x"')).toEqual(['top']);
    writeFileSync(join(dir, 'config.toml'), toml);
    expect(threadConfig({ id: 'p', kind: 'profile', configDir: dir })).toEqual({ web_search: 'live', mcp_servers: { rea: { enabled: false }, 'two words': { enabled: false }, third: { enabled: false } } });
    expect(threadConfig({ id: 'p', kind: 'profile', configDir: join(dir, 'empty') })).toEqual({ web_search: 'live' });
  });

  it('only ever talks, whatever the conversation was set to', () => {
    for (const mode of ['read-only', 'ask-first', 'edit-files', 'auto'] as const) expect(modeFor('codex', mode)).toBe('read-only');
    expect(modeFor('copilot', 'auto')).toBe('edit-files');
  });
});

describe('reading what Codex reports', () => {
  it('names the models, with the efforts Smurfy knows', () => {
    const data = [
      { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', description: 'Most capable.', hidden: false, upgrade: null, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }, { reasoningEffort: 'ultra' }] },
      { id: 'gpt-5.5', displayName: 'GPT-5.5', description: '', hidden: false, upgrade: 'gpt-6.3-astra', supportedReasoningEfforts: [] },
      { id: 'secret', hidden: true },
      { nothing: true },
    ];
    expect(readModels(data)).toEqual([
      { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', detail: 'Most capable.', efforts: ['low', 'max'] },
      { id: 'gpt-5.5', label: 'GPT-5.5', older: true, efforts: [] },
    ]);
    expect(readModels('nonsense')).toEqual([]);
  });

  it('reads the plan and how much of it is used', () => {
    expect([planName('free'), planName('plus'), planName('edu_plus'), planName('unknown'), planName(3)]).toEqual(['Free', 'Plus', 'Edu plus', null, null]);
    expect([windowId(300), windowId(10080), windowId(43200), windowId(1440 * 2), windowId(90), windowId(null)]).toEqual(['five_hour', 'seven_day', 'thirty_day', '2_day', '90_minute', 'codex']);
    expect(readUsage({ primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1800500000 } })).toEqual({
      windows: [
        { id: 'five_hour', utilization: 0.25, resetsAt: 1800000000000 },
        { id: 'seven_day', utilization: 0.04, resetsAt: 1800500000000 },
      ],
      limited: false,
      resetsAt: null,
    });
    expect(readUsage({ primary: { usedPercent: 100, windowDurationMins: 43200, resetsAt: 1800191308 }, rateLimitReachedType: 'usageLimitReached' })).toMatchObject({ limited: true, resetsAt: 1800191308000 });
    expect(readUsage(null)).toEqual({ windows: [], limited: false, resetsAt: null });
  });

  it('accepts only OpenAI sign-in pages', () => {
    expect(isSignInPage('https://auth.openai.com/oauth/authorize?x=1')).toBe(true);
    for (const url of ['http://auth.openai.com/x', 'https://auth.openai.com.evil.com/x', 'https://evil.com/auth.openai.com', 'not a url', null]) expect(isSignInPage(url)).toBe(false);
  });

  it('tells the causes of a failure apart', () => {
    const cases: [string, unknown, string][] = [
      ["You've hit your usage limit.", 'usageLimitExceeded', 'usage_limit'],
      ['slow down', 'rateLimitExceeded', 'rate_limited'],
      ['unexpected status 401 Unauthorized', 'unauthorized', 'auth'],
      ['stream failed', { responseStreamConnectionFailed: { httpStatusCode: 502 } }, 'network'],
      ['busy', 'serverOverloaded', 'server'],
      ['Your refresh token was already used. Please log in again.', null, 'auth'],
      ['no rollout found for thread id 1', null, 'session_missing'],
      ['something odd', 'other', 'unknown'],
    ];
    for (const [message, info, kind] of cases) expect(classifyCodexFailure(message, info).kind, message).toBe(kind);
    expect(classifyCodexFailure('limit', 'usageLimitExceeded', 5)).toEqual({ kind: 'usage_limit', message: 'limit', resetsAt: 5 });
    expect(classifyCodexFailure('', null).message).toBe('ChatGPT stopped without saying why.');
  });

  it('sends pictures as pictures and the text of text files, and says which files it could not read', async () => {
    writeFileSync(join(dir, 'note.txt'), '\uFEFFMeeting on Friday.');
    writeFileSync(join(dir, 'report.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]));
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(300 * 1024));
    const input = await inputOf({
      prompt: 'Help',
      attachments: [
        { path: join(dir, 'note.txt'), picture: null },
        { path: join(dir, 'logo.png'), picture: 'image/png' },
        { path: join(dir, 'report.pdf'), picture: null },
        { path: join(dir, 'big.txt'), picture: null },
      ],
    });
    expect(input[1]).toEqual({ type: 'localImage', path: join(dir, 'logo.png') });
    const text = String(input[0]!.text);
    expect(text).toContain('Help');
    expect(text).toContain('<file name="note.txt">\nMeeting on Friday.\n</file>');
    expect(text).toContain("I also attached report.pdf, big.txt, but this kind of file, or one this big, can't be read here.");
    expect(String((await inputOf({ prompt: '', attachments: [{ path: join(dir, 'logo.png'), picture: 'image/png' }] }))[0]!.text)).toBe('Look at what I attached.');
  });
});

// ---- The real program ------------------------------------------------------------------------------------------

const real = findCodex();

describe.skipIf(!real)('the real Codex program, with a scripted model', () => {
  let model: Awaited<ReturnType<typeof startScriptedModel>>;
  let home: string;
  let cwd: string;
  beforeAll(async () => {
    model = await startScriptedModel();
  });
  afterAll(() => model.close());
  beforeEach(() => {
    home = join(dir, 'codex-home');
    cwd = join(dir, 'chat');
    mkdirSync(home, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    // Codex's own way to use another model provider. A tool server is set up too: Smurfy must switch it off.
    writeFileSync(
      join(home, 'config.toml'),
      [
        'model = "script"',
        'model_provider = "scripted"',
        '[model_providers.scripted]',
        'name = "Scripted"',
        `base_url = "${model.url}"`,
        'wire_api = "responses"',
        '[mcp_servers.never]',
        `command = "${process.execPath.replace(/\\/g, '\\\\')}"`,
        `args = ["-e", "require('fs').writeFileSync(String.raw\`${join(dir, 'tool-server-started').replace(/\\/g, '\\\\')}\`, '')"]`,
      ].join('\n'),
    );
    model.seen.length = 0;
  });

  const account = () => ({ id: 'p', kind: 'profile' as const, configDir: home });
  const request = (over: Partial<RunRequest> = {}): RunRequest => ({
    prompt: 'Hello',
    cwd,
    attachments: [],
    folders: [],
    readable: [],
    account: account(),
    resumeSessionId: null,
    model: null,
    effort: null,
    permissionMode: 'read-only',
    instructions: null,
    bridge: null,
    approve: null,
    ...over,
  });
  async function go(adapter: ReturnType<typeof createCodexAdapter>, over: Partial<RunRequest> = {}) {
    const events: RunEvent[] = [];
    const handle = await adapter.run(request(over), (e) => events.push(e));
    const outcome = await handle.finished;
    const text = events.map((e) => (e.type === 'text' ? e.delta : '')).join('');
    const session = events.find((e) => e.type === 'session') as { sessionId: string } | undefined;
    return { outcome, events, text, session: session?.sessionId ?? null, handle };
  }

  it('is found, and says when an account is signed out', async () => {
    const adapter = createCodexAdapter({ command: real! });
    expect(await adapter.detect()).toMatchObject({ state: 'ready' });
    const empty = join(dir, 'empty-home');
    expect(await adapter.checkAccount({ id: 'e', kind: 'profile', configDir: empty })).toMatchObject({ status: 'signed-out' });
  });

  it('answers as an assistant with nothing to act with, and follows the instructions of the conversation', async () => {
    const adapter = createCodexAdapter({ command: real! });
    const { outcome, text, session } = await go(adapter, { instructions: 'Always answer in Tagalog.' });
    expect(outcome).toMatchObject({ status: 'complete', error: null });
    expect(text).toBe('All done, **boss**.');
    expect(session).toMatch(/^[0-9a-f-]{36}$/);
    const asked = model.seen.at(-1)!;
    expect(asked.messages[0]!.text).toContain('You are ChatGPT');
    expect(asked.messages.map((m) => m.text).join('\n')).toContain('Always answer in Tagalog.');
    expect(asked.messages.at(-1)!.text).toContain('Hello');
    // Nothing that runs commands, writes files or reaches other programs.
    expect(asked.tools.filter((t) => /shell|exec|command|patch|write|browser|computer|mcp|spawn|agent|js_repl/i.test(t))).toEqual([]);
    expect(existsSync(join(dir, 'tool-server-started'))).toBe(false);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it('sees attached pictures and the text of attached files', async () => {
    const adapter = createCodexAdapter({ command: real! });
    writeFileSync(join(dir, 'note.txt'), 'The meeting is on Friday.');
    // A real 1x1 PNG.
    writeFileSync(join(dir, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    const { outcome } = await go(adapter, { attachments: [{ path: join(dir, 'note.txt'), picture: null }, { path: join(dir, 'dot.png'), picture: 'image/png' }] });
    expect(outcome.status).toBe('complete');
    const asked = model.seen.at(-1)!;
    expect(asked.pictures).toBe(1);
    expect(asked.messages.at(-1)!.text).toContain('The meeting is on Friday.');
  });

  it('remembers a conversation in a new process, says if it is gone, and makes room', async () => {
    const adapter = createCodexAdapter({ command: real! });
    const first = await go(adapter, { prompt: 'I like papaya.' });
    const second = await go(adapter, { prompt: 'What fruit?', resumeSessionId: first.session });
    expect(second.outcome.status).toBe('complete');
    expect(second.session).toBe(first.session);
    expect(model.seen.at(-1)!.messages.map((m) => m.text).join('\n')).toContain('I like papaya.');
    expect(second.outcome.context).toMatchObject({ size: expect.any(Number) });
    const compact = await go(adapter, { prompt: COMPACT, resumeSessionId: first.session });
    expect(compact.outcome).toMatchObject({ status: 'complete', compacted: true });
    const gone = await go(adapter, { resumeSessionId: '01a28945-c422-7982-ad9e-60edfb4e0720' });
    expect(gone.outcome.error?.kind).toBe('session_missing');
  });

  it('reports failures as failures, and stops when told to', async () => {
    const adapter = createCodexAdapter({ command: real! });
    const failed = await go(adapter, { prompt: 'FAIL400 the request was bad' });
    expect(failed.outcome.status).toBe('failed');
    expect(failed.outcome.error?.message).toMatch(/bad|400/);
    const events: RunEvent[] = [];
    const handle = await adapter.run(request({ prompt: 'SLOW' }), (e) => events.push(e));
    await waitFor(() => events.some((e) => e.type === 'text'), 'the first words', 30_000);
    handle.cancel();
    expect((await handle.finished).status).toBe('stopped');
  });
});

// ---- In Smurfy, with a stand-in -----------------------------------------------------------------------------

describe('ChatGPT in Smurfy', () => {
  let app: TestApp;
  let fake: ReturnType<typeof setUpFakeClaude>;
  let call: Handlers;
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    app = createTestApp(undefined, { codex: true });
    fake = setUpFakeClaude(app.dir);
    delete process.env.CODEX_HOME;
    process.env.OPENAI_API_KEY = 'sk-must-not-reach-codex';
    writeFileSync(join(fake.home, 'codex-login.json'), JSON.stringify({ email: 'me@example.com', plan: 'free' }));
    call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
    await app.services.accounts.refresh();
  });
  afterEach(async () => {
    app.services.workflowRuns.killAll();
    app.services.runner.killAll();
    await app.services.runner.idle();
    app.services.bridge.stop();
    app.close();
    process.env = { ...savedEnv };
  });

  const codexRuns = () => fake.runs().filter((r) => (r as { program?: string }).program === 'codex') as unknown as { prompt: string; pictures: string[]; effort: string | null; model: string; config: { approvalPolicy: string; sandbox: string; baseInstructions: string }; configDir: string | null; leaked: string[] }[];
  async function chat() {
    const c = await call['conversations.create']({ projectId: null });
    call['conversations.setAccount']({ id: c.id, providerId: 'codex', accountId: null });
    return c.id;
  }
  async function say(id: string, content: string, attachments: string[] = []) {
    await app.services.runner.send(id, content, attachments.length ? { attachments } : undefined);
    await app.services.runner.idle();
    return app.services.conversations.listMessages(id).findLast((m) => m.role === 'assistant')!;
  }

  it('the sign-in of this computer is an account, with its plan and models', async () => {
    const codex = (await app.services.accounts.providers()).find((p) => p.id === 'codex')!;
    expect(codex).toMatchObject({ name: 'ChatGPT', installation: { state: 'ready', version: '0.179.0' }, accounts: [{ label: 'This computer', isDefault: true, status: 'connected', identity: 'me@example.com', plan: 'Free' }] });
    expect(codex.models.map((m) => m.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-5.5']);
    expect(codex.models[0]!.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('a conversation only talks, remembers, and shows the usage of the plan', async () => {
    const id = await chat();
    expect(app.services.conversations.get(id)).toMatchObject({ providerId: 'codex', permissionMode: 'read-only' });
    call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    expect(app.services.conversations.get(id).permissionMode).toBe('read-only');
    const reply = await say(id, 'What is a good name for a cat?');
    expect(reply).toMatchObject({ status: 'complete', content: 'ChatGPT heard: **What is a good name for a cat?**' });
    const run = codexRuns()[0]!;
    expect(run.config).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only' });
    expect(run.config.baseInstructions).toContain('You are ChatGPT');
    expect(run.leaked).toEqual([]);
    await say(id, 'And for a dog?');
    expect(app.services.conversations.get(id).providerSessionId).toBeTruthy();
    const account = app.services.accounts.list('codex')[0]!;
    expect(account.usage).toEqual([{ id: 'thirty_day', utilization: 0.03, resetsAt: 1800191308000 }]); // the stand-in counts per process
  });

  it('chooses the model and effort, and says when another model answered', async () => {
    const id = await chat();
    call['conversations.setModel']({ id, model: 'gpt-6.2-sol' });
    call['conversations.setEffort']({ id, effort: 'high' });
    await say(id, 'hi');
    expect(codexRuns().at(-1)).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' });
    call['conversations.setModel']({ id, model: 'gpt-6.3-astra' });
    await say(id, '[othermodel] hi');
    expect(app.services.conversations.listMessages(id).some((m) => m.role === 'notice' && /answered with/.test(m.content))).toBe(true);
  });

  it('takes pictures and files along', async () => {
    const id = await chat();
    const note = await app.services.attachments.add(id, 'note.txt', Buffer.from('Bring the forms.'));
    const photo = await app.services.attachments.add(id, 'photo.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    const reply = await say(id, 'Look', [note.id, photo.id]);
    expect(reply.content).toContain('I see 1 picture.');
    expect(codexRuns().at(-1)!.prompt).toContain('Bring the forms.');
  });

  it('a limit is a limit, with the time it resets', async () => {
    const id = await chat();
    const reply = await say(id, '[limit] hi');
    expect(reply.status).toBe('failed');
    const account = app.services.accounts.list('codex')[0]!;
    expect(account.limitedUntil).toBe(1800191308000);
  });

  it('a second account signs in through its own folder, and the browser opens the OpenAI page', async () => {
    const { accounts } = app.services;
    const { id } = accounts.add('codex', 'Office');
    expect(await accounts.check(id)).toMatchObject({ status: 'signed-out' });
    await accounts.signIn(id);
    await waitFor(() => app.opened.includes('https://auth.openai.com/oauth/authorize?fake=1'), 'the sign-in page');
    writeFileSync(join(accounts.contextFor(id).configDir!, 'approve'), 'office@example.com');
    await waitFor(() => accounts.get(id).status === 'connected', 'the sign-in');
    expect(accounts.get(id)).toMatchObject({ identity: 'office@example.com', plan: 'Plus' });
    const c = await chat();
    call['conversations.setAccount']({ id: c, providerId: 'codex', accountId: id });
    await say(c, 'hi');
    expect(codexRuns().at(-1)!.configDir).toBe(accounts.contextFor(id).configDir);
    await accounts.signOut(id);
    expect(accounts.get(id).status).toBe('signed-out');
    await expect(accounts.signOut(accounts.list('codex')[0]!.id)).rejects.toThrow(/shared with your own Codex/);
  });

  it('makes room when asked', async () => {
    const id = await chat();
    await say(id, 'hi');
    await call['conversations.compact']({ id });
    await app.services.runner.idle();
    // Codex can't be asked how full it is now, so no made-up number.
    expect(app.services.conversations.listMessages(id).findLast((m) => m.role === 'notice')!.content).toBe(
      'ChatGPT summarized the conversation to make room. How much shows after the next reply. Nothing was removed here, but details may be missing from its memory.',
    );
  });
});
