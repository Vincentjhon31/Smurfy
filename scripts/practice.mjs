// Opens a practice copy of Smurfy with a pretend Claude, to try things that are hard to reach for real, such as a plan limit.
//   npm run practice
// It uses no account, no plan and no internet, and it can't see your real conversations. Everything in it is deleted when you close it.
// Words in a message choose what the pretend Claude does: [limit] reaches the plan limit, which resets after a minute.
// [editlimit], [ask], [slow] and the others are explained in tests/fixtures/fake-claude.mjs.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const electron = createRequire(import.meta.url)('electron'); // the path of electron.exe
const root = mkdtempSync(join(tmpdir(), 'smurfy-practice-'));
const home = join(root, 'claude-home');
mkdirSync(home);
writeFileSync(join(home, 'fake-login.json'), JSON.stringify({ email: 'first@practice.example', subscriptionType: 'pro' }));

const app = spawn(electron, [resolve('out/main/index.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    SMURFY_USER_DATA: join(root, 'data'),
    SMURFY_CLAUDE_COMMAND: JSON.stringify([process.execPath, resolve('tests/fixtures/fake-claude.mjs')]),
    SMURFY_COPILOT_COMMAND: 'none',
    SMURFY_FAKE_HOME: home,
    SMURFY_FAKE_APPROVE: 'second@practice.example', // an added account signs in by itself
    SMURFY_FAKE_RESET_SECONDS: '60',
    ELECTRON_RENDERER_URL: '',
  },
});
console.log('\nThis is the practice copy. Send a message with [limit] in it to reach a pretend plan limit.\n');
app.on('exit', (code) => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  process.exit(code ?? 0);
});
