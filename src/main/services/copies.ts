// A conversation's own copy of a project: a git worktree on its own branch, in Smurfy's data folder.
// Several agents can then change the same project at once. Nothing reaches the project until the user brings it in.
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Conversation, CopyStatus } from '@shared/types';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import type { ConversationService } from './conversations';
import { applyDifference, changedBetween, git, gitOrThrow, takeSnapshot } from './git';
import { isInside } from './paths';
import type { ProjectService } from './projects';

export interface CopyDeps {
  activity: ActivityService;
  conversations: ConversationService;
  projects: ProjectService;
  copiesRoot: string;
}

export function createCopyService(_ctx: ServiceContext, { activity, conversations, projects, copiesRoot }: CopyDeps) {
  const rootOf = (id: string) => join(copiesRoot, id);
  /** Keeps a copy's starting point from being cleaned up by git. */
  const baseRef = (id: string) => `refs/smurfy/${id}`;

  /** The folder an agent with its own copy works in. The project may be a subfolder of its repository. */
  function folderOf(c: Conversation): string {
    const folder = join(rootOf(c.id), c.copyPrefix ?? '');
    if (!existsSync(folder)) throw new UserError("This conversation's own copy is missing. Discard it to work in the project folder again.");
    return realpathSync.native(folder);
  }

  async function repositoryOf(folder: string): Promise<{ top: string; prefix: string }> {
    const found = await git(folder, ['rev-parse', '--show-toplevel', '--show-prefix']);
    if (found.code === null) throw new UserError('Git is not installed, and separate copies need it.');
    if (found.code !== 0) throw new UserError("This project isn't a git repository, so it can't have separate copies. Run “git init” and commit first.");
    const [top = '', prefix = ''] = found.stdout.split('\n');
    if ((await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) throw new UserError('This repository has no commits yet. Make one first.');
    return { top: resolve(top.trim()), prefix: prefix.trim() };
  }

  /** Starts from what is in `source` right now, changes that aren't committed included. `source` defaults to the project folder. */
  async function create(id: string, source?: string): Promise<Conversation> {
    const c = conversations.get(id);
    if (c.copyBranch) throw new UserError('This conversation already has its own copy.');
    if (!c.projectId) throw new UserError('Only a conversation in a project can have its own copy.');
    const { top, prefix } = await repositoryOf(source ?? realpathSync.native(projects.get(c.projectId).rootPath));
    const root = rootOf(id);
    const branch = `smurfy/${slug(c.title)}-${id.slice(0, 6)}`;
    await mkdir(copiesRoot, { recursive: true });
    try {
      const base = await takeSnapshot(top);
      await gitOrThrow(top, ['update-ref', baseRef(id), base]);
      await gitOrThrow(top, ['worktree', 'add', '--quiet', '-b', branch, root, 'HEAD'], { timeoutMs: 600_000 });
      const applied = await applyDifference(root, await gitOrThrow(top, ['rev-parse', 'HEAD^{tree}']), base);
      if (!applied.ok) throw new Error(applied.message);
      conversations.patch(id, { copyBranch: branch, copyPrefix: prefix, copyBase: base }, false);
    } catch (error) {
      await removeFolder(root, id, branch);
      throw new UserError(`Couldn't make a separate copy: ${(error as Error).message}`);
    }
    activity.log('copy.created', `“${c.title}” now works in its own copy`, { projectId: c.projectId, conversationId: id });
    return conversations.get(id);
  }

  async function status(id: string): Promise<CopyStatus> {
    const c = conversations.get(id);
    if (!c.copyBranch || !c.copyBase) throw new UserError('This conversation has no copy of its own.');
    const changes = await changedBetween(rootOf(id), c.copyBase, await takeSnapshot(rootOf(id)));
    return {
      branch: c.copyBranch,
      folder: folderOf(c),
      added: changes.filter((x) => x.status === 'added').map((x) => x.file),
      modified: changes.filter((x) => x.status === 'modified').map((x) => x.file),
      deleted: changes.filter((x) => x.status === 'deleted').map((x) => x.file),
    };
  }

  /**
   * Puts the copy's new changes into `target` (a folder of the same repository) as ordinary, uncommitted changes.
   * If any of them doesn't fit, nothing is changed. Returns how many files were brought in.
   */
  async function bringIn(id: string, target: string): Promise<number> {
    const c = conversations.get(id);
    if (!c.copyBranch || !c.copyBase) throw new UserError('This conversation has no copy of its own.');
    const { top } = await repositoryOf(target);
    const now = await takeSnapshot(rootOf(id));
    const changes = await changedBetween(top, c.copyBase, now);
    if (changes.length === 0) throw new UserError('This copy has no new changes to bring in.');
    const applied = await applyDifference(top, c.copyBase, now);
    if (!applied.ok) {
      const where = applied.files.length > 0 ? applied.files.slice(0, 5).join(', ') : applied.message.split('\n')[0];
      throw new UserError(`Nothing was brought in, because these also changed in the project: ${where}. Ask this conversation to work with the newer version, or undo the other change first.`);
    }
    await gitOrThrow(top, ['update-ref', baseRef(id), now]);
    conversations.patch(id, { copyBase: now }, false);
    activity.log('copy.brought-in', `Brought ${changes.length} changed files from “${c.title}” into the project`, { projectId: c.projectId, conversationId: id });
    return changes.length;
  }

  /** Deletes the copy. The branch stays if the agent committed something on it, so no commit is ever lost. */
  async function discard(id: string): Promise<Conversation> {
    const c = conversations.get(id);
    if (!c.copyBranch) return c;
    await removeFolder(rootOf(id), id, c.copyBranch);
    activity.log('copy.discarded', `Discarded the separate copy of “${c.title}”`, { projectId: c.projectId, conversationId: id });
    return conversations.patch(id, { copyBranch: null, copyPrefix: null, copyBase: null }, false);
  }

  async function removeFolder(root: string, id: string, branch: string | null): Promise<void> {
    if (dirname(resolve(root)) !== resolve(copiesRoot) || !isInside(resolve(copiesRoot), resolve(root))) throw new Error('Not a copy folder');
    const common = existsSync(root) ? await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : null;
    const repository = common?.code === 0 ? common.stdout.trim() : null;
    const name = branch ?? (repository ? (await git(root, ['branch', '--show-current'])).stdout.trim() : '');
    // Git refuses when a program still has a file open; deleting with retries is the fallback.
    if (repository) await git(dirname(root), [`--git-dir=${repository}`, 'worktree', 'remove', '--force', '--force', root]);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (!repository) return;
    const dir = [`--git-dir=${repository}`];
    await git(copiesRoot, [...dir, 'worktree', 'prune']);
    await git(copiesRoot, [...dir, 'update-ref', '-d', baseRef(id)]);
    // -d refuses to delete a branch with commits that aren't merged anywhere. That refusal is wanted.
    if (name.startsWith('smurfy/')) await git(copiesRoot, [...dir, 'branch', '-d', name]);
  }

  /** Deletes copies whose conversation was permanently deleted. */
  async function cleanOrphans(): Promise<void> {
    for (const name of await readdir(copiesRoot).catch(() => [])) {
      if (!conversations.exists(name)) await removeFolder(rootOf(name), name, null).catch(() => undefined);
    }
  }

  return { folderOf, create, status, bringIn, discard, cleanOrphans };
}
export type CopyService = ReturnType<typeof createCopyService>;

function slug(title: string): string {
  const clean = basename(title)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return clean || 'conversation';
}
