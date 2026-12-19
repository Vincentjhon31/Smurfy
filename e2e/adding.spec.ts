// Adding photos, files and folders in the built app, the guide, and the menu in Trash.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const root = realpathSync.native(sandbox.root);
const shop = join(root, 'shop');
const api = join(root, 'shop-api');
test.beforeAll(() => {
  for (const d of [shop, api]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, 'plan.txt'), 'the plan');
});
test.afterAll(() => sandbox.dispose());

/** Windows' own window for choosing files can't be clicked by a test, so it answers at once. */
const willChoose = (app: ElectronApplication, filePaths: string[]) =>
  app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: paths.length === 0, filePaths: paths })) as never;
  }, filePaths);

test('photos, files, folders, the guide, and deleting the last one in Trash', async () => {
  const { app, page } = await sandbox.launch();
  const nav = page.getByRole('navigation', { name: 'Main' });
  const box = page.getByRole('textbox', { name: 'Message' });
  const files = page.getByRole('list', { name: 'Attached files' });

  // A conversation without a folder gets one.
  await nav.getByRole('button', { name: /^New conversation/ }).click();
  await willChoose(app, [shop]);
  await page.getByRole('button', { name: 'Choose a folder to work in' }).click();
  await expect(page.getByRole('heading', { name: 'What should we work on in shop?' })).toBeVisible();

  // Files from the + button.
  await willChoose(app, [resolve('resources/icon.png'), join(root, 'plan.txt')]);
  await page.getByRole('button', { name: 'Add photos, files or a folder' }).click();
  await shot(page, '90-plus');
  await page.getByRole('menuitem', { name: /Add photos or files/ }).click();
  await expect(files.getByRole('listitem')).toHaveCount(2);
  await expect(files.getByRole('img', { name: 'icon.png' })).toBeVisible();

  // A pasted screenshot, and one that is dropped. Pasted text stays text.
  const transfer = (kind: 'paste' | 'drop', name: string) =>
    box.evaluate(
      (el, [kind, name]) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from([1, 2, 3])], name!, { type: 'text/plain' }));
        el.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      },
      [kind, name],
    );
  await transfer('paste', 'pasted.txt');
  await expect(files.getByRole('listitem')).toHaveCount(3);
  await transfer('drop', 'dropped.txt');
  await expect(files.getByRole('listitem')).toHaveCount(4);
  await page.getByRole('button', { name: 'Remove dropped.txt' }).click();
  await page.getByRole('button', { name: 'Remove pasted.txt' }).click();
  await expect(files.getByRole('listitem')).toHaveCount(2);

  // What isn't sent yet is still there after looking elsewhere.
  await nav.getByRole('button', { name: 'Home' }).click();
  await nav.getByRole('button', { name: /New conversation$/ }).last().click();
  await expect(files.getByRole('listitem')).toHaveCount(2);
  await box.fill('What is this?');
  await shot(page, '91-attached');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.prose-msg').last()).toContainText('What is this?');
  await expect(files).toHaveCount(1); // in the conversation now, and no longer in the box
  await expect(files.getByRole('img', { name: 'icon.png' })).toBeVisible();
  await shot(page, '92-sent');

  // One more folder for this conversation.
  await willChoose(app, [api]);
  await page.getByRole('button', { name: 'Add photos, files or a folder' }).click();
  await page.getByRole('menuitem', { name: /Add a folder/ }).click();
  await expect(page.getByRole('button', { name: 'Take shop-api out of this conversation' })).toBeVisible();
  await shot(page, '93-folders');
  // And one for every conversation of the project, on its page.
  await page.getByTitle('The folders of this project').click();
  await page.getByRole('menuitem', { name: 'Go to the project' }).click();
  await expect(page.getByText('Main folder', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a folder', exact: true }).click();
  await expect(page.getByRole('button', { name: `Take ${api} out of this project` })).toBeVisible();
  await shot(page, '94-project');
  await page.getByRole('button', { name: `Take ${api} out of this project` }).click();
  await expect(page.getByRole('button', { name: api })).toHaveCount(0);

  await nav.getByRole('button', { name: 'How to use' }).click();
  await expect(page.getByRole('heading', { name: 'How to use Smurfy' })).toBeVisible();
  await shot(page, '95-guide');

  // With a single conversation in Trash, its whole menu can be seen and used.
  await nav.getByRole('button', { name: 'What is this?' }).click();
  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await nav.getByRole('button', { name: 'Trash' }).click();
  await page.getByRole('button', { name: 'Actions for What is this?' }).click();
  const last = page.getByRole('menuitem', { name: 'Delete permanently…' });
  await expect(last).toBeInViewport({ ratio: 1 });
  // What is really drawn at the middle of that button is the button itself, so nothing covers or cuts it.
  expect(await last.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
  await shot(page, '96-trash');
  await last.click();
  await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).click();
  await expect(page.getByRole('button', { name: 'Actions for What is this?' })).toHaveCount(0);
  await app.close();
});
