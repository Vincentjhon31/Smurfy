// Tasks one agent gives to another. The user approves every task before it starts.
// A task becomes an ordinary conversation, so the user can read it, steer it or stop it. Its result goes back to
// the agent that asked, once that agent is free.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { AgentTask, AgentTaskState, Message } from '@shared/types';
import { agentTasks } from '../db/schema';
import type { ActivityService } from './activity';
import type { ApprovalService } from './approvals';
import type { BridgeTool } from './bridge';
import type { ServiceContext } from './context';
import type { ConversationService } from './conversations';
import type { CopyService } from './copies';
import type { FinishedRun, Runner } from './runner';

/** Open tasks one agent may have. Keeps a confused agent from starting dozens. */
export const MAX_OPEN = 4;
const RESULT_CHARS = 12_000;

export interface TaskDeps {
  activity: ActivityService;
  approvals: ApprovalService;
  conversations: ConversationService;
  copies: CopyService;
  runner: Runner;
}

type Row = typeof agentTasks.$inferSelect;

export function createTaskService(ctx: ServiceContext, { activity, approvals, conversations, copies, runner }: TaskDeps) {
  const { db } = ctx;

  const ofParent = (id: string) => db.select().from(agentTasks).where(eq(agentTasks.fromConversationId, id)).orderBy(asc(agentTasks.createdAt)).all();
  const ofChild = (id: string) => db.select().from(agentTasks).where(eq(agentTasks.toConversationId, id)).get();

  function update(id: string, values: Partial<Row>): void {
    db.update(agentTasks).set(values).where(eq(agentTasks.id, id)).run();
    ctx.emit('tasks.changed', {});
  }

  /** The tools an agent gets. An agent that is itself working on a task gets none, so tasks can't multiply. */
  function toolsFor(conversationId: string): BridgeTool[] {
    const c = conversations.get(conversationId);
    if (!c.projectId || ofChild(conversationId)) return [];
    return [
      {
        name: 'assign_task',
        description:
          'Gives a self-contained task to another agent that works on the same project at the same time. The user must approve it. ' +
          'You get its report as a later message, after you end your reply, so do not wait for it. Use it only when the user asks for several agents, or for a large, independent piece of work.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A few words naming the task' },
            instructions: { type: 'string', description: "Everything the other agent needs to know. It can't see this conversation." },
            can_edit: { type: 'boolean', description: 'True if it must change files. It then works in its own copy, and the user decides whether to bring the changes in.' },
          },
          required: ['title', 'instructions', 'can_edit'],
        },
        call: (input, signal) => assign(conversationId, input, signal),
      },
      {
        name: 'list_tasks',
        description: 'Lists the tasks you gave to other agents and how far they are.',
        inputSchema: { type: 'object', properties: {} },
        call: async () => {
          const tasks = ofParent(conversationId);
          return tasks.length > 0 ? tasks.map((t) => `- ${t.title}: ${t.state}`).join('\n') : 'You have not given out any tasks.';
        },
      },
    ];
  }

  async function assign(fromId: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '';
    const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : '';
    if (!title || !instructions) throw new Error('A task needs a title and instructions.');
    const from = conversations.get(fromId);
    const canEdit = input.can_edit === true;
    if (canEdit && from.permissionMode === 'read-only') throw new Error('This conversation is read only, so it can only give out read-only tasks.');
    const open = () => ofParent(fromId).filter((t) => t.state === 'working' || t.state === 'waiting').length;
    if (open() >= MAX_OPEN) throw new Error(`You already have ${MAX_OPEN} open tasks. Wait for their reports.`);

    const answer = await approvals.request({ conversationId: fromId, kind: 'task', tool: 'assign_task', input: { title, instructions, can_edit: canEdit } }, signal);
    if (!answer.allowed) throw new Error(answer.reason);
    if (open() >= MAX_OPEN) throw new Error(`You already have ${MAX_OPEN} open tasks. Wait for their reports.`);

    // Never more rights than the agent that asks. Same account, model and effort, unless the user changes them.
    const child = conversations.create({ projectId: from.projectId, title, permissionMode: canEdit ? from.permissionMode : 'read-only', providerId: from.providerId });
    conversations.patch(child.id, { accountId: from.accountId, model: from.model, effort: from.effort }, false);
    const id = randomUUID();
    db.insert(agentTasks).values({ id, fromConversationId: fromId, toConversationId: child.id, title, instructions, state: 'working', createdAt: Date.now() }).run();
    try {
      // An editor needs its own copy. A reader needs one only to see work that isn't in the project folder yet.
      if (canEdit || from.copyBranch) await copies.create(child.id, from.copyBranch ? copies.folderOf(from) : undefined);
      await runner.send(
        child.id,
        `${instructions}\n\nThis task comes from another agent, in the conversation “${from.title}”. When you are done, end with a short report for it: what you did or found, and anything still open.`,
        { auto: true },
      );
    } catch (error) {
      const why = (error as Error).message;
      update(id, { state: 'failed', result: why, finishedAt: Date.now(), deliveredAt: Date.now() });
      throw new Error(`The task could not start: ${why}`);
    }
    activity.log('task.assigned', `“${from.title}” gave “${title}” to another agent`, { projectId: from.projectId, conversationId: child.id });
    ctx.emit('conversations.changed', { id: child.id });
    ctx.emit('tasks.changed', {});
    return `Started. Another agent is working on “${title}”${canEdit ? ' in its own copy of the project' : ''}. Its report arrives as a message after you end your reply.`;
  }

  runner.onFinished((run) => {
    const task = ofChild(run.conversationId);
    if (task && (task.state === 'working' || task.state === 'waiting' || task.state === 'stopped')) settle(task, run);
    void deliver(task?.fromConversationId ?? run.conversationId).catch(() => undefined);
  });

  function settle(task: Row, run: FinishedRun): void {
    if (run.status === 'complete') {
      const reply = conversations.listMessages(run.conversationId).findLast((m) => m.role === 'assistant');
      update(task.id, { state: 'done', result: report(reply), finishedAt: Date.now() });
    } else if (run.status === 'stopped') update(task.id, { state: 'stopped' });
    else if (run.error?.kind === 'usage_limit') update(task.id, { state: 'waiting' }); // it may continue on another account, or after the reset
    else update(task.id, { state: 'failed', result: run.error?.message ?? 'It failed.', finishedAt: Date.now() });
  }

  /** Sends finished results to the agent that asked, together, once nothing it asked for is still being worked on. */
  async function deliver(parentId: string): Promise<void> {
    const tasks = ofParent(parentId);
    const finished = tasks.filter((t) => (t.state === 'done' || t.state === 'failed') && t.deliveredAt === null);
    if (finished.length === 0 || tasks.some((t) => t.state === 'working')) return;
    if (!conversations.exists(parentId) || runner.isActive(parentId)) return; // tried again when it finishes
    const parent = conversations.get(parentId);
    // An agent the user stopped, or one at its limit, is not woken up. It gets the results after its next reply.
    if (parent.deletedAt !== null || parent.status !== 'idle' || parent.resumeAt !== null) return;
    const ids = finished.map((t) => t.id);
    db.update(agentTasks).set({ deliveredAt: Date.now() }).where(and(inArray(agentTasks.id, ids), isNull(agentTasks.deliveredAt))).run();
    try {
      await runner.send(parentId, finished.map((t) => `Report on “${t.title}” (${t.state}):\n${t.result ?? ''}`).join('\n\n---\n\n'), { auto: true });
    } catch (error) {
      db.update(agentTasks).set({ deliveredAt: null }).where(inArray(agentTasks.id, ids)).run();
      conversations.addMessage(parentId, { role: 'notice', content: `Reports from other agents are ready, but couldn't be passed on. ${(error as Error).message}` });
    }
  }

  return {
    toolsFor,
    list(): AgentTask[] {
      return db.select().from(agentTasks).orderBy(asc(agentTasks.createdAt)).all().map((t) => ({ ...t, state: t.state as AgentTaskState }));
    },
    parentOf: (conversationId: string): string | null => ofChild(conversationId)?.fromConversationId ?? null,
    /** After a restart nothing is running. A task continues if the user continues its conversation. */
    recover(): void {
      db.update(agentTasks).set({ state: 'stopped' }).where(eq(agentTasks.state, 'working')).run();
    },
  };
}
export type TaskService = ReturnType<typeof createTaskService>;

function report(reply: Message | undefined): string {
  if (!reply) return 'It finished without a report.';
  const changes = reply.meta.changes;
  const files = changes ? [...changes.added.map((f) => `${f} (new)`), ...changes.modified, ...changes.deleted.map((f) => `${f} (deleted)`)].slice(0, 60) : [];
  const text = reply.content.trim();
  return [
    text.length > RESULT_CHARS ? `…${text.slice(-RESULT_CHARS)}` : text,
    files.length > 0 ? `Files it changed, in its own copy. They are not in your folder unless the user brings them in:\n${files.map((f) => `- ${f}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
