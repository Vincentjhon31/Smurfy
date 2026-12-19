// Starts the built app with a throwaway data folder and the stand-in for Claude Code, so tests never use a real account.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

export class Sandbox {
  readonly root = mkdtempSync(join(tmpdir(), 'smurfy-e2e-'));
  readonly dataDir = join(this.root, 'data');
  readonly claudeHome = join(this.root, 'claude-home');
  private running: ElectronApplication | null = null;

  constructor() {
    mkdirSync(this.claudeHome, { recursive: true });
    writeFileSync(join(this.claudeHome, 'fake-login.json'), JSON.stringify({ email: 'me@example.com', subscriptionType: 'team' }));
  }

  /** Where the stand-in updater writes that it installed, when `updater` is on. */
  readonly installedMark = join(this.root, 'installed.txt');

  /** `copilot`: with the stand-in for GitHub Copilot as well. Otherwise it counts as not installed. `updater`: with the stand-in for electron-updater. */
  async launch({ copilot = false, codex = false, updater = false } = {}): Promise<{ app: ElectronApplication; page: Page }> {
    const app = await electron.launch({
      args: ['out/main/index.js'],
      colorScheme: null as never, // let the app's own theme setting drive prefers-color-scheme
      env: {
        ...process.env,
        SMURFY_USER_DATA: this.dataDir,
        SMURFY_CLAUDE_COMMAND: JSON.stringify([process.execPath, resolve('tests/fixtures/fake-claude.mjs')]),
        SMURFY_COPILOT_COMMAND: copilot ? JSON.stringify([process.execPath, resolve('tests/fixtures/fake-copilot.mjs')]) : 'none',
        SMURFY_CODEX_COMMAND: codex ? JSON.stringify([process.execPath, resolve('tests/fixtures/fake-codex.mjs')]) : 'none',
        SMURFY_FAKE_HOME: this.claudeHome,
        ...(updater ? { SMURFY_UPDATER: resolve('tests/fixtures/updater'), SMURFY_UPDATER_MARK: this.installedMark } : {}),
        ELECTRON_RENDERER_URL: '',
      } as Record<string, string>,
    });
    this.running = app;
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    return { app, page };
  }

  async dispose(): Promise<void> {
    await this.running?.close().catch(() => undefined);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

const shots = process.env.SMURFY_SCREENSHOTS; // optional folder for review screenshots

export async function shot(page: Page, name: string): Promise<void> {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}
