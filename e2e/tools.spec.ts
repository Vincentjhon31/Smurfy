// Files, git changes, the terminal and the browser in the built app, with a real shell and a real local web server.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop');
const git = (...args: string[]) => execFileSync('git', args, { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
let port = 0;

test.beforeAll(async () => {
  port = await new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = s.address() as { port: number };
      s.close(() => done(free));
    });
  });
  mkdirSync(join(projectDir, 'src'), { recursive: true });
  writeFileSync(join(projectDir, 'src', 'cart.ts'), "// The cart\nexport const total = (items: number[]) => items.length;\n");
  // The page reports what it can reach, so the test can check that it is nothing.
  writeFileSync(
    join(projectDir, 'serve.cjs'),
    `console.log('\\x1b[38;2;10;200;30mgreen line\\x1b[0m');
const page = '<!doctype html><title>Shop</title><h1>Welcome to the shop</h1><a id="file" href="file:///C:/Windows/win.ini">file</a><a id="new" target="_blank" href="/second">second</a>';
require('http').createServer((q, r) => {
  if (q.url === '/download') { r.setHeader('Content-Disposition', 'attachment; filename="bill.pdf"'); return r.end('x'); }
  if (q.url === '/hop') { r.statusCode = 302; r.setHeader('Location', 'smurfy://app/index.html'); return r.end(); }
  r.setHeader('Content-Type', 'text/html'); r.end(page.replace('Shop<', q.url === '/second' ? 'Second<' : 'Shop<'));
}).listen(${port}, '127.0.0.1', () => { require('fs').writeFileSync('pid.txt', String(process.pid)); console.log('Ready on http://localhost:${port}'); });`,
  );
  writeFileSync(join(projectDir, '.gitignore'), 'pid.txt\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Tester');
  git('config', 'user.email', 't@example.com');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
});
test.afterAll(() => sandbox.dispose());

const rendererErrors = () =>
  readFileSync(join(sandbox.dataDir, 'logs', 'main.log'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('Renderer error'));
async function ask<T>(page: Page, channel: string, input: unknown = {}): Promise<T> {
  const result = (await page.evaluate(([c, i]) => window.smurfy.invoke(c as string, i), [channel, input])) as { ok: boolean; data: T; error?: string };
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
/** Runs a script in the web page that is open at `path` of the local site. */
const inSite = <T>(app: ElectronApplication, path: string, script: string) =>
  app.evaluate(
    async ({ webContents }, [end, code]) => {
      const found = webContents.getAllWebContents().find((c) => c.getURL().endsWith(end!));
      return found ? ((await found.executeJavaScript(code!, true)) as unknown) : 'no such page';
    },
    [path, script] as const,
  ) as Promise<T>;
/** The web page on top of the window, if any: its address and place. */
const drawn = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows()[0]!.contentView.children.filter((v) => 'webContents' in v) as unknown as { webContents: { getURL(): string }; getBounds(): { x: number; y: number; width: number; height: number } }[];
    return views.map((v) => ({ url: v.webContents.getURL(), ...v.getBounds() }));
  });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('look at files, commit a change, run a dev server in the terminal and see it in the browser', async () => {
  test.setTimeout(180_000);
  let { app, page } = await sandbox.launch();
  await ask(page, 'projects.create', { name: 'Shop', rootPath: projectDir });
  await page.reload();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Shop', exact: true }).first().click();
  const dock = page.getByRole('complementary', { name: 'Side panel' });

  // Files, with colors that come from elements rather than HTML text.
  await dock.getByRole('button', { name: 'src' }).click();
  await dock.getByRole('button', { name: 'cart.ts' }).click();
  await expect(dock.locator('.code .hljs-keyword').first()).toHaveText('export');
  await shot(page, '50-file');
  await dock.getByRole('button', { name: 'Back to the files' }).click();
  await expect(dock.getByRole('button', { name: 'cart.ts' })).toBeVisible(); // its folder is still open

  // Change a file, look at the change, commit it.
  writeFileSync(join(projectDir, 'src', 'cart.ts'), "// The cart\nexport const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n");
  await dock.getByRole('tab', { name: 'Changes' }).click();
  await dock.getByRole('button', { name: /^C cart\.ts/ }).click();
  await expect(dock.locator('[data-diff="add"]')).toContainText('items.reduce');
  await expect(dock.locator('[data-diff="remove"]')).toContainText('items.length');
  await shot(page, '51-diff');
  await dock.getByRole('button', { name: 'Back to the changes' }).click();
  await dock.getByRole('button', { name: 'Stage src/cart.ts' }).click();
  await dock.getByRole('textbox', { name: 'Commit message' }).fill('Add up the cart');
  await dock.getByRole('button', { name: 'Commit 1 file' }).click();
  await expect(dock.getByText('No changes since the last commit.')).toBeVisible();
  expect(git('log', '-1', '--format=%s')).toBe('Add up the cart');

  // A dev server in a real terminal.
  await page.keyboard.press('Control+Shift+T');
  await dock.getByRole('button', { name: 'New terminal' }).click();
  const screen = dock.locator('.xterm-screen');
  await expect(screen).toBeVisible();
  await page.waitForTimeout(1500); // the shell is starting
  await page.keyboard.type(`node serve.cjs`);
  await page.keyboard.press('Enter');
  const link = dock.locator('.xterm-rows').getByText(`http://localhost:${port}`);
  await expect(link).toBeVisible({ timeout: 30_000 });
  const pid = Number(readFileSync(join(projectDir, 'pid.txt'), 'utf8'));
  await shot(page, '52-terminal');
  // The library's styles work although the content policy refuses style elements: rows have their own height.
  expect(await dock.locator('.xterm-rows > div').first().evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(10);

  expect(await dock.locator('.xterm-rows span', { hasText: 'green line' }).last().evaluate((el) => getComputedStyle(el).color)).toBe('rgb(10, 200, 30)');

  // Hidden and shown again, it still has its output.
  await dock.getByRole('tab', { name: 'Files' }).click();
  await dock.getByRole('tab', { name: 'Terminal' }).click();
  await expect(link).toBeVisible();

  // Ctrl click on the address: it opens in the browser panel.
  const row = (await dock.locator('.xterm-rows > div', { hasText: 'Ready on' }).last().boundingBox())!;
  const cell = await dock.locator('.xterm-rows').evaluate((el) => {
    const c = document.createElement('canvas').getContext('2d')!;
    const s = getComputedStyle(el);
    c.font = `${s.fontSize} ${s.fontFamily}`;
    return c.measureText('m').width;
  });
  await page.mouse.move(row.x + cell * 14, row.y + row.height / 2);
  await page.mouse.move(row.x + cell * 15, row.y + row.height / 2, { steps: 3 });
  await page.waitForTimeout(300);
  await page.keyboard.down('Control');
  await page.mouse.click(row.x + cell * 15, row.y + row.height / 2);
  await page.keyboard.up('Control');
  await expect(dock.getByRole('tab', { name: 'Shop' })).toBeVisible({ timeout: 15_000 });
  expect(await inSite(app, `:${port}/`, 'document.querySelector("h1").textContent')).toBe('Welcome to the shop');

  // It is drawn exactly on the reserved spot.
  const spot = (await dock.locator('[data-browser-spot]').boundingBox())!;
  await expect.poll(async () => (await drawn(app))[0]).toMatchObject({ x: Math.round(spot.x), y: Math.round(spot.y), width: Math.round(spot.width), height: Math.round(spot.height) });

  // The site reaches nothing of Smurfy or of the computer.
  expect(await inSite(app, `:${port}/`, '[typeof window.smurfy, typeof require, typeof process].join()')).toBe('undefined,undefined,undefined');
  await app.evaluate(({ webContents }) => {
    const seen: string[] = ((globalThis as unknown as { left: string[] }).left = []);
    for (const c of webContents.getAllWebContents()) for (const event of ['will-navigate', 'will-redirect'] as const) c.on(event as 'will-navigate', (e) => void seen.push(`${e.defaultPrevented ? 'refused' : 'allowed'} ${e.url}`));
  });
  await inSite(app, `:${port}/`, 'document.querySelector("#file").click()');
  await inSite(app, `:${port}/`, 'location.href = "smurfy://app/index.html"; 1');
  await inSite(app, `:${port}/`, 'location.href = "/hop"; 1');
  await page.waitForTimeout(800);
  expect((await ask<{ tabs: { url: string }[] }>(page, 'browser.state')).tabs.map((t) => t.url)).not.toContain('smurfy://app/index.html');
  expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getURL()).filter((u) => u.startsWith('file:') || u.startsWith('smurfy:')))).toEqual(['smurfy://app/index.html']);
  const tried = await app.evaluate(() => (globalThis as unknown as { left: string[] }).left.filter((u) => !u.includes(' http')));
  expect(tried).toEqual(['refused smurfy://app/index.html']); // by Smurfy; the file and the redirect are refused by Chromium before that
  for (const bad of ['file:///C:/Windows/win.ini', 'smurfy://app/index.html', 'javascript:alert(1)']) await expect(ask(page, 'browser.open', { address: bad })).rejects.toThrow(/not a web address/);
  await dock.getByRole('textbox', { name: 'Address' }).fill(String(port));
  await dock.getByRole('textbox', { name: 'Address' }).press('Enter');
  await expect.poll(() => inSite(app, `:${port}/`, 'document.title')).toBe('Shop');
  expect(await inSite(app, `:${port}/`, 'navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "allowed", (e) => e.name)')).not.toBe('allowed');
  expect(await inSite(app, `:${port}/`, 'Notification.requestPermission()')).toBe('denied');

  // Downloads are refused with an explanation, and new windows become tabs.
  await inSite(app, `:${port}/`, 'location.href = "/download"; 1');
  await expect(page.getByText(/“bill\.pdf” was not downloaded/)).toBeVisible();
  await inSite(app, `:${port}/`, 'document.querySelector("#new").click()');
  await expect(dock.getByRole('tab', { name: 'Second' })).toHaveAttribute('aria-selected', 'true');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // The site steps aside for Smurfy's own dialogs, and comes back.
  await expect.poll(async () => (await drawn(app)).length).toBe(1);
  await page.keyboard.press('Control+K');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(async () => (await drawn(app)).length).toBe(0);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await drawn(app)).length).toBe(1);

  // Browser beside the conversation or project, as half of the window.
  await dock.getByRole('button', { name: 'Open in the other half of the window' }).click();
  await dock.getByRole('tab', { name: 'Terminal' }).click();
  await expect.poll(async () => (await drawn(app)).length).toBe(1);
  await page.waitForTimeout(400);
  await shot(page, '53-side-by-side');
  if (process.env.SMURFY_SCREENSHOTS) {
    const png = await app.evaluate(async ({ webContents }) => (await webContents.getAllWebContents().find((c) => c.getURL().endsWith('/second'))!.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(process.env.SMURFY_SCREENSHOTS, '54-site.png'), Buffer.from(png, 'base64'));
  }

  // Closing a terminal with a program in it asks first, and then ends that program too.
  await dock.getByRole('button', { name: 'Close the Shop terminal' }).click();
  await expect(page.getByRole('dialog')).toContainText('is still running');
  await page.getByRole('button', { name: 'Close terminal' }).click();
  await expect(dock.getByRole('heading', { name: 'No terminal is open' })).toBeVisible();
  await expect.poll(() => alive(pid)).toBe(false);

  // The site is gone, and the panel says what to check.
  await page.getByRole('button', { name: 'Reload page' }).click();
  await expect(page.getByText(/is its server running\?/)).toBeVisible({ timeout: 15_000 });
  expect(await drawn(app)).toEqual([]);

  // Closing Smurfy ends what still runs, and the tabs are there next time.
  await dock.getByRole('button', { name: 'New terminal' }).click();
  await page.waitForTimeout(1500);
  await page.keyboard.type('node serve.cjs');
  await page.keyboard.press('Enter');
  await expect.poll(() => existsSync(join(projectDir, 'pid.txt')) && alive(Number(readFileSync(join(projectDir, 'pid.txt'), 'utf8'))), { timeout: 20_000 }).toBe(true);
  const second = Number(readFileSync(join(projectDir, 'pid.txt'), 'utf8'));
  const closing = Date.now();
  await app.close();
  expect(Date.now() - closing).toBeLessThan(10_000);
  await expect.poll(() => alive(second)).toBe(false);

  ({ app, page } = await sandbox.launch());
  const state = await ask<{ tabs: { url: string }[] }>(page, 'browser.state');
  expect(state.tabs.map((t) => new URL(t.url).pathname)).toEqual(['/', '/second']);
  expect(await ask(page, 'terminals.list')).toEqual([]);
  await app.close();
  expect(rendererErrors()).toEqual([]);
});
