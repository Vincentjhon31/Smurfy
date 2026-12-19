import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { desc, eq, sql } from 'drizzle-orm';
import type { EditorChoice, FileEntry, GitStatus, Project } from '@shared/types';
import { projects } from '../db/schema';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import { git } from './git';
import { openFile } from './open-file';
import { isInside, requireFolder, resolveInside, samePath } from './paths';

const MAX_LISTED_FILES = 500;
const MAX_FOLDERS = 10;

type ProjectRow = typeof projects.$inferSelect;

export function createProjectService(ctx: ServiceContext, activity: ActivityService) {
  const { db } = ctx;

  // Written out by hand: in a single-table select Drizzle leaves column names unqualified,
  // which would make the inner "id" refer to the conversation instead of the project.
  const countSql = sql<number>`(select count(*) from conversations c
    where c.project_id = "projects"."id" and c.deleted_at is null)`;

  function toProject(row: ProjectRow & { conversationCount: number }): Project {
    return { ...row, folderExists: existsSync(row.rootPath) };
  }

  function list(): Project[] {
    return db
      .select({ ...getColumns(), conversationCount: countSql })
      .from(projects)
      .orderBy(desc(sql`coalesce(${projects.lastOpenedAt}, ${projects.updatedAt})`))
      .all()
      .map(toProject);
  }

  function get(id: string): Project {
    const row = db.select({ ...getColumns(), conversationCount: countSql }).from(projects).where(eq(projects.id, id)).get();
    if (!row) throw new UserError('That project no longer exists.');
    return toProject(row);
  }

  async function create(name: string, rootPath: string): Promise<Project> {
    const folder = await requireFolder(rootPath);
    const existing = db.select().from(projects).all().find((p) => samePath(p.rootPath, folder));
    if (existing) throw new UserError(`“${existing.name}” already uses this folder.`);
    const now = Date.now();
    const id = randomUUID();
    db.insert(projects).values({ id, name, rootPath: folder, createdAt: now, updatedAt: now, lastOpenedAt: now }).run();
    activity.log('project.created', `Linked project “${name}” to ${folder}`, { projectId: id });
    return get(id);
  }

  function update(id: string, patch: { name?: string; instructions?: string }): Project {
    const before = get(id);
    db.update(projects).set({ ...patch, updatedAt: Date.now() }).where(eq(projects.id, id)).run();
    if (patch.name && patch.name !== before.name) {
      activity.log('project.renamed', `Renamed project “${before.name}” to “${patch.name}”`, { projectId: id });
    }
    return get(id);
  }

  function remove(id: string): void {
    const p = get(id);
    // Conversations are kept and become unassigned (foreign key: on delete set null). The folder is never touched.
    db.delete(projects).where(eq(projects.id, id)).run();
    activity.log('project.removed', `Removed project “${p.name}” from Smurfy. Its folder and conversations were kept.`);
  }

  function touch(id: string): void {
    db.update(projects).set({ lastOpenedAt: Date.now() }).where(eq(projects.id, id)).run();
  }

  const findByFolder = (folder: string): Project | null => list().find((p) => samePath(p.rootPath, folder)) ?? null;

  /** Another folder that agents of this project may use, such as the backend that belongs to a website. */
  async function addFolder(id: string, path: string): Promise<Project> {
    const p = get(id);
    const folder = await requireFolder(path);
    if (isInside(p.rootPath, folder)) throw new UserError('That folder is already part of the project.');
    if (p.folders.some((f) => samePath(f, folder))) throw new UserError('That folder was already added.');
    if (p.folders.length >= MAX_FOLDERS) throw new UserError(`A project can have up to ${MAX_FOLDERS} more folders.`);
    db.update(projects).set({ folders: [...p.folders, folder], updatedAt: Date.now() }).where(eq(projects.id, id)).run();
    activity.log('project.folder', `Added ${folder} to “${p.name}”`, { projectId: id });
    return get(id);
  }

  /** The folder itself is never touched. */
  function removeFolder(id: string, path: string): Project {
    const p = get(id);
    db.update(projects).set({ folders: p.folders.filter((f) => !samePath(f, path)), updatedAt: Date.now() }).where(eq(projects.id, id)).run();
    activity.log('project.folder', `Took ${path} out of “${p.name}”. The folder itself was kept.`, { projectId: id });
    return get(id);
  }

  async function openFolder(id: string, path?: string): Promise<void> {
    const p = get(id);
    const folder = path === undefined ? p.rootPath : p.folders.find((f) => samePath(f, path));
    if (!folder) throw new UserError('That folder is not part of the project.');
    const error = await ctx.platform.openPath(folder);
    if (error) throw new UserError(`Couldn't open the folder: ${error}`);
  }

  async function openInEditor(id: string, editor: EditorChoice, relPath?: string): Promise<void> {
    const p = get(id);
    const target = relPath ? await resolveInside(p.rootPath, relPath) : p.rootPath;
    if (editor === 'system') {
      if (!relPath) return openFolder(id);
      return openFile(ctx.platform, target);
    }
    if (!ctx.platform.hasProtocolHandler(editor)) {
      const name = editor === 'vscode' ? 'VS Code' : 'Cursor';
      throw new UserError(`${name} isn't installed, or hasn't registered its links. Pick another editor in Settings.`);
    }
    await ctx.platform.openExternal(editorUrl(editor, target));
  }

  async function listFiles(id: string, relPath: string): Promise<FileEntry[]> {
    const p = get(id);
    const dir = await resolveInside(p.rootPath, relPath);
    // Relative paths are measured from the resolved root, so short names (C:\Users\JOHNSM~1) and junctions don't leak in.
    const root = await realpath(p.rootPath);
    const info = await stat(dir);
    if (!info.isDirectory()) throw new UserError('That is a file, not a folder.');
    const entries = await readdir(dir, { withFileTypes: true });
    const listed = entries
      .filter((e) => e.isDirectory() || e.isFile())
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, MAX_LISTED_FILES);
    return Promise.all(
      listed.map(async (e) => {
        const full = join(dir, e.name);
        const size = e.isFile() ? await stat(full).then((s) => s.size, () => null) : null;
        return {
          name: e.name,
          relPath: relative(root, full).split('\\').join('/'),
          kind: e.isDirectory() ? 'dir' : 'file',
          size,
        } satisfies FileEntry;
      }),
    );
  }

  function gitStatus(id: string): Promise<GitStatus> {
    const p = get(id);
    return readGitStatus(p.rootPath);
  }

  return { list, get, create, update, remove, touch, findByFolder, addFolder, removeFolder, openFolder, openInEditor, listFiles, gitStatus };
}
export type ProjectService = ReturnType<typeof createProjectService>;

function getColumns() {
  return {
    id: projects.id,
    name: projects.name,
    rootPath: projects.rootPath,
    instructions: projects.instructions,
    folders: projects.folders,
    createdAt: projects.createdAt,
    updatedAt: projects.updatedAt,
    lastOpenedAt: projects.lastOpenedAt,
  };
}

/** vscode://file/C:/path/to/file — the drive letter keeps its colon, every other segment is escaped. */
export function editorUrl(editor: 'vscode' | 'cursor', fullPath: string): string {
  const segments = fullPath.split(/[\\/]+/).filter(Boolean);
  const encoded = segments.map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s)));
  return `${editor}://file/${encoded.join('/')}`;
}

export function suggestedProjectName(folder: string): string {
  return basename(folder) || folder;
}

/** Parses `git status --porcelain=v2 --branch`. */
export function parseGitStatus(output: string): Omit<GitStatus, 'isRepo'> {
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  let changedFiles = 0;
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      branch = head === '(detached)' ? 'detached HEAD' : head;
    } else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line && !line.startsWith('#')) {
      changedFiles += 1;
    }
  }
  return { branch, ahead, behind, changedFiles };
}

async function readGitStatus(cwd: string): Promise<GitStatus> {
  const none = { isRepo: false, branch: null, changedFiles: 0, ahead: 0, behind: 0 };
  const r = await git(cwd, ['status', '--porcelain=v2', '--branch'], { timeoutMs: 8000 });
  if (r.code === 0) return { isRepo: true, ...parseGitStatus(r.stdout) };
  const text = r.stderr.trim();
  return /not a git repository/i.test(text) ? none : { ...none, error: text || 'Git did not answer.' };
}
