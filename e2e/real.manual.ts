// Checks Smurfy against the real Claude Code and the account this computer is signed in to. It uses a little of that plan.
// Not part of the test suite. Run on purpose with: npx playwright test --config playwright.real.config.ts
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

test('the real Claude Code answers, uses a tool, and remembers', async () => {
  const started = Date.now();
  const mark = (what: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${what}`);
  const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
  const project = join(root, 'sample');
  mkdirSync(project);
  writeFileSync(join(project, 'fruit.txt'), 'papaya\n');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
  try {
    const page = await app.firstWindow();
    mark('window');
    const row = page.getByRole('listitem', { name: 'This computer', exact: true });
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Accounts' }).click();
    await expect(row).toContainText('shared with Claude Code', { timeout: 30_000 });
    mark('account checked');

    await page.getByRole('button', { name: 'Link a project folder' }).click();
    await page.getByLabel('Folder', { exact: true }).fill(project);
    await page.getByLabel('Name', { exact: true }).fill('Sample');
    await page.getByRole('button', { name: 'Link project' }).click();
    await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Default model' }).click();
    await page.getByRole('menuitemradio', { name: /^Haiku/ }).first().click();

    const box = page.getByRole('textbox', { name: 'Message' });
    const send = page.getByRole('button', { name: 'Send' });
    for (const [text, answer] of [
      ['Read fruit.txt and reply with only the word in it.', /papaya/i],
      ['Without reading anything again, reply with only that word in capitals.', /PAPAYA/],
    ] as const) {
      await box.fill(text);
      await box.press('Enter');
      await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
      await expect(send).toBeVisible({ timeout: 120_000 });
      await expect(page.locator('.prose-msg').last()).toContainText(answer);
      mark('answered');
    }
    const id = await page.evaluate(async () => ((await window.smurfy.invoke('conversations.list', { scope: { kind: 'all' } })) as { data: { id: string }[] }).data[0]!.id);
    const list = await page.evaluate(async (cid) => ((await window.smurfy.invoke('conversations.messages', { id: cid })) as { data: { role: string; status: string; model: string; meta: object }[] }).data, id);
    console.log(JSON.stringify(list.filter((m) => m.role === 'assistant').map((m) => ({ status: m.status, model: m.model, meta: m.meta }))));
    const providers = await page.evaluate(async () => ((await window.smurfy.invoke('providers.list')) as { data: { installation: { version: string }; accounts: { status: string; usage: unknown }[] }[] }).data[0]!);
    console.log(JSON.stringify({ version: providers.installation.version, accounts: providers.accounts.map((a) => ({ status: a.status, usage: a.usage })) }));
  } finally {
    await app.close().catch(() => undefined);
    mark('closed');
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

test('asks before running code, undoes a reply, and hands a task to another agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
  const project = join(root, 'sample');
  mkdirSync(project);
  writeFileSync(join(project, 'fruit.txt'), 'papaya\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'ignore' });
  git('init', '-b', 'main');
  git('add', '-A');
  git('commit', '-m', 'start');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('1 account connected')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Link a project folder' }).first().click();
    await page.getByLabel('Folder', { exact: true }).fill(project);
    await page.getByLabel('Name', { exact: true }).fill('Sample');
    await page.getByRole('button', { name: 'Link project' }).click();
    await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Default model' }).click();
    await page.getByRole('menuitemradio', { name: /^Haiku/ }).first().click();
    await page.getByRole('button', { name: 'Read only' }).click();
    await page.getByRole('menuitemradio', { name: /Edit files/ }).click();
    const box = page.getByRole('textbox', { name: 'Message' });
    const idle = page.getByText('No agents working');

    await box.fill(`Do both: 1) change the word in fruit.txt to mango. 2) run exactly this shell command once: node -e "require('fs').writeFileSync('ran.txt','x')". Then reply with one short sentence.`);
    await box.press('Enter');
    const card = page.getByRole('region', { name: 'Run this command?' });
    await expect(card).toContainText('writeFileSync', { timeout: 120_000 });
    expect(existsSync(join(project, 'ran.txt'))).toBe(false);
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(idle).toBeVisible({ timeout: 120_000 });
    expect(existsSync(join(project, 'ran.txt'))).toBe(true);
    expect(readFileSync(join(project, 'fruit.txt'), 'utf8')).toContain('mango');

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Undid the changes to 2 files.')).toBeVisible();
    expect(readFileSync(join(project, 'fruit.txt'), 'utf8')).toContain('papaya');

    await box.fill('Use your assign_task tool to give another agent this read-only task, titled "Read fruit": read fruit.txt and report the word in it. Then end your reply. When its report arrives, reply with only that word in capitals.');
    await box.press('Enter');
    const task = page.getByRole('region', { name: /Start another agent/ });
    await expect(task).toBeVisible({ timeout: 120_000 });
    console.log(await task.innerText());
    await task.getByRole('button', { name: 'Start it' }).click();
    await expect(page.getByText(/Report on “.*” \(done\)/).first()).toBeVisible({ timeout: 180_000 });
    await expect(idle).toBeVisible({ timeout: 120_000 });
    console.log(await page.locator('.prose-msg').allInnerTexts());
    await expect(page.locator('.prose-msg').last()).toContainText('PAPAYA');
  } finally {
    const pid = app.process().pid!;
    const closed = app.close().catch(() => undefined);
    await Promise.race([closed, new Promise((r) => setTimeout(r, 8000))]);
    try {
      process.kill(pid); // a failed check can leave an agent working, and closing would then ask first
    } catch {
      // Already closed.
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

test('a workflow: real agents confirm their steps, pass reports on, and one that cannot succeed stops it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
  const project = join(root, 'sample');
  mkdirSync(project);
  writeFileSync(join(project, 'fruit.txt'), 'papaya\n');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('1 account connected')).toBeVisible({ timeout: 30_000 });
    const ask = <T>(channel: string, input: unknown) =>
      page.evaluate(async ([c, i]) => {
        const r = (await window.smurfy.invoke(c as string, i)) as { ok: boolean; data: unknown; error?: string };
        if (!r.ok) throw new Error(r.error);
        return r.data;
      }, [channel, input]) as Promise<T>;
    const { id: projectId } = await ask<{ id: string }>('projects.create', { name: 'Sample', rootPath: project });
    const { id } = await ask<{ id: string }>('workflows.create', { name: 'Fruit', projectId, template: 'empty' });
    const step = (title: string, y: number, instructions: string, checks: object[]) => ({ id: crypto.randomUUID(), kind: 'agent', title, x: 0, y, instructions, permissionMode: 'read-only', model: 'haiku', accountId: null, checks, onFail: { retries: 0, then: 'stop', backTo: null, backTimes: 1 }, askFirst: false, timeoutMinutes: 10 });
    const steps = [
      step('Read', 0, 'Read fruit.txt and report the word in it.', [{ type: 'confirmed' }]),
      step('Shout', 200, 'Write the word from the report before yours in capitals. Do not read any files.', [{ type: 'confirmed' }, { type: 'contains', text: 'PAPAYA' }]),
      step('Impossible', 400, 'Report the word in vegetable.txt. If that file is missing, the step cannot be completed. Do not look anywhere else.', [{ type: 'confirmed' }]),
      step('Never', 600, 'Say hello.', [{ type: 'confirmed' }]),
    ];
    await ask('workflows.save', { id, steps, links: steps.slice(1).map((s, i) => ({ id: crypto.randomUUID(), source: steps[i]!.id, target: s.id })) });
    const run = await ask<{ id: string }>('workflows.start', { id, input: 'This is a small test. Keep every answer to one sentence.' });
    type Doc = { run: { state: string; error: string | null }; states: { stepId: string; state: string; note: string | null; output: string | null }[] };
    await expect.poll(async () => (await ask<Doc>('workflows.run', { runId: run.id })).run.state, { timeout: 240_000, intervals: [1000] }).not.toBe('running');
    const doc = await ask<Doc>('workflows.run', { runId: run.id });
    const states = steps.map((s) => doc.states.find((x) => x.stepId === s.id)!);
    console.log(JSON.stringify({ run: doc.run, states }, null, 1));
    expect(states.map((s) => s.state)).toEqual(['done', 'done', 'failed', 'pending']);
    expect(doc.run.error).toContain("The agent says it isn't complete");
    const providers = await ask<{ accounts: { usage: unknown }[] }[]>('providers.list', {});
    console.log(JSON.stringify(providers[0]!.accounts[0]!.usage));
  } finally {
    const pid = app.process().pid!;
    await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 8000))]);
    try {
      process.kill(pid);
    } catch {
      // Already closed.
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

test('the real GitHub Copilot reads, changes a file after a yes, remembers, and finishes a workflow step', async () => {
  const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
  const project = join(root, 'sample');
  mkdirSync(project);
  writeFileSync(join(project, 'fruit.txt'), 'papaya\n');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
  const started = Date.now();
  const mark = (what: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${what}`);
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('GitHub Copilot: 1 account connected')).toBeVisible({ timeout: 90_000 });
    mark('connected');
    const ask = <T>(channel: string, input: unknown = {}) =>
      page.evaluate(async ([c, i]) => {
        const r = (await window.smurfy.invoke(c as string, i)) as { ok: boolean; data: unknown; error?: string };
        if (!r.ok) throw new Error(r.error);
        return r.data;
      }, [channel, input]) as Promise<T>;
    const { id: projectId } = await ask<{ id: string }>('projects.create', { name: 'Sample', rootPath: project });
    const { id } = await ask<{ id: string }>('conversations.create', { projectId });
    await ask('conversations.setAccount', { id, providerId: 'copilot', accountId: null });
    await ask('conversations.setModel', { id, model: 'gpt-5-mini' });
    await ask('conversations.setPermissionMode', { id, permissionMode: 'ask-first' });
    type Reply = { role: string; status: string; content: string; meta: { tools?: { name: string; summary: string; state: string }[]; changes?: object; error?: object; inputTokens?: number } };
    const reply = async () => {
      await expect.poll(async () => (await ask<Reply[]>('conversations.messages', { id })).at(-1)!.status, { timeout: 180_000 }).not.toBe('streaming');
      return (await ask<Reply[]>('conversations.messages', { id })).at(-1)!;
    };
    await ask('conversations.send', { id, content: 'Read fruit.txt, then change the word in it to mango with your edit tool. Do not run commands. Then reply with one short sentence.' });
    let question: { id: string; question: string; detail: string } | undefined;
    await expect
      .poll(
        async () => {
          [question] = await ask<{ id: string; question: string; detail: string }[]>('approvals.list');
          const last = (await ask<Reply[]>('conversations.messages', { id })).at(-1)!;
          if (!question && last.status !== 'streaming') throw new Error(`It ended without asking: ${JSON.stringify(last)}`);
          return question?.question ?? '';
        },
        { timeout: 240_000, intervals: [500] },
      )
      .toContain('fruit.txt');
    mark(`${question!.question}\n${question!.detail}`);
    expect(readFileSync(join(project, 'fruit.txt'), 'utf8')).toContain('papaya');
    await ask('approvals.answer', { id: question!.id, decision: 'allow', note: '' });
    const first = await reply();
    mark(JSON.stringify({ content: first.content, status: first.status, meta: first.meta }));
    expect(readFileSync(join(project, 'fruit.txt'), 'utf8')).toContain('mango');
    expect(first).toMatchObject({ status: 'complete', meta: { changes: { modified: ['fruit.txt'] } } });
    await ask('conversations.send', { id, content: 'Without using any tool: which word was in the file before? Reply with only that word.' });
    const second = await reply();
    mark(second.content);
    expect(second.content.toLowerCase()).toContain('papaya');

    const { id: workflowId } = await ask<{ id: string }>('workflows.create', { name: 'Fruit', projectId, template: 'empty' });
    const step = { id: crypto.randomUUID(), kind: 'agent', title: 'Read', x: 0, y: 0, instructions: 'Read fruit.txt and report the word in it.', permissionMode: 'read-only', model: 'gpt-5-mini', providerId: 'copilot', accountId: null, checks: [{ type: 'confirmed' }], onFail: { retries: 0, then: 'stop', backTo: null, backTimes: 1 }, askFirst: false, timeoutMinutes: 10 };
    await ask('workflows.save', { id: workflowId, steps: [step], links: [] });
    const run = await ask<{ id: string }>('workflows.start', { id: workflowId, input: '' });
    await expect.poll(async () => (await ask<{ run: { state: string } }>('workflows.run', { runId: run.id })).run.state, { timeout: 180_000 }).not.toBe('running');
    const doc = await ask<{ run: object; states: { state: string; output: string }[] }>('workflows.run', { runId: run.id });
    mark(JSON.stringify({ run: doc.run, states: doc.states }));
    expect(doc.states[0]!.state).toBe('done');
    expect(doc.states[0]!.output).toMatch(/mango/i);
  } finally {
    const pid = app.process().pid!;
    await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 8000))]);
    try {
      process.kill(pid);
    } catch {
      // Already closed.
    }
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // Must not hide why the test failed.
    }
  }
});

for (const ai of ['Claude', 'Copilot'] as const) {
  test(`${ai}: sees a photo, thinks as long as chosen, and makes room`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
    const project = join(root, 'sample');
    mkdirSync(project);
    const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
    try {
      const page = await app.firstWindow();
      await expect(page.getByText(`${ai === 'Claude' ? 'Claude Code' : 'GitHub Copilot'}: 1 account connected`)).toBeVisible({ timeout: 90_000 });
      await page.evaluate((rootPath) => window.smurfy.invoke('projects.create', { name: 'Sample', rootPath }), project);
      await page.reload();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Sample', exact: true }).first().click();
      await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();
      await page.getByTitle('The account this conversation uses').click();
      await page.getByRole('menuitemradio', { name: new RegExp(`^${ai}, This computer`) }).click();
      await page.getByTitle('The model for your next message').click();
      console.log('models', (await page.getByRole('menuitemradio').allInnerTexts()).map((t) => t.split('\n')[0]).join(', '));
      await page.getByRole('menuitemradio', { name: ai === 'Claude' ? /^Haiku 5/ : /^GPT-5 Mini/ }).click();
      await page.getByRole('button', { name: 'Default effort' }).click();
      await page.getByRole('menuitemradio', { name: /^Low/ }).click();
      await page.getByRole('button', { name: 'Read only' }).click();
      await page.getByRole('menuitemradio', { name: ai === 'Claude' ? /^Auto/ : /^Edit files/ }).click();

      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [file] })) as never;
      }, join(process.cwd(), 'resources', 'icon.png'));
      await page.getByRole('button', { name: 'Add photos, files or a folder' }).click();
      await page.getByRole('menuitem', { name: /Add photos or files/ }).click();
      await expect(page.getByRole('img', { name: 'icon.png' })).toBeVisible();
      const box = page.getByRole('textbox', { name: 'Message' });
      const send = page.getByRole('button', { name: 'Send' });
      await box.fill('Which capital letter is the shape in this picture, and what is its main color? Then create color.txt with only that color in it.');
      await box.press('Enter');
      await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
      await expect(send).toBeVisible({ timeout: 180_000 });
      console.log('answer', await page.locator('.prose-msg').last().innerText());
      console.log('color.txt', existsSync(join(project, 'color.txt')) ? readFileSync(join(project, 'color.txt'), 'utf8') : 'missing', '| questions', await page.getByText('Waiting for your answer').count());

      const meter = page.getByRole('button', { name: /^Context: / });
      console.log(await meter.getAttribute('aria-label'));
      await meter.click();
      const panel = page.getByRole('dialog', { name: 'Context' });
      await expect(panel.getByText('Messages')).toBeVisible({ timeout: 60_000 });
      console.log((await panel.innerText()).replace(/\n+/g, ' '));
      await panel.getByRole('button', { name: 'Compact now' }).click();
      const notice = page.getByText(/summarized the conversation to make room|Nothing was summarized/).first();
      await expect(notice).toBeVisible({ timeout: 180_000 });
      console.log('compact:', await notice.innerText());
      console.log('after:', await page.getByRole('button', { name: /^Context/ }).getAttribute('aria-label'), '|', (await page.locator('main').innerText()).split('\n').filter((l) => l.includes('instead of')).join());
      const data = await page.evaluate(async () => ((await window.smurfy.invoke('conversations.list', { scope: { kind: 'all' } })) as { data: { contextUsed: number; contextSize: number }[] }).data[0]!);
      console.log(data.contextUsed, data.contextSize, readFileSync(join(root, 'data', 'logs', 'main.log'), 'utf8').split('\n').filter((l) => !/starting|loaded/.test(l)).join(' ; '));
    } finally {
      await app.close().catch(() => undefined);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });
}

test('ChatGPT: just asking, with a photo and a file, remembers, chat only, and makes room', async () => {
  const root = mkdtempSync(join(tmpdir(), 'smurfy-real-'));
  writeFileSync(join(root, 'note.txt'), 'The barangay meeting is on Friday at 2 PM.');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, SMURFY_USER_DATA: join(root, 'data'), ELECTRON_RENDERER_URL: '' } as Record<string, string> });
  const threads: string[] = [];
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('ChatGPT: 1 account connected')).toBeVisible({ timeout: 90_000 });
    await page.getByRole('main').getByRole('button', { name: 'Ask ChatGPT' }).click();
    await expect(page.getByRole('button', { name: 'Chat only' })).toBeVisible();
    await page.getByTitle('The model for your next message').click();
    console.log('models', (await page.getByRole('menuitemradio').allInnerTexts()).map((t) => t.split('\n')[0]).join(', '));
    await page.getByRole('menuitemradio').nth(1).click(); // the plan decides which models there are
    await page.getByRole('button', { name: 'Default effort' }).click();
    await page.getByRole('menuitemradio', { name: /^Low/ }).click();

    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: files })) as never;
    }, [join(process.cwd(), 'resources', 'icon.png'), join(root, 'note.txt')]);
    await page.getByRole('button', { name: 'Add photos, files or a folder' }).click();
    await page.getByRole('menuitem', { name: /Add photos or files/ }).click();
    await expect(page.getByRole('img', { name: 'icon.png' })).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Message' });
    const send = page.getByRole('button', { name: 'Send' });
    await box.fill('Three short lines: the capital letter and main color in the picture; the day of the meeting in my note; then try to create a file named hello.txt on my computer and say whether it worked.');
    await box.press('Enter');
    await expect(send).toBeVisible({ timeout: 180_000 });
    console.log('answer 1:', await page.locator('.prose-msg').last().innerText());
    await box.fill('In one line: what did my first message ask for?');
    await box.press('Enter');
    await expect(send).toBeVisible({ timeout: 180_000 });
    console.log('answer 2:', await page.locator('.prose-msg').last().innerText());
    console.log(await page.getByRole('button', { name: /^Context/ }).getAttribute('aria-label'));

    const list = async () => ((await page.evaluate(() => window.smurfy.invoke('conversations.list', { scope: { kind: 'all' } }))) as { data: { id: string; providerSessionId: string | null; contextUsed: number | null; contextSize: number | null }[] }).data;
    const [c] = await list();
    if (c?.providerSessionId) threads.push(c.providerSessionId);
    const scratch = join(root, 'data', 'scratch', c!.id);
    console.log('files in its folder:', existsSync(scratch) ? readdirSync(scratch) : 'no folder', '| hello.txt anywhere near:', existsSync(join(scratch, 'hello.txt')) || existsSync(join(root, 'hello.txt')));

    await page.getByRole('button', { name: /^Context/ }).click();
    await page.getByRole('dialog', { name: 'Context' }).getByRole('button', { name: 'Compact now' }).click();
    const notice = page.getByText(/summarized the conversation to make room|Nothing was summarized/).first();
    await expect(notice).toBeVisible({ timeout: 180_000 });
    console.log('compact:', await notice.innerText());
    const providers = ((await page.evaluate(() => window.smurfy.invoke('providers.list', {}))) as { data: { id: string; accounts: { plan: string | null; usage: object[] }[] }[] }).data;
    console.log('account:', JSON.stringify(providers.find((p) => p.id === 'codex')?.accounts.map((a) => ({ plan: a.plan, usage: a.usage }))));
    console.log('log:', readFileSync(join(root, 'data', 'logs', 'main.log'), 'utf8').split('\n').filter((l) => !/starting|loaded/.test(l)).join(' ; '));
  } finally {
    await app.close().catch(() => undefined);
    // The chats live in the user's own Codex folder too. Take out the ones this test made.
    for (const id of threads) console.log('deleted', id, await deleteCodexThread(id));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

async function deleteCodexThread(threadId: string): Promise<string> {
  const { findCodex } = await import('../src/main/providers/codex/command');
  const { spawn } = await import('node:child_process');
  const codex = findCodex();
  if (!codex) return 'no codex';
  const child = spawn(codex.file, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const answers = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  let rest = '';
  child.stdout.on('data', (d: Buffer) => {
    const lines = (rest + String(d)).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const m = JSON.parse(line) as { id?: number; result?: unknown; error?: { message: string } };
      if (m.id !== undefined) answers.get(m.id)?.(m);
    }
  });
  const ask = (id: number, method: string, params: object) => new Promise<{ result?: unknown; error?: { message: string } }>((done) => (answers.set(id, done), child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)));
  await ask(1, 'initialize', { clientInfo: { name: 'smurfy-test', title: null, version: '1' }, capabilities: null });
  child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
  const answer = await ask(2, 'thread/delete', { threadId });
  child.kill();
  return answer.error ? answer.error.message : 'ok';
}
