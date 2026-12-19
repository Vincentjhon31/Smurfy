// ChatGPT, through OpenAI's own Codex program. Runs the user's unmodified Codex as its app server, which OpenAI offers for
// programs like this one, and uses it only to talk: everything that would let the model act on the computer is switched off,
// and its instructions are those of a general assistant. Smurfy never sees a token: Codex signs in and keeps the sign-in.
import { existsSync, mkdirSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Installation, ModelOption, ToolUse } from '@shared/types';
import { UserError } from '../../services/context';
import { windowsProgram } from '../../services/programs';
import { isOlder, parseVersion, type Command } from '../claude-code/command';
import { connect, type Connection } from '../copilot/connection';
import type { Json } from '../copilot/translate';
import { collect, launch } from '../process';
import { COMPACT, type AccountCheck, type AccountContext, type ProviderAdapter, type RunEvent, type RunHandle, type RunOutcome, type RunRequest, type SignInHandle } from '../types';
import { CHAT_INSTRUCTIONS, codexEnv, findCodex, isSignInPage, MINIMUM_VERSION, planName, readModels, readUsage, serverArgs, threadConfig } from './command';
import { classifyCodexFailure } from './errors';

const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const DETECT_CACHE_MS = 60 * 1000;
const CHECK_TIMEOUT_MS = 60_000;
/** A text file bigger than this is not put into the message. */
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
const HELLO = { clientInfo: { name: 'smurfy', title: 'Smurfy', version: '1' }, capabilities: null };
const NAME = 'Codex';

const asObject = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Starts the app server and says hello. */
async function start(command: Command, account: AccountContext, cwd: string, handlers: Parameters<typeof connect>[3] = {}): Promise<Connection> {
  const codex = connect(command, serverArgs(), { cwd, env: codexEnv(account), name: NAME }, handlers);
  try {
    await codex.call('initialize', HELLO);
  } catch (error) {
    await codex.end();
    throw error;
  }
  codex.tell('initialized', {});
  return codex;
}

export function createCodexAdapter(options: { command?: Command; missing?: boolean } = {}): ProviderAdapter {
  let cached: { at: number; installation: Installation } | null = null;
  let models: ModelOption[] = [];
  const listeners: (() => void)[] = [];
  const system: AccountContext = { id: 'system', kind: 'system', configDir: null };

  const locate = () => options.command ?? (options.missing ? null : findCodex());
  function requireCommand(): Command {
    const command = locate();
    if (!command) throw new UserError('Codex, which Smurfy uses for ChatGPT, is not installed. See Accounts for how to install it.');
    return command;
  }

  function learnModels(data: unknown): void {
    const found = readModels(data);
    if (found.length === 0 || JSON.stringify(found) === JSON.stringify(models)) return;
    models = found;
    for (const listener of listeners) listener();
  }

  async function detect(force = false): Promise<Installation> {
    if (!force && cached && Date.now() - cached.at < DETECT_CACHE_MS) return cached.installation;
    const installation = await inspect();
    cached = { at: Date.now(), installation };
    return installation;
  }

  async function inspect(): Promise<Installation> {
    const command = locate();
    if (!command) return { state: 'missing', version: null, path: null, problem: null };
    const out = await collect(command.file, [...command.prefixArgs, '--version'], { env: codexEnv(system), timeoutMs: 30_000 });
    const version = parseVersion(out.stdout);
    const broken = (problem: string): Installation => ({ state: 'broken', version, path: command.file, problem });
    if (out.code !== 0 || !version) return broken(`Codex was found but would not start: ${out.error ?? (out.stderr.trim() || `it ended with code ${out.code}`)}`);
    if (isOlder(version, MINIMUM_VERSION)) return broken(`Smurfy needs Codex ${MINIMUM_VERSION} or later. Run “codex update” in a terminal.`);
    if (models.length === 0) {
      // The list of models needs no sign-in, and sends nothing to a model.
      const codex = await start(command, system, process.cwd()).catch(() => null);
      if (codex) {
        const listed = await codex.call('model/list', {}).catch(() => null);
        if (listed) learnModels(listed.data);
        await codex.end();
      }
    }
    return { state: 'ready', version, path: command.file, problem: null };
  }

  /** Asks Codex who is signed in. Sends nothing to a model, so it costs nothing. */
  async function checkAccount(account: AccountContext): Promise<AccountCheck> {
    const result = (status: AccountCheck['status'], detail: string | null, identity: string | null = null, plan: string | null = null): AccountCheck => ({ status, detail, identity, plan, signInEndsAt: null });
    // An added account that never signed in has no folder yet. Codex won't start without one.
    if (account.configDir && !existsSync(account.configDir)) return result('signed-out', null);
    let codex: Connection | null = null;
    const timer = setTimeout(() => codex?.kill(), CHECK_TIMEOUT_MS);
    try {
      codex = await start(requireCommand(), account, process.cwd());
      const { account: who } = await codex.call('account/read', { refreshToken: false });
      const listed = await codex.call('model/list', {}).catch(() => null);
      if (listed) learnModels(listed.data);
      const a = asObject(who);
      if (a.type === 'chatgpt') return result('connected', null, asString(a.email), planName(a.planType));
      if (a.type === 'apiKey') return result('connected', 'Signed in with an OpenAI API key, not a ChatGPT account. Use costs money from that key.', 'API key');
      if (a.type) return result('connected', null, String(a.type));
      return result('signed-out', null);
    } catch (error) {
      return result('error', (error as Error).message.split('\n')[0]!);
    } finally {
      clearTimeout(timer);
      await codex?.end();
    }
  }

  async function signIn(account: AccountContext, onPage: (url: string, open?: boolean) => void): Promise<SignInHandle> {
    const command = requireCommand();
    if (account.configDir) mkdirSync(account.configDir, { recursive: true });
    let loginId: string | null = null;
    let cancelled = false;
    let done: (result: { ok: boolean; message: string | null }) => void = () => undefined;
    const finished = new Promise<{ ok: boolean; message: string | null }>((resolve) => (done = resolve));
    // Codex waits for OpenAI's answer on its own local address, and says when the sign-in is over.
    const codex = await start(command, account, process.cwd(), {
      onNotify: (method, params) => {
        if (method !== 'account/login/completed' || (loginId && params.loginId && params.loginId !== loginId)) return;
        done({ ok: params.success === true, message: params.success === true ? null : (asString(params.error) ?? 'The sign-in did not finish.') });
      },
    });
    const timer = setTimeout(() => done({ ok: false, message: 'The sign-in took too long. Start it again.' }), SIGN_IN_TIMEOUT_MS);
    void codex.closed?.then(() => done({ ok: false, message: cancelled ? null : 'Codex stopped before the sign-in was finished.' }));
    try {
      const started = await codex.call('account/login/start', { type: 'chatgpt' });
      loginId = asString(started.loginId);
      if (!isSignInPage(started.authUrl)) throw new Error("Codex didn't give an OpenAI sign-in page.");
      onPage(started.authUrl, true);
    } catch (error) {
      clearTimeout(timer);
      await codex.end();
      throw error;
    }
    return {
      finished: finished.then(async (result) => {
        clearTimeout(timer);
        await codex.end();
        return cancelled ? { ok: false, message: null } : result;
      }),
      cancel() {
        cancelled = true;
        if (loginId) void codex.call('account/login/cancel', { loginId }).catch(() => undefined);
        done({ ok: false, message: null });
      },
    };
  }

  async function signInWithTerminal(account: AccountContext): Promise<void> {
    const command = requireCommand();
    if (process.platform !== 'win32') throw new UserError('Signing in with a terminal window is only available on Windows for now.');
    if (account.configDir) mkdirSync(account.configDir, { recursive: true });
    const parts = [command.file, ...command.prefixArgs, 'login'];
    // `start` goes through cmd.exe, which gives these characters a meaning of their own.
    if (parts.some((p) => /["%^&|<>!]/.test(p))) throw new UserError("Codex's path contains characters that can't be used in a terminal window.");
    const line = parts.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
    const { error } = await launch(windowsProgram('cmd.exe'), ['/d', '/c', 'start', '"Sign in to ChatGPT"', line], { env: codexEnv(account), input: '', verbatim: true }).closed;
    if (error) throw new UserError(`Couldn't open a terminal window: ${error}`);
  }

  async function signOut(account: AccountContext): Promise<void> {
    if (account.kind === 'system') throw new UserError('This sign-in is shared with your own Codex and its VS Code extension. Sign out there, with “codex logout” in a terminal.');
    const codex = await start(requireCommand(), account, process.cwd());
    try {
      await codex.call('account/logout', {});
    } finally {
      await codex.end();
    }
  }

  async function run(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle> {
    const command = requireCommand();
    let cancelled = false;
    let threadId: string | null = request.resumeSessionId;
    let turnId: string | null = null;
    let codex: Connection | null = null;
    let compacted = false;
    let otherModel: string | undefined;
    let failure: { message: string; info: unknown } | null = null;
    let usage = readUsage(null);
    let context: RunOutcome['context'] = null;
    type Totals = { inputTokens: number; outputTokens: number };
    /** Codex counts tokens for the whole conversation. This reply's are the difference to the last count of an earlier one. */
    const counts: { turn: unknown; totals: Totals }[] = [];
    function tokens(): Totals | null {
      const mine = counts.filter((c) => c.turn === turnId).at(-1)?.totals;
      if (!mine) return null;
      const earlier = counts.filter((c) => c.turn !== turnId).at(-1)?.totals ?? { inputTokens: 0, outputTokens: 0 };
      return { inputTokens: mine.inputTokens - earlier.inputTokens, outputTokens: mine.outputTokens - earlier.outputTokens };
    }
    /** Text already passed on, per message, so a message that arrives whole isn't repeated. */
    const streamed = new Map<string, number>();
    let lastMessage: string | null = null;
    let said = false;
    const searches = new Map<string, ToolUse>();
    let finishTurn: (turn: Json) => void = () => undefined;
    const turnDone = new Promise<Json>((resolve) => (finishTurn = resolve));

    const ours = (params: Json) => !threadId || params.threadId === undefined || params.threadId === threadId;

    function text(itemId: string, delta: string): void {
      if (!delta) return;
      if (lastMessage !== itemId && said) onEvent({ type: 'text', delta: '\n\n' });
      lastMessage = itemId;
      said = true;
      streamed.set(itemId, (streamed.get(itemId) ?? 0) + delta.length);
      onEvent({ type: 'text', delta });
    }

    function onNotify(method: string, params: Json): void {
      if (cancelled || !ours(params)) return;
      const item = asObject(params.item);
      switch (method) {
        case 'item/agentMessage/delta':
          text(String(params.itemId), String(params.delta ?? ''));
          break;
        case 'item/started':
          if (item.type === 'webSearch') {
            const tool: ToolUse = { id: String(item.id), name: 'Web search', summary: asString(item.query) ?? '', state: 'running' };
            searches.set(tool.id, tool);
            onEvent({ type: 'tool-start', tool });
          }
          break;
        case 'item/completed':
          if (item.type === 'agentMessage') {
            const whole = String(item.text ?? '');
            const sent = streamed.get(String(item.id)) ?? 0;
            if (whole.length > sent) text(String(item.id), whole.slice(sent));
          } else if (item.type === 'webSearch') {
            if (!searches.has(String(item.id))) onEvent({ type: 'tool-start', tool: { id: String(item.id), name: 'Web search', summary: asString(item.query) ?? '', state: 'running' } });
            onEvent({ type: 'tool-end', id: String(item.id), state: 'done' });
          } else if (item.type === 'contextCompaction') {
            compacted = true;
          }
          break;
        case 'thread/compacted':
          compacted = true;
          break;
        case 'thread/tokenUsage/updated': {
          const tokens = asObject(params.tokenUsage);
          const total = asObject(tokens.total);
          const last = asObject(tokens.last);
          counts.push({ turn: params.turnId, totals: { inputTokens: Number(total.inputTokens) || 0, outputTokens: Number(total.outputTokens) || 0 } });
          const size = Number(tokens.modelContextWindow);
          const used = Number(last.totalTokens);
          if (size > 0 && Number.isFinite(used)) context = { used, size };
          break;
        }
        case 'account/rateLimits/updated':
          usage = readUsage(params.rateLimits);
          if (usage.windows.length > 0) onEvent({ type: 'usage', ...usage });
          break;
        case 'model/rerouted':
          otherModel = asString(params.toModel) ?? undefined;
          break;
        case 'error':
          if (params.willRetry !== true) failure = { message: String(asObject(params.error).message ?? ''), info: asObject(params.error).codexErrorInfo };
          break;
        case 'turn/completed':
          finishTurn(asObject(params.turn));
          break;
      }
    }

    /** Smurfy's chat has nothing to approve: anything that asks is refused. */
    async function onRequest(method: string): Promise<unknown> {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'decline' };
      if (method === 'applyPatchApproval' || method === 'execCommandApproval') return { decision: 'denied' };
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
      throw new Error('Not supported');
    }

    async function converse(): Promise<RunOutcome> {
      const outcome = (status: RunOutcome['status'], error: RunOutcome['error'] = null): RunOutcome => ({
        status,
        error,
        finalText: null,
        inputTokens: tokens()?.inputTokens ?? null,
        outputTokens: tokens()?.outputTokens ?? null,
        deniedToolIds: [],
        context: compacted ? null : context,
        compacted,
        ...(otherModel ? { otherModel } : {}),
      });
      try {
        codex = await start(command, request.account, request.cwd, { onNotify, onRequest });
        if (cancelled) return outcome('stopped');
        const where = {
          cwd: request.cwd,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          config: threadConfig(request.account),
          baseInstructions: CHAT_INSTRUCTIONS,
          developerInstructions: request.instructions?.trim() ? `Instructions from the user for this conversation:\n${request.instructions.trim()}` : null,
          model: request.model,
        };
        let opened: Json;
        try {
          opened = request.resumeSessionId ? await codex.call('thread/resume', { threadId: request.resumeSessionId, ...where, excludeTurns: true }) : await codex.call('thread/start', where);
        } catch (error) {
          if (request.resumeSessionId) return outcome('failed', { kind: 'session_missing', message: (error as Error).message });
          throw error;
        }
        threadId = String(asObject(opened.thread).id);
        onEvent({ type: 'session', sessionId: threadId, model: asString(opened.model) ?? request.model });
        if (cancelled) return outcome('stopped');
        if (request.prompt === COMPACT) {
          await codex.call('thread/compact/start', { threadId });
        } else {
          const started = await codex.call('turn/start', { threadId, input: await inputOf(request), ...(request.effort ? { effort: request.effort } : {}), ...(request.model ? { model: request.model } : {}) });
          turnId = String(asObject(started.turn).id);
        }
        const turn = await turnDone;
        await codex
          .call('account/rateLimits/read', {})
          .then((r) => {
            usage = readUsage(r.rateLimits);
            if (usage.windows.length > 0) onEvent({ type: 'usage', ...usage });
          })
          .catch(() => undefined);
        if (cancelled || turn.status === 'interrupted') return outcome('stopped');
        if (turn.status === 'failed' || failure) {
          const error = asObject(turn.error);
          return outcome('failed', classifyCodexFailure(String(error.message ?? failure?.message ?? ''), error.codexErrorInfo ?? failure?.info, usage.resetsAt));
        }
        return outcome('complete');
      } catch (error) {
        if (cancelled) return outcome('stopped');
        return outcome('failed', classifyCodexFailure((error as Error).message, null, usage.resetsAt));
      }
    }

    const finished = converse().finally(async () => {
      await codex?.end();
    });
    return {
      finished,
      cancel() {
        if (cancelled) return;
        cancelled = true;
        // Asked first, so Codex can put the conversation away properly.
        if (codex && threadId && turnId) void codex.call('turn/interrupt', { threadId, turnId }).catch(() => undefined);
        finishTurn({ status: 'interrupted' });
        setTimeout(() => codex?.kill(), turnId ? 2500 : 0);
      },
      killNow() {
        cancelled = true;
        codex?.killNow();
      },
    };
  }

  return {
    id: 'codex',
    name: 'ChatGPT',
    get models() {
      return models;
    },
    onModels(listener) {
      listeners.push(listener);
    },
    detect,
    checkAccount,
    signIn,
    signInWithTerminal,
    signOut,
    run,
  };
}

/**
 * What the user wrote, with what they attached. Pictures go as pictures. The model has nothing to open files with, so the
 * text of a text file goes into the message; other kinds of files are named, with a word that they couldn't be read.
 */
export async function inputOf(request: Pick<RunRequest, 'prompt' | 'attachments'>): Promise<Json[]> {
  const parts: string[] = [];
  const unread: string[] = [];
  let room = MAX_TEXT_BYTES;
  for (const a of request.attachments) {
    if (a.picture) continue;
    const name = basename(a.path);
    const content = await readText(a.path, Math.min(MAX_FILE_BYTES, room));
    if (content === null) {
      unread.push(name);
      continue;
    }
    room -= Buffer.byteLength(content);
    parts.push(`<file name="${name.replace(/"/g, "'")}">\n${content}\n</file>`);
  }
  const pictures = request.attachments.filter((a) => a.picture).map((a) => ({ type: 'localImage', path: a.path }));
  const prompt = request.prompt || (request.attachments.length > 0 ? 'Look at what I attached.' : '');
  const text = [
    prompt,
    parts.length > 0 ? `Files I attached:\n${parts.join('\n')}` : '',
    unread.length > 0 ? `I also attached ${unread.join(', ')}, but this kind of file, or one this big, can't be read here. Say so if you need it.` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return [{ type: 'text', text, text_elements: [] }, ...pictures];
}

/** The file as text, or null if it isn't text or is bigger than `limit`. */
async function readText(path: string, limit: number): Promise<string | null> {
  const info = await stat(path).catch(() => null);
  if (!info || info.size > limit) return null;
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(info.size);
    await file.read(buffer, 0, info.size, 0);
    if (buffer.includes(0)) return null; // binary
    const text = buffer.toString('utf8');
    return text.includes('�') ? null : text.replace(/^﻿/, '');
  } finally {
    await file.close();
  }
}
