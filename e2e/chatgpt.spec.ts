// ChatGPT in the built app, with a stand-in for Codex: just asking, from the home page.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
test.beforeAll(() => {
  writeFileSync(join(sandbox.claudeHome, 'codex-login.json'), JSON.stringify({ email: 'me@example.com', plan: 'free' }));
});
test.afterAll(() => sandbox.dispose());

test('ChatGPT: ask from the home page, chat only, choose a model, and its account with plan and usage', async () => {
  test.setTimeout(90_000);
  const { app, page } = await sandbox.launch({ codex: true });
  const ask = page.getByRole('main').getByRole('button', { name: 'Ask ChatGPT' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await ask.click();

  await expect(page.getByText(/Ask ChatGPT anything/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chat only' })).toBeVisible();
  await expect(page.getByText(/Just asking\. ChatGPT can't open anything/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a folder to work in' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chat only' }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(1);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Default model' }).click();
  await page.getByRole('menuitemradio', { name: /GPT-6\.2-Sol/ }).click();
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('Give me three names for a town fiesta');
  await box.press('Enter');
  await expect(page.locator('.prose-msg').last()).toContainText('ChatGPT heard: Give me three names for a town fiesta');
  await shot(page, '75-chatgpt');

  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('button', { name: 'Accounts' }).click();
  const section = page.getByRole('region', { name: 'ChatGPT' });
  await expect(section).toContainText('me@example.com');
  await expect(section).toContainText('Free');
  await expect(section).toContainText(/Month/);
  await shot(page, '76-chatgpt-account');
  await app.close();
});
