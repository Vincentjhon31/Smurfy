// Path checks used wherever a path comes from the renderer.
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { UserError } from './context';

/** Compares paths the way the operating system does (Windows ignores case). */
export function samePath(a: string, b: string): boolean {
  const na = resolve(a);
  const nb = resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Resolves `relPath` inside `root` and refuses anything that leaves it,
 * including through symbolic links or junctions.
 */
export async function resolveInside(root: string, relPath: string): Promise<string> {
  if (relPath.includes('\0')) throw new UserError('That path is not valid.');
  const realRoot = await realpath(root);
  const target = resolve(realRoot, relPath);
  if (!isInside(realRoot, target)) throw new UserError('That path is outside the project folder.');
  const realTarget = await realpath(target).catch(() => {
    throw new UserError('That file or folder no longer exists.');
  });
  if (!isInside(realRoot, realTarget)) throw new UserError('That path is outside the project folder.');
  return realTarget;
}

/** Throws a UserError unless `path` is an absolute path to an existing folder. Returns it normalized. */
export async function requireFolder(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new UserError('Choose a full folder path, such as D:\\Projects\\website.');
  const full = resolve(path);
  const info = await stat(full).catch(() => null);
  if (!info) throw new UserError(`Folder not found: ${full}`);
  if (!info.isDirectory()) throw new UserError(`That is a file, not a folder: ${full}`);
  return full.endsWith(sep) && full.length > 3 ? full.slice(0, -1) : full;
}
