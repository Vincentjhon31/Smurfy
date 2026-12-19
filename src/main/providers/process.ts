// Starts and ends provider programs: never through a shell, and never on the main thread (see process-worker.ts).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { FromWorker, ToWorker } from './process-worker';

const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');

export interface LaunchOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** Written to the program's input, which is then closed. null leaves the input open. */
  input: string | null;
  onStdout?: (data: string) => void;
  onStderr?: (data: string) => void;
  /** Windows only: pass the arguments exactly as given. For cmd.exe. */
  verbatim?: boolean;
}

export interface Launched {
  /** Resolves when the program has ended. `error` is set if it could not be started. */
  closed: Promise<{ code: number | null; error: string | null }>;
  /** Its process number, once it has started. */
  pid(): number | null;
  /** Sends more to the program, if its input was left open. */
  write(data: string): void;
  /** Closes its input, which tells many programs to finish. */
  endInput(): void;
  /** Ends the program and everything it started. */
  kill(): void;
  /** Ends only the program. What it started keeps running. */
  killAlone(): void;
  /** Same, but doesn't return until it is done. For when the app itself is about to end. */
  killNow(): void;
}

interface Entry {
  options: LaunchOptions;
  pid: number | null;
  resolve: (result: { code: number | null; error: string | null }) => void;
}

const running = new Map<number, Entry>();
let worker: Worker | null = null;
let nextKey = 1;

function getWorker(): Worker {
  if (worker) return worker;
  // Built: process-worker.js sits beside the bundle. Tests: Node runs the TypeScript file itself.
  const file = import.meta.url.endsWith('.ts') ? './process-worker.ts' : './process-worker.js';
  const created = new Worker(new URL(file, import.meta.url));
  created.on('message', (message: FromWorker) => {
    const entry = running.get(message.key);
    if (!entry) return;
    switch (message.type) {
      case 'started':
        entry.pid = message.pid;
        break;
      case 'stdout':
        entry.options.onStdout?.(message.data);
        break;
      case 'stderr':
        entry.options.onStderr?.(message.data);
        break;
      case 'closed':
        finish(message.key, { code: message.code, error: message.error });
    }
  });
  // Should the thread itself fail, nothing waits forever, and the next launch gets a new one.
  created.on('error', (error: unknown) => lose(created, error instanceof Error ? error.message : String(error)));
  created.on('exit', () => lose(created, 'The background launcher stopped.'));
  created.unref();
  worker = created;
  return created;
}

function lose(lost: Worker, error: string): void {
  if (worker !== lost) return;
  worker = null;
  for (const key of [...running.keys()]) finish(key, { code: null, error });
}

function finish(key: number, result: { code: number | null; error: string | null }): void {
  const entry = running.get(key);
  running.delete(key);
  entry?.resolve(result);
}

export function launch(file: string, args: string[], options: LaunchOptions): Launched {
  const key = nextKey++;
  const entry: Entry = { options, pid: null, resolve: () => undefined };
  const closed = new Promise<{ code: number | null; error: string | null }>((resolve) => (entry.resolve = resolve));
  running.set(key, entry);
  const message: ToWorker = { op: 'start', key, file, args, cwd: options.cwd, env: { ...options.env }, input: options.input, verbatim: options.verbatim ?? false };
  getWorker().postMessage(message);
  return {
    closed,
    pid: () => entry.pid,
    write(data) {
      if (running.has(key)) getWorker().postMessage({ op: 'write', key, data } satisfies ToWorker);
    },
    endInput() {
      if (running.has(key)) getWorker().postMessage({ op: 'end', key } satisfies ToWorker);
    },
    kill() {
      if (running.has(key)) getWorker().postMessage({ op: 'kill', key, taskkill, tree: true } satisfies ToWorker);
    },
    killAlone() {
      if (running.has(key)) getWorker().postMessage({ op: 'kill', key, taskkill, tree: false } satisfies ToWorker);
    },
    killNow() {
      if (!running.has(key) || !entry.pid) return;
      try {
        if (process.platform === 'win32') execFileSync(taskkill, ['/PID', String(entry.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
        else process.kill(entry.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    },
  };
}

export interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why the program could not be started, or that it took too long. */
  error: string | null;
}

/** Runs a short command and collects its output. Never throws: failing is part of the result. */
export async function collect(file: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number }): Promise<Output> {
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  const program = launch(file, args, { env: options.env, cwd: options.cwd, input: '', onStdout: (d) => (stdout += d), onStderr: (d) => (stderr += d) });
  const timer = setTimeout(() => {
    timedOut = true;
    program.kill();
  }, options.timeoutMs);
  const { code, error } = await program.closed;
  clearTimeout(timer);
  return { code: timedOut ? null : code, stdout, stderr, error: timedOut ? `It did not answer within ${Math.round(options.timeoutMs / 1000)} seconds.` : error };
}

export interface ProcessInfo {
  pid: number;
  parent: number;
  name: string;
  command: string;
  /** When it started, as Windows counts. With the pid, it tells one process from a later one that got the same number. */
  started: number;
}

const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const LIST_PROCESSES = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8;',
  'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p = $_.ProcessId; q = $_.ParentProcessId; n = $_.Name; c = $_.CommandLine; t = $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) } } | ConvertTo-Json -Compress',
].join(' ');

/** Every process on this computer. Only on Windows: elsewhere, and if Windows doesn't answer, an empty list. */
export async function listProcesses(): Promise<ProcessInfo[]> {
  if (process.platform !== 'win32') return [];
  const out = await collect(powershell, ['-NoProfile', '-NonInteractive', '-Command', LIST_PROCESSES], { env: process.env, timeoutMs: 20_000 });
  try {
    const rows = JSON.parse(out.stdout) as { p: number; q: number; n: string | null; c: string | null; t: number }[];
    return rows.map((r) => ({ pid: r.p, parent: r.q, name: r.n ?? '', command: r.c ?? '', started: r.t }));
  } catch {
    return [];
  }
}

/** Ends a process and everything it started, by number. */
export async function killTree(pid: number): Promise<void> {
  if (process.platform === 'win32') await collect(taskkill, ['/PID', String(pid), '/T', '/F'], { env: process.env, timeoutMs: 20_000 });
  else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
}

/** Collects pieces of text and calls `onLine` for each complete, non-empty line. */
export function lineReader(onLine: (line: string) => void): { push(data: string): void; end(): void } {
  let rest = '';
  return {
    push(data) {
      const lines = (rest + data).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) onLine(line);
    },
    end() {
      if (rest.trim()) onLine(rest);
      rest = '';
    },
  };
}
