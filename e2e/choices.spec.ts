// Model, effort, Auto and context in the message box of the built app, with a stand-in for Claude.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop');
test.beforeAll(() => void mkdirSync(projectDir, { recursive: true }));
test.afterAll(() => sandbox.dispose());

test('choosing a model, an effort and Auto, then looking at the context and making room', async () => {
  const { app, page } = await sandbox.launch({ copilot: true });
  const nav = page.getByRole('navigation', { name: 'Main' });
  await page.evaluate((rootPath) => window.smurfy.invoke('projects.create', { name: 'Shop', rootPath }), projectDir);
  await page.reload();
  await nav.getByRole('button', { name: 'Shop', exact: true }).first().click();
  await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();

  // The models are the ones Claude Code itself lists, the replaced ones apart.
  await page.getByTitle('The model for your next message').click();
  await expect(page.getByRole('menuitemradio', { name: /Opus 4\.6 Earlier version/ })).toBeVisible({ timeout: 15_000 });
  await shot(page, '80-models');
  await page.getByRole('menuitemradio', { name: /^Sonnet 5\.5/ }).click();

  await page.getByRole('button', { name: 'Default effort' }).click();
  await shot(page, '81-effort');
  await page.getByRole('menuitemradio', { name: /^Extra high/ }).click();
  await expect(page.getByRole('button', { name: 'Extra high' })).toBeVisible();

  await page.getByRole('button', { name: 'Read only' }).click();
  await shot(page, '82-permission');
  await page.getByRole('menuitemradio', { name: /^Auto/ }).click();
  await expect(page.getByText(/approves its own actions, after a safety check/)).toBeVisible();

  // Nothing is known before the first reply.
  await page.getByRole('button', { name: 'Context' }).click();
  await expect(page.getByRole('dialog', { name: 'Context' })).toContainText('after its next reply');
  await page.keyboard.press('Escape');
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('hello');
  await box.press('Enter');
  const meter = page.getByRole('button', { name: 'Context: 16% used' });
  await meter.click();
  const panel = page.getByRole('dialog', { name: 'Context' });
  await expect(panel).toContainText('160k of 1M tokens');
  await expect(panel.getByText('System tools')).toBeVisible();
  await shot(page, '83-context');

  await panel.getByRole('button', { name: 'Compact now' }).click();
  await expect(page.getByPlaceholder('Claude is summarizing the conversation to make room.')).toBeVisible();
  await expect(page.getByText(/summarized the conversation to make room, from 160k to 41k tokens/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Context: 4% used' })).toBeVisible();
  await shot(page, '84-compacted');

  // A model without efforts has nothing to choose. Copilot has no Auto, so it goes back to a setting that asks.
  await page.getByTitle('The model for your next message').click();
  await page.getByRole('menuitemradio', { name: /^Haiku 4\.5/ }).click();
  await expect(page.getByRole('button', { name: /effort|Extra high/ })).toHaveCount(0);
  await page.getByTitle('The account this conversation uses').click();
  await page.getByRole('menuitemradio', { name: /^Copilot, This computer/ }).click();
  await expect(page.getByRole('button', { name: 'Edit files' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Context', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit files' }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(3);
  await app.close();
});
