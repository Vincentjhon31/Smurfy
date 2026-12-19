// A stand-in for the `claude` program. It prints the same JSON events the real one does (shapes recorded from 2.1.347)
// and needs no account or network. Words in the prompt choose what happens: [slow] [brief] [tool] [edit] [limit] [editlimit] [ask] [assign] [assignread] [finish] [unfinished] [finishlater] [say:text] [overloaded] [denied] [crash] [background].
// [background] starts a "server" that writes server-was-up.txt into the home folder after 4 seconds ([background:20]: 20), and its
// process number into server.pid. Like the real program, it stays open after its answer until the server ends, and then answers again.
// An account whose folder holds a file named always-limited reaches its limit on every message.
// For `npm run practice`: SMURFY_FAKE_APPROVE signs an added account in by itself, SMURFY_FAKE_RESET_SECONDS makes a limit reset that soon.
// State lives in the account's config folder, as with the real program. Each run is logged to SMURFY_FAKE_LOG.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const args = process.argv.slice(2);
const system = !process.env.CLAUDE_CONFIG_DIR;
const home = process.env.CLAUDE_CONFIG_DIR ?? process.env.SMURFY_FAKE_HOME;
const loginFile = join(home, 'fake-login.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const print = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const login = () => (existsSync(loginFile) ? JSON.parse(readFileSync(loginFile, 'utf8')) : null);
mkdirSync(join(home, 'sessions'), { recursive: true });

if (args[0] === '--version') {
  console.log(`${process.env.SMURFY_FAKE_VERSION ?? '2.1.347'} (Claude Code)`);
} else if (args[0] === 'auth') {
  await auth(args[1]);
} else if (option('--input-format') === 'stream-json') {
  await answer();
} else {
  await run();
}

async function auth(action) {
  if (action === 'status') {
    const who = login();
    console.log(JSON.stringify(who ? { loggedIn: true, authMethod: 'claude.ai', ...who } : { loggedIn: false, authMethod: 'none', loginExpiresAt: null }, null, 2));
    process.exitCode = who ? 0 : 1;
  } else if (action === 'login') {
    console.log("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?fake=1\nPaste code here if prompted >");
    if (process.env.SMURFY_FAKE_APPROVE) writeFileSync(join(home, 'approve.json'), JSON.stringify({ email: process.env.SMURFY_FAKE_APPROVE, subscriptionType: 'max' }));
    const until = Date.now() + 30000;
    while (!existsSync(join(home, 'approve.json')) && Date.now() < until) await sleep(50);
    if (!existsSync(join(home, 'approve.json'))) process.exit(1);
    writeFileSync(loginFile, readFileSync(join(home, 'approve.json')));
    rmSync(join(home, 'approve.json'));
  } else if (action === 'logout') {
    rmSync(loginFile, { force: true });
  }
}

/** Questions about Claude Code itself, as Anthropic's SDK asks them. Shapes recorded from 2.1.348. */
async function answer() {
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk;
    if (text.includes('\n')) break;
  }
  const { request_id, request } = JSON.parse(text);
  const effort = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] };
  const full = !existsSync(join(home, 'compacted'));
  const response =
    request.subtype === 'initialize'
      ? {
          models: [
            { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5', ...effort },
            { value: 'opus', displayName: 'Opus 5.5', description: 'For complex work and everyday tasks', ...effort },
            { value: 'sonnet', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', ...effort },
            { value: 'haiku', displayName: 'Haiku 5.5', description: 'Fastest for quick answers', ...effort },
            { value: 'claude-opus-4-6', displayName: 'Opus 4.6', description: 'For complex work and everyday tasks', overflow: true, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
            { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', overflow: true },
          ],
        }
      : {
          categories: [
            { name: 'System tools', tokens: 39000, kind: 'used' },
            { name: 'MCP tools', tokens: 0, kind: 'used' },
            { name: 'MCP tools (deferred)', tokens: 38000, kind: 'deferred' },
            { name: 'Messages', tokens: full ? 121000 : 2000, kind: 'used' },
            { name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
            { name: 'Free space', tokens: full ? 807000 : 926000, kind: 'free' },
          ],
          totalTokens: existsSync(join(home, 'short')) ? 170000 : full ? 160000 : 41000,
          maxTokens: 1000000,
        };
  print({ type: 'control_response', response: { subtype: 'success', request_id, response } });
}

async function run() {
  let prompt = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) prompt += chunk;
  // Only the newest message chooses what happens; an earlier one may be quoted above it.
  const last = prompt.split('My new message:\n').at(-1).trim();
  const step = last.split('\n\nYour step:\n')[1]?.split('\n\nWhen it counts as done:')[0].split('\n\nEnd with a short report')[0];
  const cue = step ?? (last.startsWith('Report on') ? '' : last.split('\n\nThis task comes')[0]); // a report quotes another agent's words
  const again = /was not accepted|sent this work back|wants changes|was not finished before|was done again/.test(last.split('\n\nYour step:\n')[0]);
  const resume = option('--resume');
  if (process.env.SMURFY_FAKE_LOG) {
    appendFileSync(
      process.env.SMURFY_FAKE_LOG,
      `${JSON.stringify({ args, prompt, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null, system, leaked: Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE)/i.test(k) && k !== 'CLAUDE_CONFIG_DIR' && k !== 'CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT') })}\n`,
    );
  }
  if (resume && !existsSync(join(home, 'sessions', resume))) {
    const text = `No conversation found with session ID: ${resume}`;
    print({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resume, errors: [text], startup_failure_reason: 'resume_target_not_found' });
    console.error(text);
    process.exit(1);
  }
  const session_id = resume ?? randomUUID();
  const model = option('--model') ? `claude-${option('--model')}-5-5` : 'claude-opus-5-5';
  print({ type: 'system', subtype: 'init', session_id, model, tools: [], permissionMode: option('--permission-mode') });

  const fail = (error, text, extra = {}) => {
    print({ type: 'assistant', parent_tool_use_id: null, session_id, error, is_api_error_message: true, message: { id: randomUUID(), model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } });
    print({ type: 'result', subtype: 'success', is_error: true, session_id, terminal_reason: 'api_error', result: text, permission_denials: [], duration_ms: 12, ...extra });
    process.exit(1);
  };
  if (!login()) fail('authentication_failed', 'Not logged in · Please run /login');

  const words = async (text, delay) => {
    const id = `msg_${randomUUID()}`;
    print({ type: 'stream_event', parent_tool_use_id: null, session_id, event: { type: 'message_start', message: { id } } });
    print({ type: 'stream_event', parent_tool_use_id: null, session_id, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    for (const word of text.split(/(?<= )/)) {
      print({ type: 'stream_event', parent_tool_use_id: null, session_id, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } } });
      if (delay) await sleep(delay);
    }
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id, model, role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 1000, cache_read_input_tokens: 158000, cache_creation_input_tokens: 900, output_tokens: 100 } } });
  };
  const resetsAt = Math.floor(Date.now() / 1000) + (Number(process.env.SMURFY_FAKE_RESET_SECONDS) || 3 * 24 * 3600);
  const usage = (status, week) =>
    print({ type: 'rate_limit_event', session_id, rate_limit_info: { status, resetsAt, rateLimitType: 'seven_day', utilization: week, unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' }, seven_day: { utilization: week, resetsAt, status } } } });

  if (cue === '/compact') {
    await sleep(300);
    writeFileSync(join(home, 'compacted'), '');
    print({ type: 'system', subtype: 'compact_boundary', session_id, compact_metadata: { trigger: 'manual', pre_tokens: 160000, post_tokens: 2000 } });
    print({ type: 'result', subtype: 'success', is_error: false, session_id, result: '', permission_denials: [], usage: { input_tokens: 0, output_tokens: 0 } });
    return;
  }
  if (cue.includes('[crash]')) {
    console.error('Segmentation fault, more or less');
    process.exit(3);
  }
  if (cue.includes('[overloaded]')) fail('overloaded', 'API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary.');
  // Talks to Smurfy's bridge the way the real program does: an MCP tools/call over HTTP.
  const bridge = async (name, input) => {
    const { url, headers } = JSON.parse(option('--mcp-config')).mcpServers.smurfy;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: headers.Authorization.replace('${SMURFY_BRIDGE_TOKEN}', process.env.SMURFY_BRIDGE_TOKEN) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }),
    });
    return (await response.json()).result;
  };
  let said = '';
  const asked = [];
  if (cue.includes('[ask]')) {
    const id = `toolu_${randomUUID()}`;
    const input = { command: /\[ask\] run (.+)/.exec(cue)?.[1] ?? 'node build.js' };
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id: `msg_${randomUUID()}`, model, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
    const answer = JSON.parse((await bridge('approve', { tool_name: 'Bash', input, tool_use_id: id })).content[0].text);
    const allowed = answer.behavior === 'allow';
    if (allowed) writeFileSync(join(process.cwd(), 'built.txt'), answer.updatedInput.command);
    else {
      said = answer.message;
      asked.push({ tool_name: 'Bash', tool_use_id: id });
    }
    print({ type: 'user', parent_tool_use_id: null, session_id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: !allowed, content: 'x' }] } });
  }
  if (cue.includes('[assign]') || cue.includes('[assignread]')) {
    const can_edit = cue.includes('[assign]');
    const result = await bridge('assign_task', { title: 'Write docs', instructions: can_edit ? '[edit] the docs' : 'review the code', can_edit });
    said = result.content[0].text;
  }
  const editing = cue.includes('[edit]') || cue.includes('[editlimit]');
  if (editing) {
    const id = `toolu_${randomUUID()}`;
    const file_path = join(process.cwd(), 'feature.txt');
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id: `msg_${randomUUID()}`, model, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path, content: 'new' } }] } });
    writeFileSync(file_path, 'new');
    appendFileSync(join(process.cwd(), 'existing.txt'), ' changed');
    print({ type: 'user', parent_tool_use_id: null, session_id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  }
  if (cue.includes('[editlimit]')) {
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id: `msg_${randomUUID()}`, model, role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: 'Bash', input: { command: 'php artisan migrate' } }] } });
  }
  if (cue.includes('[finish') || cue.includes('[unfinished]')) {
    const done = cue.includes('[finish]') || (cue.includes('[finishlater]') && again);
    await bridge('finish_step', { done, summary: done ? 'All good' : 'The login test fails' });
  }
  if (cue.includes('[limit]') || cue.includes('[editlimit]') || existsSync(join(home, 'always-limited'))) {
    await words('I started on this. ', 0);
    usage('rejected', 1);
    fail('rate_limit', `You've hit your weekly limit · resets ${process.env.SMURFY_FAKE_RESET_SECONDS ? 'in a minute' : 'Fri 8:00am'}`);
  }
  if (cue.includes('[tool]') || cue.includes('[denied]')) {
    await words('Let me look at the file.', 0);
    const id = `toolu_${randomUUID()}`;
    const denied = cue.includes('[denied]');
    const use = denied ? { name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } } : { name: 'Read', input: { file_path: join(process.cwd(), 'routes', 'web.php') } };
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id: `msg_${randomUUID()}`, model, role: 'assistant', content: [{ type: 'tool_use', id, ...use }] } });
    await sleep(150);
    print({ type: 'user', parent_tool_use_id: null, session_id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: denied, content: denied ? 'Permission denied' : '<?php' }] } });
    if (denied) asked.push({ tool_name: 'Bash', tool_use_id: id });
  }
  const lifetime = /\[background(?::(\d+))?\]/.exec(cue);
  const server = lifetime ? spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(join(home, 'server-was-up.txt'))}, 'yes'), ${Number(lifetime[1] ?? 4) * 1000})`], { stdio: 'ignore', detached: true, windowsHide: true }) : null; // detached: outside Node's job, as with the real program
  if (server) {
    writeFileSync(join(home, 'server.pid'), String(server.pid));
    const id = 'toolu_server';
    print({ type: 'assistant', parent_tool_use_id: null, session_id, message: { id: `msg_${randomUUID()}`, model, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'node server.js', description: 'Start the server', run_in_background: true } }] } });
    print({ type: 'system', subtype: 'task_started', session_id, task_id: 'b1', tool_use_id: id, description: 'Start the server', task_type: 'local_bash' });
    print({ type: 'system', subtype: 'background_tasks_changed', session_id, tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Start the server', start_time: Date.now() }] });
    print({ type: 'user', parent_tool_use_id: null, session_id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Started in the background' }] } });
  }
  if (cue.includes('[brief]')) await words('word '.repeat(50).trim(), 40); // about two seconds
  else if (cue.includes('[slow]')) await words('word '.repeat(400).trim(), 40);
  else await words(`${said ? `${said} ` : ''}You said: **${cue.trim() || last}**${/\[say:(.+?)\]/.exec(cue)?.[1] ?? ''}`, 5);
  usage('allowed', 0.42);
  writeFileSync(join(home, 'sessions', session_id), '');
  print({ type: 'result', subtype: 'success', is_error: false, session_id, result: 'done', duration_ms: 1234, permission_denials: asked, modelUsage: { [model]: { contextWindow: 1000000 } }, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 7 } });
  if (server) {
    await new Promise((done) => server.on('exit', done));
    print({ type: 'system', subtype: 'task_notification', session_id, task_id: 'b1', status: 'completed' });
    print({ type: 'system', subtype: 'background_tasks_changed', session_id, tasks: [] });
    print({ type: 'system', subtype: 'init', session_id, model, tools: [], permissionMode: option('--permission-mode') });
    await words('The server stopped.', 0);
    print({ type: 'result', subtype: 'success', is_error: false, session_id, result: 'The server stopped.', permission_denials: [], usage: { input_tokens: 10, output_tokens: 7 } });
  }
}
