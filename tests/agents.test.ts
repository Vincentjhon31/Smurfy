// Several agents: approvals, separate copies, undo, and tasks, with the stand-in for Claude Code talking to the real bridge.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PermissionMode } from '@shared/types';
import { describe as describeAction, rememberKey } from '../src/main/services/approvals';
import { createBridge } from '../src/main/services/bridge';
import { createHandlers, type Handlers } from '../src/main/services';
import { UNDO_DAYS } from '../src/main/services/undo';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let call: Handlers;
let folder: string;
let projectId: string;
const savedEnv = { ...process.env };

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const read = (...path: string[]) => readFileSync(join(folder, ...path), 'utf8');

beforeEach(async () => {
  app = createTestApp();
  fake = setUpFakeClaude(app.dir);
  call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
  folder = join(app.dir, 'shop-api');
  mkdirSync(folder);
  writeFileSync(join(folder, 'existing.txt'), 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n');
  await app.services.accounts.refresh();
  projectId = (await app.services.projects.create('Shop API', folder)).id;
});
afterEach(async () => {
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.services.bridge.stop();
  app.close();
  process.env = { ...savedEnv };
});

function repository() {
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'true');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
}
const start = (permissionMode: PermissionMode = 'edit-files') => app.services.conversations.create({ projectId, permissionMode }).id;
const messages = (id: string) => app.services.conversations.listMessages(id);
const lastReply = (id: string) => messages(id).findLast((m) => m.role === 'assistant')!;
const state = (id: string) => app.services.agents.list().find((a) => a.conversationId === id)?.state;
async function say(id: string, content: string) {
  await app.services.runner.send(id, content);
  await app.services.runner.idle();
}
async function question() {
  await waitFor(() => app.services.approvals.list().length > 0, 'a question');
  return app.services.approvals.list()[0]!;
}

describe('approving single actions', () => {
  it('asks, waits, and runs only what was approved', async () => {
    const id = start('ask-first');
    await app.services.runner.send(id, '[ask] run node build.js --all');
    const q = await question();
    expect(q).toMatchObject({ conversationId: id, question: 'Run this command?', detail: 'node build.js --all', canRemember: true });
    expect(state(id)).toBe('waiting');
    expect(app.notified).toHaveLength(1);
    expect(existsSync(join(folder, 'built.txt'))).toBe(false);
    call['approvals.answer']({ id: q.id, decision: 'allow', note: '' });
    await app.services.runner.idle();
    expect(read('built.txt')).toBe('node build.js --all');
    expect(state(id)).toBe('completed');
    expect(() => call['approvals.answer']({ id: q.id, decision: 'allow', note: '' })).toThrow(/no longer waiting/);
  });

  it('refuses, and passes on why', async () => {
    const id = start();
    await app.services.runner.send(id, '[ask] please');
    call['approvals.answer']({ id: (await question()).id, decision: 'deny', note: 'use npm instead' });
    await app.services.runner.idle();
    expect(existsSync(join(folder, 'built.txt'))).toBe(false);
    expect(lastReply(id).content).toContain('They said: use npm instead');
    expect(lastReply(id).meta.tools).toMatchObject([{ name: 'Bash', state: 'denied' }]);
  });

  it('remembers exactly the same command for this conversation, until its permission changes', async () => {
    const id = start();
    await app.services.runner.send(id, '[ask] run npm test');
    call['approvals.answer']({ id: (await question()).id, decision: 'always', note: '' });
    await app.services.runner.idle();
    await say(id, '[ask] run npm test'); // no question: say() would never return otherwise
    await app.services.runner.send(id, '[ask] run npm test && npm publish');
    expect((await question()).detail).toBe('npm test && npm publish');
    await app.services.runner.stop(id);
    await call['conversations.setPermissionMode']({ id, permissionMode: 'ask-first' });
    await app.services.runner.send(id, '[ask] run npm test');
    expect((await question()).detail).toBe('npm test');
    const other = start('read-only');
    await app.services.runner.send(other, '[ask] run npm test');
    await waitFor(() => app.services.approvals.list().length === 2, 'the other conversation to ask too');
  });

  it('withdraws the question when the agent is stopped', async () => {
    const id = start();
    await app.services.runner.send(id, '[ask] please');
    await question();
    await app.services.runner.stop(id);
    expect(app.services.approvals.list()).toEqual([]);
    expect(state(id)).toBe('paused');
  });

  it('never offers "every time" for file changes, other tools or tasks', () => {
    expect(rememberKey({ kind: 'tool', tool: 'Edit', input: { file_path: 'a' } })).toBeNull();
    expect(rememberKey({ kind: 'tool', tool: 'mcp__db__query', input: {} })).toBeNull();
    expect(rememberKey({ kind: 'task', tool: 'assign_task', input: {} })).toBeNull();
    expect(rememberKey({ kind: 'tool', tool: 'WebFetch', input: { url: 'https://a.example/x' } })).toBe('WebFetch:a.example');
    expect(describeAction('Bash', { command: 'x'.repeat(30_000) }).detail).toContain('more characters not shown');
  });
});

describe('the bridge', () => {
  const ask = (url: string, headers: Record<string, string>, body = '{"jsonrpc":"2.0","id":1,"method":"ping"}') =>
    new Promise<number>((resolve, reject) => {
      const req = request(url, { method: 'POST', headers }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on('error', reject);
      req.end(body);
    });

  it('answers only a live run on this computer, never a web page', async () => {
    const bridge = createBridge();
    const { link, close } = await bridge.open({ approve: async () => ({ allowed: true }), tools: [] });
    const auth = { Authorization: `Bearer ${link.token}` };
    expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(await ask(link.url, auth)).toBe(200);
    expect(await ask(link.url, {})).toBe(401);
    expect(await ask(link.url, { Authorization: `Bearer ${'0'.repeat(64)}` })).toBe(401);
    expect(await ask(link.url, { ...auth, Origin: 'https://evil.example' })).toBe(403);
    expect(await ask(link.url, { ...auth, Host: 'evil.example' })).toBe(403);
    expect(await ask(link.url, auth, 'not json')).toBe(400);
    close();
    expect(await ask(link.url, auth)).toBe(401);
    bridge.stop();
  });
});

describe('separate copies', () => {
  it('lets two agents edit one project without touching each other or the project', async () => {
    repository();
    writeFileSync(join(folder, 'draft.txt'), 'not committed yet');
    const [a, b] = [start(), start()];
    await call['conversations.createCopy']({ id: a });
    await app.services.runner.send(a, '[slow] work');
    await call['conversations.createCopy']({ id: b });
    await app.services.runner.send(b, '[edit] work');
    await waitFor(() => lastReply(b).status === 'complete', 'the second agent');
    expect(app.services.runner.isActive(a)).toBe(true);
    expect(read('existing.txt')).not.toContain('changed');
    expect(existsSync(join(folder, 'feature.txt'))).toBe(false);
    const copy = await call['conversations.copyStatus']({ id: b });
    expect(copy).toMatchObject({ added: ['feature.txt'], modified: ['existing.txt'], deleted: [] });
    expect(readFileSync(join(copy.folder, 'draft.txt'), 'utf8')).toBe('not committed yet'); // it started from the folder as it was
    expect((await call['conversations.copyStatus']({ id: a })).added).toEqual([]);
    expect(git('status', '--short')).toBe('?? draft.txt');
  });

  it('brings changes in beside the user\'s own, each change once', async () => {
    repository();
    const id = start();
    await call['conversations.createCopy']({ id });
    const inCopy = (await call['conversations.copyStatus']({ id })).folder;
    writeFileSync(join(inCopy, 'existing.txt'), readFileSync(join(inCopy, 'existing.txt'), 'utf8').replace('six', 'SIX'));
    writeFileSync(join(folder, 'existing.txt'), read('existing.txt').replace('one', 'MINE'));
    expect(await call['conversations.bringInCopy']({ id })).toEqual({ files: 1 });
    expect(read('existing.txt')).toBe('MINE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nSIX\r\n');
    await expect(call['conversations.bringInCopy']({ id })).rejects.toThrow(/no new changes/);
    writeFileSync(join(inCopy, 'second.txt'), 'x');
    expect(await call['conversations.bringInCopy']({ id })).toEqual({ files: 1 });
    await say(id, 'go on');
    expect(fake.runs().at(-1)!.prompt).toContain('The user brought your changes into the project folder.');
  });

  it('changes nothing at all when something doesn\'t fit', async () => {
    repository();
    const id = start();
    await call['conversations.createCopy']({ id });
    const inCopy = (await call['conversations.copyStatus']({ id })).folder;
    writeFileSync(join(inCopy, 'existing.txt'), 'theirs');
    writeFileSync(join(inCopy, 'aaa.txt'), 'new');
    writeFileSync(join(folder, 'existing.txt'), 'mine');
    await expect(call['conversations.bringInCopy']({ id })).rejects.toThrow(/Nothing was brought in.*existing\.txt/);
    expect(read('existing.txt')).toBe('mine');
    expect(existsSync(join(folder, 'aaa.txt'))).toBe(false);
  });

  it('is removed completely, but a branch with commits stays', async () => {
    repository();
    const [plain, committed] = [start(), start()];
    for (const id of [plain, committed]) await call['conversations.createCopy']({ id });
    const folderOf = async (id: string) => (await call['conversations.copyStatus']({ id })).folder;
    const [one, two] = [await folderOf(plain), await folderOf(committed)];
    writeFileSync(join(two, 'kept.txt'), 'x');
    git('-C', two, 'add', '-A');
    git('-C', two, 'commit', '-q', '-m', 'agent work');
    await call['conversations.discardCopy']({ id: plain });
    app.services.conversations.trash(committed);
    await call['conversations.purge']({ id: committed });
    expect([existsSync(one), existsSync(two)]).toEqual([false, false]);
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(git('for-each-ref', '--format=%(refname)', 'refs/smurfy')).toBe('');
    expect(git('branch', '--list', 'smurfy/*').split('\n')).toHaveLength(1);
    expect(app.services.conversations.get(plain).copyBranch).toBeNull();
  });

  it('works for a project in a subfolder, keeps tracked files that are ignored, and explains when it can\'t', async () => {
    const id = start();
    await expect(call['conversations.createCopy']({ id })).rejects.toThrow(/isn't a git repository/);
    mkdirSync(join(folder, 'api'));
    writeFileSync(join(folder, 'api', 'index.php'), '<?php');
    writeFileSync(join(folder, 'kept.log'), 'tracked');
    repository();
    writeFileSync(join(folder, '.gitignore'), '*.log');
    const sub = await app.services.projects.create('API', join(folder, 'api'));
    const inner = app.services.conversations.create({ projectId: sub.id, permissionMode: 'edit-files' }).id;
    const c = await call['conversations.createCopy']({ id: inner });
    expect(c.copyPrefix).toBe('api/');
    const { folder: where } = await call['conversations.copyStatus']({ id: inner });
    expect(existsSync(join(where, 'index.php'))).toBe(true);
    expect(existsSync(join(where, '..', 'kept.log'))).toBe(true);
    await say(inner, '[edit] go');
    await call['conversations.bringInCopy']({ id: inner });
    expect(read('api', 'feature.txt')).toBe('new');
  });
});

describe('undoing a reply', () => {
  it('puts files back and forth without git, and tells the agent', async () => {
    const before = read('existing.txt');
    const id = start();
    await say(id, '[edit] go');
    const reply = lastReply(id);
    await call['conversations.toggleUndo']({ messageId: reply.id });
    expect(read('existing.txt')).toBe(before);
    expect(existsSync(join(folder, 'feature.txt'))).toBe(false);
    await say(id, 'next');
    expect(fake.runs().at(-1)!.prompt).toMatch(/undid the file changes.*feature\.txt/);
    await call['conversations.toggleUndo']({ messageId: reply.id });
    expect(read('feature.txt')).toBe('new');
    expect(existsSync(join(folder, '.git'))).toBe(false);
  });

  it('changes nothing when a file was edited since', async () => {
    const id = start();
    await say(id, '[edit] go');
    writeFileSync(join(folder, 'feature.txt'), 'my own work');
    await expect(call['conversations.toggleUndo']({ messageId: lastReply(id).id })).rejects.toThrow(/Nothing was changed.*feature\.txt/);
    expect(read('feature.txt')).toBe('my own work');
    expect(read('existing.txt')).toContain('changed');
  });

  it('expires', async () => {
    const id = start();
    await say(id, '[edit] go');
    const later = Date.now() + (UNDO_DAYS + 1) * 86_400_000;
    await app.services.undo.clean();
    await call['conversations.toggleUndo']({ messageId: lastReply(id).id }); // still there
    await app.services.undo.clean(later);
    await expect(call['conversations.toggleUndo']({ messageId: lastReply(id).id })).rejects.toThrow();
  });
});

describe('tasks between agents', () => {
  it('starts only after approval, works in a copy, and reports back', async () => {
    repository();
    const id = start();
    await app.services.runner.send(id, '[assign] split this up');
    const q = await question();
    expect(q).toMatchObject({ kind: 'task', canRemember: false, question: 'Start another agent for “Write docs”?' });
    expect(q.detail).toContain('[edit] the docs');
    expect(app.services.tasks.list()).toHaveLength(0);
    call['approvals.answer']({ id: q.id, decision: 'allow', note: '' });
    await waitFor(() => app.services.tasks.list()[0]?.deliveredAt != null, 'the report');
    await app.services.runner.idle();
    const task = app.services.tasks.list()[0]!;
    expect(task).toMatchObject({ state: 'done', title: 'Write docs', result: expect.stringContaining('You said') });
    const child = app.services.conversations.get(task.toConversationId);
    expect(child).toMatchObject({ permissionMode: 'edit-files', projectId });
    expect(child.copyBranch).toMatch(/^smurfy\/write-docs-/);
    expect(existsSync(join(folder, 'feature.txt'))).toBe(false);
    const delivered = messages(id).findLast((m) => m.role === 'user')!;
    expect(delivered.meta.auto).toBe(true);
    expect(delivered.content).toMatch(/Report on “Write docs” \(done\)[\s\S]*feature\.txt \(new\)/);
    expect(app.services.agents.list().find((a) => a.conversationId === child.id)?.parentId).toBe(id);
  });

  it('never gives a task more rights than the agent that asks, nor lets tasks multiply', async () => {
    const id = start('read-only');
    await say(id, '[assign] edit for me');
    expect(lastReply(id).content).toContain('can only give out read-only tasks');
    await app.services.runner.send(id, '[assignread] review');
    call['approvals.answer']({ id: (await question()).id, decision: 'allow', note: '' });
    await waitFor(() => app.services.tasks.list()[0]?.deliveredAt != null, 'the report');
    const child = app.services.tasks.list()[0]!.toConversationId;
    expect(app.services.conversations.get(child)).toMatchObject({ permissionMode: 'read-only', copyBranch: null });
    expect(app.services.tasks.toolsFor(child)).toEqual([]);
    expect(app.services.tasks.toolsFor(id)).toHaveLength(2);
  });

  it('does nothing when refused', async () => {
    const id = start('read-only');
    await app.services.runner.send(id, '[assignread] review');
    call['approvals.answer']({ id: (await question()).id, decision: 'deny', note: '' });
    await app.services.runner.idle();
    expect(app.services.tasks.list()).toEqual([]);
    expect(app.services.conversations.list({ kind: 'all' })).toHaveLength(1);
    expect(lastReply(id).content).toContain('The user refused');
  });
});
