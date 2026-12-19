// Types shared by the main process and the renderer. Plain data only: everything here crosses IPC.

export type ThemePreference = 'system' | 'light' | 'dark';
export type EditorChoice = 'vscode' | 'cursor' | 'system';
export type PermissionMode = 'read-only' | 'ask-first' | 'edit-files' | 'auto';

/**
 * Auto relies on the safety check of Claude Code. Copilot has none, so there it would mean "allow everything".
 * ChatGPT only talks in Smurfy: it has no tools that change anything, which is Read only.
 */
export const modeFor = (providerId: string, mode: PermissionMode): PermissionMode =>
  providerId === 'codex' ? 'read-only' : mode === 'auto' && providerId !== 'claude-code' ? 'edit-files' : mode;

/** How long a model thinks, from least to most. Each model has its own selection of these. */
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export type MessageRole = 'user' | 'assistant' | 'notice';
export type MessageStatus = 'complete' | 'streaming' | 'stopped' | 'failed';
export type ConversationStatus = 'idle' | 'working' | 'failed' | 'stopped';

export interface Settings {
  theme: ThemePreference;
  editor: EditorChoice;
  defaultPermissionMode: PermissionMode;
  dockOpen: boolean;
  sidebarWidth: number;
  /** Only icons show. */
  sidebarCollapsed: boolean;
  /** Messages the user writes often, to put in the message box with a click. */
  savedPrompts: SavedPrompt[];
  dockWidth: number;
  /** Looks for a new version by itself. */
  checkUpdates: boolean;
  /** New conversations and workflow steps use this one, unless they say otherwise. */
  defaultProvider: ProviderId;
}

export interface SavedPrompt {
  id: string;
  title: string;
  text: string;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  dataFolder: string;
  databaseFile: string;
  schemaVersion: string;
  editorsAvailable: EditorChoice[];
  lastBackupAt: number | null;
}

export interface UpdateState {
  /** off: this copy was built without an update address. ready: downloaded and checked. */
  phase: 'off' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error';
  version: string | null;
  notes: string | null;
  percent: number;
  message: string | null;
  checkedAt: number | null;
}

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  instructions: string;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number | null;
  /** More folders that belong to the project, besides the one it works in. */
  folders: string[];
  conversationCount: number;
  folderExists: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  changedFiles: number;
  ahead: number;
  behind: number;
  error?: string;
}

export interface FileEntry {
  name: string;
  relPath: string;
  kind: 'file' | 'dir';
  size: number | null;
}

export interface Conversation {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  providerId: string;
  accountId: string | null;
  model: string | null;
  /** null: the model's own default. */
  effort: Effort | null;
  permissionMode: PermissionMode;
  status: ConversationStatus;
  providerSessionId: string | null;
  sessionAccountId: string | null;
  sessionCwd: string | null;
  /** How full the model's memory was after the last reply, in tokens. Belongs to sessionAccountId. */
  contextUsed: number | null;
  contextSize: number | null;
  /** When Smurfy continues this conversation by itself, after a limit resets. */
  resumeAt: number | null;
  /** Set while the conversation works in its own copy of the project. */
  copyBranch: string | null;
  copyPrefix: string | null;
  copyBase: string | null;
  pinned: boolean;
  /** Folders added to this conversation only. One inside its working folder just tells the agent that it is needed. */
  folders: string[];
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessagePreview: string | null;
}

/** One line that contains what was searched for. */
export interface TextHit {
  relPath: string;
  line: number;
  text: string;
}

/** A program an agent started in the background, still running after its reply ended. */
export interface RunningProgram {
  id: string;
  conversationId: string;
  conversationTitle: string;
  /** What the agent said it was for, if it said. */
  description: string | null;
  command: string;
  name: string;
  /** When its reply ended. */
  since: number;
}

export interface ToolUse {
  id: string;
  name: string;
  /** What it acted on, in a few words: a file path, a search, a command. */
  summary: string;
  /** The file an edit tool writes to. */
  path?: string;
  state: 'running' | 'done' | 'failed' | 'denied' | 'interrupted';
}

/** Files a run changed, relative to its folder. Lists are cut at 200 names; `total` is the real number. */
export interface FileChanges {
  added: string[];
  modified: string[];
  deleted: string[];
  total: number;
  incomplete: boolean;
}

/** A photo or file added to a message. Smurfy keeps its own copy. */
export interface Attachment {
  id: string;
  name: string;
  size: number;
  /** The AI can look at it as a picture. */
  picture: boolean;
}
export const MAX_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

export interface MessageMeta {
  attachments?: Attachment[];
  /** From sending the message to the end of the reply. */
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  tools?: ToolUse[];
  error?: RunError;
  changes?: FileChanges;
  /** On a note about an account change: what the next session is told about unfinished work. */
  brief?: string;
  /** Sent by Smurfy itself, not written by the user. */
  auto?: boolean;
  undo?: UndoInfo;
  /** On a note: what the agent is told about it with the next message. */
  tell?: string;
}

/** Snapshots of the folder before and after a reply. */
export interface UndoInfo {
  root: string;
  before: string;
  after: string;
  undone: boolean;
  until: number;
}

export interface CopyStatus {
  branch: string;
  folder: string;
  added: string[];
  modified: string[];
  deleted: string[];
}

/** A question only the user may answer. */
export interface Approval {
  id: string;
  conversationId: string;
  conversationTitle: string;
  kind: 'tool' | 'task';
  tool: string;
  question: string;
  /** Exactly what would happen: the command, the new text, the instructions. */
  detail: string;
  canRemember: boolean;
  createdAt: number;
}
export type ApprovalDecision = 'allow' | 'always' | 'deny';

export type AgentState = 'idle' | 'initializing' | 'working' | 'waiting' | 'completed' | 'failed' | 'paused';

export interface AgentInfo {
  conversationId: string;
  title: string;
  projectName: string | null;
  state: AgentState;
  /** What it is doing right now, or why it waits. */
  step: string | null;
  accountLabel: string | null;
  providerId: string;
  permissionMode: PermissionMode;
  copyBranch: string | null;
  /** The conversation that gave it its task. */
  parentId: string | null;
  updatedAt: number;
}

export type AgentTaskState = 'working' | 'waiting' | 'stopped' | 'done' | 'failed';

export interface AgentTask {
  id: string;
  fromConversationId: string;
  toConversationId: string;
  title: string;
  instructions: string;
  state: AgentTaskState;
  result: string | null;
  createdAt: number;
  finishedAt: number | null;
  deliveredAt: number | null;
}

/** Why a run failed. Only usage_limit may ever lead to changing accounts. */
export type RunErrorKind =
  | 'usage_limit'
  | 'rate_limited'
  | 'auth'
  | 'billing'
  | 'network'
  | 'server'
  | 'session_missing'
  | 'not_installed'
  | 'interrupted'
  | 'unknown';

export interface RunError {
  kind: RunErrorKind;
  /** What the provider said, word for word. */
  message: string;
  /** When a usage limit resets, if the provider said so. */
  resetsAt?: number | null;
}

export type ProviderId = 'claude-code' | 'copilot' | 'codex';

export interface Installation {
  state: 'ready' | 'missing' | 'broken';
  version: string | null;
  path: string | null;
  problem: string | null;
}

export interface UsageWindow {
  /** The provider's name for the window, such as five_hour or seven_day. */
  id: string;
  /** 0 to 1. */
  utilization: number;
  resetsAt: number | null;
}

export type AccountStatus = 'unknown' | 'connected' | 'signed-out' | 'error';

export interface Account {
  id: string;
  providerId: ProviderId;
  label: string;
  kind: 'system' | 'profile';
  isDefault: boolean;
  /** May hand work over to, and take it from, other accounts marked the same way when a plan limit is reached. */
  autoSwitch: boolean;
  status: AccountStatus;
  statusDetail: string | null;
  identity: string | null;
  plan: string | null;
  signInEndsAt: number | null;
  limitedUntil: number | null;
  usage: UsageWindow[];
  usageAt: number | null;
  lastCheckedAt: number | null;
  lastUsedAt: number | null;
}

export interface ModelOption {
  id: string;
  label: string;
  detail?: string;
  /** Replaced by a newer one, but still available. */
  older?: boolean;
  /** The efforts it knows. Empty: it has none to choose. Missing: not known. */
  efforts?: Effort[];
}

/** What fills the model's memory. */
export interface ContextReport {
  used: number;
  size: number;
  parts: { name: string; tokens: number; kind: 'used' | 'buffer' | 'free' }[];
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  installation: Installation;
  models: ModelOption[];
  accounts: Account[];
}

export interface SignInUpdate {
  accountId: string;
  phase: 'starting' | 'waiting' | 'finished' | 'failed' | 'cancelled';
  message: string | null;
  canReopenPage: boolean;
}

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  providerId: string | null;
  accountId: string | null;
  model: string | null;
  meta: MessageMeta;
  createdAt: number;
}

export interface SearchHit {
  kind: 'conversation' | 'project';
  id: string;
  conversationId: string | null;
  title: string;
  snippet: string;
  projectName: string | null;
  updatedAt: number;
}

export interface ActivityEntry {
  id: string;
  kind: string;
  message: string;
  projectId: string | null;
  conversationId: string | null;
  createdAt: number;
}

export type ConversationScope =
  | { kind: 'all' }
  | { kind: 'project'; projectId: string }
  | { kind: 'unassigned' }
  | { kind: 'trash' };

export interface Canvas {
  id: string;
  name: string;
  projectId: string | null;
  viewX: number;
  viewY: number;
  viewZoom: number;
  createdAt: number;
  updatedAt: number;
}

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasColor = 'amber' | 'green' | 'blue' | 'rose' | 'violet';
export type CanvasElementKind = 'conversation' | 'project' | 'note' | 'group';

export interface CanvasElement {
  id: string;
  kind: CanvasElementKind;
  refId: string | null;
  /** The text of a note, or the name of a group. */
  content: string;
  color: CanvasColor | null;
  /** Measured from the group's corner when inside a group. */
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  parentId: string | null;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  sourceSide: CanvasSide | null;
  targetSide: CanvasSide | null;
  label: string;
}

export interface CanvasDoc {
  canvas: Canvas;
  elements: CanvasElement[];
  edges: CanvasEdge[];
}

/** A project's folder, or a conversation's own copy of it. */
export interface WorkTarget {
  projectId: string;
  copyOf: string | null;
}

export type FileContent =
  | { kind: 'text'; size: number; text: string; truncated: boolean }
  | { kind: 'image'; size: number; dataUrl: string }
  | { kind: 'binary'; size: number };

export type GitChangeKind = 'new' | 'changed' | 'deleted' | 'renamed' | 'conflict';

export interface GitChange {
  path: string;
  /** The old name of a renamed file. */
  from: string | null;
  staged: GitChangeKind | null;
  unstaged: GitChangeKind | null;
  untracked: boolean;
}

export interface GitChanges {
  isRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitChange[];
}

export type ShellId = 'pwsh' | 'powershell' | 'cmd' | 'git-bash' | 'default';

export interface TerminalInfo {
  id: string;
  shell: ShellId;
  name: string;
  projectId: string | null;
  copyOf: string | null;
  cwd: string;
  /** null while it runs. */
  exitCode: number | null;
}

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  error: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BrowserState {
  tabs: BrowserTab[];
  activeId: string | null;
}

export type WorkflowStepKind = 'agent' | 'command' | 'approval';

/** What must be true before the next step may start. */
export type StepCheck =
  /** The agent says so itself, with a tool made for it. */
  | { type: 'confirmed' }
  | { type: 'changes' }
  | { type: 'contains'; text: string }
  | { type: 'file'; path: string }
  | { type: 'approval' };

export interface StepFailure {
  /** Tried again this often, with the reason, before `then` happens. */
  retries: number;
  then: 'stop' | 'continue' | 'back';
  /** The earlier step that gets the work back. */
  backTo: string | null;
  backTimes: number;
}

export interface WorkflowStep {
  id: string;
  kind: WorkflowStepKind;
  title: string;
  x: number;
  y: number;
  /** An agent's task, a command line, or the question to the user. */
  instructions: string;
  permissionMode: PermissionMode;
  model: string | null;
  effort: Effort | null;
  /** null: the default one. An account of its own decides it as well. */
  providerId: ProviderId | null;
  accountId: string | null;
  checks: StepCheck[];
  onFail: StepFailure;
  /** Waits for the user's yes before it starts. */
  askFirst: boolean;
  timeoutMinutes: number;
}

export interface WorkflowLink {
  id: string;
  source: string;
  target: string;
}

export interface Workflow {
  id: string;
  name: string;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowDoc {
  workflow: Workflow;
  steps: WorkflowStep[];
  links: WorkflowLink[];
}

export type WorkflowRunState = 'running' | 'done' | 'failed' | 'stopped';

export interface WorkflowRun {
  id: string;
  workflowId: string;
  projectId: string | null;
  input: string;
  state: WorkflowRunState;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}

export type WorkflowStepState = 'pending' | 'asking' | 'running' | 'limit' | 'review' | 'done' | 'ignored' | 'failed' | 'returning' | 'stopped';

export interface WorkflowRunStep {
  stepId: string;
  state: WorkflowStepState;
  attempts: number;
  sentBack: number;
  conversationId: string | null;
  output: string | null;
  note: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

/** A run with the workflow as it was when the run started. */
export interface WorkflowRunDoc {
  run: WorkflowRun;
  steps: WorkflowStep[];
  links: WorkflowLink[];
  states: WorkflowRunStep[];
}

export interface WorkflowSummary extends Workflow {
  stepCount: number;
  lastRun: WorkflowRun | null;
}

export type StepAnswer = 'approve' | 'rework' | 'stop';

export interface WorkflowQuestion {
  runId: string;
  stepId: string;
  workflowId: string;
  workflowName: string;
  stepTitle: string;
  kind: 'start' | 'review';
  question: string;
  detail: string;
  canSendBack: boolean;
  createdAt: number;
}
