// One conversation with a running program that speaks JSON-RPC, one message per line, over its input and output.
// Copilot (over ACP) and Codex (its app server) both do.
import type { Command } from '../claude-code/command';
import { launch, lineReader } from '../process';
import type { Json } from './translate';

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
export const AUTH_REQUIRED = -32000;
export const HELLO: Json = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'smurfy', version: '1' } };

export interface Handlers {
  /** Copilot's session/update. */
  onUpdate?: (update: Json) => void;
  /** Any other message the program sends without expecting an answer. */
  onNotify?: (method: string, params: Json) => void;
  /** Answers a question of Copilot's. */
  onRequest?: (method: string, params: Json) => Promise<unknown>;
}

export function connect(
  command: Command,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; /** For messages about it. */ name?: string },
  handlers: Handlers = {},
) {
  const { name = 'GitHub Copilot', ...where } = options;
  const waiting = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  let next = 1;
  let stderr = '';
  let gone: Error | null = null;

  const lines = lineReader((line) => {
    let m: { id?: number; method?: string; params?: Json; result?: Json; error?: { code: number; message: string } };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      return; // not a message
    }
    if (m.method === 'session/update') handlers.onUpdate?.((m.params?.update ?? {}) as Json);
    else if (m.method !== undefined && m.id === undefined) handlers.onNotify?.(m.method, m.params ?? {});
    else if (m.method !== undefined && m.id !== undefined) {
      const { id, method, params } = m;
      const answer = handlers.onRequest?.(method, params ?? {}) ?? Promise.reject(new Error('Not supported'));
      void answer.then(
        (result) => send({ id, result }),
        () => send({ id, error: { code: -32601, message: 'Not supported' } }),
      );
    } else if (m.id !== undefined) {
      const entry = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) entry?.reject(new RpcError(m.error.code, m.error.message));
      else entry?.resolve(m.result ?? {});
    }
  });

  const program = launch(command.file, [...command.prefixArgs, ...args], {
    ...where,
    input: null,
    onStdout: lines.push,
    onStderr: (data) => {
      stderr = (stderr + data).slice(-8000);
    },
  });
  const send = (message: object) => program.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const closed = program.closed.then(({ code, error }) => {
    gone = new Error(error ?? (stderr.trim() || `${name} ended with code ${code ?? 'unknown'}.`));
    for (const { reject } of waiting.values()) reject(gone);
    waiting.clear();
  });

  return {
    call: (method: string, params: Json): Promise<Json> =>
      new Promise((resolve, reject) => {
        if (gone) return reject(gone);
        const id = next++;
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
      }),
    tell: (method: string, params: Json) => send({ method, params }),
    /** Lets it put its session away, and ends it if that takes too long. */
    async end(): Promise<void> {
      program.endInput();
      const timer = setTimeout(() => program.kill(), 4000);
      await closed;
      clearTimeout(timer);
    },
    kill: () => program.kill(),
    killNow: () => program.killNow(),
    /** Settles when the program has ended. */
    closed,
  };
}
export type Connection = ReturnType<typeof connect>;
