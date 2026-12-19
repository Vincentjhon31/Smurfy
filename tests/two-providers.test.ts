// Claude Code and GitHub Copilot side by side, with a stand-in for each.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowStep } from '@shared/types';
import { newStep } from '@shared/workflow';
import { createHandlers, type Handlers } from '../src/main/services';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let call: Handlers;
let folder: string;
let projectId: string;
const savedEnv = { ...process.env };

beforeEach(async () => {
  app = createTestApp(undefined, { copilot: true });
  fake = setUpFakeClaude(app.dir);
  delete process.env.COPILOT_HOME;
  writeFileSync(join(fake.home, 'copilot-login'), '');
  call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
  folder = join(app.dir, 'shop');
  mkdirSync(folder);
  await app.services.accounts.refresh();
  projectId = (await app.services.projects.create('Shop', folder)).id;
});
afterEach(async () => {
  app.services.workflowRuns.killAll();
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.services.bridge.stop();
  app.close();
  process.env = { ...savedEnv };
});

const start = async () => call['conversations.create']({ projectId });
const useProvider = (id: string, providerId: 'claude-code' | 'copilot') => call['conversations.setAccount']({ id, providerId, accountId: null });
const messages = (id: string) => app.services.conversations.listMessages(id);
const lastReply = (id: string) => messages(id).findLast((m) => m.role === 'assistant')!;
async function say(id: string, content: string) {
  await app.services.runner.send(id, content);
  await app.services.runner.idle();
  return lastReply(id);
}
const runsOf = (program?: 'copilot') => fake.runs().filter((r) => (r as { program?: string }).program === program);

describe('accounts', () => {
  it('each provider has its own, with its own default and models', async () => {
    const [claude, copilot] = await app.services.accounts.providers();
    expect(claude).toMatchObject({ id: 'claude-code', accounts: [{ label: 'This computer', isDefault: true, status: 'connected' }] });
    expect(copilot).toMatchObject({ id: 'copilot', installation: { state: 'ready', version: '1.0.83' }, accounts: [{ label: 'This computer', isDefault: true, status: 'connected' }] });
    expect(copilot!.models.map((m) => m.id)).toEqual(['claude-sonnet-5', 'gpt-5.6-sol', 'gpt-5-mini']);
  });

  it('an account is never used for another provider', () => {
    const { accounts } = app.services;
    const [claude, copilot] = [accounts.list('claude-code')[0]!, accounts.list('copilot')[0]!];
    expect(accounts.resolveFor('claude-code', copilot.id).id).toBe(claude.id);
    expect(accounts.resolveFor('copilot', copilot.id).id).toBe(copilot.id);
  });

  it('a second Copilot account has a folder of its own and starts signed out', async () => {
    const { accounts } = app.services;
    const { id } = accounts.add('copilot', 'Work');
    expect(await accounts.check(id)).toMatchObject({ status: 'signed-out' });
    await accounts.signIn(id);
    await waitFor(() => app.events.some((e) => e.event === 'signin.changed' && (e.payload as { phase: string }).phase === 'waiting'), 'the page');
    writeFileSync(join(accounts.contextFor(id).configDir!, 'approve'), 'octocat');
    await waitFor(() => accounts.get(id).status === 'connected', 'the sign-in');
    expect(accounts.get(id)).toMatchObject({ identity: 'octocat', providerId: 'copilot' });
    await expect(accounts.signOut(id)).rejects.toThrow(/Remove the account here/);
    const conversation = await start();
    call['conversations.setAccount']({ id: conversation.id, providerId: 'copilot', accountId: id });
    await say(conversation.id, 'hi');
    expect(runsOf('copilot')[0]!.configDir).toBe(accounts.contextFor(id).configDir);
  });
});

describe('conversations', () => {
  it('start with the provider the user chose, or the only one there is', async () => {
    expect(await start()).toMatchObject({ providerId: 'claude-code' });
    call['settings.update']({ defaultProvider: 'copilot' });
    expect(await start()).toMatchObject({ providerId: 'copilot' });
    const alone = createTestApp();
    expect(alone.services.accounts.defaultProvider('copilot')).toBe('copilot'); // nothing connected yet: the choice stands
    await alone.services.accounts.refresh();
    expect(alone.services.accounts.defaultProvider('copilot')).toBe('claude-code');
    alone.close();
  });

  it('answer with Copilot, without its thoughts, and remember', async () => {
    const { id } = await start();
    useProvider(id, 'copilot');
    const reply = await say(id, 'hello');
    expect(reply).toMatchObject({ status: 'complete', content: 'Copilot heard: **hello**', providerId: 'copilot', meta: { inputTokens: 100, outputTokens: 7 } });
    expect(await say(id, 'again')).toMatchObject({ content: 'Copilot heard: **again**' });
    expect(runsOf('copilot')).toHaveLength(2);
    expect(runsOf('copilot')[1]!.prompt).toBe('again'); // the session remembers the rest
  });

  it('move from one provider to the other in the middle, with everything said so far', async () => {
    const { id } = await start();
    call['conversations.setModel']({ id, model: 'opus' });
    await say(id, 'The word is mango');
    expect(useProvider(id, 'copilot')).toMatchObject({ providerId: 'copilot', model: null });
    expect(messages(id).at(-1)).toMatchObject({ role: 'notice', content: 'Switched from “Claude Code, This computer” to “GitHub Copilot, This computer”. Your next message brings this conversation along.' });
    await say(id, 'Which word?');
    expect(runsOf('copilot')[0]!.prompt).toContain('User: The word is mango');
    useProvider(id, 'claude-code');
    await say(id, 'And now?');
    const last = runsOf().at(-1)!;
    expect(last.args).not.toContain('--resume');
    expect(last.prompt).toMatch(/The word is mango[\s\S]*Which word\?[\s\S]*Copilot heard/);
  });

  it('ask before commands, change files as allowed, and can be undone', async () => {
    const { id } = await start();
    useProvider(id, 'copilot');
    call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    await app.services.runner.send(id, '[edit] [ask]');
    await waitFor(() => app.services.approvals.list().length > 0, 'the question');
    expect(app.services.approvals.list()).toMatchObject([{ question: 'Run this command?', detail: 'node build.js', canRemember: true }]);
    expect(existsSync(join(folder, 'built.txt'))).toBe(false);
    call['approvals.answer']({ id: app.services.approvals.list()[0]!.id, decision: 'always', note: '' });
    await app.services.runner.idle();
    expect(existsSync(join(folder, 'built.txt'))).toBe(true);
    const reply = lastReply(id);
    expect(reply.meta.changes).toMatchObject({ added: ['built.txt', 'feature.txt'] });
    expect(reply.meta.tools?.map((t) => `${t.name} ${t.state}`)).toEqual(['Edit done', 'Run done']);
    expect(await say(id, '[ask]')).toMatchObject({ status: 'complete' }); // "every time" is remembered by Smurfy
    await call['conversations.toggleUndo']({ messageId: reply.id });
    expect(existsSync(join(folder, 'feature.txt'))).toBe(false);
    call['conversations.setPermissionMode']({ id, permissionMode: 'read-only' });
    expect((await say(id, '[edit]')).meta.tools).toMatchObject([{ state: 'failed' }]);
  });

  it('stop, reach a limit, and lose a sign-in without pretending anything else', async () => {
    const { id } = await start();
    useProvider(id, 'copilot');
    await app.services.runner.send(id, '[brief]');
    await waitFor(() => app.services.runner.progress(id)?.starting === false, 'it to write');
    await app.services.runner.stop(id);
    expect(lastReply(id)).toMatchObject({ status: 'stopped' });
    expect(await say(id, '[limit]')).toMatchObject({ status: 'failed', meta: { error: { kind: 'usage_limit' } } });
    await app.services.runner.send(id, 'fine again');
    await app.services.runner.idle();
    writeFileSync(join(fake.home, 'gone'), '');
    const { id: second } = await start();
    useProvider(second, 'copilot');
    const { rmSync } = await import('node:fs');
    rmSync(join(fake.home, 'copilot-login'));
    expect(await say(second, 'hi')).toMatchObject({ status: 'failed', meta: { error: { kind: 'auth' } } });
    expect(app.services.accounts.list('copilot')[0]!.status).toBe('signed-out');
    expect(app.services.accounts.list('claude-code')[0]!.status).toBe('connected');
  });
});

describe('workflows', () => {
  it('mix providers, and hand reports from one to the other', async () => {
    const step = (title: string, y: number, patch: Partial<WorkflowStep>) => newStep('agent', { title, y, instructions: `[finish] ${title}`, ...patch });
    const steps = [step('Plan', 0, {}), step('Build', 1, { providerId: 'copilot', permissionMode: 'edit-files' }), step('Review', 2, {})];
    const { id } = call['workflows.create']({ name: 'Mixed', projectId, template: 'empty' }) as { id: string };
    call['workflows.save']({ id, steps, links: steps.slice(1).map((s, i) => ({ id: crypto.randomUUID(), source: steps[i]!.id, target: s.id })) });
    const run = call['workflows.start']({ id, input: 'Go' }) as { id: string };
    await waitFor(() => app.services.workflowRuns.open(run.id).run.state !== 'running', 'the end', 25_000);
    expect(app.services.workflowRuns.open(run.id).run).toMatchObject({ state: 'done', error: null });
    expect(runsOf('copilot')).toHaveLength(1);
    expect(runsOf('copilot')[0]!.prompt).toContain('<report step="Plan">');
    expect(runsOf().at(-1)!.prompt).toContain('Copilot heard');
  });

  it('a workflow saved before there were two providers still opens', () => {
    const { id } = call['workflows.create']({ name: 'Old', projectId, template: 'empty' }) as { id: string };
    const { providerId: _none, ...old } = newStep('agent', { instructions: 'x' });
    app.services.workflows.save(id, [old as WorkflowStep], []);
    const stored = app.services.workflows.open(id);
    expect(stored.steps[0]!.providerId ?? null).toBeNull();
  });
});

describe('the program that is started', () => {
  it('never carries the bridge token on its command line', async () => {
    const { id } = await start();
    useProvider(id, 'copilot');
    await say(id, 'hello');
    expect(readFileSync(join(app.dir, 'fake-runs.jsonl'), 'utf8')).not.toMatch(/Bearer|SMURFY_BRIDGE/);
  });
});
