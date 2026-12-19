// Accounts and live conversations in the built app, with the stand-in for Claude Code.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop-api');

test.beforeAll(() => {
  mkdirSync(join(projectDir, 'routes'), { recursive: true });
  writeFileSync(join(projectDir, 'routes', 'web.php'), '<?php');
});
test.afterAll(() => sandbox.dispose());

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const row = (page: Page, name: string) => page.getByRole('listitem', { name, exact: true });

async function say(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  await box.press('Enter');
}

test('two accounts, live replies, stop, and continuing after a limit', async () => {
  const { app, page } = await sandbox.launch();

  // The computer's own sign-in is found by itself.
  await nav(page).getByRole('button', { name: 'Accounts' }).click();
  await expect(row(page, 'This computer')).toContainText('me@example.com');
  await expect(row(page, 'This computer')).toContainText('Default');

  // Add a second account. Its sign-in is finished here the way the browser would.
  await page.getByRole('button', { name: 'Add account' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Personal');
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await expect(row(page, 'Personal')).toContainText('Finish signing in in your browser');
  await shot(page, '10-sign-in');
  const accounts = join(sandbox.dataDir, 'accounts', 'claude-code');
  const [folder] = readdirSync(accounts);
  writeFileSync(join(accounts, folder!, 'approve.json'), JSON.stringify({ email: 'second@example.com', subscriptionType: 'max' }));
  await expect(row(page, 'Personal')).toContainText('second@example.com');
  await expect(row(page, 'Personal').getByRole('button', { name: 'Cancel' })).toHaveCount(0);

  // A project and a conversation.
  await nav(page).getByRole('button', { name: 'Link a project folder' }).click();
  await page.getByLabel('Folder', { exact: true }).fill(projectDir);
  await page.getByLabel('Name', { exact: true }).fill('Shop API');
  await page.getByRole('button', { name: 'Link project' }).click();
  await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();

  // A reply that uses a tool.
  await say(page, '[tool] what does the router do?');
  await expect(page.getByText('You said:')).toBeVisible();
  await page.getByText('1 step').click();
  await expect(page.getByText('Read web.php')).toBeVisible();

  // The menus open upwards and stay inside the window.
  await page.getByRole('button', { name: 'Read only' }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitemradio', { name: /Edit files/ })).toBeVisible();
  const box = (await menu.boundingBox())!;
  const height = await page.evaluate(() => window.innerHeight);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  await shot(page, '11-conversation-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Default model' }).click();
  await page.getByRole('menuitemradio', { name: 'Sonnet' }).click();
  await expect(page.getByRole('button', { name: 'Sonnet' })).toBeVisible();

  // A long reply: leave, come back, and nothing is missing. Then stop it.
  await say(page, '[slow] write a lot');
  const reply = page.locator('[data-status="streaming"] .prose-msg');
  await expect(reply).toContainText('word word word');
  await expect(page.getByText('1 agent working')).toBeVisible();
  await nav(page).getByRole('button', { name: 'Home' }).click();
  await page.waitForTimeout(700);
  await nav(page).getByText('[tool] what does the router do?').click();
  await expect(reply).toContainText('word');
  await page.waitForTimeout(300);
  expect((await reply.innerText()).replace(/\s+/g, ' ').trim()).toMatch(/^(word ?)+$/); // no gap, no torn word
  await shot(page, '12-working');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(page.getByText('No agents working')).toBeVisible();

  // This account reaches its limit. The other one continues, with the conversation.
  await say(page, '[limit] refactor the checkout');
  const alert = page.getByRole('alert').filter({ hasText: 'plan limit' });
  await expect(alert).toContainText("You've hit your weekly limit");
  await shot(page, '13-limit');
  await alert.getByRole('button', { name: 'Continue when it resets' }).click();
  await expect(page.getByText(/^Continues .* on “This computer”/)).toBeVisible();
  await shot(page, '13b-waiting');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText(/^Continues .* on “This computer”/)).toHaveCount(0);
  await alert.getByRole('button', { name: 'Continue with another account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Personal/ }).click();
  await expect(page.getByText('Switched from “This computer” to “Personal”')).toBeVisible();
  await page.getByText('What is handed over').click();
  await expect(page.getByText('Unfinished request:')).toBeVisible();
  await shot(page, '13c-handover');
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Continue where you stopped.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.prose-msg').last()).toContainText('Continue where you stopped.');
  await expect(page.getByRole('button', { name: 'Account: Personal' })).toBeVisible();
  await shot(page, '14-continued');

  // Accounts shows the limit on the first account and usage on the second.
  await nav(page).getByRole('button', { name: 'Accounts' }).click();
  await expect(row(page, 'This computer')).toContainText('Limit reached');
  await expect(row(page, 'Personal')).toContainText('42%');
  await shot(page, '15-accounts');

  // Removing an account deletes its folder and keeps the conversation.
  await page.getByRole('button', { name: 'Actions for Personal' }).click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await page.getByRole('button', { name: 'Remove account' }).click();
  await expect(row(page, 'Personal')).toHaveCount(0);
  expect(existsSync(join(accounts, folder!))).toBe(false);
  await expect(nav(page).getByText('[tool] what does the router do?')).toBeVisible();
  await app.close();
});

test('switches by itself between included accounts, and lists changed files', async () => {
  const other = new Sandbox();
  try {
    const project = join(other.root, 'shop-api');
    mkdirSync(project);
    writeFileSync(join(project, 'existing.txt'), 'old');
    const { app, page } = await other.launch();
    await nav(page).getByRole('button', { name: 'Accounts' }).click();
    await page.getByRole('button', { name: 'Add account' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('Personal');
    await page.getByRole('button', { name: 'Add and sign in' }).click();
    await expect(row(page, 'Personal')).toContainText('Finish signing in');
    const accounts = join(other.dataDir, 'accounts', 'claude-code');
    writeFileSync(join(accounts, readdirSync(accounts)[0]!, 'approve.json'), JSON.stringify({ email: 'second@example.com', subscriptionType: 'max' }));
    await expect(row(page, 'Personal')).toContainText('second@example.com');

    await expect(page.getByText('Automatic switching is off.')).toBeVisible();
    await page.getByRole('checkbox', { name: /This computer/ }).check();
    await page.getByRole('checkbox', { name: /Personal/ }).check();
    await expect(page.getByText('Automatic switching is on between 2 accounts.')).toBeVisible();
    await shot(page, '20-auto-switch');

    await nav(page).getByRole('button', { name: 'Link a project folder' }).click();
    await page.getByLabel('Folder', { exact: true }).fill(project);
    await page.getByLabel('Name', { exact: true }).fill('Shop API');
    await page.getByRole('button', { name: 'Link project' }).click();
    await page.getByRole('main').getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Read only' }).click();
    await page.getByRole('menuitemradio', { name: /Edit files/ }).click();
    await say(page, '[editlimit] add the feature');

    await expect(page.getByText('Smurfy switched to “Personal” and continued.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Sent by Smurfy')).toBeVisible();
    await expect(page.locator('.prose-msg').last()).toContainText('Continue where you stopped.');
    await page.getByText('Changed 2 files').click();
    await expect(page.getByRole('button', { name: 'feature.txt', exact: true }).first()).toBeVisible();
    // The side panel noticed the new file by itself.
    await expect(page.getByRole('complementary', { name: 'Side panel' }).getByText('feature.txt')).toBeVisible();
    await shot(page, '21-switched');
    await app.close();
  } finally {
    await other.dispose();
  }
});

test('approve an action, undo a reply, work in a copy, and give a task to another agent', async () => {
  const other = new Sandbox();
  try {
    const project = join(other.root, 'shop-api');
    mkdirSync(project);
    writeFileSync(join(project, 'existing.txt'), 'old');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'ignore' });
    git('init', '-b', 'main');
    git('add', '-A');
    git('commit', '-m', 'start');
    const { app, page } = await other.launch();
    const main = page.getByRole('main');
    await nav(page).getByRole('button', { name: 'Link a project folder' }).click();
    await page.getByLabel('Folder', { exact: true }).fill(project);
    await page.getByLabel('Name', { exact: true }).fill('Shop API');
    await page.getByRole('button', { name: 'Link project' }).click();
    await main.getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Read only' }).click();
    await page.getByRole('menuitemradio', { name: /Edit files/ }).click();

    // A command waits for an answer, everywhere the user might look.
    await say(page, '[ask] run php artisan migrate');
    const card = page.getByRole('region', { name: 'Run this command?' });
    await expect(card).toContainText('php artisan migrate');
    await expect(page.getByText('1 question for you')).toBeVisible();
    await shot(page, '30-approval');
    expect(existsSync(join(project, 'built.txt'))).toBe(false);
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(page.getByText('Changed 1 file')).toBeVisible();
    expect(existsSync(join(project, 'built.txt'))).toBe(true);

    // Undo that reply.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Undid the changes to 1 file.')).toBeVisible();
    expect(existsSync(join(project, 'built.txt'))).toBe(false);
    await expect(page.getByRole('button', { name: 'Put back' })).toBeVisible();

    // Its own copy: the project stays as it is until the changes are brought in.
    await page.getByRole('button', { name: 'Conversation actions' }).click();
    await page.getByRole('menuitem', { name: /Work in its own copy/ }).click();
    await expect(page.getByText('Nothing new to bring in.')).toBeVisible();
    await say(page, '[edit] add the feature');
    await expect(page.getByText('2 changed files to bring in.')).toBeVisible();
    expect(readFileSync(join(project, 'existing.txt'), 'utf8')).toBe('old');
    await shot(page, '31-copy');
    await page.getByRole('button', { name: 'Bring in changes' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Bring in' }).click();
    await expect(page.getByText('Brought 2 changed files into the project folder.')).toBeVisible();
    expect(readFileSync(join(project, 'existing.txt'), 'utf8')).toBe('old changed');
    await page.getByRole('button', { name: 'Discard copy' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Discard copy' }).click();
    await expect(page.getByText('Works in its own copy.')).toHaveCount(0);

    // A task for another agent, approved from the Agents page. Its report comes back by itself.
    await say(page, '[assign] split this up');
    await nav(page).getByRole('button', { name: /^Agents/ }).click();
    const task = main.getByRole('region', { name: 'Start another agent for “Write docs”?' });
    await expect(task).toContainText('[edit] the docs');
    await shot(page, '32-agents');
    await task.getByRole('button', { name: 'Start it' }).click();
    await expect(main.getByRole('listitem', { name: 'Write docs' })).toContainText('Completed', { timeout: 20_000 });
    await shot(page, '33-agents-done');
    await nav(page).getByText('[ask] run php artisan migrate').click();
    await expect(page.getByText('Report on “Write docs” (done)').first()).toBeVisible();
    await expect(page.getByText('No agents working')).toBeVisible(); // closing while one works asks first
    await app.close();
  } finally {
    await other.dispose();
  }
});
