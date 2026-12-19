// Folders for one conversation, programs left running, Go to file, search in files, shortcuts, saving a conversation,
// saved prompts, and choosing several conversations at once, in the built app.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const root = realpathSync.native(sandbox.root);
const shop = join(root, 'shop');
test.beforeAll(() => {
  mkdirSync(join(shop, 'src', 'admin'), { recursive: true });
  writeFileSync(join(shop, 'README.md'), '# Shop\n\nThe shop sells papayas.\n');
  writeFileSync(join(shop, 'src', 'admin', 'UserController.php'), '<?php\n// lists the users\n');
});
test.afterAll(() => sandbox.dispose());

const willChoose = (app: ElectronApplication, folder: string) =>
  app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [path] })) as never;
  }, folder);
const willSaveAs = (app: ElectronApplication, file: string) =>
  app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = (() => Promise.resolve({ canceled: false, filePath: path })) as never;
  }, file);
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

async function say(page: Page, text: string) {
  await box(page).fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByText(`You said: ${text}`)).toBeVisible();
}

test('the ideas: folders, programs, files, shortcuts, saving, prompts and choosing many', async () => {
  const { app, page } = await sandbox.launch();

  // ---- A project, and a conversation in it that adds a folder inside the project folder. ------------------------------
  await nav(page).getByRole('button', { name: 'Link a project folder' }).click();
  await willChoose(app, shop);
  await page.getByRole('button', { name: 'Browse…' }).click();
  await page.getByRole('button', { name: 'Link project' }).click();
  await page.getByRole('button', { name: 'New conversation' }).last().click();
  await willChoose(app, join(shop, 'src', 'admin'));
  await page.getByRole('button', { name: 'Add photos, files or a folder' }).click();
  await page.getByRole('menuitem', { name: /Add a folder/ }).click();
  await expect(page.getByText('Added “admin” to this conversation')).toBeVisible();
  await shot(page, 'b1-folder-chip');
  await page.getByRole('button', { name: 'Take admin out of this conversation' }).click();
  await expect(page.getByRole('button', { name: 'Take admin out of this conversation' })).toHaveCount(0);

  // ---- A program left running in the background, listed and stopped from the status bar. ------------------------------
  await say(page, '[background:60] start the server');
  const running = page.getByRole('button', { name: '1 program running' });
  await expect(running).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/left a program running in the background/)).toBeVisible();
  await running.click();
  const list = page.getByRole('dialog', { name: 'Programs left running' });
  await expect(list.getByText('Start the server', { exact: true })).toBeVisible();
  await shot(page, 'b2-programs');
  const pid = Number(readFileSync(join(sandbox.claudeHome, 'server.pid'), 'utf8'));
  await list.getByRole('button', { name: 'Stop' }).click();
  await expect(running).toHaveCount(0);
  await expect.poll(() => {
    try {
      process.kill(pid, 0);
      return 'running';
    } catch {
      return 'ended';
    }
  }).toBe('ended');

  // ---- Ctrl P: go to a file, and to a line of it. --------------------------------------------------------------------
  await page.keyboard.press('Control+p');
  const go = page.getByRole('dialog', { name: 'Go to file' });
  await go.getByRole('textbox').fill('usercon:2');
  await expect(go.getByRole('option').first()).toContainText('UserController.php');
  await shot(page, 'b3-go-to-file');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'src/admin/UserController.php' })).toBeVisible();

  // ---- Search in the files. ------------------------------------------------------------------------------------------
  await page.getByRole('button', { name: 'Back to the files' }).click();
  await page.getByRole('button', { name: 'Search in the files' }).click();
  await page.getByRole('textbox', { name: 'Search in the files' }).fill('papaya');
  await expect(page.getByText('1 line in 1 file')).toBeVisible();
  await shot(page, 'b4-search');
  await page.getByRole('button', { name: /The shop sells papayas/ }).click();
  await expect(page.getByRole('region', { name: 'README.md' })).toBeVisible();

  // ---- Ctrl /: the shortcuts. -----------------------------------------------------------------------------------------
  await page.keyboard.press('Control+/');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' }).getByText('Go to a file of the current project')).toBeVisible();
  await shot(page, 'b5-shortcuts');
  await page.keyboard.press('Escape');

  // ---- Save the conversation as Markdown and as PDF. ------------------------------------------------------------------
  const markdown = join(root, 'talk.md');
  await willSaveAs(app, markdown);
  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Save as Markdown…' }).click();
  await expect(page.getByText('Saved talk.md')).toBeVisible();
  const text = readFileSync(markdown, 'utf8');
  expect(text).toContain('**You** ·');
  expect(text).toContain('You said: **[background:60] start the server**');
  expect(text).toContain('left a program running');
  const pdf = join(root, 'talk.pdf');
  await willSaveAs(app, pdf);
  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Save as PDF…' }).click();
  await expect(page.getByText('Saved talk.pdf')).toBeVisible({ timeout: 20_000 });
  expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-');

  // ---- Saved prompts. -------------------------------------------------------------------------------------------------
  await box(page).fill('Check this page for security problems.');
  await page.getByRole('button', { name: 'Saved prompts' }).click();
  await page.getByRole('menuitem', { name: 'Save this message as a prompt…' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Security check');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await box(page).fill('');
  await page.getByRole('button', { name: 'Saved prompts' }).click();
  await shot(page, 'b6-prompts');
  await page.getByRole('menuitem', { name: 'Security check' }).click();
  await expect(box(page)).toHaveValue('Check this page for security problems.');
  await box(page).fill('');

  // ---- Choose several conversations, delete them together, and bring them back. ---------------------------------------
  for (const word of ['one', 'two']) {
    await nav(page).getByRole('button', { name: /^New conversation/ }).click();
    await say(page, word);
  }
  await nav(page).getByRole('button', { name: /^Conversations/ }).click();
  await page.getByRole('checkbox', { name: 'Select one' }).click();
  await page.getByRole('button', { name: /^two/ }).click({ modifiers: ['Control'] });
  const bar = page.getByRole('toolbar', { name: 'Selected conversations' });
  await expect(bar.getByText('2 conversations selected')).toBeVisible();
  await shot(page, 'b7-selected');
  await bar.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Deleted 2 conversations')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select one' })).toHaveCount(0);
  await nav(page).getByRole('button', { name: 'Trash' }).click();
  await page.getByRole('checkbox', { name: 'Select one' }).click();
  await page.getByRole('checkbox', { name: 'Select two' }).click();
  await bar.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Restored 2 conversations')).toBeVisible();
  expect(existsSync(markdown)).toBe(true);
  await app.close();
});
