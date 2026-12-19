// A workflow in the built app, made and run through the interface: edited, asked about, sent back, reviewed after a restart.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop');
test.beforeAll(() => {
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'existing.txt'), 'one\n');
  // Fails the first time, so the work goes back once.
  writeFileSync(join(projectDir, 'check.cjs'), `const fs = require('fs'); const again = fs.existsSync('checked'); fs.writeFileSync('checked', ''); console.log(again ? 'All 12 tests passed' : 'cart total is wrong'); process.exit(again ? 0 : 1);`);
});
test.afterAll(() => sandbox.dispose());

const step = (page: Page, title: string) => page.locator(`[data-step="${title}"]`);
const state = (page: Page, title: string, value: string) => expect(step(page, title)).toHaveAttribute('data-state', value, { timeout: 20_000 });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });
const run = (page: Page) => page.getByRole('complementary', { name: 'This run' });
const arrows = (page: Page) => page.locator('.react-flow__edge');

test('build a workflow, run it, approve a command, see work sent back, and review it after a restart', async () => {
  test.setTimeout(180_000);
  let { app, page } = await sandbox.launch();
  await page.evaluate((rootPath) => window.smurfy.invoke('projects.create', { name: 'Shop', rootPath }), projectDir);
  await page.reload();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('button', { name: 'Workflows' }).click();
  await shot(page, '60-none');
  await page.getByRole('button', { name: 'New workflow' }).click();
  await page.getByText('Build a feature', { exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Wishlist');
  await page.getByRole('button', { name: 'Create' }).click();
  for (const title of ['Requirements analysis', 'Backend', 'Frontend', 'Testing', 'Final review']) await expect(step(page, title)).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, '61-template');

  // A command after Testing: added below it and connected. Undo takes it away, redo brings it back.
  await step(page, 'Testing').click();
  await expect(details(page).getByLabel('Name')).toHaveValue('Testing');
  const before = await arrows(page).count();
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: /^Command/ }).click();
  await expect(arrows(page)).toHaveCount(before + 1);
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(step(page, 'Command')).toHaveCount(0);
  await page.getByRole('button', { name: /^Redo/ }).click();
  await step(page, 'Command').click();
  await details(page).getByLabel('Name').fill('Test run');
  await step(page, 'Test run').click();

  // Without a command it can't start, and says so. The message leads to the step.
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(details(page).getByRole('button', { name: 'Start the workflow' })).toBeDisabled();
  await details(page).getByRole('button', { name: '“Test run” needs a command.' }).click();
  await details(page).getByLabel('Command', { exact: true }).fill('node check.cjs');
  await details(page).getByRole('combobox', { name: 'Then' }).selectOption('back');
  await details(page).getByRole('combobox', { name: 'Send it back to' }).selectOption({ label: 'Backend' });
  await shot(page, '62-command');

  // Draw an arrow by hand. One that would make a circle is refused.
  const drag = async (from: string, to: string) => {
    const source = (await page.locator('.react-flow__node', { has: step(page, from) }).locator('.react-flow__handle-bottom').boundingBox())!;
    const target = (await page.locator('.react-flow__node', { has: step(page, to) }).locator('.react-flow__handle-top').boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  const now = await arrows(page).count();
  await drag('Test run', 'Backend');
  await expect(arrows(page)).toHaveCount(now);
  await drag('Requirements analysis', 'Frontend');
  await expect(arrows(page)).toHaveCount(now + 1);

  // Words the stand-in for Claude Code acts on.
  for (const [title, text] of [['Requirements analysis', '[finish] Plan it'], ['Backend', '[edit] [finish]'], ['Frontend', '[finish] Build the page'], ['Testing', '[finish] Write tests']] as const) {
    await step(page, title).click();
    await details(page).getByLabel('What this agent does').fill(text);
  }
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await details(page).getByLabel('What do you want?').fill('Customers can save products to a wishlist.');
  await expect(details(page).getByText(/Starts 4 agents in Shop/)).toBeVisible();
  await shot(page, '63-ready');
  await details(page).getByRole('button', { name: 'Start the workflow' }).click();

  // It asks before the command. Nothing ran yet.
  await state(page, 'Test run', 'asking');
  await state(page, 'Final review', 'pending');
  await expect(nav.getByRole('button', { name: /Workflows/ })).toContainText('1');
  const question = page.getByRole('region', { name: 'Run this command?' });
  await expect(question).toContainText('node check.cjs');
  await shot(page, '64-asking');
  await question.getByRole('button', { name: 'Start it' }).click();

  // It fails, so Backend and everything after it run again. Then it passes.
  await state(page, 'Backend', 'done');
  await state(page, 'Test run', 'asking');
  await run(page).getByRole('button', { name: /^.*Test run/ }).first().click();
  await expect(run(page)).toContainText('sent back once');
  await page.getByRole('region', { name: 'Run this command?' }).getByRole('button', { name: 'Start it' }).click();
  await state(page, 'Final review', 'review');
  await step(page, 'Test run').click();
  await expect(run(page)).toContainText('All 12 tests passed');

  // Its agents are ordinary conversations.
  await step(page, 'Backend').click();
  await shot(page, '65-report');
  await run(page).getByRole('button', { name: 'Open its conversation' }).click();
  const right = page.getByRole('main', { name: 'Right half' });
  await expect(right).toContainText('sent this work back: It ended with code 1.');
  await shot(page, '66-side');
  await page.getByRole('button', { name: 'Close the right half' }).click();

  // The question is still there after a restart.
  await app.close();
  ({ app, page } = await sandbox.launch());
  await state(page, 'Final review', 'review');
  const review = page.getByRole('region', { name: /Do they meet the requirement/ });
  await expect(review.getByRole('button', { name: 'Ask for changes' })).toBeDisabled();
  await shot(page, '67-review');
  await review.getByRole('button', { name: 'Approve' }).click();
  await expect(run(page).getByRole('heading', { name: 'Finished' })).toBeVisible();

  // Runs are kept, and the workflow can be edited again.
  await page.getByRole('button', { name: 'Edit the workflow' }).click();
  await expect(details(page).getByLabel('What do you want?')).toHaveValue('');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Workflows' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Wishlist' }).first()).toContainText('Finished');
  await page.getByRole('button', { name: 'Actions for Wishlist' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete workflow' }).click();
  await expect(page.getByRole('heading', { name: 'No workflows yet' })).toBeVisible();
  await app.close();
  const errors = readFileSync(join(sandbox.dataDir, 'logs', 'main.log'), 'utf8').split('\n').filter((l) => l.includes('Renderer error'));
  expect(errors).toEqual([]);
});
