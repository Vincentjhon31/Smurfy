// Finds OpenAI's Codex program and prepares how it is started. Smurfy uses it only to talk with ChatGPT: with a ChatGPT
// sign-in, Codex answers through the user's own ChatGPT plan. It is started as its app server, the official way for other
// programs (such as OpenAI's own VS Code extension) to use it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { EFFORTS, type Effort, type ModelOption, type UsageWindow } from '@shared/types';
import { onPath } from '../../services/programs';
import type { Command } from '../claude-code/command';
import type { AccountContext } from '../types';

/** The first version Smurfy was tested with. Its app server is marked experimental and may change. */
export const MINIMUM_VERSION = '0.179.0';

export function findCodex(env: NodeJS.ProcessEnv = process.env): Command | null {
  if (process.platform !== 'win32') {
    const file = onPath('codex', env);
    return file ? { file, prefixArgs: [] } : null;
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  // An npm install puts a script on PATH. The real program sits in the package for this kind of computer.
  const inPackage = env.APPDATA ? join(env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${arch}`, 'vendor', triple, 'bin', 'codex.exe') : null;
  const file = onPath('codex.exe', env) ?? (inPackage && existsSync(inPackage) ? inPackage : null) ?? inEditor(env, arch);
  return file ? { file, prefixArgs: [] } : null;
}

/** OpenAI's VS Code extension brings its own copy. Its folder changes with every update, so it is only the last choice. */
function inEditor(env: NodeJS.ProcessEnv, arch: string): string | null {
  const folder = join(env.USERPROFILE ?? homedir(), '.vscode', 'extensions');
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  const versionOf = (name: string) => /^openai\.chatgpt-(\d+)\.(\d+)\.(\d+)-win32-(\w+)$/.exec(name);
  const found = names
    .map((name) => ({ name, v: versionOf(name) }))
    .filter((e) => e.v && e.v[4] === arch)
    .sort((a, b) => [1, 2, 3].map((i) => Number(b.v![i]) - Number(a.v![i])).find((d) => d !== 0) ?? 0);
  for (const { name } of found) {
    for (const bin of ['windows-x86_64', 'windows-aarch64']) {
      const file = join(folder, name, 'bin', bin, 'codex.exe');
      if (existsSync(file)) return file;
    }
  }
  return null;
}

/** A key in the environment could make Codex bill an API account instead of using the ChatGPT sign-in. */
const KEYS = /^(OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN)$/i;

/** The environment for one account. An added account has its own Codex folder; "This computer" uses the user's own. */
export function codexEnv(account: AccountContext, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (KEYS.test(key) || (account.configDir && /^CODEX_HOME$/i.test(key))) continue;
    env[key] = value;
  }
  if (account.configDir) env.CODEX_HOME = account.configDir;
  return env;
}

export const homeOf = (account: AccountContext, env: NodeJS.ProcessEnv = process.env) => account.configDir ?? env.CODEX_HOME ?? join(homedir(), '.codex');

/**
 * Everything that lets the model act on the computer or reach other services is switched off: running commands, code,
 * the browser, the computer itself, apps, plugins, hooks and helper agents. What is left is talking, pictures and the web.
 */
export const SWITCHED_OFF = [
  'shell_tool',
  'unified_exec',
  'code_mode_host',
  'computer_use',
  'browser_use',
  'browser_use_external',
  'in_app_browser',
  'apps',
  'plugins',
  'remote_plugin',
  'hooks',
  'goals',
  'memories',
  'image_generation',
  'view_image',
  'multi_agent',
  'sleep_tool',
  'tool_suggest',
  'pets',
  'skill_mcp_dependency_install',
  'workspace_dependencies',
];

export const serverArgs = (): string[] => ['app-server', ...SWITCHED_OFF.flatMap((f) => ['--disable', f])];

/** The tool servers in a Codex settings file. Smurfy switches each of them off for its own conversations. */
export function toolServers(configToml: string): string[] {
  const names = new Set<string>();
  let inTable = false;
  for (const raw of configToml.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const header = /^\[\s*(.+?)\s*\]$/.exec(line);
    if (header) {
      const key = header[1]!;
      inTable = key === 'mcp_servers';
      const named = /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([\w-]+))/.exec(key);
      if (named) names.add((named[1] ?? named[2] ?? named[3])!);
      continue;
    }
    // [mcp_servers] followed by name = { ... }
    const inline = inTable ? /^(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*=/.exec(line) : null;
    if (inline) names.add((inline[1] ?? inline[2] ?? inline[3])!);
    // mcp_servers.name.command = "..." at the top
    const dotted = /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\./.exec(line);
    if (dotted) names.add((dotted[1] ?? dotted[2] ?? dotted[3])!);
  }
  return [...names];
}

export function readToolServers(account: AccountContext): string[] {
  try {
    return toolServers(readFileSync(join(homeOf(account), 'config.toml'), 'utf8'));
  } catch {
    return [];
  }
}

/** Replaces Codex's own instructions, which are about writing code. */
export const CHAT_INSTRUCTIONS = [
  'You are ChatGPT, a helpful assistant made by OpenAI. You are talking with the user inside Smurfy, a desktop app.',
  'Help with questions, ideas, writing, explanations, planning and anything else the user asks. Answer clearly and to the point, and use Markdown when it helps.',
  "You can't run commands, open files or change anything on the user's computer here. If the user attaches files, their contents are in the message.",
  "When the user asks about current events or facts that may have changed, say that your information may be out of date. Never claim to have searched the web unless you really did.",
].join('\n');

/** Settings for every conversation: web search on, and the user's own tool servers off. */
export function threadConfig(account: AccountContext): Record<string, unknown> {
  const servers = readToolServers(account);
  return {
    web_search: 'live',
    ...(servers.length > 0 ? { mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])) } : {}),
  };
}

interface CodexModel {
  id?: unknown;
  displayName?: unknown;
  description?: unknown;
  hidden?: unknown;
  upgrade?: unknown;
  supportedReasoningEfforts?: { reasoningEffort?: unknown }[];
  isDefault?: unknown;
}

/** The models Codex offers, from its own list. Smurfy's efforts are the ones it knows; Codex's own extras are left out. */
export function readModels(data: unknown): ModelOption[] {
  const list = Array.isArray(data) ? (data as CodexModel[]) : [];
  return list
    .filter((m) => typeof m.id === 'string' && m.hidden !== true)
    .map((m) => {
      const efforts = (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort).filter((e): e is Effort => EFFORTS.includes(e as Effort));
      return {
        id: m.id as string,
        label: typeof m.displayName === 'string' ? m.displayName : (m.id as string),
        ...(typeof m.description === 'string' && m.description ? { detail: m.description } : {}),
        ...(typeof m.upgrade === 'string' && m.upgrade ? { older: true } : {}),
        efforts,
      };
    });
}

const PLANS: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' };

export function planName(planType: unknown): string | null {
  if (typeof planType !== 'string' || planType === 'unknown') return null;
  return PLANS[planType] ?? planType.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** A window's name, from its length. The usual ones get the names Claude uses, so they are shown the same way. */
export function windowId(minutes: unknown): string {
  if (minutes === 300) return 'five_hour';
  if (minutes === 10080) return 'seven_day';
  if (minutes === 43200) return 'thirty_day';
  return typeof minutes === 'number' ? (minutes % 1440 === 0 ? `${minutes / 1440}_day` : `${minutes}_minute`) : 'codex';
}

interface Window {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
}

/** How much of the plan is used, from Codex's rate limit report. Times come in seconds. */
export function readUsage(snapshot: unknown): { windows: UsageWindow[]; limited: boolean; resetsAt: number | null } {
  const s = (snapshot ?? {}) as { primary?: Window | null; secondary?: Window | null; rateLimitReachedType?: unknown };
  const windows: UsageWindow[] = [];
  for (const w of [s.primary, s.secondary]) {
    if (!w || typeof w.usedPercent !== 'number') continue;
    windows.push({ id: windowId(w.windowDurationMins), utilization: Math.min(1, Math.max(0, w.usedPercent / 100)), resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null });
  }
  const full = windows.filter((w) => w.utilization >= 1);
  const limited = (typeof s.rateLimitReachedType === 'string' && s.rateLimitReachedType.length > 0) || full.length > 0;
  const resetsAt = (full.length > 0 ? full : limited ? windows : []).map((w) => w.resetsAt).filter((t): t is number => t !== null);
  return { windows, limited, resetsAt: resetsAt.length > 0 ? Math.max(...resetsAt) : null };
}

/** Only OpenAI's own sign-in pages are accepted. */
export function isSignInPage(url: unknown): url is string {
  if (typeof url !== 'string' || !URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && (hostname === 'auth.openai.com' || hostname === 'chatgpt.com' || hostname.endsWith('.openai.com'));
}
