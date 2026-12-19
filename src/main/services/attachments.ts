// Photos and files the user adds to a message. Smurfy keeps its own copy, so a message still shows what was sent after the
// original moved, and an agent never learns where else on the computer the file came from.
// On disk: <root>/<conversation>/<attachment>/<name>
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Attachment } from '@shared/types';
import { MAX_ATTACHMENT_BYTES } from '@shared/types';
import { UserError, type ServiceContext } from './context';
import { openFile } from './open-file';

/** Pictures that every provider can look at. Others, such as SVG, are files to them. */
export const PICTURES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
export const pictureType = (name: string): string | null => PICTURES[extname(name).toLowerCase()] ?? null;

const isId = (s: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const tooLarge = (name: string) => new UserError(`“${name}” is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB. Put it in the project folder and write its name instead.`);

/** A name Windows accepts, that can't lead to another folder. */
export function safeName(name: string): string {
  const last = basename(name.replaceAll('\\', '/'));
  // eslint-disable-next-line no-control-regex
  const clean = last.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  const type = extname(clean).slice(0, 20);
  const stem = clean.slice(0, clean.length - extname(clean).length).slice(0, 100);
  return `${/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? '_' : ''}${stem}${type}` || 'file';
}

export function createAttachmentService(ctx: ServiceContext, root: string) {
  const folderOf = (conversationId: string) => join(root, conversationId);

  async function store(conversationId: string, name: string, size: number, write: (path: string) => Promise<unknown>): Promise<Attachment> {
    if (size > MAX_ATTACHMENT_BYTES) throw tooLarge(name);
    const id = randomUUID();
    const safe = safeName(name);
    const folder = join(folderOf(conversationId), id);
    await mkdir(folder, { recursive: true });
    try {
      await write(join(folder, safe));
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw new UserError(`“${name}” couldn't be read: ${(error as Error).message}`);
    }
    return { id, name: safe, size, picture: pictureType(safe) !== null };
  }

  /** The file of an attachment. Its name comes from the disk, never from the caller. */
  async function pathOf(conversationId: string, id: string): Promise<string> {
    if (!isId(conversationId) || !isId(id)) throw new UserError('That attachment is not valid.');
    const folder = join(folderOf(conversationId), id);
    const [name] = await readdir(folder).catch(() => []);
    if (!name) throw new UserError("That file isn't kept any more.");
    return join(folder, name);
  }

  async function find(conversationId: string, id: string): Promise<Attachment> {
    const path = await pathOf(conversationId, id);
    const name = basename(path);
    return { id, name, size: (await stat(path)).size, picture: pictureType(name) !== null };
  }

  return {
    folderOf,
    pathOf,
    /** Lets the user choose files. An empty list if they chose none. */
    async pick(conversationId: string): Promise<Attachment[]> {
      const added: Attachment[] = [];
      for (const path of await ctx.platform.pickFiles()) {
        const info = await stat(path);
        if (info.isFile()) added.push(await store(conversationId, basename(path), info.size, (to) => copyFile(path, to)));
      }
      return added;
    },
    /** For what was pasted or dropped. */
    add: (conversationId: string, name: string, data: Uint8Array): Promise<Attachment> => store(conversationId, name, data.byteLength, (to) => writeFile(to, data)),
    /** The ones that go along with a message. */
    take: (conversationId: string, ids: string[]): Promise<Attachment[]> => Promise.all(ids.map((id) => find(conversationId, id))),
    /** A picture, for showing it. Null for other files. */
    async preview(conversationId: string, id: string): Promise<string | null> {
      const path = await pathOf(conversationId, id);
      const type = pictureType(path);
      return type ? `data:${type};base64,${(await readFile(path)).toString('base64')}` : null;
    },
    open: async (conversationId: string, id: string): Promise<void> => openFile(ctx.platform, await pathOf(conversationId, id)),
    async remove(conversationId: string, id: string): Promise<void> {
      if (isId(conversationId) && isId(id)) await rm(join(folderOf(conversationId), id), { recursive: true, force: true });
    },
    /** Deletes the files of conversations that no longer exist. */
    async cleanOrphans(exists: (conversationId: string) => boolean): Promise<void> {
      for (const name of await readdir(root).catch(() => [])) if (isId(name) && !exists(name)) await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
export type AttachmentService = ReturnType<typeof createAttachmentService>;
