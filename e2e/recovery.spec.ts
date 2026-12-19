// When something breaks: the window's page crashes, or a page has a mistake. Agents and data must not notice.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Sandbox } from './launch';

const sandbox = new Sandbox();
test.afterAll(() => sandbox.dispose());

test('the window comes back after a crash, and an agent goes on working meanwhile', async () => {
  const { app, page } = await sandbox.launch();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /New conversation/ }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('[brief] Count');
  await page.getByRole('textbox', { name: 'Message' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
  // Playwright gives up on a page that crashed, so the new one is asked through the main process.
  const inPage = (script: string) => app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code) as Promise<unknown>, script);
  await expect.poll(() => inPage('document.querySelector("main")?.innerText ?? ""').catch(() => ''), { timeout: 20_000 }).toContain('Count');
  await expect.poll(() => inPage(`document.body.innerText.includes('No agents working')`), { timeout: 20_000 }).toBe(true);
  expect(await inPage('document.querySelector("main").innerText')).toContain('word word word');
  expect(await inPage('document.querySelector("main").innerText')).not.toContain('was being written');

  // The daily copy, made on request here.
  await inPage('window.smurfy.invoke("app.backup")');
  const info = (await inPage('window.smurfy.invoke("app.info")')) as { data: { lastBackupAt: number } };
  expect(Date.now() - info.data.lastBackupAt).toBeLessThan(20_000);
  await app.close();
  expect(readFileSync(join(sandbox.dataDir, 'logs', 'main.log'), 'utf8')).toContain('Renderer stopped: ');
});
