// Drives the built app (out/) with a throwaway data folder. Run with: npm run test:e2e
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop-api');
const launch = () => sandbox.launch();

test.beforeAll(() => {
  mkdirSync(join(projectDir, 'routes'), { recursive: true });
  writeFileSync(join(projectDir, 'composer.json'), '{}');
  writeFileSync(join(projectDir, 'routes', 'web.php'), '<?php');
});

test.afterAll(() => sandbox.dispose());

test('first run, projects, conversations, search, trash and restart', async () => {
  let { app, page } = await launch();

  // The page is served from the app's own protocol and cannot reach Node.
  expect(page.url()).toBe('smurfy://app/index.html');
  const exposure = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    bridge: Object.keys(window.smurfy).sort(),
  }));
  // pathOf only tells where a file the user dropped is.
  expect(exposure).toEqual({ require: 'undefined', process: 'undefined', bridge: ['invoke', 'on', 'pathOf', 'platform'] });

  // The main process refuses unknown channels and malformed input.
  const refused = await page.evaluate(async () => [
    await window.smurfy.invoke('fs.readFile', { path: 'C:\\Windows\\win.ini' }),
    await window.smurfy.invoke('conversations.get', { id: '../../etc' }),
    await window.smurfy.invoke('projects.listFiles', { id: crypto.randomUUID(), relPath: '..\\..' }),
  ]);
  expect(refused.every((r) => (r as { ok: boolean }).ok === false)).toBe(true);

  // First run invites a project.
  await expect(page.getByRole('heading', { name: 'Start with a project folder' })).toBeVisible();
  await shot(page, '01-first-run');

  // Link a project by typing its path.
  await page.getByRole('button', { name: 'Link a project folder' }).first().click();
  await page.getByLabel('Folder', { exact: true }).fill(projectDir);
  await page.getByLabel('Name', { exact: true }).fill('Shop API');
  await page.getByRole('button', { name: 'Link project' }).click();
  await expect(page.getByRole('heading', { name: 'Shop API', level: 1 })).toBeVisible();
  await expect(page.getByText('Not a git repository')).toBeVisible();

  // Its files show in the side panel, and folders expand.
  await expect(page.getByRole('button', { name: 'composer.json' })).toBeVisible();
  await page.getByRole('button', { name: 'routes' }).click();
  await expect(page.getByRole('button', { name: 'web.php' })).toBeVisible();

  // Instructions save by themselves.
  await page.getByRole('textbox').fill('Laravel 11. Run tests with php artisan test.');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 5000 });
  await shot(page, '02-project');

  // A conversation in the project, named after its first message.
  await page.getByRole('button', { name: 'New conversation' }).last().click();
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('Add rate limiting to the checkout endpoint');
  await box.press('Enter');
  await expect(page.locator('.selectable').getByText('Add rate limiting to the checkout endpoint').first()).toBeVisible();
  await expect(page.getByText('You said:')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add rate limiting to the checkout endpoint', level: 1 })).toBeVisible();
  await shot(page, '03-conversation');

  // Search finds it by a word inside the message.
  await page.keyboard.press('Control+K');
  await page.getByRole('textbox', { name: 'Search' }).fill('checko');
  await expect(page.getByRole('option').filter({ hasText: 'Add rate limiting' })).toBeVisible();
  await shot(page, '04-search');
  await page.keyboard.press('Escape');

  // Delete, then undo from the toast.
  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('Deleted “Add rate limiting to the checkout endpoint”')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Add rate limiting to the checkout endpoint')).toBeVisible();

  // The theme button flips the theme, whichever one Windows started us in, and the choice is saved.
  const themeButton = page.getByRole('button', { name: /^Switch to (light|dark) theme$/ });
  const startedDark = (await themeButton.getAttribute('aria-label')) === 'Switch to light theme';
  await themeButton.click();
  const flipped = startedDark ? 'Switch to dark theme' : 'Switch to light theme';
  await expect(page.getByRole('button', { name: flipped })).toBeVisible();
  const saved = await page.evaluate(() => window.smurfy.invoke('settings.get'));
  expect((saved as { data: { theme: string } }).data.theme).toBe(startedDark ? 'light' : 'dark');
  await page.getByRole('navigation', { name: 'Main' }).getByText('Add rate limiting to the checkout endpoint').click();
  await shot(page, `05-conversation-${startedDark ? 'light' : 'dark'}`);

  // Everything survives a restart, the theme included.
  await app.close();
  ({ app, page } = await launch());
  await expect(page.getByRole('heading', { name: 'Add rate limiting to the checkout endpoint', level: 1 })).toBeVisible();
  await expect(page.locator('.selectable').getByText('Add rate limiting to the checkout endpoint').first()).toBeVisible();
  await expect(page.getByText('You said:')).toBeVisible();
  await expect(page.getByRole('button', { name: flipped })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('heading', { name: 'Pick up where you left off' })).toBeVisible();
  await shot(page, `06-home-${startedDark ? 'light' : 'dark'}`);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  await shot(page, '07-settings-dark');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
  await shot(page, '08-home-dark');
  await app.close();
});
