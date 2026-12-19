// Copies of the database: one a day, and one before every upgrade of its structure. Smurfy restores the newest good
// one if the database can't be read any more.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const KEEP = { daily: 5, 'before-upgrade': 2 } as const;
type Kind = keyof typeof KEEP;

export interface Backup {
  file: string;
  at: number;
}

export function listBackups(folder: string, kind?: Kind): Backup[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => f.endsWith('.db') && f.startsWith(kind ? `${kind}-` : ''))
    .map((f) => ({ file: join(folder, f), at: statSync(join(folder, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
}

function prune(folder: string, kind: Kind): void {
  for (const old of listBackups(folder, kind).slice(KEEP[kind])) rmSync(old.file, { force: true });
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');

/** Before the structure changes. Done at once, as nothing else may happen until it is safe. */
export function backupBeforeUpgrade(sqlite: Database.Database, folder: string): string {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `before-upgrade-${stamp()}.db`);
  rmSync(file, { force: true });
  sqlite.prepare('VACUUM INTO ?').run(file);
  prune(folder, 'before-upgrade');
  return file;
}

/** The daily copy, made in small steps while the app is in use. A damaged database never replaces a good copy. */
export async function backupNow(sqlite: Database.Database, folder: string): Promise<Backup> {
  if (!isSound(sqlite)) throw new Error('The database is damaged, so it was not copied.');
  mkdirSync(folder, { recursive: true });
  const unfinished = join(folder, 'unfinished.tmp');
  rmSync(unfinished, { force: true });
  await sqlite.backup(unfinished);
  const file = join(folder, `daily-${stamp()}.db`);
  renameSync(unfinished, file);
  prune(folder, 'daily');
  return { file, at: Date.now() };
}

export const isSound = (sqlite: Database.Database): boolean => sqlite.pragma('quick_check(1)', { simple: true }) === 'ok';

/** Puts the newest backup that can be read in place of the damaged database, which is kept beside it. */
export function restoreNewest(databaseFile: string, folder: string): Backup | null {
  for (const backup of listBackups(folder)) {
    let copy: Database.Database | null = null;
    try {
      copy = new Database(backup.file, { readonly: true });
      if (!isSound(copy)) continue;
    } catch {
      continue;
    } finally {
      copy?.close();
    }
    // What the damaged file had not written back yet belongs to it, not to the copy.
    for (const end of ['', '-wal', '-shm']) if (existsSync(databaseFile + end)) renameSync(databaseFile + end, `${databaseFile}.damaged-${stamp()}${end}`);
    // Copied through the database itself, so the backup stays as it is.
    const source = new Database(backup.file, { readonly: true });
    source.prepare('VACUUM INTO ?').run(databaseFile);
    source.close();
    return backup;
  }
  return null;
}
