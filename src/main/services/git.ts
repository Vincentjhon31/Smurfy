// Runs git, and the one idea that separate copies and undo share: a snapshot.
//
// A snapshot is a git "tree": the content of every file that isn't ignored, stored without a commit and without
// touching the repository's index. The difference between two snapshots can be applied to a folder all at once or not at all.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitProgram } from './programs';

export interface GitResult {
  code: number | null; // null: git could not be started
  stdout: string;
  stderr: string;
}

export interface GitOptions {
  env?: Record<string, string>;
  input?: Buffer;
  timeoutMs?: number;
}

/** Never throws. Runs no hooks and no file monitor: looking at a project must not set off programs its git settings name. */
export function git(cwd: string, args: string[], options: GitOptions = {}): Promise<GitResult & { raw: Buffer }> {
  const program = gitProgram();
  if (!program) return Promise.resolve({ code: null, stdout: '', stderr: 'Git is not installed.', raw: Buffer.alloc(0) });
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {};
    // An inherited GIT_DIR or GIT_INDEX_FILE would point git at some other repository.
    for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v;
    const child = execFile(
      program,
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true', '-c', 'core.quotePath=false', ...args],
      {
        cwd,
        env: { ...env, GIT_TERMINAL_PROMPT: '0', ...options.env },
        timeout: options.timeoutMs ?? 120_000,
        windowsHide: true,
        maxBuffer: 512 * 1024 * 1024,
        encoding: 'buffer',
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          stdout: stdout.toString('utf8'),
          stderr: error && typeof error.code !== 'number' ? error.message : stderr.toString('utf8'),
          raw: stdout,
        }),
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input);
  });
}

export async function gitOrThrow(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
  const r = await git(cwd, args, options);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `git ${args[0]} failed`);
  return r.stdout.trim();
}

/**
 * Stores the folder's current content as a tree and returns its id.
 * `prefix` selects a private store. Its own index is reused, so only files that changed are read again.
 * The user's repository gets a temporary index instead, so what they have staged is never touched.
 */
export async function takeSnapshot(root: string, prefix: string[] = []): Promise<string> {
  const index = join(tmpdir(), `smurfy-index-${randomUUID()}`);
  const env: Record<string, string> = prefix.length === 0 ? { GIT_INDEX_FILE: index } : {};
  try {
    // Start from the last commit, so files that are tracked although .gitignore names them are kept.
    if (prefix.length === 0) await git(root, ['read-tree', 'HEAD'], { env });
    const added = await git(root, [...prefix, 'add', '-A', '--ignore-errors', '.'], { env });
    // Files another program holds open are left out; anything else is a real failure.
    if (added.code !== 0 && !/unable to index file|Permission denied|failed to insert/i.test(added.stderr)) throw new Error(added.stderr.trim().split('\n')[0] || 'git add failed');
    return await gitOrThrow(root, [...prefix, 'write-tree'], { env });
  } finally {
    await rm(index, { force: true }).catch(() => undefined);
  }
}

export interface TreeChange {
  status: 'added' | 'modified' | 'deleted';
  file: string;
}

export async function changedBetween(root: string, from: string, to: string, prefix: string[] = []): Promise<TreeChange[]> {
  if (from === to) return [];
  const out = await gitOrThrow(root, [...prefix, 'diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to]);
  const parts = out.split('\0').filter(Boolean);
  const changes: TreeChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    changes.push({ status: parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'deleted' : 'modified', file: parts[i + 1]! });
  }
  return changes;
}

/**
 * Turns the difference between two snapshots into changes in a folder, in one step: if any file doesn't fit,
 * nothing is changed and the files in the way are returned.
 */
export async function applyDifference(target: string, from: string, to: string, prefix: string[] = []): Promise<{ ok: true } | { ok: false; files: string[]; message: string }> {
  if (from === to) return { ok: true };
  const diff = await git(target, [...prefix, 'diff-tree', '-p', '-r', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', from, to]);
  if (diff.code !== 0) return { ok: false, files: [], message: diff.stderr.trim() };
  const applied = await git(target, [...prefix, 'apply', '--whitespace=nowarn'], { input: diff.raw });
  if (applied.code === 0) return { ok: true };
  const files = [...applied.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+$|: (?:patch does not apply|already exists in working directory|No such file or directory|does not exist|.*does not match))/gm)].map((m) => m[1]!);
  return { ok: false, files: [...new Set(files)], message: applied.stderr.trim() };
}
