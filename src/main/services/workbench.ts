// Looking at a project's files and git changes. A target is a project folder, or a conversation's own copy of it.
// The page only ever names a project or conversation and a relative path; folders are worked out here.
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import type { FileContent, FileEntry, GitChange, GitChanges, TextHit, WorkTarget } from '@shared/types';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import type { ConversationService } from './conversations';
import type { CopyService } from './copies';
import { SKIPPED, snapshot } from './changes';
import { git } from './git';
import { openFile } from './open-file';
import { resolveInside } from './paths';
import { gitProgram } from './programs';
import { editorUrl, type ProjectService } from './projects';
import type { EditorChoice } from '@shared/types';

const MAX_LISTED = 1000;
const MAX_TEXT = 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_DIFF = 512 * 1024;
const FOUND_FILES = 60;
const MAX_HITS = 300;
/** Typing in Go to file asks again at every key. The files of a folder are read once for a little while. */
const FILES_KEPT_MS = 20_000;
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };

export interface WorkbenchDeps {
  activity: ActivityService;
  conversations: ConversationService;
  copies: CopyService;
  projects: ProjectService;
}

export function createWorkbench(ctx: ServiceContext, { activity, conversations, copies, projects }: WorkbenchDeps) {
  function folderOf({ projectId, copyOf }: WorkTarget): string {
    if (copyOf) {
      const c = conversations.get(copyOf);
      if (c.copyBranch) return copies.folderOf(c);
    }
    const project = projects.get(projectId);
    if (!project.folderExists) throw new UserError(`The project folder can't be found: ${project.rootPath}`);
    return realpathSync.native(project.rootPath);
  }

  // ---- Files --------------------------------------------------------------------------------------------------

  async function list(target: WorkTarget, relPath: string): Promise<FileEntry[]> {
    const root = folderOf(target);
    const dir = await resolveInside(root, relPath);
    const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => (e.isDirectory() || e.isFile()) && !(relPath === '' && e.name === '.git'));
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    return Promise.all(
      entries.slice(0, MAX_LISTED).map(async (e): Promise<FileEntry> => {
        const full = join(dir, e.name);
        const size = e.isFile() ? await stat(full).then((s) => s.size, () => null) : null;
        return { name: e.name, relPath: relative(root, full).split('\\').join('/'), kind: e.isDirectory() ? 'dir' : 'file', size };
      }),
    );
  }

  async function read(target: WorkTarget, relPath: string): Promise<FileContent> {
    const full = await resolveInside(folderOf(target), relPath);
    const info = await stat(full);
    if (!info.isFile()) throw new UserError('That is a folder, not a file.');
    const image = IMAGES[extname(full).toLowerCase()];
    const take = Math.min(info.size, image ? MAX_IMAGE : MAX_TEXT);
    if (image && info.size > MAX_IMAGE) return { kind: 'binary', size: info.size };
    const file = await open(full, 'r');
    try {
      const buffer = Buffer.alloc(take);
      const { bytesRead } = await file.read(buffer, 0, take, 0);
      const data = buffer.subarray(0, bytesRead);
      if (image) return { kind: 'image', size: info.size, dataUrl: `data:${image};base64,${data.toString('base64')}` };
      const utf16 = data.length >= 2 && data[0] === 0xff && data[1] === 0xfe;
      // A zero byte near the start means it isn't text, as git decides it too.
      if (!utf16 && data.subarray(0, 8000).includes(0)) return { kind: 'binary', size: info.size };
      const text = data.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
      return { kind: 'text', size: info.size, text, truncated: info.size > take };
    } finally {
      await file.close();
    }
  }

  const fileLists = new Map<string, { at: number; files: Promise<string[]> }>();
  function filesOf(root: string): Promise<string[]> {
    const kept = fileLists.get(root);
    if (kept && Date.now() - kept.at < FILES_KEPT_MS) return kept.files;
    const files = snapshot(root).then((s) => [...s.files.keys()]);
    fileLists.set(root, { at: Date.now(), files });
    return files;
  }

  /** Files whose path has the typed letters in order, best first, as Go to file in an editor. */
  async function findFiles(target: WorkTarget, query: string): Promise<string[]> {
    const files = await filesOf(folderOf(target));
    if (!query.trim()) return files.slice(0, FOUND_FILES);
    return files
      .flatMap((f) => {
        const score = fileScore(f, query);
        return score === null ? [] : [{ f, score }];
      })
      .sort((a, b) => b.score - a.score || a.f.localeCompare(b.f))
      .slice(0, FOUND_FILES)
      .map((x) => x.f);
  }

  /** Lines that contain the text, whatever its case. With git, as git grep finds them; otherwise by reading the files. */
  async function searchText(target: WorkTarget, query: string): Promise<{ hits: TextHit[]; truncated: boolean }> {
    const root = folderOf(target);
    const r = await git(root, ['grep', '-n', '-I', '-i', '-F', '--untracked', '--no-color', '--max-count=20', '-e', query, '--', '.'], literal);
    if (r.code === 0 || r.code === 1) {
      const hits = r.stdout.split('\n').flatMap((line): TextHit[] => {
        const m = /^(.+?):(\d+):(.*)$/.exec(line);
        // Downloaded folders are left out, as without git, also where a repository keeps them.
        return m && !m[1]!.split('/').some((part) => SKIPPED.has(part)) ? [{ relPath: m[1]!, line: Number(m[2]), text: clip(m[3]!) }] : [];
      });
      return { hits: hits.slice(0, MAX_HITS), truncated: hits.length > MAX_HITS };
    }
    // Not a git repository, or git is missing.
    const hits: TextHit[] = [];
    const wanted = query.toLowerCase();
    for (const relPath of await filesOf(root)) {
      const full = join(root, relPath);
      const info = await stat(full).catch(() => null);
      if (!info || info.size > MAX_TEXT) continue;
      const data = await readFile(full).catch(() => null);
      if (!data || data.subarray(0, 8000).includes(0)) continue;
      const lines = data.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i]!.toLowerCase().includes(wanted)) continue;
        hits.push({ relPath, line: i + 1, text: clip(lines[i]!) });
        if (hits.length > MAX_HITS) return { hits: hits.slice(0, MAX_HITS), truncated: true };
      }
    }
    return { hits, truncated: false };
  }

  /** The full path of a file or folder of the target. An empty path is the folder itself. */
  const fullPath = (target: WorkTarget, relPath: string): Promise<string> => resolveInside(folderOf(target), relPath);

  async function reveal(target: WorkTarget, relPath: string): Promise<void> {
    const full = await fullPath(target, relPath);
    if (relPath === '') {
      const error = await ctx.platform.openPath(full);
      if (error) throw new UserError(`Couldn't open the folder: ${error}`);
    } else ctx.platform.showInFolder(full);
  }

  async function openInEditor(target: WorkTarget, relPath: string, editor: EditorChoice): Promise<void> {
    const full = await resolveInside(folderOf(target), relPath);
    if (editor === 'system') {
      return openFile(ctx.platform, full);
    }
    if (!ctx.platform.hasProtocolHandler(editor)) throw new UserError(`${editor === 'vscode' ? 'VS Code' : 'Cursor'} isn't installed, or hasn't registered its links. Pick another editor in Settings.`);
    await ctx.platform.openExternal(editorUrl(editor, full));
  }

  // ---- Git ----------------------------------------------------------------------------------------------------

  const literal = { env: { GIT_LITERAL_PATHSPECS: '1' } }; // a file named *.txt means that file

  async function top(target: WorkTarget): Promise<string | null> {
    const r = await git(folderOf(target), ['rev-parse', '--show-toplevel']);
    if (r.code === null) throw new UserError('Git is not installed.');
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async function changes(target: WorkTarget): Promise<GitChanges> {
    const root = await top(target);
    if (!root) return { isRepo: false, branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
    const r = await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
    if (r.code !== 0) throw new UserError(`Git couldn't read the changes: ${r.stderr.trim().split('\n')[0]}`);
    return { isRepo: true, ...parseStatus(r.stdout) };
  }

  /** Only files git itself just listed as changed can be shown, staged or unstaged. */
  async function find(target: WorkTarget, path: string): Promise<{ root: string; change: GitChange }> {
    const root = await top(target);
    const change = root ? (await changes(target)).files.find((f) => f.path === path) : undefined;
    if (!root || !change) throw new UserError('That file has no changes any more.');
    return { root, change };
  }

  async function diff(target: WorkTarget, path: string, staged: boolean): Promise<{ text: string; truncated: boolean }> {
    const { root, change } = await find(target, path);
    const base = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
    const r =
      change.untracked && !staged
        ? await git(root, [...base, '--no-index', '--', '/dev/null', path])
        : await git(root, [...base, ...(staged ? ['--cached'] : []), '--', path, ...(change.from ? [change.from] : [])], literal);
    if (r.code !== 0 && !(change.untracked && r.code === 1)) throw new UserError(`Git couldn't compare the file: ${r.stderr.trim().split('\n')[0]}`);
    return { text: r.stdout.slice(0, MAX_DIFF), truncated: r.stdout.length > MAX_DIFF };
  }

  async function stage(target: WorkTarget, paths: string[] | null): Promise<GitChanges> {
    const root = await top(target);
    if (!root) throw new UserError("This project isn't a git repository.");
    if (paths) for (const path of paths) await find(target, path);
    const r = await git(root, paths ? ['add', '-A', '--', ...paths] : ['add', '-A'], literal);
    if (r.code !== 0) throw new UserError(`Git couldn't stage it: ${r.stderr.trim().split('\n')[0]}`);
    return changes(target);
  }

  async function unstage(target: WorkTarget, paths: string[] | null): Promise<GitChanges> {
    const root = await top(target);
    if (!root) throw new UserError("This project isn't a git repository.");
    const named: string[] = [];
    for (const path of paths ?? []) {
      const { change } = await find(target, path);
      named.push(path, ...(change.from ? [change.from] : []));
    }
    const first = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0;
    const where = paths ? ['--', ...named] : ['--', '.'];
    const r = await git(root, first ? ['rm', '--cached', '-r', '--quiet', ...where] : ['reset', '--quiet', 'HEAD', ...where], paths ? literal : {});
    if (r.code !== 0) throw new UserError(`Git couldn't unstage it: ${r.stderr.trim().split('\n')[0]}`);
    return changes(target);
  }

  /** Commits what is staged, the way the user's own git does: with their name, their hooks and their signing. */
  async function commit(target: WorkTarget, message: string): Promise<GitChanges> {
    const root = await top(target);
    if (!root) throw new UserError("This project isn't a git repository.");
    if (!(await changes(target)).files.some((f) => f.staged)) throw new UserError('Nothing is staged yet. Stage the files you want to commit first.');
    const r = await new Promise<{ code: number; output: string }>((resolve) => {
      const child = execFile(gitProgram()!, ['commit', '-F', '-'], { cwd: root, timeout: 10 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) =>
        resolve({ code: error ? 1 : 0, output: `${stderr}\n${stdout}`.trim() }),
      );
      child.stdin?.end(message);
    });
    if (r.code !== 0) throw new UserError(`Git didn't commit: ${r.output.slice(0, 1500)}`);
    activity.log('git.committed', `Committed “${message.split('\n')[0]}”`, { projectId: target.projectId, conversationId: target.copyOf });
    return changes(target);
  }

  return { folderOf, list, read, fullPath, reveal, findFiles, searchText, openInEditor, changes, diff, stage, unstage, commit };
}
export type Workbench = ReturnType<typeof createWorkbench>;

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatus(output: string): Omit<GitChanges, 'isRepo'> {
  const result: Omit<GitChanges, 'isRepo'> = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = output.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (line.startsWith('# branch.head ')) result.branch = line.slice(14) === '(detached)' ? 'detached HEAD' : line.slice(14);
    else if (line.startsWith('# branch.upstream ')) result.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      result.ahead = Number(m?.[1] ?? 0);
      result.behind = Number(m?.[2] ?? 0);
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const fields = line.split(' ');
      const renamed = line[0] === '2';
      const path = fields.slice(renamed ? 9 : line[0] === 'u' ? 10 : 8).join(' ');
      const [x, y] = [fields[1]![0]!, fields[1]![1]!];
      result.files.push({
        path,
        from: renamed ? (parts[++i] ?? null) : null,
        staged: line[0] !== 'u' && x !== '.' ? word(x) : null,
        unstaged: line[0] === 'u' ? 'conflict' : y !== '.' ? word(y) : null,
        untracked: false,
      });
    } else if (line.startsWith('? ')) result.files.push({ path: line.slice(2), from: null, staged: null, unstaged: 'new', untracked: true });
  }
  return result;
}

function word(code: string): GitChange['staged'] {
  return code === 'A' ? 'new' : code === 'D' ? 'deleted' : code === 'R' || code === 'C' ? 'renamed' : 'changed';
}

const clip = (line: string) => {
  const text = line.trim();
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
};

/**
 * How well a path matches what was typed, or null if its letters aren't all there in order. Letters in the file name,
 * at the start of a word, and next to each other count more; a short path wins over a long one.
 */
export function fileScore(path: string, query: string): number | null {
  const p = path.toLowerCase();
  const q = query.toLowerCase().replace(/[\s\\]+/g, (s) => (s.includes('\\') ? '/' : ''));
  const name = p.lastIndexOf('/') + 1;
  let score = 0;
  let at = -1;
  let run = 0;
  for (const ch of q) {
    const i = p.indexOf(ch, at + 1);
    if (i < 0) return null;
    run = i === at + 1 ? run + 1 : 0;
    const wordStart = i === 0 || '/._- '.includes(p[i - 1]!);
    score += 1 + run * 2 + (i >= name ? 2 : 0) + (wordStart ? 3 : 0);
    at = i;
  }
  if (p.slice(name).includes(q)) score += 25;
  return score - p.length * 0.05;
}
