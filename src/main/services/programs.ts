// Where programs are. Smurfy always starts them by their full path: given only a name, Windows looks in the working
// folder first, so a project could bring its own git.exe and have it started just by being opened.
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  const folders = path.split(delimiter).map((f) => f.replace(/^"|"$/g, '')).filter((f) => f && isAbsolute(f));
  return folders.map((f) => join(f, name)).find((f) => existsSync(f)) ?? null;
}

/** A program that comes with Windows. */
export const windowsProgram = (...parts: string[]): string => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...parts);
export const powershell = (): string => windowsProgram('WindowsPowerShell', 'v1.0', 'powershell.exe');

let git: string | null = null;
/** null: git is not installed. Looked up again until it is found, so installing it needs no restart if PATH already had it. */
export function gitProgram(): string | null {
  if (git && existsSync(git)) return git;
  const usual = [process.env.ProgramFiles ?? 'C:\\Program Files', ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Programs')] : [])].map((f) => join(f, 'Git', 'cmd', 'git.exe'));
  git = process.platform === 'win32' ? (onPath('git.exe') ?? usual.find((f) => existsSync(f)) ?? null) : onPath('git');
  return git;
}
