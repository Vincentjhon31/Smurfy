// How a running agent talks back to Smurfy: a small MCP server on this computer only.
// It answers Claude Code's permission questions (--permission-prompt-tool) and offers the tools for handing out tasks.
//
// Each run gets its own random token, valid until the run ends. The token decides which conversation is speaking,
// so one agent can never act as another. The server listens on 127.0.0.1 and refuses anything sent by a web page.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApprovalAnswer } from './approvals';

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Returns what the agent is told. Throwing tells the agent it failed, and why. */
  call(input: Record<string, unknown>, signal: AbortSignal): Promise<string>;
}

export interface BridgeSession {
  /** The program gives up on a tool after a few minutes, unless it hears that something is still going on. */
  impatient?: boolean;
  approve(tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ApprovalAnswer>;
  tools: BridgeTool[];
}

/** What the provider needs to reach the bridge. */
export interface BridgeLink {
  url: string;
  token: string;
  toolNames: string[];
}

const MAX_BODY = 8 * 1024 * 1024;
const SIGN_OF_LIFE_MS = 20_000;
export const APPROVE = 'approve';

export function createBridge() {
  const sessions = new Map<string, BridgeSession>();
  let starting: Promise<number> | null = null;
  let server: Server | null = null;

  function listen(): Promise<number> {
    starting ??= new Promise<number>((resolve, reject) => {
      const created = createServer((req, res) => void handle(req, res).catch(() => res.headersSent || res.writeHead(500).end()));
      // A person may take hours to answer.
      created.requestTimeout = 0;
      created.timeout = 0;
      created.once('error', reject);
      created.listen(0, '127.0.0.1', () => resolve((created.address() as AddressInfo).port));
      created.unref();
      server = created;
    }).catch((error: unknown) => {
      starting = null;
      throw error;
    });
    return starting;
  }

  async function open(session: BridgeSession): Promise<{ link: BridgeLink; close(): void }> {
    const port = await listen();
    const token = randomBytes(32).toString('hex');
    sessions.set(token, session);
    return {
      link: { url: `http://127.0.0.1:${port}/mcp`, token, toolNames: session.tools.map((t) => t.name) },
      close: () => void sessions.delete(token),
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { port } = server!.address() as AddressInfo;
    // Browsers always name the page a request comes from, and a rebound DNS name shows up in Host.
    if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}`) return void res.writeHead(403).end();
    const session = sessions.get(/^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    if (!session) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end(); // no server-sent stream
    const body = await read(req);
    if (body === null) return void res.writeHead(413).end();
    let message: { id?: string | number; method?: string; params?: Record<string, unknown> };
    try {
      message = JSON.parse(body) as typeof message;
    } catch {
      return void res.writeHead(400).end();
    }
    if (message.id === undefined) return void res.writeHead(202).end(); // a notification

    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const progressToken = asObject(message.params?._meta).progressToken;
    if (session.impatient && message.method === 'tools/call' && progressToken !== undefined) return stream(res, message.id, progressToken, respond(session, message.method, message.params ?? {}, gone.signal));
    const answer = await respond(session, message.method ?? '', message.params ?? {}, gone.signal);
    if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer }));
  }

  /** Answers as a stream of events, with a sign of life until the answer is there. The user may take hours. */
  async function stream(res: ServerResponse, id: string | number, progressToken: unknown, answer: Promise<object>): Promise<void> {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.flushHeaders();
    const send = (data: object) => !res.destroyed && res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', ...data })}\n\n`);
    let progress = 0;
    const timer = setInterval(() => send({ method: 'notifications/progress', params: { progressToken, progress: ++progress } }), SIGN_OF_LIFE_MS);
    try {
      send({ id, ...(await answer) });
    } finally {
      clearInterval(timer);
      res.end();
    }
  }

  async function respond(session: BridgeSession, method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    switch (method) {
      case 'initialize':
        return { result: { protocolVersion: params.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'smurfy', version: '1' } } };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return {
          result: {
            tools: [
              {
                name: APPROVE,
                description: 'Asks the user whether an action is allowed.',
                inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
              },
              ...session.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
            ],
          },
        };
      case 'tools/call': {
        const input = asObject(params.arguments);
        const say = (text: string, isError = false) => ({ result: { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) } });
        if (params.name === APPROVE) {
          const requested = asObject(input.input);
          const answer = await session.approve(String(input.tool_name ?? 'a tool'), requested, signal);
          return say(JSON.stringify(answer.allowed ? { behavior: 'allow', updatedInput: requested } : { behavior: 'deny', message: answer.reason }));
        }
        const tool = session.tools.find((t) => t.name === params.name);
        if (!tool) return { error: { code: -32602, message: `Unknown tool: ${String(params.name)}` } };
        try {
          return say(await tool.call(input, signal));
        } catch (error) {
          return say((error as Error).message, true);
        }
      }
      default:
        return { error: { code: -32601, message: 'Method not found' } };
    }
  }

  return {
    open,
    stop(): void {
      sessions.clear();
      server?.close();
      server?.closeAllConnections();
      server = null;
      starting = null;
    },
  };
}
export type Bridge = ReturnType<typeof createBridge>;

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

async function read(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
