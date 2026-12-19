// Real terminals. The page chooses a shell from a fixed list and a project; it can never name a program or a folder.
// Only what the user types goes in. Terminals keep running while their panel is hidden, and end with the app.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawn, type IPty } from 'node-pty';
import type { ShellId, TerminalInfo, WorkTarget } from '@shared/types';
import { UserError, type ServiceContext } from './context';
import { onPath, powershell } from './programs';

const KEEP = 400_000; // characters of output kept for a panel that is opened again
const SEND_EVERY_MS = 12;
/** Output the page hasn't drawn yet. Above this the program is paused, so a flood can't freeze the window. */
const HIGH_WATER = 1_000_000;
const LOW_WATER = 200_000;
const MAX_TERMINALS = 24;

interface Shell {
  id: ShellId;
  name: string;
  file: string;
  args: string[];
}

interface Running {
  info: TerminalInfo;
  pty: IPty;
  buffer: string;
  /** Characters produced in total. The kept buffer is the end of them. */
  produced: number;
  unsent: string;
  undrawn: number;
  paused: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export function findShells(env: NodeJS.ProcessEnv = process.env): Shell[] {
  if (process.platform !== 'win32') return [{ id: 'default', name: 'Terminal', file: env.SHELL ?? '/bin/sh', args: ['-l'] }];
  const windows = env.SystemRoot ?? 'C:\\Windows';
  const programs = env.ProgramFiles ?? 'C:\\Program Files';
  const first = (...files: (string | null)[]) => files.find((f): f is string => f !== null && existsSync(f));
  const candidates: [ShellId, string, string | undefined, string[]][] = [
    ['pwsh', 'PowerShell 7', first(join(programs, 'PowerShell', '7', 'pwsh.exe'), onPath('pwsh.exe', env)), ['-NoLogo']],
    ['powershell', 'Windows PowerShell', first(join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')), ['-NoLogo']],
    ['cmd', 'Command Prompt', first(join(windows, 'System32', 'cmd.exe')), []],
    ['git-bash', 'Git Bash', first(join(programs, 'Git', 'bin', 'bash.exe')), ['--login', '-i']],
  ];
  return candidates.flatMap(([id, name, file, args]) => (file ? [{ id, name, file, args }] : []));
}

/** For programs the user runs. What this app needs for itself must not leak into them. */
export function userEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(ELECTRON_|SMURFY_|CHROME_)/i.test(k))) as Record<string, string>;
}

export function createTerminalService(ctx: ServiceContext, folderOf: (target: WorkTarget) => string) {
  const running = new Map<string, Running>();
  let shells: Shell[] | null = null;
  const available = () => (shells ??= findShells());

  const changed = () => ctx.emit('terminals.changed', {});
  function get(id: string): Running {
    const found = running.get(id);
    if (!found) throw new UserError('That terminal is closed.');
    return found;
  }

  function flush(t: Running): void {
    t.timer = null;
    if (!t.unsent) return;
    ctx.emit('terminal.data', { id: t.info.id, offset: t.produced - t.unsent.length, data: t.unsent });
    t.undrawn += t.unsent.length;
    t.unsent = '';
    if (t.undrawn > HIGH_WATER && !t.paused) {
      t.paused = true;
      t.pty.pause();
    }
  }

  function create(target: WorkTarget | null, shellId: ShellId | null, size: { cols: number; rows: number }): TerminalInfo {
    if (running.size >= MAX_TERMINALS) throw new UserError(`${MAX_TERMINALS} terminals are open. Close one first.`);
    const shell = available().find((s) => s.id === shellId) ?? available()[0];
    if (!shell) throw new UserError('No shell was found on this computer.');
    const cwd = target ? folderOf(target) : homedir();
    let pty: IPty;
    try {
      // useConptyDll: otherwise closing a terminal starts this app's own program file as a helper, which its fuses forbid.
      pty = spawn(shell.file, shell.args, { name: 'xterm-256color', cwd, env: { ...userEnvironment(), TERM_PROGRAM: 'Smurfy', COLORTERM: 'truecolor' }, ...size, useConptyDll: true });
    } catch (error) {
      throw new UserError(`${shell.name} could not start: ${(error as Error).message}`);
    }
    const id = randomUUID();
    const t: Running = {
      info: { id, shell: shell.id, name: shell.name, projectId: target?.projectId ?? null, copyOf: target?.copyOf ?? null, cwd, exitCode: null },
      pty,
      buffer: '',
      produced: 0,
      unsent: '',
      undrawn: 0,
      paused: false,
      timer: null,
    };
    running.set(id, t);
    pty.onData((data) => {
      t.produced += data.length;
      t.buffer = (t.buffer + data).slice(-KEEP);
      t.unsent += data;
      t.timer ??= setTimeout(() => flush(t), SEND_EVERY_MS);
    });
    pty.onExit(({ exitCode }) => {
      if (t.timer) clearTimeout(t.timer);
      flush(t);
      if (running.has(id)) {
        t.info = { ...t.info, exitCode };
        changed();
      }
    });
    changed();
    return t.info;
  }

  /** Whether something other than the shell itself is running in it. */
  function isBusy(id: string): Promise<boolean> {
    const t = get(id);
    if (t.info.exitCode !== null) return Promise.resolve(false);
    if (process.platform !== 'win32') return Promise.resolve(t.pty.process !== available()[0]?.file);
    const script = `@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Number(t.pty.pid)}' | Where-Object Name -ne 'conhost.exe').Count`;
    return new Promise((resolve) => {
      execFile(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 }, (error, stdout) => resolve(!error && Number(stdout.trim()) > 0));
    });
  }

  /**
   * Closes the console. Windows then ends every program attached to it, such as a dev server. Programs with a window
   * of their own, such as an editor started from here, stay open with the user's work in them.
   */
  function end(t: Running): void {
    running.delete(t.info.id);
    if (t.timer) clearTimeout(t.timer);
    try {
      t.pty.kill();
    } catch {
      // It had ended already.
    }
  }

  return {
    shells: () => available().map(({ id, name }) => ({ id, name })),
    list: (): TerminalInfo[] => [...running.values()].map((t) => t.info),
    create,
    isBusy,
    /** Everything kept so far. `end` is where live output continues. */
    attach(id: string): { data: string; end: number } {
      const t = get(id);
      if (t.timer) clearTimeout(t.timer);
      flush(t);
      return { data: t.buffer, end: t.produced };
    },
    write(id: string, data: string): void {
      const t = get(id);
      if (t.info.exitCode === null) t.pty.write(data);
    },
    /** The page has drawn this many characters. */
    drawn(id: string, count: number): void {
      const t = running.get(id);
      if (!t) return;
      t.undrawn = Math.max(0, t.undrawn - count);
      if (t.paused && t.undrawn < LOW_WATER) {
        t.paused = false;
        t.pty.resume();
      }
    },
    resize(id: string, cols: number, rows: number): void {
      const t = get(id);
      if (t.info.exitCode === null) t.pty.resize(cols, rows);
    },
    close(id: string): void {
      end(get(id));
      changed();
    },
    closeAll(): void {
      for (const t of [...running.values()]) end(t);
    },
  };
}
export type TerminalService = ReturnType<typeof createTerminalService>;
