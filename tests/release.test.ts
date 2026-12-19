// Updates, copies of the database, and what happens when the database can't be read.
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateState } from '@shared/types';
import { backupBeforeUpgrade, backupNow, listBackups, restoreNewest } from '../src/main/db/backup';
import { bundledMigrations, NewerDatabaseError, openDatabase } from '../src/main/db/client';
import { createUpdates, feedAddress, type UpdateLibrary } from '../src/main/updates';

let dir: string;
let file: string;
let folder: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smurfy-test-'));
  file = join(dir, 'smurfy.db');
  folder = join(dir, 'backups');
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const addProject = (sqlite: Database.Database, name: string) => sqlite.prepare("insert into projects (id, name, root_path) values (?, ?, ?)").run(name, name, name);
const projectsIn = (path: string) => {
  const db = new Database(path, { readonly: true });
  const names = db.prepare('select name from projects order by name').all().map((r) => (r as { name: string }).name);
  db.close();
  return names;
};

describe('copies of the database', () => {
  it('are made before an upgrade, with everything in them, and not otherwise', () => {
    const all = bundledMigrations();
    const before = (sqlite: Database.Database) => void backupBeforeUpgrade(sqlite, folder);
    let db = openDatabase(file, all.slice(0, -1), before);
    expect(listBackups(folder)).toEqual([]); // a new database has nothing to lose
    addProject(db.sqlite, 'Shop');
    db.close();
    db = openDatabase(file, all, before);
    expect(db.schemaVersion).toBe(all.at(-1)!.name);
    db.close();
    const [copy] = listBackups(folder);
    expect(projectsIn(copy!.file)).toEqual(['Shop']);
    openDatabase(file, all, before).close();
    expect(listBackups(folder)).toHaveLength(1);
  });

  it('leave the data alone if the upgrade fails', () => {
    const all = bundledMigrations();
    let db = openDatabase(file, all);
    addProject(db.sqlite, 'Shop');
    db.close();
    expect(() => openDatabase(file, [...all, { name: '9999_bad', sql: 'alter table projects drop column nothing' }])).toThrow();
    db = openDatabase(file, all);
    expect(db.schemaVersion).toBe(all.at(-1)!.name);
    db.close();
    expect(projectsIn(file)).toEqual(['Shop']);
  });

  it('are limited in number, and the two kinds do not push each other out', async () => {
    const db = openDatabase(file);
    mkdirSync(folder);
    for (let i = 1; i <= 8; i++) {
      for (const kind of ['daily', 'before-upgrade']) {
        writeFileSync(join(folder, `${kind}-old-${i}.db`), '');
        utimesSync(join(folder, `${kind}-old-${i}.db`), i, i);
      }
    }
    await backupNow(db.sqlite, folder);
    backupBeforeUpgrade(db.sqlite, folder);
    db.close();
    expect(listBackups(folder, 'daily')).toHaveLength(5);
    expect(listBackups(folder, 'before-upgrade')).toHaveLength(2);
    expect(readdirSync(folder).some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('replace a damaged database, newest readable one first, and keep the damaged file', async () => {
    const db = openDatabase(file);
    addProject(db.sqlite, 'Shop');
    const good = await backupNow(db.sqlite, folder);
    addProject(db.sqlite, 'Later');
    db.close();
    writeFileSync(join(folder, 'daily-9999.db'), 'this one is broken'); // newer, but useless
    writeFileSync(file, 'x'.repeat(5000));
    expect(() => openDatabase(file)).toThrow(/not a database/);
    expect(restoreNewest(file, folder)?.file).toBe(good.file);
    const again = openDatabase(file);
    again.close();
    expect(projectsIn(file)).toEqual(['Shop']);
    expect(readdirSync(dir).some((f) => f.includes('.damaged-'))).toBe(true);
    rmSync(folder, { recursive: true });
    expect(restoreNewest(file, folder)).toBeNull();
    expect(projectsIn(file)).toEqual(['Shop']);
  });

  it('an older Smurfy refuses the data of a newer one, and leaves it as it is', () => {
    const all = bundledMigrations();
    openDatabase(file, [...all, { name: '9998_future', sql: 'create table future (id text)' }]).close();
    expect(() => openDatabase(file, all)).toThrow(NewerDatabaseError);
    const db = new Database(file, { readonly: true });
    expect(db.prepare("select count(*) as n from sqlite_master where name = 'future'").get()).toEqual({ n: 1 });
    db.close();
  });
});

describe('updates', () => {
  function setUp(config: string | null, overrides: Partial<UpdateLibrary> = {}, ready = true) {
    const calls: string[] = [];
    const states: UpdateState['phase'][] = [];
    const listeners = new Map<string, (v: never) => void>();
    const library = {
      on: (event: string, l: (v: never) => void) => listeners.set(event, l),
      checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0', releaseNotes: 'New things' } }),
      downloadUpdate: async () => void listeners.get('download-progress')!({ percent: 41.7 } as never),
      quitAndInstall: (silent: boolean, run: boolean) => void calls.push(`install ${silent} ${run}`),
      ...overrides,
    } as unknown as UpdateLibrary;
    const configFile = join(dir, 'app-update.yml');
    if (config !== null) writeFileSync(configFile, config);
    const updates = createUpdates({ load: async () => library, configFile, isPackaged: true, enabled: () => true, changed: (s) => void states.push(s.phase), log: () => undefined, prepareToInstall: async () => (calls.push('prepare'), ready) });
    return { updates, library, calls, states };
  }
  const config = 'provider: generic\nurl: https://example.com/smurfy\n';

  it('come only from an encrypted address', () => {
    expect(feedAddress(config)).toBe('https://example.com/smurfy');
    expect(feedAddress("url: 'http://127.0.0.1:8080/'")).toBe('http://127.0.0.1:8080/');
    for (const bad of ['url: http://example.com', 'url: ftp://example.com', 'url: file:///C:/x', 'url: http://127.0.0.1.example.com/', 'provider: generic', '']) expect(feedAddress(bad), bad).toBeNull();
  });

  it('can come from the releases of a public GitHub repository', () => {
    // As electron-builder writes it into resources\app-update.yml.
    const github = 'owner: Vincentjhon31\nrepo: Smurfy\nprovider: github\nreleaseType: release\nupdaterCacheDirName: smurfy-updater\n';
    expect(feedAddress(github)).toBe('https://github.com/Vincentjhon31/Smurfy');
    expect(setUp(github).updates.state().phase).toBe('idle');
    for (const bad of ['provider: github\nrepo: Smurfy', 'provider: github\nowner: me', 'provider: github\nowner: me/../x\nrepo: Smurfy', 'provider: github\nowner: me\nrepo: Smurfy\nhost: github.example.com', 'provider: github\nowner: me\nrepo: Smurfy\nprivate: true'])
      expect(feedAddress(bad), bad).toBeNull();
  });

  it('say plainly when nothing has been published yet', async () => {
    const missing = Object.assign(new Error('Unable to find latest version on GitHub (https://github.com/me/Smurfy/releases/latest), please ensure a production release exists'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' });
    const { updates } = setUp('provider: github\nowner: me\nrepo: Smurfy\n', { checkForUpdates: async () => Promise.reject(missing) });
    await updates.check();
    expect(updates.state()).toMatchObject({ phase: 'error', message: 'No version of Smurfy has been published there yet.' });
  });

  it('are off in a build without an address, and nobody is asked', async () => {
    const { updates, calls } = setUp(null);
    expect(updates.state().phase).toBe('off');
    await expect(updates.check()).rejects.toThrow(/without an update address/);
    expect(setUp('url: http://example.com').updates.state().phase).toBe('off');
    expect(calls).toEqual([]);
  });

  it('go step by step, each on request', async () => {
    const { updates, library, calls, states } = setUp(config);
    await expect(updates.download()).rejects.toThrow(/no update/);
    await updates.check();
    expect(library).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false, allowDowngrade: false, disableWebInstaller: true, requestHeaders: { 'x-user-staging-id': 'none' } });
    expect(states).toEqual(['checking', 'available']);
    expect(updates.state()).toMatchObject({ phase: 'available', version: '2.0.0', notes: 'New things' });
    await expect(updates.install()).rejects.toThrow(/Download/);
    await updates.download();
    expect(states).toEqual(['checking', 'available', 'downloading', 'downloading', 'ready']);
    expect(calls).toEqual([]);
    await updates.install();
    expect(calls).toEqual(['prepare', 'install true true']);
  });

  it('wait while the user wants to go on working', async () => {
    const { updates, calls } = setUp(config, {}, false);
    await updates.check();
    await updates.download();
    await updates.install();
    expect(calls).toEqual(['prepare']);
    expect(updates.state().phase).toBe('ready');
  });

  it('explain failures, stay quiet about checks nobody asked for, and keep a damaged download out', async () => {
    const offline = setUp(config, { checkForUpdates: async () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED')) });
    await offline.updates.check(true);
    expect(offline.updates.state()).toMatchObject({ phase: 'idle', message: null });
    await offline.updates.check();
    expect(offline.updates.state()).toMatchObject({ phase: 'error', message: expect.stringContaining("can't be reached") });
    const damaged = setUp(config, { downloadUpdate: async () => Promise.reject(new Error('sha512 checksum mismatch, expected a, got b')) });
    await damaged.updates.check();
    await damaged.updates.download();
    expect(damaged.updates.state()).toMatchObject({ phase: 'available', message: expect.stringContaining('thrown away') });
  });
});
