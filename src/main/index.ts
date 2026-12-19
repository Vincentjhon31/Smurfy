// Smurfy main process: window, security policy, database and IPC.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, Menu, Notification, nativeTheme, net, protocol, session, shell, type MenuItemConstructorOptions } from 'electron';
import type { IpcEventName, IpcEvents } from '@shared/ipc';
import type { EditorChoice, Settings } from '@shared/types';
import { createBrowser, type Browser, type SavedTabs } from './browser';
import { backupBeforeUpgrade, backupNow, listBackups, restoreNewest } from './db/backup';
import { NewerDatabaseError, openDatabase, type DatabaseHandle } from './db/client';
import { appIdentity } from './identity';
import { registerIpc } from './ipc/router';
import { createProviderRegistry } from './providers/registry';
import { createHandlers, createServices, type Services } from './services';
import type { Platform, ServiceContext } from './services/context';
import { createUpdates, type Updates } from './updates';

const APP_SCHEME = 'smurfy';
const APP_ORIGIN = `${APP_SCHEME}://app`;
const DEV_URL = process.env.ELECTRON_RENDERER_URL;

// Tests point Smurfy at a throwaway data folder. This must happen before the app is ready.
if (process.env.SMURFY_USER_DATA) app.setPath('userData', resolve(process.env.SMURFY_USER_DATA));

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Colors of the native window-control area, kept in step with the theme (see styles/tokens.css).
const CHROME = {
  light: { color: '#efeef4', symbolColor: '#45404f' },
  dark: { color: '#131218', symbolColor: '#c9c5d3' },
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

let mainWindow: BrowserWindow | null = null;
let database: DatabaseHandle | null = null;
let services: Services | null = null;
let browser: Browser | null = null;
let updates: Updates | null = null;
/** Set once the user agreed to restart for an update: no more questions, and quitting is up to the installer. */
let updating = false;

function logFile(): string {
  return join(app.getPath('userData'), 'logs', 'main.log');
}

function log(message: string): void {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    appendFileSync(logFile(), line);
  } catch {
    // The log folder may not exist yet during early startup.
  }
  if (!app.isPackaged) process.stdout.write(line);
}

const MAX_LOG_BYTES = 2 * 1024 * 1024;
/** Keeps the log and the one before it. */
function rotateLog(): void {
  try {
    if (statSync(logFile()).size > MAX_LOG_BYTES) renameSync(logFile(), join(app.getPath('userData'), 'logs', 'main.old.log'));
  } catch {
    // There is no log yet.
  }
}

const backupFolder = () => join(app.getPath('userData'), 'backups');

/** Opens the database. If it can't be read, offers the newest backup instead of leaving the user with nothing. */
function openOrRestore(file: string): DatabaseHandle | null {
  const open = () => openDatabase(file, undefined, (sqlite) => log(`Copied the database before upgrading it: ${backupBeforeUpgrade(sqlite, backupFolder())}`));
  try {
    return open();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Database failed to open: ${message}`);
    const damaged = /SQLITE_(CORRUPT|NOTADB)|malformed|not a database/i.test(`${(error as { code?: string }).code} ${message}`);
    const newest = listBackups(backupFolder())[0];
    if (error instanceof NewerDatabaseError || !damaged || !newest) {
      dialog.showErrorBox('Smurfy cannot open its database', `${message}\n\n${file}\n\nNothing was changed.`);
      return null;
    }
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Smurfy',
      message: 'Smurfy’s database is damaged',
      detail: `Smurfy can go back to its copy from ${new Date(newest.at).toLocaleString()}. Anything newer would be missing. The damaged file is kept.`,
      buttons: ['Use the copy', 'Close Smurfy'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (choice !== 0) return null;
    const restored = restoreNewest(file, backupFolder());
    if (!restored) {
      dialog.showErrorBox('Smurfy', `None of the copies can be read. They are in ${backupFolder()}.`);
      return null;
    }
    log(`Restored the database from ${restored.file}`);
    return open();
  }
}

const DAY_MS = 24 * 3600_000;
async function backupIfDue(): Promise<void> {
  if (!database || Date.now() - (listBackups(backupFolder(), 'daily')[0]?.at ?? 0) < DAY_MS) return;
  await backupNow(database.sqlite, backupFolder()).then(
    ({ file }) => log(`Daily copy of the database: ${file}`),
    (error: unknown) => {
      log(`The daily copy failed: ${String(error)}`);
      if (/damaged/.test(String(error))) platform.notify('Smurfy’s database is damaged', 'Close Smurfy and open it again to go back to the last good copy.', null);
    },
  );
}

function isTrustedUrl(url: string): boolean {
  if (url.startsWith(`${APP_ORIGIN}/`)) return true;
  if (DEV_URL && !app.isPackaged) {
    try {
      return new URL(url).origin === new URL(DEV_URL).origin;
    } catch {
      return false;
    }
  }
  return false;
}

function emit<E extends IpcEventName>(event: E, payload: IpcEvents[E]): void {
  mainWindow?.webContents.send(event, payload);
}

/** Serves the built renderer from smurfy://app/, refusing any path outside its folder. */
function registerAppProtocol(): void {
  const root = join(import.meta.dirname, '../renderer');
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response('Not found', { status: 404 });
    const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!response || !response.ok) return new Response('Not found', { status: 404 });
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: 200, headers });
  });
}

function applySecurityPolicies(): void {
  // No page may ask for camera, microphone, location, notifications and so on.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  app.on('web-contents-created', (_event, contents) => {
    if (browser?.owns(contents)) return; // web pages in the built-in browser follow the rules in browser.ts
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafely(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (e, url) => {
      if (!isTrustedUrl(url)) {
        e.preventDefault();
        openExternalSafely(url);
      }
    });
    contents.on('will-redirect', (e, url) => {
      if (!isTrustedUrl(url)) e.preventDefault();
    });
  });
}

/** Only web links leave the app, and only to the user's own browser. */
function openExternalSafely(url: string): void {
  try {
    const { protocol: scheme } = new URL(url);
    if (scheme === 'https:' || scheme === 'http:') void shell.openExternal(url);
  } catch {
    // Not a URL: ignore.
  }
}

function applyTheme(settings: Settings): void {
  nativeTheme.themeSource = settings.theme;
}

function updateWindowChrome(): void {
  if (!mainWindow || process.platform === 'darwin') return;
  const colors = nativeTheme.shouldUseDarkColors ? CHROME.dark : CHROME.light;
  mainWindow.setTitleBarOverlay({ ...colors, height: 40 });
  mainWindow.setBackgroundColor(colors.color);
}

function createWindow(): void {
  const dark = nativeTheme.shouldUseDarkColors;
  const colors = dark ? CHROME.dark : CHROME.light;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Smurfy',
    backgroundColor: colors.color,
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? true : { ...colors, height: 40 },
    icon: join(import.meta.dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('focus', () => mainWindow?.flashFrame(false));
  mainWindow.on('close', (event) => {
    if (mainWindow && !confirmClose(mainWindow)) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    browser?.destroy();
    mainWindow = null;
  });
  const contents = mainWindow.webContents;
  contents.on('did-finish-load', () => log(`Window loaded ${contents.getURL()}`));
  contents.on('did-fail-load', (_e, code, description, url) => log(`Window failed to load ${url}: ${code} ${description}`));
  let lastCrash = 0;
  contents.on('render-process-gone', (_e, { reason, exitCode }) => {
    log(`Renderer stopped: ${reason} (exit ${exitCode})`);
    if (reason === 'clean-exit' || !mainWindow) return;
    // Agents live in this process and go on working. The page alone starts again, unless it keeps failing.
    const again = Date.now() - lastCrash < 60_000;
    lastCrash = Date.now();
    if (!again) contents.reload();
    else {
      const choice = dialog.showMessageBoxSync(mainWindow, { type: 'error', title: 'Smurfy', message: 'Smurfy’s window stopped twice in a row', detail: `The reason is in ${logFile()}.`, buttons: ['Try again', 'Close Smurfy'], defaultId: 0, cancelId: 0, noLink: true });
      if (choice === 0) contents.reload();
      else mainWindow.close();
    }
  });
  // Text boxes and selected text get the usual menu. Everything else that has one, the page draws itself: then this isn't called.
  contents.on('context-menu', (_e, p) => {
    if (!mainWindow || (!p.isEditable && !p.selectionText.trim())) return;
    const spelling: MenuItemConstructorOptions[] = p.misspelledWord
      ? [
          ...p.dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
          { label: 'Add to dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
          { type: 'separator' },
        ]
      : [];
    const editing: MenuItemConstructorOptions[] = p.isEditable
      ? [
          { role: 'undo', enabled: p.editFlags.canUndo },
          { role: 'redo', enabled: p.editFlags.canRedo },
          { type: 'separator' },
          { role: 'cut', enabled: p.editFlags.canCut },
          { role: 'copy', enabled: p.editFlags.canCopy },
          { role: 'paste', enabled: p.editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', enabled: p.editFlags.canSelectAll },
        ]
      : [{ role: 'copy' }, { role: 'selectAll' }];
    Menu.buildFromTemplate([...spelling, ...editing]).popup({ window: mainWindow });
  });
  mainWindow.on('unresponsive', () => log('The window stopped answering'));
  contents.on('console-message', (event) => {
    if (event.level === 'error') log(`Renderer error: ${event.message} (${event.sourceId}:${event.lineNumber})`);
  });

  if (DEV_URL && !app.isPackaged) void mainWindow.loadURL(DEV_URL);
  else void mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
}

/** Small pieces of app state that aren't settings, such as open browser tabs. */
function readState<T>(handle: DatabaseHandle, key: string): T | null {
  const row = handle.sqlite.prepare('select value from app_settings where key = ?').get(`state.${key}`) as { value: string } | undefined;
  try {
    return row ? (JSON.parse(row.value) as T) : null;
  } catch {
    return null;
  }
}
function writeState(handle: DatabaseHandle, key: string, value: unknown): void {
  if (!handle.sqlite.open) return;
  handle.sqlite.prepare('insert into app_settings (key, value, updated_at) values (?, ?, ?) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at').run(`state.${key}`, JSON.stringify(value), Date.now());
}

function editorsAvailable(): EditorChoice[] {
  const found: EditorChoice[] = ['system'];
  if (app.getApplicationNameForProtocol('vscode://')) found.unshift('vscode');
  if (app.getApplicationNameForProtocol('cursor://')) found.push('cursor');
  return found;
}

const platform: Platform = {
  openPath: (path) => shell.openPath(path),
  openAsText: (path) => {
    execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe'), [path], () => undefined);
  },
  showInFolder: (path) => shell.showItemInFolder(path),
  copyText: (text) => clipboard.writeText(text),
  openExternal: (url) => shell.openExternal(url),
  async pickFolder() {
    const options = { title: 'Choose a folder', properties: ['openDirectory' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  },
  async pickFiles() {
    const options = { title: 'Add photos or files', properties: ['openFile' as const, 'multiSelections' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  },
  async pickSavePath(defaultName, kind) {
    const options = {
      title: kind === 'pdf' ? 'Save as PDF' : 'Save as Markdown',
      defaultPath: join(app.getPath('documents'), defaultName),
      filters: kind === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Markdown', extensions: ['md'] }],
    };
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  },
  async printToPdf(html, file) {
    // A window of its own that shows only this one file: no scripts, nothing from the internet, nothing of the app.
    const page = join(tmpdir(), `smurfy-export-${randomUUID()}.html`);
    const url = pathToFileURL(page).href;
    const printing = session.fromPartition('smurfy-export');
    printing.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== url && !details.url.startsWith('data:') }));
    const window = new BrowserWindow({ show: false, webPreferences: { session: printing, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try {
      await writeFile(page, html, 'utf8');
      await window.loadURL(url);
      await writeFile(file, await window.webContents.printToPDF({ pageSize: 'A4', printBackground: true }));
    } finally {
      window.destroy();
      await rm(page, { force: true });
    }
  },
  hasProtocolHandler: (scheme) => Boolean(app.getApplicationNameForProtocol(`${scheme}://`)),
  notify(title, body, about) {
    if (!mainWindow || mainWindow.isFocused()) return;
    mainWindow.flashFrame(true);
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    notification.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (about) emit(about.kind === 'workflow' ? 'workflow.open' : 'conversation.open', { id: about.id });
    });
    notification.show();
  },
};

async function start(): Promise<void> {
  mkdirSync(join(app.getPath('userData'), 'logs'), { recursive: true });
  rotateLog();
  log(`Smurfy ${app.getVersion()} starting (Electron ${process.versions.electron})`);

  const databaseFile = join(app.getPath('userData'), 'smurfy.db');
  database = openOrRestore(databaseFile);
  if (!database) return app.exit(1);

  const ctx: ServiceContext = { db: database.db, sqlite: database.sqlite, platform, emit };
  // Development and tests can point Smurfy at stand-ins for the AI programs. The packaged app ignores this.
  const standIn = (name: string) => {
    const [file, ...prefixArgs] = !app.isPackaged && process.env[name] ? (JSON.parse(process.env[name]) as string[]) : [];
    return file ? { file, prefixArgs } : undefined;
  };
  const without = (name: string) => !app.isPackaged && process.env[name] === 'none';
  const registry = createProviderRegistry({
    claudeCommand: standIn('SMURFY_CLAUDE_COMMAND'),
    copilotCommand: without('SMURFY_COPILOT_COMMAND') ? null : standIn('SMURFY_COPILOT_COMMAND'),
    codexCommand: without('SMURFY_CODEX_COMMAND') ? null : standIn('SMURFY_CODEX_COMMAND'),
  });
  services = createServices(ctx, { registry, dataFolder: app.getPath('userData') });
  const interrupted = services.runner.recoverInterrupted().count;
  if (interrupted > 0) log(`Marked ${interrupted} replies as interrupted by the last shutdown`);
  services.tasks.recover();
  services.workflowRuns.recover();
  const purged = services.conversations.purgeExpired();
  if (purged > 0) log(`Removed ${purged} conversations that were in Trash for more than 30 days`);

  const settings = services.settings.get();
  applyTheme(settings);
  nativeTheme.on('updated', () => {
    updateWindowChrome();
    emit('theme.changed', { dark: nativeTheme.shouldUseDarkColors });
  });

  browser = createBrowser({
    window: () => mainWindow,
    emit,
    log,
    load: () => readState<SavedTabs>(database!, 'browser'),
    save: (tabs) => writeState(database!, 'browser', tabs),
  });
  // Tests only: a folder with a stand-in for electron-updater (updater.mjs) and its app-update.yml.
  const updateStandIn = !app.isPackaged ? process.env.SMURFY_UPDATER : undefined;
  updates = createUpdates({
    load: async () =>
      updateStandIn ? ((await import(pathToFileURL(join(updateStandIn, 'updater.mjs')).href)) as { autoUpdater: never }).autoUpdater : ((await import('electron-updater')).default.autoUpdater as never),
    configFile: join(updateStandIn ?? process.resourcesPath, 'app-update.yml'),
    isPackaged: app.isPackaged || Boolean(updateStandIn),
    enabled: () => services?.settings.get().checkUpdates ?? false,
    changed: (state) => emit('updates.changed', state),
    log,
    async prepareToInstall() {
      if (!mainWindow || !confirmClose(mainWindow)) return false;
      updating = true;
      mainWindow.destroy();
      await endEverything();
      // If the installer doesn't start, the user must not be left without Smurfy.
      setTimeout(() => {
        log('The installer did not start');
        app.relaunch();
        app.exit(0);
      }, 15_000);
      return true;
    },
  });
  const handlers = createHandlers(services, ctx, {
    appInfo: () => ({
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      dataFolder: app.getPath('userData'),
      databaseFile,
      schemaVersion: database!.schemaVersion,
      editorsAvailable: editorsAvailable(),
      lastBackupAt: listBackups(backupFolder())[0]?.at ?? null,
    }),
    openDataFolder: async () => {
      await shell.openPath(app.getPath('userData'));
    },
    openLicenses: async () => {
      const file = app.isPackaged ? join(process.resourcesPath, 'THIRD_PARTY_NOTICES.txt') : resolve('resources/THIRD_PARTY_NOTICES.txt');
      platform.openAsText(file);
    },
    backup: async () => ({ at: (await backupNow(database!.sqlite, backupFolder())).at }),
    applySettings: (next) => applyTheme(next),
    browser,
    updates,
  });

  registerAppProtocol();
  applySecurityPolicies();
  registerIpc(handlers, isTrustedUrl, log);
  createWindow();
  // Find Claude Code and check every account in the background. The window doesn't wait for it.
  void services.accounts
    .refresh()
    .then(() => emit('accounts.changed', {}))
    .catch((error: unknown) => log(`Account check failed: ${String(error)}`))
    .then(() => services?.continuation.start()); // after the check, so a signed-out account is known
  updates.start();
  // Old snapshots, copies of deleted conversations, the daily backup. Not urgent, so not while the app starts.
  setInterval(() => void backupIfDue(), 3600_000).unref();
  setTimeout(() => {
    void backupIfDue();
    void services?.copies.cleanOrphans().catch(() => undefined);
    void services?.attachments.cleanOrphans(services.conversations.exists).catch(() => undefined);
    void services?.undo.clean().catch(() => undefined);
  }, 60_000).unref();
}

/** Asks before closing the window while agents work. Returns true if it may close. */
function confirmClose(window: BrowserWindow): boolean {
  const count = services?.runner.activeCount() ?? 0;
  const commands = services?.workflowRuns.commandCount() ?? 0;
  if (count + commands === 0) return true;
  const choice = dialog.showMessageBoxSync(window, {
    type: 'question',
    title: 'Smurfy',
    message: count === 0 ? 'A workflow is still running a command' : count === 1 ? 'A conversation is still working' : `${count} conversations are still working`,
    detail: 'Quitting stops this. What was written so far is kept, and a workflow can be resumed later.',
    buttons: ['Keep working', 'Stop and quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return choice === 1;
}

/** Ends every provider process and lets the last messages reach the database. */
async function endEverything(): Promise<void> {
  updates?.stop();
  services?.continuation.stop();
  services?.accounts.stopAll();
  services?.terminals.closeAll();
  services?.workflowRuns.killAll();
  services?.runner.killAll();
  services?.running.close();
  await Promise.race([services?.runner.idle(), new Promise((done) => setTimeout(done, 3000))]);
  services?.bridge.stop();
  database?.close();
  database = null;
}

async function shutDown(): Promise<void> {
  if (updating) return; // the installer takes over
  await endEverything();
  app.quit();
}

// Nothing that goes wrong may disappear without a trace.
process.on('unhandledRejection', (reason) => log(`Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`));
process.on('uncaughtException', (error) => {
  log(`Uncaught error: ${error.stack ?? error.message}`);
  if (app.isReady() && !updating) dialog.showErrorBox('Something went wrong in Smurfy', `${error.message}\n\nYour data is safe. If Smurfy behaves oddly, close it and open it again. Details are in ${logFile()}.`);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.setAppUserModelId(appIdentity(app.isPackaged));
  app.whenReady().then(start, (error: unknown) => log(`Startup failed: ${String(error)}`));
  app.on('window-all-closed', () => void shutDown());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && services) createWindow();
  });
}
