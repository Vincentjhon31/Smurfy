// Finds which files a run changed, by comparing the folder before and after. Works with or without git,
// and sees changes made by commands as well as by edit tools.
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { FileChanges, ToolUse } from '@shared/types';

/** Generated or downloaded folders: large, and never the work itself. */
export const SKIPPED = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'release', '.next', '.nuxt', 'target', '__pycache__', '.venv', 'venv', '.cache', 'coverage']);
export const MAX_FILES = 20_000;
const MAX_LISTED = 200;

export interface Snapshot {
  /** Relative path with forward slashes → modified time and size. */
  files: Map<string, string>;
  complete: boolean;
  bytes: number;
}

/** Visits every file outside the skipped folders. Returns false if it gave up at the limit. */
async function walk(root: string, limit: number, visit: (rel: string, info: { mtimeMs: number; size: number }) => void): Promise<boolean> {
  const folders = [''];
  let seen = 0;
  while (folders.length > 0) {
    const folder = folders.pop()!;
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
    const files: string[] = [];
    for (const entry of entries) {
      const rel = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) folders.push(rel);
      } else if (entry.isFile()) files.push(rel); // links are not followed
    }
    seen += files.length;
    if (seen > limit) return false;
    await Promise.all(
      files.map(async (rel) => {
        const info = await stat(join(root, rel)).catch(() => null);
        if (info) visit(rel, info);
      }),
    );
  }
  return true;
}

export async function snapshot(root: string, limit = MAX_FILES): Promise<Snapshot> {
  const files = new Map<string, string>();
  let bytes = 0;
  const complete = await walk(root, limit, (rel, info) => {
    files.set(rel, `${info.mtimeMs}:${info.size}`);
    bytes += info.size;
  });
  return { files, complete, bytes };
}

/** What differs. In a folder too large to compare, only what the edit tools reported is listed. */
export function compare(root: string, before: Snapshot, after: Snapshot, tools: ToolUse[]): FileChanges | null {
  if (!before.complete || !after.complete) return result([], reportedFiles(root, tools), [], true);
  const added: string[] = [];
  const modified: string[] = [];
  for (const [rel, mark] of after.files) {
    const old = before.files.get(rel);
    if (old === undefined) added.push(rel);
    else if (old !== mark) modified.push(rel);
  }
  const deleted = [...before.files.keys()].filter((rel) => !after.files.has(rel));
  return result(added, modified, deleted, false);
}

/** For a run whose "before" was lost in a crash: files touched since it started. New and changed files look the same. */
export async function changedSince(root: string, since: number): Promise<FileChanges | null> {
  const modified: string[] = [];
  const complete = await walk(root, MAX_FILES, (rel, info) => {
    if (info.mtimeMs >= since) modified.push(rel);
  });
  return result([], modified, [], !complete);
}

function reportedFiles(root: string, tools: ToolUse[]): string[] {
  const files = tools
    .filter((t) => t.path && t.state !== 'denied')
    .map((t) => (isAbsolute(t.path!) ? relative(root, t.path!) : t.path!).split('\\').join('/'))
    .filter((rel) => rel && !rel.startsWith('..') && !isAbsolute(rel));
  return [...new Set(files)];
}

function result(added: string[], modified: string[], deleted: string[], incomplete: boolean): FileChanges | null {
  const total = added.length + modified.length + deleted.length;
  if (total === 0) return null;
  const cut = (list: string[]) => list.sort().slice(0, MAX_LISTED);
  return { added: cut(added), modified: cut(modified), deleted: cut(deleted), total, incomplete };
}
