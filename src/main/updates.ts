// Updates. The address is fixed when the installer is built (electron-builder.yml, publish); a build without one says so and never asks anybody.
// Nothing is downloaded or installed without the user: a window shows the version, then they choose Download now, which restarts into it.
import { existsSync, readFileSync } from 'node:fs';
import type { UpdateState } from '@shared/types';
import { UserError } from './services/context';

const FIRST_CHECK_MS = 20_000;
const CHECK_EVERY_MS = 6 * 3600_000;

/** The part of electron-updater that is used, so tests can stand in for it. */
export interface UpdateLibrary {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  disableWebInstaller: boolean;
  requestHeaders: Record<string, string> | null;
  logger: unknown;
  on(event: string, listener: (value: never) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent: boolean, runAfter: boolean): void;
}

export interface UpdateDeps {
  load(): Promise<UpdateLibrary>;
  /** app-update.yml, which the packager writes when the installer is built with an update address. */
  configFile: string;
  isPackaged: boolean;
  enabled(): boolean;
  changed(state: UpdateState): void;
  log(message: string): void;
  /** Asks about work in progress, then ends it. False: the user wants to go on working. */
  prepareToInstall(): Promise<boolean>;
}

/**
 * Where updates come from: the releases of a GitHub repository, or a folder on a web server.
 * Only an encrypted address may say what to install. This computer itself is allowed, for testing.
 */
export function feedAddress(config: string): string | null {
  const field = (name: string) => new RegExp(`^\\s*${name}:\\s*['"]?([^\\s'"]+)`, 'm').exec(config)?.[1];
  if (field('provider') === 'github') {
    const [owner, repo, host] = [field('owner'), field('repo'), field('host')];
    const name = /^[\w.-]+$/;
    // GitHub Enterprise and private repositories would need a password inside the app, so only public github.com.
    if (!owner || !repo || !name.test(owner) || !name.test(repo) || (host && host !== 'github.com') || field('private') === 'true') return null;
    return `https://github.com/${owner}/${repo}`;
  }
  const url = field('url');
  if (!url || !URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1') ? url : null;
}

export function createUpdates({ load, configFile, isPackaged, enabled, changed, log, prepareToInstall }: UpdateDeps) {
  const feed = isPackaged && existsSync(configFile) ? feedAddress(readFileSync(configFile, 'utf8')) : null;
  let state: UpdateState = { phase: feed ? 'idle' : 'off', version: null, notes: null, percent: 0, message: null, checkedAt: null };
  const timers: ReturnType<typeof setTimeout>[] = [];
  const set = (patch: Partial<UpdateState>) => {
    state = { ...state, ...patch };
    changed(state);
  };

  let loaded: Promise<UpdateLibrary> | null = null;
  /** Loaded when first needed, as it would slow down every start. */
  const getLibrary = () => (loaded ??= load().then(configure));
  function configure(library: UpdateLibrary): UpdateLibrary {
    library.autoDownload = false;
    library.autoInstallOnAppQuit = false;
    library.autoRunAppAfterInstall = true;
    library.allowDowngrade = false;
    library.allowPrerelease = false;
    library.disableWebInstaller = true;
    library.requestHeaders = { 'x-user-staging-id': 'none' }; // otherwise the server is told a number that is always the same for this computer
    library.logger = { info: (m: unknown) => log(`Update: ${String(m)}`), warn: (m: unknown) => log(`Update: ${String(m)}`), error: (m: unknown) => log(`Update failed: ${String(m)}`), debug: () => undefined };
    library.on('download-progress', ({ percent }: { percent: number }) => {
      if (Math.floor(percent) !== state.percent) set({ percent: Math.floor(percent) });
    });
    library.on('error', () => undefined); // told by the calls below
    return library;
  }

  function reason(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    const code = String((error as { code?: unknown } | null)?.code ?? '');
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ERR_INTERNET|ERR_NAME|ERR_CONNECTION|ERR_NETWORK/i.test(text)) return "The update server can't be reached. Check your connection and try again.";
    if (/ERR_UPDATER_LATEST_VERSION_NOT_FOUND|ERR_UPDATER_NO_PUBLISHED_VERSIONS/.test(code) || /Unable to find latest version|No published versions/i.test(text)) return 'No version of Smurfy has been published there yet.';
    if (/404|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND/i.test(`${text} ${code}`)) return 'The update server has no release information.';
    if (/sha512|checksum/i.test(text)) return 'The download was damaged or changed on the way, so it was thrown away.';
    if (/not signed by the application owner/i.test(text)) return "The download isn't signed by Smurfy's publisher, so it was thrown away.";
    return text.split('\n')[0]!.slice(0, 200);
  }

  /** `quiet`: a check nobody asked for. Its failure is only written to the log. */
  async function check(quiet = false): Promise<void> {
    if (!feed) throw new UserError('This copy of Smurfy was built without an update address.');
    if (['checking', 'downloading', 'ready'].includes(state.phase)) return;
    const before = state;
    set({ phase: 'checking', message: null });
    try {
      const result = (await (await getLibrary()).checkForUpdates()) as { isUpdateAvailable?: boolean; updateInfo: { version: string; releaseNotes?: unknown } } | null;
      const info = result?.updateInfo;
      if (result?.isUpdateAvailable && info) set({ phase: 'available', version: info.version, notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null, checkedAt: Date.now() });
      else set({ phase: 'idle', version: null, notes: null, checkedAt: Date.now() });
    } catch (error) {
      if (quiet) set({ ...before, message: null });
      else set({ phase: 'error', message: reason(error) });
    }
  }

  async function download(): Promise<void> {
    if (state.phase !== 'available') throw new UserError('There is no update to download.');
    set({ phase: 'downloading', percent: 0, message: null });
    try {
      await (await getLibrary()).downloadUpdate(); // checks the file against the release information, and its signature if Smurfy is signed
      set({ phase: 'ready', percent: 100 });
    } catch (error) {
      set({ phase: 'available', message: reason(error) });
    }
  }

  async function install(): Promise<void> {
    if (state.phase !== 'ready') throw new UserError('Download the update first.');
    const library = await getLibrary(); // while there is still a window to tell about a problem
    if (!(await prepareToInstall())) return;
    log(`Installing version ${state.version}`);
    library.quitAndInstall(true, true);
  }

  return {
    state: () => state,
    check,
    download,
    install,
    start(): void {
      if (!feed) return;
      const look = () => void (enabled() && check(true));
      timers.push(setTimeout(look, FIRST_CHECK_MS), setInterval(look, CHECK_EVERY_MS));
    },
    stop: () => timers.forEach(clearTimeout),
  };
}
export type Updates = ReturnType<typeof createUpdates>;
