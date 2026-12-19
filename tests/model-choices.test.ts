// Model, effort, Auto and the model's memory, through the services, with a stand-in for each provider.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ipcInputs } from '@shared/ipc';
import { newStep } from '@shared/workflow';
import { effortsFor, permissionsFor } from '../src/renderer/src/lib/choices';
import { tokenCount } from '../src/renderer/src/lib/format';
import { createHandlers, type Handlers } from '../src/main/services';
import { readContext, readEfforts } from '../src/main/providers/copilot/command';
import { ClaudeStreamParser } from '../src/main/providers/claude-code/parser';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let call: Handlers;
let projectId: string;
const savedEnv = { ...process.env };

beforeEach(async () => {
  app = createTestApp(undefined, { copilot: true });
  fake = setUpFakeClaude(app.dir);
  delete process.env.COPILOT_HOME;
  writeFileSync(join(fake.home, 'copilot-login'), '');
  call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
  const folder = join(app.dir, 'shop');
  mkdirSync(folder);
  await app.services.accounts.refresh();
  projectId = (await app.services.projects.create('Shop', folder)).id;
});
afterEach(async () => {
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.services.bridge.stop();
  app.close();
  process.env = { ...savedEnv };
});

const start = async (providerId: 'claude-code' | 'copilot' = 'claude-code') => {
  const { id } = await call['conversations.create']({ projectId });
  if (providerId === 'copilot') await call['conversations.setAccount']({ id, providerId, accountId: null });
  return id;
};
const get = (id: string) => app.services.conversations.get(id);
async function say(id: string, content: string) {
  await app.services.runner.send(id, content);
  await app.services.runner.idle();
}
const lastArgs = () => fake.runs().at(-1)!.args.join(' ');
const modelsOf = async (id: string) => (await app.services.accounts.providers()).find((p) => p.id === id)!.models;
/** Claude Code lists its models in the background, so the app doesn't wait for it. */
async function claudeModels() {
  await waitFor(() => app.services.accounts.adapter('claude-code').models.length > 4, 'the list of models');
  return modelsOf('claude-code');
}

describe('models and efforts', () => {
  it('come from the program itself, with the efforts of each, and the window is told when they arrive', async () => {
    const claude = await claudeModels();
    expect(claude.map((m) => m.label)).toEqual(['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Opus 4.6', 'Haiku 4.5']);
    expect(claude.filter((m) => m.older).map((m) => m.id)).toEqual(['claude-opus-4-6', 'claude-haiku-4-5-20251001']);
    expect(effortsFor(claude, 'opus')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(effortsFor(claude, 'claude-opus-4-6')).toEqual(['low', 'medium', 'high', 'max']);
    expect(effortsFor(claude, 'claude-haiku-4-5-20251001')).toEqual([]);
    expect(effortsFor(claude, null)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(app.events.some((e) => e.event === 'accounts.changed')).toBe(true);

    const copilot = await modelsOf('copilot');
    expect(copilot.map((m) => m.efforts)).toEqual([[], ['none', 'low', 'medium', 'high', 'xhigh', 'max'], ['none', 'low', 'medium', 'high']]);
    expect(effortsFor(copilot, null)).toEqual(['none', 'low', 'medium', 'high']);
  });

  it('the effort goes to the program, and one the next model lacks is dropped', async () => {
    await claudeModels();
    const id = await start();
    await say(id, 'hi');
    expect(lastArgs()).not.toContain('--effort');
    await call['conversations.setEffort']({ id, effort: 'xhigh' });
    await say(id, 'hi');
    expect(lastArgs()).toContain('--effort xhigh');
    expect(await call['conversations.setModel']({ id, model: 'sonnet' })).toMatchObject({ model: 'sonnet', effort: 'xhigh' });
    expect(await call['conversations.setModel']({ id, model: 'claude-opus-4-6' })).toMatchObject({ effort: null });
    await call['conversations.setEffort']({ id, effort: 'max' });
    expect(await call['conversations.setAccount']({ id, providerId: 'copilot', accountId: null })).toMatchObject({ model: null, effort: null });
    await call['conversations.setEffort']({ id, effort: 'high' });
    await say(id, 'hi');
    expect(lastArgs()).toContain('--effort high');
    expect(ipcInputs['conversations.setEffort'].safeParse({ id, effort: 'high --yolo' }).success).toBe(false);
  });

  it('the model that really answered is shown, and it is said once if it is not the chosen one', async () => {
    process.env.COPILOT_HOME = fake.home;
    const id = await start('copilot');
    const list = () => app.services.conversations.listMessages(id);
    await call['conversations.setModel']({ id, model: 'gpt-5-mini' });
    await say(id, 'hi');
    expect(list().map((m) => `${m.role} ${m.model ?? ''}`)).toEqual(['user ', 'assistant gpt-5-mini']);
    await say(id, '[othermodel] hi');
    await say(id, '[othermodel] again');
    expect(list().filter((m) => m.role === 'notice').map((m) => m.content)).toEqual([expect.stringContaining('answered with gpt-6-luna instead of GPT-5 Mini')]);
    expect(list().at(-1)).toMatchObject({ role: 'assistant', model: 'gpt-6-luna' });
  });

  it('a workflow from before has no effort, and that is fine', () => {
    const { effort: _none, ...old } = newStep('agent', { instructions: 'x' });
    const doc = { id: crypto.randomUUID(), steps: [old], links: [] };
    expect(JSON.stringify(ipcInputs['workflows.save'].parse(doc))).toContain('"effort":null');
  });
});

describe('Auto', () => {
  it('is Claude Code\'s own mode, and turns into Edit files with a provider that has no safety check', async () => {
    expect(permissionsFor('claude-code')).toContain('auto');
    expect(permissionsFor('copilot')).not.toContain('auto');
    const id = await start();
    expect(await call['conversations.setPermissionMode']({ id, permissionMode: 'auto' })).toMatchObject({ permissionMode: 'auto' });
    await say(id, 'hi');
    expect(lastArgs()).toContain('--permission-mode auto');
    expect(lastArgs()).not.toMatch(/bypass|dangerously/i);

    expect(await call['conversations.setAccount']({ id, providerId: 'copilot', accountId: null })).toMatchObject({ permissionMode: 'edit-files' });
    expect(await call['conversations.setPermissionMode']({ id, permissionMode: 'auto' })).toMatchObject({ permissionMode: 'edit-files' });
    expect(app.services.conversations.create({ projectId, permissionMode: 'auto', providerId: 'copilot' }).permissionMode).toBe('edit-files');
  });
});

describe('context', () => {
  it('is known after a reply, can be looked into, and is made smaller on request', async () => {
    const id = await start();
    await expect(Promise.resolve().then(() => call['conversations.compact']({ id }))).rejects.toThrow(/after the next reply/);
    await say(id, 'hi');
    expect(get(id)).toMatchObject({ contextUsed: 160_000, contextSize: 1_000_000 });
    const runs = fake.runs().length;
    const report = await call['conversations.context']({ id });
    expect(report).toMatchObject({ used: 160_000, size: 1_000_000 });
    expect(report.parts).toContainEqual({ name: 'Messages', tokens: 121_000, kind: 'used' });
    expect(fake.runs()).toHaveLength(runs); // looking costs nothing
    expect(report.parts.map((p) => p.name)).not.toContain('MCP tools (deferred)'); // takes no room until it is needed

    const compacting = call['conversations.compact']({ id });
    await waitFor(() => app.services.runner.isActive(id), 'it to start');
    await expect(app.services.runner.send(id, 'meanwhile')).rejects.toThrow(/still working/);
    expect(await compacting).toMatchObject({ contextUsed: 41_000, contextSize: 1_000_000, status: 'idle' });
    const list = app.services.conversations.listMessages(id);
    expect(list.map((m) => m.role)).toEqual(['user', 'assistant', 'notice']);
    expect(list.at(-1)!.content).toContain('from 160k to 41k tokens');
    expect(fake.runs().at(-1)!.prompt).toBe('/compact');

    await say(id, 'go on');
    expect(fake.runs().at(-1)!.prompt).toBe('go on'); // the same session, so nothing is told twice
  });

  it('works the same with Copilot', async () => {
    const id = await start('copilot');
    await say(id, 'hi');
    expect(get(id)).toMatchObject({ contextUsed: 64_000, contextSize: 128_000 });
    expect((await call['conversations.context']({ id })).parts.map((p) => `${p.name} ${p.tokens} ${p.kind}`)).toEqual(['System Prompt 9000 used', 'MCP Tools 0 used', 'Messages 55000 used', 'Free Space 57600 free', 'Buffer 6400 buffer']);
    expect(await call['conversations.compact']({ id })).toMatchObject({ contextUsed: 15_000, contextSize: 128_000 });
    expect(app.services.conversations.listMessages(id).at(-1)!.content).toContain('from 64k to 15k tokens');
  });

  it('says plainly when it could not be done, and gives no number it is not sure of', async () => {
    const copilot = await start('copilot');
    await say(copilot, 'hi');
    writeFileSync(join(fake.home, 'free-plan'), '');
    await expect(call['conversations.compact']({ id: copilot })).rejects.toThrow(/automatic choice of model/);
    expect(app.services.conversations.listMessages(copilot)).toHaveLength(2);

    const id = await start();
    await say(id, 'hi');
    writeFileSync(join(fake.home, 'short'), '');
    expect(await call['conversations.compact']({ id })).toMatchObject({ contextUsed: null });
    expect(app.services.conversations.listMessages(id).at(-1)!.content).toContain('How much shows after the next reply');
  });

  it('can be stopped, and then nothing has changed', async () => {
    const id = await start();
    await say(id, 'hi');
    const compacting = Promise.resolve(call['conversations.compact']({ id })).catch((e: Error) => e.message);
    await waitFor(() => app.services.runner.isActive(id), 'it to start');
    await app.services.runner.stop(id);
    expect(await compacting).toMatch(/Stopped/);
    expect(get(id)).toMatchObject({ contextUsed: 160_000 });
    expect(app.services.conversations.listMessages(id)).toHaveLength(2);
  });

  it('tells when Claude made room by itself in the middle of a reply', () => {
    const parser = new ClaudeStreamParser();
    const step = (tokens: number) => parser.push(JSON.stringify({ type: 'assistant', message: { id: `m${tokens}`, model: 'x', content: [], usage: { input_tokens: tokens, output_tokens: 1 } } }));
    step(900_000);
    const [event] = parser.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'u', compact_metadata: { trigger: 'auto' } }));
    expect(event).toMatchObject({ type: 'tool-start', tool: { name: 'Compact', state: 'done' } });
    step(50_000);
    parser.push(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'sub', message: { id: 's', model: 'y', content: [], usage: { input_tokens: 5 } } })); // a helper has a memory of its own
    parser.push(JSON.stringify({ type: 'result', is_error: false, modelUsage: { x: { contextWindow: 1_000_000 }, y: { contextWindow: 200_000 } } }));
    expect(parser.finish({ code: 0, stderr: '', cancelled: false }).context).toEqual({ used: 50_001, size: 1_000_000 });
  });

  it('is shown in round numbers, and an unknown answer is not guessed at', () => {
    expect([940, 1000, 2690, 51_250, 999_700, 1_000_000, 1_250_000].map(tokenCount)).toEqual(['940', '1k', '2.7k', '51k', '1M', '1M', '1.3M']);
    expect(readContext('Something else')).toBeNull();
    expect(readEfforts([{ id: 'mode', options: [{ value: 'high' }] }])).toEqual([]);
    expect(readEfforts(undefined)).toEqual([]);
  });
});
