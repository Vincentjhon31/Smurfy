// Long lists and long conversations are drawn in parts. Nothing may be missing, and reading must not jump.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox } from './launch';

const sandbox = new Sandbox();
test.afterAll(() => sandbox.dispose());

test('a long conversation and a long list show everything as you scroll', async () => {
  let { app, page } = await sandbox.launch();
  await expect(page.getByRole('heading', { name: 'Start with a project folder' })).toBeVisible();
  await app.close();
  const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(join(sandbox.dataDir, 'smurfy.db'));
  const now = Date.now();
  db.transaction(() => {
    const c = db.prepare('insert into conversations (id, title, created_at, updated_at) values (?, ?, ?, ?)');
    const m = db.prepare("insert into messages (id, conversation_id, role, content, status, created_at) values (?, ?, ?, ?, 'complete', ?)");
    for (let i = 0; i < 200; i++) {
      const id = randomUUID();
      c.run(id, i === 0 ? 'Long' : `Talk ${i}`, now - i * 1000, now - i * 1000);
      if (i === 0) for (let k = 1; k <= 90; k++) m.run(randomUUID(), id, k % 2 ? 'user' : 'assistant', `Message number ${k}.\n\nSecond line.`, now + k);
    }
  })();
  db.close();

  ({ app, page } = await sandbox.launch());
  const main = page.getByRole('main');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Long' }).click();
  await expect(main.getByText('Message number 90.')).toBeInViewport();
  expect(await main.getByText(/^Message number/).count()).toBeLessThan(60);

  // Scrolling up in small steps: what is in view never jumps by more than the step, and the first message is reached.
  await main.getByText('Message number 90.').hover();
  const first = main.getByText('Message number 1.', { exact: true });
  let jumps = 0;
  for (let i = 0; i < 400 && !(await first.count()); i++) {
    const anchor = await main.getByText(/^Message number/).evaluateAll((all) => {
      const at = all.find((el) => el.getBoundingClientRect().top > 250)!;
      return { text: at.textContent!, top: at.getBoundingClientRect().top };
    });
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(30);
    const top = await main.getByText(anchor.text, { exact: true }).evaluate((el) => el.getBoundingClientRect().top);
    if (top < anchor.top - 2 || top > anchor.top + 320) jumps++;
  }
  expect(jumps).toBe(0);
  await expect(main.getByText(/^Message number/)).toHaveCount(90);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Conversations/ }).click();
  await expect(main.getByText('Talk 1', { exact: true })).toBeVisible();
  await main.getByText('Talk 1', { exact: true }).hover();
  await expect(async () => {
    await page.mouse.wheel(0, 4000);
    await expect(main.getByText('Talk 199', { exact: true })).toBeInViewport({ timeout: 300 });
  }).toPass({ timeout: 15_000 });
  await app.close();
});
