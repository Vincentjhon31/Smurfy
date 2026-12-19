// What Copilot may do without asking. Every request comes here; Copilot's own "allow" switches are never used, because
// they also let it write outside the project.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { PermissionMode } from '@shared/types';
import { isInside } from '../../services/paths';
import { asObject, type Json } from './translate';

export type Decision = 'allow' | 'refuse' | { ask: { tool: string; input: Json } };

/** Settings that can make programs run later. Changing one is asked about even where editing is allowed. */
const GUARDED = /(^|[\\/])(\.git|\.github|\.vscode|\.claude|\.copilot|\.mcp\.json)([\\/]|$)/i;

/** `folders` belong to the project like cwd. `readable` may only be read. */
export function decide(request: Json, mode: PermissionMode, cwd: string, folders: string[] = [], readable: string[] = []): Decision {
  const inProject = (p: string) => [cwd, ...folders].some((root) => isInProject(p, root, cwd));
  const call = asObject(request.toolCall);
  const input = asObject(call.rawInput);
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const command = text(input.command);
  if (call.kind === 'execute' || command) {
    if (mode === 'read-only') return 'refuse';
    // Without the command itself, nobody could judge it.
    return command ? { ask: { tool: process.platform === 'win32' ? 'PowerShell' : 'Bash', input: { command } } } : 'refuse';
  }
  const path = text(input.fileName) || text(input.path);
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') {
    if (mode === 'read-only') return 'refuse';
    if (mode === 'edit-files' && call.kind === 'edit' && path && inProject(path) && !GUARDED.test(path)) return 'allow';
    return { ask: { tool: 'FileChange', input: { file_path: path || text(call.title), diff: text(input.diff) } } };
  }
  if (call.kind === 'read' && path) return inProject(path) || readable.some((root) => isInProject(path, root, cwd)) ? 'allow' : { ask: { tool: 'OutsideAccess', input: { path } } };
  if (text(input.url)) return { ask: { tool: 'WebFetch', input: { url: input.url } } };
  if (mode === 'read-only') return 'refuse';
  return { ask: { tool: text(call.title) || 'a tool', input } };
}

/** Where a path really leads, through links and "..", also for a file that doesn't exist yet. */
export function isInProject(path: string, root: string, cwd = root): boolean {
  let at = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  let rest = '';
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return false;
    rest = join(basename(at), rest);
    at = up;
  }
  return existsSync(root) && isInside(realpathSync.native(root), join(realpathSync.native(at), rest));
}
