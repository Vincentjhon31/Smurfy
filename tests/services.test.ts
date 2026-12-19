import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_TITLE, titleFrom } from '../src/main/services/conversations';
import { editorUrl, parseGitStatus } from '../src/main/services/projects';
import { toFtsQuery } from '../src/main/services/search';
import { DEFAULT_SETTINGS } from '../src/main/services/settings';
import { createTestApp, type TestApp } from './helpers';

let app: TestApp;
let folder: string;

beforeEach(() => {
  app = createTestApp();
  folder = join(app.dir, 'website');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'README.md'), '# Website');
  writeFileSync(join(folder, 'src', 'app.ts'), 'export {}');
});
afterEach(() => app.close());

describe('settings', () => {
  it('returns defaults, saves changes, and survives a bad stored value', () => {
    const { settings } = app.services;
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
    settings.update({ theme: 'dark', dockWidth: 400 });
    expect(settings.get()).toMatchObject({ theme: 'dark', dockWidth: 400 });

    app.ctx.sqlite.prepare("update app_settings set value = ? where key = 'settings'").run(JSON.stringify({ theme: 'purple', dockWidth: 400 }));
    expect(settings.get()).toMatchObject({ theme: DEFAULT_SETTINGS.theme, dockWidth: 400 });
  });

  it('rejects values outside the allowed range', () => {
    expect(() => app.services.settings.update({ sidebarWidth: 5 })).toThrow();
  });
});

describe('projects', () => {
  it('links an existing folder and refuses missing or duplicate folders', async () => {
    const { projects } = app.services;
    const p = await projects.create('Website', folder);
    expect(p).toMatchObject({ name: 'Website', rootPath: folder, folderExists: true, conversationCount: 0 });
    await expect(projects.create('Again', folder)).rejects.toThrow(/already uses this folder/);
    await expect(projects.create('Again', folder.toUpperCase())).rejects.toThrow(/already uses this folder/);
    await expect(projects.create('Nope', join(app.dir, 'missing'))).rejects.toThrow(/Folder not found/);
    await expect(projects.create('Relative', 'website')).rejects.toThrow(/full folder path/);
    await expect(projects.create('File', join(folder, 'README.md'))).rejects.toThrow(/not a folder/);
  });

  it('lists files inside the project and refuses paths that leave it', async () => {
    const p = await app.services.projects.create('Website', folder);
    const top = await app.services.projects.listFiles(p.id, '');
    expect(top.map((f) => [f.name, f.kind])).toEqual([
      ['src', 'dir'],
      ['README.md', 'file'],
    ]);
    const inner = await app.services.projects.listFiles(p.id, 'src');
    expect(inner[0]).toMatchObject({ name: 'app.ts', relPath: 'src/app.ts', size: 9 });
    await expect(app.services.projects.listFiles(p.id, '..')).rejects.toThrow(/outside the project/);
    await expect(app.services.projects.listFiles(p.id, '../../')).rejects.toThrow(/outside the project/);
    await expect(app.services.projects.listFiles(p.id, 'C:\\Windows')).rejects.toThrow(/outside the project/);
  });

  it('refuses a junction that points outside the project', async () => {
    const outside = join(app.dir, 'secret');
    mkdirSync(outside);
    try {
      symlinkSync(outside, join(folder, 'escape'), 'junction');
    } catch {
      return; // Creating junctions is not allowed on this machine; nothing to test.
    }
    const p = await app.services.projects.create('Website', folder);
    await expect(app.services.projects.listFiles(p.id, 'escape')).rejects.toThrow(/outside the project/);
  });

  it('opens the folder and opens files in the editor through the platform', async () => {
    const p = await app.services.projects.create('Website', folder);
    await app.services.projects.openFolder(p.id);
    await app.services.projects.openInEditor(p.id, 'vscode', 'src/app.ts');
    await expect(app.services.projects.openInEditor(p.id, 'cursor')).rejects.toThrow(/isn't installed/);
    expect(app.opened[0]).toBe(folder);
    expect(app.opened[1]).toMatch(/^vscode:\/\/file\/.+\/website\/src\/app\.ts$/);
  });

  it("counts each project's conversations, leaving out trash", async () => {
    const p = await app.services.projects.create('Website', folder);
    const a = app.services.conversations.create({ projectId: p.id, permissionMode: 'read-only' });
    app.services.conversations.create({ projectId: p.id, permissionMode: 'read-only' });
    app.services.conversations.create({ projectId: null, permissionMode: 'read-only' });
    expect(app.services.projects.list()[0]!.conversationCount).toBe(2);
    app.services.conversations.trash(a.id);
    expect(app.services.projects.get(p.id).conversationCount).toBe(1);
  });

  it("counts each conversation's messages", () => {
    const c = app.services.conversations.create({ projectId: null, permissionMode: 'read-only' });
    app.services.conversations.create({ projectId: null, permissionMode: 'read-only' });
    app.services.conversations.addMessage(c.id, { role: 'user', content: 'one' });
    app.services.conversations.addMessage(c.id, { role: 'assistant', content: 'two' });
    expect(app.services.conversations.get(c.id)).toMatchObject({ messageCount: 2, lastMessagePreview: 'two' });
    expect(app.services.conversations.list({ kind: 'all' }).find((x) => x.id !== c.id)!.messageCount).toBe(0);
  });

  it('keeps conversations when a project is removed', async () => {
    const p = await app.services.projects.create('Website', folder);
    const c = app.services.conversations.create({ projectId: p.id, permissionMode: 'read-only' });
    app.services.projects.remove(p.id);
    expect(app.services.conversations.get(c.id).projectId).toBeNull();
    expect(app.services.conversations.list({ kind: 'unassigned' }).map((x) => x.id)).toContain(c.id);
  });
});

describe('conversations', () => {
  it('stores messages in order, names itself from the first message, and survives a reopen', async () => {
    const file = join(app.dir, 'persist.db');
    const first = createTestApp(file);
    const c = first.services.conversations.create({ projectId: null, permissionMode: 'read-only' });
    expect(c.title).toBe(DEFAULT_TITLE);
    first.services.conversations.addMessage(c.id, { role: 'user', content: 'Add a login page\nwith email and password' });
    first.services.conversations.addMessage(c.id, { role: 'assistant', content: 'Done.' });
    first.close(); // removes its own temporary folder; the database file is in the shared one

    const second = createTestApp(file);
    const reopened = second.services.conversations.get(c.id);
    expect(reopened.title).toBe('Add a login page');
    expect(reopened.messageCount).toBe(2);
    expect(second.services.conversations.listMessages(c.id).map((m) => m.role)).toEqual(['user', 'assistant']);
    second.close();
  });

  it('moves to trash, restores, and purges only from trash', () => {
    const { conversations } = app.services;
    const c = conversations.create({ projectId: null, permissionMode: 'read-only' });
    expect(() => conversations.purge(c.id)).toThrow(/Trash first/);
    conversations.trash(c.id);
    expect(conversations.list({ kind: 'all' })).toHaveLength(0);
    expect(conversations.list({ kind: 'trash' })).toHaveLength(1);
    expect(() => conversations.addMessage(c.id, { role: 'user', content: 'hi' })).toThrow(/Restore/);
    conversations.restore(c.id);
    expect(conversations.list({ kind: 'all' })).toHaveLength(1);
    conversations.trash(c.id);
    conversations.purge(c.id);
    expect(() => conversations.get(c.id)).toThrow(/no longer exists/);
  });

  it('purges trash older than 30 days and keeps newer trash', () => {
    const { conversations } = app.services;
    const old = conversations.create({ projectId: null, permissionMode: 'read-only' });
    const recent = conversations.create({ projectId: null, permissionMode: 'read-only' });
    conversations.trash(old.id);
    conversations.trash(recent.id);
    const now = Date.now();
    app.ctx.sqlite.prepare('update conversations set deleted_at = ? where id = ?').run(now - 31 * 86400000, old.id);
    expect(conversations.purgeExpired(now)).toBe(1);
    expect(conversations.list({ kind: 'trash' }).map((c) => c.id)).toEqual([recent.id]);
  });

  it('pins, renames, moves and lists by project', async () => {
    const p = await app.services.projects.create('Website', folder);
    const { conversations } = app.services;
    const a = conversations.create({ projectId: null, permissionMode: 'read-only' });
    const b = conversations.create({ projectId: null, permissionMode: 'edit-files' });
    conversations.setPinned(a.id, true);
    conversations.rename(b.id, 'Fix the header');
    conversations.move(b.id, p.id);
    expect(conversations.list({ kind: 'all' })[0]!.id).toBe(a.id);
    expect(conversations.list({ kind: 'project', projectId: p.id }).map((c) => c.title)).toEqual(['Fix the header']);
    expect(conversations.get(b.id)).toMatchObject({ permissionMode: 'edit-files', projectName: 'Website' });
    expect(() => conversations.move(b.id, '00000000-0000-4000-8000-000000000000')).toThrow(/no longer exists/);
  });

  it('records activity and emits change events', () => {
    const c = app.services.conversations.create({ projectId: null, permissionMode: 'read-only' });
    app.services.conversations.rename(c.id, 'Renamed');
    expect(app.services.activity.list(10).map((a) => a.kind)).toContain('conversation.created');
    expect(app.events.some((e) => e.event === 'conversations.changed')).toBe(true);
  });

  it('makes short titles from first messages', () => {
    expect(titleFrom('  \n Fix   the build  ')).toBe('Fix the build');
    const long = titleFrom('Please refactor the authentication module so that it uses the new session store everywhere');
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('search', () => {
  it('finds conversations by title and by message text, and skips trash', async () => {
    const { conversations, search } = app.services;
    const a = conversations.create({ projectId: null, title: 'Payment gateway', permissionMode: 'read-only' });
    const b = conversations.create({ projectId: null, permissionMode: 'read-only' });
    conversations.addMessage(b.id, { role: 'user', content: 'The invoice PDF renders blank on Windows' });
    expect(search.query('payment', 10).map((h) => h.id)).toContain(a.id);
    const hit = search.query('invoi blank', 10).find((h) => h.id === b.id);
    expect(hit?.snippet).toContain('[[');
    conversations.trash(b.id);
    expect(search.query('invoice', 10).find((h) => h.id === b.id)).toBeUndefined();
  });

  it('keeps the index in step with edits, streaming and deletes', () => {
    const { conversations, search } = app.services;
    const c = conversations.create({ projectId: null, permissionMode: 'read-only' });
    const m = conversations.addMessage(c.id, { role: 'assistant', content: 'partial', status: 'streaming' });
    expect(search.query('partial', 10)).toHaveLength(0); // still streaming: not indexed yet
    conversations.updateMessage(m.id, { content: 'final answer about kangaroos', status: 'complete' });
    expect(search.query('kangaroos', 10)).toHaveLength(1);
    conversations.updateMessage(m.id, { content: 'final answer about wombats' });
    expect(search.query('kangaroos', 10)).toHaveLength(0);
    expect(search.query('wombats', 10)).toHaveLength(1);
    conversations.trash(c.id);
    conversations.purge(c.id);
    const left = app.ctx.sqlite.prepare('select count(*) as n from messages_fts').get() as { n: number };
    expect(left.n).toBe(0);
  });

  it('treats search syntax as plain text', () => {
    expect(toFtsQuery('')).toBeNull();
    expect(toFtsQuery('"*()')).toBe('{content}: ("*()"*)');
    expect(toFtsQuery('a "b" c')).toBe('{content}: ("a"* AND "b"* AND "c"*)');
    const { search, conversations } = app.services;
    const c = conversations.create({ projectId: null, permissionMode: 'read-only' });
    conversations.addMessage(c.id, { role: 'user', content: 'NEAR AND OR NOT ( ) * : ^' });
    expect(() => search.query('NEAR( OR " ^ :', 10)).not.toThrow();
    expect(() => search.query("100% _done' --", 10)).not.toThrow();
  });
});

describe('helpers', () => {
  it('parses git status', () => {
    const out = ['# branch.oid abc', '# branch.head main', '# branch.ab +2 -1', '1 .M N... 100644 100644 100644 a b src/app.ts', '? new.txt'].join('\n');
    expect(parseGitStatus(out)).toEqual({ branch: 'main', ahead: 2, behind: 1, changedFiles: 2 });
  });

  it('builds editor links that keep the drive letter and escape the rest', () => {
    expect(editorUrl('vscode', 'C:\\My Projects\\site #2\\a.ts')).toBe('vscode://file/C:/My%20Projects/site%20%232/a.ts');
    expect(editorUrl('cursor', '/home/me/app')).toBe('cursor://file/home/me/app');
  });
});
