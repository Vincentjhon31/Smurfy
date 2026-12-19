import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledMigrations, openDatabase, runMigrations } from '../src/main/db/client';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'smurfy-db-'));
  dirs.push(dir);
  return join(dir, 'smurfy.db');
}

describe('database', () => {
  it('bundles the migrations in name order', () => {
    const names = bundledMigrations().map((m) => m.name);
    expect(names[0]).toBe('0000_initial');
    expect(names).toContain('0001_message_search');
    expect([...names].sort()).toEqual(names);
  });

  it('creates every table and turns on WAL and foreign keys', () => {
    const handle = openDatabase(tempFile());
    const tables = handle.sqlite
      .prepare("select name from sqlite_master where type in ('table') order by name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual(expect.arrayContaining(['projects', 'conversations', 'messages', 'activity_logs', 'app_settings', 'messages_fts', '_migrations']));
    expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(handle.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(handle.schemaVersion).toBe(bundledMigrations().at(-1)!.name);
    handle.close();
  });

  it('applies each migration only once, across restarts', () => {
    const file = tempFile();
    openDatabase(file).close();
    const second = openDatabase(file);
    const count = second.sqlite.prepare('select count(*) as n from _migrations').get() as { n: number };
    expect(count.n).toBe(bundledMigrations().length);
    second.close();
  });

  it('rolls back a failing migration completely', () => {
    const sqlite = new Database(':memory:');
    const bad = [{ name: '0000_bad', sql: 'CREATE TABLE a (id TEXT);\n--> statement-breakpoint\nTHIS IS NOT SQL;' }];
    expect(() => runMigrations(sqlite, bad)).toThrow();
    const tables = sqlite.prepare("select name from sqlite_master where name = 'a'").all();
    expect(tables).toHaveLength(0);
    const applied = sqlite.prepare('select count(*) as n from _migrations').get() as { n: number };
    expect(applied.n).toBe(0);
  });
});
