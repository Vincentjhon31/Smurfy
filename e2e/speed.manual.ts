// Measures the built app with a year's worth of heavy use. Run with: npx playwright test --config playwright.speed.config.ts
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { Sandbox } from './launch';

const CONVERSATIONS = 2000;
const MESSAGES = 50;
const LONG = 1500; // messages in one very long conversation
const sandbox = new Sandbox();
test.afterAll(() => sandbox.dispose());

const words = 'checkout wishlist payment route controller the a fix test migration customer order and with returns error page button table'.split(' ');
const text = (n: number) => Array.from({ length: n }, (_, i) => words[(i * 7 + n) % words.length]).join(' ');

/** Time from `action` until `done` is visible, in milliseconds. */
async function time(page: Page, action: () => Promise<unknown>, done: () => Promise<unknown>): Promise<number> {
  const from = Date.now();
  await action();
  await done();
  return Date.now() - from;
}

test('a year of heavy use', async () => {
  test.setTimeout(600_000);
  let { app, page } = await sandbox.launch();
  await expect(page.getByRole('heading', { name: 'Start with a project folder' })).toBeVisible();
  await app.close();
  const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(join(sandbox.dataDir, 'smurfy.db'));
  mkdirSync(join(sandbox.root, 'shop'));
  const project = randomUUID();
  const now = Date.now();
  db.transaction(() => {
    db.prepare('insert into projects (id, name, root_path, created_at, updated_at) values (?, ?, ?, ?, ?)').run(project, 'Shop', join(sandbox.root, 'shop'), now, now);
    const c = db.prepare('insert into conversations (id, project_id, title, created_at, updated_at) values (?, ?, ?, ?, ?)');
    const m = db.prepare("insert into messages (id, conversation_id, role, content, status, created_at) values (?, ?, ?, ?, 'complete', ?)");
    for (let i = 0; i < CONVERSATIONS; i++) {
      const id = randomUUID();
      const at = now - i * 600_000;
      const long = i === 3;
      c.run(id, i % 2 ? project : null, long ? 'The long one' : `${text(3)} ${i}`, at, at);
      for (let k = 0; k < (long ? LONG : MESSAGES); k++) m.run(randomUUID(), id, k % 2 ? 'assistant' : 'user', k % 2 ? `## Step ${k}\n\n${text(110)}\n\n- one\n- two\n\n\`\`\`ts\nconst a = ${k};\n\`\`\`` : text(25), at + k);
    }
  })();
  db.close();

  const result: Record<string, number> = {};
  for (const run of ['first', 'second']) {
    const from = Date.now();
    ({ app, page } = await sandbox.launch());
    result[`start, window (${run})`] = Date.now() - from;
    await expect(page.getByRole('button', { name: 'The long one' }).first()).toBeVisible();
    result[`start, usable (${run})`] = Date.now() - from;
    if (run === 'first') await app.close();
  }
  const ask = (channel: string, input: unknown = {}) =>
    page.evaluate(async ([c, i]) => {
      const t = performance.now();
      const r = (await window.smurfy.invoke(c as string, i)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(r.error);
      return Math.round(performance.now() - t);
    }, [channel, input]);
  await ask('conversations.list', { scope: { kind: 'all' } });
  result['list every conversation'] = await ask('conversations.list', { scope: { kind: 'all' } });
  result['list projects'] = await ask('projects.list');
  result['list agents'] = await ask('agents.list');
  result['search a common word'] = await ask('search.query', { text: 'wishlist' });
  result['search while typing'] = await ask('search.query', { text: 'w' });
  const nav = page.getByRole('navigation', { name: 'Main' });
  result['open Conversations'] = await time(page, () => nav.getByRole('button', { name: /^Conversations/ }).click(), () => expect(page.getByRole('main').getByText('The long one').first()).toBeVisible());
  result['open a 1500-message conversation'] = await time(page, () => nav.getByRole('button', { name: 'The long one' }).click(), () => expect(page.locator('.prose-msg').last()).toBeVisible());
  result['type in it (one key, worst of 20)'] = await (async () => {
    const box = page.getByRole('textbox', { name: 'Message' });
    await box.click();
    let worst = 0;
    for (let i = 0; i < 20; i++) {
      const t = Date.now();
      await box.press('a');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
      worst = Math.max(worst, Date.now() - t);
    }
    return worst;
  })();
  result['back to Home'] = await time(page, () => nav.getByRole('button', { name: 'Home' }).click(), () => expect(page.locator('.prose-msg')).toHaveCount(0));
  const memory = await app.evaluate(({ app: a }) => a.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0));
  result['memory, all processes (MB)'] = Math.round(memory / 1024);
  console.table(result);
  await app.close();
});
