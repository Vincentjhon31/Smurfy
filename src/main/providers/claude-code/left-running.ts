// Which programs stay running when Smurfy ends Claude Code after its answer, and what each one is for.
// No process access here, so it can be tested with made-up process lists.
import type { ProcessInfo } from '../process';
import type { LeftProgram } from '../types';

/** What `root` started, and what those started, at any depth. Only processes younger than it: Windows reuses numbers. */
export function descendants(all: ProcessInfo[], root: number, rootStarted: number): ProcessInfo[] {
  const found = new Map<number, ProcessInfo>();
  const queue = [root];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const p of all) {
      if (p.parent !== parent || p.pid === root || found.has(p.pid) || p.started < rootStarted) continue;
      found.set(p.pid, p);
      queue.push(p.pid);
    }
  }
  return [...found.values()];
}

/**
 * Of what it had started, what still runs now that it is gone. Each program once, by its topmost process, so that ending
 * that one ends all of it. `tasks`: the background commands it reported, to say what each program is for.
 */
export function stillRunning(started: ProcessInfo[], now: ProcessInfo[], tasks: { description: string | null; command: string | null }[]): LeftProgram[] {
  const alive = started.filter((s) => now.some((n) => n.pid === s.pid && n.started === s.started));
  const tops = alive.filter((p) => !alive.some((q) => q.pid === p.parent));
  return tops.map((p) => {
    const task = tasks.find((t) => t.command && squash(p.command).includes(squash(t.command))) ?? (tops.length === 1 && tasks.length === 1 ? tasks[0] : undefined);
    return { pid: p.pid, started: p.started, name: p.name, command: shorten(task?.command ?? commandOf(p.command)), description: task?.description ?? null };
  });
}

/** Quotes, escapes and spaces differ between the command and the command line that runs it. */
const squash = (text: string) => text.replace(/[\s"'\\]/g, '').toLowerCase();

/** The command inside the shell line Claude Code wraps around it: bash -c "… eval '<command>' …". */
export function commandOf(line: string): string {
  const inside = /eval '((?:[^']|'\\'')*)'/.exec(line)?.[1];
  return inside ? inside.replaceAll(`'\\''`, `'`).replaceAll('\\"', '"') : line;
}

const shorten = (text: string) => (text.length > 300 ? `${text.slice(0, 299)}…` : text);
