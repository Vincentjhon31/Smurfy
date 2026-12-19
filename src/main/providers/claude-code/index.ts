// Claude Code adapter. Runs the user's own, unmodified `claude` program and reads its documented JSON output.
// Smurfy never sees a token: Claude Code signs in by itself and keeps its credentials in each account's config folder.
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EFFORTS, type ContextReport, type Installation, type ModelOption } from '@shared/types';
import { UserError } from '../../services/context';
import { collect, launch, lineReader, listProcesses } from '../process';
import type { AccountCheck, AccountContext, LeftProgram, ProviderAdapter, RunEvent, RunHandle, RunOutcome, RunRequest, SignInHandle } from '../types';
import { descendants, stillRunning } from './left-running';
import { bridgeEnv, claudeEnv, contextArgs, findClaude, findSignInPage, isOlder, MINIMUM_VERSION, modelArgs, parseVersion, readModels, runArgs, withAttachments, type Command } from './command';
import { ClaudeStreamParser } from './parser';

const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
const DETECT_CACHE_MS = 60 * 1000;
/** Claude Code starts the user's own tool servers before it answers about a session. */
const ANSWER_TIMEOUT_MS = 60_000;
/** After its answer, while commands it started in the background still run. It would wait for them, however long. */
const BACKGROUND_GRACE_MS = 1000;
/** After its answer, otherwise: time to end by itself, after its own cleanup and the user's hooks. */
const EXIT_GRACE_MS = 10_000;
/** Its own tool servers end when it does. What still runs after this, it left running. */
const SETTLE_MS = 1500;

/** Until Claude Code has listed its models. These names always mean the newest of each kind, so they don't go out of date. */
const FAMILIES: ModelOption[] = ['Opus', 'Sonnet', 'Haiku', 'Fable'].map((label) => ({ id: label.toLowerCase(), label, efforts: EFFORTS.slice(2) }));

export function createClaudeCodeAdapter(options: { command?: Command } = {}): ProviderAdapter {
  let cached: { at: number; installation: Installation } | null = null;
  let models = FAMILIES;
  /** The version `models` came from, or is being asked of. */
  let listed: string | null = null;
  let modelsChanged = () => {};

  const locate = () => options.command ?? findClaude();

  function requireCommand(): Command {
    const command = locate();
    if (!command) throw new UserError('Claude Code is not installed. See Accounts for how to install it.');
    return command;
  }

  async function detect(force = false): Promise<Installation> {
    if (!force && cached && Date.now() - cached.at < DETECT_CACHE_MS) return cached.installation;
    const installation = await inspect();
    cached = { at: Date.now(), installation };
    if (installation.state === 'ready' && (force || installation.version !== listed)) void listModels(installation.version);
    return installation;
  }

  async function inspect(): Promise<Installation> {
    const command = locate();
    if (!command) return { state: 'missing', version: null, path: null, problem: null };
    const env = claudeEnv({ id: 'system', kind: 'system', configDir: null });
    const out = await collect(command.file, [...command.prefixArgs, '--version'], { env, timeoutMs: 20_000 });
    const version = parseVersion(out.stdout);
    if (out.code !== 0 || !version) {
      const why = out.error ?? (out.stderr.trim() || `it ended with code ${out.code}`);
      return { state: 'broken', version, path: command.file, problem: `Claude Code was found but would not start: ${why}` };
    }
    if (isOlder(version, MINIMUM_VERSION)) {
      return { state: 'broken', version, path: command.file, problem: `Smurfy needs Claude Code ${MINIMUM_VERSION} or later. Run “claude update” in a terminal.` };
    }
    return { state: 'ready', version, path: command.file, problem: null };
  }

  /** Asks a running Claude Code one question about itself, the way Anthropic's own SDK does. */
  async function ask(request: { subtype: string }, args: string[], account: AccountContext, cwd: string): Promise<Record<string, unknown>> {
    const command = requireCommand();
    let answer: { subtype?: string; response?: Record<string, unknown>; error?: string } | null = null;
    let stderr = '';
    const lines = lineReader((line) => {
      if (answer || !line.includes('"control_response"')) return;
      try {
        answer = (JSON.parse(line) as { response: typeof answer }).response;
        program.endInput();
      } catch {
        // Not the answer.
      }
    });
    const program = launch(command.file, [...command.prefixArgs, ...args], { cwd, env: claudeEnv(account), input: null, onStdout: lines.push, onStderr: (d) => (stderr = (stderr + d).slice(-2000)) });
    const timer = setTimeout(() => program.kill(), ANSWER_TIMEOUT_MS);
    program.write(`${JSON.stringify({ type: 'control_request', request_id: '1', request })}\n`);
    const { error } = await program.closed;
    clearTimeout(timer);
    lines.end();
    const got = answer as { response?: Record<string, unknown>; error?: string } | null;
    if (!got?.response) throw new UserError(`Claude Code didn't answer${got?.error || error || stderr.trim() ? `: ${got?.error ?? error ?? stderr.trim().split('\n')[0]}` : '.'}`);
    return got.response;
  }

  async function listModels(version: string | null): Promise<void> {
    listed = version;
    try {
      const found = readModels(await ask({ subtype: 'initialize' }, modelArgs(), { id: 'system', kind: 'system', configDir: null }, tmpdir()));
      if (!found || JSON.stringify(found) === JSON.stringify(models)) return;
      models = found;
      modelsChanged();
    } catch {
      // The short list stays. Asked again when the user checks again, or after an update.
    }
  }

  async function context(request: Parameters<NonNullable<ProviderAdapter['context']>>[0]): Promise<ContextReport> {
    const answer = await ask({ subtype: 'get_context_usage' }, contextArgs(request), request.account, request.cwd);
    const { totalTokens: used, maxTokens: size, categories } = answer as { totalTokens?: unknown; maxTokens?: unknown; categories?: unknown };
    if (typeof used !== 'number' || typeof size !== 'number' || !Array.isArray(categories)) throw new UserError("This version of Claude Code answers in a way Smurfy doesn't know.");
    // Other kinds, such as tools that load only when needed ("deferred"), take no room.
    const parts = (categories as { name?: unknown; tokens?: unknown; kind?: unknown }[]).flatMap((c): ContextReport['parts'] =>
      typeof c.name === 'string' && typeof c.tokens === 'number' && (c.kind === 'used' || c.kind === 'free' || c.kind === 'buffer') ? [{ name: c.name, tokens: c.tokens, kind: c.kind }] : [],
    );
    return { used, size, parts };
  }

  async function checkAccount(account: AccountContext): Promise<AccountCheck> {
    const command = requireCommand();
    const out = await collect(command.file, [...command.prefixArgs, 'auth', 'status'], { env: claudeEnv(account), timeoutMs: 30_000 });
    return readAuthStatus(out.stdout, out.error ?? out.stderr.trim());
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
    // Claude Code opens the browser itself and waits for the answer on its own local address.
    const program = launch(command.file, [...command.prefixArgs, 'auth', 'login', '--claudeai'], { env: claudeEnv(account), input: null, onStdout: read, onStderr: read });
    const timer = setTimeout(() => program.kill(), SIGN_IN_TIMEOUT_MS);
    return {
      finished: program.closed.then(({ code, error }) => {
        clearTimeout(timer);
        if (cancelled) return { ok: false, message: null };
        return { ok: code === 0, message: code === 0 ? null : (error ?? lastUsefulLine(output)) };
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
    const parts = [command.file, ...command.prefixArgs, 'auth', 'login', '--claudeai'];
    // `start` goes through cmd.exe, which gives these characters a meaning of their own.
    if (parts.some((p) => /["%^&|<>!]/.test(p))) throw new UserError("Claude Code's path contains characters that can't be used in a terminal window.");
    const line = parts.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
    const { error } = await launch(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', 'start', '"Sign in to Claude Code"', line], { env: claudeEnv(account), input: '', verbatim: true }).closed;
    if (error) throw new UserError(`Couldn't open a terminal window: ${error}`);
  }

  async function signOut(account: AccountContext): Promise<void> {
    if (account.kind === 'system') throw new UserError('This sign-in is shared with your own terminal. Sign out there with “claude auth logout”.');
    const command = requireCommand();
    const out = await collect(command.file, [...command.prefixArgs, 'auth', 'logout'], { env: claudeEnv(account), timeoutMs: 30_000 });
    if (out.code !== 0) throw new UserError(`Claude Code couldn't sign out: ${out.error ?? (out.stderr.trim() || out.stdout.trim())}`);
  }

  async function run(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle> {
    const command = requireCommand();
    const parser = new ClaudeStreamParser();
    let stderr = '';
    let cancelled = false;
    let ended = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let end!: (outcome: RunOutcome) => void;
    const finished = new Promise<RunOutcome>((resolve) => (end = resolve));
    let report!: (programs: LeftProgram[]) => void;
    const leftRunning = new Promise<LeftProgram[]>((resolve) => (report = resolve));
    let lettingGo = false;
    const finish = (code: number | null, problem: string) => {
      if (ended) return;
      ended = true;
      clearTimeout(grace);
      end(parser.finish({ code, stderr: problem, cancelled }));
    };
    // The reply is complete with its answer. Claude Code stays open after it while commands it started in the background run:
    // for a server, that is for good. Ending only Claude Code leaves those programs running, as the agent meant them to,
    // and keeps it from answering again later, when nobody would see it.
    const letGo = () => {
      if (ended) return;
      lettingGo = true;
      const pid = program.pid();
      if (parser.waiting && pid) void endAndLookAround(pid, parser.backgroundTasks).then(report, () => report([]));
      else {
        program.killAlone();
        report([]);
      }
      finish(null, stderr);
    };
    /** Notes what it started, ends it, and returns what still runs after that. */
    const endAndLookAround = async (pid: number, tasks: ClaudeStreamParser['backgroundTasks']): Promise<LeftProgram[]> => {
      const before = await listProcesses();
      const started = descendants(before, pid, before.find((p) => p.pid === pid)?.started ?? 0);
      program.killAlone();
      if (started.length === 0) return [];
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      return stillRunning(started, await listProcesses(), tasks);
    };
    const lines = lineReader((line) => {
      if (cancelled || ended) return;
      const events = parser.push(line);
      if (parser.continuing) return letGo();
      for (const event of events) onEvent(event);
      if (parser.answered) grace ??= setTimeout(letGo, parser.waiting ? BACKGROUND_GRACE_MS : EXIT_GRACE_MS);
    });
    const program = launch(command.file, [...command.prefixArgs, ...runArgs(request)], {
      cwd: request.cwd,
      env: { ...claudeEnv(request.account), ...bridgeEnv(request.bridge) },
      input: withAttachments(request),
      onStdout: lines.push,
      onStderr: (data) => {
        stderr = (stderr + data).slice(-8000);
      },
    });
    void program.closed.then(({ code, error }) => {
      lines.end();
      finish(code, error ?? stderr);
      if (!lettingGo) report([]);
    });
    return {
      finished,
      leftRunning,
      cancel() {
        cancelled = true;
        program.kill();
      },
      killNow() {
        cancelled = true;
        program.killNow();
      },
    };
  }

  return {
    id: 'claude-code',
    name: 'Claude Code',
    get models() {
      return models;
    },
    onModels: (listener) => void (modelsChanged = listener),
    detect,
    checkAccount,
    signIn,
    signInWithTerminal,
    signOut,
    run,
    context,
  };
}

/** `claude auth status` prints JSON whether or not anyone is signed in. */
export function readAuthStatus(stdout: string, problem: string): AccountCheck {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return { status: 'error', detail: problem || "Claude Code didn't report a sign-in status.", identity: null, plan: null, signInEndsAt: null };
  }
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  if (data.loggedIn !== true) return { status: 'signed-out', detail: null, identity: null, plan: null, signInEndsAt: null };
  const ends = text(data.loginExpiresAt);
  const endsAt = ends ? Date.parse(ends) : NaN;
  return {
    status: 'connected',
    detail: null,
    identity: text(data.email),
    plan: text(data.subscriptionType),
    signInEndsAt: Number.isNaN(endsAt) ? null : endsAt,
  };
}

function lastUsefulLine(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('http') && !/^(opening browser|if the browser|paste code)/i.test(l));
  return lines.at(-1) ?? null;
}
