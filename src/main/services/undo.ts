// Undoing the file changes of one reply. Works in any folder, with or without git in it: the snapshots are kept
// in a private store in Smurfy's data folder, and the project's own repository is never involved.
// Ignored files (.gitignore) and downloaded folders such as node_modules are not covered.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UndoInfo } from '@shared/types';
import { SKIPPED, snapshot as measure, type Snapshot } from './changes';
import { applyDifference, git, gitOrThrow, takeSnapshot } from './git';

export const UNDO_DAYS = 14;
const MAX_BYTES = 1024 * 1024 * 1024;

export function createUndoStore(storeRoot: string) {
  const storeFor = (root: string) => join(storeRoot, `${createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 24)}.git`);
  const prefixFor = (root: string) => [`--git-dir=${storeFor(root)}`, `--work-tree=${root}`, '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.fsync=none', '-c', 'core.looseCompression=1'];

  async function prepare(root: string): Promise<void> {
    const store = storeFor(root);
    if (existsSync(join(store, 'HEAD'))) return;
    await mkdir(store, { recursive: true });
    await gitOrThrow(storeRoot, ['init', '--quiet', '--bare', store]);
    await mkdir(join(store, 'info'), { recursive: true });
    await writeFile(join(store, 'info', 'exclude'), [...SKIPPED].map((name) => `${name}/`).join('\n'));
    await gitOrThrow(storeRoot, [`--git-dir=${store}`, 'config', 'gc.auto', '0']);
  }

  /** Work per folder happens one after the other: two git processes can't share an index. */
  const queue = new Map<string, Promise<unknown>>();
  function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
    const next = (queue.get(root) ?? Promise.resolve()).then(work, work);
    queue.set(root, next.catch(() => undefined));
    return next;
  }

  const warmed = new Set<string>();
  /** Reads a folder into the store ahead of time. The first time takes about 3 seconds per 1,000 files, later ones almost nothing. */
  async function warm(root: string): Promise<void> {
    if (warmed.has(root)) return;
    warmed.add(root);
    await snapshot(root, await measure(root));
  }

  /** Returns null when the folder is too large, or git isn't installed. Then the reply simply has no undo. */
  const snapshot = (root: string, size: Snapshot) => inTurn(root, () => take(root, size));
  async function take(root: string, size: Snapshot): Promise<string | null> {
    if (!size.complete || size.bytes > MAX_BYTES) return null;
    try {
      await prepare(root);
      await rm(join(storeFor(root), 'index.lock'), { force: true }); // left behind if the app was ended in the middle of this
      return await takeSnapshot(root, prefixFor(root));
    } catch {
      return null;
    }
  }

  /** Keeps both snapshots until they expire. */
  async function keep(root: string, messageId: string, before: string, after: string): Promise<UndoInfo | null> {
    if (before === after) return null;
    const ref = `refs/keep/${Date.now()}/${messageId}`;
    await gitOrThrow(root, [...prefixFor(root), 'update-ref', `${ref}/before`, before]);
    await gitOrThrow(root, [...prefixFor(root), 'update-ref', `${ref}/after`, after]);
    return { root, before, after, undone: false, until: Date.now() + UNDO_DAYS * 86_400_000 };
  }

  /** Puts the files back (or forth again). All or nothing. */
  function toggle(info: UndoInfo) {
    const [from, to] = info.undone ? [info.before, info.after] : [info.after, info.before];
    return inTurn(info.root, () => applyDifference(info.root, from, to, prefixFor(info.root)));
  }

  /** Forgets snapshots older than UNDO_DAYS. */
  async function clean(now = Date.now()): Promise<void> {
    for (const name of await readdir(storeRoot).catch(() => [])) {
      const store = join(storeRoot, name);
      const dir = [`--git-dir=${store}`];
      const refs = (await git(storeRoot, [...dir, 'for-each-ref', '--format=%(refname)', 'refs/keep'])).stdout.split('\n').filter(Boolean);
      const old = refs.filter((r) => now - Number(r.split('/')[2]) > UNDO_DAYS * 86_400_000);
      if (old.length === refs.length) await rm(store, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      else if (old.length > 0) {
        for (const ref of old) await git(storeRoot, [...dir, 'update-ref', '-d', ref]);
        await git(storeRoot, [...dir, 'gc', '--quiet', '--prune=now'], { timeoutMs: 600_000 });
      }
    }
  }

  return { snapshot, warm, keep, toggle, clean };
}
export type UndoStore = ReturnType<typeof createUndoStore>;
