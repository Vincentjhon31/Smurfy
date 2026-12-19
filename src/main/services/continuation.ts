// Continues work after a plan limit: on another account, if the user allowed that, or on the same one once it resets.
// A limited account is never used again by Smurfy itself before its reset time.
import { and, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Account, Conversation } from '@shared/types';
import { conversations as conversationTable } from '../db/schema';
import type { AccountService } from './accounts';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import type { ConversationService } from './conversations';
import { CONTINUE } from './handover';
import { FolderBusyError, type FinishedRun, type Runner } from './runner';

const CHECK_EVERY_MS = 20_000;
/** A little after the stated reset, in case the clocks differ. */
const RESET_MARGIN_MS = 60_000;

export interface ContinuationDeps {
  accounts: AccountService;
  activity: ActivityService;
  conversations: ConversationService;
  runner: Runner;
}

export function createContinuation(ctx: ServiceContext, { accounts, activity, conversations, runner }: ContinuationDeps) {
  /** Accounts that reached their limit since the user's last message, per conversation. Each is tried once. */
  const tried = new Map<string, Set<string>>();
  let timer: ReturnType<typeof setInterval> | null = null;

  runner.onFinished((run) => {
    if (!run.auto || run.error?.kind !== 'usage_limit') tried.delete(run.conversationId);
    if (run.error?.kind !== 'usage_limit') return;
    const used = tried.get(run.conversationId) ?? new Set<string>();
    tried.set(run.conversationId, used.add(run.accountId));
    void switchAndContinue(run, used).catch((error: unknown) => note(run.conversationId, (error as Error).message));
  });

  function candidates(from: Account, used: Set<string>): Account[] {
    return accounts
      .list(from.providerId)
      .filter(
        (a) =>
          a.autoSwitch &&
          !used.has(a.id) &&
          a.status === 'connected' &&
          a.limitedUntil === null &&
          // The same sign-in added twice shares one limit.
          !(a.identity !== null && a.identity === from.identity && a.plan === from.plan),
      )
      .sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0)); // used longest ago first
  }

  async function switchAndContinue(run: FinishedRun, used: Set<string>): Promise<void> {
    const from = accounts.list().find((a) => a.id === run.accountId);
    if (!from?.autoSwitch) return;
    for (const candidate of candidates(from, used)) {
      const checked = await accounts.check(candidate.id).catch(() => null);
      // The user may have acted while the account was being checked. Then it is theirs to decide.
      const c = conversations.get(run.conversationId);
      if (runner.isActive(c.id) || c.deletedAt !== null || c.resumeAt !== null || conversations.listMessages(c.id).at(-1)?.id !== run.replyId) return;
      if (checked?.status !== 'connected') continue;
      runner.setAccount(c.id, candidate.id, { automatic: true });
      activity.log('agent.switched', `“${c.title}” moved from “${from.label}” to “${candidate.label}”: plan limit reached`, { projectId: c.projectId, conversationId: c.id });
      await runner.send(c.id, CONTINUE, { auto: true });
      return;
    }
    const c = conversations.get(run.conversationId);
    activity.log('agent.waiting', `“${c.title}” is waiting: no other account in automatic switching is available`, { projectId: c.projectId, conversationId: c.id });
  }

  function note(conversationId: string, why: string): void {
    try {
      conversations.addMessage(conversationId, { role: 'notice', content: `Smurfy couldn't continue by itself. ${why}` });
    } catch {
      // The conversation is gone, or the app is closing.
    }
  }

  /** Continues on the same account once its limit has reset. */
  function waitForReset(conversationId: string): Conversation {
    if (runner.isActive(conversationId)) throw new UserError('This conversation is already working.');
    const error = conversations.listMessages(conversationId).findLast((m) => m.role === 'assistant')?.meta.error;
    if (error?.kind !== 'usage_limit') throw new UserError("This conversation isn't waiting for a limit.");
    if (!error.resetsAt) throw new UserError("It isn't known when this limit resets.");
    const c = conversations.patch(conversationId, { resumeAt: error.resetsAt + RESET_MARGIN_MS }, false);
    activity.log('agent.waiting', `“${c.title}” continues when its limit resets`, { projectId: c.projectId, conversationId });
    return c;
  }

  function cancelWait(conversationId: string): Conversation {
    return conversations.patch(conversationId, { resumeAt: null }, false);
  }

  /** Continues every conversation whose time has come. */
  async function runDue(now = Date.now()): Promise<void> {
    const due = ctx.db
      .select({ id: conversationTable.id })
      .from(conversationTable)
      .where(and(isNotNull(conversationTable.resumeAt), lte(conversationTable.resumeAt, now), isNull(conversationTable.deletedAt)))
      .all();
    for (const { id } of due) {
      if (runner.isActive(id)) continue;
      try {
        await runner.send(id, CONTINUE, { auto: true });
      } catch (error) {
        if (error instanceof FolderBusyError) continue; // still due: tried again at the next check
        cancelWait(id);
        note(id, (error as Error).message);
      }
    }
  }

  return {
    waitForReset,
    cancelWait,
    runDue,
    /** Begins checking for due conversations, including any that came due while the app was closed. */
    start(): void {
      if (timer) return;
      timer = setInterval(() => void runDue().catch(() => undefined), CHECK_EVERY_MS);
      void runDue().catch(() => undefined);
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
export type Continuation = ReturnType<typeof createContinuation>;
