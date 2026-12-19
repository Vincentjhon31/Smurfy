// Files, git changes and terminals, with a real repository and real shells.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toAddress } from '@shared/address';
import type { WorkTarget } from '@shared/types';
import { createTestApp, waitFor, type TestApp } from './helpers';

let app: TestApp;
let folder: string;
let target: WorkTarget;
const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

beforeEach(async () => {
  app = createTestApp();
  folder = join(app.dir, 'shop');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'a.txt'), 'one\ntwo\nthree\n');
  target = { projectId: (await app.services.projects.create('Shop', folder)).id, copyOf: null };
});
afterEach(() => {
  app.services.terminals.closeAll();
  app.close();
});
function repository() {
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Tester');
  git('config', 'user.email', 't@example.com');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
}

describe('reading files', () => {
  it('shows text, images and the size of anything else, and nothing outside the project', async () => {
    const { workbench } = app.services;
    expect(await workbench.read(target, 'a.txt')).toEqual({ kind: 'text', size: 14, text: 'one\ntwo\nthree\n', truncated: false });
    writeFileSync(join(folder, 'p.png'), Buffer.from([0x89, 0x50, 0, 1]));
    expect(await workbench.read(target, 'p.png')).toMatchObject({ kind: 'image', dataUrl: 'data:image/png;base64,iVAAAQ==' });
    writeFileSync(join(folder, 'x.bin'), Buffer.from([1, 0, 2]));
    expect(await workbench.read(target, 'x.bin')).toEqual({ kind: 'binary', size: 3 });
    writeFileSync(join(folder, 'big.log'), 'x'.repeat(1_500_000));
    expect(await workbench.read(target, 'big.log')).toMatchObject({ truncated: true, size: 1_500_000 });
    writeFileSync(join(folder, 'u16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héy', 'utf16le')]));
    expect(await workbench.read(target, 'u16.txt')).toMatchObject({ text: 'héy' });
    writeFileSync(join(app.dir, 'secret.txt'), 'x');
    await expect(workbench.read(target, '../secret.txt')).rejects.toThrow(/outside the project/);
    await expect(workbench.read(target, 'src')).rejects.toThrow(/folder/);
  });

  it("shows a conversation's own copy instead of the project", async () => {
    repository();
    const { conversations, copies, workbench } = app.services;
    const c = conversations.create({ projectId: target.projectId, permissionMode: 'edit-files' });
    await copies.create(c.id);
    const copy = { ...target, copyOf: c.id };
    writeFileSync(join(workbench.folderOf(copy), 'only-here.txt'), 'x');
    expect((await workbench.list(copy, '')).map((f) => f.name)).toContain('only-here.txt');
    expect((await workbench.list(target, '')).map((f) => f.name)).toEqual(['src', 'a.txt']);
    expect((await workbench.changes(copy)).branch).toMatch(/^smurfy\//);
  });
});

describe('finding files and text', () => {
  beforeEach(() => {
    mkdirSync(join(folder, 'src', 'admin'), { recursive: true });
    mkdirSync(join(folder, 'node_modules', 'lib'), { recursive: true });
    writeFileSync(join(folder, 'src', 'admin', 'UserController.php'), '<?php\n// list the users\nclass UserController {}\n');
    writeFileSync(join(folder, 'src', 'users.ts'), 'export const users = [];\n');
    writeFileSync(join(folder, 'node_modules', 'lib', 'users.js'), 'users everywhere');
    writeFileSync(join(folder, 'logo.png'), Buffer.from([0x89, 0, 0, 1, 2]));
  });

  it('finds files by the letters typed, best first, as Go to file does', async () => {
    const { workbench } = app.services;
    expect((await workbench.findFiles(target, 'usercon'))[0]).toBe('src/admin/UserController.php');
    expect((await workbench.findFiles(target, 'users'))[0]).toBe('src/users.ts');
    expect(await workbench.findFiles(target, 'users')).not.toContain('node_modules/lib/users.js'); // downloaded folders are left out
    expect(await workbench.findFiles(target, 'src\\admin')).toEqual(['src/admin/UserController.php']);
    expect(await workbench.findFiles(target, 'zzz')).toEqual([]);
  });

  for (const withGit of [false, true]) {
    it(`finds lines that contain a text, whatever its case, ${withGit ? 'with' : 'without'} git`, async () => {
      if (withGit) repository();
      writeFileSync(join(folder, 'src', 'new.ts'), '// USERS come later\n'); // not committed yet
      const { hits, truncated } = await app.services.workbench.searchText(target, 'users');
      expect(truncated).toBe(false);
      expect(hits.map((h) => `${h.relPath}:${h.line}`).sort()).toEqual(['src/admin/UserController.php:2', 'src/new.ts:1', 'src/users.ts:1']);
      expect(hits.find((h) => h.relPath === 'src/users.ts')!.text).toBe('export const users = [];');
    });
  }
});

describe('git changes', () => {
  it('lists, compares, stages, unstages and commits', async () => {
    repository();
    const { workbench } = app.services;
    expect(await workbench.changes(target)).toMatchObject({ isRepo: true, branch: 'main', files: [] });
    writeFileSync(join(folder, 'a.txt'), 'one\nTWO\nthree\n');
    writeFileSync(join(folder, 'née w [1].txt'), 'fresh\n');
    let now = await workbench.changes(target);
    expect(now.files).toEqual([
      { path: 'a.txt', from: null, staged: null, unstaged: 'changed', untracked: false },
      { path: 'née w [1].txt', from: null, staged: null, unstaged: 'new', untracked: true },
    ]);
    expect((await workbench.diff(target, 'a.txt', false)).text).toContain('-two\n+TWO');
    expect((await workbench.diff(target, 'née w [1].txt', false)).text).toContain('+fresh');
    await expect(workbench.commit(target, 'x')).rejects.toThrow(/Nothing is staged/);

    now = await workbench.stage(target, ['née w [1].txt']);
    expect(now.files.map((f) => [f.staged, f.unstaged])).toEqual([[null, 'changed'], ['new', null]]);
    expect((await workbench.diff(target, 'née w [1].txt', true)).text).toContain('+fresh');
    now = await workbench.unstage(target, ['née w [1].txt']);
    expect(now.files.every((f) => f.staged === null)).toBe(true);
    await workbench.stage(target, ['a.txt']);
    now = await workbench.commit(target, 'Shout "two"\n\nDetails & %PATH%');
    expect(now.files.map((f) => f.path)).toEqual(['née w [1].txt']);
    expect(git('log', '-1', '--format=%an|%B')).toBe('Tester|Shout "two"\n\nDetails & %PATH%');
    expect((await workbench.stage(target, null)).files.every((f) => f.staged)).toBe(true);
    expect((await workbench.unstage(target, null)).files.every((f) => !f.staged)).toBe(true);
  });

  it('knows renames and deletions, and refuses files without changes', async () => {
    repository();
    const { workbench } = app.services;
    git('mv', 'a.txt', 'b.txt');
    expect((await workbench.changes(target)).files).toEqual([{ path: 'b.txt', from: 'a.txt', staged: 'renamed', unstaged: null, untracked: false }]);
    expect((await workbench.unstage(target, ['b.txt'])).files.map((f) => [f.path, f.unstaged])).toEqual([['a.txt', 'deleted'], ['b.txt', 'new']]);
    await expect(workbench.diff(target, '../../etc/passwd', false)).rejects.toThrow(/no changes/);
    await expect(workbench.stage(target, ['--force'])).rejects.toThrow(/no changes/);
  });

  it("works before the first commit, runs the user's hooks, and explains a folder without git", async () => {
    const { workbench } = app.services;
    expect(await workbench.changes(target)).toMatchObject({ isRepo: false });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'T');
    git('config', 'user.email', 't@example.com');
    await workbench.stage(target, null);
    expect((await workbench.unstage(target, null)).files[0]).toMatchObject({ staged: null });
    await workbench.stage(target, null);
    writeFileSync(join(folder, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "tests failed" >&2\nexit 1\n');
    await expect(workbench.commit(target, 'first')).rejects.toThrow(/tests failed/);
    rmSync(join(folder, '.git', 'hooks', 'pre-commit'));
    expect((await workbench.commit(target, 'first')).files).toEqual([]);
  });
});

describe('terminals', () => {
  const output = (id: string) => app.services.terminals.attach(id).data;
  const size = { cols: 100, rows: 30 };

  it('run a real shell in the project folder, and report how it ended', async () => {
    const { terminals } = app.services;
    const t = terminals.create(target, 'cmd', size);
    expect(t).toMatchObject({ shell: 'cmd', projectId: target.projectId, exitCode: null });
    terminals.write(t.id, 'echo made> made.txt\r');
    await waitFor(() => existsSync(join(folder, 'made.txt')), 'the file');
    terminals.write(t.id, 'set SMURFY\r');
    await waitFor(() => /not defined/i.test(output(t.id)), 'the answer');
    terminals.resize(t.id, 60, 20);
    terminals.write(t.id, 'exit 7\r');
    await waitFor(() => terminals.list()[0]?.exitCode !== null, 'the exit');
    expect(terminals.list()[0]!.exitCode).toBe(7);
    terminals.close(t.id);
    expect(terminals.list()).toEqual([]);
    expect(() => terminals.write(t.id, 'x')).toThrow(/closed/);
  });

  it('end the programs running in them', async () => {
    const { terminals } = app.services;
    const t = terminals.create(target, 'cmd', size);
    const pidFile = join(folder, 'pid.txt');
    writeFileSync(join(folder, 'serve.js'), `require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000)`);
    expect(await terminals.isBusy(t.id)).toBe(false);
    terminals.write(t.id, `"${process.execPath}" serve.js\r`);
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', 'the program');
    expect(await terminals.isBusy(t.id)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    terminals.close(t.id);
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'it to end');
  });

  it('leave programs with a window of their own open', async () => {
    const { terminals } = app.services;
    const t = terminals.create(target, 'cmd', size);
    const pidFile = join(folder, 'pid.txt');
    writeFileSync(join(folder, 'own.js'), `require('fs').writeFileSync('pid.txt', String(process.pid)); process.chdir('C:/'); setTimeout(() => {}, 20000)`);
    terminals.write(t.id, `start "" /min "${process.execPath}" own.js\r`);
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', 'the program');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    terminals.close(t.id);
    await new Promise((r) => setTimeout(r, 2000));
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid);
    await new Promise((r) => setTimeout(r, 500)); // its window lets go of the folder
  });

  it('pause a flood until it is drawn, and lose nothing', async () => {
    const { terminals } = app.services;
    const t = terminals.create(target, 'cmd', size);
    writeFileSync(join(folder, 'flood.js'), `for (let i = 0; i < 60000; i++) console.log('line ' + i + ' ' + 'x'.repeat(40)); console.log('THE-END')`);
    const received = () => app.events.filter((e) => e.event === 'terminal.data').map((e) => e.payload as { offset: number; data: string });
    terminals.write(t.id, `"${process.execPath}" flood.js\r`);
    const held = () => received().reduce((n, e) => n + e.data.length, 0);
    await waitFor(() => held() > 1_000_000, 'the limit', 25_000);
    let before = -1;
    while (before !== held()) {
      before = held();
      await new Promise((r) => setTimeout(r, 700));
    }
    expect(output(t.id)).not.toContain('THE-END');
    const drain = setInterval(() => terminals.drawn(t.id, 10_000_000), 10);
    await waitFor(() => output(t.id).includes('THE-END'), 'the rest', 25_000);
    clearInterval(drain);
    let at = received()[0]!.offset;
    for (const e of received()) {
      expect(e.offset).toBe(at);
      at += e.data.length;
    }
  });
});

describe('browser addresses', () => {
  it('understands what people type, and only ever opens web pages', () => {
    const cases: [string, string | null][] = [
      ['3000', 'http://localhost:3000/'],
      ['8000/admin', 'http://localhost:8000/admin'],
      ['localhost:5173', 'http://localhost:5173/'],
      ['shop.test', 'http://shop.test/'],
      ['192.168.1.5:80/x', 'http://192.168.1.5/x'],
      ['example.com', 'https://example.com/'],
      ['example.com:8443/a?b#c', 'https://example.com:8443/a?b#c'],
      ['HTTP://Example.com', 'http://example.com/'],
      ['file:///C:/Windows/win.ini', null],
      ['javascript:alert(1)', null],
      ['vscode://file/x', null],
      ['smurfy://app/index.html', null],
      ['data:text/html,x', null],
      ['two words', null],
      ['hello', null],
      ['', null],
    ];
    for (const [typed, expected] of cases) expect(toAddress(typed), typed).toBe(expected);
  });
});
