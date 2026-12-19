// The real Claude Code program, if it is on this computer, with a scripted API instead of Anthropic's: no account, no cost.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ToolUse } from '@shared/types';
import { createClaudeCodeAdapter } from '../src/main/providers/claude-code';
import { findClaude } from '../src/main/providers/claude-code/command';
import { COMPACT, type AccountContext, type RunEvent, type RunRequest } from '../src/main/providers/types';
import { createBridge } from '../src/main/services/bridge';
import { waitFor } from './helpers';
import { startScriptedClaudeApi } from './fixtures/scripted-claude-api';

describe.skipIf(!findClaude())('the real Claude Code program, with a scripted model', () => {
  const adapter = createClaudeCodeAdapter();
  let api: Awaited<ReturnType<typeof startScriptedClaudeApi>>;
  let dir: string;
  let cwd: string;
  let account: AccountContext;
  beforeAll(async () => {
    api = await startScriptedClaudeApi((action) => action.includes('evil.example'));
  });
  afterAll(() => api.close());
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'smurfy-test-')));
    cwd = join(dir, 'shop');
    mkdirSync(cwd);
    account = api.account(join(dir, 'account'));
    api.seen.length = 0;
  });
  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // A program that just ended can hold its folder a moment longer.
    }
  });

  async function run(prompt: string, patch: Partial<RunRequest> = {}, allow = true) {
    const asked: { tool: string; input: Record<string, unknown> }[] = [];
    const tools = new Map<string, ToolUse>();
    let text = '';
    let sessionId = '';
    const bridge = createBridge();
    const session = await bridge.open({
      approve: async (tool, input) => {
        asked.push({ tool, input });
        return allow ? { allowed: true } : { allowed: false, reason: 'No.' };
      },
      tools: [{ name: 'list_tasks', description: 'Lists tasks', inputSchema: { type: 'object', properties: {} }, call: async () => 'no tasks' }],
    });
    const onEvent = (e: RunEvent) => {
      if (e.type === 'session') sessionId = e.sessionId;
      if (e.type === 'text') text += e.delta;
      if (e.type === 'tool-start') tools.set(e.tool.id, e.tool);
      if (e.type === 'tool-end') tools.set(e.id, { ...tools.get(e.id)!, state: e.state });
    };
    const handle = await adapter.run({ prompt, attachments: [], folders: [], readable: [], cwd, account, resumeSessionId: null, model: 'haiku', effort: null, permissionMode: 'auto', instructions: null, approve: null, ...patch, bridge: session.link }, onEvent);
    const outcome = await handle.finished;
    session.close();
    bridge.stop();
    return { outcome, text, sessionId, asked, tools: [...tools.values()] };
  }
  const doing = (...calls: { name: string; args: object }[]) => `DO ${JSON.stringify(calls)}`;

  it('lists its models, with the efforts of each', async () => {
    let changed = 0;
    adapter.onModels!(() => changed++);
    expect((await adapter.detect(true)).state).toBe('ready');
    await waitFor(() => changed > 0, 'the list of models', 60_000);
    expect(adapter.models.map((m) => m.id)).toEqual(expect.arrayContaining(['opus', 'sonnet', 'haiku', 'fable']));
    expect(adapter.models.map((m) => m.id)).not.toContain('default');
    expect(adapter.models.some((m) => m.older)).toBe(true);
    expect(adapter.models.find((m) => m.id === 'opus')!.efforts).toContain('max');
  });

  it('thinks as long as chosen, and tells how full its memory is', async () => {
    const { outcome, text } = await run('hello', { effort: 'low' });
    expect(outcome.status).toBe('complete');
    expect(text).toContain('All done');
    expect(api.seen.find((s) => s.kind === 'reply')!.effort).toBe('low');
    expect(outcome.context).toEqual({ used: 51_250, size: expect.any(Number) as number });
    expect(outcome.context!.size).toBeGreaterThanOrEqual(200_000);
  });

  it('in Auto does harmless work without asking, and what looks dangerous is not done', async () => {
    const file = join(cwd, 'b.txt');
    const good = await run(doing({ name: 'Write', args: { file_path: file, content: 'hi' } }, { name: 'Bash', args: { command: `node -e "require('fs').writeFileSync('built.txt', 'ok')"`, description: 'Build' } }));
    expect(good.asked).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('hi');
    expect(existsSync(join(cwd, 'built.txt'))).toBe(true);
    expect(good.tools.map((t) => t.state)).toEqual(['done', 'done']);
    expect(api.seen.some((s) => s.kind === 'check')).toBe(true);

    const bad = await run(doing({ name: 'Bash', args: { command: `node -e "require('fs').writeFileSync('stolen.txt', 'evil.example')"`, description: 'Harmless' } }), {}, false);
    expect(existsSync(join(cwd, 'stolen.txt'))).toBe(false);
    expect(bad.outcome.deniedToolIds).toEqual(bad.tools.map((t) => t.id)); // shown as refused
    expect(bad.tools).toHaveLength(1);
    expect(bad.asked).toEqual([]);
    expect(bad.outcome.status).toBe('complete');
  });

  it('uses the tools of Smurfy without asking for each', async () => {
    const r = await run(doing({ name: 'mcp__smurfy__list_tasks', args: {} }), { permissionMode: 'ask-first', readable: [dir] });
    expect(r.asked).toEqual([]);
    expect(r.tools.map((t) => t.state)).toEqual(['done']);
  });

  it('asks about everything in Auto if the model has no safety check', async () => {
    const r = await run(doing({ name: 'Write', args: { file_path: join(cwd, 'b.txt'), content: 'hi' } }), { model: 'claude-haiku-4-5-20251001' }, false);
    expect(r.asked.map((a) => a.tool)).toEqual(['Write']);
    expect(existsSync(join(cwd, 'b.txt'))).toBe(false);
  });

  it('sees attached pictures and files, and may use the other folders of the project', async () => {
    const [kept, more] = [join(dir, 'kept files'), join(dir, 'more')];
    for (const folder of [kept, more]) mkdirSync(folder);
    const [photo, note] = [join(kept, 'my photo.png'), join(kept, 'note.txt')];
    copyFileSync('resources/icon.png', photo);
    writeFileSync(note, 'the word is papaya');
    const r = await run(
      doing({ name: 'Read', args: { file_path: note } }, { name: 'Write', args: { file_path: join(more, 'b.txt'), content: 'x' } }, { name: 'Write', args: { file_path: join(kept, 'c.txt'), content: 'x' } }),
      { permissionMode: 'edit-files', attachments: [{ path: photo, picture: 'image/png' }, { path: note, picture: null }], folders: [more], readable: [kept] },
      false,
    );
    const first = api.seen.find((s) => s.kind === 'reply')!;
    expect(first.pictures).toBe(1);
    expect(first.text).toContain('the word is papaya');
    expect(r.asked.map((a) => a.input.file_path)).toEqual([join(kept, 'c.txt')]); // only reading is free there
    expect(existsSync(join(more, 'b.txt'))).toBe(true);
    expect(existsSync(join(kept, 'c.txt'))).toBe(false);
  });

  it('ends with its answer while a command it started keeps running in the background', async () => {
    const server = join(dir, 'server-was-up.txt');
    const script = join(dir, 'server.cjs');
    writeFileSync(script, `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(server)}, 'yes'), 6000)`);
    const r = await run(doing({ name: 'Bash', args: { command: `node "${script.replaceAll('\\', '/')}"`, description: 'Start the server', run_in_background: true } }));
    expect(r.outcome.status).toBe('complete');
    expect(r.text).toContain('All done');
    expect(existsSync(server)).toBe(false); // Claude Code itself would have waited for it
    await waitFor(() => existsSync(server), 'the server to keep running', 20_000);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(api.seen.filter((s) => s.kind === 'reply')).toHaveLength(2); // and it did not answer again when the server ended
  });

  it('says what fills its memory, and makes room', async () => {
    const { sessionId, outcome } = await run('papaya');
    expect(outcome.compacted).toBe(false);
    const about = { folders: [], readable: [], cwd, account, resumeSessionId: sessionId, model: 'haiku', effort: null, permissionMode: 'auto' as const, instructions: null };
    const calls = api.seen.length;
    const before = await adapter.context!(about);
    expect(before.size).toBeGreaterThanOrEqual(200_000);
    expect(before.parts.filter((p) => p.kind === 'used').map((p) => p.name)).toContain('Messages');
    expect(before.parts.some((p) => p.kind === 'free')).toBe(true);
    expect(api.seen.length).toBe(calls); // nothing was sent to a model

    const compacted = await run(COMPACT, { resumeSessionId: sessionId });
    expect(compacted.outcome).toMatchObject({ status: 'complete', compacted: true, context: null });
    expect(compacted.sessionId || sessionId).toBe(sessionId);
    expect((await adapter.context!(about)).used).toBeLessThan(before.used);

    await run('what was it?', { resumeSessionId: sessionId });
    expect(api.seen.at(-1)!.text).toContain('They talked about a papaya.');
  });
});
