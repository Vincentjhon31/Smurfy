import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/channels';
import { ipcInputs, type IpcEvents } from '@shared/ipc';
import { createHandlers } from '../src/main/services';
import { createTestApp } from './helpers';

describe('IPC contract', () => {
  it('lists the same channels in the preload allowlist and the contract', () => {
    expect([...INVOKE_CHANNELS].sort()).toEqual(Object.keys(ipcInputs).sort());
  });

  it('has a handler for every channel', () => {
    const app = createTestApp();
    const handlers = createHandlers(app.services, app.ctx, {
      appInfo: () => ({}) as never,
      openDataFolder: async () => undefined,
      openLicenses: async () => undefined,
      backup: async () => ({ at: 0 }),
      updates: {} as never,
      applySettings: () => undefined,
      browser: {} as never,
    });
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(ipcInputs).sort());
    app.close();
  });

  it('lists every pushed event', () => {
    const events: Record<keyof IpcEvents, true> = { 'activity.added': true, 'theme.changed': true, 'conversations.changed': true, 'run.text': true, 'run.message': true, 'accounts.changed': true, 'updates.changed': true, 'terminal.data': true, 'terminals.changed': true, 'browser.changed': true, 'browser.notice': true, 'approvals.changed': true, 'agents.changed': true, 'tasks.changed': true, 'programs.changed': true, 'conversation.open': true, 'workflow.open': true, 'workflows.changed': true, 'signin.changed': true };
    expect([...EVENT_CHANNELS].sort()).toEqual(Object.keys(events).sort());
  });

  it('rejects malformed input', () => {
    expect(ipcInputs['conversations.get'].safeParse({ id: 'not-a-uuid' }).success).toBe(false);
    expect(ipcInputs['conversations.rename'].safeParse({ id: crypto.randomUUID(), title: '   ' }).success).toBe(false);
    expect(ipcInputs['projects.list'].safeParse({ extra: 1 }).success).toBe(false);
    expect(ipcInputs['settings.update'].safeParse({ theme: 'neon' }).success).toBe(false);
    expect(ipcInputs['conversations.send'].safeParse({ id: crypto.randomUUID(), content: 'x'.repeat(100001) }).success).toBe(false);
  });
});

describe('Electron security settings', () => {
  const main = readFileSync('src/main/index.ts', 'utf8');
  const preload = readFileSync('src/preload/index.ts', 'utf8');

  it('keeps the renderer isolated and sandboxed', () => {
    expect(main).toMatch(/contextIsolation: true/);
    expect(main).toMatch(/sandbox: true/);
    expect(main).toMatch(/nodeIntegration: false/);
    expect(main).toMatch(/webSecurity: true/);
    expect(main).not.toMatch(/nodeIntegration: true/);
  });

  it('sets a strict content security policy and blocks new windows and webviews', () => {
    expect(main).toMatch(/"default-src 'self'"/);
    expect(main).toMatch(/"script-src 'self'"/);
    expect(main).not.toMatch(/unsafe-eval/);
    expect(main).toMatch(/setWindowOpenHandler/);
    expect(main).toMatch(/will-attach-webview/);
  });

  it('exposes only invoke, on and platform to the page', () => {
    expect(preload).toMatch(/exposeInMainWorld\('smurfy', api\)/);
    expect(preload).not.toMatch(/ipcRenderer\s*[,}]\s*\)/); // ipcRenderer itself is never exposed
    expect(preload).not.toMatch(/require\(/);
  });
});
