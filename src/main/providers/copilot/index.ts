// GitHub Copilot adapter. Runs the user's own, unmodified Copilot CLI and talks to it over the Agent Client Protocol
// (copilot --acp), which GitHub offers for programs like this one. Smurfy never sees a token: Copilot signs in by itself.
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { Installation, ModelOption } from '@shared/types';
import { UserError } from '../../services/context';
import { windowsProgram } from '../../services/programs';
import { isOlder, parseVersion, type Command } from '../claude-code/command';
import { collect, launch } from '../process';
import { COMPACT, type AccountCheck, type AccountContext, type ProviderAdapter, type RunEvent, type RunHandle, type RunOutcome, type RunRequest, type SignInHandle } from '../types';
import { copilotEnv, findCopilot, findSignInPage, forgetEmptySession, MINIMUM_VERSION, readContext, readEfforts, readLogin, readModels, runArgs, SERVER, usedModel } from './command';
import { AUTH_REQUIRED, connect, HELLO, RpcError } from './connection';
import { classifyCopilotFailure } from './errors';
import { decide } from './permissions';
import { asObject, asObjects, CopilotTranslator, type Json } from './translate';

const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const DETECT_CACHE_MS = 60 * 1000;
/** Copilot loads the user's own tool servers first, which can take half a minute. */
const CHECK_TIMEOUT_MS = 90_000;
/** How often a refusal with a reason is passed on in one reply. */
const MAX_REASONS = 8;
/** Copilot answers /context itself, at once and without a model. A reply never waits longer for it. */
const CONTEXT_TIMEOUT_MS = 3000;
/** Seen with Copilot 1.0.83 on the free plan: it asks for the model by name, which that plan doesn't allow. */
const NO_COMPACT = "Copilot can't do this on a plan that only has its automatic choice of model. A new conversation starts with an empty memory.";
const STOPPED_EMPTY = 'Copilot ended its reply without any text. It does that when an action is refused.';

export function createCopilotAdapter(options: { command?: Command; missing?: boolean } = {}): ProviderAdapter {
  let cached: { at: number; installation: Installation } | null = null;
  let models: ModelOption[] = [];

  const locate = () => options.command ?? (options.missing ? null : findCopilot());
  function requireCommand(): Command {
    const command = locate();
    if (!command) throw new UserError('GitHub Copilot CLI is not installed. See Accounts for how to install it.');
    return command;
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
    const env = copilotEnv({ id: 'system', kind: 'system', configDir: null });
    const ask = (...args: string[]) => collect(command.file, [...command.prefixArgs, ...args], { env, timeoutMs: 30_000 });
    const out = await ask('--version');
    const version = parseVersion(out.stdout);
    const broken = (problem: string): Installation => ({ state: 'broken', version, path: command.file, problem });
    if (out.code !== 0 || !version) return broken(`GitHub Copilot CLI was found but would not start: ${out.error ?? (out.stderr.trim() || `it ended with code ${out.code}`)}`);
    if (isOlder(version, MINIMUM_VERSION)) return broken(`Smurfy needs GitHub Copilot CLI ${MINIMUM_VERSION} or later. Run “copilot update” in a terminal.`);
    if (models.length === 0) models = readModels((await ask('help', 'config')).stdout);
    return { state: 'ready', version, path: command.file, problem: null };
  }

  /** Which efforts each model has. Copilot says so for the model a session uses, so each is chosen once: a tenth of a second for all. */
  async function learnEfforts(copilot: ReturnType<typeof connect>, sessionId: unknown): Promise<void> {
    if (models.every((m) => m.efforts)) return;
    const found: ModelOption[] = [];
    for (const m of models) {
      const answer = await copilot.call('session/set_config_option', { sessionId, configId: 'model', value: m.id }).catch(() => null);
      found.push(answer ? { ...m, efforts: readEfforts(answer.configOptions) } : m);
    }
    models = found;
  }

  /** Opening a session tells whether the account can be used. No message is sent, so it costs nothing. */
  async function checkAccount(account: AccountContext): Promise<AccountCheck> {
    const result = (status: AccountCheck['status'], detail: string | null): AccountCheck => ({
      status,
      detail,
      identity: status === 'connected' ? readLogin(account.configDir) : null,
      plan: null,
      signInEndsAt: null,
    });
    const copilot = connect(requireCommand(), ['--acp', '--no-auto-update', '--disable-builtin-mcps'], { cwd: tmpdir(), env: copilotEnv(account) });
    let late = false;
    let opened: unknown = null;
    const timer = setTimeout(() => {
      late = true;
      copilot.kill();
    }, CHECK_TIMEOUT_MS);
    try {
      await copilot.call('initialize', HELLO);
      const { sessionId } = await copilot.call('session/new', { cwd: tmpdir(), mcpServers: [] });
      opened = sessionId;
      await learnEfforts(copilot, sessionId);
      await copilot.call('session/close', { sessionId }).catch(() => undefined);
      return result('connected', null);
    } catch (error) {
      if (error instanceof RpcError && error.code === AUTH_REQUIRED) return result('signed-out', null);
      return result('error', late ? "GitHub Copilot didn't answer. One of the tool servers in its settings may be stuck." : (error as Error).message.split('\n')[0]!);
    } finally {
      clearTimeout(timer);
      await copilot.end();
      await forgetEmptySession(account.configDir, opened);
    }
  }

  async function signIn(account: AccountContext, onPage: (url: string) => void): Promise<SignInHandle> {
    const command = requireCommand();
    if (account.configDir) mkdirSync(account.configDir, { recursive: true });
    let output = '';
    let cancelled = false;
    let announced = false;
    const read = (data: string) => {
      output = (output + data).slice(-8000);
      const page = announced ? null : findSignInPage(output);
      if (page) {
        announced = true;
        onPage(page);
      }
    };
    // Copilot opens the browser itself and waits for GitHub's answer on its own local address.
    const program = launch(command.file, [...command.prefixArgs, 'login', '--web-flow'], { env: copilotEnv(account), input: null, onStdout: read, onStderr: read });
    const timer = setTimeout(() => program.kill(), SIGN_IN_TIMEOUT_MS);
    return {
      finished: program.closed.then(({ code, error }) => {
        clearTimeout(timer);
        if (cancelled) return { ok: false, message: null };
        return { ok: code === 0, message: code === 0 ? null : (error ?? output.trim().split(/\r?\n/).at(-1) ?? null) };
      }),
      cancel() {
        cancelled = true;
        program.kill();
      },
    };
  }

  async function signInWithTerminal(account: AccountContext): Promise<void> {
    const command = requireCommand();
    if (process.platform !== 'win32') throw new UserError('Signing in with a terminal window is only available on Windows for now.');
    if (account.configDir) mkdirSync(account.configDir, { recursive: true });
    const parts = [command.file, ...command.prefixArgs, 'login'];
    // `start` goes through cmd.exe, which gives these characters a meaning of their own.
    if (parts.some((p) => /["%^&|<>!]/.test(p))) throw new UserError("Copilot's path contains characters that can't be used in a terminal window.");
    const line = parts.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
    const { error } = await launch(windowsProgram('cmd.exe'), ['/d', '/c', 'start', '"Sign in to GitHub Copilot"', line], { env: copilotEnv(account), input: '', verbatim: true }).closed;
    if (error) throw new UserError(`Couldn't open a terminal window: ${error}`);
  }

  async function signOut(account: AccountContext): Promise<void> {
    throw new UserError(
      account.kind === 'system'
        ? 'This sign-in is shared with your own terminal. Sign out there, with /logout in Copilot.'
        : "Copilot can't be signed out from outside. Remove the account here instead. You can also take back its access on github.com, under Settings, Applications.",
    );
  }

  async function run(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle> {
    const command = requireCommand();
    const translator = new CopilotTranslator();
    const gone = new AbortController(); // takes back open questions when the run ends
    let cancelled = false;
    let replaying = true; // loading a session repeats everything that was said in it
    let sessionId: string | null = null;
    /** Set while Copilot describes its context. That isn't part of the reply. */
    let picture: string | null = null;
    /** What the user said when refusing something. Copilot's question has no place for it, and Copilot stops after a refusal. */
    let reasons: string[] = [];

    async function permission(params: Json): Promise<unknown> {
      const choice = (kind: string) => {
        const option = asObjects(params.options).find((o) => o.kind === kind);
        return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
      };
      const decision = decide(params, request.permissionMode, request.cwd, request.folders, request.readable);
      if (decision === 'allow') return choice('allow_once');
      if (decision === 'refuse' || !request.approve) return choice('reject_once');
      const answer = await request.approve(decision.ask.tool, decision.ask.input, gone.signal);
      if (answer.allowed) return choice('allow_once'); // never "always": Copilot would remember it, out of Smurfy's sight
      if (answer.said) reasons.push(answer.reason);
      return choice('reject_once');
    }

    const copilot = connect(
      command,
      runArgs(request),
      { cwd: request.cwd, env: copilotEnv(request.account) },
      {
        onUpdate: (update) => {
          if (replaying || cancelled) return;
          if (picture !== null) {
            if (update.sessionUpdate === 'agent_message_chunk') picture += String(asObject(update.content).text ?? '');
            return;
          }
          for (const event of translator.push(update)) onEvent(event);
        },
        onRequest: (method, params) => (method === 'session/request_permission' ? permission(params) : Promise.reject(new Error('Not supported'))),
      },
    );

    async function openSession(): Promise<void> {
      await copilot.call('initialize', HELLO);
      const where = {
        cwd: request.cwd,
        // Sent over its input, so the token is never on a command line.
        mcpServers: request.bridge ? [{ type: 'http', name: SERVER, url: request.bridge.url, headers: [{ name: 'Authorization', value: `Bearer ${request.bridge.token}` }] }] : [],
      };
      const opened = request.resumeSessionId ? await copilot.call('session/load', { sessionId: request.resumeSessionId, ...where }) : await copilot.call('session/new', where);
      sessionId = request.resumeSessionId ?? String(opened.sessionId);
      // A session can remember that everything was allowed, or an autopilot that allows everything. Neither may survive here.
      for (const option of asObjects(opened.configOptions)) {
        const safe = option.id === 'allow_all' ? 'off' : option.id === 'mode' ? asObjects(option.options).find((o) => String(o.value).endsWith('#agent'))?.value : undefined;
        if (safe !== undefined && option.currentValue !== safe) await copilot.call('session/set_config_option', { sessionId, configId: option.id, value: safe });
      }
      onEvent({ type: 'session', sessionId, model: request.model });
    }

    /** Only possible now: a session that is opened again doesn't know it until the next reply. */
    async function lookAtContext(): Promise<void> {
      picture = '';
      const asked = copilot.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/context' }] }).catch(() => null);
      await Promise.race([asked, new Promise((done) => setTimeout(done, CONTEXT_TIMEOUT_MS))]);
      const report = readContext(picture);
      if (report) translator.context = { used: translator.context?.used ?? report.used, size: translator.context?.size ?? report.size, parts: report.parts };
    }

    async function converse(): Promise<RunOutcome> {
      let usage: Json = {};
      const count = (v: unknown) => (typeof v === 'number' ? v : null);
      const outcome = (status: RunOutcome['status'], error: RunOutcome['error'] = null, finalText: string | null = null): RunOutcome => ({
        status,
        error,
        finalText,
        inputTokens: count(usage.inputTokens),
        outputTokens: count(usage.outputTokens),
        deniedToolIds: [],
        context: translator.context,
        compacted: /^Compacted /.test(translator.said),
      });
      try {
        await openSession();
        replaying = false;
        // Copilot has no option for standing instructions, so a new session starts with them.
        const standing = !request.resumeSessionId && request.instructions?.trim() ? `Instructions for this project. Follow them in this whole conversation:\n${request.instructions.trim()}\n\n` : '';
        const { attachments } = request;
        const pictures = await Promise.all(attachments.filter((a) => a.picture).map(async (a) => ({ type: 'image', mimeType: a.picture, data: (await readFile(a.path)).toString('base64') })));
        const list = attachments.length > 0 ? `\n\nAttached by the user. Open these files if you need them:\n${attachments.map((a) => `- ${a.path}`).join('\n')}` : '';
        let text = standing + (request.prompt || (list && 'Look at what I attached.')) + list;
        for (let i = 0; ; i++) {
          if (cancelled) return outcome('stopped');
          reasons = [];
          const result = await copilot.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }, ...(i === 0 ? pictures : [])] });
          usage = asObject(result.usage);
          if (cancelled) return outcome('stopped');
          const failure = translator.failure();
          if (failure) return outcome('failed', classifyCopilotFailure(failure));
          const cannot = /^Failed to run \/compact: (?:Error: )?(.*)/s.exec(translator.said);
          if (cannot && request.prompt === COMPACT) return outcome('failed', { kind: 'unknown', message: /model is not supported/.test(cannot[1]!) ? NO_COMPACT : cannot[1]! });
          if (reasons.length === 0 || i >= MAX_REASONS) {
            await lookAtContext();
            const used = sessionId ? await usedModel(request.account.configDir, sessionId) : null;
            if (used) onEvent({ type: 'session', sessionId: sessionId!, model: used });
            return { ...outcome('complete', null, STOPPED_EMPTY), ...(used && request.model && used !== request.model ? { otherModel: used } : {}) };
          }
          text = `${reasons.join('\n')}\nGo on with that in mind.`;
        }
      } catch (error) {
        if (cancelled) return outcome('stopped');
        if (error instanceof RpcError && error.code === AUTH_REQUIRED) return outcome('failed', { kind: 'auth', message: 'GitHub Copilot is not signed in.' });
        return outcome('failed', classifyCopilotFailure((error as Error).message));
      }
    }

    const finished = converse().finally(async () => {
      gone.abort();
      await copilot.end();
    });
    return {
      finished,
      cancel() {
        if (cancelled) return;
        cancelled = true;
        gone.abort();
        // Asked first, so it can put its session away and end what it started.
        if (sessionId) copilot.tell('session/cancel', { sessionId });
        setTimeout(() => copilot.kill(), sessionId ? 2500 : 0);
      },
      killNow() {
        cancelled = true;
        copilot.killNow();
      },
    };
  }

  return {
    id: 'copilot',
    name: 'GitHub Copilot',
    impatient: true, // 3 minutes, measured
    get models() {
      return models;
    },
    detect,
    checkAccount,
    signIn,
    signInWithTerminal,
    signOut,
    run,
  };
}
