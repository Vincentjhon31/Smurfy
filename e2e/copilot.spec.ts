// Claude and Copilot in the built app, with a stand-in for each: accounts, choosing, switching, approving, workflows.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop');
test.beforeAll(() => {
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(sandbox.claudeHome, 'copilot-login'), '');
});
test.afterAll(() => sandbox.dispose());

test('two providers: accounts, a default, switching in the middle, approving, and a mixed workflow', async () => {
  test.setTimeout(120_000);
  const { app, page } = await sandbox.launch({ copilot: true });
  await expect(page.getByText('GitHub Copilot: 1 account connected')).toBeVisible({ timeout: 15_000 });
  await page.evaluate((rootPath) => window.smurfy.invoke('projects.create', { name: 'Shop', rootPath }), projectDir);
  await page.reload();
  const nav = page.getByRole('navigation', { name: 'Main' });

  await nav.getByRole('button', { name: 'Accounts' }).click();
  const section = page.getByRole('region', { name: 'GitHub Copilot' });
  await expect(section).toContainText('shared with Copilot in your own terminal');
  await shot(page, '70-accounts');

  // Copilot for new conversations.
  await nav.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'GitHub Copilot' }).click();
  await nav.getByRole('button', { name: 'Shop', exact: true }).first().click();
  await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();
  await expect(page.getByText(/Copilot works in the project folder and can only read/)).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message' });
  await page.getByRole('button', { name: 'Read only' }).click();
  await page.getByRole('menuitemradio', { name: /Ask first/ }).click();
  await page.getByRole('button', { name: 'Default model' }).click();
  await page.getByRole('menuitemradio', { name: 'GPT-5 Mini' }).click();
  await box.fill('[edit] the page');
  await box.press('Enter');
  const question = page.getByRole('region', { name: /Change the file .*feature\.txt/ });
  await expect(question).toContainText('+new');
  await shot(page, '71-approve');
  await question.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.locator('.prose-msg').last()).toContainText('Copilot heard: [edit] the page');
  await expect(page.getByText('Secret thoughts')).toHaveCount(0);
  expect(readFileSync(join(projectDir, 'feature.txt'), 'utf8')).toBe('new');

  // On to Claude, in the same conversation.
  await page.getByTitle('The account this conversation uses').click();
  await page.getByRole('menuitemradio', { name: /^Claude, This computer/ }).click();
  await expect(page.getByText(/Switched from “GitHub Copilot, This computer” to “Claude Code, This computer”/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Default model' })).toBeVisible();
  await box.fill('What did you change?');
  await box.press('Enter');
  await expect(page.locator('.prose-msg').last()).toContainText('You said: What did you change?');
  await shot(page, '72-switched');

  // Each step of a workflow can use another one.
  await nav.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'New workflow' }).click();
  await page.getByText('Empty', { exact: true }).click();
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: /^Agent/ }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await details.getByLabel('What this agent does').fill('[finish] plan');
  await details.getByLabel('Account').selectOption({ label: 'Claude, default account' });
  await expect(details.getByLabel('Model').locator('option')).toContainText(['Default model', 'Opus']);
  await details.getByLabel('Account').selectOption({ label: 'Copilot, default account' });
  await expect(details.getByLabel('Model').locator('option')).toContainText(['Default model', 'Claude Sonnet 5']);
  await shot(page, '73-step');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await details.getByRole('button', { name: 'Start the workflow' }).click();
  await expect(page.getByRole('complementary', { name: 'This run' }).getByRole('heading', { name: 'Finished' })).toBeVisible({ timeout: 20_000 });

  // Signed out, it says so in its own name.
  rmSync(join(sandbox.claudeHome, 'copilot-login'));
  await nav.getByRole('button', { name: 'Accounts' }).click();
  await section.getByRole('button', { name: 'Check again' }).click();
  await expect(section).toContainText('Signed out. Shared with Copilot in your own terminal.');
  await app.close();
  const errors = readFileSync(join(sandbox.dataDir, 'logs', 'main.log'), 'utf8').split('\n').filter((l) => l.includes('Renderer error'));
  expect(errors).toEqual([]);
});
