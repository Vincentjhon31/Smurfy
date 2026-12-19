// Questions from agents that only the user may answer: may I run this command, may I give this task to another agent?
// They live in memory. An agent that stops takes its questions with it.
import { randomUUID } from 'node:crypto';
import type { Approval, ApprovalDecision } from '@shared/types';
import { UserError, type ServiceContext } from './context';

export interface ApprovalRequest {
  conversationId: string;
  kind: 'tool' | 'task';
  tool: string;
  input: Record<string, unknown>;
}
export type ApprovalAnswer = { allowed: true } | { allowed: false; reason: string; /** The user wrote why. */ said?: boolean };

interface Waiting {
  approval: Approval;
  key: string;
  resolve: (answer: ApprovalAnswer) => void;
}

export function createApprovalService(ctx: ServiceContext, titleOf: (conversationId: string) => string) {
  const waiting = new Map<string, Waiting>();
  /** "Every time" answers, per conversation, until the app closes. */
  const remembered = new Map<string, Set<string>>();

  const changed = (conversationId: string) => ctx.emit('approvals.changed', { conversationId });

  /** Resolves when the user answers, or as refused when `signal` says the agent is gone. */
  function request(r: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalAnswer> {
    const key = rememberKey(r);
    if (key && remembered.get(r.conversationId)?.has(key)) return Promise.resolve({ allowed: true });
    const id = randomUUID();
    const title = titleOf(r.conversationId);
    const approval: Approval = {
      id,
      conversationId: r.conversationId,
      conversationTitle: title,
      kind: r.kind,
      tool: r.tool,
      ...describe(r.tool, r.input),
      canRemember: key !== null,
      createdAt: Date.now(),
    };
    return new Promise((resolve) => {
      waiting.set(id, { approval, key: key ?? '', resolve });
      signal?.addEventListener('abort', () => finish(id, { allowed: false, reason: 'The request was withdrawn.' }), { once: true });
      changed(r.conversationId);
      ctx.platform.notify(`“${title}” needs you`, approval.question, { kind: 'conversation', id: r.conversationId });
    });
  }

  function finish(id: string, answer: ApprovalAnswer): void {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    entry.resolve(answer);
    changed(entry.approval.conversationId);
  }

  function answer(id: string, decision: ApprovalDecision, note: string): void {
    const entry = waiting.get(id);
    if (!entry) throw new UserError('The agent is no longer waiting for this.');
    if (decision === 'deny') {
      const said = note.trim();
      finish(id, { allowed: false, reason: `The user refused this action. Don't retry it or work around it.${said ? ` They said: ${said}` : ''}`, said: said !== '' });
      return;
    }
    if (decision === 'always' && entry.approval.canRemember) {
      const { conversationId } = entry.approval;
      remembered.set(conversationId, (remembered.get(conversationId) ?? new Set()).add(entry.key));
      // The same question may already be waiting a second time.
      for (const [otherId, other] of [...waiting]) if (other.approval.conversationId === conversationId && other.key === entry.key) finish(otherId, { allowed: true });
      return;
    }
    finish(id, { allowed: true });
  }

  return {
    request,
    answer,
    list: (): Approval[] => [...waiting.values()].map((w) => w.approval).sort((a, b) => a.createdAt - b.createdAt),
    isWaiting: (conversationId: string) => [...waiting.values()].some((w) => w.approval.conversationId === conversationId),
    /** For an agent that ended: nobody is left to hear the answer. */
    withdraw(conversationId: string): void {
      for (const [id, w] of [...waiting]) if (w.approval.conversationId === conversationId) finish(id, { allowed: false, reason: 'The agent was stopped.' });
    },
    /** Changing what a conversation may do starts with a clean slate. */
    forget: (conversationId: string) => void remembered.delete(conversationId),
  };
}
export type ApprovalService = ReturnType<typeof createApprovalService>;

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * What "every time" covers. A command: only exactly the same command. A web page: the same site.
 * File changes, other tools, and tasks for other agents, are asked about each time.
 */
export function rememberKey(r: Pick<ApprovalRequest, 'kind' | 'tool' | 'input'>): string | null {
  if (r.kind === 'task') return null;
  if (r.tool === 'Bash' || r.tool === 'PowerShell') return text(r.input.command) ? `${r.tool}:${text(r.input.command)}` : null;
  if (r.tool === 'WebFetch') {
    try {
      return `WebFetch:${new URL(text(r.input.url)).hostname}`;
    } catch {
      return null;
    }
  }
  return null;
}

const MAX_DETAIL = 20_000;

/** The question in plain words, and exactly what would happen. Nothing is left out silently. */
export function describe(tool: string, input: Record<string, unknown>): Pick<Approval, 'question' | 'detail'> {
  const file = text(input.file_path) || text(input.notebook_path);
  const cut = (s: string) => (s.length > MAX_DETAIL ? `${s.slice(0, MAX_DETAIL)}\n… (${s.length - MAX_DETAIL} more characters not shown)` : s);
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { question: 'Run this command?', detail: cut(text(input.command)) };
    case 'Write':
      return { question: `Write the file ${file}?`, detail: cut(text(input.content)) };
    case 'Edit':
      return { question: `Change the file ${file}?`, detail: cut(`Replace:\n${text(input.old_string)}\n\nWith:\n${text(input.new_string)}`) };
    case 'WebFetch':
      return { question: 'Open this web page?', detail: text(input.url) };
    case 'FileChange':
      return { question: `Change the file ${file}?`, detail: cut(text(input.diff).trim()) };
    case 'OutsideAccess':
      return { question: 'Let it use a place outside the project?', detail: text(input.path) };
    case 'assign_task':
      return {
        question: `Start another agent for “${text(input.title)}”?`,
        detail: cut(`${input.can_edit === true ? 'It may change files, in its own copy of the project.' : 'It can only read files.'}\n\n${text(input.instructions)}`),
      };
    default:
      return { question: `Use ${tool.replace(/^mcp__/, '').replace(/__/g, ': ')}?`, detail: cut(JSON.stringify(input, null, 2)) };
  }
}
