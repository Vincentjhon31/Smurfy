// A new version: the window that offers it, Later, the status bar, Download now, and the restart into it.
// electron-updater is replaced by tests/fixtures/updater, so nothing is asked of GitHub and nothing is installed.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
test.afterAll(() => sandbox.dispose());

test('a new version is offered, downloaded and installed', async () => {
  const { app, page } = await sandbox.launch({ updater: true });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Check for updates' }).click();

  // The window opens by itself, with what is new.
  const offer = page.getByRole('dialog', { name: 'Smurfy 9.9.9 is available' });
  await expect(offer).toBeVisible();
  await expect(offer.getByText('a feature from the stand-in')).toBeVisible();
  await shot(page, 'update-available');

  // Later closes it, and the status bar still says so.
  await offer.getByRole('button', { name: 'Later' }).click();
  await expect(offer).toBeHidden();
  await page.getByRole('button', { name: 'Version 9.9.9 is available' }).click();
  await expect(offer).toBeVisible();

  // Download now shows the progress, then Smurfy closes to install, without another question.
  const closed = app.waitForEvent('close', { timeout: 30_000 });
  await offer.getByRole('button', { name: 'Download now' }).click();
  await expect(page.getByRole('dialog', { name: 'Downloading Smurfy 9.9.9' }).getByRole('progressbar')).toBeVisible();
  await shot(page, 'update-downloading').catch(() => undefined); // the window may already be gone
  await closed;
  expect(readFileSync(sandbox.installedMark, 'utf8')).toBe('installed true true');
});
