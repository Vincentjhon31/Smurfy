// Right-click menus, the sidebar collapsed to icons, and putting any folder on a canvas, in the built app.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const root = realpathSync.native(sandbox.root);
const shop = join(root, 'shop');
const api = join(root, 'shop-api');
test.beforeAll(() => {
  for (const d of [shop, api]) mkdirSync(d, { recursive: true });
  writeFileSync(join(shop, 'README.md'), '# Shop');
});
test.afterAll(() => sandbox.dispose());

/** Windows' own window for choosing a folder can't be clicked by a test, so it answers at once. */
const willChoose = (app: ElectronApplication, folder: string) =>
  app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [path] })) as never;
  }, folder);
const clipboard = (app: ElectronApplication) => app.evaluate(({ clipboard: c }) => c.readText());
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const menu = (page: Page) => page.getByRole('menu');

test('right-click menus, a sidebar of icons, and any folder on a canvas', async () => {
  let { app, page } = await sandbox.launch();

  // ---- A canvas: Add, Add a project…, with no project yet, goes straight to choosing a folder. -------------------
  await nav(page).getByRole('button', { name: 'New canvas' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Board');
  await page.getByRole('button', { name: 'Create' }).click();
  await willChoose(app, shop);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await shot(page, 'a1-add-menu');
  await page.getByRole('menuitem', { name: 'Add a project…' }).click();
  await expect(page.locator('.react-flow__node-project')).toHaveCount(1);
  await expect(page.getByText('Linked “shop” and added it')).toBeVisible();
  await expect(nav(page).getByRole('button', { name: /^shop/ })).toBeVisible();

  // Now there is a project to pick, and Browse beside it for any other folder.
  await page.locator('.react-flow__node-project').click();
  await page.keyboard.press('Delete');
  await willChoose(app, api);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add a project…' }).click();
  const chooser = page.getByRole('dialog', { name: 'Add a project' });
  await expect(chooser.getByRole('button', { name: /^shop/ })).toBeVisible();
  await shot(page, 'a2-chooser-browse');
  await chooser.getByRole('button', { name: 'Browse for a folder…' }).click();
  await expect(page.getByText('Linked “shop-api” and added it')).toBeVisible();
  await expect(page.locator('.react-flow__node-project')).toHaveCount(1);

  // ---- Right-click on the canvas: on empty space, and on a card. ----------------------------------------------------
  const pane = page.locator('.react-flow__pane');
  const area = (await pane.boundingBox())!;
  await page.mouse.click(area.x + 120, area.y + area.height - 120, { button: 'right' });
  await expect(menu(page).getByRole('menuitem', { name: 'Browse for a folder…' })).toBeVisible();
  await menu(page).getByRole('menuitem', { name: 'New note' }).click();
  await expect(page.locator('.react-flow__node-note')).toHaveCount(1);
  await page.keyboard.press('Escape');

  await page.locator('.react-flow__node-project').click({ button: 'right' });
  await shot(page, 'a3-card-menu');
  await expect(menu(page).getByRole('menuitem', { name: 'Open the project' })).toBeVisible();
  await menu(page).getByRole('menuitem', { name: 'Remove from the canvas' }).click();
  await expect(page.locator('.react-flow__node-project')).toHaveCount(0);

  // ---- Right-click a project on the left. ---------------------------------------------------------------------------
  await nav(page).getByRole('button', { name: 'shop', exact: true }).click({ button: 'right' });
  await shot(page, 'a4-project-menu');
  for (const item of ['New conversation here', 'Files', 'Terminal', 'Show in File Explorer', 'Copy path', 'Rename…', 'Remove from Smurfy…']) {
    await expect(menu(page).getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  }
  await menu(page).getByRole('menuitem', { name: 'Copy path', exact: true }).click();
  await expect.poll(() => clipboard(app)).toBe(shop);
  await expect(menu(page)).toHaveCount(0);

  // Escape and a click elsewhere close it.
  await nav(page).getByRole('button', { name: 'shop', exact: true }).click({ button: 'right' });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  // ---- Right-click a file. -------------------------------------------------------------------------------------------
  await nav(page).getByRole('button', { name: 'shop', exact: true }).click({ button: 'right' });
  await menu(page).getByRole('menuitem', { name: 'Files', exact: true }).click();
  await page.getByRole('button', { name: /README\.md/ }).click({ button: 'right' });
  await shot(page, 'a5-file-menu');
  await menu(page).getByRole('menuitem', { name: 'Copy relative path' }).click();
  await expect.poll(() => clipboard(app)).toBe('README.md');

  // ---- A conversation: right-click it in Recent. --------------------------------------------------------------------
  await nav(page).getByRole('button', { name: /^New conversation/ }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('hello');
  await page.keyboard.press('Enter');
  await expect(page.getByText('You said: hello')).toBeVisible();
  await nav(page).getByRole('button', { name: 'hello' }).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem', { name: 'Pin to top' })).toBeVisible();
  await menu(page).getByRole('menuitem', { name: 'Rename…' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Greeting');
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(nav(page).getByRole('button', { name: 'Greeting' })).toBeVisible();

  // A text box gets the usual Cut, Copy and Paste. It is Windows' own menu, which a test can't click: this reads what it holds.
  await app.evaluate(({ Menu }) => {
    const seen = globalThis as { shown?: string[] };
    Menu.buildFromTemplate = ((items: { role?: string; label?: string }[]) => {
      seen.shown = items.map((i) => i.role ?? i.label ?? '-');
      return { popup: () => undefined };
    }) as never;
  });
  await page.getByRole('textbox', { name: 'Message' }).click({ button: 'right' });
  await expect.poll(() => app.evaluate(() => (globalThis as { shown?: string[] }).shown ?? [])).toEqual(expect.arrayContaining(['cut', 'copy', 'paste', 'selectAll']));
  await expect(menu(page)).toHaveCount(0); // and not Smurfy's own menu

  // ---- The sidebar, collapsed to icons. ------------------------------------------------------------------------------
  const width = async () => (await nav(page).boundingBox())!.width;
  expect(await width()).toBeGreaterThan(200);
  await nav(page).getByRole('button', { name: 'Collapse the sidebar (Ctrl B)' }).click();
  await expect.poll(width).toBeLessThan(60);
  await expect(nav(page).getByText('Smurfy', { exact: true })).toHaveCount(0);
  await shot(page, 'a6-collapsed');
  await nav(page).getByRole('button', { name: 'Projects' }).click();
  await shot(page, 'a7-collapsed-projects');
  await menu(page).getByRole('menuitem', { name: 'shop-api' }).click();
  await expect(page.getByRole('heading', { name: 'shop-api' })).toBeVisible();
  await nav(page).getByRole('button', { name: 'Home' }).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem', { name: 'Open to the side' })).toBeVisible();
  await page.keyboard.press('Escape');

  // It stays collapsed after a restart, and Ctrl B opens it again.
  await app.close();
  ({ app, page } = await sandbox.launch());
  await expect(nav(page).getByRole('button', { name: 'Expand the sidebar (Ctrl B)' })).toBeVisible();
  expect(await width()).toBeLessThan(60);
  await page.keyboard.press('Control+b');
  await expect.poll(width).toBeGreaterThan(200);
  await expect(nav(page).getByText('Smurfy', { exact: true })).toBeVisible();
  await app.close();
});
