// The contract every AI provider adapter implements. The rest of the app only knows these types,
// so adding a provider means adding one folder here and one line in registry.ts.
import type { ApprovalAnswer } from '../services/approvals';
import type { BridgeLink } from '../services/bridge';
import type { AccountStatus, ContextReport, Effort, Installation, ModelOption, PermissionMode, ProviderId, RunError, ToolUse, UsageWindow } from '@shared/types';

/** What an adapter needs to act as one account. It holds a folder path, never a credential. */
export interface AccountContext {
  id: string;
  kind: 'system' | 'profile';
  /** Separate config folder for this account, or null for the sign-in the user's own terminal uses. */
  configDir: string | null;
}

export interface AccountCheck {
  status: AccountStatus;
  detail: string | null;
  identity: string | null;
  plan: string | null;
  signInEndsAt: number | null;
}

export interface RunRequest {
  prompt: string;
  cwd: string;
  /** Files the user added to this message. */
  attachments: { path: string; /** Its type, if it is a picture the model can look at. */ picture: string | null }[];
  /** More folders of the project. The permission setting applies to them as it does to cwd. */
  folders: string[];
  /** Folders outside the project that may be read without asking. Changing something there is always asked about. */
  readable: string[];
  account: AccountContext;
  /** Continue this provider session, or null to start a new one. */
  resumeSessionId: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  /** The project's standing instructions. */
  instructions: string | null;
  /** How the agent asks the user for permission and hands out tasks. Without it, anything that would ask is refused. */
  bridge: BridgeLink | null;
  /** Asks the user about one action. For providers that ask directly instead of through the bridge. */
  approve: ((tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<ApprovalAnswer>) | null;
}

/** The one vocabulary all providers are translated into. */
export type RunEvent =
  | { type: 'session'; sessionId: string; model: string | null }
  | { type: 'text'; delta: string }
  | { type: 'tool-start'; tool: ToolUse }
  | { type: 'tool-end'; id: string; state: ToolUse['state'] }
  | { type: 'usage'; windows: UsageWindow[]; limited: boolean; resetsAt: number | null };

export interface RunOutcome {
  status: 'complete' | 'stopped' | 'failed';
  error: RunError | null;
  /** The provider's final answer, used when nothing was streamed. */
  finalText: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Tool calls the provider refused because of the permission mode. */
  deniedToolIds: string[];
  /** How full the model's memory is now, if the provider said so. */
  context: { used: number; size: number; /** What fills it, if that is only known right now. */ parts?: ContextReport['parts'] } | null;
  /** After COMPACT: whether the provider did summarize the conversation. */
  compacted: boolean;
  /** The model that answered, if the provider used another one than it was asked for. */
  otherModel?: string;
}

/** The prompt that makes a provider replace the conversation in its memory with a summary. Every provider knows it by this name. */
export const COMPACT = '/compact';

/** A program the agent started in the background that is still running after its reply. */
export interface LeftProgram {
  pid: number;
  /** With the pid, tells it apart from a later process that got the same number. */
  started: number;
  name: string;
  /** The command the agent ran. */
  command: string;
  /** What the agent said it was for, if it said. */
  description: string | null;
}

export interface RunHandle {
  finished: Promise<RunOutcome>;
  /** Programs it left running in the background. Known a moment after `finished`. */
  leftRunning?: Promise<LeftProgram[]>;
  cancel(): void;
  /** Ends the process at once and waits for it. Used when the app quits. */
  killNow(): void;
}

export interface SignInHandle {
  /** Resolves when the provider's sign-in ends: true if it reported success. */
  finished: Promise<{ ok: boolean; message: string | null }>;
  cancel(): void;
}

export interface ProviderAdapter {
  id: ProviderId;
  name: string;
  readonly models: ModelOption[];
  /** Calls back when `models` changed. */
  onModels?(listener: () => void): void;
  /** Gives up on Smurfy's tools after a few minutes without a sign of life. */
  impatient?: boolean;
  detect(force?: boolean): Promise<Installation>;
  checkAccount(account: AccountContext): Promise<AccountCheck>;
  /**
   * Runs the provider's own sign-in. `onPage` receives the provider's sign-in page, if it names one, and whether Smurfy
   * should open it because the provider doesn't open it by itself.
   */
  signIn(account: AccountContext, onPage: (url: string, open?: boolean) => void): Promise<SignInHandle>;
  /** Same sign-in, in a visible terminal window, for when the browser can't finish by itself. */
  signInWithTerminal(account: AccountContext): Promise<void>;
  signOut(account: AccountContext): Promise<void>;
  run(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle>;
  /**
   * What fills the model's memory in a session that exists. Sends nothing to a model, so it costs nothing.
   * Missing if the provider can only tell right after a reply; then it is in the outcome.
   */
  context?(request: Omit<RunRequest, 'prompt' | 'attachments' | 'bridge' | 'approve'> & { resumeSessionId: string }): Promise<ContextReport>;
}
