import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { IpcEventName, IpcEvents } from '@shared/ipc';
import { openDatabase } from '../src/main/db/client';
import { createProviderRegistry } from '../src/main/providers/registry';
import { createServices } from '../src/main/services';
import type { Platform, ServiceContext } from '../src/main/services/context';

export interface TestApp {
  ctx: ServiceContext;
  services: ReturnType<typeof createServices>;
  events: { event: IpcEventName; payload: unknown }[];
  opened: string[];
  notified: string[];
  /** What the user chooses when asked for a folder or files. */
  choice: { folder: string | null; files: string[]; save: string | null };
  dir: string;
  close(): void;
}

/** A fresh database in a temporary folder, with a fake platform that records what it was asked to open. */
export function createTestApp(file?: string, { copilot = false, codex = false } = {}): TestApp {
  const dir = mkdtempSync(join(tmpdir(), 'smurfy-test-'));
  const handle = openDatabase(file ?? join(dir, 'test.db'));
  const events: TestApp['events'] = [];
  const opened: string[] = [];
  const notified: string[] = [];
  const choice: TestApp['choice'] = { folder: null, files: [], save: null };
  const platform: Platform = {
    openPath: async (p) => {
      opened.push(p);
      return '';
    },
    openAsText: (p) => void opened.push(`text:${p}`),
    showInFolder: (p) => void opened.push(`folder:${p}`),
    copyText: (text) => void opened.push(`copy:${text}`),
    openExternal: async (url) => {
      opened.push(url);
    },
    pickFolder: async () => choice.folder,
    pickFiles: async () => choice.files,
    pickSavePath: async () => choice.save,
    printToPdf: async (html, file) => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(file, `PDF of: ${html}`);
    },
    hasProtocolHandler: (scheme) => scheme === 'vscode',
    notify: (title) => void notified.push(title),
  };
  const ctx: ServiceContext = {
    db: handle.db,
    sqlite: handle.sqlite,
    platform,
    emit: <E extends IpcEventName>(event: E, payload: IpcEvents[E]) => {
      events.push({ event, payload });
    },
  };
  return {
    ctx,
    services: createServices(ctx, { registry: createProviderRegistry({ claudeCommand: FAKE_CLAUDE, copilotCommand: copilot ? FAKE_COPILOT : null, codexCommand: codex ? FAKE_CODEX : null }), dataFolder: dir }),
    events,
    opened,
    notified,
    choice,
    dir,
    close() {
      handle.close();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      } catch {
        // A program that just ended can hold its folder a moment longer. What is left in the temp folder harms nobody.
      }
    },
  };
}

/** Runs tests/fixtures/fake-claude.mjs in place of the real `claude`. */
const FAKE_COPILOT = { file: process.execPath, prefixArgs: [resolve('tests/fixtures/fake-copilot.mjs')] };
const FAKE_CODEX = { file: process.execPath, prefixArgs: [resolve('tests/fixtures/fake-codex.mjs')] };
const FAKE_CLAUDE = { file: process.execPath, prefixArgs: [resolve('tests/fixtures/fake-claude.mjs')] };

export interface FakeRun {
  args: string[];
  prompt: string;
  cwd: string;
  configDir: string | null;
  leaked: string[];
}

/** Points the stand-in at a private home folder that is signed in, and returns a reader for what it was asked to run. */
export function setUpFakeClaude(dir: string): { home: string; runs(): FakeRun[] } {
  const home = join(dir, 'fake-home');
  const log = join(dir, 'fake-runs.jsonl');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'fake-login.json'), JSON.stringify({ email: 'me@example.com', subscriptionType: 'team', loginExpiresAt: '2027-01-11T13:44:29.991Z' }));
  process.env.SMURFY_FAKE_HOME = home;
  process.env.SMURFY_FAKE_LOG = log;
  return {
    home,
    runs: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as FakeRun) : []),
  };
}

export async function waitFor(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
