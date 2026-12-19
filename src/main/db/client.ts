// Opens the SQLite database and applies migrations.
// Kept free of Electron imports so tests can use it in plain Node.
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

export type Db = ReturnType<typeof drizzle<typeof schema>>;

export interface DatabaseHandle {
  sqlite: Database.Database;
  db: Db;
  schemaVersion: string;
  close(): void;
}

// Migration files are bundled into the app at build time, so the packaged app needs no loose SQL files.
const migrationFiles = import.meta.glob('./migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface Migration {
  name: string;
  sql: string;
}

export function bundledMigrations(): Migration[] {
  return Object.entries(migrationFiles)
    .map(([path, sql]) => ({ name: path.split('/').pop()!.replace(/\.sql$/, ''), sql }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export class NewerDatabaseError extends Error {
  constructor(readonly migration: string) {
    super('Your data was last used by a newer version of Smurfy. Install that version again, or a later one.');
  }
}

/** Applies each migration once, in name order, each inside its own transaction. Returns the newest applied name. */
export function runMigrations(sqlite: Database.Database, migrations: Migration[], beforeUpgrade?: (sqlite: Database.Database) => void): string {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set(
    sqlite.prepare('SELECT name FROM _migrations').all().map((r) => (r as { name: string }).name),
  );
  // An older version doesn't know what a newer one changed, and could spoil it.
  const known = new Set(migrations.map((m) => m.name));
  const unknown = [...applied].find((name) => !known.has(name));
  if (unknown) throw new NewerDatabaseError(unknown);
  if (applied.size > 0 && migrations.some((m) => !applied.has(m.name))) beforeUpgrade?.(sqlite);
  const record = sqlite.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)');

  for (const m of migrations) {
    if (applied.has(m.name)) continue;
    const statements = m.sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    sqlite.transaction(() => {
      for (const statement of statements) sqlite.exec(statement);
      record.run(m.name, Date.now());
    })();
  }
  const last = sqlite.prepare('SELECT name FROM _migrations ORDER BY name DESC LIMIT 1').get() as
    | { name: string }
    | undefined;
  return last?.name ?? 'none';
}

/** Opens (or creates) the database at `file`. Use ':memory:' in tests. */
export function openDatabase(file: string, migrations: Migration[] = bundledMigrations(), beforeUpgrade?: (sqlite: Database.Database) => void): DatabaseHandle {
  const sqlite = new Database(file);
  try {
    return prepare(sqlite, migrations, beforeUpgrade);
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

function prepare(sqlite: Database.Database, migrations: Migration[], beforeUpgrade?: (sqlite: Database.Database) => void): DatabaseHandle {
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  const schemaVersion = runMigrations(sqlite, migrations, beforeUpgrade);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db, schemaVersion, close: () => sqlite.close() };
}
