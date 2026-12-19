import { describe, expect, it } from 'vitest';
import { collect, launch, lineReader } from '../src/main/providers/process';

const node = process.execPath;
const env = process.env;

describe('starting programs', () => {
  it('collects output, exit codes and input', async () => {
    const out = await collect(node, ['-e', 'console.log("héllo"); console.error("oops"); process.exit(3)'], { env, timeoutMs: 20_000 });
    expect(out).toEqual({ code: 3, stdout: 'héllo\n', stderr: 'oops\n', error: null });
    let echoed = '';
    await launch(node, ['-e', 'process.stdin.pipe(process.stdout)'], { env, input: 'ünï "quotes" %PATH% & more', onStdout: (d) => (echoed += d) }).closed;
    expect(echoed).toBe('ünï "quotes" %PATH% & more');
  });

  it('passes arguments untouched, without a shell', async () => {
    const tricky = ['a b', '"quoted"', '& echo hacked', '%USERNAME%', 'back\\slash\\', 'line\nbreak'];
    const out = await collect(node, ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...tricky], { env, timeoutMs: 20_000 });
    expect(JSON.parse(out.stdout)).toEqual(tricky);
  });

  it('reports a program that is missing or too slow', async () => {
    expect(await collect('C:\\nowhere\\nothing.exe', [], { env, timeoutMs: 20_000 })).toMatchObject({ code: null, error: expect.stringContaining('ENOENT') });
    expect(await collect(node, ['-e', 'setInterval(() => {}, 1000)'], { env, timeoutMs: 700 })).toMatchObject({ code: null, error: expect.stringContaining('did not answer') });
  });

  it('ends a program together with the programs it started', async () => {
    let childPid = 0;
    const program = launch(node, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); console.log(c.pid); setInterval(() => {}, 1000)`], {
      env,
      input: null,
      onStdout: (d) => (childPid = Number(d)),
    });
    while (!childPid) await new Promise((r) => setTimeout(r, 20));
    program.kill();
    await program.closed;
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(childPid, 0)).toThrow(); // signal 0 only asks whether it exists
  });

  it('can end a program alone, and leave what it started running', async () => {
    let childPid = 0;
    // detached: Node puts what it starts in a job that Windows ends together with it. Claude Code's background commands are in none.
    const program = launch(node, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true }); console.log(c.pid); setInterval(() => {}, 1000)`], {
      env,
      input: null,
      onStdout: (d) => (childPid = Number(d)),
    });
    while (!childPid) await new Promise((r) => setTimeout(r, 20));
    program.killAlone();
    await program.closed;
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(childPid, 0)).not.toThrow();
    process.kill(childPid);
  });

  it('never blocks the caller while a program starts', async () => {
    const started = performance.now();
    const programs = Array.from({ length: 8 }, () => collect(node, ['--version'], { env, timeoutMs: 60_000 }));
    expect(performance.now() - started).toBeLessThan(250); // eight launches on this thread would take far longer
    expect((await Promise.all(programs)).every((p) => p.code === 0)).toBe(true);
  });

  it('splits lines across pieces', () => {
    const lines: string[] = [];
    const reader = lineReader((l) => lines.push(l));
    for (const piece of ['{"a"', ':1}\n\n{"b":2}\n{"c"', ':3}']) reader.push(piece);
    reader.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });
});
