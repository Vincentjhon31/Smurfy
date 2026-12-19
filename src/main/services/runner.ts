// Runs conversations: sends a message to its provider, streams the reply into the database and the window,
// and records how it ended.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { modeFor, type Account, type ContextReport, type Conversation, type FileChanges, type Message, type MessageMeta, type RunError, type ToolUse, type UndoInfo } from '@shared/types';
import { conversationEvents, conversations as conversationTable, messages as messageTable } from '../db/schema';
import { COMPACT, type LeftProgram, type RunEvent, type RunHandle, type RunOutcome, type RunRequest } from '../providers/types';
import type { AccountService } from './accounts';
import type { ActivityService } from './activity';
import type { ApprovalService } from './approvals';
import { pictureType, type AttachmentService } from './attachments';
import type { Bridge, BridgeTool } from './bridge';
import { changedSince, compare, snapshot } from './changes';
import { UserError, type ServiceContext } from './context';
import type { ConversationService } from './conversations';
import type { CopyService } from './copies';
import { buildBrief, buildPrompt } from './handover';
import { isInside, samePath } from './paths';
import type { ProjectService } from './projects';
import type { UndoStore } from './undo';

const SAVE_EVERY_MS = 1000;
const SEND_EVERY_MS = 40;

interface ActiveRun {
  conversationId: string;
  projectId: string | null;
  accountId: string;
  cwd: string;
  /** More folders this run may change, if it may change any. */
  folders: string[];
  editing: boolean;
  auto: boolean;
  /** Nothing has come back from the provider yet. */
  starting: boolean;
  step: ToolUse | null;
  handle: RunHandle | null;
  /** The reply as written so far. The database copy can be a second behind. */
  live: { messageId: string; text: string } | null;
  stopRequested: boolean;
  finished: Promise<void>;
}

/** Another conversation is changing files in the same folder. Trying again later may work. */
export class FolderBusyError extends UserError {}

export interface FinishedRun {
  conversationId: string;
  replyId: string;
  accountId: string;
  /** Started by Smurfy itself, not by a message from the user. */
  auto: boolean;
  status: RunOutcome['status'];
  error: RunError | null;
}

export interface RunnerDeps {
  accounts: AccountService;
  activity: ActivityService;
  conversations: ConversationService;
  projects: ProjectService;
  approvals: ApprovalService;
  bridge: Bridge;
  copies: CopyService;
  undo: UndoStore;
  attachments: AttachmentService;
  /** Extra tools for this conversation's agent. */
  toolsFor(conversationId: string): BridgeTool[];
  /** Programs an agent left running in the background, for the user to see and stop. */
  keepRunning(conversationId: string, programs: LeftProgram[]): void;
  /** Where conversations without a project work. */
  scratchRoot: string;
}

export function createRunner(ctx: ServiceContext, deps: RunnerDeps) {
  const { db } = ctx;
  const { accounts, activity, conversations, projects, approvals, copies, undo, attachments } = deps;
  const active = new Map<string, ActiveRun>();
  const listeners: ((run: FinishedRun) => void)[] = [];
  let closing = false;
  /** Where the user was told that the provider used another model than the chosen one, so it isn't repeated at every reply. */
  const toldModel = new Set<string>();
  /** What fills the memory of a conversation's model, for providers that only tell right after a reply. Until the app closes. */
  const contextParts = new Map<string, ContextReport['parts']>();

  function recordEvent(conversationId: string, kind: string, data: unknown): void {
    db.insert(conversationEvents).values({ id: randomUUID(), conversationId, kind, data: JSON.stringify(data), createdAt: Date.now() }).run();
  }

  /** The instructions this conversation's provider session was last told about. */
  function knownInstructions(conversationId: string): string | null {
    const last = db
      .select({ data: conversationEvents.data })
      .from(conversationEvents)
      .where(and(eq(conversationEvents.conversationId, conversationId), eq(conversationEvents.kind, 'instructions')))
      .orderBy(desc(conversationEvents.createdAt))
      .limit(1)
      .get();
    return last ? ((JSON.parse(last.data) as { hash?: string }).hash ?? null) : null;
  }

  /**
   * The full, real path of the folder a conversation works in. Short names (C:\Users\JOHNSM~1) matter here:
   * Claude Code treats them as suspicious and refuses to read files through them.
   */
  function workingFolder(c: Conversation): string {
    if (c.copyBranch) return copies.folderOf(c);
    if (c.projectId) {
      const project = projects.get(c.projectId);
      if (!project.folderExists) throw new UserError(`The project folder can't be found: ${project.rootPath}`);
      return realpathSync.native(project.rootPath);
    }
    const folder = join(deps.scratchRoot, c.id);
    mkdirSync(folder, { recursive: true });
    return realpathSync.native(folder);
  }

  /**
   * The folders besides the working one that a run may use, as far as they exist right now: the project's, and those added
   * to the conversation. One added inside the project folder needs no access of its own.
   */
  function foldersOf(c: Conversation): string[] {
    if (!c.projectId) return [];
    const project = projects.get(c.projectId);
    const all = [...project.folders, ...c.folders.filter((f) => !isInside(project.rootPath, f))].filter((f) => existsSync(f)).map((f) => realpathSync.native(f));
    return all.filter((f, i) => all.findIndex((g) => samePath(f, g)) === i);
  }

  /** Two agents must never change the same folder at the same time. */
  function requireFree(folder: string, exceptId: string): void {
    const other = [...active.values()].find((r) => r.editing && r.conversationId !== exceptId && [r.cwd, ...r.folders].some((f) => samePath(f, folder)));
    if (other) {
      throw new FolderBusyError(
        `“${conversations.get(other.conversationId).title}” is already changing files in this folder. Wait for it, switch this conversation to Read only, or give it its own copy.`,
      );
    }
  }

  /** Whether the provider still has the session of this conversation, for this account and folder. */
  const resumable = (c: Conversation, accountId: string, cwd: string) => c.providerSessionId !== null && c.sessionAccountId === accountId && c.sessionCwd !== null && samePath(c.sessionCwd, cwd);

  /** What the agent is told at the start of a session, and again when it changes. */
  function instructionsOf(c: Conversation): string {
    if (!c.projectId) return '';
    const project = projects.get(c.projectId);
    const list = (folders: string[]) => folders.map((f) => `- ${f}`).join('\n');
    const real = (folders: string[]) => folders.filter((f) => existsSync(f)).map((f) => realpathSync.native(f));
    const onlyRead = c.copyBranch ? '\nOnly read in them: you work in a separate copy, and they are shared with others.' : '';
    const shared = real(project.folders);
    const added = real(c.folders.filter((f) => !isInside(project.rootPath, f)));
    // Named from the working folder, which for a separate copy is not the project folder.
    const pointed = c.folders.filter((f) => isInside(project.rootPath, f)).map((f) => relative(project.rootPath, f).split('\\').join('/'));
    return [
      project.instructions.trim(),
      shared.length > 0 ? `Besides the working folder, these folders belong to this project:\n${list(shared)}${onlyRead}` : '',
      added.length > 0 ? `The user added these folders to this conversation, because they are needed for it:\n${list(added)}${onlyRead}` : '',
      pointed.length > 0 ? `The user pointed out these folders inside the working folder, because they are needed for this conversation:\n${list(pointed)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /** Everything about a run except what is said in it. */
  const setup = (c: Conversation, account: Account, cwd: string): Omit<RunRequest, 'prompt' | 'attachments' | 'resumeSessionId' | 'bridge' | 'approve'> => ({
    cwd,
    // A separate copy keeps agents apart. The other folders have no copy, so from there they can only be read.
    folders: c.copyBranch ? [] : foldersOf(c),
    readable: [...(c.copyBranch ? foldersOf(c) : []), ...(existsSync(attachments.folderOf(c.id)) ? [realpathSync.native(attachments.folderOf(c.id))] : [])],
    account: accounts.contextFor(account.id),
    model: c.model,
    effort: c.effort,
    permissionMode: c.permissionMode,
    instructions: instructionsOf(c) || null,
  });

  /** For what can only be done with a session that exists and rests. */
  async function resting(conversationId: string) {
    if (closing) throw new UserError('Smurfy is closing.');
    const c = conversations.get(conversationId);
    if (c.deletedAt !== null) throw new UserError('Restore this conversation from Trash first.');
    if (active.has(conversationId)) throw new UserError('Wait for this conversation to finish first.');
    const account = accounts.resolveFor(c.providerId, c.accountId);
    const cwd = workingFolder(c);
    if (!resumable(c, account.id, cwd)) throw new UserError('This works after the next reply. Until then, this account has nothing of this conversation in its memory.');
    return { c, account, cwd, adapter: accounts.adapter(c.providerId), sessionId: c.providerSessionId! };
  }

  async function context(conversationId: string): Promise<ContextReport> {
    const { c, account, cwd, adapter, sessionId } = await resting(conversationId);
    if (!adapter.context) return { used: c.contextUsed ?? 0, size: c.contextSize ?? 1, parts: contextParts.get(conversationId) ?? [] };
    const report = await adapter.context({ ...setup(c, account, cwd), resumeSessionId: sessionId });
    // A reply may have started meanwhile. Its own numbers are newer.
    if (!active.has(conversationId) && conversations.exists(conversationId)) conversations.patch(conversationId, { contextUsed: report.used, contextSize: report.size }, false);
    return report;
  }

  function rememberParts(conversationId: string, outcome: RunOutcome): void {
    if (outcome.context?.parts) contextParts.set(conversationId, outcome.context.parts);
    else contextParts.delete(conversationId);
  }

  /** Has the provider replace the conversation in the model's memory with a summary. What you see in Smurfy stays. */
  async function compact(conversationId: string): Promise<Conversation> {
    const { c, account, cwd, adapter, sessionId } = await resting(conversationId);
    let release!: () => void;
    const run: ActiveRun = {
      conversationId,
      projectId: c.projectId,
      accountId: account.id,
      cwd,
      folders: [],
      editing: false,
      auto: false,
      starting: false,
      step: { id: 'compact', name: 'Compact', summary: 'Summarizing the conversation', state: 'running' },
      handle: null,
      live: null,
      stopRequested: false,
      finished: new Promise<void>((done) => (release = done)),
    };
    active.set(conversationId, run);
    ctx.emit('agents.changed', {});
    const refuse = async () => ({ allowed: false as const, reason: 'Only summarize.' });
    // The same tools as always, or the provider would have to read the whole conversation anew, which costs much more.
    const bridge = await deps.bridge.open({ impatient: adapter.impatient, approve: refuse, tools: deps.toolsFor(conversationId) }).catch(() => null);
    let outcome: RunOutcome;
    let said = '';
    try {
      run.handle = await adapter.run({ ...setup(c, account, cwd), prompt: COMPACT, attachments: [], resumeSessionId: sessionId, bridge: bridge?.link ?? null, approve: refuse }, (event) => {
        if (event.type === 'text') said += event.delta;
        if (event.type === 'usage') accounts.recordUsage(account.id, event.windows, event.limited, event.resetsAt);
      });
      if (run.stopRequested) run.handle.cancel();
      outcome = await run.handle.finished;
    } finally {
      bridge?.close();
      active.delete(conversationId);
      release();
      if (!closing) ctx.emit('agents.changed', {});
    }
    if (closing) throw new UserError('Smurfy is closing.');
    if (outcome.status === 'stopped') throw new UserError('Stopped. The conversation is as it was.');
    if (!outcome.compacted) throw new UserError(`Nothing was summarized. ${(outcome.error?.message || said || outcome.finalText || 'There may be too little to summarize.').split('\n')[0]}`);

    const before = c.contextUsed;
    conversations.patch(conversationId, { contextUsed: outcome.context?.used ?? null, contextSize: outcome.context?.size ?? c.contextSize }, false);
    rememberParts(conversationId, outcome);
    // A provider that can't be asked (ChatGPT) only knows again after the next reply.
    let after = outcome.context ?? (adapter.context ? await context(conversationId).catch(() => null) : null);
    // Until the next reply this is an estimate, and for a short conversation it can even come out higher. Better no number then.
    if (after && before && after.used >= before) {
      after = null;
      conversations.patch(conversationId, { contextUsed: null }, false);
    }
    const name = adapter.name;
    conversations.addMessage(conversationId, {
      role: 'notice',
      content: `${name} summarized the conversation to make room${before && after ? `, from ${tokens(before)} to ${tokens(after.used)} tokens` : '. How much shows after the next reply'}. Nothing was removed here, but details may be missing from its memory.`,
    });
    activity.log('agent.finished', `Summarized “${c.title}” to make room`, { projectId: c.projectId, conversationId });
    return conversations.get(conversationId);
  }

  /** `auto` marks a message Smurfy sends by itself, so nobody mistakes it for something the user wrote. */
  async function send(conversationId: string, content: string, options: { auto?: boolean; attachments?: string[] } = {}): Promise<{ message: Message; reply: Message }> {
    if (closing) throw new UserError('Smurfy is closing.');
    const c = conversations.get(conversationId);
    if (c.deletedAt !== null) throw new UserError('Restore this conversation from Trash to continue it.');
    if (active.has(conversationId)) throw new UserError('This conversation is still working. Wait for it to finish, or stop it.');

    const account = accounts.resolveFor(c.providerId, c.accountId);
    if (account.status === 'signed-out') throw new UserError(`“${account.label}” is signed out. Open Accounts to sign in.`);
    const adapter = accounts.adapter(c.providerId);
    const cwd = workingFolder(c);
    const editing = c.permissionMode !== 'read-only';
    const folders = editing && !c.copyBranch ? foldersOf(c) : [];
    if (editing) for (const folder of [cwd, ...folders]) requireFree(folder, conversationId);

    // Reserved before the first await, so a double click can't start two runs.
    let release!: () => void;
    const run: ActiveRun = {
      conversationId,
      projectId: c.projectId,
      accountId: account.id,
      cwd,
      folders,
      editing,
      auto: options.auto === true,
      starting: true,
      step: null,
      handle: null,
      live: null,
      stopRequested: false,
      finished: new Promise<void>((done) => (release = done)),
    };
    active.set(conversationId, run);
    try {
      const installation = await adapter.detect();
      if (installation.state !== 'ready') throw new UserError(installation.problem ?? `${adapter.name} is not installed. Open Accounts to see how.`);

      const files = await attachments.take(conversationId, options.attachments ?? []);
      const history = conversations.listMessages(conversationId);
      const message = conversations.addMessage(conversationId, { role: 'user', content, meta: { ...(options.auto ? { auto: true } : {}), ...(files.length > 0 ? { attachments: files } : {}) } });
      const reply = conversations.addMessage(conversationId, {
        role: 'assistant',
        content: '',
        status: 'streaming',
        providerId: c.providerId,
        accountId: account.id,
      });
      conversations.patch(conversationId, { status: 'working', resumeAt: null });
      accounts.markUsed(account.id);
      ctx.emit('agents.changed', {});
      void execute(run, c, account, history, message, reply)
        .catch((error: unknown) => settle(run, reply, '', [], null, failure((error as Error).message), null, null))
        .finally(() => {
          active.delete(conversationId);
          approvals.withdraw(conversationId);
          release();
          ctx.emit('agents.changed', {});
          ctx.emit('conversations.changed', { id: conversationId });
        })
        .then((finished) => {
          if (!closing) for (const listener of listeners) listener(finished);
        })
        .catch(() => undefined); // The database may already be closed if the app is quitting.
      return { message, reply };
    } catch (error) {
      active.delete(conversationId);
      release();
      throw error;
    }
  }

  async function execute(run: ActiveRun, c: Conversation, account: Account, history: Message[], message: Message, reply: Message): Promise<FinishedRun> {
    const adapter = accounts.adapter(c.providerId);
    const instructions = instructionsOf(c);
    const instructionsHash = createHash('sha256').update(instructions).digest('hex');

    let text = '';
    let unsent = '';
    const live = { messageId: reply.id, text: '' };
    run.live = live;
    let model: string | null = null;
    const tools = new Map<string, ToolUse>();
    const meta = (): MessageMeta => (tools.size > 0 ? { tools: [...tools.values()] } : {});

    const flush = () => {
      if (!unsent) return;
      ctx.emit('run.text', { conversationId: c.id, messageId: reply.id, offset: text.length - unsent.length, delta: unsent });
      unsent = '';
    };
    const sender = setInterval(flush, SEND_EVERY_MS);
    // Saved while it is written, so a crash or power cut loses a second of text at most.
    let saved = '';
    const saver = setInterval(() => {
      if (text !== saved) {
        saved = text;
        conversations.updateMessage(reply.id, { content: text });
      }
    }, SAVE_EVERY_MS);

    // Only a conversation that may edit can change files. A folder that can't be read must not stop the run.
    const before = run.editing ? await snapshot(run.cwd).catch(() => null) : null;
    const undoBefore = before ? await undo.snapshot(run.cwd, before) : null;

    // If the bridge can't open, the run still works: whatever would need approval is refused.
    const approve = (tool: string, input: Record<string, unknown>, signal: AbortSignal) => approvals.request({ conversationId: c.id, kind: 'tool', tool, input }, signal);
    const bridge = await deps.bridge
      .open({
        impatient: adapter.impatient,
        approve,
        tools: deps.toolsFor(c.id),
      })
      .catch(() => null);

    const files = await Promise.all((message.meta.attachments ?? []).map(async (a) => ({ path: await attachments.pathOf(c.id, a.id), picture: pictureType(a.name) })));

    const attemptRun = async (resumeSessionId: string | null): Promise<RunOutcome> => {
      let session: string | null = null;
      let sessionSaved = false;
      const saveSession = () => {
        if (sessionSaved || !session) return;
        sessionSaved = true;
        conversations.patch(c.id, { providerSessionId: session, sessionAccountId: account.id, sessionCwd: run.cwd }, false);
        recordEvent(c.id, 'instructions', { hash: instructionsHash });
      };
      const onEvent = (event: RunEvent) => {
        if (run.starting && event.type !== 'session') {
          run.starting = false;
          ctx.emit('agents.changed', {});
        }
        switch (event.type) {
          case 'session':
            session = event.sessionId;
            model = event.model;
            break;
          case 'text':
            text += event.delta;
            live.text = text;
            unsent += event.delta;
            saveSession(); // Only a session that has produced something is worth resuming.
            break;
          case 'tool-start':
            tools.set(event.tool.id, event.tool);
            run.step = event.tool;
            ctx.emit('agents.changed', {});
            saveSession();
            flush();
            ctx.emit('run.message', conversations.updateMessage(reply.id, { content: text, meta: meta(), model }));
            break;
          case 'tool-end': {
            const tool = tools.get(event.id);
            if (run.step?.id === event.id) run.step = null;
            if (tool) {
              tools.set(event.id, { ...tool, state: event.state });
              flush();
              ctx.emit('run.message', conversations.updateMessage(reply.id, { content: text, meta: meta() }));
            }
            break;
          }
          case 'usage':
            accounts.recordUsage(account.id, event.windows, event.limited, event.resetsAt);
            break;
        }
      };
      const changedInstructions = resumeSessionId !== null && knownInstructions(c.id) !== instructionsHash;
      // A session that can be resumed remembers its own work, unless the app was closed in the middle of it.
      const lastReply = history.findLast((m) => m.role === 'assistant');
      const brief = !resumeSessionId || lastReply?.meta.error?.kind === 'interrupted' ? buildBrief(history) : null;
      if (brief) recordEvent(c.id, 'handover', { accountId: account.id, brief });
      run.handle = await adapter.run(
        {
          ...setup(c, account, run.cwd),
          attachments: files,
          prompt: buildPrompt({
            content: message.content,
            history: resumeSessionId ? [] : history,
            brief,
            news: newsFor(history),
            changedInstructions: changedInstructions ? instructions || '(none any more)' : null,
          }),
          resumeSessionId,
          bridge: bridge?.link ?? null,
          approve,
        },
        onEvent,
      );
      if (run.stopRequested) run.handle.cancel();
      const outcome = await run.handle.finished;
      if (outcome.status === 'complete') {
        saveSession();
        if (changedInstructions) recordEvent(c.id, 'instructions', { hash: instructionsHash });
      }
      return outcome;
    };

    let outcome: RunOutcome;
    try {
      const resume = resumable(c, account.id, run.cwd);
      outcome = await attemptRun(resume ? c.providerSessionId : null);
      if (outcome.error?.kind === 'session_missing' && resume && !run.stopRequested) {
        // The provider no longer has this session. Nothing ran, so it is safe to start again with the conversation carried over.
        outcome = await attemptRun(null);
      }
    } finally {
      bridge?.close();
      clearInterval(sender);
      clearInterval(saver);
    }
    if (!text && outcome.finalText) text = outcome.finalText;
    flush();
    for (const id of outcome.deniedToolIds) {
      const tool = tools.get(id);
      if (tool) tools.set(id, { ...tool, state: 'denied' });
    }
    const after = before ? await snapshot(run.cwd).catch(() => null) : null;
    const changes = before && after ? compare(run.cwd, before, after, [...tools.values()]) : null;
    const undoAfter = undoBefore && after && changes ? await undo.snapshot(run.cwd, after) : null;
    const undoInfo = undoBefore && undoAfter ? await undo.keep(run.cwd, reply.id, undoBefore, undoAfter).catch(() => null) : null;
    void run.handle?.leftRunning?.then((programs) => announceLeftRunning(c, programs)).catch(() => undefined);
    return settle(run, reply, text, [...tools.values()], model, outcome, changes, undoInfo);
  }

  /** The user sees them in the status bar, and the agent hears of them with the next message. */
  function announceLeftRunning(c: Conversation, programs: LeftProgram[]): void {
    if (programs.length === 0 || closing || !conversations.exists(c.id)) return;
    deps.keepRunning(c.id, programs);
    const one = programs.length === 1;
    const names = programs.map((p) => `“${p.description ?? p.command}”`).join(', ');
    conversations.addMessage(c.id, {
      role: 'notice',
      content: `${accounts.adapter(c.providerId).name} left ${one ? 'a program' : `${programs.length} programs`} running in the background: ${names}. ${one ? 'It keeps' : 'They keep'} running after this reply. To stop ${one ? 'it' : 'them'}, click “running” at the bottom of the window.`,
      meta: { tell: `These programs you started in the background still run, but you no longer get their output: ${programs.map((p) => p.command).join('; ')}` },
    });
    ctx.emit('conversations.changed', { id: c.id });
  }

  function settle(run: ActiveRun, reply: Message, text: string, tools: ToolUse[], model: string | null, outcome: RunOutcome, changes: FileChanges | null, undoInfo: UndoInfo | null): FinishedRun {
    const c = conversations.get(run.conversationId);
    const account = accounts.list().find((a) => a.id === run.accountId);
    const finalTools = tools.map((t) => (t.state === 'running' ? { ...t, state: outcome.status === 'complete' ? ('done' as const) : ('interrupted' as const) } : t));
    const updated = conversations.updateMessage(reply.id, {
      content: text,
      status: outcome.status,
      model,
      meta: {
        ...(finalTools.length > 0 ? { tools: finalTools } : {}),
        ...(changes ? { changes } : {}),
        ...(undoInfo ? { undo: undoInfo } : {}),
        durationMs: Date.now() - reply.createdAt, // what the user waited, including the provider's start-up
        ...(outcome.inputTokens !== null ? { inputTokens: outcome.inputTokens } : {}),
        ...(outcome.outputTokens !== null ? { outputTokens: outcome.outputTokens } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
      },
    });
    conversations.patch(c.id, {
      status: outcome.status === 'complete' ? 'idle' : outcome.status,
      ...(outcome.context ? { contextUsed: outcome.context.used, contextSize: outcome.context.size } : {}),
    });
    rememberParts(c.id, outcome);
    ctx.emit('run.message', updated);

    if (outcome.otherModel && !toldModel.has(`${c.id} ${c.model}`)) {
      toldModel.add(`${c.id} ${c.model}`);
      const { name, models } = accounts.adapter(c.providerId);
      const nameOf = (id: string) => models.find((m) => m.id === id)?.label ?? id;
      conversations.addMessage(c.id, { role: 'notice', content: `${name} answered with ${nameOf(outcome.otherModel)} instead of ${nameOf(c.model ?? '')}. Some plans, such as Copilot Free, only have its automatic choice of model.` });
    }

    const refs = { projectId: c.projectId, conversationId: c.id };
    if (outcome.status === 'complete') activity.log('agent.finished', `Finished “${c.title}”`, refs);
    else if (outcome.status === 'stopped') activity.log('agent.stopped', `Stopped “${c.title}”`, refs);
    else if (outcome.error) {
      recordEvent(c.id, 'error', { ...outcome.error, accountId: run.accountId });
      activity.log('agent.failed', `“${c.title}” stopped: ${outcome.error.message.split('\n')[0]}`, refs);
      if (outcome.error.kind === 'usage_limit') accounts.recordUsage(run.accountId, [], true, outcome.error.resetsAt ?? null);
      if (outcome.error.kind === 'auth' && account) accounts.markSignedOut(account.id, outcome.error.message.split('\n')[0]!);
    }
    return { conversationId: c.id, replyId: reply.id, accountId: run.accountId, auto: run.auto, status: outcome.status, error: outcome.error };
  }

  async function stop(conversationId: string): Promise<void> {
    const run = active.get(conversationId);
    if (!run) return;
    run.stopRequested = true;
    run.handle?.cancel();
    await run.finished;
  }

  /** An effort the new model doesn't have goes back to the model's own. */
  function setModel(conversationId: string, model: string | null): Conversation {
    const c = conversations.get(conversationId);
    const efforts = accounts.adapter(c.providerId).models.find((m) => m.id === model)?.efforts;
    return conversations.patch(conversationId, { model, ...(c.effort && efforts && !efforts.includes(c.effort) ? { effort: null } : {}) }, false);
  }

  /** Chooses the account for the next message. A change is noted in the conversation itself. */
  function setAccount(conversationId: string, accountId: string | null, options: { automatic?: boolean; providerId?: string } = {}): Conversation {
    if (active.has(conversationId)) throw new UserError('Wait for this conversation to finish before changing its account.');
    const c = conversations.get(conversationId);
    const before = accounts.list().find((a) => a.id === c.accountId) ?? accounts.list().find((a) => a.providerId === c.providerId && a.isDefault);
    const providerId = accountId ? accounts.get(accountId).providerId : (options.providerId ?? c.providerId);
    const after = accounts.resolveFor(providerId, accountId);
    const moved = providerId !== c.providerId; // its models mean nothing to another provider
    conversations.patch(conversationId, { accountId, resumeAt: null, ...(moved ? { providerId, model: null, effort: null, permissionMode: modeFor(providerId, c.permissionMode) } : {}) }, false); // waiting for a reset was about the old account
    const nameOf = (a: Account) => (accounts.list().some((x) => x.providerId !== a.providerId) ? `${accounts.adapter(a.providerId).name}, ${a.label}` : a.label);

    // Compare with the account that wrote the last reply, so switching back and forth leaves no trail of notes.
    const history = conversations.listMessages(conversationId);
    const newest = history.at(-1);
    if (newest?.role === 'notice' && !newest.meta.tell) conversations.removeMessage(newest.id);
    const lastReplyAccount = history.filter((m) => m.role === 'assistant').at(-1)?.accountId ?? null;
    if (lastReplyAccount && lastReplyAccount !== after.id) {
      const last = accounts.list().find((a) => a.id === lastReplyAccount);
      const from = last ? nameOf(last) : 'a removed account';
      recordEvent(conversationId, 'account_switch', { from: before?.id ?? null, to: after.id, automatic: options.automatic === true });
      const brief = buildBrief(history);
      conversations.addMessage(conversationId, {
        role: 'notice',
        content: options.automatic
          ? `“${from}” reached its plan limit. Smurfy switched to “${nameOf(after)}” and continued.`
          : `Switched from “${from}” to “${nameOf(after)}”. Your next message brings this conversation along.`,
        meta: brief ? { brief } : {},
      });
    }
    return conversations.get(conversationId);
  }

  /** Puts the files back as they were before a reply, or forth again. All of them, or none. */
  async function toggleUndo(messageId: string): Promise<Message> {
    const m = conversations.getMessage(messageId);
    const info = m.meta.undo;
    if (!info || info.until < Date.now()) throw new UserError("This reply's changes can't be undone any more.");
    if (active.has(m.conversationId)) throw new UserError('Wait for this conversation to finish first.');
    requireFree(info.root, m.conversationId);
    const applied = await undo.toggle(info);
    if (!applied.ok) {
      const files = applied.files.slice(0, 5).join(', ') || applied.message.split('\n')[0];
      throw new UserError(`Nothing was changed, because these were changed again since: ${files}.`);
    }
    const updated = conversations.updateMessage(m.id, { meta: { ...m.meta, undo: { ...info, undone: !info.undone } } });
    const count = m.meta.changes?.total ?? 0;
    const what = count === 1 ? '1 file' : `${count} files`;
    const files = [...(m.meta.changes?.added ?? []), ...(m.meta.changes?.modified ?? []), ...(m.meta.changes?.deleted ?? [])].slice(0, 20).join(', ');
    conversations.addMessage(m.conversationId, {
      role: 'notice',
      content: info.undone ? `Put back the changes to ${what}.` : `Undid the changes to ${what}.`,
      meta: { tell: info.undone ? `The user put back the file changes they had undone (${files}).` : `The user undid the file changes of one of your replies (${files}). Those files are as they were before it.` },
    });
    activity.log('reply.undone', `${info.undone ? 'Put back' : 'Undid'} a reply's changes in “${conversations.get(m.conversationId).title}”`, { conversationId: m.conversationId });
    ctx.emit('run.message', updated);
    return updated;
  }

  /** What happened to the agent's work since its last reply. */
  function newsFor(history: Message[]): string[] {
    const last = history.findLastIndex((m) => m.role === 'assistant');
    return history.slice(last + 1).flatMap((m) => m.meta.tell ?? []);
  }

  /** After a crash or forced close, nothing is running any more. Says so instead of showing "working" forever. */
  function recoverInterrupted(): { count: number; filesChecked: Promise<void> } {
    const error: RunError = { kind: 'interrupted', message: 'Smurfy closed while this was being written.' };
    const stuck = db.select().from(messageTable).where(eq(messageTable.status, 'streaming')).all();
    for (const m of stuck) {
      const meta = JSON.parse(m.meta) as MessageMeta;
      conversations.updateMessage(m.id, {
        status: 'stopped',
        meta: { ...meta, tools: meta.tools?.map((t) => (t.state === 'running' ? { ...t, state: 'interrupted' } : t)), error },
      });
      recordEvent(m.conversationId, 'error', error);
    }
    db.update(conversationTable).set({ status: 'stopped' }).where(eq(conversationTable.status, 'working')).run();

    const checkFiles = async () => {
      for (const m of stuck) {
        const c = conversations.get(m.conversationId);
        if (c.permissionMode === 'read-only') continue;
        const changes = await changedSince(workingFolder(c), m.createdAt);
        const now = conversations.listMessages(c.id).find((x) => x.id === m.id);
        if (changes && now) ctx.emit('run.message', conversations.updateMessage(m.id, { meta: { ...now.meta, changes } }));
      }
    };
    return { count: stuck.length, filesChecked: checkFiles().catch(() => undefined) };
  }

  /** Messages for display, with the newest text of a reply that is still being written. */
  function messages(conversationId: string): Message[] {
    const live = active.get(conversationId)?.live;
    const list = conversations.listMessages(conversationId);
    return live ? list.map((m) => (m.id === live.messageId && m.status === 'streaming' ? { ...m, content: live.text } : m)) : list;
  }

  return {
    messages,
    send,
    stop,
    setAccount,
    setModel,
    context,
    compact,
    recoverInterrupted,
    toggleUndo,
    /** Gets undo ready for a conversation the user just opened, so its first reply needn't wait. */
    prepare(c: Conversation): void {
      if (c.permissionMode === 'read-only' || c.deletedAt !== null || !c.projectId || active.has(c.id)) return;
      void (async () => undo.warm(workingFolder(c)))().catch(() => undefined);
    },
    requireFree,
    workingFolder,
    progress: (conversationId: string) => {
      const run = active.get(conversationId);
      return run ? { starting: run.starting, step: run.step } : null;
    },
    /** Calls back after each run has fully ended, so a new one may start. Not called while the app closes. */
    onFinished: (listener: (run: FinishedRun) => void) => void listeners.push(listener),
    isActive: (conversationId: string) => active.has(conversationId),
    activeCount: () => active.size,
    isProjectBusy: (projectId: string) => [...active.values()].some((r) => r.projectId === projectId),
    isAccountBusy: (accountId: string) => [...active.values()].some((r) => r.accountId === accountId),
    /** Resolves once nothing is running. */
    async idle(): Promise<void> {
      await Promise.all([...active.values()].map((r) => r.finished));
    },
    /** For app exit: ends every process before the app goes. */
    killAll(): void {
      closing = true;
      for (const run of active.values()) {
        run.stopRequested = true;
        run.handle?.killNow();
      }
    },
  };
}
export type Runner = ReturnType<typeof createRunner>;

const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function failure(message: string): RunOutcome {
  return {
    status: 'failed',
    error: { kind: 'unknown', message },
    finalText: null,
    inputTokens: null,
    outputTokens: null,
    deniedToolIds: [],
    context: null,
    compacted: false,
  };
}
