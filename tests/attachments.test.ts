// Photos and files in messages, and projects with several folders, through the services with a stand-in for Claude.
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ipcInputs } from '@shared/ipc';
import { createHandlers, type Handlers } from '../src/main/services';
import { safeName } from '../src/main/services/attachments';
import { decide } from '../src/main/providers/copilot/permissions';
import { rulePath } from '../src/main/providers/claude-code/command';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let call: Handlers;
let shop: string;
let api: string;
let projectId: string;
let id: string;
const savedEnv = { ...process.env };
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

beforeEach(async () => {
  app = createTestApp();
  fake = setUpFakeClaude(app.dir);
  call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
  app.dir = realpathSync.native(app.dir);
  shop = join(app.dir, 'shop');
  api = join(app.dir, 'shop-api');
  mkdirSync(shop);
  mkdirSync(api);
  await app.services.accounts.refresh();
  projectId = (await app.services.projects.create('Shop', shop)).id;
  id = (await call['conversations.create']({ projectId })).id;
});
afterEach(async () => {
  app.services.runner.killAll();
  await app.services.runner.idle();
  app.services.bridge.stop();
  app.close();
  process.env = { ...savedEnv };
});

const stored = () => join(app.dir, 'attachments', id);
const messages = () => app.services.conversations.listMessages(id);
const lastRun = () => fake.runs().at(-1)!;
async function send(content: string, attachments: string[] = []) {
  await call['conversations.send']({ id, content, attachments });
  await app.services.runner.idle();
}

describe('attachments', () => {
  it('are copied, go along with the message, and can be looked at again later', async () => {
    const original = join(app.dir, 'my photo.png');
    writeFileSync(original, PIXEL);
    app.choice.files = [original, shop]; // a folder is not a file
    const [photo, ...rest] = await call['attachments.pick']({ id });
    expect(rest).toEqual([]);
    expect(photo).toMatchObject({ name: 'my photo.png', size: PIXEL.length, picture: true });
    const pasted = await call['attachments.add']({ id, name: 'notes.txt', data: Buffer.from('hello') });
    expect(pasted.picture).toBe(false);

    await send('What is this?', [photo!.id, pasted.id]);
    expect(messages()[0]!.meta.attachments).toEqual([photo, pasted]);
    expect(lastRun().prompt).toContain('What is this?\n\nAttached by the user:\n- @"');
    expect(lastRun().prompt).toMatch(/@".*my photo\.png"\n- @".*notes\.txt"$/);
    expect(lastRun().args.join(' ')).toContain(`--allowedTools Read(${rulePath(realpathSync.native(stored()))}/**)`);

    await send('And now?');
    expect(lastRun().prompt).toBe('And now?'); // not sent twice, but still readable
    expect(lastRun().args.join(' ')).toContain('--allowedTools Read(');
    expect(await call['attachments.preview']({ id, attachmentId: photo!.id })).toBe(`data:image/png;base64,${PIXEL.toString('base64')}`);
    expect(await call['attachments.preview']({ id, attachmentId: pasted.id })).toBeNull();
    expect(() => call['attachments.remove']({ id, attachmentId: photo!.id })).toThrow(/already sent/);
  });

  it('can be sent without a word, and one that was taken out is gone', async () => {
    const a = await call['attachments.add']({ id, name: 'plan.pdf', data: Buffer.from('%PDF') });
    const b = await call['attachments.add']({ id, name: 'other.pdf', data: Buffer.from('%PDF') });
    await call['attachments.remove']({ id, attachmentId: b.id });
    expect(readdirSync(stored())).toEqual([a.id]);
    await expect(Promise.resolve().then(() => call['conversations.send']({ id, content: 'x', attachments: [b.id] }))).rejects.toThrow(/isn't kept/);
    expect(app.services.runner.isActive(id)).toBe(false); // and the conversation isn't stuck
    await send('', [a.id]);
    expect(lastRun().prompt).toContain('Look at what I attached.');
    expect(app.services.conversations.get(id).title).toBe('plan.pdf');
    expect(ipcInputs['conversations.send'].safeParse({ id, content: ' ', attachments: [] }).success).toBe(false);
    expect(ipcInputs['attachments.add'].safeParse({ id, name: 'x', data: new Uint8Array(50 * 1024 * 1024 + 1) }).success).toBe(false);
  });

  it('never run when opened, and never lead out of their folder', async () => {
    const bad = await call['attachments.add']({ id, name: '..\\..\\evil.bat', data: Buffer.from('del *') });
    expect(bad.name).toBe('evil.bat');
    await call['attachments.open']({ id, attachmentId: bad.id });
    expect(app.opened).toHaveLength(1);
    expect(app.opened[0]).toMatch(/^text:.*attachments.*evil\.bat$/);
    expect([safeName('a/b/c.txt'), safeName('con.txt'), safeName('what?.txt. '), safeName('..'), safeName(`${'x'.repeat(300)}.png`).length]).toEqual(['c.txt', '_con.txt', 'what_.txt', 'file', 104]);
    await expect(Promise.resolve().then(() => call['attachments.preview']({ id, attachmentId: '../../x' }))).rejects.toThrow(/not valid/);
  });

  it('are deleted with the conversation, and with no other', async () => {
    await call['attachments.add']({ id, name: 'a.txt', data: Buffer.from('a') });
    const other = (await call['conversations.create']({ projectId })).id;
    await call['attachments.add']({ id: other, name: 'b.txt', data: Buffer.from('b') });
    await call['conversations.trash']({ id });
    expect(existsSync(stored())).toBe(true); // it can still come back
    await call['conversations.purge']({ id });
    expect(existsSync(stored())).toBe(false);
    expect(existsSync(join(app.dir, 'attachments', other))).toBe(true);
  });
});

describe('a project with several folders', () => {
  const addApi = () => {
    app.choice.folder = api;
    return call['projects.addFolder']({ id: projectId });
  };

  it('gives them to its agents, and tells a running session when that changes', async () => {
    await send('hi');
    expect(lastRun().args).not.toContain('--add-dir');
    expect((await addApi())!.folders).toEqual([api]);
    await call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    await send('hi');
    expect(lastRun().args[lastRun().args.indexOf('--add-dir') + 1]).toBe(api);
    expect(lastRun().prompt).toContain(`these folders belong to this project:\n- ${api}`);
    await call['projects.openFolder']({ id: projectId, path: api });
    expect(app.opened).toEqual([api]);
    expect(await call['projects.removeFolder']({ id: projectId, path: api.toUpperCase() })).toMatchObject({ folders: [] });
    expect(existsSync(api)).toBe(true);
    await send('hi');
    expect(lastRun().args).not.toContain('--add-dir');
    await expect(call['projects.openFolder']({ id: projectId, path: api })).rejects.toThrow(/not part/);
  });

  it('refuses folders that make no sense', async () => {
    await addApi();
    await expect(addApi()).rejects.toThrow(/already added/);
    mkdirSync(join(shop, 'src'));
    app.choice.folder = join(shop, 'src');
    await expect(call['projects.addFolder']({ id: projectId })).rejects.toThrow(/already part/);
    app.choice.folder = null;
    expect(await call['projects.addFolder']({ id: projectId })).toBeNull();
  });

  it('two agents never change the same folder, whichever project it belongs to', async () => {
    await addApi();
    const apiProject = await app.services.projects.create('API', api);
    const other = app.services.conversations.create({ projectId: apiProject.id, permissionMode: 'edit-files' }).id;
    await call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    await app.services.runner.send(other, '[brief] work');
    await waitFor(() => app.services.runner.isActive(other), 'it to start');
    await expect(Promise.resolve().then(() => call['conversations.send']({ id, content: 'me too', attachments: [] }))).rejects.toThrow(/already changing files/);
    await app.services.runner.stop(other);
  });

  it('from a separate copy they can only be read', async () => {
    await addApi();
    writeFileSync(join(shop, 'a.txt'), 'a');
    const { execFileSync } = await import('node:child_process');
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) execFileSync('git', args, { cwd: shop });
    await call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    await call['conversations.createCopy']({ id });
    await send('hi');
    expect(lastRun().args).not.toContain('--add-dir');
    expect(lastRun().args.join(' ')).toContain(`Read(${rulePath(api)}/**)`);
  });

  it('a conversation without a project moves into the one of the folder you choose', async () => {
    const loose = (await call['conversations.create']({ projectId: null })).id;
    app.choice.folder = shop;
    expect(await call['conversations.useFolder']({ id: loose })).toMatchObject({ projectId });
    const another = (await call['conversations.create']({ projectId: null })).id;
    app.choice.folder = api;
    expect(await call['conversations.useFolder']({ id: another })).toMatchObject({ projectName: expect.any(String) as string });
    expect(app.services.projects.list().map((p) => p.rootPath).sort()).toEqual([shop, api].sort());
  });

  it('a conversation can add any folder it needs, inside its project folder too, without changing the others', async () => {
    const other = (await call['conversations.create']({ projectId })).id;
    mkdirSync(join(shop, 'src', 'admin'), { recursive: true });
    app.choice.folder = join(shop, 'src', 'admin');
    expect(await call['conversations.addFolder']({ id })).toMatchObject({ folders: [join(shop, 'src', 'admin')] });
    app.choice.folder = api;
    expect((await call['conversations.addFolder']({ id }))!.folders).toEqual([join(shop, 'src', 'admin'), api]);
    expect(app.services.projects.get(projectId).folders).toEqual([]); // the project is unchanged

    await call['conversations.setPermissionMode']({ id, permissionMode: 'edit-files' });
    await send('hi');
    expect(lastRun().args.filter((a, i, all) => all[i - 1] === '--add-dir')).toEqual([api]); // the one inside needs no access of its own
    const told = () => lastRun().args[lastRun().args.indexOf('--append-system-prompt') + 1] ?? ''; // a new session is told at its start
    expect(told()).toContain(`added these folders to this conversation, because they are needed for it:\n- ${api}`);
    expect(told()).toContain('inside the working folder, because they are needed for this conversation:\n- src/admin');

    await app.services.runner.send(other, 'hi');
    await app.services.runner.idle();
    expect(lastRun().args).not.toContain('--add-dir');
    expect(lastRun().args).not.toContain('--append-system-prompt');

    await expect(call['conversations.addFolder']({ id })).rejects.toThrow(/already added/);
    app.choice.folder = shop;
    await expect(call['conversations.addFolder']({ id })).rejects.toThrow(/already works in that folder/);
    expect(await call['conversations.removeFolder']({ id, path: api.toUpperCase() })).toMatchObject({ folders: [join(shop, 'src', 'admin')] });
    expect(existsSync(api)).toBe(true);
    const loose = (await call['conversations.create']({ projectId: null })).id;
    await expect(call['conversations.addFolder']({ id: loose })).rejects.toThrow(/works in first/);
  });

  it('takes folders dropped from File Explorer as well as chosen ones', async () => {
    app.choice.folder = null; // nothing is asked
    expect(await call['conversations.addFolder']({ id, path: api })).toMatchObject({ folders: [api] });
    expect(await call['projects.linkFolder']({ path: api })).toMatchObject({ isNew: true, project: { rootPath: api, name: 'shop-api' } });
    expect(await call['projects.linkFolder']({ path: api })).toMatchObject({ isNew: false });
    expect(await call['projects.linkFolder']({})).toBeNull();
    await expect(call['projects.linkFolder']({ path: join(api, 'missing') })).rejects.toThrow(/not found/i);
    const loose = (await call['conversations.create']({ projectId: null })).id;
    expect(await call['conversations.useFolder']({ id: loose, path: shop })).toMatchObject({ projectId });
  });

  it('Copilot gets the same rules', () => {
    const ask = (kind: string, rawInput: object) => ({ toolCall: { kind, rawInput } }) as never;
    const kept = join(app.dir, 'kept');
    mkdirSync(kept);
    const on = (kind: string, path: string) => decide(ask(kind, { fileName: path, path }), 'edit-files', shop, [api], [kept]);
    expect(on('edit', join(api, 'x.ts'))).toBe('allow');
    expect(on('read', join(api, 'x.ts'))).toBe('allow');
    expect(on('read', join(kept, 'x.png'))).toBe('allow');
    expect(on('edit', join(kept, 'x.png'))).toMatchObject({ ask: { tool: 'FileChange' } });
    expect(on('read', join(app.dir, 'elsewhere.txt'))).toMatchObject({ ask: { tool: 'OutsideAccess' } });
    expect(on('edit', join(api, '.git', 'config'))).toMatchObject({ ask: { tool: 'FileChange' } });
  });
});
