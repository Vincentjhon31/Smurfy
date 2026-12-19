import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readAuthStatus } from '../src/main/providers/claude-code';
import { bridgeEnv, claudeEnv, findSignInPage, isOlder, parseVersion, runArgs } from '../src/main/providers/claude-code/command';
import { classifyClaudeFailure } from '../src/main/providers/claude-code/errors';
import { ClaudeStreamParser, summarizeTool } from '../src/main/providers/claude-code/parser';
import { commandOf, descendants, stillRunning } from '../src/main/providers/claude-code/left-running';
import type { RunEvent, RunRequest } from '../src/main/providers/types';

const exit = { code: 0, stderr: '', cancelled: false };
const system = { id: 's', kind: 'system' as const, configDir: null };
const textOf = (events: RunEvent[]) => events.map((e) => (e.type === 'text' ? e.delta : '')).join('');

describe('reading Claude Code output', () => {
  it('understands a run recorded from the real program', () => {
    const parser = new ClaudeStreamParser();
    const events = readFileSync('tests/fixtures/claude-run.jsonl', 'utf8').split('\n').flatMap((l) => parser.push(l));
    expect(textOf(events)).toBe('ok'); // streamed once, not repeated by the full message that follows
    expect(events[0]).toMatchObject({ type: 'session', model: 'claude-haiku-5-5' });
    const usage = events.find((e) => e.type === 'usage');
    expect(usage).toMatchObject({ limited: false });
    expect(usage?.type === 'usage' && usage.windows).toContainEqual({ id: 'seven_day', utilization: 0.97, resetsAt: 1797552000000 });
    expect(parser.finish(exit)).toMatchObject({ status: 'complete', error: null, finalText: 'ok', inputTokens: 43822, outputTokens: 4 });
  });

  it('separates text around tool calls and tracks each tool', () => {
    const parser = new ClaudeStreamParser();
    const assistant = (id: string, content: unknown[], parent: string | null = null) => JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { id, content } });
    const events = [
      assistant('m1', [{ type: 'text', text: 'Looking.' }]),
      assistant('m2', [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'C:\\app\\src\\a.ts' } }]),
      assistant('sub', [{ type: 'text', text: 'subagent chatter' }], 't1'),
      JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true }] } }),
      assistant('m3', [{ type: 'text', text: 'Done.' }]),
      'not json at all',
      '{"type":"something_new"}',
    ].flatMap((l) => parser.push(l));
    expect(textOf(events)).toBe('Looking.\n\nDone.');
    expect(events.find((e) => e.type === 'tool-start')).toMatchObject({ tool: { name: 'Edit', summary: 'a.ts', state: 'running' } });
    expect(events.find((e) => e.type === 'tool-end')).toEqual({ type: 'tool-end', id: 't1', state: 'failed' });
  });

  it('treats is_error as failure even when the subtype says success', () => {
    const parser = new ClaudeStreamParser();
    parser.push(JSON.stringify({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', is_api_error_message: true, message: { id: 'x', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } }));
    parser.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }));
    expect(parser.finish({ ...exit, code: 1 })).toMatchObject({ status: 'failed', finalText: null, error: { kind: 'auth', message: 'Not logged in · Please run /login' } });
  });

  it('reports a crash with what the program printed, and a cancel as stopped', () => {
    expect(new ClaudeStreamParser().finish({ code: 3, stderr: 'boom', cancelled: false })).toMatchObject({ status: 'failed', error: { kind: 'unknown', message: 'boom' } });
    expect(new ClaudeStreamParser().finish({ code: 1, stderr: '', cancelled: true })).toMatchObject({ status: 'stopped', error: null });
  });

  it('knows when the answer is complete, and when Claude Code waits for background commands after it', () => {
    const parser = new ClaudeStreamParser();
    const push = (event: object) => parser.push(JSON.stringify(event));
    push({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-5' });
    push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Start the server' }] });
    push({ type: 'result', subtype: 'success', is_error: false, result: 'From a subagent', parent_tool_use_id: 't1' });
    expect(parser.answered).toBe(false); // only the main conversation's answer ends a reply
    push({ type: 'result', subtype: 'success', is_error: false, result: 'It runs at http://127.0.0.1:8000' });
    expect([parser.answered, parser.waiting, parser.continuing]).toEqual([true, true, false]);
    expect(parser.finish({ code: null, stderr: '', cancelled: false })).toMatchObject({ status: 'complete', finalText: 'It runs at http://127.0.0.1:8000' });
    push({ type: 'system', subtype: 'task_notification', task_id: 'b1' }); // the server ended, and it would answer again
    expect(parser.continuing).toBe(true);
  });

  it('finds the programs left running, each once, and says what each is for', () => {
    const at = (pid: number, parent: number, name: string, command: string, started = 10) => ({ pid, parent, name, command, started });
    const shell = `bash.exe -c "source snap.sh && { eval 'cd \\"D:/ARMS\\" && php -S 127.0.0.1:8000 -t public' < /dev/null; }"`;
    const before = [
      at(1, 0, 'claude.exe', 'claude -p', 5),
      at(2, 1, 'bash.exe', shell),
      at(3, 2, 'php.exe', 'php -S 127.0.0.1:8000 -t public'),
      at(4, 1, 'node.exe', 'node mcp-server.js'),
      at(5, 1, 'old.exe', 'started before claude: its number was reused', 1),
    ];
    const started = descendants(before, 1, 5);
    expect(started.map((p) => p.pid)).toEqual([2, 4, 3]);
    const now = [before[1]!, before[2]!]; // the tool server ended with it
    const tasks = [{ description: 'Start ARMS', command: 'cd "D:/ARMS" && php -S 127.0.0.1:8000 -t public' }];
    expect(stillRunning(started, now, tasks)).toEqual([{ pid: 2, started: 10, name: 'bash.exe', command: tasks[0]!.command, description: 'Start ARMS' }]);
    expect(stillRunning(started, [{ ...before[1]!, started: 99 }], tasks)).toEqual([]); // another process with the same number
    expect(commandOf(shell)).toBe('cd "D:/ARMS" && php -S 127.0.0.1:8000 -t public');
  });

  it('describes tools in a few words', () => {
    expect(summarizeTool('Bash', { command: 'npm test\nsecond line' })).toBe('npm test');
    expect(summarizeTool('Grep', { pattern: 'TODO', path: 'C:\\app' })).toBe('TODO');
    expect(summarizeTool('Read', { file_path: '/home/me/app/a.ts' })).toBe('a.ts');
    expect(summarizeTool('Mystery', {})).toBe('');
  });
});

describe('telling failures apart', () => {
  const kind = (text: string, extra: Partial<Parameters<typeof classifyClaudeFailure>[0]> = {}) =>
    classifyClaudeFailure({ text, code: null, startupFailure: null, limited: false, resetsAt: null, ...extra }).kind;

  it('recognizes real usage limits', () => {
    for (const text of ["You've hit your session limit · resets 3:45pm", "You've hit your weekly limit", 'You’ve hit your Opus limit', "You've hit your Sonnet limit"]) {
      expect(kind(text), text).toBe('usage_limit');
    }
    expect(classifyClaudeFailure({ text: "You've hit your weekly limit", code: 'rate_limit', startupFailure: null, limited: true, resetsAt: 5 }).resetsAt).toBe(5);
  });

  it('never mistakes anything else for a usage limit', () => {
    expect(kind('API Error: Server is temporarily limiting requests (not your usage limit)', { code: 'rate_limit', limited: true })).toBe('rate_limited');
    expect(kind('API Error: Request rejected (429)', { code: 'rate_limit' })).toBe('rate_limited');
    expect(kind('API Error: Repeated 529 Overloaded errors. The API is at capacity', { code: 'overloaded' })).toBe('server');
    expect(kind("API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment.")).toBe('server');
    expect(kind('API Error: No response from API')).toBe('network');
    expect(kind('Request timed out')).toBe('network');
    for (const text of ['Not logged in · Please run /login', 'Login expired · Please run /login', 'Invalid API key', 'API Error: 401 Invalid authentication credentials', 'Failed to authenticate: OAuth token revoked', 'Your Claude session has expired. Sign in again to continue (claude auth login).', 'Your organization has disabled Claude subscription access']) {
      expect(kind(text), text).toBe('auth');
    }
    expect(kind('Credit balance is too low')).toBe('billing');
    expect(kind('No conversation found with session ID: 1')).toBe('session_missing');
    expect(kind('Something new')).toBe('unknown');
  });
});

describe('starting Claude Code', () => {
  const request: RunRequest = { prompt: 'secret prompt', attachments: [], folders: [], readable: [], cwd: 'C:\\app', account: system, resumeSessionId: null, model: null, effort: null, permissionMode: 'read-only', instructions: null, bridge: null, approve: null };

  it('removes inherited keys and tokens, so the chosen account is the one used', () => {
    const base = { PATH: 'x', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDECODE: '1', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\bash.exe', CLAUDE_CONFIG_DIR: 'C:\\mine' };
    expect(claudeEnv({ id: 'a', kind: 'profile', configDir: 'C:\\accounts\\a' }, base)).toEqual({ PATH: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\bash.exe', CLAUDE_CONFIG_DIR: 'C:\\accounts\\a' });
    expect(claudeEnv(system, base)).toEqual({ PATH: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\bash.exe', CLAUDE_CONFIG_DIR: 'C:\\mine' });
  });

  it('gives read-only runs only reading tools, and never puts the prompt on the command line', () => {
    const readOnly = runArgs(request);
    expect(readOnly[readOnly.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,WebFetch,WebSearch');
    expect(readOnly).toContain('--strict-mcp-config');
    expect(readOnly.join(' ')).not.toContain('secret prompt');
    const editing = runArgs({ ...request, permissionMode: 'edit-files', model: 'opus', resumeSessionId: 'abc', instructions: ' Use tabs. ' });
    expect(editing.join(' ')).toContain('--permission-mode acceptEdits');
    expect(editing.join(' ')).toContain('--model opus --resume abc --append-system-prompt Use tabs.');
    const auto = runArgs({ ...request, permissionMode: 'auto', effort: 'xhigh' });
    expect(auto.join(' ')).toContain('--permission-mode auto --effort xhigh');
    for (const args of [readOnly, editing, auto]) {
      expect(args.join(' ')).toContain('--permission-prompts none');
      expect(args.join(' ')).not.toMatch(/bypass|dangerously/i);
    }
  });

  it('sends permission questions to the bridge, and keeps its token off the command line', () => {
    const bridge = { url: 'http://127.0.0.1:5000/mcp', token: 'f'.repeat(64), toolNames: ['assign_task', 'list_tasks'] };
    const args = runArgs({ ...request, permissionMode: 'ask-first', bridge }).join(' ');
    expect(args).toContain('--permission-mode manual');
    expect(args).toContain('--permission-prompt-tool mcp__smurfy__approve');
    expect(args).toContain('--allowedTools mcp__smurfy__assign_task mcp__smurfy__list_tasks --');
    expect(args).toContain('"Authorization":"Bearer ${SMURFY_BRIDGE_TOKEN}"');
    expect(args).not.toContain(bridge.token);
    expect(args).not.toContain('--permission-prompts none');
    expect(bridgeEnv(bridge)).toMatchObject({ SMURFY_BRIDGE_TOKEN: bridge.token, CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0' });
  });

  it('compares versions and accepts only Anthropic sign-in pages', () => {
    expect(parseVersion('2.1.347 (Claude Code)')).toBe('2.1.347');
    expect(isOlder('2.1.99', '2.1.259')).toBe(true);
    expect(isOlder('2.2.0', '2.1.259')).toBe(false);
    expect(findSignInPage('visit:\nhttps://claude.ai/oauth/authorize?x=1\nPaste')).toBe('https://claude.ai/oauth/authorize?x=1');
    expect(findSignInPage('https://claude.ai.evil.example/x https://notclaude.ai/x http://claude.ai/x')).toBeNull();
  });

  it('reads the sign-in status', () => {
    expect(readAuthStatus('{"loggedIn":false,"authMethod":"none"}', '')).toMatchObject({ status: 'signed-out', identity: null });
    expect(readAuthStatus('{"loggedIn":true,"email":"a@b.c","subscriptionType":"max","loginExpiresAt":"2027-01-11T13:44:29.991Z"}', '')).toMatchObject({ status: 'connected', identity: 'a@b.c', plan: 'max', signInEndsAt: Date.parse('2027-01-11T13:44:29.991Z') });
    expect(readAuthStatus('garbage', 'it broke')).toMatchObject({ status: 'error', detail: 'it broke' });
  });
});
