// Runs in a worker thread and starts provider programs for process.ts.
//
// Why a thread: on Windows, starting a program file that was just installed or updated blocks the caller while
// the file is scanned. For Claude Code (about 300 MB, updated often) that took 5 to 30 seconds. On the main
// thread it would freeze the whole window.
//
// Tests load this file directly in Node, so it uses only type syntax that Node can strip.
import { spawn, type ChildProcess } from 'node:child_process';
import { parentPort } from 'node:worker_threads';

export type ToWorker =
  | { op: 'start'; key: number; file: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; input: string | null; verbatim: boolean }
  | { op: 'write'; key: number; data: string }
  | { op: 'end'; key: number }
  /** `tree`: with everything it started. Without, what it started keeps running. */
  | { op: 'kill'; key: number; taskkill: string; tree: boolean };

export type FromWorker =
  | { key: number; type: 'started'; pid: number }
  | { key: number; type: 'stdout'; data: string }
  | { key: number; type: 'stderr'; data: string }
  | { key: number; type: 'closed'; code: number | null; error: string | null };

const port = parentPort!;
const children = new Map<number, ChildProcess>();
const post = (message: FromWorker) => port.postMessage(message);

port.on('message', (message: ToWorker) => {
  if (message.op === 'start') start(message);
  else if (message.op === 'write') children.get(message.key)?.stdin?.write(message.data, 'utf8');
  else if (message.op === 'end') children.get(message.key)?.stdin?.end();
  else kill(message.key, message.taskkill, message.tree);
});

function start({ key, file, args, cwd, env, input, verbatim }: Extract<ToWorker, { op: 'start' }>): void {
  let error: string | null = null;
  let child: ChildProcess;
  try {
    child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: verbatim });
  } catch (e) {
    post({ key, type: 'closed', code: null, error: (e as Error).message });
    return;
  }
  children.set(key, child);
  if (child.pid) post({ key, type: 'started', pid: child.pid });
  child.stdout!.setEncoding('utf8').on('data', (data: string) => post({ key, type: 'stdout', data }));
  child.stderr!.setEncoding('utf8').on('data', (data: string) => post({ key, type: 'stderr', data }));
  child.stdin!.on('error', () => undefined); // The program may end before reading everything.
  child.on('error', (e) => {
    error = e.message;
  });
  child.on('close', (code) => {
    children.delete(key);
    post({ key, type: 'closed', code: error ? null : code, error });
  });
  // null keeps stdin open: `claude auth login` would take an end of input for an answer.
  if (input !== null) child.stdin!.end(input, 'utf8');
}

/** Ends a program, and with `tree` everything it started. */
function kill(key: number, taskkill: string, tree: boolean): void {
  const child = children.get(key);
  if (!child?.pid) return;
  if (process.platform === 'win32') spawn(taskkill, ['/PID', String(child.pid), ...(tree ? ['/T'] : []), '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
  else child.kill(tree ? 'SIGTERM' : 'SIGKILL'); // SIGKILL leaves it no time to end what it started
}
