// Programs agents started in the background that still run after their replies ended, such as a dev server. They keep
// running, as the agent meant them to; this list lets the user stop them. Kept across restarts, and checked against Windows.
import { eq } from 'drizzle-orm';
import type { RunningProgram } from '@shared/types';
import { appSettings } from '../db/schema';
import { killTree, listProcesses, type ProcessInfo } from '../providers/process';
import type { LeftProgram } from '../providers/types';
import { UserError, type ServiceContext } from './context';

const KEY = 'state.programs';
const CHECK_EVERY_MS = 15_000;

interface Kept extends RunningProgram {
  pid: number;
  /** With the pid, tells it apart from a later process that got the same number. */
  started: number;
}

export function createRunningPrograms(ctx: ServiceContext, processes: () => Promise<ProcessInfo[]> = listProcesses, kill: (pid: number) => Promise<void> = killTree) {
  let kept = load();
  let timer: ReturnType<typeof setInterval> | null = null;

  function load(): Kept[] {
    try {
      const row = ctx.db.select().from(appSettings).where(eq(appSettings.key, KEY)).get();
      return row ? (JSON.parse(row.value) as Kept[]) : [];
    } catch {
      return [];
    }
  }

  function save(): void {
    const value = JSON.stringify(kept);
    ctx.db.insert(appSettings).values({ key: KEY, value, updatedAt: Date.now() }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: Date.now() } }).run();
    ctx.emit('programs.changed', {});
    watch();
  }

  const shown = ({ pid: _pid, started: _started, ...program }: Kept): RunningProgram => program;
  const same = (k: Kept) => (p: ProcessInfo) => p.pid === k.pid && p.started === k.started;

  function add(conversationId: string, conversationTitle: string, programs: LeftProgram[]): void {
    const since = Date.now();
    kept = [
      ...kept,
      ...programs.map((p) => ({ id: `${p.pid}-${p.started}`, pid: p.pid, started: p.started, conversationId, conversationTitle, description: p.description, command: p.command, name: p.name, since })),
    ];
    save();
  }

  /** The list, without what has ended since. */
  async function check(): Promise<RunningProgram[]> {
    if (kept.length === 0) return [];
    const now = await processes();
    if (now.length === 0) return kept.map(shown); // Windows didn't answer: keep them rather than lose them
    const alive = kept.filter((k) => now.some(same(k)));
    if (alive.length !== kept.length) {
      kept = alive;
      save();
    }
    return kept.map(shown);
  }

  /** Ends the program and what it started. Only if it is still the same process: its number may belong to another by now. */
  async function stop(id: string): Promise<void> {
    const k = kept.find((x) => x.id === id);
    if (!k) return;
    const now = await processes();
    if (now.length === 0) throw new UserError("Windows didn't say whether this program still runs. Try again in a moment.");
    if (now.some(same(k))) await kill(k.pid);
    kept = kept.filter((x) => x.id !== id);
    save();
  }

  async function stopAll(): Promise<void> {
    for (const k of [...kept]) await stop(k.id);
  }

  function watch(): void {
    if (kept.length > 0 && !timer) {
      timer = setInterval(() => void check().catch(() => undefined), CHECK_EVERY_MS);
      timer.unref();
    } else if (kept.length === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  }
  watch();

  return {
    add,
    check,
    stop,
    stopAll,
    list: () => kept.map(shown),
    close(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
export type RunningPrograms = ReturnType<typeof createRunningPrograms>;
