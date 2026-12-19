// Finds the user's own GitHub Copilot CLI and prepares how it is started.
import { existsSync, readFileSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { EFFORTS, type ContextReport, type Effort, type ModelOption } from '@shared/types';
import { onPath } from '../../services/programs';
import type { Command } from '../claude-code/command';
import type { AccountContext, RunRequest } from '../types';

/** The first version Smurfy was tested with. Its way of talking to other programs is a preview and may change. */
export const MINIMUM_VERSION = '1.0.83';
/** The name Smurfy's own tools get inside Copilot. */
export const SERVER = 'smurfy';

export function findCopilot(env: NodeJS.ProcessEnv = process.env): Command | null {
  const exe = process.platform === 'win32' ? 'copilot.exe' : 'copilot';
  // An npm install puts a script on PATH. The real program sits in the package for this kind of computer.
  const inPackage = env.APPDATA ? join(env.APPDATA, 'npm', 'node_modules', '@github', 'copilot', 'node_modules', '@github', `copilot-${process.platform}-${process.arch}`, exe) : null;
  const file = onPath(exe, env) ?? (inPackage && existsSync(inPackage) ? inPackage : null);
  return file ? { file, prefixArgs: [] } : null;
}

/** These switch off the questions Copilot asks before it does something. Smurfy's permission settings would mean nothing. */
const NO_QUESTIONS = /^COPILOT_(ALLOW_ALL|ASSISTED_APPROVAL)$/i;
/** A token in the environment outranks a sign-in, so it would silently replace the chosen account. */
const TOKENS = /^(COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN)$/i;

/**
 * The environment for one account. "This computer" means whatever `copilot` uses in the user's own terminal, which can be
 * the sign-in of GitHub's other tool, gh. An added account must never fall back to that, so it doesn't find gh at all.
 * Empty gh settings are not enough: gh then still gives out the sign-in it keeps in Windows.
 */
export function copilotEnv(account: AccountContext, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const own = account.configDir !== null;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (NO_QUESTIONS.test(key) || (own && (TOKENS.test(key) || /^COPILOT_HOME$/i.test(key)))) continue;
    env[key] = value;
  }
  env.COPILOT_AUTO_UPDATE = 'false'; // not in the middle of a reply; the user's own terminal still updates it
  if (account.configDir) {
    env.COPILOT_HOME = account.configDir;
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') env[key] = env[key]!.split(delimiter).filter((f) => !['gh.exe', 'gh.cmd', 'gh'].some((gh) => existsSync(join(f, gh)))).join(delimiter);
    }
  }
  return env;
}

/** In Read only, these are the only tools there are, so the model has nothing to change files with. */
const READING = ['view', 'grep', 'glob', 'web_fetch'];

export function runArgs(request: Pick<RunRequest, 'permissionMode' | 'model' | 'effort' | 'bridge'>): string[] {
  const ours = request.bridge?.toolNames ?? [];
  return [
    '--acp',
    '--no-auto-update',
    ...(request.permissionMode === 'read-only' ? [`--available-tools=${[...READING, ...ours.map((t) => `${SERVER}-${t}`)].join(',')}`, '--disable-builtin-mcps'] : []),
    // Smurfy asks the user itself before a task starts, so Copilot needn't ask as well.
    ...(ours.length > 0 ? [`--allow-tool=${SERVER}`] : []),
    ...(request.model ? ['--model', request.model] : []),
    ...(request.effort ? ['--effort', request.effort] : []),
  ];
}

/** The models this version knows, from its own help. Which of them an account may use depends on the plan. */
export function readModels(help: string): ModelOption[] {
  const section = /^\s*`model`:[^\n]*\n((?:\s+- "[^"]+"\s*\n)+)/m.exec(help.replace(/\r/g, ''))?.[1] ?? '';
  return [...section.matchAll(/"([a-z0-9][\w.-]*)"/gi)].map(([, id]) => ({ id: id!, label: labelOf(id!) }));
}

/** The efforts of the model a session uses now, from that session's options. None: the model has nothing to choose. */
export function readEfforts(configOptions: unknown): Effort[] {
  const option = (Array.isArray(configOptions) ? (configOptions as { id?: unknown; options?: { value?: unknown }[] }[]) : []).find((o) => o.id === 'reasoning_effort');
  return EFFORTS.filter((e) => option?.options?.some((o) => o.value === e));
}

/** Copilot draws its context as a picture made of text: "○ System Prompt           9.0k   (7%)". Null if it isn't understood. */
export function readContext(picture: string): ContextReport | null {
  const count = (s: string) => Math.round(Number.parseFloat(s.replace(/,/g, '')) * (/k$/i.test(s) ? 1000 : /m$/i.test(s) ? 1_000_000 : 1));
  const total = /([\d.,]+[km]?)\s*\/\s*([\d.,]+[km]?) tokens/i.exec(picture);
  if (!total) return null;
  const parts = [...picture.matchAll(/^.*\s{2,}\S ([A-Z][\w /()-]*?)\s{2,}([\d.,]+[km]?)\s+\(/gim)].map(([, name, tokens]) => ({
    name: name!,
    tokens: count(tokens!),
    kind: /^free/i.test(name!) ? ('free' as const) : /^buffer/i.test(name!) ? ('buffer' as const) : ('used' as const),
  }));
  return { used: count(total[1]!), size: count(total[2]!), parts };
}

function labelOf(id: string): string {
  const words = id.split('-').map((w) => (/^(gpt|mai)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)));
  return words.join(' ').replace(/^GPT (\d)/, 'GPT-$1');
}

const homeOf = (configDir: string | null) => configDir ?? process.env.COPILOT_HOME ?? join(homedir(), '.copilot');

/**
 * Removes the session that checking an account had to open, so checks don't fill the user's list of sessions.
 * Only that one, and only if nothing was said in it.
 */
export async function forgetEmptySession(configDir: string | null, sessionId: unknown): Promise<void> {
  if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return;
  const folder = join(homeOf(configDir), 'session-state', sessionId);
  if (existsSync(join(folder, 'events.jsonl'))) return;
  await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
}

/**
 * The model that wrote the last reply, from Copilot's own record of the session. Over its connection Copilot doesn't say,
 * not even if it used another model than it was asked for, as it does on plans that only have its automatic choice.
 */
export async function usedModel(configDir: string | null, sessionId: string): Promise<string | null> {
  const file = await open(join(homeOf(configDir), 'session-state', sessionId, 'events.jsonl')).catch(() => null);
  if (!file) return null;
  try {
    const { size } = await file.stat();
    const length = Math.min(size, 512 * 1024); // the end is enough
    const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length);
    for (const line of buffer.toString('utf8').split('\n').reverse()) {
      if (!line.startsWith('{') || !line.includes('"assistant.message"')) continue;
      const event = JSON.parse(line) as { type?: string; data?: { model?: unknown } };
      if (event.type === 'assistant.message') return typeof event.data?.model === 'string' ? event.data.model : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

/** Who is signed in to an account, from Copilot's own settings. Only the name is taken from that file. */
export function readLogin(configDir: string | null): string | null {
  try {
    const text = readFileSync(join(homeOf(configDir), 'config.json'), 'utf8');
    const user = (JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as { lastLoggedInUser?: { login?: unknown } }).lastLoggedInUser;
    return typeof user?.login === 'string' ? user.login : null;
  } catch {
    return null;
  }
}

/** Finds GitHub's sign-in page in what `copilot login` prints. Only GitHub's own site is accepted. */
export function findSignInPage(output: string): string | null {
  for (const [url] of output.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    if (URL.canParse(url) && new URL(url).hostname === 'github.com') return url;
  }
  return null;
}
