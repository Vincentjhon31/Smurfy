import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { modeFor, type Conversation, type ConversationScope, type Message, type MessageMeta, type PermissionMode } from '@shared/types';
import { conversations, messages, projects } from '../db/schema';
import type { ActivityService } from './activity';
import { UserError, type ServiceContext } from './context';
import { requireFolder, samePath } from './paths';

export const DEFAULT_TITLE = 'New conversation';
export const TRASH_DAYS = 30;
const MAX_FOLDERS = 10;

type MessageRow = typeof messages.$inferSelect;

export function createConversationService(ctx: ServiceContext, activity: ActivityService) {
  const { db } = ctx;

  const messageCount = sql<number>`(select count(*) from ${messages} where ${messages.conversationId} = ${conversations.id})`;
  const lastPreview = sql<string | null>`(select substr(${messages.content}, 1, 160) from ${messages}
    where ${messages.conversationId} = ${conversations.id} and ${messages.role} <> 'notice'
    order by ${messages.createdAt} desc limit 1)`;

  function baseQuery() {
    return db
      .select({
        id: conversations.id,
        projectId: conversations.projectId,
        projectName: projects.name,
        title: conversations.title,
        providerId: conversations.providerId,
        accountId: conversations.accountId,
        model: conversations.model,
        effort: conversations.effort,
        permissionMode: conversations.permissionMode,
        status: conversations.status,
        providerSessionId: conversations.providerSessionId,
        sessionAccountId: conversations.sessionAccountId,
        sessionCwd: conversations.sessionCwd,
        contextUsed: conversations.contextUsed,
        contextSize: conversations.contextSize,
        resumeAt: conversations.resumeAt,
        copyBranch: conversations.copyBranch,
        copyPrefix: conversations.copyPrefix,
        copyBase: conversations.copyBase,
        pinned: conversations.pinned,
        folders: conversations.folders,
        deletedAt: conversations.deletedAt,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
        messageCount,
        lastMessagePreview: lastPreview,
      })
      .from(conversations)
      .leftJoin(projects, eq(projects.id, conversations.projectId));
  }

  function list(scope: ConversationScope): Conversation[] {
    const where =
      scope.kind === 'trash'
        ? isNotNull(conversations.deletedAt)
        : scope.kind === 'project'
          ? and(isNull(conversations.deletedAt), eq(conversations.projectId, scope.projectId))
          : scope.kind === 'unassigned'
            ? and(isNull(conversations.deletedAt), isNull(conversations.projectId))
            : isNull(conversations.deletedAt);
    const order = scope.kind === 'trash' ? [desc(conversations.deletedAt)] : [desc(conversations.pinned), desc(conversations.updatedAt)];
    return baseQuery().where(where).orderBy(...order).all();
  }

  function get(id: string): Conversation {
    const row = baseQuery().where(eq(conversations.id, id)).get();
    if (!row) throw new UserError('That conversation no longer exists.');
    return row;
  }

  const exists = (id: string): boolean => db.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, id)).get() !== undefined;

  function requireProject(projectId: string | null) {
    if (projectId === null) return null;
    const p = db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.id, projectId)).get();
    if (!p) throw new UserError('That project no longer exists.');
    return p;
  }

  function create(input: { projectId: string | null; title?: string; permissionMode: PermissionMode; providerId?: string }): Conversation {
    const project = requireProject(input.projectId);
    const id = randomUUID();
    const now = Date.now();
    db.insert(conversations)
      .values({
        id,
        projectId: input.projectId,
        title: input.title ?? DEFAULT_TITLE,
        permissionMode: modeFor(input.providerId ?? 'claude-code', input.permissionMode),
        ...(input.providerId ? { providerId: input.providerId } : {}),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    activity.log('conversation.created', project ? `New conversation in “${project.name}”` : 'New conversation', {
      projectId: input.projectId,
      conversationId: id,
    });
    return get(id);
  }

  function patch(id: string, values: Partial<typeof conversations.$inferInsert>, touchUpdated = true): Conversation {
    get(id);
    db.update(conversations)
      .set(touchUpdated ? { ...values, updatedAt: Date.now() } : values)
      .where(eq(conversations.id, id))
      .run();
    ctx.emit('conversations.changed', { id });
    return get(id);
  }

  function rename(id: string, title: string): Conversation {
    return patch(id, { title });
  }

  function setPinned(id: string, pinned: boolean): Conversation {
    return patch(id, { pinned }, false);
  }

  /**
   * A folder this conversation needs, in its own list. Outside the working folder the agent may then use it.
   * Inside, it only learns that the folder matters. `working`: the folders it works in already.
   */
  async function addFolder(id: string, path: string, working: string[]): Promise<Conversation> {
    const c = get(id);
    const folder = await requireFolder(path);
    if (working.some((f) => samePath(f, folder))) throw new UserError('This conversation already works in that folder.');
    if (c.folders.some((f) => samePath(f, folder))) throw new UserError('That folder was already added.');
    if (c.folders.length >= MAX_FOLDERS) throw new UserError(`A conversation can have up to ${MAX_FOLDERS} added folders.`);
    activity.log('conversation.folder', `Added ${folder} to “${c.title}”`, { projectId: c.projectId, conversationId: id });
    return patch(id, { folders: [...c.folders, folder] }, false);
  }

  /** The folder itself is never touched. */
  function removeFolder(id: string, path: string): Conversation {
    const c = get(id);
    return patch(id, { folders: c.folders.filter((f) => !samePath(f, path)) }, false);
  }

  function setPermissionMode(id: string, permissionMode: PermissionMode): Conversation {
    return patch(id, { permissionMode: modeFor(get(id).providerId, permissionMode) }, false);
  }

  function move(id: string, projectId: string | null): Conversation {
    if (get(id).copyBranch) throw new UserError('Bring in or discard its separate copy before moving this conversation.');
    const project = requireProject(projectId);
    const c = patch(id, { projectId });
    activity.log('conversation.moved', `Moved “${c.title}” ${project ? `to “${project.name}”` : 'out of its project'}`, {
      projectId,
      conversationId: id,
    });
    return c;
  }

  function trash(id: string): Conversation {
    const c = get(id);
    if (c.status === 'working') throw new UserError('Stop the conversation before deleting it.');
    const updated = patch(id, { deletedAt: Date.now(), resumeAt: null }, false);
    activity.log('conversation.trashed', `Deleted “${c.title}”. It stays in Trash for ${TRASH_DAYS} days.`, {
      projectId: c.projectId,
      conversationId: id,
    });
    return updated;
  }

  function restore(id: string): Conversation {
    const c = get(id);
    // A conversation whose project was removed comes back unassigned (the foreign key already cleared it).
    const updated = patch(id, { deletedAt: null }, false);
    activity.log('conversation.restored', `Restored “${c.title}”`, { projectId: c.projectId, conversationId: id });
    return updated;
  }

  function purge(id: string): void {
    const c = get(id);
    if (c.deletedAt === null) throw new UserError('Move the conversation to Trash first.');
    db.delete(conversations).where(eq(conversations.id, id)).run();
    activity.log('conversation.purged', `Permanently deleted “${c.title}”`);
  }

  /** Permanently deletes conversations that have been in Trash longer than TRASH_DAYS. */
  function purgeExpired(now = Date.now()): number {
    const cutoff = now - TRASH_DAYS * 24 * 60 * 60 * 1000;
    const result = db.delete(conversations).where(and(isNotNull(conversations.deletedAt), lt(conversations.deletedAt, cutoff))).run();
    return result.changes;
  }

  function listMessages(conversationId: string): Message[] {
    get(conversationId);
    return db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt))
      .all()
      .map(toMessage);
  }

  function addMessage(
    conversationId: string,
    input: Pick<Message, 'role' | 'content'> & Partial<Pick<Message, 'status' | 'providerId' | 'accountId' | 'model' | 'meta'>>,
  ): Message {
    const c = get(conversationId);
    if (c.deletedAt !== null) throw new UserError('Restore this conversation from Trash to continue it.');
    const id = randomUUID();
    // Strictly increasing timestamps keep message order stable even when two messages land in the same millisecond.
    const last = db
      .select({ t: messages.createdAt })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(1)
      .get();
    const createdAt = Math.max(Date.now(), (last?.t ?? 0) + 1);
    db.insert(messages)
      .values({
        id,
        conversationId,
        role: input.role,
        content: input.content,
        status: input.status ?? 'complete',
        providerId: input.providerId ?? null,
        accountId: input.accountId ?? null,
        model: input.model ?? null,
        meta: JSON.stringify(input.meta ?? {}),
        createdAt,
      })
      .run();
    const titleUpdate = input.role === 'user' && c.title === DEFAULT_TITLE ? { title: titleFrom(input.content || (input.meta?.attachments?.[0]?.name ?? '')) } : {};
    patch(conversationId, titleUpdate);
    return getMessage(id);
  }

  function updateMessage(id: string, values: Partial<Pick<Message, 'content' | 'status' | 'model' | 'meta'>>): Message {
    const { meta, ...rest } = values;
    db.update(messages)
      .set({ ...rest, ...(meta ? { meta: JSON.stringify(meta) } : {}) })
      .where(eq(messages.id, id))
      .run();
    return getMessage(id);
  }

  function removeMessage(id: string): void {
    db.delete(messages).where(eq(messages.id, id)).run();
  }

  function getMessage(id: string): Message {
    const row = db.select().from(messages).where(eq(messages.id, id)).get();
    if (!row) throw new UserError('That message no longer exists.');
    return toMessage(row);
  }

  return {
    list,
    get,
    getMessage,
    exists,
    create,
    rename,
    setPinned,
    addFolder,
    removeFolder,
    setPermissionMode,
    move,
    trash,
    restore,
    purge,
    purgeExpired,
    patch,
    listMessages,
    addMessage,
    updateMessage,
    removeMessage,
  };
}
export type ConversationService = ReturnType<typeof createConversationService>;

function toMessage(row: MessageRow): Message {
  let meta: MessageMeta = {};
  try {
    meta = JSON.parse(row.meta) as MessageMeta;
  } catch {
    meta = {};
  }
  return { ...row, meta };
}

/** First line of the first message, shortened at a word boundary. */
export function titleFrom(content: string): string {
  const line = content.trim().split(/\r?\n/).find((l) => l.trim()) ?? DEFAULT_TITLE;
  const clean = line.replace(/\s+/g, ' ').trim();
  if (clean.length <= 60) return clean;
  const cut = clean.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
