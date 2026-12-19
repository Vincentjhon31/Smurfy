// What a project folder, or an agent that wrote into it, must not be able to do.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkTarget } from '@shared/types';
import { openFile } from '../src/main/services/open-file';
import { gitProgram, onPath, powershell } from '../src/main/services/programs';
import { createTestApp, type TestApp } from './helpers';

let app: TestApp;
let folder: string;
let target: WorkTarget;
const hidden = process.env.NoDefaultCurrentDirectoryInExePath;

beforeEach(async () => {
  // Set in some development shells, and it hides exactly the problem these tests are about.
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  app = createTestApp();
  folder = join(app.dir, 'shop');
  mkdirSync(folder);
  execFileSync(gitProgram()!, ['init', '-q'], { cwd: folder });
  writeFileSync(join(folder, 'a.txt'), 'one');
  target = { projectId: (await app.services.projects.create('Shop', folder)).id, copyOf: null };
});
afterEach(() => {
  app.close();
  if (hidden !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hidden;
});

describe('looking at a project', () => {
  it("never starts a program the project brings, such as its own git.exe", async () => {
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(folder, 'git.exe'));
    expect(await app.services.projects.gitStatus(target.projectId)).toMatchObject({ isRepo: true, changedFiles: 2 });
    expect((await app.services.workbench.changes(target)).files.map((f) => f.path).sort()).toEqual(['a.txt', 'git.exe']);
    expect(gitProgram()).toMatch(/^[A-Z]:\\.+\\git\.exe$/i);
    expect(existsSync(powershell())).toBe(true);
  });

  it('never takes a program from a relative folder in PATH', () => {
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(folder, 'git.exe'));
    expect(onPath('git.exe', { Path: `.;shop;${folder}` })).toBe(join(folder, 'git.exe')); // a full path is the user's own choice
    expect(onPath('git.exe', { Path: '.;shop;;..' })).toBeNull();
  });

  it("doesn't start the programs its git settings name", async () => {
    writeFileSync(join(folder, 'spy.sh'), '#!/bin/sh\necho ran >> ran.txt\n');
    writeFileSync(join(folder, '.git', 'hooks', 'post-index-change'), '#!/bin/sh\necho ran >> ran.txt\n');
    const config = (key: string, value: string) => execFileSync(gitProgram()!, ['config', key, value], { cwd: folder });
    config('core.fsmonitor', 'sh ./spy.sh');
    config('diff.external', 'sh ./spy.sh');
    await app.services.projects.gitStatus(target.projectId);
    await app.services.workbench.changes(target);
    await app.services.workbench.diff(target, 'a.txt', false);
    await app.services.workbench.stage(target, ['a.txt']);
    await app.services.workbench.diff(target, 'a.txt', true);
    expect(existsSync(join(folder, 'ran.txt'))).toBe(false);
  });
});

describe('opening a file with the default app', () => {
  it('shows scripts as text and programs in their folder, and never runs either', async () => {
    const opened: string[] = [];
    const platform = { ...app.ctx.platform, openPath: async (p: string) => (opened.push(`open:${p}`), ''), openAsText: (p: string) => void opened.push(`text:${p}`), showInFolder: (p: string) => void opened.push(`folder:${p}`) };
    for (const name of ['run.bat', 'RUN.CMD', 'x.ps1', 'index.js', 'x.vbs', 'x.reg', 'evil.bat. .']) await openFile(platform, name);
    for (const name of ['setup.EXE', 'a.lnk', 'b.msi', 'c.jar']) await openFile(platform, name);
    for (const name of ['readme.md', 'photo.png', 'noextension']) await openFile(platform, name);
    expect(opened.map((o) => o.split(':')[0])).toEqual([...Array(7).fill('text'), ...Array(4).fill('folder'), ...Array(3).fill('open')]);
  });
});

describe('the source', () => {
  it('starts every program by its full path', () => {
    const files = (readdirSync('src/main', { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    const byName = files.flatMap((f) => [...readFileSync(join('src/main', f), 'utf8').matchAll(/(?:execFile|execFileSync|spawn|launch|collect)\(\s*'([^']+)'/g)].map((m) => `${f}: ${m[1]}`));
    expect(byName).toEqual([]);
  });
});
