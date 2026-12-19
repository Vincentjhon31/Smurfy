// Finds the user's own Claude Code program and prepares the environment it runs in.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { Effort, ModelOption, PermissionMode } from '@shared/types';
import type { AccountContext, RunRequest } from '../types';

/** A program and the arguments that always come first. Tests use this to run a stand-in script. */
export interface Command {
  file: string;
  prefixArgs: string[];
}

/** Older versions lack --permission-prompts, which read-only and edit modes rely on. */
export const MINIMUM_VERSION = '2.1.259';

const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';

export function findClaude(env: NodeJS.ProcessEnv = process.env): Command | null {
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  const folders = path.split(delimiter).filter((f) => f && isAbsolute(f)); // never the current folder
  const candidates = [
    ...folders.map((f) => join(f, exe)),
    join(homedir(), '.local', 'bin', exe),
    // An npm install puts a .cmd launcher on PATH. The real program sits in the package.
    ...(env.APPDATA ? [join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe)] : []),
  ];
  const found = candidates.find((c) => existsSync(c));
  return found ? { file: found, prefixArgs: [] } : null;
}

/**
 * The environment for one account. Inherited ANTHROPIC_* and CLAUDE* variables are removed:
 * an API key or token in the environment outranks a sign-in, so it would silently replace the chosen account.
 */
export function claudeEnv(account: AccountContext, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (/^(ANTHROPIC_|CLAUDE)/i.test(key) && key.toUpperCase() !== 'CLAUDE_CODE_GIT_BASH_PATH') continue;
    env[key] = value;
  }
  if (account.configDir) env.CLAUDE_CONFIG_DIR = account.configDir;
  // The system account means "whatever my terminal uses", including a config folder the user set themselves.
  else if (base.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = base.CLAUDE_CONFIG_DIR;
  return env;
}

const permissionArgs: Record<PermissionMode, string[]> = {
  // Only tools that read exist in the session, and no other MCP servers load, so the model has nothing to change files with.
  'read-only': ['--tools', 'Read,Glob,Grep,WebFetch,WebSearch', '--strict-mcp-config', '--permission-mode', 'manual'],
  'ask-first': ['--permission-mode', 'manual'],
  // Claude Code also lets commands through that only read, or only write inside the folder. It asks about others.
  'edit-files': ['--permission-mode', 'acceptEdits'],
  // Claude Code's own safety check looks at what isn't plainly harmless, and refuses what is risky. Models without that
  // check fall back to asking about everything.
  auto: ['--permission-mode', 'auto'],
};

const TOKEN = 'SMURFY_BRIDGE_TOKEN';

/** Questions go to Smurfy's bridge. The token stays off the command line, where other programs could read it. */
function bridgeArgs(bridge: RunRequest['bridge']): string[] {
  if (!bridge) return ['--permission-prompts', 'none'];
  const config = { mcpServers: { smurfy: { type: 'http', url: bridge.url, headers: { Authorization: `Bearer \${${TOKEN}}` } } } };
  return [
    '--mcp-config',
    JSON.stringify(config),
    '--permission-prompt-tool',
    'mcp__smurfy__approve',
  ];
}

/** Extra environment for a run with a bridge. A person may take hours to answer, so no waiting limit applies. */
export function bridgeEnv(bridge: RunRequest['bridge']): NodeJS.ProcessEnv {
  return bridge ? { [TOKEN]: bridge.token, MCP_TOOL_TIMEOUT: String(7 * 24 * 3600 * 1000), CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0' } : {};
}

const EFFORT_LEVELS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'] satisfies Effort[];
const isEffort = (v: unknown): v is Effort => EFFORT_LEVELS.includes(v as string);

/** A full path the way Claude Code's permission rules write it: C:\\Users\\me is //c/Users/me */
export const rulePath = (path: string): string => `//${path.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase()).replaceAll('\\', '/').replace(/^\/+/, '')}`;

/** The message with its files. Claude Code puts a file written as @"path" in front of the model by itself, pictures included. */
export function withAttachments(request: Pick<RunRequest, 'prompt' | 'attachments'>): string {
  if (request.attachments.length === 0) return request.prompt;
  return `${request.prompt || 'Look at what I attached.'}\n\nAttached by the user:\n${request.attachments.map((a) => `- @"${a.path}"`).join('\n')}`;
}

/** What decides how a session continues, and so whether the provider can reuse what it already read. */
function sessionArgs(request: Pick<RunRequest, 'permissionMode' | 'model' | 'effort' | 'resumeSessionId' | 'instructions' | 'folders' | 'readable'>, ownTools: string[] = []): string[] {
  const allowed = [
    ...request.readable.map((folder) => `Read(${rulePath(folder)}/**)`),
    // Smurfy asks the user itself before a task starts, so Claude Code needn't ask as well.
    ...ownTools.map((n) => `mcp__smurfy__${n}`),
  ];
  return [
    ...permissionArgs[request.permissionMode],
    ...(request.folders.length > 0 ? ['--add-dir', ...request.folders] : []),
    ...(allowed.length > 0 ? ['--allowedTools', ...allowed] : []),
    ...(request.model ? ['--model', request.model] : []),
    ...(isEffort(request.effort) ? ['--effort', request.effort] : []),
    ...(request.resumeSessionId ? ['--resume', request.resumeSessionId] : []),
    ...(request.instructions?.trim() ? ['--append-system-prompt', request.instructions.trim()] : []),
  ];
}

/** The prompt is not here: it goes in on stdin, so its length and characters never matter. */
export function runArgs(request: RunRequest): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...sessionArgs(request, request.bridge?.toolNames),
    ...bridgeArgs(request.bridge),
  ];
}

/** For asking Claude Code about itself. No message is sent, so nothing is used of the plan, and nothing is saved. */
const ASKING = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-prompts', 'none'];
export const modelArgs = (): string[] => [...ASKING, '--strict-mcp-config', '--setting-sources', ''];
export const contextArgs = (request: Parameters<typeof sessionArgs>[0]): string[] => [...ASKING, ...sessionArgs(request)];

/** The models Claude Code offers, from its own answer. Null if the answer isn't understood. */
export function readModels(answer: Record<string, unknown>): ModelOption[] | null {
  if (!Array.isArray(answer.models)) return null;
  const models = (answer.models as Record<string, unknown>[]).flatMap((m): ModelOption[] => {
    // "default" is Smurfy's "Default model".
    if (typeof m.value !== 'string' || typeof m.displayName !== 'string' || m.value === 'default') return [];
    const efforts = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter(isEffort) : [];
    return [{ id: m.value, label: m.displayName, ...(typeof m.description === 'string' && m.description ? { detail: m.description } : {}), ...(m.overflow === true ? { older: true } : {}), efforts }];
  });
  return models.length > 0 ? models : null;
}

export function parseVersion(output: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null;
}

export function isOlder(version: string, than: string): boolean {
  const a = version.split('.').map(Number);
  const b = than.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/** Finds the sign-in page in what `claude auth login` prints. Only Anthropic's own sites are accepted. */
export function findSignInPage(output: string): string | null {
  for (const match of output.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    try {
      const { hostname } = new URL(match[0]);
      if (/(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(hostname)) return match[0];
    } catch {
      // Not a complete URL yet.
    }
  }
  return null;
}
