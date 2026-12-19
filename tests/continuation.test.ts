// Handover between accounts, automatic switching, waiting for a reset, and recovery, with the stand-in for Claude Code.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, Message } from '@shared/types';
import { changedSince, compare, snapshot } from '../src/main/services/changes';
import { buildBrief, CONTINUE } from '../src/main/services/handover';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let folder: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  app = createTestApp();
  fake = setUpFakeClaude(app.dir);
  folder = join(app.dir, 'shop-api');
  mkdirSync(join(folder, 'node_modules'), { recursive: true });
  writeFileSync(join(folder, 'existing.txt'), 'old');
});
afterEach(async () => {
  app.services.continuation.stop();
  app.services.accounts.stopAll();
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.close();
  process.env = { ...savedEnv };
});

const own = async () => (await app.services.accounts.refresh())[0]!.accounts.find((a) => a.kind === 'system')!;

/** An account that is already signed in. `limited` makes it reach its limit on every message. */
async function connect(label: string, email: string, options: { auto?: boolean; limited?: boolean } = {}): Promise<Account> {
  const { accounts } = app.services;
  const account = accounts.add('claude-code', label);
  const dir = accounts.contextFor(account.id).configDir!;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fake-login.json'), JSON.stringify({ email, subscriptionType: 'max' }));
  if (options.limited) writeFileSync(join(dir, 'always-limited'), '');
  if (options.auto) accounts.setAutoSwitch(account.id, true);
  return accounts.check(account.id);
}

async function editingConversation() {
  const p = await app.services.projects.create('Shop API', folder);
  return app.services.conversations.create({ projectId: p.id, permissionMode: 'edit-files' });
}
const messages = (id: string) => app.services.conversations.listMessages(id);
const lastReply = (id: string) => messages(id).findLast((m) => m.role === 'assistant')!;
async function say(id: string, content: string) {
  await app.services.runner.send(id, content);
  await app.services.runner.idle();
}
const logged = (kind: string) => app.services.activity.list(100).some((a) => a.kind === kind);

describe('changed files', () => {
  it('finds new, changed and deleted files, and ignores downloaded folders', async () => {
    mkdirSync(join(folder, 'src'));
    writeFileSync(join(folder, 'src', 'gone.ts'), 'x');
    const before = await snapshot(folder);
    rmSync(join(folder, 'src', 'gone.ts'));
    writeFileSync(join(folder, 'src', 'new.ts'), 'x');
    writeFileSync(join(folder, 'existing.txt'), 'longer than before');
    writeFileSync(join(folder, 'node_modules', 'dep.js'), 'x');
    expect(compare(folder, before, await snapshot(folder), [])).toEqual({ added: ['src/new.ts'], modified: ['existing.txt'], deleted: ['src/gone.ts'], total: 3, incomplete: false });
    expect(compare(folder, before, before, [])).toBeNull();
  });

  it('falls back to what the tools reported in a folder too large to compare', async () => {
    const small = await snapshot(folder, 0);
    expect(small.complete).toBe(false);
    const tool = { id: '1', name: 'Edit', summary: 'a.ts', state: 'done' as const };
    const changes = compare(folder, small, small, [
      { ...tool, path: join(folder, 'src', 'a.ts') },
      { ...tool, path: join(app.dir, 'outside.ts') },
      { ...tool, path: join(folder, 'refused.ts'), state: 'denied' },
    ]);
    expect(changes).toMatchObject({ modified: ['src/a.ts'], incomplete: true });
  });

  it('are recorded on the reply, only for conversations that may edit', async () => {
    await own();
    const c = await editingConversation();
    await say(c.id, '[edit] add a feature');
    expect(lastReply(c.id).meta.changes).toMatchObject({ added: ['feature.txt'], modified: ['existing.txt'], total: 2 });
    app.services.conversations.setPermissionMode(c.id, 'read-only');
    await say(c.id, 'hello');
    expect(lastReply(c.id).meta.changes).toBeUndefined();
  });
});

describe('the handover brief', () => {
  const m = (role: Message['role'], content: string, status: Message['status'] = 'complete', meta: Message['meta'] = {}) => ({ role, content, status, meta }) as Message;
  const limit = { kind: 'usage_limit' as const, message: 'limit' };

  it('separates finished work from work that may be half done', () => {
    const brief = buildBrief([
      m('user', 'Old question'),
      m('assistant', 'Old answer'),
      m('user', 'Build the login page'),
      m('assistant', 'The form is ready.', 'failed', {
        error: limit,
        tools: [
          { id: '1', name: 'Write', summary: 'login.php', state: 'done' },
          { id: '2', name: 'Bash', summary: 'php artisan migrate', state: 'interrupted' },
          { id: '3', name: 'Bash', summary: 'rm -rf storage', state: 'denied' },
        ],
        changes: { added: ['login.php'], modified: ['routes/web.php'], deleted: [], total: 2, incomplete: false },
      }),
    ])!;
    expect(brief).toContain('plan limit');
    expect(brief).toContain('Unfinished request:\n- Build the login page');
    expect(brief).toContain('Do not repeat these:\n- Write login.php\n');
    expect(brief).toMatch(/half done[^\n]*:\n- Bash php artisan migrate\n/);
    expect(brief).toContain('- login.php (new)\n- routes/web.php');
    expect(brief).not.toContain('Old question');
    expect(brief).not.toContain('rm -rf');
  });

  it('keeps the original request when several accounts stop in a row', () => {
    const brief = buildBrief([
      m('user', 'Build the login page'),
      m('assistant', '', 'failed', { error: limit, tools: [{ id: '1', name: 'Write', summary: 'a.php', state: 'done' }] }),
      m('user', CONTINUE, 'complete', { auto: true }),
      m('assistant', '', 'failed', { error: limit, tools: [{ id: '2', name: 'Write', summary: 'b.php', state: 'done' }] }),
    ])!;
    expect(brief).toContain('- Build the login page');
    expect(brief).toContain('- Write a.php\n- Write b.php');
    expect(brief).not.toContain(CONTINUE);
  });

  it('is empty when the last reply finished', () => {
    expect(buildBrief([m('user', 'a'), m('assistant', 'b')])).toBeNull();
    expect(buildBrief([])).toBeNull();
  });
});

describe('switching at a limit', () => {
  it('asks by default: nothing happens by itself', async () => {
    await own();
    await connect('Personal', 'second@example.com');
    const c = await editingConversation();
    await say(c.id, '[editlimit] build it');
    await new Promise((r) => setTimeout(r, 600));
    expect(messages(c.id)).toHaveLength(2);
    expect(fake.runs()).toHaveLength(1);
  });

  it('hands over what is done and what is not when the user switches', async () => {
    await own();
    const second = await connect('Personal', 'second@example.com');
    const c = await editingConversation();
    await say(c.id, '[editlimit] build it');
    app.services.runner.setAccount(c.id, second.id);
    expect(messages(c.id).at(-1)).toMatchObject({ role: 'notice', meta: { brief: expect.stringContaining('feature.txt (new)') } });
    await say(c.id, CONTINUE);
    const prompt = fake.runs().at(-1)!.prompt;
    expect(prompt).toContain('<handover>');
    expect(prompt).toContain('Do not repeat these:\n- Write feature.txt');
    expect(prompt).toContain('- Bash php artisan migrate');
    expect(prompt).toContain('- feature.txt (new)\n- existing.txt');
    expect(lastReply(c.id).status).toBe('complete');
  });

  it('switches by itself between included accounts, and finishes the work', async () => {
    const first = await own();
    app.services.accounts.setAutoSwitch(first.id, true);
    await connect('Not included', 'third@example.com');
    const second = await connect('Personal', 'second@example.com', { auto: true });
    const c = await editingConversation();
    await say(c.id, '[editlimit] build it');
    await waitFor(() => lastReply(c.id).status === 'complete', 'the second account to finish');
    expect(messages(c.id).map((m) => [m.role, m.meta.auto ?? false])).toEqual([['user', false], ['assistant', false], ['notice', false], ['user', true], ['assistant', false]]);
    expect(lastReply(c.id).accountId).toBe(second.id);
    expect(messages(c.id)[2]!.content).toBe('“This computer” reached its plan limit. Smurfy switched to “Personal” and continued.');
    expect(fake.runs()).toHaveLength(2);
    expect(fake.runs()[1]!.prompt).toContain('<handover>');
    expect(logged('agent.switched')).toBe(true);
  });

  it('tries each account once, then waits', async () => {
    const first = await own();
    app.services.accounts.setAutoSwitch(first.id, true);
    writeFileSync(join(fake.home, 'always-limited'), '');
    await connect('Two', 'two@example.com', { auto: true, limited: true });
    await connect('Three', 'three@example.com', { auto: true, limited: true });
    const c = await editingConversation();
    await say(c.id, 'build it');
    await waitFor(() => logged('agent.waiting'), 'it to give up');
    await new Promise((r) => setTimeout(r, 500));
    expect(fake.runs()).toHaveLength(3);
    expect(new Set(fake.runs().map((r) => r.configDir)).size).toBe(3);
  });

  it('does not count the same sign-in added twice as another account', async () => {
    const first = await own();
    app.services.accounts.setAutoSwitch(first.id, true);
    const twin = await connect('Twin', 'me@example.com', { auto: true });
    app.ctx.sqlite.prepare("update provider_accounts set plan = 'team' where id = ?").run(twin.id);
    const c = await editingConversation();
    await say(c.id, '[limit] go');
    await waitFor(() => logged('agent.waiting'), 'it to give up');
    expect(fake.runs()).toHaveLength(1);
  });

  it('never switches for anything but a plan limit', async () => {
    const first = await own();
    app.services.accounts.setAutoSwitch(first.id, true);
    await connect('Personal', 'second@example.com', { auto: true });
    const c = await editingConversation();
    for (const problem of ['[overloaded]', '[crash]']) await say(c.id, problem);
    await new Promise((r) => setTimeout(r, 600));
    expect(fake.runs()).toHaveLength(2);
    expect(app.services.conversations.get(c.id).accountId).toBeNull();
  });
});

describe('waiting for a reset', () => {
  it('continues on the same account when the time comes, and only then', async () => {
    const account = await own();
    const c = await editingConversation();
    expect(() => app.services.continuation.waitForReset(c.id)).toThrow(/isn't waiting/);
    await say(c.id, '[limit] build it');
    const waiting = app.services.continuation.waitForReset(c.id);
    expect(waiting.resumeAt).toBeGreaterThan(lastReply(c.id).meta.error!.resetsAt!);
    await app.services.continuation.runDue(waiting.resumeAt! - 1);
    expect(fake.runs()).toHaveLength(1);
    await app.services.continuation.runDue(waiting.resumeAt!);
    await app.services.runner.idle();
    expect(lastReply(c.id)).toMatchObject({ status: 'complete', accountId: account.id });
    expect(messages(c.id).findLast((m) => m.role === 'user')).toMatchObject({ content: CONTINUE, meta: { auto: true } });
    expect(app.services.conversations.get(c.id).resumeAt).toBeNull();
  });

  it('is called off by cancelling, writing, changing the account, or deleting', async () => {
    await own();
    const second = await connect('Personal', 'second@example.com');
    const c = await editingConversation();
    const wait = async () => {
      await say(c.id, '[limit] again');
      expect(app.services.continuation.waitForReset(c.id).resumeAt).not.toBeNull();
    };
    const resumeAt = () => app.services.conversations.get(c.id).resumeAt;
    await wait();
    app.services.continuation.cancelWait(c.id);
    expect(resumeAt()).toBeNull();
    await wait();
    await say(c.id, 'never mind');
    expect(resumeAt()).toBeNull();
    await wait();
    app.services.runner.setAccount(c.id, second.id);
    expect(resumeAt()).toBeNull();
    await wait();
    app.services.conversations.trash(c.id);
    expect(resumeAt()).toBeNull();
  });

  it('waits its turn for a busy folder, and explains any other problem', async () => {
    const account = await own();
    const c = await editingConversation();
    await say(c.id, '[limit] build it');
    const due = app.services.continuation.waitForReset(c.id).resumeAt!;
    const other = app.services.conversations.create({ projectId: c.projectId, permissionMode: 'edit-files' });
    await app.services.runner.send(other.id, '[slow] edit');
    await app.services.continuation.runDue(due);
    expect(app.services.conversations.get(c.id).resumeAt).toBe(due);
    await app.services.runner.stop(other.id);
    app.services.accounts.markSignedOut(account.id, 'gone');
    await app.services.continuation.runDue(due);
    expect(app.services.conversations.get(c.id).resumeAt).toBeNull();
    expect(messages(c.id).at(-1)).toMatchObject({ role: 'notice', content: expect.stringContaining('signed out') });
  });
});

describe('after a crash', () => {
  it('finds the files that were touched, and tells even a resumed session', async () => {
    await own();
    const c = await editingConversation();
    await say(c.id, 'first');
    app.services.conversations.addMessage(c.id, { role: 'user', content: 'Build it' });
    app.services.conversations.addMessage(c.id, { role: 'assistant', content: 'Half', status: 'streaming', meta: { tools: [{ id: 't', name: 'Bash', summary: 'npm install', state: 'running' }] } });
    await new Promise((r) => setTimeout(r, 30));
    writeFileSync(join(folder, 'half.ts'), 'x');
    await app.services.runner.recoverInterrupted().filesChecked;
    expect(lastReply(c.id).meta).toMatchObject({ error: { kind: 'interrupted' }, changes: { modified: ['half.ts'] } });
    await say(c.id, CONTINUE);
    const run = fake.runs().at(-1)!;
    expect(run.args).toContain('--resume');
    expect(run.prompt).not.toContain('<earlier_conversation>');
    expect(run.prompt).toMatch(/the app closed[\s\S]*- Bash npm install[\s\S]*- half\.ts/);
  });

  it('lists only files changed since the run began', async () => {
    expect(await changedSince(folder, Date.now() + 60_000)).toBeNull();
  });
});
