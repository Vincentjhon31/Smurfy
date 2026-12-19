// The IPC contract: every call the renderer can make, with the shape of its input.
// The main process validates input against these schemas before running any handler.
import { z } from 'zod';
import type {
  RunningProgram,
  TextHit,
  ActivityEntry,
  AppInfo,
  Conversation,
  FileContent,
  FileEntry,
  GitChanges,
  GitStatus,
  Account,
  AgentInfo,
  AgentTask,
  Approval,
  BrowserState,
  Canvas,
  CanvasDoc,
  CopyStatus,
  Message,
  Project,
  ProviderInfo,
  SearchHit,
  Settings,
  ShellId,
  SignInUpdate,
  TerminalInfo,
  Workflow,
  WorkflowDoc,
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunDoc,
  WorkflowSummary,
  UpdateState,
  ContextReport,
} from './types';
import { EFFORTS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Attachment } from './types';

const id = z.uuid();
const permissionMode = z.enum(['read-only', 'ask-first', 'edit-files', 'auto']);
const effort = z.enum(EFFORTS);
const nothing = z.object({}).strict();
const providerId = z.enum(['claude-code', 'copilot', 'codex']);
const accountLabel = z.string().trim().min(1, 'Name the account first').max(60);
const title = z.string().trim().min(1, 'Name it first').max(200);

const target = z.object({ projectId: id, copyOf: id.nullable() }).strict();
const path = z.string().min(1).max(4096);
const shell = z.enum(['pwsh', 'powershell', 'cmd', 'git-bash', 'default']);
const cols = z.number().int().min(2).max(1000);
const rows = z.number().int().min(1).max(500);
const pixels = z.number().int().min(-10_000).max(20_000);

const coordinate = z.number().min(-1e6).max(1e6);

const stepCheck = z.discriminatedUnion('type', [
  z.object({ type: z.literal('confirmed') }).strict(),
  z.object({ type: z.literal('changes') }).strict(),
  z.object({ type: z.literal('contains'), text: z.string().max(500) }).strict(),
  z.object({ type: z.literal('file'), path: z.string().max(1000) }).strict(),
  z.object({ type: z.literal('approval') }).strict(),
]);
const workflowStep = z
  .object({
    id,
    kind: z.enum(['agent', 'command', 'approval']),
    title,
    x: coordinate,
    y: coordinate,
    instructions: z.string().max(20_000),
    permissionMode,
    model: z.string().max(100).nullable(),
    effort: effort.nullable().default(null), // workflows from before 0.11 don't have it
    providerId: providerId.nullable().default(null), // workflows from before Copilot don't have it
    accountId: id.nullable(),
    checks: z.array(stepCheck).max(5),
    onFail: z.object({ retries: z.number().int().min(0).max(5), then: z.enum(['stop', 'continue', 'back']), backTo: id.nullable(), backTimes: z.number().int().min(1).max(5) }).strict(),
    askFirst: z.boolean(),
    timeoutMinutes: z.number().int().min(1).max(240),
  })
  .strict();
const workflowLink = z.object({ id, source: id, target: id }).strict();
const side = z.enum(['top', 'right', 'bottom', 'left']).nullable();
const canvasElement = z
  .object({
    id,
    kind: z.enum(['conversation', 'project', 'note', 'group']),
    refId: id.nullable(),
    content: z.string().max(50_000),
    color: z.enum(['amber', 'green', 'blue', 'rose', 'violet']).nullable(),
    x: coordinate,
    y: coordinate,
    w: z.number().min(20).max(20_000),
    h: z.number().min(20).max(20_000),
    z: z.number().int(),
    parentId: id.nullable(),
  })
  .strict();
const canvasEdge = z.object({ id, source: id, target: id, sourceSide: side, targetSide: side, label: z.string().max(200) }).strict();

export const settingsSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']),
  editor: z.enum(['vscode', 'cursor', 'system']),
  defaultPermissionMode: permissionMode,
  dockOpen: z.boolean(),
  sidebarWidth: z.number().int().min(200).max(420),
  /** Only icons show. */
  sidebarCollapsed: z.boolean(),
  savedPrompts: z.array(z.object({ id: z.string().min(1).max(64), title: z.string().trim().min(1).max(100), text: z.string().min(1).max(20_000) }).strict()).max(200),
  dockWidth: z.number().int().min(260).max(1200),
  checkUpdates: z.boolean(),
  defaultProvider: providerId,
});

export const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('project'), projectId: id }),
  z.object({ kind: z.literal('unassigned') }),
  z.object({ kind: z.literal('trash') }),
]);

export const ipcInputs = {
  'app.info': nothing,
  'app.openDataFolder': nothing,
  'app.openLicenses': nothing,
  'app.backup': nothing,
  'app.copyText': z.object({ text: z.string().min(1).max(100_000) }).strict(),
  /** Programs agents left running in the background. */
  'programs.list': nothing,
  'programs.stop': z.object({ id: z.string().regex(/^\d{1,10}-\d{1,20}$/) }).strict(),
  'programs.stopAll': nothing,
  'updates.state': nothing,
  'updates.check': nothing,
  'updates.download': nothing,
  'updates.install': nothing,

  'settings.get': nothing,
  'settings.update': settingsSchema.partial().strict(),

  'activity.list': z.object({ limit: z.number().int().min(1).max(500).default(100) }).strict(),

  'projects.list': nothing,
  'projects.pickFolder': nothing,
  /** Picks a folder, or takes the one dropped, and returns its project, linking it first if it is new. */
  'projects.linkFolder': z.object({ path: z.string().min(1).max(1024).optional() }).strict(),
  'projects.create': z.object({ name: title, rootPath: z.string().min(1).max(1024) }).strict(),
  'projects.update': z
    .object({ id, name: title.optional(), instructions: z.string().max(20000).optional() })
    .strict(),
  'projects.remove': z.object({ id }).strict(),
  'projects.touch': z.object({ id }).strict(),
  /** `path`: one of its other folders. */
  'projects.openFolder': z.object({ id, path: z.string().max(1024).optional() }).strict(),
  /** Asks the user for a folder. */
  'projects.addFolder': z.object({ id }).strict(),
  'projects.removeFolder': z.object({ id, path: z.string().min(1).max(1024) }).strict(),
  'projects.openInEditor': z.object({ id, relPath: z.string().max(1024).optional() }).strict(),
  'projects.gitStatus': z.object({ id }).strict(),
  'projects.listFiles': z.object({ id, relPath: z.string().max(1024).default('') }).strict(),

  'conversations.list': z.object({ scope: scopeSchema }).strict(),
  'conversations.get': z.object({ id }).strict(),
  'conversations.create': z
    .object({ projectId: id.nullable(), title: title.optional(), /** Otherwise the AI for new conversations. */ providerId: providerId.optional() })
    .strict(),
  'conversations.rename': z.object({ id, title }).strict(),
  'conversations.setPinned': z.object({ id, pinned: z.boolean() }).strict(),
  'conversations.setPermissionMode': z
    .object({ id, permissionMode })
    .strict(),
  'conversations.move': z.object({ id, projectId: id.nullable() }).strict(),
  'conversations.trash': z.object({ id }).strict(),
  'conversations.restore': z.object({ id }).strict(),
  'conversations.purge': z.object({ id }).strict(),
  'conversations.messages': z.object({ id }).strict(),
  'conversations.send': z
    .object({ id, content: z.string().trim().max(100000), attachments: z.array(id).max(MAX_ATTACHMENTS).default([]) })
    .strict()
    .refine((m) => m.content !== '' || m.attachments.length > 0, 'Write a message first'),
  /** Asks the user for a folder, and puts a conversation without a project into the project of that folder. */
  'conversations.useFolder': z.object({ id, path: z.string().min(1).max(1024).optional() }).strict(),
  /** Picks a folder this conversation needs, besides the one it works in, or takes the one dropped. */
  'conversations.addFolder': z.object({ id, path: z.string().min(1).max(1024).optional() }).strict(),
  'conversations.removeFolder': z.object({ id, path: z.string().min(1).max(1024) }).strict(),
  /** Saves the conversation where the user chooses. content: the Markdown, or for a PDF the page to print. */
  'conversations.export': z.object({ id, format: z.enum(['markdown', 'pdf']), content: z.string().max(50_000_000) }).strict(),
  'conversations.showExport': nothing,
  'attachments.pick': z.object({ id }).strict(),
  'attachments.add': z.object({ id, name: z.string().min(1).max(500), data: z.instanceof(Uint8Array).refine((d) => d.byteLength <= MAX_ATTACHMENT_BYTES, 'That file is too large.') }).strict(),
  'attachments.preview': z.object({ id, attachmentId: id }).strict(),
  'attachments.open': z.object({ id, attachmentId: id }).strict(),
  'attachments.remove': z.object({ id, attachmentId: id }).strict(),

  /** Only the newest messages, for cards on a canvas. */
  'conversations.tail': z.object({ id, count: z.number().int().min(1).max(20) }).strict(),
  'conversations.stop': z.object({ id }).strict(),
  /** accountId null: the provider's default account. */
  'conversations.setAccount': z.object({ id, providerId, accountId: id.nullable() }).strict(),
  'conversations.setModel': z.object({ id, model: z.string().regex(/^[A-Za-z0-9][\w.:[\]-]{0,99}$/, 'That model name is not valid.').nullable() }).strict(),
  'conversations.setEffort': z.object({ id, effort: effort.nullable() }).strict(),
  /** Asks the provider what fills the model's memory. Takes seconds and costs nothing. */
  'conversations.context': z.object({ id }).strict(),
  /** Replaces the earlier conversation, in the model's memory, with a summary of it. */
  'conversations.compact': z.object({ id }).strict(),

  'conversations.resumeAtReset': z.object({ id }).strict(),
  'conversations.cancelResume': z.object({ id }).strict(),

  'conversations.createCopy': z.object({ id }).strict(),
  'conversations.copyStatus': z.object({ id }).strict(),
  'conversations.bringInCopy': z.object({ id }).strict(),
  'conversations.discardCopy': z.object({ id }).strict(),
  'conversations.toggleUndo': z.object({ messageId: id }).strict(),

  'files.list': z.object({ target, relPath: z.string().max(4096) }).strict(),
  'files.read': z.object({ target, relPath: path }).strict(),
  'files.edit': z.object({ target, relPath: path }).strict(),
  /** Shows a file or folder in File Explorer. An empty path is the folder itself. */
  'files.reveal': z.object({ target, relPath: z.string().max(4096) }).strict(),
  'files.fullPath': z.object({ target, relPath: z.string().max(4096) }).strict(),
  /** Go to file: paths that match what was typed. */
  'files.find': z.object({ target, query: z.string().max(200) }).strict(),
  /** Lines in the files that contain the text. */
  'files.search': z.object({ target, query: z.string().trim().min(2, 'Type at least two letters').max(200) }).strict(),
  'git.changes': z.object({ target }).strict(),
  'git.diff': z.object({ target, path, staged: z.boolean() }).strict(),
  /** paths: null means every change. */
  'git.stage': z.object({ target, paths: z.array(path).min(1).max(2000).nullable() }).strict(),
  'git.unstage': z.object({ target, paths: z.array(path).min(1).max(2000).nullable() }).strict(),
  'git.commit': z.object({ target, message: z.string().trim().min(1, 'Write a commit message first').max(20_000) }).strict(),

  'terminals.list': nothing,
  'terminals.shells': nothing,
  'terminals.create': z.object({ target: target.nullable(), shell: shell.nullable(), cols, rows }).strict(),
  'terminals.attach': z.object({ id }).strict(),
  'terminals.write': z.object({ id, data: z.string().max(5_000_000) }).strict(),
  'terminals.drawn': z.object({ id, count: z.number().int().min(0).max(100_000_000) }).strict(),
  'terminals.resize': z.object({ id, cols, rows }).strict(),
  'terminals.isBusy': z.object({ id }).strict(),
  'terminals.close': z.object({ id }).strict(),

  'browser.state': nothing,
  'browser.open': z.object({ address: z.string().max(8192) }).strict(),
  'browser.go': z.object({ id, address: z.string().max(8192) }).strict(),
  'browser.select': z.object({ id }).strict(),
  'browser.close': z.object({ id }).strict(),
  'browser.act': z.object({ id, action: z.enum(['back', 'forward', 'reload', 'stop', 'inspect', 'external']) }).strict(),
  'browser.place': z.object({ spot: z.object({ x: pixels, y: pixels, width: pixels.min(0), height: pixels.min(0) }).strict().nullable() }).strict(),

  'workflows.list': nothing,
  'workflows.create': z.object({ name: title, projectId: id.nullable(), template: z.enum(['empty', 'feature']) }).strict(),
  'workflows.update': z.object({ id, name: title.optional(), projectId: id.nullable().optional() }).strict(),
  'workflows.remove': z.object({ id }).strict(),
  'workflows.open': z.object({ id }).strict(),
  'workflows.save': z.object({ id, steps: z.array(workflowStep).max(60), links: z.array(workflowLink).max(400) }).strict(),
  'workflows.start': z.object({ id, input: z.string().trim().max(20_000) }).strict(),
  'workflows.runs': z.object({ id }).strict(),
  'workflows.run': z.object({ runId: id }).strict(),
  'workflows.stop': z.object({ runId: id }).strict(),
  'workflows.resume': z.object({ runId: id }).strict(),
  'workflows.questions': nothing,
  'workflows.answer': z.object({ runId: id, stepId: id, decision: z.enum(['approve', 'rework', 'stop']), note: z.string().max(4000) }).strict(),

  'canvases.list': nothing,
  'canvases.create': z.object({ name: title, projectId: id.nullable() }).strict(),
  'canvases.rename': z.object({ id, name: title }).strict(),
  'canvases.remove': z.object({ id }).strict(),
  'canvases.open': z.object({ id }).strict(),
  'canvases.save': z.object({ id, elements: z.array(canvasElement).max(5000), edges: z.array(canvasEdge).max(10_000) }).strict(),
  'canvases.saveViewport': z.object({ id, x: coordinate, y: coordinate, zoom: z.number().min(0.01).max(10) }).strict(),

  'agents.list': nothing,
  'tasks.list': nothing,
  'approvals.list': nothing,
  'approvals.answer': z.object({ id, decision: z.enum(['allow', 'always', 'deny']), note: z.string().max(2000).default('') }).strict(),

  'providers.list': nothing,
  'providers.refresh': nothing,
  'accounts.add': z.object({ providerId, label: accountLabel }).strict(),
  'accounts.rename': z.object({ id, label: accountLabel }).strict(),
  'accounts.setDefault': z.object({ id }).strict(),
  'accounts.setAutoSwitch': z.object({ id, enabled: z.boolean() }).strict(),
  'accounts.remove': z.object({ id }).strict(),
  'accounts.signIn': z.object({ id, method: z.enum(['browser', 'terminal']) }).strict(),
  'accounts.reopenSignInPage': z.object({ id }).strict(),
  'accounts.cancelSignIn': z.object({ id }).strict(),
  'accounts.signOut': z.object({ id }).strict(),

  'search.query': z.object({ text: z.string().max(200), limit: z.number().int().min(1).max(50).default(20) }).strict(),
} as const;

export type IpcChannel = keyof typeof ipcInputs;
export type IpcInput<C extends IpcChannel> = z.input<(typeof ipcInputs)[C]>;
export type IpcParsed<C extends IpcChannel> = z.output<(typeof ipcInputs)[C]>;

export interface IpcOutputs {
  'app.info': AppInfo;
  'app.openDataFolder': void;
  'app.openLicenses': void;
  'app.backup': { at: number };
  'app.copyText': void;
  'programs.list': RunningProgram[];
  'programs.stop': void;
  'programs.stopAll': void;
  'updates.state': UpdateState;
  'updates.check': UpdateState;
  'updates.download': void;
  'updates.install': void;
  'settings.get': Settings;
  'settings.update': Settings;
  'activity.list': ActivityEntry[];
  'projects.list': Project[];
  'projects.pickFolder': { path: string; suggestedName: string } | null;
  'projects.linkFolder': { project: Project; isNew: boolean } | null;
  'projects.create': Project;
  'projects.update': Project;
  'projects.remove': void;
  'projects.touch': void;
  'projects.openFolder': void;
  'projects.addFolder': Project | null;
  'projects.removeFolder': Project;
  'projects.openInEditor': void;
  'projects.gitStatus': GitStatus;
  'projects.listFiles': FileEntry[];
  'conversations.list': Conversation[];
  'conversations.get': Conversation;
  'conversations.create': Conversation;
  'conversations.rename': Conversation;
  'conversations.setPinned': Conversation;
  'conversations.setPermissionMode': Conversation;
  'conversations.move': Conversation;
  'conversations.trash': Conversation;
  'conversations.restore': Conversation;
  'conversations.purge': void;
  'conversations.messages': Message[];
  'conversations.send': { message: Message; reply: Message };
  'conversations.useFolder': Conversation | null;
  'conversations.addFolder': Conversation | null;
  'conversations.removeFolder': Conversation;
  /** Where it was saved, or null if the user cancelled. */
  'conversations.export': string | null;
  'conversations.showExport': void;
  'attachments.pick': Attachment[];
  'attachments.add': Attachment;
  'attachments.preview': string | null;
  'attachments.open': void;
  'attachments.remove': void;
  'conversations.tail': Message[];
  'conversations.stop': void;
  'conversations.setAccount': Conversation;
  'conversations.setModel': Conversation;
  'conversations.setEffort': Conversation;
  'conversations.context': ContextReport;
  'conversations.compact': Conversation;
  'conversations.resumeAtReset': Conversation;
  'conversations.cancelResume': Conversation;
  'conversations.createCopy': Conversation;
  'conversations.copyStatus': CopyStatus;
  'conversations.bringInCopy': { files: number };
  'conversations.discardCopy': Conversation;
  'conversations.toggleUndo': Message;
  'files.list': FileEntry[];
  'files.read': FileContent;
  'files.edit': void;
  'files.reveal': void;
  'files.fullPath': string;
  'files.find': string[];
  'files.search': { hits: TextHit[]; truncated: boolean };
  'git.changes': GitChanges;
  'git.diff': { text: string; truncated: boolean };
  'git.stage': GitChanges;
  'git.unstage': GitChanges;
  'git.commit': GitChanges;
  'terminals.list': TerminalInfo[];
  'terminals.shells': { id: ShellId; name: string }[];
  'terminals.create': TerminalInfo;
  'terminals.attach': { data: string; end: number };
  'terminals.write': void;
  'terminals.drawn': void;
  'terminals.resize': void;
  'terminals.isBusy': boolean;
  'terminals.close': void;
  'browser.state': BrowserState;
  'browser.open': BrowserState;
  'browser.go': void;
  'browser.select': void;
  'browser.close': void;
  'browser.act': void;
  'browser.place': void;
  'workflows.list': WorkflowSummary[];
  'workflows.create': Workflow;
  'workflows.update': Workflow;
  'workflows.remove': void;
  'workflows.open': WorkflowDoc;
  'workflows.save': void;
  'workflows.start': WorkflowRun;
  'workflows.runs': WorkflowRun[];
  'workflows.run': WorkflowRunDoc;
  'workflows.stop': void;
  'workflows.resume': WorkflowRun;
  'workflows.questions': WorkflowQuestion[];
  'workflows.answer': void;
  'canvases.list': Canvas[];
  'canvases.create': Canvas;
  'canvases.rename': Canvas;
  'canvases.remove': void;
  'canvases.open': CanvasDoc;
  'canvases.save': void;
  'canvases.saveViewport': void;
  'agents.list': AgentInfo[];
  'tasks.list': AgentTask[];
  'approvals.list': Approval[];
  'approvals.answer': void;
  'providers.list': ProviderInfo[];
  'providers.refresh': ProviderInfo[];
  'accounts.add': Account;
  'accounts.rename': Account;
  'accounts.setDefault': Account;
  'accounts.setAutoSwitch': Account;
  'accounts.remove': void;
  'accounts.signIn': void;
  'accounts.reopenSignInPage': void;
  'accounts.cancelSignIn': void;
  'accounts.signOut': Account;
  'search.query': SearchHit[];
}

/** Every IPC result is wrapped, so errors arrive as data with a message meant for the user. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Events the main process pushes to the renderer. */
export interface IpcEvents {
  'activity.added': ActivityEntry;
  'theme.changed': { dark: boolean };
  'conversations.changed': { id: string };
  /** More text for a reply that is being written. */
  'run.text': { conversationId: string; messageId: string; /** Where in the reply this text belongs. */ offset: number; delta: string };
  /** A reply changed in some other way: a tool started, or it finished. Carries the whole message. */
  'run.message': Message;
  'approvals.changed': { conversationId: string };
  /** An agent started, stopped, or moved on to its next step. */
  'agents.changed': Record<string, never>;
  'tasks.changed': Record<string, never>;
  /** A program an agent left running was added, stopped, or ended by itself. */
  'programs.changed': Record<string, never>;
  /** The user clicked a notification. */
  'conversation.open': { id: string };
  'workflow.open': { id: string };
  /** A workflow was edited, or one of its runs moved on. */
  'workflows.changed': { workflowId: string; runId: string | null };
  /** offset: where this belongs in everything the terminal has printed. */
  'terminal.data': { id: string; offset: number; data: string };
  'terminals.changed': Record<string, never>;
  'browser.changed': BrowserState;
  'browser.notice': { message: string };
  'updates.changed': UpdateState;
  'accounts.changed': Record<string, never>;
  'signin.changed': SignInUpdate;
}
export type IpcEventName = keyof IpcEvents;
