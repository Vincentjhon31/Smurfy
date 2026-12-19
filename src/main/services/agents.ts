// One list of every agent and its state, for the Agents page.
import type { AgentInfo, AgentState, Conversation } from '@shared/types';
import type { AccountService } from './accounts';
import type { ApprovalService } from './approvals';
import type { ConversationService } from './conversations';
import type { Runner } from './runner';
import type { TaskService } from './tasks';

const RECENT_MS = 3 * 24 * 3600 * 1000;

export interface AgentDeps {
  accounts: AccountService;
  approvals: ApprovalService;
  conversations: ConversationService;
  runner: Runner;
  tasks: TaskService;
}

export function createAgentOverview({ accounts, approvals, conversations, runner, tasks }: AgentDeps) {
  function stateOf(c: Conversation): { state: AgentState; step: string | null } {
    const progress = runner.progress(c.id);
    if (approvals.isWaiting(c.id)) return { state: 'waiting', step: 'Waiting for your answer' };
    if (progress) {
      if (progress.starting) return { state: 'initializing', step: null };
      return { state: 'working', step: progress.step ? `${progress.step.name} ${progress.step.summary}`.trim() : null };
    }
    if (c.resumeAt !== null) return { state: 'waiting', step: 'Waiting for its plan limit to reset' };
    if (c.status === 'failed') return { state: 'failed', step: null };
    if (c.status === 'stopped') return { state: 'paused', step: null };
    return { state: c.messageCount > 0 ? 'completed' : 'idle', step: null };
  }

  /** Everything running or waiting, and what ran in the last three days. */
  function list(): AgentInfo[] {
    const labels = new Map(accounts.list().map((a) => [a.id, a.label]));
    const fallback = new Map(accounts.list().filter((a) => a.isDefault).map((a) => [a.providerId as string, a.label]));
    const since = Date.now() - RECENT_MS;
    const parents = new Map(tasks.list().map((t) => [t.toConversationId, t.fromConversationId]));
    // Old ones that aren't running or waiting can't be in the answer, so nothing is looked up for them.
    return conversations
      .list({ kind: 'all' })
      .filter((c) => c.updatedAt > since || c.resumeAt !== null || runner.isActive(c.id) || approvals.isWaiting(c.id))
      .map((c) => ({
        conversationId: c.id,
        title: c.title,
        projectName: c.projectName,
        ...stateOf(c),
        accountLabel: (c.accountId && labels.get(c.accountId)) || (fallback.get(c.providerId) ?? null),
        providerId: c.providerId,
        permissionMode: c.permissionMode,
        copyBranch: c.copyBranch,
        parentId: parents.get(c.id) ?? null,
        updatedAt: c.updatedAt,
      }))
      .filter((a) => ['initializing', 'working', 'waiting'].includes(a.state) || (a.state !== 'idle' && a.updatedAt > since));
  }

  return { list };
}
export type AgentOverview = ReturnType<typeof createAgentOverview>;
