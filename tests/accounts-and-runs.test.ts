// Accounts and runs, end to end through the services, with tests/fixtures/fake-claude.mjs as the provider.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, Message, SignInUpdate } from '@shared/types';
import { bundledMigrations, openDatabase, runMigrations } from '../src/main/db/client';
import { buildPrompt, carryOver } from '../src/main/services/handover';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let folder: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  app = createTestApp();
  fake = setUpFakeClaude(app.dir);
  folder = join(app.dir, 'shop-api');
  mkdirSync(folder);
});
afterEach(async () => {
  app.services.accounts.stopAll();
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.close();
  process.env = { ...savedEnv };
});

const systemAccount = async () => (await app.services.accounts.refresh())[0]!.accounts.find((a) => a.kind === 'system')!;
const signIns = () => app.events.filter((e) => e.event === 'signin.changed').map((e) => e.payload as SignInUpdate);
const newConversation = (permissionMode: 'read-only' | 'edit-files' = 'read-only', projectId: string | null = null) => app.services.conversations.create({ projectId, permissionMode });

/** Adds an account and finishes its sign-in as `email`. */
async function connect(label: string, email: string, plan = 'max'): Promise<Account> {
  const { accounts } = app.services;
  const account = accounts.add('claude-code', label);
  await accounts.signIn(account.id);
  const dir = accounts.contextFor(account.id).configDir!;
  writeFileSync(join(dir, 'approve.json'), JSON.stringify({ email, subscriptionType: plan }));
  await waitFor(() => signIns().some((s) => s.accountId === account.id && s.phase === 'finished'), `${label} to sign in`);
  return accounts.get(account.id);
}

async function say(id: string, content: string): Promise<Message> {
  const { reply } = await app.services.runner.send(id, content);
  await app.services.runner.idle();
  return app.services.conversations.listMessages(id).find((m) => m.id === reply.id)!;
}

describe('accounts', () => {
  it("finds the computer's own sign-in and makes it the default", async () => {
    const account = await systemAccount();
    expect(account).toMatchObject({ label: 'This computer', isDefault: true, status: 'connected', identity: 'me@example.com', plan: 'team' });
    await app.services.accounts.refresh();
    expect(app.services.accounts.list()).toHaveLength(1); // not added twice
    await expect(app.services.accounts.remove(account.id)).rejects.toThrow(/own sign-in/);
    await expect(app.services.accounts.signOut(account.id)).rejects.toThrow(/your own terminal/);
  });

  it('signs in to a second account in its own folder and leaves the first alone', async () => {
    await systemAccount();
    const second = await connect('Personal', 'second@example.com');
    expect(second).toMatchObject({ status: 'connected', identity: 'second@example.com', isDefault: false, statusDetail: null });
    const dir = app.services.accounts.contextFor(second.id).configDir!;
    expect(dir).toBe(join(app.dir, 'accounts', 'claude-code', second.id));
    expect((await systemAccount()).identity).toBe('me@example.com');
    const phases = signIns().filter((s) => s.accountId === second.id).map((s) => s.phase);
    expect(phases).toEqual(['starting', 'waiting', 'finished']);
  });

  it('stores no credential in the database', async () => {
    await systemAccount();
    const second = await connect('Personal', 'second@example.com');
    const row = app.ctx.sqlite.prepare('select * from provider_accounts where id = ?').get(second.id) as Record<string, unknown>;
    expect(Object.keys(row).filter((k) => /token|secret|password|key|credential/i.test(k))).toEqual([]);
    expect(row.profile_dir).toBe(second.id);
  });

  it('says so when a second account turns out to be the same one', async () => {
    await systemAccount();
    const twin = await connect('Oops', 'me@example.com', 'team');
    expect(twin.statusDetail).toBe('Signed in to the same account as “This computer”.');
  });

  it('reopens the sign-in page, and cancels a sign-in', async () => {
    const account = app.services.accounts.add('claude-code', 'Later');
    await app.services.accounts.signIn(account.id);
    await waitFor(() => signIns().some((s) => s.phase === 'waiting'), 'the sign-in page');
    await app.services.accounts.reopenSignInPage(account.id);
    expect(app.opened).toEqual(['https://claude.ai/oauth/authorize?fake=1']);
    app.services.accounts.cancelSignIn(account.id);
    expect(signIns().at(-1)).toMatchObject({ phase: 'cancelled' });
    await expect(app.services.accounts.reopenSignInPage(account.id)).rejects.toThrow(/no longer waiting/);
    expect(app.services.accounts.get(account.id).status).toBe('signed-out');
  });

  it('renames, changes the default, signs out, and removes the folder but not the conversations', async () => {
    const { accounts, conversations, runner } = app.services;
    const own = await systemAccount();
    const second = await connect('Personal', 'second@example.com');
    expect(() => accounts.rename(second.id, 'this COMPUTER')).toThrow(/already have an account/);
    accounts.rename(second.id, 'Home');
    accounts.setDefault(second.id);
    expect(accounts.list().filter((a) => a.isDefault).map((a) => a.label)).toEqual(['Home']);
    const c = newConversation();
    runner.setAccount(c.id, second.id);
    const dir = accounts.contextFor(second.id).configDir!;
    expect((await accounts.signOut(second.id)).status).toBe('signed-out');
    await accounts.remove(second.id);
    expect(existsSync(dir)).toBe(false);
    expect(conversations.get(c.id).accountId).toBeNull();
    expect(accounts.get(own.id).isDefault).toBe(true);
  });

  it('reports a missing or outdated Claude Code in plain words', async () => {
    process.env.SMURFY_FAKE_VERSION = '2.1.100';
    const [provider] = await app.services.accounts.providers(true);
    expect(provider!.installation).toMatchObject({ state: 'broken', version: '2.1.100' });
    expect(provider!.installation.problem).toMatch(/claude update/);
    const c = newConversation();
    app.services.accounts.add('claude-code', 'X');
    app.ctx.sqlite.prepare("update provider_accounts set status = 'connected'").run();
    await expect(app.services.runner.send(c.id, 'hi')).rejects.toThrow(/claude update/);
    expect(app.services.conversations.listMessages(c.id)).toHaveLength(0); // nothing half-saved
  });
});

describe('runs', () => {
  it('streams a reply, saves it, and resumes the same session next time', async () => {
    await systemAccount();
    const p = await app.services.projects.create('Shop API', folder);
    app.services.projects.update(p.id, { instructions: 'Use tabs.' });
    const c = newConversation('read-only', p.id);
    const reply = await say(c.id, 'hello there');
    expect(reply).toMatchObject({ role: 'assistant', status: 'complete', content: 'You said: **hello there**', model: 'claude-opus-5-5' });
    expect(reply.meta).toMatchObject({ inputTokens: 100, outputTokens: 7 });
    expect(reply.meta.durationMs).toBeGreaterThan(0);
    let streamed = '';
    for (const e of app.events) {
      if (e.event !== 'run.text') continue;
      const { offset, delta } = e.payload as { offset: number; delta: string };
      expect(offset).toBe(streamed.length); // no gaps, no repeats
      streamed += delta;
    }
    expect(streamed).toBe(reply.content);
    expect(app.services.conversations.get(c.id)).toMatchObject({ status: 'idle', title: 'hello there' });

    await say(c.id, 'and again');
    const [first, second] = fake.runs();
    expect(first!.cwd.toLowerCase()).toContain('shop-api');
    expect(first!.args.join(' ')).toContain('--append-system-prompt Use tabs.');
    expect(first!.leaked).toEqual([]);
    expect(second!.args).toContain('--resume');
    expect(second!.prompt).toBe('and again'); // the session already knows the rest
  });

  it('starts in the real folder path, because Claude Code refuses to read through short names like JOHNSM~1', async () => {
    await systemAccount();
    const p = await app.services.projects.create('Shop API', folder);
    await say(newConversation('read-only', p.id).id, 'hi');
    await say(newConversation().id, 'hi');
    const [inProject, without] = fake.runs();
    expect(inProject!.cwd).toBe(realpathSync.native(folder));
    expect(without!.cwd).toBe(realpathSync.native(without!.cwd));
  });

  it('keeps usage per account', async () => {
    const account = await systemAccount();
    await say(newConversation().id, 'hi');
    const after = app.services.accounts.get(account.id);
    expect(after.usage.find((u) => u.id === 'seven_day')?.utilization).toBe(0.42);
    expect(after.limitedUntil).toBeNull();
    expect(after.lastUsedAt).not.toBeNull();
  });

  it('sends changed project instructions to a session that already started', async () => {
    await systemAccount();
    const p = await app.services.projects.create('Shop API', folder);
    const c = newConversation('read-only', p.id);
    await say(c.id, 'one');
    app.services.projects.update(p.id, { instructions: 'Never touch vendor.' });
    await say(c.id, 'two');
    await say(c.id, 'three');
    const prompts = fake.runs().map((r) => r.prompt);
    expect(prompts[1]).toContain('Never touch vendor.');
    expect(prompts[2]).toBe('three'); // told once
  });

  it('records tools, including ones that were refused', async () => {
    await systemAccount();
    const c = newConversation();
    const read = await say(c.id, '[tool] look');
    expect(read.meta.tools).toMatchObject([{ name: 'Read', summary: 'web.php', state: 'done' }]);
    expect(read.content).toMatch(/^Let me look at the file\.\n\nYou said/);
    const denied = await say(c.id, '[denied] test');
    expect(denied.meta.tools).toMatchObject([{ name: 'Bash', summary: 'Run the tests', state: 'denied' }]);
  });

  it('stops on request and keeps what was written', async () => {
    await systemAccount();
    const c = newConversation();
    const { reply } = await app.services.runner.send(c.id, '[slow] go');
    await expect(app.services.runner.send(c.id, 'second')).rejects.toThrow(/still working/);
    expect(() => app.services.conversations.trash(c.id)).toThrow(/Stop the conversation/);
    await waitFor(() => app.events.filter((e) => e.event === 'run.text').length > 3, 'some text');
    // Opening the conversation now shows everything written so far, even what isn't in the database yet.
    const shown = app.services.runner.messages(c.id).find((m) => m.id === reply.id)!.content;
    const sent = app.events.filter((e) => e.event === 'run.text').map((e) => (e.payload as { delta: string }).delta).join('');
    expect(shown.startsWith(sent)).toBe(true);
    const started = Date.now();
    await app.services.runner.stop(c.id);
    expect(Date.now() - started).toBeLessThan(5000);
    const stopped = app.services.conversations.listMessages(c.id).find((m) => m.id === reply.id)!;
    expect(stopped.status).toBe('stopped');
    expect(stopped.content).toContain('word');
    expect(app.services.conversations.get(c.id).status).toBe('stopped');
  });

  it('ends the reply with its answer, though Claude Code stays open for a server it left running', async () => {
    await systemAccount();
    const c = newConversation();
    const reply = await say(c.id, '[background] start the server');
    const server = join(fake.home, 'server-was-up.txt');
    expect(existsSync(server)).toBe(false); // the reply did not wait for it
    expect(reply).toMatchObject({ status: 'complete' });
    expect(reply.content).toContain('start the server');
    expect(reply.content).not.toContain('The server stopped'); // nor did it answer again where nobody would see it
    expect(app.services.runner.isActive(c.id)).toBe(false);
    await waitFor(() => existsSync(server), 'the server to keep running until it ends by itself');
  });

  it('lists a program left running, tells the agent, and stops it on request', async () => {
    await systemAccount();
    const c = newConversation();
    await say(c.id, '[background:30] start the server');
    const { running } = app.services;
    await waitFor(() => running.list().length === 1, 'the server to be listed', 15_000);
    expect(running.list()[0]).toMatchObject({ conversationId: c.id, description: 'Start the server', command: 'node server.js', name: 'node.exe' });
    const notice = app.services.conversations.listMessages(c.id).find((m) => m.role === 'notice')!;
    expect(notice.content).toContain('left a program running in the background: “Start the server”');

    await say(c.id, 'is it up?');
    expect(fake.runs().at(-1)!.prompt).toContain('still run, but you no longer get their output: node server.js');

    const pid = Number(readFileSync(join(fake.home, 'server.pid'), 'utf8'));
    expect(() => process.kill(pid, 0)).not.toThrow();
    await running.stop(running.list()[0]!.id);
    expect(running.list()).toEqual([]);
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'the server to end');
  });

  it('starts only once for a double click', async () => {
    await systemAccount();
    const c = newConversation();
    const results = await Promise.allSettled([app.services.runner.send(c.id, 'a'), app.services.runner.send(c.id, 'a')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await app.services.runner.idle();
    expect(app.services.conversations.listMessages(c.id)).toHaveLength(2);
  });

  it('records a usage limit on the account that hit it, and keeps the partial answer', async () => {
    const account = await systemAccount();
    const c = newConversation();
    const reply = await say(c.id, '[limit] big task');
    expect(reply).toMatchObject({ status: 'failed', content: 'I started on this. ' });
    expect(reply.meta.error).toMatchObject({ kind: 'usage_limit', message: "You've hit your weekly limit · resets Fri 8:00am" });
    expect(reply.meta.error!.resetsAt).toBeGreaterThan(Date.now());
    expect(app.services.accounts.get(account.id).limitedUntil).toBe(reply.meta.error!.resetsAt);
  });

  it('does not treat an overloaded server or a crash as a usage limit', async () => {
    const account = await systemAccount();
    expect((await say(newConversation().id, '[overloaded]')).meta.error?.kind).toBe('server');
    expect((await say(newConversation().id, '[crash]')).meta.error).toMatchObject({ kind: 'unknown', message: 'Segmentation fault, more or less' });
    expect(app.services.accounts.get(account.id)).toMatchObject({ limitedUntil: null, status: 'connected' });
  });

  it('carries the conversation along when the account changes, and back', async () => {
    const own = await systemAccount();
    const second = await connect('Personal', 'second@example.com');
    const c = newConversation();
    await say(c.id, 'remember the number 41');
    app.services.runner.setAccount(c.id, second.id);
    app.services.runner.setAccount(c.id, own.id);
    expect(app.services.conversations.listMessages(c.id).filter((m) => m.role === 'notice')).toHaveLength(0); // back to the start: nothing to note
    app.services.runner.setAccount(c.id, second.id);
    expect(app.services.conversations.listMessages(c.id).at(-1)).toMatchObject({ role: 'notice', content: expect.stringContaining('from “This computer” to “Personal”') });

    const reply = await say(c.id, 'what was it?');
    expect(fake.runs()).toHaveLength(2); // straight to a new session, without first trying one this account can't have
    const run = fake.runs().at(-1)!;
    expect(run.configDir).toBe(app.services.accounts.contextFor(second.id).configDir);
    expect(run.args).not.toContain('--resume'); // the other account can't open that session
    expect(run.prompt).toContain('User: remember the number 41');
    expect(run.prompt.endsWith('My new message:\nwhat was it?')).toBe(true);
    expect(reply.accountId).toBe(second.id);
  });

  it('starts again with the conversation when the provider lost the session', async () => {
    await systemAccount();
    const c = newConversation();
    await say(c.id, 'first message');
    app.services.conversations.patch(c.id, { providerSessionId: '11111111-1111-4111-8111-111111111111' });
    const reply = await say(c.id, 'still there?');
    expect(reply.status).toBe('complete');
    const [, failed, retried] = fake.runs();
    expect(failed!.args).toContain('--resume');
    expect(retried!.args).not.toContain('--resume');
    expect(retried!.prompt).toContain('User: first message');
  });

  it('marks an account signed out when the provider says so, and refuses to run on it', async () => {
    await systemAccount();
    writeFileSync(join(fake.home, 'fake-login.json.off'), '');
    const { rmSync } = await import('node:fs');
    rmSync(join(fake.home, 'fake-login.json'));
    const c = newConversation();
    expect((await say(c.id, 'hi')).meta.error?.kind).toBe('auth');
    await expect(app.services.runner.send(c.id, 'hi')).rejects.toThrow(/signed out/);
  });

  it('lets only one conversation edit a folder at a time', async () => {
    await systemAccount();
    const p = await app.services.projects.create('Shop API', folder);
    const a = newConversation('edit-files', p.id);
    const b = newConversation('edit-files', p.id);
    const reader = newConversation('read-only', p.id);
    await app.services.runner.send(a.id, '[slow] edit');
    await expect(app.services.runner.send(b.id, 'edit too')).rejects.toThrow(/already changing files/);
    await expect(app.services.runner.send(reader.id, 'just reading')).resolves.toBeTruthy();
    expect(app.services.runner.isProjectBusy(p.id)).toBe(true);
    await app.services.runner.stop(a.id);
  });

  it('cleans up after a crash of the app', () => {
    const c = newConversation();
    const m = app.services.conversations.addMessage(c.id, { role: 'assistant', content: 'half a sent', status: 'streaming', meta: { tools: [{ id: 't', name: 'Read', summary: 'a', state: 'running' }] } });
    app.services.conversations.patch(c.id, { status: 'working' });
    expect(app.services.runner.recoverInterrupted().count).toBe(1);
    const after = app.services.conversations.listMessages(c.id).find((x) => x.id === m.id)!;
    expect(after).toMatchObject({ status: 'stopped', content: 'half a sent', meta: { error: { kind: 'interrupted' }, tools: [{ state: 'interrupted' }] } });
    expect(app.services.conversations.get(c.id).status).toBe('stopped');
  });
});

describe('carrying a conversation over', () => {
  const message = (role: Message['role'], content: string, meta: Message['meta'] = {}) => ({ role, content, meta }) as Message;

  it('lists finished actions and leaves out notes', () => {
    const text = carryOver([
      message('user', 'Fix it'),
      message('assistant', 'Fixed.', { tools: [{ id: '1', name: 'Edit', summary: 'a.ts', state: 'done' }, { id: '2', name: 'Bash', summary: 'rm', state: 'denied' }] }),
      message('notice', 'Switched'),
    ]);
    expect(text).toBe('User: Fix it\n\nAssistant: Fixed.\n(completed actions: Edit a.ts)');
  });

  it('keeps the newest messages within the budget', () => {
    const text = carryOver([message('user', 'old '.repeat(50)), message('user', 'newest')], 100);
    expect(text).toContain('newest');
    expect(text).not.toContain('old');
    expect(text).toContain('earlier messages left out');
    expect(carryOver([message('user', 'x'.repeat(500))], 100).length).toBeLessThan(160);
  });

  it('adds nothing to the first message of a conversation', () => {
    expect(buildPrompt({ content: 'hi', history: [], brief: null, changedInstructions: null, news: [] })).toBe('hi');
  });
});

describe('upgrading', () => {
  it('keeps the data of a Phase 2 database', () => {
    const file = join(app.dir, 'old.db');
    const old = new Database(file);
    runMigrations(old, bundledMigrations().slice(0, 2));
    old.prepare("insert into conversations (id, title) values ('c1', 'Old talk')").run();
    old.prepare("insert into messages (id, conversation_id, role, content) values ('m1', 'c1', 'user', 'from before')").run();
    old.close();
    const upgraded = openDatabase(file);
    expect(upgraded.schemaVersion).toBe(bundledMigrations().at(-1)!.name);
    expect(upgraded.sqlite.prepare('select title, session_account_id from conversations').get()).toEqual({ title: 'Old talk', session_account_id: null });
    expect(upgraded.sqlite.prepare('select content from messages').get()).toEqual({ content: 'from before' });
    upgraded.close();
  });
});
